import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Paystack signs each webhook with HMAC-SHA512 of the raw body, keyed with the secret key, in
 * the `x-paystack-signature` header (hex). Compared in constant time.
 */
export function signPaystackBody(rawBody: Buffer, secretKey: string): string {
  return createHmac('sha512', secretKey).update(rawBody).digest('hex');
}

export function isValidPaystackSignature(
  rawBody: Buffer | undefined,
  signature: string | undefined,
  secretKey: string | undefined,
): boolean {
  if (!rawBody || !signature || !secretKey || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  const expected = Buffer.from(signPaystackBody(rawBody, secretKey), 'hex');
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
