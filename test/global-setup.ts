import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

/**
 * Runs once per `vitest run` (spec 000 §3.11):
 * 1. starts a throwaway Postgres (same major version as production),
 * 2. applies the real migrations as the schema OWNER,
 * 3. creates a restricted app login in the denul_app role, exactly like production.
 *
 * App code under test connects as the restricted login, so grants (e.g. append-only audit_log)
 * are exercised for real. Tests use the owner URL only for housekeeping (truncation).
 */

declare module 'vitest' {
  export interface ProvidedContext {
    ownerDatabaseUrl: string;
    appDatabaseUrl: string;
  }
}

const APP_USER = 'denul_app_test';
const APP_PASSWORD = 'app_test_password';

let container: StartedPostgreSqlContainer | undefined;

export async function setup(project: TestProject): Promise<void> {
  container = await new PostgreSqlContainer('postgres:19-alpine')
    .withDatabase('denul')
    .withUsername('denul')
    .withPassword('owner_test_password')
    .start();

  const ownerUrl = container.getConnectionUri();

  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    env: { ...process.env, MIGRATION_DATABASE_URL: ownerUrl },
    stdio: 'pipe',
  });

  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  await client.query(`CREATE ROLE ${APP_USER} LOGIN PASSWORD '${APP_PASSWORD}' IN ROLE denul_app`);
  await client.end();

  const appUrl = new URL(ownerUrl);
  appUrl.username = APP_USER;
  appUrl.password = APP_PASSWORD;

  project.provide('ownerDatabaseUrl', ownerUrl);
  project.provide('appDatabaseUrl', appUrl.toString());
}

export async function teardown(): Promise<void> {
  await container?.stop();
}
