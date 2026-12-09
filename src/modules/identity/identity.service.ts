import {
  primaryStaffRole,
  STAFF_ROLES,
  type Actor,
  type RequestContext,
  type StaffRole,
} from '../../platform/actor.js';
import type { ResolvedSession } from '../../platform/auth.js';
import { getConfig } from '../../platform/config.js';
import { AppError } from '../../platform/errors.js';
import { enqueue } from '../../platform/jobs.js';
import { withTransaction } from '../../platform/transaction.js';
import { record } from '../audit/audit.service.js';
import { deliver } from '../notifications/notifications.service.js';
import type { SignedInUser } from './identity.contracts.js';
import { sendInviteJob, sendLockoutNoticeJob } from './identity.job-definitions.js';
import * as repo from './identity.repo.js';
import {
  checkPasswordPolicy,
  hashPassword,
  passwordProblemMessage,
  verifyAgainstDummy,
  verifyPassword,
} from './passwords.js';
import {
  codeMatches,
  hashCode,
  looksLikeCode,
  newCode,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_PER_WINDOW,
  OTP_RESEND_SECONDS,
  OTP_TTL_MINUTES,
  OTP_WINDOW_MINUTES,
  type OtpPurpose,
} from './otp.js';
import { hashToken, looksLikeToken, newToken } from './tokens.js';

/**
 * Identity module: public interface. Accounts, roles, staff login, patient sign-in by SMS
 * code, email verification, sessions and invites (spec 000 §3.6; ADR-0011, ADR-0019).
 */

export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_MINUTES = 15;
export const INVITE_TTL_HOURS = 48;
/** Sessions are touched (idle expiry extended) at most this often, to spare the database. */
const TOUCH_INTERVAL_MS = 60_000;

const invalidCredentials = () =>
  new AppError('invalid_credentials', 'Incorrect email or password', 401);

const isStaffRole = (role: repo.RoleName): role is StaffRole =>
  (STAFF_ROLES as readonly string[]).includes(role);

function staffRolesOf(user: repo.UserWithRoles): StaffRole[] {
  return user.roles.map((r) => r.role).filter(isStaffRole);
}

const isPatient = (user: repo.UserWithRoles) => user.roles.some((r) => r.role === 'PATIENT');

function toSignedInUser(user: repo.UserWithRoles): SignedInUser {
  return {
    userId: user.id,
    email: user.email,
    emailVerified: user.emailVerifiedAt !== null,
    phone: user.phone,
    roles: user.roles.map((r) => r.role),
  };
}

