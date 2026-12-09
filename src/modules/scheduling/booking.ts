import type { Actor, RequestContext } from '../../platform/actor.js';
import { getConfig } from '../../platform/config.js';
import { AppError } from '../../platform/errors.js';
import { enqueue } from '../../platform/jobs.js';
import { formatClinicDateTime, localDateOf } from '../../platform/time.js';
import { withTransaction } from '../../platform/transaction.js';
import { record } from '../audit/audit.service.js';
import {
  getConsultationType,
  getSettings,
  type ConsultationType,
} from '../clinic-config/clinic-config.service.js';
import { createIntake } from '../consultations/consultations.service.js';
import { alertAdmins, getContact, getVerifiedEmail } from '../identity/identity.service.js';
import { deliver } from '../notifications/notifications.service.js';
import { getBookingProfile, getPatientUserId } from '../patients/patients.service.js';
import {
  CheckoutUnavailableError,
  createPayment,
  getPayment,
  markAbandoned,
  settleFromProvider,
  startCheckout,
} from '../payments/payments.service.js';
import { findBookableDoctor, findBookableDoctorName } from '../staff/staff.service.js';
import { getMeetingUrl, requestMeeting } from '../video/video.service.js';
import { appointmentMachine, type AppointmentTransition } from './appointment.machine.js';
import { freeSlots } from './free-slots.js';
import {
  alertLatePaymentJob,
  expireHoldJob,
  sendConfirmationJob,
  sendReminderJob,
} from './scheduling.job-definitions.js';
import type { AppointmentView, BookAppointmentInput } from './scheduling.contracts.js';
import * as repo from './scheduling.repo.js';

/**
 * Booking and the start of the appointment lifecycle (domain-model.md §4.1, A1–A3; ADR-0012).
 * Every status change goes through `transition`, with the row locked.
 */

const REMINDER_HOURS = [24, 1];
/** If Paystack can't be reached at expiry, keep holding the slot at most this long. */
const EXPIRY_VERIFY_GRACE_MS = 30 * 60_000;

const actorId = (actor: Actor) => ('userId' in actor ? actor.userId : null);

async function transition(
  appointment: repo.Appointment,
  id: AppointmentTransition,
  actor: Actor,
  options: { reason?: string; holdExpiresAt?: Date | null } = {},
): Promise<void> {
  const to = appointmentMachine.next(appointment.status, id);
  await repo.writeTransition({
    appointmentId: appointment.id,
    transition: id,
    fromStatus: appointment.status,
    toStatus: to,
    actorType: actor.type,
    actorId: actorId(actor),
    reason: options.reason ?? null,
    ...(options.holdExpiresAt === undefined ? {} : { holdExpiresAt: options.holdExpiresAt }),
  });
}

function requirePatient(actor: Actor): string {
  if (actor.type !== 'PATIENT') throw new AppError('forbidden', 'For patients only', 403);
  return actor.userId;
}

const slotTaken = () =>
  new AppError('slot_taken', 'Sorry, that time was just taken. Please choose another.', 409);

const pendingExists = () =>
  new AppError(
    'pending_booking_exists',
    'You have a booking waiting for payment. Pay for it or cancel it before booking another.',
    409,
  );

// ---------------------------------------------------------------------------------------------
// A1: book
// ---------------------------------------------------------------------------------------------

/**
 * A1 (∅ → pending_payment). Guards: verified email (ADR-0011), registered with current
 * policies, an active consultation type, a bookable doctor, a slot the slots endpoint offers,
 * no other unpaid booking. The exclusion constraint is the final word on double booking.
 * Holds the slot for `bookingHoldMinutes` and opens a Paystack checkout.
 */
