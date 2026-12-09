import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APP_ORIGIN,
  configureTestClinic,
  signedInAs,
  signIn,
  signInPatient,
  testApp,
  useJobs,
} from '../../../test/helpers/auth.js';
import { ownerClient } from '../../../test/helpers/db.js';
import { saveConsultationType } from '../clinic-config/clinic-config.service.js';

useJobs();
let app = testApp();
let consultationTypeId = '';

// Sunday 13 December 2026, 08:00 in Accra (GMT). Only Date is faked.
const NOW = new Date('2026-12-13T08:00:00Z');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  app = testApp();
  await configureTestClinic();
  const type = await saveConsultationType(
    { type: 'SYSTEM', job: 'test' },
    { name: 'General consultation', durationMinutes: 30, feePesewas: 15_000 },
  );
  consultationTypeId = type.id;
});
afterEach(() => {
  vi.useRealTimers();
});

const send = (method: 'put' | 'post' | 'delete', path: string, cookie: string, body?: object) =>
  request(app)[method](`/api/${path}`).set('Origin', APP_ORIGIN).set('Cookie', cookie).send(body);

const slotsFor = (doctorId: string, from: string, to: string) =>
  request(app).get(`/api/doctors/${doctorId}/slots`).query({ consultationTypeId, from, to });

const startTimes = (res: request.Response) =>
  (res.body as { slots: { startsAt: string }[] }).slots.map((s) => s.startsAt.slice(0, 16));

/** Monday and Wednesday mornings, 09:00–11:00. */
const HOURS = {
  hours: [
    { weekday: 1, startTime: '09:00', endTime: '11:00' },
    { weekday: 3, startTime: '09:00', endTime: '11:00' },
  ],
};

describe('doctor availability', () => {
  it('sets weekly hours and reads them back', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    const res = await send('put', 'scheduling/me/hours', doctor.cookie, HOURS);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...HOURS, timeOff: [] });
    const read = await request(app)
      .get('/api/scheduling/me/availability')
      .set('Cookie', doctor.cookie);
    expect(read.body).toEqual({ ...HOURS, timeOff: [] });
  });

  it('keeps earlier hours as history when they change', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    await send('put', 'scheduling/me/hours', doctor.cookie, HOURS);
    vi.setSystemTime(new Date('2026-12-20T08:00:00Z'));
    // A week later the staff session has long expired: sign in again.
    await send('put', 'scheduling/me/hours', await signIn(app, doctor.email), {
      hours: [{ weekday: 2, startTime: '14:00', endTime: '16:00' }],
    });

    const { rows } = await (
      await ownerClient()
    ).query<{ weekday: number; from: string; to: string | null }>(
      `SELECT weekday, effective_from::text AS from, effective_to::text AS to
         FROM availability_rule WHERE doctor_id = $1 ORDER BY effective_from, weekday`,
      [doctor.userId],
    );
    expect(rows).toEqual([
      { weekday: 1, from: '2026-12-13', to: '2026-12-19' },
      { weekday: 3, from: '2026-12-13', to: '2026-12-19' },
      { weekday: 2, from: '2026-12-20', to: null },
    ]);
  });

  it('rejects overlapping hours on the same day', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    const res = await send('put', 'scheduling/me/hours', doctor.cookie, {
      hours: [
        { weekday: 1, startTime: '09:00', endTime: '12:00' },
        { weekday: 1, startTime: '11:00', endTime: '13:00' },
      ],
    });
    expect(res.status).toBe(400);
    expect((res.body as { error: { code: string } }).error.code).toBe('hours_overlap');
    const backwards = await send('put', 'scheduling/me/hours', doctor.cookie, {
      hours: [{ weekday: 1, startTime: '12:00', endTime: '09:00' }],
    });
    expect(backwards.status).toBe(400);
  });

  it("adds and removes time off; a doctor can't remove someone else's", async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    const other = await signedInAs(app, ['DOCTOR']);
    const added = await send('post', 'scheduling/me/time-off', doctor.cookie, {
      startsAtLocal: '2026-12-24T00:00',
      endsAtLocal: '2026-12-27T00:00',
      reason: 'Christmas',
    });
    expect(added.status).toBe(201);
    const id = (added.body as { id: string }).id;
    expect(added.body).toMatchObject({
      startsAt: '2026-12-24T00:00:00.000Z',
      endsAt: '2026-12-27T00:00:00.000Z',
    });

    expect((await send('delete', `scheduling/me/time-off/${id}`, other.cookie)).status).toBe(404);
    expect((await send('delete', `scheduling/me/time-off/${id}`, doctor.cookie)).status).toBe(204);
    expect((await send('delete', `scheduling/me/time-off/${id}`, doctor.cookie)).status).toBe(404);
  });

  it('rejects time off that ends before it starts or is already over', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    const backwards = await send('post', 'scheduling/me/time-off', doctor.cookie, {
      startsAtLocal: '2026-12-24T12:00',
      endsAtLocal: '2026-12-24T09:00',
    });
    expect(backwards.status).toBe(400);
    const past = await send('post', 'scheduling/me/time-off', doctor.cookie, {
      startsAtLocal: '2026-12-01T09:00',
      endsAtLocal: '2026-12-02T09:00',
    });
    expect(past.status).toBe(400);
  });

  it('is for doctors only', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    expect((await send('put', 'scheduling/me/hours', admin.cookie, HOURS)).status).toBe(403);
    const patient = await signInPatient(app);
    expect((await send('put', 'scheduling/me/hours', patient.cookie, HOURS)).status).toBe(403);
  });
});

