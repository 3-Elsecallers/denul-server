import { afterAll, beforeAll, beforeEach, inject } from 'vitest';
import { disconnectDb, initDb } from '../src/platform/db.js';
import { closeOwnerClient, truncateAll } from './helpers/db.js';

/**
 * Per test file: connect platform/db as the restricted app role, and start every test from
 * empty tables. Test files run one at a time (vitest.config.ts) because they share one database.
 */
beforeAll(() => {
  initDb(inject('appDatabaseUrl'));
});

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await disconnectDb();
  await closeOwnerClient();
});
