import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma 7 no longer loads .env itself. Local development only; CI and containers set real env vars.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

/**
 * Prisma reads every *.prisma file under src/ (recursively): the base file is
 * src/platform/schema.prisma and each module owns src/modules/<module>/<module>.prisma.
 *
 * MIGRATION_DATABASE_URL must connect as the schema OWNER role (it creates tables and grants).
 * The running application never uses it; it connects as the restricted app role (DATABASE_URL).
 */
export default defineConfig({
  schema: 'src',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.MIGRATION_DATABASE_URL ?? '',
  },
});
