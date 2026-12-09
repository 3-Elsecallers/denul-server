import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { getConfig } from '../../platform/config.js';

/**
 * Ghana Card numbers (ADR-0017). Format-checked only (no NIA lookup in v1).
 *
 * - Encrypted with AES-256-GCM (GHANA_CARD_ENC_KEY), with the user ID as associated data, so a
 *   ciphertext copied onto another patient's row fails to decrypt.
 * - Looked up by HMAC-SHA256 (GHANA_CARD_HMAC_KEY, a separate key): duplicates are found
 *   without decrypting, and the hash is useless without the key.
 * - Stored form: "v1." + base64url(iv | ciphertext | tag). The version allows key rotation.
 */
export const GHANA_CARD_PATTERN = /^GHA-\d{9}-\d$/;

export function normalizeGhanaCard(input: string): string {
  return input.trim().toUpperCase().replace(/\s+/g, '');
}

export function hashGhanaCard(normalized: string): string {
  return createHmac('sha256', getConfig().GHANA_CARD_HMAC_KEY)
    .update(normalized, 'utf8')
    .digest('hex');
}

export function encryptGhanaCard(normalized: string, userId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getConfig().GHANA_CARD_ENC_KEY, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(normalized, 'utf8'), cipher.final()]);
  return `v1.${Buffer.concat([iv, ciphertext, cipher.getAuthTag()]).toString('base64url')}`;
}

export function decryptGhanaCard(stored: string, userId: string): string {
  if (!stored.startsWith('v1.')) throw new Error('Unknown Ghana Card encryption version');
  const raw = Buffer.from(stored.slice(3), 'base64url');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    getConfig().GHANA_CARD_ENC_KEY,
    raw.subarray(0, 12),
  );
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([
    decipher.update(raw.subarray(12, raw.length - 16)),
    decipher.final(),
  ]).toString('utf8');
}

/** "GHA-123456789-0" → "GHA-•••••••89-0": safe to display. */
export function maskGhanaCard(normalized: string): string {
  return `GHA-${'•'.repeat(7)}${normalized.slice(11, 13)}-${normalized.slice(14)}`;
}
