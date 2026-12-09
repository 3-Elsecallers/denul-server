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
    },
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-db.ts'],
    // All test files share one database, and each test truncates it: run files one at a time.
    fileParallelism: false,
    // Starting the Postgres container can take a while on a cold Docker cache.
    hookTimeout: 120_000,
  },
});
