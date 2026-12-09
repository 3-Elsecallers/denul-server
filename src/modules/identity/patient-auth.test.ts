import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APP_ORIGIN,
  configureTestClinic,
  createStaff,
  lastCodeSentTo,
  newPatientPhone,
  sessionCookieFrom,
  signInPatient,
  testApp,
  useJobs,
} from '../../../test/helpers/auth.js';
import { ownerClient } from '../../../test/helpers/db.js';
import { memoryOutbox } from '../notifications/notifications.service.js';

useJobs();
let app = testApp();
beforeEach(async () => {
  app = testApp();
  vi.useRealTimers();
  await configureTestClinic();
  const outbox = memoryOutbox();
  outbox.sms.length = 0;
  outbox.emails.length = 0;
  outbox.failNext = 0;
});

const post = (path: string, body: object, cookie?: string) => {
  const req = request(app).post(`/api/${path}`).set('Origin', APP_ORIGIN);
  return (cookie ? req.set('Cookie', cookie) : req).send(body);
};

/** Moves only Date forward, so pg and supertest timers keep working. */
function advance(ms: number) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });
}

describe('patient sign-in by SMS code', () => {
  it('texts a code, then creates the account and a long-lived session on the first sign-in', async () => {
    const phone = newPatientPhone();
    const sent = await post('auth/patient/code', { phone: `0${phone.slice(4)}` }); // local format
    expect(sent.status).toBe(202);
    expect(sent.body).toEqual({ expiresInSeconds: 600, resendAfterSeconds: 60 });

    const res = await post('auth/patient/verify', { phone, code: lastCodeSentTo(phone) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      email: null,
      emailVerified: false,
      phone,
      roles: ['PATIENT'],
    });
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('sid='),
    );
    expect(cookie).toMatch(/Max-Age=2592000/); // 30 days: kept on the patient's own phone
    expect(cookie).toMatch(/HttpOnly/);

    const me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', sessionCookieFrom([cookie]));
    expect(me.status).toBe(200);
    expect((me.body as { roles: string[] }).roles).toEqual(['PATIENT']);
  });

  it('signs an existing patient back in to the same account', async () => {
    const first = await signInPatient(app);
    advance(61_000);
    const again = await signInPatient(app, first.phone);
    expect(again.userId).toBe(first.userId);
  });

  it('stores only an HMAC of the code, and logs no code', async () => {
    const phone = newPatientPhone();
    await post('auth/patient/code', { phone });
    const code = lastCodeSentTo(phone);
    const db = await ownerClient();
    const { rows } = await db.query<{ code_hash: string }>('SELECT code_hash FROM otp_challenge');
    expect(rows[0]?.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]?.code_hash).not.toContain(code);
    const logs = await db.query<{ params: object }>('SELECT params FROM notification_log');
    expect(JSON.stringify(logs.rows)).not.toContain(code);
  });

  it('rejects a wrong code, and stops accepting even the right one after 5 tries', async () => {
    const phone = newPatientPhone();
    await post('auth/patient/code', { phone });
    const code = lastCodeSentTo(phone);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const res = await post('auth/patient/verify', { phone, code: wrong });
      expect(res.status).toBe(400);
      expect((res.body as { error: { code: string } }).error.code).toBe('invalid_code');
    }
    expect((await post('auth/patient/verify', { phone, code })).status).toBe(400);
  });

  it('accepts a code once only, and not after it expires', async () => {
    const phone = newPatientPhone();
    await post('auth/patient/code', { phone });
    const code = lastCodeSentTo(phone);
    expect((await post('auth/patient/verify', { phone, code })).status).toBe(200);
    expect((await post('auth/patient/verify', { phone, code })).status).toBe(400);

    advance(61_000);
    await post('auth/patient/code', { phone });
    const second = lastCodeSentTo(phone);
    advance(61_000 + 10 * 60_000 + 1_000);
    expect((await post('auth/patient/verify', { phone, code: second })).status).toBe(400);
  });

  it('a code for one phone does not work for another', async () => {
    const a = newPatientPhone();
    const b = newPatientPhone();
    await post('auth/patient/code', { phone: a });
    advance(1);
    await post('auth/patient/code', { phone: b });
    expect((await post('auth/patient/verify', { phone: b, code: lastCodeSentTo(a) })).status).toBe(
      400,
    );
  });

  it('a new code replaces the previous one', async () => {
    const phone = newPatientPhone();
    await post('auth/patient/code', { phone });
    const first = lastCodeSentTo(phone);
    advance(61_000);
    await post('auth/patient/code', { phone });
    const second = lastCodeSentTo(phone);
    if (first !== second) {
      expect((await post('auth/patient/verify', { phone, code: first })).status).toBe(400);
    }
    expect((await post('auth/patient/verify', { phone, code: second })).status).toBe(200);
  });

  it('limits codes per phone: one a minute, three per 15 minutes', async () => {
    const phone = newPatientPhone();
    expect((await post('auth/patient/code', { phone })).status).toBe(202);
    const tooSoon = await post('auth/patient/code', { phone });
    expect(tooSoon.status).toBe(429);
    expect((tooSoon.body as { error: { code: string } }).error.code).toBe('code_recently_sent');
    advance(61_000);
    expect((await post('auth/patient/code', { phone })).status).toBe(202);
    advance(122_000);
    expect((await post('auth/patient/code', { phone })).status).toBe(202);
    advance(183_000);
    const capped = await post('auth/patient/code', { phone });
    expect((capped.body as { error: { code: string } }).error.code).toBe('too_many_codes');
  });

  it("never texts a code to a staff member's phone, and the response doesn't reveal it", async () => {
    const staff = await createStaff(['DOCTOR']);
    const { rows } = await (
      await ownerClient()
    ).query<{ phone: string }>('SELECT phone FROM "user" WHERE id = $1', [staff.userId]);
    const phone = rows[0]?.phone ?? '';
    const res = await post('auth/patient/code', { phone });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ expiresInSeconds: 600, resendAfterSeconds: 60 });
    expect(memoryOutbox().sms.filter((m) => m.to === phone)).toHaveLength(0);
    expect((await post('auth/patient/verify', { phone, code: '123456' })).status).toBe(400);
  });

  it('says so when the text could not be sent', async () => {
    memoryOutbox().failNext = 1;
    const res = await post('auth/patient/code', { phone: newPatientPhone() });
    expect(res.status).toBe(503);
    expect((res.body as { error: { code: string } }).error.code).toBe('code_not_sent');
  });

  it('a patient session cannot use staff routes', async () => {
    const patient = await signInPatient(app);
    const res = await request(app).get('/api/staff').set('Cookie', patient.cookie);
    expect(res.status).toBe(403);
  });
});

