import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APP_ORIGIN,
  configureTestClinic,
  signedInAs,
  signInPatient,
  testApp,
  useJobs,
} from '../../../test/helpers/auth.js';
import { asAppRole, ownerClient } from '../../../test/helpers/db.js';
import { readyPatient } from '../../../test/helpers/patients.js';
import { saveConsultationType } from '../clinic-config/clinic-config.service.js';
import { memoryOutbox } from '../notifications/notifications.service.js';
import { fakeGatewayForTests, signPaystackBody } from '../payments/payments.service.js';
import {
  createMeeting,
  fakeMeetingProviderForTests,
  sendMeetingLink,
} from '../video/video.service.js';
import { appointmentMachine } from './appointment.machine.js';
import { expireHold, sendConfirmation } from './booking.js';

useJobs();
let app = testApp();
let typeId = '';
let doctor: { userId: string; cookie: string };

// Sunday 13 December 2026, 08:00 Accra. The doctor works Monday 09:00–11:00; 30-minute slots.
const NOW = new Date('2026-12-13T08:00:00Z');
const SLOT = '2026-12-14T09:00:00.000Z';
const FEE = 15_000;
const KEY = process.env.PAYSTACK_SECRET_KEY ?? '';

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  app = testApp();
  await configureTestClinic();
  // truncateAll empties the public schema only; this file counts queued jobs.
  await (await ownerClient()).query('DELETE FROM pgboss.job');
  const outbox = memoryOutbox();
  outbox.emails.length = 0;
  outbox.sms.length = 0;
  outbox.failNext = 0;
  fakeMeetingProviderForTests().failNext = 0;
  fakeGatewayForTests().failNext = 0;
  typeId = (
    await saveConsultationType(
      { type: 'SYSTEM', job: 'test' },
      { name: 'General consultation', durationMinutes: 30, feePesewas: FEE },
    )
  ).id;
  doctor = await signedInAs(app, ['DOCTOR']);
  // Staff verify their email by accepting the invite; these test staff skip that step.
  await (
    await ownerClient()
  ).query(`UPDATE "user" SET email_verified_at = now() WHERE id = $1`, [doctor.userId]);
  await request(app)
    .put('/api/scheduling/me/hours')
    .set('Origin', APP_ORIGIN)
    .set('Cookie', doctor.cookie)
    .send({ hours: [{ weekday: 1, startTime: '09:00', endTime: '11:00' }] });
});
afterEach(() => {
  vi.useRealTimers();
});

const intake = {
  reasonForVisit: 'Headache for a week',
  symptoms: 'Throbbing headache, worse in the morning',
};

const book = (cookie: string, startsAt = SLOT) =>
  request(app)
    .post('/api/appointments')
    .set('Origin', APP_ORIGIN)
    .set('Cookie', cookie)
    .send({ doctorId: doctor.userId, consultationTypeId: typeId, startsAt, intake });

interface View {
  appointmentId: string;
  status: string;
  holdExpiresAt: string | null;
  payment: { status: string; authorizationUrl: string | null } | null;
  meetUrl: string | null;
}
const view = (res: request.Response) => res.body as View;
const errorCode = (res: request.Response) => (res.body as { error: { code: string } }).error.code;

async function q<T extends Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return (await (await ownerClient()).query<T>(sql, params)).rows;
}

const referenceOf = async (appointmentId: string) =>
  (
    await q<{ paystack_reference: string }>(
      'SELECT paystack_reference FROM payment WHERE subject_id = $1',
      [appointmentId],
    )
  )[0]?.paystack_reference ?? '';

/** A Paystack charge.success webhook, signed (or not) like Paystack does. */
function webhook(
  reference: string,
  options: { amount?: number; id?: number; signWith?: string } = {},
) {
  const body = JSON.stringify({
    event: 'charge.success',
    data: {
      id: options.id ?? 4_000_001,
      reference,
      status: 'success',
      amount: options.amount ?? FEE,
      currency: 'GHS',
      channel: 'mobile_money',
      paid_at: new Date().toISOString(),
    },
  });
  return request(app)
    .post('/api/payments/paystack/webhook')
    .set('content-type', 'application/json')
    .set('x-paystack-signature', signPaystackBody(Buffer.from(body), options.signWith ?? KEY))
    .send(body);
}

