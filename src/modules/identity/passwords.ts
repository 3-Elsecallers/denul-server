import { hash, verify } from '@node-rs/argon2';
import { COMMON_PASSWORDS } from './common-passwords.js';

/**
 * Staff passwords: argon2id, OWASP-recommended parameters (19 MiB memory, 2 iterations,
 * 1 lane). Policy (decided 2026-12-09): 12–128 characters, no composition rules, not a common
 * password, and not built from the user's own email address (NIST SP 800-63B style).
 */
const ARGON2ID = 2; // Algorithm.Argon2id (a const enum, which isolatedModules can't import)
const OPTIONS = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false; // malformed hash: treat as a mismatch, never as a crash that leaks timing
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Spends the same time as a real check when there's no account (or it's locked), so response
 * times don't reveal which emails exist.
 */
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-constant-time');
  await verifyPassword(await dummyHash, password);
}

export type PasswordProblem = 'too_short' | 'too_long' | 'too_common' | 'contains_email';

const PROBLEM_MESSAGES: Record<PasswordProblem, string> = {
  too_short: `Use at least ${String(PASSWORD_MIN_LENGTH)} characters`,
  too_long: `Use at most ${String(PASSWORD_MAX_LENGTH)} characters`,
  too_common: 'This password is too common. Choose something less predictable',
  contains_email: "Don't use your email address in your password",
};

export function passwordProblemMessage(problem: PasswordProblem): string {
  return PROBLEM_MESSAGES[problem];
}

export function checkPasswordPolicy(password: string, email: string): PasswordProblem | null {
  const length = Array.from(password).length; // code points, not UTF-16 units
  if (length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (length > PASSWORD_MAX_LENGTH) return 'too_long';
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || new Set(lower).size <= 2) return 'too_common';
  const localPart = email.split('@')[0]?.toLowerCase() ?? '';
  if (localPart.length >= 4 && lower.includes(localPart)) return 'contains_email';
  return null;
}
