import { hash } from '@node-rs/argon2';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, inject } from 'vitest';
import { jobDefinitions } from '../../src/job-registry.js';
import { createApp } from '../../src/app.js';
import { configureClinic } from '../../src/modules/clinic-config/clinic-config.service.js';
import { createStaffMember } from '../../src/modules/staff/staff.service.js';
import type { StaffRole } from '../../src/platform/actor.js';
import { startJobs, stopJobs } from '../../src/platform/jobs.js';
import { createLogger } from '../../src/platform/logger.js';
import { ownerClient } from './db.js';

/**
 * Helpers for tests that sign in (spec 000 §3.11). Staff are created through the real service
 * and signed in through the real login endpoint; only the password is set directly (the invite
 * flow has its own tests).
 */

export const APP_ORIGIN = 'http://clinic.test'; // matches vitest.config.ts
export const PASSWORD = 'correct horse battery staple';

export function testApp(): Express {
  return createApp({ logger: createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' }) });
}

/** Starts pg-boss as a producer for this test file, so services can enqueue jobs. */
export function useJobs(): void {
  beforeAll(async () => {
    await startJobs({
      connectionString: inject('appDatabaseUrl'),
      logger: createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' }),
      mode: 'producer',
      definitions: jobDefinitions,
    });
  });
  afterAll(async () => {
    await stopJobs();
  });
}

let counter = 0;

export interface TestStaff {
  userId: string;
  email: string;
}

/** Creates a staff member (status: invited) through the staff service. */
export async function createStaff(
  roles: StaffRole[],
  overrides: { email?: string; password?: string | null } = {},
): Promise<TestStaff> {
  counter += 1;
  const email = overrides.email ?? `staff${String(counter)}@clinic.test`;
  const regulated = roles.includes('DOCTOR')
    ? { registrationBody: 'MDC' as const, registrationNumber: `MDC/${String(counter)}` }
    : roles.includes('PHARMACIST')
      ? {
          registrationBody: 'PHARMACY_COUNCIL' as const,
          registrationNumber: `PC/${String(counter)}`,
        }
      : { registrationBody: 'NONE' as const };
  const member = await createStaffMember(
    { type: 'SYSTEM', job: 'test' },
    {
      email,
      phone: `+23320${String(1_000_000 + counter).padStart(7, '0')}`,
      fullName: `Staff ${String(counter)}`,
      roles,
      ...regulated,
    },
  );
  const password = overrides.password === undefined ? PASSWORD : overrides.password;
  if (password !== null) await setPasswordDirectly(member.userId, password);
  return { userId: member.userId, email };
}

export async function setPasswordDirectly(userId: string, password: string): Promise<void> {
  const passwordHash = await hash(password, { memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  await (
    await ownerClient()
  ).query('UPDATE "user" SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);
}

/** Signs in through POST /api/auth/staff/login and returns the `Cookie` header value. */
export async function signIn(app: Express, email: string, password = PASSWORD): Promise<string> {
  const res = await request(app)
    .post('/api/auth/staff/login')
    .set('Origin', APP_ORIGIN)
    .send({ email, password });
  if (res.status !== 200) throw new Error(`sign-in failed: ${String(res.status)}`);
  return sessionCookieFrom(res.headers['set-cookie']);
}

export function sessionCookieFrom(setCookie: unknown): string {
  const headers = Array.isArray(setCookie) ? (setCookie as string[]) : [];
  const sid = headers.find((h) => h.startsWith('sid='));
  if (!sid) throw new Error('no sid cookie set');
  return sid.split(';')[0] ?? '';
}

export async function signedInAs(
  app: Express,
  roles: StaffRole[],
): Promise<TestStaff & { cookie: string }> {
  const staff = await createStaff(roles);
  return { ...staff, cookie: await signIn(app, staff.email) };
}

export async function configureTestClinic(): Promise<void> {
  await configureClinic(
    { type: 'SYSTEM', job: 'test' },
    {
      clinicName: 'Test Clinic',
      legalName: 'Test Clinic Ltd.',
      logoUrl: null,
      primaryColor: '#345288',
      accentColor: '#5B8DB8',
      contactPhone: '+233200000000',
      contactEmail: 'hello@clinic.test',
      address: '1 Test Street, Accra',
      termsVersion: '2026-12-01',
      privacyVersion: '2026-12-01',
      refundPolicyVersion: '2026-12-01',
    },
  );
}