const statusOf = async (id: string) =>
  (await q<{ status: string }>('SELECT status FROM appointment WHERE id = $1', [id]))[0]?.status;

const jobs = (name: string) =>
  q<{ data: Record<string, unknown>; start_after: Date }>(
    'SELECT data, start_after FROM pgboss.job WHERE name = $1',
    [name],
  );

describe('A1: booking', () => {
  it('holds the slot for 10 minutes, records the intake and opens a checkout', async () => {
    const patient = await readyPatient(app);
    const res = await book(patient.cookie);

    expect(res.status).toBe(201);
    expect(view(res)).toMatchObject({
      status: 'pending_payment',
      holdExpiresAt: '2026-12-13T08:10:00.000Z',
      payment: {
        status: 'INITIALIZED',
        authorizationUrl: expect.stringContaining('/dev/fake-checkout/') as string,
      },
      meetUrl: null,
    });
    const id = view(res).appointmentId;
    expect(await q('SELECT 1 FROM intake WHERE appointment_id = $1', [id])).toHaveLength(1);
    expect(await q('SELECT amount_pesewas FROM payment WHERE subject_id = $1', [id])).toEqual([
      { amount_pesewas: FEE },
    ]);
    const [expiry] = await jobs('scheduling.expireHold');
    expect(expiry?.data).toEqual({ appointmentId: id });
    expect(expiry?.start_after.toISOString()).toBe('2026-12-13T08:10:00.000Z');
    expect(
      await q('SELECT transition FROM appointment_event WHERE appointment_id = $1', [id]),
    ).toEqual([{ transition: 'A1_book' }]);
  });

  it('removes the booked time from the public slots', async () => {
    const patient = await readyPatient(app);
    await book(patient.cookie);
    const res = await request(app)
      .get(`/api/doctors/${doctor.userId}/slots`)
      .query({ consultationTypeId: typeId, from: '2026-12-14', to: '2026-12-14' });
    expect(
      (res.body as { slots: { startsAt: string }[] }).slots.map((s) => s.startsAt),
    ).not.toContain(SLOT);
  });

  it('requires a verified email and a completed registration', async () => {
    const unverified = await signInPatient(app);
    const res = await book(unverified.cookie);
    expect(res.status).toBe(403);
    expect(errorCode(res)).toBe('email_not_verified');
  });

  it('only books slots the slots endpoint offers', async () => {
    const patient = await readyPatient(app);
    expect(errorCode(await book(patient.cookie, '2026-12-14T09:10:00.000Z'))).toBe('slot_taken'); // off the grid
    expect(errorCode(await book(patient.cookie, '2026-12-15T09:00:00.000Z'))).toBe('slot_taken'); // Tuesday
    expect(errorCode(await book(patient.cookie, '2026-12-13T09:00:00.000Z'))).toBe('slot_taken'); // too soon
  });

  it('allows one unpaid booking per patient', async () => {
    const patient = await readyPatient(app);
    expect((await book(patient.cookie)).status).toBe(201);
    const second = await book(patient.cookie, '2026-12-14T10:00:00.000Z');
    expect(second.status).toBe(409);
    expect(errorCode(second)).toBe('pending_booking_exists');
  });

  it('double booking: of two simultaneous bookings for one slot, exactly one succeeds', async () => {
    const patients = await Promise.all([readyPatient(app), readyPatient(app), readyPatient(app)]);
    const results = await Promise.all(patients.map((p) => book(p.cookie)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    expect(results.filter((r) => r.status === 409).map(errorCode)).toEqual([
      'slot_taken',
      'slot_taken',
    ]);
    expect(await q('SELECT 1 FROM appointment')).toHaveLength(1);
  }, 15_000); // three patient sign-ups, then the race

  it('the database itself refuses overlapping active appointments for a doctor', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    await expect(
      asAppRole(
        `INSERT INTO appointment (patient_id, doctor_id, consultation_type_id, starts_at, ends_at, status, fee_pesewas, updated_at)
         SELECT gen_random_uuid(), doctor_id, consultation_type_id, starts_at + interval '15 minutes',
                ends_at + interval '15 minutes', 'confirmed', fee_pesewas, now()
         FROM appointment WHERE id = $1`,
        [id],
      ),
    ).rejects.toThrow(/appointment_no_overlap/);
  });

  it('releases the slot at once if the checkout cannot be started', async () => {
    const patient = await readyPatient(app);
    fakeGatewayForTests().failNext = 1;
    const res = await book(patient.cookie);
    expect(res.status).toBe(502);
    expect(errorCode(res)).toBe('payment_unavailable');
    expect(await q('SELECT status FROM appointment')).toEqual([{ status: 'expired' }]);
    expect((await book(patient.cookie)).status).toBe(201); // slot and patient both free again
  });

  it("a patient can't see another patient's appointment", async () => {
    const owner = await readyPatient(app);
    const other = await readyPatient(app);
    const id = view(await book(owner.cookie)).appointmentId;
    const res = await request(app).get(`/api/appointments/${id}`).set('Cookie', other.cookie);
    expect(res.status).toBe(404);
  });
});

describe('A2: payment confirmed by the Paystack webhook', () => {
  it('confirms, then requests the meeting and queues the confirmation and reminders', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    const res = await webhook(await referenceOf(id));

    expect(res.status).toBe(200);
    expect(await statusOf(id)).toBe('confirmed');
    expect(await q('SELECT status, channel FROM payment WHERE subject_id = $1', [id])).toEqual([
      { status: 'SUCCEEDED', channel: 'mobile_money' },
    ]);
    expect(await q('SELECT status FROM video_meeting WHERE appointment_id = $1', [id])).toEqual([
      { status: 'PENDING' },
    ]);
    expect(await jobs('video.createMeeting')).toHaveLength(1);
    expect(await jobs('scheduling.sendConfirmation')).toHaveLength(1);
    const reminders = (await jobs('scheduling.sendReminder'))
      .map((j) => j.start_after.toISOString())
      .sort();
    expect(reminders).toEqual(['2026-12-13T09:00:00.000Z', '2026-12-14T08:00:00.000Z']);
    expect(await q('SELECT hold_expires_at FROM appointment WHERE id = $1', [id])).toEqual([
      { hold_expires_at: null },
    ]);
  });

  it('is idempotent: a repeated webhook changes nothing', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    const reference = await referenceOf(id);
    expect((await webhook(reference)).status).toBe(200);
    expect((await webhook(reference)).status).toBe(200);
    await Promise.all([
      webhook(reference, { id: 4_000_002 }),
      webhook(reference, { id: 4_000_002 }),
    ]);

    expect(
      await q(
        `SELECT 1 FROM appointment_event WHERE appointment_id = $1 AND transition = 'A2_confirm'`,
        [id],
      ),
    ).toHaveLength(1);
    expect(await jobs('video.createMeeting')).toHaveLength(1);
    expect(await q(`SELECT 1 FROM audit_log WHERE action = 'payment.succeeded'`)).toHaveLength(1);
  });

  it('rejects a webhook with a bad signature, storing it but changing nothing', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    const res = await webhook(await referenceOf(id), { signWith: 'sk_test_attacker' });
    expect(res.status).toBe(401);
    expect(await statusOf(id)).toBe('pending_payment');
    expect(await q('SELECT signature_valid FROM webhook_event')).toEqual([
      { signature_valid: false },
    ]);
  });

  it('a forged event cannot block the genuine one with the same ID', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    const reference = await referenceOf(id);
    expect((await webhook(reference, { signWith: 'sk_test_attacker' })).status).toBe(401);
    expect((await webhook(reference)).status).toBe(200);
    expect(await statusOf(id)).toBe('confirmed');
  });

  it('never confirms on the wrong amount', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    expect((await webhook(await referenceOf(id), { amount: 100 })).status).toBe(200);
    expect(await statusOf(id)).toBe('pending_payment');
    expect(
      await q(`SELECT 1 FROM audit_log WHERE action = 'payment.amount_mismatch'`),
    ).toHaveLength(1);
  });

  it('webhook rows are append-only for the application (except marking processed)', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    await webhook(await referenceOf(id));
    await expect(asAppRole(`UPDATE webhook_event SET payload = '{}'`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(asAppRole('DELETE FROM webhook_event')).rejects.toThrow(/permission denied/);
  });
});

