import type { PasswordSetupToken, RoleName, Session, User } from '../../generated/prisma/client.js';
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

export async function findUserByEmailOrPhone(
  email: string,
  phone: string,
): Promise<{ email: string; phone: string } | null> {
  return db().user.findFirst({
    where: { OR: [{ email }, { phone }] },
    select: { email: true, phone: true },
  });
}

export async function insertUser(data: {
  email: string;
  phone: string;
  roles: RoleName[];
}): Promise<UserWithRoles> {
  return db().user.create({
    data: {
      email: data.email,
      phone: data.phone,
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
