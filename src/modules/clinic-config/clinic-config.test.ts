import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { describe, expect, inject, it } from 'vitest';
import { asAppRole, ownerClient } from '../../../test/helpers/db.js';
import { createApp } from '../../app.js';
import { createLogger } from '../../platform/logger.js';
import { z } from '../../platform/zod.js';
import {
  configureClinic,
  getSettings,
  listActiveConsultationTypes,
  saveConsultationType,
  type ConfigureClinicInput,
} from './clinic-config.service.js';

const app = createApp({ logger: createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' }) });
const system = { type: 'SYSTEM' as const, job: 'test' };

const clinic: ConfigureClinicInput = {
  clinicName: 'Test Clinic',
  legalName: 'Test Clinic Ltd.',
  logoUrl: null,
  primaryColor: '#0F766E',
  accentColor: '#F59E0B',
  contactPhone: '+233200000000',
  contactEmail: 'hello@test-clinic.test',
  address: '1 Test Street, Accra',
  termsVersion: '2026-12-01',
  privacyVersion: '2026-12-01',
  refundPolicyVersion: '2026-12-01',
};

describe('GET /api/clinic', () => {
  it('is 503 clinic_not_configured before setup', async () => {
    const res = await request(app).get('/api/clinic');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: { code: 'clinic_not_configured', message: 'The clinic has not been set up yet' },
    });
  });

  it('returns only the public profile, never internal settings', async () => {
    await configureClinic(system, clinic);
    const res = await request(app).get('/api/clinic');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      clinicName: 'Test Clinic',
      logoUrl: null,
      primaryColor: '#0F766E',
      accentColor: '#F59E0B',
      contactPhone: '+233200000000',
      contactEmail: 'hello@test-clinic.test',
      address: '1 Test Street, Accra',
      policies: {
        termsVersion: '2026-12-01',
        privacyVersion: '2026-12-01',
        refundPolicyVersion: '2026-12-01',
      },
    });
  });
});

describe('configureClinic', () => {
  it('applies defaults for operational settings and is idempotent (one row, updated in place)', async () => {
    await configureClinic(system, clinic);
    await configureClinic(system, {
      ...clinic,
      clinicName: 'Renamed Clinic',
      noShowGraceMinutes: 20,
    });

    const settings = await getSettings();
    expect(settings.clinicName).toBe('Renamed Clinic');
    expect(settings.noShowGraceMinutes).toBe(20);
    expect(settings.bookingHoldMinutes).toBe(10); // default
    const { rows } = await (await ownerClient()).query('SELECT id FROM clinic_settings');
    expect(rows).toHaveLength(1);
  });

  it('is audited', async () => {
    await configureClinic(system, clinic);
    const { rows } = await (
      await ownerClient()
    ).query<{ action: string; actor_type: string }>('SELECT action, actor_type FROM audit_log');
    expect(rows).toEqual([{ action: 'clinic.configured', actor_type: 'SYSTEM' }]);
  });

  it('rejects invalid values before touching the database', async () => {
    await expect(
      configureClinic(system, { ...clinic, primaryColor: 'teal' }),
    ).rejects.toBeInstanceOf(z.ZodError);
    await expect(
      configureClinic(system, { ...clinic, contactPhone: '0200000000' }),
    ).rejects.toBeInstanceOf(z.ZodError);
  });
});

describe('consultation types', () => {
  it('upserts by name and lists only active types', async () => {
    await saveConsultationType(system, { name: 'General', durationMinutes: 20, feePesewas: 15000 });
    await saveConsultationType(system, { name: 'General', durationMinutes: 30, feePesewas: 20000 });
    await saveConsultationType(system, {
      name: 'Retired',
      durationMinutes: 20,
      feePesewas: 0,
      isActive: false,
    });

    const active = await listActiveConsultationTypes();
    expect(active.map((t) => [t.name, t.durationMinutes, t.feePesewas])).toEqual([
      ['General', 30, 20000],
    ]);
  });

  it('GET /api/consultation-types lists active types publicly', async () => {
    await saveConsultationType(system, { name: 'General', durationMinutes: 20, feePesewas: 15000 });
    await saveConsultationType(system, {
      name: 'Retired',
      durationMinutes: 20,
      feePesewas: 0,
      isActive: false,
    });
    const res = await request(app).get('/api/consultation-types');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          id: expect.any(String) as string,
          name: 'General',
          description: null,
          durationMinutes: 20,
          feePesewas: 15000,
        },
      ],
    });
  });
});

describe('database constraints (defence in depth, as the app role)', () => {
  it('allows only one clinic_settings row', async () => {
    await configureClinic(system, clinic);
    await expect(
      asAppRole(
        `INSERT INTO clinic_settings (id, clinic_name, legal_name, primary_color, accent_color,
           contact_phone, contact_email, address, terms_version, privacy_version,
           refund_policy_version, updated_at)
         SELECT 2, clinic_name, legal_name, primary_color, accent_color, contact_phone,
           contact_email, address, terms_version, privacy_version, refund_policy_version, now()
         FROM clinic_settings`,
      ),
    ).rejects.toMatchObject({ code: '23514' }); // check_violation
  });

  it('rejects a negative fee', async () => {
    await expect(
      asAppRole(
        `INSERT INTO consultation_type (name, duration_minutes, fee_pesewas, updated_at)
         VALUES ('Bad', 20, -1, now())`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('seed command', () => {
  it('sets up a clinic from the example file, and can run again', async () => {
    const run = () =>
      promisify(execFile)('pnpm', ['exec', 'tsx', 'src/cli/seed.ts', 'seed/clinic.example.json'], {
        cwd: join(import.meta.dirname, '..', '..', '..'),
        env: { ...process.env, DATABASE_URL: inject('appDatabaseUrl'), NODE_ENV: 'test' },
      });

    const first = await run();
    expect(first.stdout).toContain('clinic configured: Example Family Clinic');
    await run();

    const res = await request(app).get('/api/clinic');
    expect((res.body as { clinicName: string }).clinicName).toBe('Example Family Clinic');
    expect(await listActiveConsultationTypes()).toHaveLength(1);
  });
});