describe('A2: payment confirmed by a server-side check on return', () => {
  it('confirms when Paystack says the payment succeeded, and not before', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    const check = () =>
      request(app)
        .post(`/api/appointments/${id}/payment/check`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', patient.cookie);

    expect(view(await check()).status).toBe('pending_payment');
    fakeGatewayForTests().settle(await referenceOf(id));
    expect(view(await check()).status).toBe('confirmed');
  });
});

describe('A3: hold expiry', () => {
  it('expires an unpaid booking and frees the slot', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    vi.setSystemTime(new Date('2026-12-13T08:10:01Z'));
    await expireHold(id);

    expect(await statusOf(id)).toBe('expired');
    expect(await q('SELECT status FROM payment WHERE subject_id = $1', [id])).toEqual([
      { status: 'ABANDONED' },
    ]);
    const other = await readyPatient(app);
    expect((await book(other.cookie)).status).toBe(201);
  });

  it("doesn't run early", async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    await expect(expireHold(id)).rejects.toThrow(/not expired yet/);
    expect(await statusOf(id)).toBe('pending_payment');
  });

  it('confirms instead if Paystack says it was paid (webhook not yet arrived)', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    fakeGatewayForTests().settle(await referenceOf(id));
    vi.setSystemTime(new Date('2026-12-13T08:10:01Z'));
    await expireHold(id);
    expect(await statusOf(id)).toBe('confirmed');
  });

  it('keeps holding (and retries) while Paystack is unreachable, but not forever', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    vi.setSystemTime(new Date('2026-12-13T08:11:00Z'));
    fakeGatewayForTests().failNext = 1;
    await expect(expireHold(id)).rejects.toThrow();
    expect(await statusOf(id)).toBe('pending_payment');

    vi.setSystemTime(new Date('2026-12-13T08:45:00Z'));
    fakeGatewayForTests().failNext = 1;
    await expireHold(id);
    expect(await statusOf(id)).toBe('expired');
  });

  it('a payment after expiry is flagged for the admin, not confirmed (refunds come later)', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    vi.setSystemTime(new Date('2026-12-13T08:10:01Z'));
    await expireHold(id);
    expect((await webhook(await referenceOf(id))).status).toBe(200);

    expect(await statusOf(id)).toBe('expired');
    expect(
      await q(`SELECT 1 FROM audit_log WHERE action = 'payment.late_payment_unresolved'`),
    ).toHaveLength(1);
    expect(await jobs('scheduling.alertLatePayment')).toHaveLength(1);
  });

  it('the patient can abandon an unpaid booking and book again', async () => {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    const res = await request(app)
      .post(`/api/appointments/${id}/abandon`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', patient.cookie);
    expect(view(res).status).toBe('expired');
    expect((await book(patient.cookie, '2026-12-14T10:00:00.000Z')).status).toBe(201);
  });
});

