import type { AvailabilityException, AvailabilityRule } from '../../generated/prisma/client.js';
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