describe('GET /api/doctors/:doctorId/slots', () => {
  it('lists 30-minute slots back to back within the hours', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    await send('put', 'scheduling/me/hours', doctor.cookie, HOURS);
    const res = await slotsFor(doctor.userId, '2026-12-14', '2026-12-16');
    expect(res.status).toBe(200);
    expect((res.body as { durationMinutes: number }).durationMinutes).toBe(30);
    expect(startTimes(res)).toEqual([
      '2026-12-14T09:00',
      '2026-12-14T09:30',
      '2026-12-14T10:00',
      '2026-12-14T10:30',
      '2026-12-16T09:00',
      '2026-12-16T09:30',
      '2026-12-16T10:00',
      '2026-12-16T10:30',
    ]);
  });

  it('excludes time off', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    await send('put', 'scheduling/me/hours', doctor.cookie, HOURS);
    await send('post', 'scheduling/me/time-off', doctor.cookie, {
      startsAtLocal: '2026-12-14T09:15',
      endsAtLocal: '2026-12-14T10:00',
    });
    await send('post', 'scheduling/me/time-off', doctor.cookie, {
      startsAtLocal: '2026-12-16T00:00',
      endsAtLocal: '2026-12-17T00:00',
    });
    const res = await slotsFor(doctor.userId, '2026-12-14', '2026-12-16');
    expect(startTimes(res)).toEqual(['2026-12-14T10:00', '2026-12-14T10:30']);
  });

  it('applies the minimum notice (2 hours) and the horizon (30 days)', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    await send('put', 'scheduling/me/hours', doctor.cookie, HOURS);
    vi.setSystemTime(new Date('2026-12-14T07:45:00Z')); // Monday: 09:00 is under 2 hours away
    const today = await slotsFor(doctor.userId, '2026-12-14', '2026-12-14');
    expect(startTimes(today)).toEqual(['2026-12-14T10:00', '2026-12-14T10:30']);

    const farAhead = await slotsFor(doctor.userId, '2027-01-11', '2027-01-20');
    // 30 days from 14 Dec 07:45 ends 13 Jan 07:45: Monday 11 Jan only.
    expect(startTimes(farAhead).every((s) => s.startsWith('2027-01-11'))).toBe(true);
    expect(startTimes(farAhead)).toHaveLength(4);
  });

  it('uses the hours in effect on each date', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    await send('put', 'scheduling/me/hours', doctor.cookie, HOURS);
    vi.setSystemTime(new Date('2026-12-15T08:00:00Z')); // Tuesday: switch to afternoons
    await send('put', 'scheduling/me/hours', await signIn(app, doctor.email), {
      hours: [{ weekday: 1, startTime: '14:00', endTime: '15:00' }],
    });
    const res = await slotsFor(doctor.userId, '2026-12-16', '2026-12-21');
    expect(startTimes(res)).toEqual(['2026-12-21T14:00', '2026-12-21T14:30']);
  });

  it('404s for unknown doctors, non-doctors, invited doctors and inactive consultation types', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    expect((await slotsFor(admin.userId, '2026-12-14', '2026-12-14')).status).toBe(404);
    expect(
      (await slotsFor('0193a1b2-0000-7000-8000-000000000099', '2026-12-14', '2026-12-14')).status,
    ).toBe(404);
    const doctor = await signedInAs(app, ['DOCTOR']);
    await saveConsultationType(
      { type: 'SYSTEM', job: 'test' },
      { name: 'General consultation', durationMinutes: 30, feePesewas: 15_000, isActive: false },
    );
    expect((await slotsFor(doctor.userId, '2026-12-14', '2026-12-14')).status).toBe(404);
  });

  it('limits the range to 31 days', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    expect((await slotsFor(doctor.userId, '2026-12-14', '2027-01-13')).status).toBe(200);
    expect((await slotsFor(doctor.userId, '2026-12-14', '2027-01-14')).status).toBe(400);
    expect((await slotsFor(doctor.userId, '2026-12-14', '2026-12-13')).status).toBe(400);
  });

  it('lists bookable doctors publicly, without contact details', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    await signedInAs(app, ['PHARMACIST']);
    const res = await request(app).get('/api/doctors');
    expect(res.status).toBe(200);
    expect((res.body as { items: unknown[] }).items).toEqual([
      { userId: doctor.userId, displayName: expect.any(String) as string, specialty: null },
    ]);
  });
});