/** Staff accounts always have an email (it's how they're invited and sign in). */
function staffEmail(user: repo.UserWithRoles): string {
  if (!user.email) throw new Error(`Staff user ${user.id} has no email`);
  return user.email;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// ---------------------------------------------------------------------------------------------
// Staff login and sessions
// ---------------------------------------------------------------------------------------------

export interface LoginResult {
  /** Goes into the session cookie. Never logged or stored. */
  token: string;
  user: SignedInUser;
}

/**
 * Email + password login for staff. Every failure looks the same to the caller
 * (invalid_credentials, similar timing), whether the email is unknown, the account is locked
 * or disabled, or the password is wrong, so the endpoint doesn't reveal who has an account.
 */
export async function loginStaff(
  input: { email: string; password: string },
  context: RequestContext,
): Promise<LoginResult> {
  const now = new Date();
  const user = await repo.findUserByEmail(normalizeEmail(input.email));
  const roles = user ? staffRolesOf(user) : [];

  const fail = async (reason: string, userId: string | null) => {
    await record({
      actor: { type: 'PUBLIC' },
      action: 'auth.login_failed',
      resource: { type: 'user', id: userId ?? 'unknown' },
      metadata: { reason },
      context,
    });
    return invalidCredentials();
  };

  if (!user?.passwordHash || user.status !== 'ACTIVE' || roles.length === 0) {
    await verifyAgainstDummy(input.password);
    throw await fail(user ? 'not_allowed' : 'unknown_email', user?.id ?? null);
  }
  if (user.lockedUntil && user.lockedUntil > now) {
    await verifyAgainstDummy(input.password);
    throw await fail('locked', user.id);
  }

  if (!(await verifyPassword(user.passwordHash, input.password))) {
    // Commit the failure (counter, lock, audit) before throwing: an error inside the
    // transaction would roll it back.
    await withTransaction(async () => {
      const failures = await repo.incrementFailedLogins(user.id);
      if (failures >= LOCKOUT_THRESHOLD) {
        await repo.lockUser(user.id, new Date(now.getTime() + LOCKOUT_MINUTES * 60_000));
        await record({
          actor: { type: 'SYSTEM' },
          action: 'auth.account_locked',
          resource: { type: 'user', id: user.id },
          metadata: { minutes: LOCKOUT_MINUTES },
          context,
        });
        await enqueue(sendLockoutNoticeJob, { userId: user.id });
      }
    });
    throw await fail('wrong_password', user.id);
  }

  const config = getConfig();
  const { token, hash } = newToken();
  await withTransaction(async () => {
    await repo.recordSuccessfulLogin(user.id, now);
    await repo.insertSession({
      tokenHash: hash,
      userId: user.id,
      idleExpiresAt: new Date(now.getTime() + config.SESSION_IDLE_MINUTES_STAFF * 60_000),
      absoluteExpiresAt: new Date(now.getTime() + config.SESSION_ABSOLUTE_HOURS_STAFF * 3_600_000),
      ip: context.ip ?? null,
      userAgent: context.userAgent ?? null,
    });
    await record({
      actor: { type: primaryStaffRole(roles), userId: user.id, roles },
      action: 'auth.login_succeeded',
      resource: { type: 'user', id: user.id },
      context,
    });
  });
  return { token, user: toSignedInUser(user) };
}

/**
 * The session middleware's resolver (wired in app.ts): token → actor, or null.
 * Slides the idle expiry forward (never past the absolute expiry).
 */
export async function resolveSession(token: string): Promise<ResolvedSession | null> {
  if (!looksLikeToken(token)) return null;
  const now = new Date();
  const session = await repo.findLiveSession(hashToken(token), now);
  if (!session) return null;

  const roles = staffRolesOf(session.user);
  const patient = isPatient(session.user);
  if (roles.length === 0 && !patient) return null;

  if (now.getTime() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    const idle = new Date(now.getTime() + idleLifetimeMs(patient));
    const capped = idle < session.absoluteExpiresAt ? idle : session.absoluteExpiresAt;
    await repo.touchSession(session.id, now, capped);
  }
  return {
    actor: patient
      ? { type: 'PATIENT', userId: session.user.id }
      : { type: primaryStaffRole(roles), userId: session.user.id, roles },
    sessionId: session.id,
  };
}

function idleLifetimeMs(patient: boolean): number {
  const config = getConfig();
  return patient
    ? config.SESSION_IDLE_DAYS_PATIENT * 86_400_000
    : config.SESSION_IDLE_MINUTES_STAFF * 60_000;
}

/** How long a patient's session cookie should persist (their absolute session lifetime). */
export function patientSessionMaxAgeMs(): number {
  return getConfig().SESSION_ABSOLUTE_DAYS_PATIENT * 86_400_000;
}

export async function logout(
  actor: Actor,
  sessionId: string,
  context: RequestContext,
): Promise<void> {
  if (!('userId' in actor)) return;
  await withTransaction(async () => {
    await repo.revokeSession(sessionId, new Date());
    await record({
      actor,
      action: 'auth.logged_out',
      resource: { type: 'user', id: actor.userId },
      context,
    });
  });
}

export async function getSignedInUser(actor: Actor): Promise<SignedInUser> {
  if (!('userId' in actor)) throw new AppError('unauthenticated', 'Sign in to continue', 401);
  const user = await repo.findUserById(actor.userId);
  if (!user) throw new AppError('unauthenticated', 'Sign in to continue', 401);
  return toSignedInUser(user);
}

// ---------------------------------------------------------------------------------------------
// Staff accounts and invites (used by the staff module)
// ---------------------------------------------------------------------------------------------

export interface StaffAccount {
  userId: string;
  email: string;
  phone: string;
  roles: StaffRole[];
  /** invited: no password set yet. */
  status: 'invited' | 'active' | 'disabled';
}

function toStaffAccount(user: repo.UserWithRoles): StaffAccount {
  return {
    userId: user.id,
    email: staffEmail(user),
    phone: user.phone,
    roles: staffRolesOf(user),
    status: user.status === 'DISABLED' ? 'disabled' : user.passwordHash ? 'active' : 'invited',
  };
}

/**
 * Creates a staff user and queues their invite email. Call inside the caller's transaction,
 * so the account, its profile and the invite job commit together.
 */
export async function createStaffAccount(input: {
  email: string;
  phone: string;
  roles: StaffRole[];
}): Promise<StaffAccount> {
  if (input.roles.length === 0)
    throw new AppError('roles_required', 'Choose at least one role', 400);
  const email = normalizeEmail(input.email);
  const taken = await repo.findUserByEmailOrPhone(email, input.phone);
  if (taken) {
    const field = taken.email === email ? 'email' : 'phone';
    throw new AppError(`${field}_taken`, `An account with this ${field} already exists`, 409);
  }
  const user = await repo.insertUser({
    email,
    phone: input.phone,
    roles: [...new Set(input.roles)],
  });
  await enqueue(sendInviteJob, { userId: user.id });
  return toStaffAccount(user);
}

export async function getStaffAccounts(userIds: string[]): Promise<StaffAccount[]> {
  return (await repo.findUsersByIds(userIds)).map(toStaffAccount);
}

/** Queues a fresh invite (the old link stops working when the new one is issued). */
export async function resendInvite(userId: string): Promise<void> {
  const user = await repo.findUserById(userId);
  if (!user || staffRolesOf(user).length === 0) {
    throw new AppError('not_found', 'Staff member not found', 404);
  }
  if (user.passwordHash) {
    throw new AppError('already_active', 'This staff member has already set a password', 409);
  }
  await enqueue(sendInviteJob, { userId });
}

/** Job handler: issues the invite token at send time, so it never sits in job data. */
export async function sendInvite(userId: string): Promise<void> {
  const user = await repo.findUserById(userId);
  if (!user || user.passwordHash || user.status !== 'ACTIVE') return; // nothing to do
  const now = new Date();
  const { token, hash } = newToken();
  await repo.replacePasswordSetupToken({
    userId,
    tokenHash: hash,
    expiresAt: new Date(now.getTime() + INVITE_TTL_HOURS * 3_600_000),
    now,
  });
  // The token is in the fragment (#), which browsers never send to servers or in Referer,
  // so it can't end up in access logs. The web page reads it and POSTs it.
  const link = `${getConfig().APP_ORIGIN}/staff/set-password#token=${token}`;
  await deliver({
    template: 'staff_invite',
    params: { link, expiresInHours: INVITE_TTL_HOURS },
    to: staffEmail(user),
    userId,
  });
}

/** Job handler: tells a staff member their account was locked. */
export async function sendLockoutNotice(userId: string): Promise<void> {
  const user = await repo.findUserById(userId);
  if (!user) return;
  await deliver({
    template: 'account_locked',
    params: { minutes: LOCKOUT_MINUTES },
    to: staffEmail(user),
    userId,
  });
}

const invalidToken = () =>
  new AppError(
    'invalid_token',
    'This link has expired or was already used. Ask for a new one.',
    400,
  );

/**
 * Sets a password from an invite link. Checks the policy before using up the link, so a weak
 * password doesn't burn it. Signs out every existing session of the account.
 */
export async function setPasswordWithToken(
  input: { token: string; password: string },
  context: RequestContext,
): Promise<void> {
  if (!looksLikeToken(input.token)) throw invalidToken();
  const tokenHash = hashToken(input.token);

  // Look up (without using up) the link, to know whose email the policy checks against.
  const userId = await repo.findUsablePasswordSetupToken(tokenHash, new Date());
  const preview = userId ? await repo.findUserById(userId) : null;
  if (preview?.status !== 'ACTIVE') throw invalidToken();

  const problem = checkPasswordPolicy(input.password, staffEmail(preview));
  if (problem) {
    throw new AppError('weak_password', passwordProblemMessage(problem), 400);
  }
  const passwordHash = await hashPassword(input.password);

  await withTransaction(async () => {
    const now = new Date();
    const claimed = await repo.consumePasswordSetupToken(tokenHash, now);
    if (claimed?.userId !== preview.id) throw invalidToken();
    await repo.setPassword(preview.id, passwordHash, now);
    await repo.revokeAllSessions(preview.id, now);
    await record({
      actor: { type: 'PUBLIC' },
      action: 'auth.password_set',
      resource: { type: 'user', id: preview.id },
      metadata: { via: 'invite' },
      context,
    });
  });
}

// ---------------------------------------------------------------------------------------------
// One-time codes: patient sign-in by SMS, email verification (ADR-0003, ADR-0011)
// ---------------------------------------------------------------------------------------------

export interface CodeSent {
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

const codeSent = (): CodeSent => ({
  expiresInSeconds: OTP_TTL_MINUTES * 60,
  resendAfterSeconds: OTP_RESEND_SECONDS,
});

const invalidCode = () =>
  new AppError('invalid_code', 'That code is wrong or has expired. Ask for a new one.', 400);

/** Per-target limits: a short gap between codes, and a cap per window. */
async function assertCanSendCode(purpose: OtpPurpose, target: string, now: Date) {
  const recent = await repo.recentOtpChallenges(
    purpose,
    target,
    new Date(now.getTime() - OTP_WINDOW_MINUTES * 60_000),
  );
  const latest = recent[0];
  if (latest && now.getTime() - latest.createdAt.getTime() < OTP_RESEND_SECONDS * 1000) {
    throw new AppError('code_recently_sent', 'Wait a minute before asking for another code', 429);
  }
  if (recent.length >= OTP_MAX_PER_WINDOW) {
    throw new AppError(
      'too_many_codes',
      `Too many codes requested. Try again in ${String(OTP_WINDOW_MINUTES)} minutes.`,
      429,
    );
  }
}

/** Stores a fresh code (replacing any unused one) and returns it, for sending. */
async function issueCode(
  purpose: OtpPurpose,
  target: string,
  userId: string | null,
  now: Date,
): Promise<string> {
  const code = newCode();
  await repo.replaceOtpChallenge({
    purpose,
    target,
    userId,
    codeHash: hashCode(purpose, target, code),
    expiresAt: new Date(now.getTime() + OTP_TTL_MINUTES * 60_000),
    now,
  });
  return code;
}

/**
 * Checks a code and uses it up. Each try counts (committed even when the code is wrong);
 * after OTP_MAX_ATTEMPTS the code stops working. Returns false for any failure.
 */
async function redeemCode(
  purpose: OtpPurpose,
  target: string,
  userId: string | null,
  code: string,
  now: Date,
): Promise<boolean> {
  if (!looksLikeCode(code)) return false;
  const challenge = await repo.findLiveOtpChallenge(purpose, target, userId, now);
  if (!challenge) return false;
  if (!(await repo.useOtpAttempt(challenge.id, OTP_MAX_ATTEMPTS))) return false;
  if (!codeMatches(purpose, target, code, challenge.codeHash)) return false;
  return repo.consumeOtpChallenge(challenge.id, now);
}

async function sendOrFail(send: () => Promise<void>): Promise<void> {
  try {
    await send();
  } catch {
    throw new AppError('code_not_sent', "We couldn't send the code. Please try again.", 503);
  }
}

/**
 * Step 1 of patient sign-in (and sign-up): texts a code to the phone. The response is the
 * same whether or not an account exists. A phone that belongs to a staff or disabled account
 * gets no code, so patient sign-in can never open a staff account.
 */
export async function requestPatientLoginCode(
  phone: string,
  context: RequestContext,
): Promise<CodeSent> {
  const now = new Date();
  await assertCanSendCode('LOGIN', phone, now);
  const user = await repo.findUserByPhone(phone);
  const allowed = !user || (isPatient(user) && user.status === 'ACTIVE');

  const code = await withTransaction(async () => {
    const issued = allowed ? await issueCode('LOGIN', phone, null, now) : null;
    await record({
      actor: { type: 'PUBLIC' },
      action: 'auth.code_sent',
      resource: { type: 'user', id: user?.id ?? 'new' },
      metadata: { purpose: 'LOGIN', sent: allowed },
      context,
    });
    return issued;
  });
  if (code) {
    await sendOrFail(() =>
      deliver({
        template: 'login_code',
        params: { code, minutes: OTP_TTL_MINUTES },
        to: phone,
        userId: user?.id ?? null,
      }),
    );
  }
  return codeSent();
}

/**
 * Step 2 of patient sign-in: checks the code, creates the patient's account on first sign-in,
 * and starts a session. Every failure is the same invalid_code.
 */
export async function verifyPatientLoginCode(
  input: { phone: string; code: string },
  context: RequestContext,
): Promise<LoginResult> {
  const now = new Date();
  const fail = async (reason: string) => {
    await record({
      actor: { type: 'PUBLIC' },
      action: 'auth.login_failed',
      resource: { type: 'user', id: 'unknown' },
      metadata: { method: 'sms_code', reason },
      context,
    });
    return invalidCode();
  };

  if (!(await redeemCode('LOGIN', input.phone, null, input.code, now))) {
    throw await fail('wrong_or_expired_code');
  }

  const config = getConfig();
  const { token, hash } = newToken();
  const user = await withTransaction(async () => {
    const existing = await repo.findUserByPhone(input.phone);
    if (existing && (!isPatient(existing) || existing.status !== 'ACTIVE')) return null;
    const account =
      existing ??
      (await repo.insertUser({
        email: null,
        phone: input.phone,
        roles: ['PATIENT'],
        phoneVerifiedAt: now,
      }));
    await repo.markPhoneVerified(account.id, now);
    await repo.recordSuccessfulLogin(account.id, now);
    await repo.insertSession({
      tokenHash: hash,
      userId: account.id,
      idleExpiresAt: new Date(now.getTime() + config.SESSION_IDLE_DAYS_PATIENT * 86_400_000),
      absoluteExpiresAt: new Date(
        now.getTime() + config.SESSION_ABSOLUTE_DAYS_PATIENT * 86_400_000,
      ),
      ip: context.ip ?? null,
      userAgent: context.userAgent ?? null,
    });
    await record({
      actor: { type: 'PATIENT', userId: account.id },
      action: 'auth.login_succeeded',
      resource: { type: 'user', id: account.id },
      metadata: { method: 'sms_code', newAccount: !existing },
      context,
    });
    return account;
  });
  // Only reachable by a race (the phone became a staff account after the code was sent).
  if (!user) throw await fail('not_a_patient');
  return { token, user: toSignedInUser(user) };
}

function requirePatient(actor: Actor): string {
  if (actor.type !== 'PATIENT') throw new AppError('forbidden', 'For patients only', 403);
  return actor.userId;
}

/**
 * Emails a code to confirm the patient's address (ADR-0011: required before booking). Sent
 * even if another account uses the address: that's only revealed once the code proves the
 * caller owns it.
 */
export async function requestEmailCode(
  actor: Actor,
  email: string,
  context: RequestContext,
): Promise<CodeSent> {
  const userId = requirePatient(actor);
  const target = normalizeEmail(email);
  const now = new Date();
  await assertCanSendCode('EMAIL_VERIFY', target, now);
  const code = await withTransaction(async () => {
    const issued = await issueCode('EMAIL_VERIFY', target, userId, now);
    await record({
      actor,
      action: 'auth.code_sent',
      resource: { type: 'user', id: userId },
      metadata: { purpose: 'EMAIL_VERIFY', sent: true },
      context,
    });
    return issued;
  });
  await sendOrFail(() =>
    deliver({
      template: 'email_code',
      params: { code, minutes: OTP_TTL_MINUTES },
      to: target,
      userId,
    }),
  );
  return codeSent();
}

export async function verifyEmailCode(
  actor: Actor,
  input: { email: string; code: string },
  context: RequestContext,
): Promise<SignedInUser> {
  const userId = requirePatient(actor);
  const email = normalizeEmail(input.email);
  const now = new Date();
  if (!(await redeemCode('EMAIL_VERIFY', email, userId, input.code, now))) throw invalidCode();

  return withTransaction(async () => {
    const owner = await repo.findUserByEmail(email);
    if (owner && owner.id !== userId) {
      throw new AppError(
        'email_taken',
        'This email is already used by another account. Use a different one, or contact the clinic.',
        409,
      );
    }
    await repo.setVerifiedEmail(userId, email, now);
    await record({
      actor,
      action: 'auth.email_verified',
      resource: { type: 'user', id: userId },
      context,
    });
    const user = await repo.findUserById(userId);
    if (!user) throw new AppError('unauthenticated', 'Sign in to continue', 401);
    return toSignedInUser(user);
  });
}

/** For other modules' checks (e.g. booking requires a verified email, ADR-0011). */
export async function hasVerifiedEmail(userId: string): Promise<boolean> {
  return (await getVerifiedEmail(userId)) !== null;
}

// ---------------------------------------------------------------------------------------------
// Contacts, for other modules' notifications
// ---------------------------------------------------------------------------------------------

export interface Contact {
  phone: string;
  /** Verified email only; null otherwise. */
  email: string | null;
}

export async function getContact(userId: string): Promise<Contact | null> {
  const user = await repo.findUserById(userId);
  if (!user) return null;
  return { phone: user.phone, email: user.emailVerifiedAt ? user.email : null };
}

/** The user's verified email, or null (ADR-0011: booking requires one). */
export async function getVerifiedEmail(userId: string): Promise<string | null> {
  return (await getContact(userId))?.email ?? null;
}

/**
 * Emails every active admin. `summary` must contain IDs and codes only, never PHI. Throws if
 * any send fails, so a job that calls this is retried.
 */
export async function alertAdmins(summary: string): Promise<void> {
  const admins = (await repo.findActiveUsersWithRole('ADMIN')).filter((u) => u.email);
  for (const admin of admins) {
    await deliver({
      template: 'admin_alert',
      params: { summary },
      to: staffEmail(admin),
      userId: admin.id,
    });
  }
}
