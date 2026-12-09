/* eslint-disable no-console -- CLI output */
/**
 * Writes openapi.json from the routes' Zod contracts (spec 000 §3.10).
 *   pnpm openapi:generate   # write the file (commit it)
 *   pnpm openapi:check      # CI: fail if the committed file is out of date
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/platform/logger.js';
import { generateOpenApiDocument } from '../src/platform/openapi.js';

// Building the app defines every route, which registers its contract.
createApp({ logger: createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' }) });

const file = join(import.meta.dirname, '..', 'openapi.json');
const generated = `${JSON.stringify(generateOpenApiDocument(), null, 2)}\n`;

if (process.argv.includes('--check')) {
  const committed = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (committed !== generated) {
    console.error(
      '✘ openapi.json is out of date. Run `pnpm openapi:generate` and commit the result.',
    );
    process.exit(1);
  }
  console.log('✔ openapi.json is up to date');
} else {
  writeFileSync(file, generated);
  console.log(`✔ wrote ${file}`);
}