export async function bookAppointment(
  actor: Actor,
  input: BookAppointmentInput,
  context: RequestContext = {},
): Promise<AppointmentView> {
  const userId = requirePatient(actor);
  const email = await getVerifiedEmail(userId);
  if (!email) {
    throw new AppError('email_not_verified', 'Confirm your email address before booking', 403);
  }
  const profile = await getBookingProfile(userId);
  if (!profile) {
    throw new AppError('registration_incomplete', 'Complete your registration before booking', 403);
  }
  if (!profile.policiesCurrent) {
    throw new AppError('policies_changed', "Please accept the clinic's updated policies", 409);
  }
  if (await repo.findPendingForPatient(profile.patientId)) throw pendingExists();

  const type = await getConsultationType(input.consultationTypeId);
  if (!type?.isActive) throw new AppError('not_found', 'Consultation type not found', 404);
  if (!(await findBookableDoctor(input.doctorId))) {
    throw new AppError('not_found', 'Doctor not found', 404);
  }

  const now = new Date();
  const startsAt = new Date(input.startsAt);
  const day = localDateOf(startsAt);
  const offered = await freeSlots({
    doctorId: input.doctorId,
    durationMinutes: type.durationMinutes,
    from: day,
    to: day,
    now,
  });
  const slot = offered.find((s) => s.startsAt.getTime() === startsAt.getTime());
  if (!slot) throw slotTaken();

  const settings = await getSettings();
  let appointment: repo.Appointment;
  let paymentId: string;
  try {
    ({ appointment, paymentId } = await withTransaction(async () => {
      await repo.lockDoctorSchedule(input.doctorId);
      const created = await repo.insertAppointment({
        patientId: profile.patientId,
        doctorId: input.doctorId,
        consultationTypeId: type.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        feePesewas: type.feePesewas,
        holdExpiresAt: new Date(now.getTime() + settings.bookingHoldMinutes * 60_000),
      });
      await repo.writeTransition({
        appointmentId: created.id,
        transition: 'A1_book',
        fromStatus: null,
        toStatus: appointmentMachine.next(null, 'A1_book'),
        actorType: actor.type,
        actorId: userId,
        reason: null,
      });
      await createIntake(actor, created.id, input.intake, context);
      const payment = await createPayment({
        purpose: 'APPOINTMENT',
        subjectId: created.id,
        amountPesewas: created.feePesewas,
      });
      await record({
        actor,
        action: 'appointment.booked',
        resource: { type: 'appointment', id: created.id },
        metadata: { doctorId: created.doctorId, consultationTypeId: type.id },
        context,
      });
      await enqueue(
        expireHoldJob,
        { appointmentId: created.id },
        { startAfter: created.holdExpiresAt ?? now, singletonKey: created.id },
      );
      return { appointment: created, paymentId: payment.paymentId };
    }));
  } catch (err) {
    const code = repo.postgresErrorCode(err);
    if (code === '23P01') throw slotTaken(); // appointment_no_overlap
    if (code === '23505') throw pendingExists(); // appointment_one_pending_per_patient
    throw err;
  }

  try {
    await startCheckout(
      paymentId,
      {
        email,
        callbackUrl: `${getConfig().APP_ORIGIN}/appointments/${appointment.id}/paid`,
        metadata: { appointmentId: appointment.id },
      },
      actor,
      context,
    );
  } catch (err) {
    if (err instanceof CheckoutUnavailableError) {
      // Release the slot at once rather than holding it for a checkout that can't happen.
      await expireIfUnpaid(
        appointment.id,
        { type: 'SYSTEM', job: 'scheduling.book' },
        'checkout_unavailable',
        context,
        { verify: false },
      );
    }
    throw err;
  }
  return toView(appointment.id);
}

// ---------------------------------------------------------------------------------------------
// A2: confirm (registered with payments; runs inside the payment's transaction)
// ---------------------------------------------------------------------------------------------

/**
 * Called once, when the appointment's payment first succeeds (inside that transaction).
 * - pending_payment → A2 confirm: the slot is still held, so it's still free.
 * - expired: a late payment. Refunds aren't in the skeleton: flagged for the admin
 *   (spec 000, known gap; becomes a LATE_PAYMENT_EXPIRED refund later).
 */
export async function handleAppointmentPaid(
  appointmentId: string,
  context: RequestContext,
): Promise<void> {
  const system: Actor = { type: 'SYSTEM', job: 'payments.succeeded' };
  const appointment = await repo.lockAppointment(appointmentId);
  if (!appointment) throw new Error(`Paid appointment ${appointmentId} not found`);

  if (appointment.status === 'pending_payment') {
    await transition(appointment, 'A2_confirm', system, { holdExpiresAt: null });
    await record({
      actor: system,
      action: 'appointment.confirmed',
      resource: { type: 'appointment', id: appointment.id },
      context,
    });
    const patientUserId = await getPatientUserId(appointment.patientId);
    if (!patientUserId) throw new Error(`Patient ${appointment.patientId} not found`);
    await requestMeeting({
      appointmentId: appointment.id,
      doctorUserId: appointment.doctorId,
      patientUserId,
      startsAt: appointment.startsAt,
      endsAt: appointment.endsAt,
    });
    await enqueue(
      sendConfirmationJob,
      { appointmentId: appointment.id },
      { singletonKey: appointment.id },
    );
    for (const hoursBefore of REMINDER_HOURS) {
      const at = new Date(appointment.startsAt.getTime() - hoursBefore * 3_600_000);
      if (at > new Date()) {
        await enqueue(
          sendReminderJob,
          { appointmentId: appointment.id, hoursBefore },
          { startAfter: at, singletonKey: `${appointment.id}:${String(hoursBefore)}h` },
        );
      }
    }
    return;
  }

  if (appointment.status === 'expired') {
    await record({
      actor: system,
      action: 'payment.late_payment_unresolved',
      resource: { type: 'appointment', id: appointment.id },
      metadata: { feePesewas: appointment.feePesewas },
      context,
    });
    await enqueue(
      alertLatePaymentJob,
      { appointmentId: appointment.id },
      { singletonKey: appointment.id },
    );
  }
  // Any other status: already handled (e.g. confirmed by an earlier event).
}