describe('patient email verification (ADR-0011)', () => {
  const lastEmailCode = (to: string) =>
    memoryOutbox()
      .emails.filter((m) => m.to === to)
      .at(-1)
      ?.subject.slice(0, 6) ?? '';

  it('verifies an email with an emailed code', async () => {
    const patient = await signInPatient(app);
    const sent = await post('auth/email/code', { email: 'Ama@Example.com' }, patient.cookie);
    expect(sent.status).toBe(202);
    const res = await post(
      'auth/email/verify',
      { email: 'ama@example.com', code: lastEmailCode('ama@example.com') },
      patient.cookie,
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: 'ama@example.com', emailVerified: true });
  });

  it("a code sent for one patient can't verify the address for another", async () => {
    const a = await signInPatient(app);
    const b = await signInPatient(app);
    await post('auth/email/code', { email: 'shared@example.com' }, a.cookie);
    const res = await post(
      'auth/email/verify',
      { email: 'shared@example.com', code: lastEmailCode('shared@example.com') },
      b.cookie,
    );
    expect(res.status).toBe(400);
  });

  it('reveals that an email is taken only after the code proves ownership', async () => {
    const owner = await signInPatient(app);
    await post('auth/email/code', { email: 'taken@example.com' }, owner.cookie);
    await post(
      'auth/email/verify',
      { email: 'taken@example.com', code: lastEmailCode('taken@example.com') },
      owner.cookie,
    );

    const other = await signInPatient(app);
    advance(61_000);
    expect(
      (await post('auth/email/code', { email: 'taken@example.com' }, other.cookie)).status,
    ).toBe(202);
    const res = await post(
      'auth/email/verify',
      { email: 'taken@example.com', code: lastEmailCode('taken@example.com') },
      other.cookie,
    );
    expect(res.status).toBe(409);
    expect((res.body as { error: { code: string } }).error.code).toBe('email_taken');
  });

  it('is for patients only', async () => {
    const res = await post('auth/email/code', { email: 'x@example.com' });
    expect(res.status).toBe(401);
  });
});
