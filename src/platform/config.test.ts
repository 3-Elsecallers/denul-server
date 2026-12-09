import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const required = {
  DATABASE_URL: 'postgresql://app:pw@localhost:5432/denul',
  APP_ORIGIN: 'https://clinic.example/some/path',
  OTP_HMAC_KEY: Buffer.alloc(32, 1).toString('base64'),
  GHANA_CARD_ENC_KEY: Buffer.alloc(32, 2).toString('base64'),
  GHANA_CARD_HMAC_KEY: Buffer.alloc(32, 3).toString('base64'),
  PAYSTACK_SECRET_KEY: 'sk_test_abc123',
};

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig(required)).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      LOG_LEVEL: 'info',
      DATABASE_URL: required.DATABASE_URL,
      APP_ORIGIN: 'https://clinic.example', // reduced to the origin
      COOKIE_SECURE: true,
      SESSION_IDLE_MINUTES_STAFF: 30,
      SESSION_ABSOLUTE_HOURS_STAFF: 12,
      SESSION_IDLE_DAYS_PATIENT: 7,
      SESSION_ABSOLUTE_DAYS_PATIENT: 30,
      OTP_HMAC_KEY: Buffer.alloc(32, 1),
      GHANA_CARD_ENC_KEY: Buffer.alloc(32, 2),
      GHANA_CARD_HMAC_KEY: Buffer.alloc(32, 3),
      EMAIL_TRANSPORT: 'smtp',
      SMS_TRANSPORT: 'mailpit',
      SMTP_HOST: 'localhost',
      SMTP_PORT: 1025,
      SMTP_SECURE: false,
      MAIL_FROM: 'Clinic <no-reply@localhost>',
      PAYMENT_GATEWAY: 'paystack',
      PAYSTACK_SECRET_KEY: 'sk_test_abc123',
      PAYSTACK_BASE_URL: 'https://api.paystack.co',
      MEETING_PROVIDER: 'fake',
    });
  });

  it('requires 32-byte secret keys, without echoing them', () => {
    const short = Buffer.alloc(16, 9).toString('base64');
    expect(() => loadConfig({ ...required, OTP_HMAC_KEY: short })).toThrow(
      /OTP_HMAC_KEY: must be 32/,
    );
    expect(() => loadConfig({ ...required, OTP_HMAC_KEY: short })).not.toThrow(short);
  });

  it('requires a Paystack secret key for the Paystack gateway, and never echoes it', () => {
    expect(() => loadConfig({ ...required, PAYSTACK_SECRET_KEY: '' })).toThrow(/required when/);
    expect(() => loadConfig({ ...required, PAYSTACK_SECRET_KEY: undefined })).toThrow(
      /PAYSTACK_SECRET_KEY: required when PAYMENT_GATEWAY=paystack/,
    );
    expect(() => loadConfig({ ...required, PAYSTACK_SECRET_KEY: 'pk_test_public' })).toThrow(
      /PAYSTACK_SECRET_KEY/,
    );
    expect(() => loadConfig({ ...required, PAYSTACK_SECRET_KEY: 'pk_test_public' })).not.toThrow(
      'pk_test_public',
    );
    expect(
      loadConfig({ ...required, PAYMENT_GATEWAY: 'fake', PAYSTACK_SECRET_KEY: undefined })
        .PAYMENT_GATEWAY,
    ).toBe('fake');
  });

  it('refuses the fake payment gateway in production', () => {
    expect(() =>
      loadConfig({ ...required, NODE_ENV: 'production', PAYMENT_GATEWAY: 'fake' }),
    ).toThrow(/PAYMENT_GATEWAY: the fake gateway is not allowed in production/);
  });

  it('requires APP_ORIGIN', () => {
    expect(() => loadConfig({ ...required, APP_ORIGIN: undefined })).toThrow(/APP_ORIGIN/);
  });

  it('parses COOKIE_SECURE strictly', () => {
    expect(loadConfig({ ...required, COOKIE_SECURE: 'false' }).COOKIE_SECURE).toBe(false);
    expect(() => loadConfig({ ...required, COOKIE_SECURE: 'yes' })).toThrow(/COOKIE_SECURE/);
  });

  it('coerces PORT from a string', () => {
    expect(loadConfig({ ...required, PORT: '8081' }).PORT).toBe(8081);
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-postgres DATABASE_URL without echoing it', () => {
    expect(() => loadConfig({ DATABASE_URL: 'mysql://u:s3cret@h/db' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: 'mysql://u:s3cret@h/db' })).not.toThrow(/s3cret/);
  });

  it('rejects invalid values, naming the variable but not echoing the value', () => {
    let error: unknown;
    try {
      loadConfig({ ...required, PORT: 'not-a-port-s3cret' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain('PORT');
    expect((error as Error).message).not.toContain('s3cret');
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => loadConfig({ ...required, NODE_ENV: 'staging' })).toThrow(ConfigError);
  });
});
