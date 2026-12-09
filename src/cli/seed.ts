/* eslint-disable no-console -- CLI output */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { jobDefinitions } from '../job-registry.js';
import {
  configureClinic,
  saveConsultationType,
  type ConfigureClinicInput,
  type SaveConsultationTypeInput,
} from '../modules/clinic-config/clinic-config.service.js';
import { createStaffMember, listStaff } from '../modules/staff/staff.service.js';
import type { Actor } from '../platform/actor.js';
import { loadConfig, loadLocalEnvFile } from '../platform/config.js';
import { disconnectDb, initDb } from '../platform/db.js';
import { startJobs, stopJobs } from '../platform/jobs.js';
import { createLogger } from '../platform/logger.js';

/**
 * Sets up (or updates) a clinic from a JSON file. Idempotent: safe to run again after edits.
 *
 *   pnpm seed seed/clinic.example.json                       # local
 *   node dist/cli/seed.js /seed/clinic.json                  # in the server container
 *
 * Field rules are enforced by the services; this only checks the file's shape.
 * The first admin is created once (matched by email) and emailed a set-password link by the
 * worker, so the worker must be running for the email to go out.
 */
const SeedFileSchema = z.object({
  clinic: z.record(z.string(), z.unknown()),
  consultationTypes: z.array(z.record(z.string(), z.unknown())).min(1),
  admin: z.object({ email: z.string(), phone: z.string(), fullName: z.string() }).optional(),
});

const path = process.argv[2];
if (!path) {
  console.error('usage: seed <path-to-clinic.json>');
  process.exit(1);
}

loadLocalEnvFile();
const config = loadConfig();
initDb(config.DATABASE_URL);
await startJobs({
  connectionString: config.DATABASE_URL,
  logger: createLogger({ ...config, LOG_LEVEL: 'warn' }),
  mode: 'producer',
  definitions: jobDefinitions,
});

const actor: Actor = { type: 'SYSTEM', job: 'seed' };

try {
  const file = SeedFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const settings = await configureClinic(actor, file.clinic as ConfigureClinicInput);
  console.log(`✔ clinic configured: ${settings.clinicName}`);
  for (const type of file.consultationTypes) {
    const saved = await saveConsultationType(actor, type as SaveConsultationTypeInput);
    console.log(`✔ consultation type: ${saved.name} (GHS ${(saved.feePesewas / 100).toFixed(2)})`);
  }
  if (file.admin) {
    const email = file.admin.email.trim().toLowerCase();
    const existing = (await listStaff()).find((member) => member.email === email);
    if (existing) {
      console.log(`✔ admin already exists (${existing.status})`);
    } else {
      await createStaffMember(actor, {
        ...file.admin,
        roles: ['ADMIN'],
        registrationBody: 'NONE',
      });
      console.log('✔ admin created: a set-password link is being emailed (check Mailpit locally)');
    }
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
  await stopJobs();
  await disconnectDb();
}
