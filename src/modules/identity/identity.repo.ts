import type {
  OtpChallenge,
  OtpPurpose,
  PasswordSetupToken,
  RoleName,
  Session,
  User,
} from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export type { RoleName, User };

export type UserWithRoles = User & { roles: { role: RoleName }[] };

const withRoles = { roles: { select: { role: true } } } as const;

export async function findUserByEmail(email: string): Promise<UserWithRoles | null> {
  return db().user.findUnique({ where: { email }, include: withRoles });
}

export async function findUserById(id: string): Promise<UserWithRoles | null> {
  return db().user.findUnique({ where: { id }, include: withRoles });
}

export async function findUsersByIds(ids: string[]): Promise<UserWithRoles[]> {
  return db().user.findMany({ where: { id: { in: ids } }, include: withRoles });
}

export async function findUserByPhone(phone: string): Promise<UserWithRoles | null> {
  return db().user.findUnique({ where: { phone }, include: withRoles });
}

export async function findUserByEmailOrPhone(
  email: string,
  phone: string,
): Promise<{ email: string | null; phone: string } | null> {
  return db().user.findFirst({
    where: { OR: [{ email }, { phone }] },
    select: { email: true, phone: true },
  });
}

export async function insertUser(data: {
  email: string | null;
  phone: string;
  roles: RoleName[];
  phoneVerifiedAt?: Date;
}): Promise<UserWithRoles> {
  return db().user.create({
    data: {
      email: data.email,
      phone: data.phone,
      phoneVerifiedAt: data.phoneVerifiedAt ?? null,
      roles: { create: data.roles.map((role) => ({ role })) },
    },
    include: withRoles,
  });
}

/** Atomically adds one failed attempt and returns the new count (safe under concurrency). */
export async function incrementFailedLogins(userId: string): Promise<number> {
  const user = await db().user.update({
    where: { id: userId },
    data: { failedLoginCount: { increment: 1 } },
    select: { failedLoginCount: true },
  });
  return user.failedLoginCount;
}

export async function lockUser(userId: string, until: Date): Promise<void> {
  await db().user.update({
    where: { id: userId },
    data: { lockedUntil: until, failedLoginCount: 0 },
  });
}

export async function recordSuccessfulLogin(userId: string, at: Date): Promise<void> {
  await db().user.update({
    where: { id: userId },
    data: { lastLoginAt: at, failedLoginCount: 0, lockedUntil: null },
  });
}

export async function setPassword(userId: string, passwordHash: string, at: Date): Promise<void> {
  await db().user.update({
    where: { id: userId },
    data: {
      passwordHash,
      // The invite reached this inbox, so the address is verified.
      emailVerifiedAt: at,
      failedLoginCount: 0,
      lockedUntil: null,
    },
  });
}

export async function insertSession(data: {
  tokenHash: string;
  userId: string;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  ip: string | null;
  userAgent: string | null;
}): Promise<Session> {
  return db().session.create({ data });
}

/** A live session: not revoked, not expired, belonging to an active user. */
export async function findLiveSession(
  tokenHash: string,
  now: Date,
): Promise<(Session & { user: UserWithRoles }) | null> {
  return db().session.findFirst({
    where: {
      tokenHash,
      revokedAt: null,
      idleExpiresAt: { gt: now },
      absoluteExpiresAt: { gt: now },
      user: { status: 'ACTIVE' },
    },
    include: { user: { include: withRoles } },
  });
}

export async function touchSession(
  id: string,
  lastSeenAt: Date,
  idleExpiresAt: Date,
): Promise<void> {
  await db().session.update({ where: { id }, data: { lastSeenAt, idleExpiresAt } });
}

export async function revokeSession(id: string, at: Date): Promise<void> {
  await db().session.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: at } });
}

export async function revokeAllSessions(userId: string, at: Date): Promise<number> {
  const result = await db().session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: at },
  });
  return result.count;
}

