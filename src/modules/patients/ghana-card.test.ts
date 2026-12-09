import { describe, expect, it } from 'vitest';
import {
  decryptGhanaCard,
  encryptGhanaCard,
  GHANA_CARD_PATTERN,
  hashGhanaCard,
  maskGhanaCard,
  normalizeGhanaCard,
} from './ghana-card.js';

const CARD = 'GHA-123456789-0';
const USER = '0193a1b2-0000-7000-8000-000000000001';

describe('Ghana Card handling (ADR-0017)', () => {
  it('normalizes and validates the format', () => {
    expect(normalizeGhanaCard(' gha-123456789-0 ')).toBe(CARD);
    expect(GHANA_CARD_PATTERN.test(CARD)).toBe(true);
    for (const bad of ['GHA-12345678-0', 'GHA-123456789-01', 'GH-123456789-0', '123456789']) {
      expect(GHANA_CARD_PATTERN.test(bad), bad).toBe(false);
    }
  });

  it('encrypts to a versioned ciphertext that never contains the number', () => {
    const stored = encryptGhanaCard(CARD, USER);
    expect(stored).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(stored).not.toContain('123456789');
    expect(encryptGhanaCard(CARD, USER)).not.toBe(stored); // fresh IV each time
    expect(decryptGhanaCard(stored, USER)).toBe(CARD);
  });

  it('refuses a ciphertext moved to another user', () => {
    const stored = encryptGhanaCard(CARD, USER);
    expect(() => decryptGhanaCard(stored, '0193a1b2-0000-7000-8000-000000000002')).toThrow();
  });

  it('refuses a tampered ciphertext', () => {
    const stored = encryptGhanaCard(CARD, USER);
    const flipped = stored.slice(0, -2) + (stored.endsWith('A') ? 'BA' : 'AA');
    expect(() => decryptGhanaCard(flipped, USER)).toThrow();
  });

  it('hashes deterministically (for duplicates) without revealing the number', () => {
    expect(hashGhanaCard(CARD)).toBe(hashGhanaCard(CARD));
    expect(hashGhanaCard(CARD)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashGhanaCard('GHA-123456789-1')).not.toBe(hashGhanaCard(CARD));
  });

  it('masks for display', () => {
    expect(maskGhanaCard(CARD)).toBe('GHA-•••••••89-0');
  });
});
