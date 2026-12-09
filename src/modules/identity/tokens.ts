import { createHash, randomBytes } from 'node:crypto';

/**
 * Opaque secrets handed to a browser or emailed (session tokens, invite links).
 * 256 bits of randomness, base64url. Only the SHA-256 hash is stored: a database leak doesn't
 * reveal usable tokens, and the tokens are random enough that a fast hash is safe here
 * (unlike passwords, which use argon2id).
 */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Cheap shape check before touching the database: 32 bytes base64url = 43 characters. */
export function looksLikeToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}
