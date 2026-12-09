import type {
  Appointment,
  AppointmentStatus,
  AvailabilityException,
  AvailabilityRule,
} from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export type { AvailabilityException, AvailabilityRule };

/** Rules in effect on any day of [from, to]. */
export async function findRules(
  doctorId: string,
  from: Date,
  to: Date,
): Promise<AvailabilityRule[]> {
  return db().availabilityRule.findMany({
    where: {
      doctorId,
      effectiveFrom: { lte: to },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }],
    },
    orderBy: [{ weekday: 'asc' }, { startTimeLocal: 'asc' }],
  });
}

/**
 * Replaces a doctor's weekly hours from `today`: rules that hadn't started yet are deleted,
 * running ones end yesterday (kept as history), and the new set starts today.
 */
export async function replaceRules(
  doctorId: string,
  today: Date,
  yesterday: Date,
  rules: { weekday: number; startTimeLocal: string; endTimeLocal: string }[],
): Promise<void> {
  await db().availabilityRule.deleteMany({ where: { doctorId, effectiveFrom: { gte: today } } });
  await db().availabilityRule.updateMany({
    where: { doctorId, OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }] },
    data: { effectiveTo: yesterday },
  });
  await db().availabilityRule.createMany({
    data: rules.map((r) => ({ ...r, doctorId, effectiveFrom: today })),
  });
}

/** Time off overlapping [from, to). */
export async function findExceptions(
  doctorId: string,
  from: Date,
  to: Date,
): Promise<AvailabilityException[]> {
  return db().availabilityException.findMany({
    where: { doctorId, startsAt: { lt: to }, endsAt: { gt: from } },
    orderBy: { startsAt: 'asc' },
  });
}

export async function insertException(data: {
  doctorId: string;
  startsAt: Date;
  endsAt: Date;
  reason: string | null;
}): Promise<AvailabilityException> {
  return db().availabilityException.create({ data });
}

/** Deletes the doctor's own exception; false if there's no such one. */
export async function deleteException(doctorId: string, id: string): Promise<boolean> {
  const result = await db().availabilityException.deleteMany({ where: { id, doctorId } });
  return result.count === 1;
}

// --- Appointments ----------------------------------------------------------------------------

export type { Appointment, AppointmentStatus };

/** Statuses that occupy a slot (must match the appointment_no_overlap constraint). */
export const ACTIVE_STATUSES: AppointmentStatus[] = ['pending_payment', 'confirmed', 'in_progress'];

/** Times the doctor is booked in [from, to). */
export async function findBusyIntervals(
  doctorId: string,
  from: Date,
  to: Date,
): Promise<{ startsAt: Date; endsAt: Date }[]> {
  return db().appointment.findMany({
    where: {
      doctorId,
      status: { in: ACTIVE_STATUSES },
      startsAt: { lt: to },
      endsAt: { gt: from },
    },
    select: { startsAt: true, endsAt: true },
  });
}

export async function insertAppointment(data: {
  patientId: string;
  doctorId: string;
  consultationTypeId: string;
  startsAt: Date;
  endsAt: Date;
  feePesewas: number;
  holdExpiresAt: Date;
}): Promise<Appointment> {
  return db().appointment.create({ data: { ...data, status: 'pending_payment' } });
}

export async function findAppointment(id: string): Promise<Appointment | null> {
  return db().appointment.findUnique({ where: { id } });
}

export async function findPendingForPatient(patientId: string): Promise<Appointment | null> {
  return db().appointment.findFirst({ where: { patientId, status: 'pending_payment' } });
}

export async function findForPatient(patientId: string): Promise<Appointment[]> {
  return db().appointment.findMany({
    where: { patientId },
    orderBy: { startsAt: 'desc' },
    take: 50,
  });
}

/**
 * Serializes bookings for one doctor until the transaction ends. Without it, colliding inserts
 * wait on each other inside the exclusion constraint and can deadlock (40P01). The constraint is
 * still what prevents double booking.
 */
export async function lockDoctorSchedule(doctorId: string): Promise<void> {
  await db()
    .$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`appointment:doctor:${doctorId}`}, 0))::text`;
}

/** Locks the row for the rest of the transaction; every transition goes through this. */
export async function lockAppointment(id: string): Promise<Appointment | null> {
  await db().$queryRaw`SELECT id FROM appointment WHERE id = ${id}::uuid FOR UPDATE`;
  return db().appointment.findUnique({ where: { id } });
}

/** Writes a transition: the status change (guarded by the expected status) and its history row. */
export async function writeTransition(data: {
  appointmentId: string;
  transition: string;
  fromStatus: AppointmentStatus | null;
  toStatus: AppointmentStatus;
  actorType: string;
  actorId: string | null;
  reason: string | null;
  holdExpiresAt?: Date | null;
}): Promise<void> {
  if (data.fromStatus !== null) {
    const updated = await db().appointment.updateMany({
      where: { id: data.appointmentId, status: data.fromStatus },
      data: {
        status: data.toStatus,
        ...(data.holdExpiresAt === undefined ? {} : { holdExpiresAt: data.holdExpiresAt }),
      },
    });
    if (updated.count !== 1)
      throw new Error(`Appointment ${data.appointmentId} changed concurrently`);
  }
  await db().appointmentEvent.create({
    data: {
      appointmentId: data.appointmentId,
      transition: data.transition,
      fromStatus: data.fromStatus,
      toStatus: data.toStatus,
      actorType: data.actorType,
      actorId: data.actorId,
      reason: data.reason,
    },
  });
}

/**
 * The Postgres error behind a failed write, if any: "23P01" (exclusion: the slot is taken) or
 * "23505" (unique: e.g. a second unpaid booking).
 */
export function postgresErrorCode(err: unknown): string | null {
  const seen = new Set<unknown>();
  const visit = (value: unknown): string | null => {
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    const record = value as Record<string, unknown>;
    for (const key of ['code', 'originalCode']) {
      const code = record[key];
      if (code === 'P2002') return '23505'; // Prisma's name for a unique violation
      // Postgres SQLSTATEs are 5 characters; Prisma's own codes ("P…") are skipped.
      if (typeof code === 'string' && /^[0-9A-O][0-9A-Z]{4}$/.test(code)) return code;
    }
    for (const key of ['cause', 'meta', 'driverAdapterError']) {
      const found = visit(record[key]);
      if (found) return found;
    }
    return null;
  };
  return visit(err);
}
