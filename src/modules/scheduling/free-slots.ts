import {
  addDays,
  clinicInstant,
  dateColumnToLocal,
  localToDateColumn,
  type LocalDate,
} from '../../platform/time.js';
import { getSettings } from '../clinic-config/clinic-config.service.js';
import * as repo from './scheduling.repo.js';
import { computeSlots, type Interval } from './slots.js';

/**
 * A doctor's free slots between two clinic dates (inclusive): weekly hours − time off −
 * active appointments, within the clinic's booking window. Used by the public slots endpoint
 * and by booking, so a patient can only book a slot the endpoint would have offered.
 */
export async function freeSlots(input: {
  doctorId: string;
  durationMinutes: number;
  from: LocalDate;
  to: LocalDate;
  now?: Date;
}): Promise<Interval[]> {
  const settings = await getSettings();
  const now = input.now ?? new Date();
  const rangeStart = clinicInstant(input.from, '00:00');
  const rangeEnd = clinicInstant(addDays(input.to, 1), '00:00');
  const [rules, timeOff, booked] = await Promise.all([
    repo.findRules(input.doctorId, localToDateColumn(input.from), localToDateColumn(input.to)),
    repo.findExceptions(input.doctorId, rangeStart, rangeEnd),
    repo.findBusyIntervals(input.doctorId, rangeStart, rangeEnd),
  ]);
  return computeSlots({
    rules: rules.map((r) => ({
      weekday: r.weekday,
      startTimeLocal: r.startTimeLocal,
      endTimeLocal: r.endTimeLocal,
      effectiveFrom: dateColumnToLocal(r.effectiveFrom),
      effectiveTo: r.effectiveTo ? dateColumnToLocal(r.effectiveTo) : null,
    })),
    blocked: [...timeOff, ...booked],
    from: input.from,
    to: input.to,
    durationMinutes: input.durationMinutes,
    earliest: new Date(now.getTime() + settings.minBookingNoticeMinutes * 60_000),
    latest: new Date(now.getTime() + settings.bookingHorizonDays * 86_400_000),
  });
}