describe('after confirmation: meeting link and messages', () => {
  async function confirmedAppointment() {
    const patient = await readyPatient(app);
    const id = view(await book(patient.cookie)).appointmentId;
    await webhook(await referenceOf(id));
    const meetingId =
      (await q<{ id: string }>('SELECT id FROM video_meeting WHERE appointment_id = $1', [id]))[0]
        ?.id ?? '';
    return { patient, id, meetingId };
  }

  it('creates the meeting, sends the link to both, and shows it to the patient', async () => {
    const { patient, id, meetingId } = await confirmedAppointment();
    await createMeeting(meetingId);
    await sendMeetingLink(meetingId);

    const res = await request(app).get(`/api/appointments/${id}`).set('Cookie', patient.cookie);
    const meetUrl = view(res).meetUrl ?? '';
    expect(meetUrl).toMatch(/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/);
    const outbox = memoryOutbox();
    expect(
      outbox.sms.filter((m) => m.to === patient.phone && m.text.includes(meetUrl)),
    ).toHaveLength(1);
    expect(outbox.emails.filter((m) => m.text.includes(meetUrl)).map((m) => m.to)).toContain(
      patient.email,
    );
    expect(outbox.emails.filter((m) => m.text.includes(meetUrl))).toHaveLength(2); // patient + doctor
    const logs = await q<{ params: object }>(
      `SELECT params FROM notification_log WHERE template_key LIKE 'meeting_link%'`,
    );
    expect(JSON.stringify(logs)).not.toContain(meetUrl);
  });

  it('confirmation messages contain no clinical details', async () => {
    const { id } = await confirmedAppointment();
    await sendConfirmation(id);
    const outbox = memoryOutbox();
    const all = [
      ...outbox.sms.map((m) => m.text),
      ...outbox.emails.map((m) => `${m.subject} ${m.text}`),
    ].join('\n');
    expect(all).toContain('Mon, 14 Dec 2026, 09:00 GMT');
    expect(all.toLowerCase()).not.toContain('headache');
  });

  it('marks the meeting FAILED and alerts admins after the last retry', async () => {
    const { meetingId } = await confirmedAppointment();
    await signedInAs(app, ['ADMIN']);
    await (await ownerClient()).query(`UPDATE "user" SET email_verified_at = now()`);
    fakeMeetingProviderForTests().failNext = 99;
    for (let attempt = 1; attempt <= 5; attempt++) {
      await expect(createMeeting(meetingId)).rejects.toThrow(/simulated failure/);
    }
    await createMeeting(meetingId); // 6th attempt: the last
    expect(
      await q('SELECT status, attempts FROM video_meeting WHERE id = $1', [meetingId]),
    ).toEqual([{ status: 'FAILED', attempts: 6 }]);
    expect(memoryOutbox().emails.filter((m) => m.subject.includes('Action needed'))).toHaveLength(
      1,
    );
  });
});