/** Issuing a new invite makes any earlier, unused one worthless. */
export async function replacePasswordSetupToken(data: {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  now: Date;
}): Promise<void> {
  await db().passwordSetupToken.updateMany({
    where: { userId: data.userId, consumedAt: null },
    data: { consumedAt: data.now },
  });
  await db().passwordSetupToken.create({
    data: { userId: data.userId, tokenHash: data.tokenHash, expiresAt: data.expiresAt },
  });
}

/** The token's user if the token is unused and unexpired. Read-only. */
export async function findUsablePasswordSetupToken(
  tokenHash: string,
  now: Date,
): Promise<string | null> {
  const token = await db().passwordSetupToken.findFirst({
    where: { tokenHash, consumedAt: null, expiresAt: { gt: now } },
    select: { userId: true },
  });
  return token?.userId ?? null;
}

/**
 * Claims a usable token: marks it consumed in the same statement that checks it, so two
 * concurrent uses can't both succeed. Returns the token's user, or null.
 */
export async function consumePasswordSetupToken(
  tokenHash: string,
  now: Date,
): Promise<Pick<PasswordSetupToken, 'userId'> | null> {
  const token = await db().passwordSetupToken.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true },
  });
  if (!token) return null;
  const claimed = await db().passwordSetupToken.updateMany({
    where: { id: token.id, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  return claimed.count === 1 ? { userId: token.userId } : null;
}

export async function markPhoneVerified(userId: string, at: Date): Promise<void> {
  await db().user.updateMany({
    where: { id: userId, phoneVerifiedAt: null },
    data: { phoneVerifiedAt: at },
  });
}

export async function setVerifiedEmail(userId: string, email: string, at: Date): Promise<void> {
  await db().user.update({ where: { id: userId }, data: { email, emailVerifiedAt: at } });
}

// --- One-time codes --------------------------------------------------------------------------

export type { OtpChallenge };

/** Codes sent to a target since `since`, newest first (for the resend limits). */
export async function recentOtpChallenges(
  purpose: OtpPurpose,
  target: string,
  since: Date,
): Promise<Pick<OtpChallenge, 'createdAt'>[]> {
  return db().otpChallenge.findMany({
    where: { purpose, target, createdAt: { gte: since } },
    select: { createdAt: true },
    orderBy: { createdAt: 'desc' },
  });
}

/** A new code replaces any earlier unused one for the same purpose and target. */
export async function replaceOtpChallenge(data: {
  purpose: OtpPurpose;
  target: string;
  userId: string | null;
  codeHash: string;
  expiresAt: Date;
  now: Date;
}): Promise<void> {
  await db().otpChallenge.updateMany({
    where: { purpose: data.purpose, target: data.target, consumedAt: null },
    data: { consumedAt: data.now },
  });
  await db().otpChallenge.create({
    data: {
      purpose: data.purpose,
      target: data.target,
      userId: data.userId,
      codeHash: data.codeHash,
      expiresAt: data.expiresAt,
    },
  });
}

/** The live code for a target (unused, unexpired), if any. */
export async function findLiveOtpChallenge(
  purpose: OtpPurpose,
  target: string,
  userId: string | null,
  now: Date,
): Promise<OtpChallenge | null> {
  return db().otpChallenge.findFirst({
    where: { purpose, target, userId, consumedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * Counts one attempt, in a single conditional statement so concurrent guesses can't exceed
 * the limit. Returns false when the attempts are used up.
 */
export async function useOtpAttempt(id: string, maxAttempts: number): Promise<boolean> {
  const result = await db().otpChallenge.updateMany({
    where: { id, consumedAt: null, attempts: { lt: maxAttempts } },
    data: { attempts: { increment: 1 } },
  });
  return result.count === 1;
}

/** Marks the code used. False if another request used it first. */
export async function consumeOtpChallenge(id: string, at: Date): Promise<boolean> {
  const result = await db().otpChallenge.updateMany({
    where: { id, consumedAt: null },
    data: { consumedAt: at },
  });
  return result.count === 1;
}

export async function findActiveUsersWithRole(role: RoleName): Promise<UserWithRoles[]> {
  return db().user.findMany({
    where: { status: 'ACTIVE', roles: { some: { role } } },
    include: withRoles,
  });
}
