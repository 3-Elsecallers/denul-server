/* eslint-disable no-console -- CLI output */
/**
 * Prints pg-boss DDL for a hand-written Prisma migration, so pg-boss tables are created by the
 * schema OWNER at migration time and the app role never runs DDL (spec 000 §3.4).
 *
 *   pnpm tsx scripts/pgboss-sql.ts install           # fresh install (current pg-boss version)
 *   pnpm tsx scripts/pgboss-sql.ts upgrade <from>    # after bumping pg-boss: migrate from schema version <from>
 *
 * Paste the output into a new migration folder, followed by the grants block from the
 * "pgboss" migration. Current schema version: SELECT version FROM pgboss.version.
 */
import { getConstructionPlans, getMigrationPlans } from 'pg-boss';

const [command, from] = process.argv.slice(2);

if (command === 'install') {
  console.log(getConstructionPlans('pgboss', { createSchema: true }));
} else if (command === 'upgrade' && from) {
  console.log(getMigrationPlans('pgboss', Number(from)));
} else {
  console.error('usage: pgboss-sql.ts install | upgrade <fromVersion>');
  process.exit(1);
}
