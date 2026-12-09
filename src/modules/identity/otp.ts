import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { getConfig } from '../../platform/config.js';

/**
 * One-time codes (domain-model.md §2.2). A 6-digit code has little entropy, so its stored
 * form is an HMAC with a server-side key (OTP_HMAC_KEY): a database leak alone doesn't let
 * anyone test candidate codes. The purpose and target are part of the MAC, so a code sent
 * for one phone or purpose never verifies another.
 */
export const OTP_LENGTH = 6;
export const OTP_TTL_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
/** Minimum gap between codes to the same target. */
export const OTP_RESEND_SECONDS = 60;
/** At most this many codes to one target per window. */
export const OTP_MAX_PER_WINDOW = 3;
export const OTP_WINDOW_MINUTES = 15;

export type OtpPurpose = 'LOGIN' | 'PHONE_VERIFY' | 'EMAIL_VERIFY';

export function newCode(): string {
  return String(randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
}

export function hashCode(purpose: OtpPurpose, target: string, code: string): string {
  return createHmac('sha256', getConfig().OTP_HMAC_KEY)
    .update(`${purpose}\n${target}\n${code}`, 'utf8')
    .digest('hex');
}

export function codeMatches(
  purpose: OtpPurpose,
  target: string,
  code: string,
  storedHash: string,
): boolean {
  const actual = Buffer.from(hashCode(purpose, target, code), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function looksLikeCode(value: string): boolean {
  return new RegExp(`^\\d{${String(OTP_LENGTH)}}$`).test(value);
}
