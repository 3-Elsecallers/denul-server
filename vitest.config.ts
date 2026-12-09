import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts', 'scripts/**/*.test.ts'],
    environment: 'node',
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      APP_ORIGIN: 'http://clinic.test',
      EMAIL_TRANSPORT: 'memory',
      SMS_TRANSPORT: 'memory',
      PAYMENT_GATEWAY: 'fake',
      // Test-only: webhook signatures in tests are made with this key.
      PAYSTACK_SECRET_KEY: 'sk_test_0000000000000000000000000000000000000000',
      // Fixed, test-only keys (32 bytes each).
      OTP_HMAC_KEY: 'dGVzdC1vdHAta2V5LS0tLS0tLS0tLS0tLS0tLS0tLS0=',
      GHANA_CARD_ENC_KEY: 'dGVzdC1nYy1lbmMta2V5LS0tLS0tLS0tLS0tLS0tLS0=',
      GHANA_CARD_HMAC_KEY: 'dGVzdC1nYy1obWFjLWtleS0tLS0tLS0tLS0tLS0tLS0=',
    },
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-db.ts'],
    // All test files share one database, and each test truncates it: run files one at a time.
    fileParallelism: false,
    // Starting the Postgres container can take a while on a cold Docker cache.
    hookTimeout: 120_000,
  },
});