// ---------------------------------------------------------------------------------------------
// A3: expire (hold ran out, or the patient abandoned)
// ---------------------------------------------------------------------------------------------

/**
 * Expires an unpaid booking. First asks Paystack whether it was paid after all (decision of
 * 2026-12-09): if so, it's confirmed instead. Returns the resulting status.
 */
export async function expireIfUnpaid(
  appointmentId: string,
  actor: Actor,
  reason: 'hold_expired' | 'abandoned' | 'checkout_unavailable',
  context: RequestContext = {},
  options: { verify: boolean } = { verify: true },
): Promise<repo.AppointmentStatus | null> {
  const current = await repo.findAppointment(appointmentId);
  if (!current) return null;
  if (current.status !== 'pending_payment') return current.status;

  if (options.verify) {
    const payment = await getPayment('APPOINTMENT', appointmentId);
    if (payment?.authorizationUrl) {
      try {
        await settleFromProvider(payment.reference, context);
      } catch (err) {
        // Paystack unreachable: retry later (the job is retried), but don't hold the slot forever.
        const heldSince = current.holdExpiresAt?.getTime() ?? 0;
        if (Date.now() - heldSince < EXPIRY_VERIFY_GRACE_MS) throw err;
      }
    }
  }

  return withTransaction(async () => {
    const appointment = await repo.lockAppointment(appointmentId);
    if (appointment?.status !== 'pending_payment') return appointment?.status ?? null;
    await transition(appointment, 'A3_expire', actor, { reason, holdExpiresAt: null });
    await markAbandoned('APPOINTMENT', appointment.id);
    await record({
      actor,
      action: 'appointment.expired',
      resource: { type: 'appointment', id: appointment.id },
      metadata: { reason },
      context,
    });
    return 'expired' as const;
  });
}

/** Job handler, at holdExpiresAt. */
export async function expireHold(appointmentId: string): Promise<void> {
  const appointment = await repo.findAppointment(appointmentId);
  // A hold can't be expired early (e.g. if the job ran ahead of its time).
  if (appointment?.holdExpiresAt && appointment.holdExpiresAt > new Date()) {
    throw new Error('Hold has not expired yet');
  }
  await expireIfUnpaid(
    appointmentId,
    { type: 'SYSTEM', job: 'scheduling.expireHold' },
    'hold_expired',
  );
}

async function ownAppointment(actor: Actor, appointmentId: string): Promise<repo.Appointment> {
  const userId = requirePatient(actor);
  const profile = await getBookingProfile(userId);
  const appointment = await repo.findAppointment(appointmentId);
  // Someone else's appointment looks the same as a missing one.
  if (!profile || appointment?.patientId !== profile.patientId) {
    throw new AppError('not_found', 'Appointment not found', 404);
  }
  return appointment;
}

/** The patient gives up an unpaid booking (A3 by the patient), freeing the slot. */
export async function abandonBooking(
  actor: Actor,
  appointmentId: string,
  context: RequestContext = {},
): Promise<AppointmentView> {
  const appointment = await ownAppointment(actor, appointmentId);
  if (appointment.status !== 'pending_payment') {
    throw new AppError('not_pending', 'This booking is no longer waiting for payment', 409);
  }
  const status = await expireIfUnpaid(appointmentId, actor, 'abandoned', context);
  if (status === 'confirmed') {
    throw new AppError('already_paid', 'This booking has already been paid for', 409);
  }
  return toView(appointmentId);
}

/**
 * After checkout, the browser returns to the clinic's site; this asks Paystack (server to
 * server) whether the payment succeeded. The return itself proves nothing (ADR-0008).
 */
