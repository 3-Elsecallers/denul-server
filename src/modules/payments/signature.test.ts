import { describe, expect, it } from 'vitest';
import { isValidPaystackSignature, signPaystackBody } from './signature.js';

const KEY = 'sk_test_abc';
const body = Buffer.from('{"event":"charge.success","data":{"reference":"r1"}}');

describe('Paystack webhook signatures', () => {
  it('accepts the HMAC-SHA512 of the exact body', () => {
    expect(isValidPaystackSignature(body, signPaystackBody(body, KEY), KEY)).toBe(true);
  });

  it('rejects a changed body, another key, or a malformed or missing signature', () => {
    const sig = signPaystackBody(body, KEY);
    expect(isValidPaystackSignature(Buffer.from(`${body.toString()} `), sig, KEY)).toBe(false);
    expect(isValidPaystackSignature(body, signPaystackBody(body, 'sk_test_other'), KEY)).toBe(
      false,
    );
    expect(isValidPaystackSignature(body, sig.slice(0, -2), KEY)).toBe(false);
    expect(isValidPaystackSignature(body, 'zz'.repeat(64), KEY)).toBe(false);
    expect(isValidPaystackSignature(body, undefined, KEY)).toBe(false);
    expect(isValidPaystackSignature(body, sig, undefined)).toBe(false);
  });
});
