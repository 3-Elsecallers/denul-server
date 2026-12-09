import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  APP_ORIGIN,
  configureTestClinic,
  signedInAs,
  signInPatient,
  testApp,
  useJobs,
} from '../../../test/helpers/auth.js';
import { asAppRole, ownerClient } from '../../../test/helpers/db.js';
import { addDays, localDateOf } from '../../platform/time.js';
import { decryptGhanaCard } from './ghana-card.js';

useJobs();
let app = testApp();
beforeEach(async () => {
  app = testApp();
  await configureTestClinic();
});

const POLICIES = {
  termsVersion: '2026-12-01',
  privacyVersion: '2026-12-01',
  refundPolicyVersion: '2026-12-01',
};

let cardCounter = 100_000_000;
const newCard = () => `GHA-${String((cardCounter += 1))}-4`;

const registration = (overrides: object = {}) => ({
  fullName: 'Ama Owusu',
  dateOfBirth: '1990-04-12',
  sex: 'FEMALE',
  ghanaCard: newCard(),
  ghanaPostGps: 'ga-492-3954',
  addressLandmark: 'Opposite the Shell station',
  city: 'Accra',
  acceptedPolicies: POLICIES,
  ...overrides,
});

const register = (cookie: string, body: object) =>
  request(app).post('/api/patients/me').set('Origin', APP_ORIGIN).set('Cookie', cookie).send(body);

const errorCode = (res: request.Response) => (res.body as { error: { code: string } }).error.code;

describe('POST /api/patients/me', () => {
  it('registers: profile, encrypted Ghana Card, consents and an audit entry', async () => {
    const patient = await signInPatient(app);
    const card = 'GHA-723456789-0';
    const res = await register(patient.cookie, registration({ ghanaCard: ' gha-723456789-0 ' }));

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      patientId: expect.any(String) as string,
      fullName: 'Ama Owusu',
      dateOfBirth: '1990-04-12',
      sex: 'FEMALE',
      ghanaCardMasked: 'GHA-•••••••89-0',
      ghanaPostGps: 'GA-492-3954',
      addressLandmark: 'Opposite the Shell station',
      city: 'Accra',
      policiesCurrent: true,
    });
    expect(JSON.stringify(res.body)).not.toContain('723456789');

    const db = await ownerClient();
    const { rows } = await db.query<{ ghana_card_encrypted: string; ghana_card_hash: string }>(
      'SELECT ghana_card_encrypted, ghana_card_hash FROM patient',
    );
    const row = rows[0];
    expect(row?.ghana_card_encrypted).not.toContain('723456789');
    expect(decryptGhanaCard(row?.ghana_card_encrypted ?? '', patient.userId)).toBe(card);

    const consents = await db.query<{ type: string; version: string; ip: string | null }>(
      'SELECT type, version, ip FROM consent ORDER BY type',
    );
    expect(consents.rows.map((c) => c.type).sort()).toEqual(
      ['TERMS', 'PRIVACY', 'DATA_PROCESSING', 'REFUND_POLICY'].sort(),
    );
    expect(consents.rows.every((c) => c.version === '2026-12-01' && c.ip)).toBe(true);

    const audit = await db.query('SELECT 1 FROM audit_log WHERE action = $1', [
      'patient.registered',
    ]);
    expect(audit.rowCount).toBe(1);
  });

  it('rejects a duplicate Ghana Card without saying it is registered (no enumeration)', async () => {
    const card = newCard();
    const first = await signInPatient(app);
    expect((await register(first.cookie, registration({ ghanaCard: card }))).status).toBe(201);

    const second = await signInPatient(app);
    const res = await register(second.cookie, registration({ ghanaCard: card.toLowerCase() }));
    expect(res.status).toBe(422);
    expect(errorCode(res)).toBe('registration_refused');
    const message = (res.body as { error: { message: string } }).error.message.toLowerCase();
    for (const word of ['ghana card', 'already', 'exists', 'registered', 'duplicate']) {
      expect(message).not.toContain(word);
    }
    const audit = await (
      await ownerClient()
    ).query<{ metadata: object }>('SELECT metadata FROM audit_log WHERE action = $1', [
      'patient.registration_rejected',
    ]);
    expect(audit.rows[0]?.metadata).toEqual({ reason: 'duplicate_ghana_card' });
  });

  it('refuses one of two simultaneous registrations with the same card', async () => {
    const card = newCard();
    const [a, b] = await Promise.all([signInPatient(app), signInPatient(app)]);
    const results = await Promise.all([
      register(a.cookie, registration({ ghanaCard: card })),
      register(b.cookie, registration({ ghanaCard: card })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
  });

  it('requires patients to be 18 or older (from their birthday)', async () => {
    const today = localDateOf(new Date());
    const eighteenToday = `${String(Number(today.slice(0, 4)) - 18)}${today.slice(4)}`;
    const patient = await signInPatient(app);
    const young = await register(
      patient.cookie,
      registration({ dateOfBirth: addDays(eighteenToday, 1) }),
    );
    expect(young.status).toBe(422);
    expect(errorCode(young)).toBe('under_minimum_age');
    expect(
      (await register(patient.cookie, registration({ dateOfBirth: eighteenToday }))).status,
    ).toBe(201);
  });

  it('validates the Ghana Card and GPS address formats', async () => {
    const patient = await signInPatient(app);
    const res = await register(
      patient.cookie,
      registration({ ghanaCard: 'GHA-1234-5', ghanaPostGps: 'Accra' }),
    );
    expect(res.status).toBe(400);
    const paths = (res.body as { error: { issues: { path: string }[] } }).error.issues.map(
      (i) => i.path,
    );
    expect(paths).toEqual(expect.arrayContaining(['ghanaCard', 'ghanaPostGps']));
  });

  it('requires the current policy versions', async () => {
    const patient = await signInPatient(app);
    const res = await register(
      patient.cookie,
      registration({ acceptedPolicies: { ...POLICIES, termsVersion: '2025-01-01' } }),
    );
    expect(res.status).toBe(409);
    expect(errorCode(res)).toBe('policies_changed');
  });

  it('registers each account once', async () => {
    const patient = await signInPatient(app);
    expect((await register(patient.cookie, registration())).status).toBe(201);
    const again = await register(patient.cookie, registration());
    expect(again.status).toBe(409);
    expect(errorCode(again)).toBe('already_registered');
  });

  it('is for patients only', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    expect((await register(doctor.cookie, registration())).status).toBe(403);
    expect(
      (await request(app).post('/api/patients/me').set('Origin', APP_ORIGIN).send(registration()))
        .status,
    ).toBe(401);
  });
});

