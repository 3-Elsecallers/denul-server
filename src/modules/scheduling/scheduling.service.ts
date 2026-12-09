import { hasRole, type Actor, type RequestContext } from '../../platform/actor.js';
import { AppError } from '../../platform/errors.js';
import {
  addDays,
  clinicInstant,
  localDateOf,
  localToDateColumn,
  type LocalDate,
} from '../../platform/time.js';
import { withTransaction } from '../../platform/transaction.js';
import { record } from '../audit/audit.service.js';
import { getConsultationType } from '../clinic-config/clinic-config.service.js';
import { findBookableDoctor, listBookableDoctors, type Doctor } from '../staff/staff.service.js';
import {
  AddTimeOffSchema,
  type AddTimeOffInput,
  type Availability,
  type Slots,
  type TimeOff,
  type WeeklyHoursEntry,
} from './scheduling.contracts.js';
import * as repo from './scheduling.repo.js';
import { onPaymentSucceeded } from '../payments/payments.service.js';
import { handleAppointmentPaid } from './booking.js';
import { freeSlots } from './free-slots.js';
import { findOverlap } from './slots.js';

/**
 * Scheduling module: public interface. Doctors' weekly hours and time off, and the bookable
 * slots computed from them (domain-model.md §2.5), and appointments (booking.ts).
 */

export type { Doctor } from '../staff/staff.service.js';

export const MAX_SLOT_RANGE_DAYS = 31;
const MAX_TIME_OFF_DAYS = 120;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function requireDoctor(actor: Actor): string {
  if (!hasRole(actor, 'DOCTOR') || !('userId' in actor)) {
    throw new AppError('forbidden', 'For doctors only', 403);
  }
  return actor.userId;
}

function toTimeOff(e: repo.AvailabilityException): TimeOff {
  return {
    id: e.id,
    startsAt: e.startsAt.toISOString(),
    endsAt: e.endsAt.toISOString(),
    reason: e.reason,
  };
}

/** The doctor's current weekly hours and upcoming time off. */
export async function getOwnAvailability(actor: Actor): Promise<Availability> {
  const doctorId = requireDoctor(actor);
  const now = new Date();
  const today = localToDateColumn(localDateOf(now));
  const rules = await repo.findRules(doctorId, today, today);
  const timeOff = await repo.findExceptions(doctorId, now, new Date('9999-12-31T00:00:00Z'));
  return {
    hours: rules.map((r) => ({
      weekday: r.weekday,
      startTime: r.startTimeLocal,
      endTime: r.endTimeLocal,
    })),
    timeOff: timeOff.map(toTimeOff),
  };
}

/**
 * Replaces the doctor's weekly hours from today. Earlier hours are kept as history. Existing
 * bookings are not affected (they stay where they are).
 */
export async function setOwnWeeklyHours(
  actor: Actor,
  hours: WeeklyHoursEntry[],
  context: RequestContext = {},
): Promise<Availability> {
  const doctorId = requireDoctor(actor);
  const rules = hours.map((h) => ({
    weekday: h.weekday,
    startTimeLocal: h.startTime,
    endTimeLocal: h.endTime,
  }));
  const clash = findOverlap(rules);
  if (clash !== null) {
    throw new AppError(
      'hours_overlap',
      `Your hours on ${WEEKDAYS[clash] ?? 'one day'} overlap. Combine them into one block.`,
      400,
    );
  }
  const today = localDateOf(new Date());
  await withTransaction(async () => {
    await repo.replaceRules(
      doctorId,
      localToDateColumn(today),
      localToDateColumn(addDays(today, -1)),
      rules,
    );
    await record({
      actor,
      action: 'availability.updated',
      resource: { type: 'doctor', id: doctorId },
      metadata: { blocks: rules.length },
      context,
    });
  });
  return getOwnAvailability(actor);
}

export async function addOwnTimeOff(
  actor: Actor,
  input: AddTimeOffInput,
  context: RequestContext = {},
): Promise<TimeOff> {
  const doctorId = requireDoctor(actor);
  const data = AddTimeOffSchema.parse(input);
  const startsAt = clinicInstant(data.startsAtLocal.slice(0, 10), data.startsAtLocal.slice(11, 16));
  const endsAt = clinicInstant(data.endsAtLocal.slice(0, 10), data.endsAtLocal.slice(11, 16));
  if (endsAt <= startsAt) {
    throw new AppError('invalid_time_off', 'Time off must end after it starts', 400);
  }
  if (endsAt <= new Date()) {
    throw new AppError('invalid_time_off', 'Time off must not be entirely in the past', 400);
  }
  if (endsAt.getTime() - startsAt.getTime() > MAX_TIME_OFF_DAYS * 86_400_000) {
    throw new AppError(
      'invalid_time_off',
      `Add time off in blocks of at most ${String(MAX_TIME_OFF_DAYS)} days`,
      400,
    );
  }
  return withTransaction(async () => {
    const created = await repo.insertException({ doctorId, startsAt, endsAt, reason: data.reason });
    await record({
      actor,
      action: 'availability.exception_added',
      resource: { type: 'availability_exception', id: created.id },
      context,
    });
    return toTimeOff(created);
  });
}

export async function removeOwnTimeOff(
  actor: Actor,
  id: string,
  context: RequestContext = {},
): Promise<void> {
  const doctorId = requireDoctor(actor);
  await withTransaction(async () => {
    // Only the doctor's own: someone else's ID looks the same as a missing one.
    if (!(await repo.deleteException(doctorId, id))) {
      throw new AppError('not_found', 'Time off not found', 404);
    }
    await record({
      actor,
      action: 'availability.exception_removed',
      resource: { type: 'availability_exception', id },
      context,
    });
  });
}

export async function listDoctors(): Promise<Doctor[]> {
  return listBookableDoctors();
}

/**
 * Free slots for a doctor and consultation type between two clinic dates (inclusive), within
 * the clinic's booking window (minimum notice, horizon).
 */
export async function getSlots(input: {
  doctorId: string;
  consultationTypeId: string;
  from: LocalDate;
  to: LocalDate;
}): Promise<Slots> {
  if (addDays(input.from, MAX_SLOT_RANGE_DAYS - 1) < input.to) {
    throw new AppError(
      'range_too_long',
      `Ask for at most ${String(MAX_SLOT_RANGE_DAYS)} days`,
      400,
    );
  }
  const type = await getConsultationType(input.consultationTypeId);
  if (!type?.isActive) throw new AppError('not_found', 'Consultation type not found', 404);
  if (!(await findBookableDoctor(input.doctorId))) {
    throw new AppError('not_found', 'Doctor not found', 404);
  }

  const slots = await freeSlots({
    doctorId: input.doctorId,
    durationMinutes: type.durationMinutes,
    from: input.from,
    to: input.to,
  });
  return {
    doctorId: input.doctorId,
    consultationTypeId: type.id,
    durationMinutes: type.durationMinutes,
    slots: slots.map((s) => ({
      startsAt: s.startsAt.toISOString(),
      endsAt: s.endsAt.toISOString(),
    })),
  };
}

// Appointments (booking.ts): A1 book, A2 confirm on payment, A3 expire.
export {
  abandonBooking,
  bookAppointment,
  checkBookingPayment,
  getOwnAppointment,
  listOwnAppointments,
} from './booking.js';

/** Startup wiring (src/wiring.ts): payments calls this when an appointment's payment succeeds. */
export function registerPaymentHandlers(): void {
  onPaymentSucceeded('APPOINTMENT', handleAppointmentPaid);
}
