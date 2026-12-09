import { afterAll, beforeAll, beforeEach, inject } from 'vitest';
import { loadConfig } from '../src/platform/config.js';
import { disconnectDb, initDb } from '../src/platform/db.js';
import { closeOwnerClient, truncateAll } from './helpers/db.js';

/**
 * Per test file: connect platform/db as the restricted app role, and start every test from
 * empty tables. Test files run one at a time (vitest.config.ts) because they share one database.
 */
beforeAll(() => {
  const config = loadConfig({ ...process.env, DATABASE_URL: inject('appDatabaseUrl') });
  initDb(config.DATABASE_URL);
});

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await disconnectDb();
  await closeOwnerClient();
});
