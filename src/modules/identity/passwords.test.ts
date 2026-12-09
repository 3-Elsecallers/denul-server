import { describe, expect, it } from 'vitest';
import { checkPasswordPolicy, hashPassword, verifyPassword } from './passwords.js';

describe('password policy (12–128, not common, not the email)', () => {
  const email = 'ama.boateng@clinic.test';

  it.each([
    ['eleven char', 'too_short'],
    ['x'.repeat(129) + 'yz', 'too_long'],
    ['password1234', 'too_common'],
    ['PASSWORD1234', 'too_common'],
    ['abababababababab', 'too_common'],
    ['my name is ama.boateng', 'contains_email'],
  ])('%s → %s', (password, problem) => {
    expect(checkPasswordPolicy(password, email)).toBe(problem);
  });

  it('accepts a long passphrase with no composition rules', () => {
    expect(checkPasswordPolicy('correct horse battery staple', email)).toBeNull();
  });

  it('counts characters, not UTF-16 units', () => {
    expect(checkPasswordPolicy('🔒'.repeat(11), email)).toBe('too_short');
  });
});

describe('argon2id hashing', () => {
  it('verifies the right password only', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(hash, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(hash, 'correct horse battery stapl')).toBe(false);
  });

  it('treats a malformed hash as a mismatch', async () => {
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });
});
