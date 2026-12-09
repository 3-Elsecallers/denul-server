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
import { hashToken, looksLikeToken, newToken } from './tokens.js';

/**
 * Identity module: public interface. Accounts, roles, staff login, sessions and invites
 * (spec 000 §3.6; decisions of 2026-12-09: emailed invite links, 15-minute lock after 5
 * failed logins, NIST-style password policy).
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

function toSignedInUser(user: repo.UserWithRoles): SignedInUser {
  return { userId: user.id, email: user.email, roles: user.roles.map((r) => r.role) };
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
  if (roles.length === 0) return null; // patient sessions arrive in M8

  if (now.getTime() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    const idle = new Date(now.getTime() + getConfig().SESSION_IDLE_MINUTES_STAFF * 60_000);
    const capped = idle < session.absoluteExpiresAt ? idle : session.absoluteExpiresAt;
    await repo.touchSession(session.id, now, capped);
  }
  return {
    actor: { type: primaryStaffRole(roles), userId: session.user.id, roles },
    sessionId: session.id,
  };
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
    email: user.email,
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
    to: user.email,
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
    to: user.email,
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

  const problem = checkPasswordPolicy(input.password, preview.email);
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