describe('GET /api/patients/me and policy updates', () => {
  it('returns the own profile (audited), or 404 before registering', async () => {
    const patient = await signInPatient(app);
    const before = await request(app).get('/api/patients/me').set('Cookie', patient.cookie);
    expect(before.status).toBe(404);

    await register(patient.cookie, registration());
    const res = await request(app).get('/api/patients/me').set('Cookie', patient.cookie);
    expect(res.status).toBe(200);
    expect((res.body as { fullName: string }).fullName).toBe('Ama Owusu');
    const audit = await (
      await ownerClient()
    ).query('SELECT 1 FROM audit_log WHERE action = $1', ['patient.viewed']);
    expect(audit.rowCount).toBe(1);
  });

  it('flags new policy versions until the patient accepts them', async () => {
    const patient = await signInPatient(app);
    await register(patient.cookie, registration());
    await (await ownerClient()).query(`UPDATE clinic_settings SET terms_version = '2027-01-01'`);

    const stale = await request(app).get('/api/patients/me').set('Cookie', patient.cookie);
    expect((stale.body as { policiesCurrent: boolean }).policiesCurrent).toBe(false);

    const accept = await request(app)
      .post('/api/patients/me/policies')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', patient.cookie)
      .send({ ...POLICIES, termsVersion: '2027-01-01' });
    expect(accept.status).toBe(204);
    const fresh = await request(app).get('/api/patients/me').set('Cookie', patient.cookie);
    expect((fresh.body as { policiesCurrent: boolean }).policiesCurrent).toBe(true);
  });
});

describe('database rules', () => {
  it('consents are append-only for the application', async () => {
    const patient = await signInPatient(app);
    await register(patient.cookie, registration());
    await expect(asAppRole(`UPDATE consent SET version = 'x'`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(asAppRole('DELETE FROM consent')).rejects.toThrow(/permission denied/);
  });

  it('refuses a plaintext Ghana Card in the encrypted column', async () => {
    const patient = await signInPatient(app);
    await register(patient.cookie, registration());
    await expect(
      asAppRole(`UPDATE patient SET ghana_card_encrypted = 'GHA-123456789-0'`),
    ).rejects.toThrow(/patient_ghana_card_encrypted_format/);
  });
});
