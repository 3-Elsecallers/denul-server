import { describe, expect, it } from 'vitest';
import { PhoneSchema, normalizePhone } from './phone.js';

describe('normalizePhone', () => {
  it.each([
    ['024 400 0111', '+233244000111'],
    ['0244000111', '+233244000111'],
    ['+233 24 400 0111', '+233244000111'],
    ['233244000111', '+233244000111'],
    ['00233244000111', '+233244000111'],
    ['(024) 400-0111', '+233244000111'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });
});

describe('PhoneSchema', () => {
  it('rejects what is not a phone number', () => {
    for (const bad of ['024400011', '12345', 'call me', '+0244000111']) {
      expect(PhoneSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});