describe('appointment state machine', () => {
  it('rejects every transition not in the table', () => {
    const pairs = appointmentMachine.illegalPairs();
    expect(pairs.length).toBeGreaterThan(0);
    for (const { from, transition } of pairs) {
      expect(
        () => appointmentMachine.next(from, transition),
        `${String(from)} ${transition}`,
      ).toThrow(/can't be changed/);
    }
  });
});

describe('dev fake checkout (PAYMENT_GATEWAY=fake)', () => {
  const tokenOf = (res: request.Response) =>
    (view(res).payment?.authorizationUrl ?? '').split('/dev/fake-checkout/')[1] ?? '';

  it('paying confirms the booking at once and returns to the app like Paystack', async () => {
    const patient = await readyPatient(app);
    const booked = await book(patient.cookie);
    const id = view(booked).appointmentId;
    const token = tokenOf(booked);

    const shown = await request(app).get(`/api/payments/fake/${token}`);
    expect(shown.body).toMatchObject({ amountPesewas: FEE, currency: 'GHS', status: 'pending' });

    const paid = await request(app)
      .post(`/api/payments/fake/${token}`)
      .set('Origin', APP_ORIGIN)
      .send({ outcome: 'paid' });
    expect(paid.status).toBe(200);
    const reference = await referenceOf(id);
    expect((paid.body as { returnUrl: string }).returnUrl).toBe(
      `${APP_ORIGIN}/appointments/${id}/paid?trxref=${reference}&reference=${reference}`,
    );
    expect(await statusOf(id)).toBe('confirmed');

    const again = await request(app)
      .post(`/api/payments/fake/${token}`)
      .set('Origin', APP_ORIGIN)
      .send({ outcome: 'paid' });
    expect(again.status).toBe(404);
  });

  it('cancelling leaves the booking unpaid', async () => {
    const patient = await readyPatient(app);
    const booked = await book(patient.cookie);
    const res = await request(app)
      .post(`/api/payments/fake/${tokenOf(booked)}`)
      .set('Origin', APP_ORIGIN)
      .send({ outcome: 'cancelled' });
    expect(res.status).toBe(200);
    expect(await statusOf(view(booked).appointmentId)).toBe('pending_payment');
  });

  it('an unknown token is not found', async () => {
    const res = await request(app).get(`/api/payments/fake/${'a'.repeat(22)}`);
    expect(res.status).toBe(404);
  });
});