export async function checkBookingPayment(
  actor: Actor,
  appointmentId: string,
  context: RequestContext = {},
): Promise<AppointmentView> {
  const appointment = await ownAppointment(actor, appointmentId);
  if (appointment.status === 'pending_payment') {
    const payment = await getPayment('APPOINTMENT', appointmentId);
    if (payment?.authorizationUrl) {
      try {
        await settleFromProvider(payment.reference, context);
      } catch {
        throw new AppError(
          'payment_check_unavailable',
          "We couldn't check your payment just now. It will update automatically.",
          503,
        );
      }
    }
  }
  return toView(appointmentId);
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

async function toView(appointmentId: string): Promise<AppointmentView> {
  const appointment = await repo.findAppointment(appointmentId);
  if (!appointment) throw new AppError('not_found', 'Appointment not found', 404);
  const [type, doctorName, payment, meetUrl] = await Promise.all([
    getConsultationType(appointment.consultationTypeId),
    findBookableDoctorName(appointment.doctorId),
    getPayment('APPOINTMENT', appointment.id),
    appointment.status === 'confirmed' ? getMeetingUrl(appointment.id) : Promise.resolve(null),
  ]);
  return {
    appointmentId: appointment.id,
    status: appointment.status,
    startsAt: appointment.startsAt.toISOString(),
    endsAt: appointment.endsAt.toISOString(),
    doctor: { userId: appointment.doctorId, displayName: doctorName ?? 'Doctor' },
    consultationType: typeView(type, appointment),
    feePesewas: appointment.feePesewas,
    holdExpiresAt: appointment.holdExpiresAt?.toISOString() ?? null,
    payment: payment
      ? {
          status: payment.status,
          authorizationUrl: payment.status === 'INITIALIZED' ? payment.authorizationUrl : null,
        }
      : null,
    meetUrl,
  };
}

function typeView(type: ConsultationType | null, appointment: repo.Appointment) {
  return {
    id: appointment.consultationTypeId,
    name: type?.name ?? 'Consultation',
    durationMinutes: Math.round(
      (appointment.endsAt.getTime() - appointment.startsAt.getTime()) / 60_000,
    ),
  };
}

export async function getOwnAppointment(
  actor: Actor,
  appointmentId: string,
): Promise<AppointmentView> {
  await ownAppointment(actor, appointmentId);
  return toView(appointmentId);
}

export async function listOwnAppointments(actor: Actor): Promise<AppointmentView[]> {
  const userId = requirePatient(actor);
  const profile = await getBookingProfile(userId);
  if (!profile) return [];
  const appointments = await repo.findForPatient(profile.patientId);
  return Promise.all(appointments.map((a) => toView(a.id)));
}

// ---------------------------------------------------------------------------------------------
// Notification jobs (IDs in, contacts loaded now; no PHI in any message)
// ---------------------------------------------------------------------------------------------

const cedis = (pesewas: number) => `GHS ${(pesewas / 100).toFixed(2)}`;

export async function sendConfirmation(appointmentId: string): Promise<void> {
  const appointment = await repo.findAppointment(appointmentId);
  if (appointment?.status !== 'confirmed') return;
  const patientUserId = await getPatientUserId(appointment.patientId);
  const [patient, doctor, doctorName, type] = await Promise.all([
    patientUserId ? getContact(patientUserId) : Promise.resolve(null),
    getContact(appointment.doctorId),
    findBookableDoctorName(appointment.doctorId),
    getConsultationType(appointment.consultationTypeId),
  ]);
  const when = formatClinicDateTime(appointment.startsAt);
  const doctorLabel = doctorName ?? 'your doctor';
  if (patient && patientUserId) {
    await deliver({
      template: 'appointment_confirmed_sms',
      params: { doctor: doctorLabel, when },
      to: patient.phone,
      userId: patientUserId,
    });
    if (patient.email) {
      await deliver({
        template: 'appointment_confirmed_email',
        params: { doctor: doctorLabel, when, fee: cedis(appointment.feePesewas) },
        to: patient.email,
        userId: patientUserId,
      });
    }
  }
  if (doctor?.email) {
    await deliver({
      template: 'doctor_new_booking_email',
      params: { when, consultation: (type?.name ?? 'consultation').toLowerCase() },
      to: doctor.email,
      userId: appointment.doctorId,
    });
  }
}

export async function sendReminder(appointmentId: string, hoursBefore: number): Promise<void> {
  const appointment = await repo.findAppointment(appointmentId);
  if (appointment?.status !== 'confirmed') return;
  const link = await getMeetingUrl(appointmentId);
  const patientUserId = await getPatientUserId(appointment.patientId);
  const patient = patientUserId ? await getContact(patientUserId) : null;
  if (!link || !patient || !patientUserId) return;
  await deliver({
    template: 'appointment_reminder_sms',
    params: { when: formatClinicDateTime(appointment.startsAt), hours: hoursBefore, link },
    to: patient.phone,
    userId: patientUserId,
  });
}

export async function alertLatePayment(appointmentId: string): Promise<void> {
  await alertAdmins(
    `A payment arrived after the hold on appointment ${appointmentId} had expired. The patient has paid but has no booking. Refund them in the Paystack dashboard or book them in manually (automatic refunds come later).`,
  );
}
