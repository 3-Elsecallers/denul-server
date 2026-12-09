/* eslint-disable no-console -- CLI output */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  configureClinic,
  saveConsultationType,
  type ConfigureClinicInput,
  type SaveConsultationTypeInput,
} from '../modules/clinic-config/clinic-config.service.js';
import type { Actor } from '../platform/actor.js';
import { loadConfig, loadLocalEnvFile } from '../platform/config.js';
import { disconnectDb, initDb } from '../platform/db.js';

/**
 * Sets up (or updates) a clinic from a JSON file. Idempotent: safe to run again after edits.
 *
 *   pnpm seed seed/clinic.example.json                       # local
 *   node dist/cli/seed.js /seed/clinic.json                  # in the server container
 *
 * Field rules are enforced by the clinic-config service; this only checks the file's shape.
 * The first admin account is added here in M6.
 */
const SeedFileSchema = z.object({
  clinic: z.record(z.string(), z.unknown()),
  consultationTypes: z.array(z.record(z.string(), z.unknown())).min(1),
});

const path = process.argv[2];
if (!path) {
  console.error('usage: seed <path-to-clinic.json>');
  process.exit(1);
}

loadLocalEnvFile();
const config = loadConfig();
initDb(config.DATABASE_URL);

const actor: Actor = { type: 'SYSTEM', job: 'seed' };

try {
  const file = SeedFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const settings = await configureClinic(actor, file.clinic as ConfigureClinicInput);
  console.log(`✔ clinic configured: ${settings.clinicName}`);
  for (const type of file.consultationTypes) {
    const saved = await saveConsultationType(actor, type as SaveConsultationTypeInput);
    console.log(`✔ consultation type: ${saved.name} (GHS ${(saved.feePesewas / 100).toFixed(2)})`);
  }
} catch (err) {
  if (err instanceof z.ZodError) {
    console.error('✘ seed file is invalid:');
    for (const issue of err.issues) console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  } else {
    console.error('✘ seed failed:', err instanceof Error ? err.message : err);
  }
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
