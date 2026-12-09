import type { Express } from 'express';
import request from 'supertest';
import { memoryOutbox } from '../../src/modules/notifications/notifications.service.js';
import { APP_ORIGIN, signInPatient } from './auth.js';

let counter = 0;

/** A patient who can book: signed in, email verified, registered with current policies. */
export async function readyPatient(
  app: Express,
): Promise<{ userId: string; phone: string; email: string; cookie: string }> {
  counter += 1;
  const patient = await signInPatient(app);
  const email = `patient${String(counter)}-${patient.phone.slice(-4)}@example.com`;
  const post = (path: string, body: object) =>
    request(app)
      .post(`/api/${path}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', patient.cookie)
      .send(body);

  await post('auth/email/code', { email });
  const code =
    memoryOutbox()
      .emails.filter((m) => m.to === email)
      .at(-1)
      ?.subject.slice(0, 6) ?? '';
  const verified = await post('auth/email/verify', { email, code });
  if (verified.status !== 200) throw new Error(`email verify failed: ${String(verified.status)}`);

  const registered = await post('patients/me', {
    fullName: 'Test Patient',
    dateOfBirth: '1990-01-01',
    sex: 'FEMALE',
    // Unique per patient: the phone is unique in the run.
    ghanaCard: `GHA-${patient.phone.slice(-6)}${String(counter % 1000).padStart(3, '0')}-1`,
    ghanaPostGps: 'GA-123-4567',
    city: 'Accra',
    acceptedPolicies: {
      termsVersion: '2026-12-01',
      privacyVersion: '2026-12-01',
      refundPolicyVersion: '2026-12-01',
    },
  });
  if (registered.status !== 201) throw new Error(`register failed: ${String(registered.status)}`);
  return { ...patient, email };
}
