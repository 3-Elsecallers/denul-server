import pg from 'pg';
import { inject } from 'vitest';

/**
 * Test-only access to the database as the OWNER role, for housekeeping and for asserting on
 * stored rows. Application code under test never uses this; it goes through platform/db.
 */
let owner: pg.Client | undefined;

export async function ownerClient(): Promise<pg.Client> {
  if (!owner) {
    owner = new pg.Client({ connectionString: inject('ownerDatabaseUrl') });
    await owner.connect();
  }
  return owner;
}

export async function closeOwnerClient(): Promise<void> {
  await owner?.end();
  owner = undefined;
}

/** Empties every application table (keeps the migrations table). */
export async function truncateAll(): Promise<void> {
  const client = await ownerClient();
  const { rows } = await client.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
  );
  if (rows.length === 0) return;
  const tables = rows.map((r) => `"${r.tablename}"`).join(', ');
  await client.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
}

/** Runs a query as the restricted APP role (to assert what the app is and isn't allowed to do). */
export async function asAppRole<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  const client = new pg.Client({ connectionString: inject('appDatabaseUrl') });
  await client.connect();
  try {
    return await client.query<T>(sql, params);
  } finally {
    await client.end();
  }
}
