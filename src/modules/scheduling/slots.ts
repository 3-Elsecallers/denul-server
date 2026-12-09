import { addDays, clinicInstant, weekdayOf, type LocalDate } from '../../platform/time.js';

/**
 * Slot computation (domain-model.md §2.5): slots are computed, never stored.
 * slots = weekly hours − time off − booked appointments − outside the booking window.
 * Layout: back to back from the start of each block of hours, each slot the consultation's
 * length (decision of 2026-12-09). A slot that doesn't fit before the block ends is dropped.
 */
export interface WeeklyRule {
  weekday: number;
  startTimeLocal: string;
  endTimeLocal: string;
  effectiveFrom: LocalDate;
  effectiveTo: LocalDate | null;
}

export interface Interval {
  startsAt: Date;
  endsAt: Date;
}

export interface SlotQuery {
  rules: WeeklyRule[];
  /** Time off and booked appointments. */
  blocked: Interval[];
  /** Clinic dates, inclusive. */
  from: LocalDate;
  to: LocalDate;
  durationMinutes: number;
  /** Booking window: no slot starts before `earliest` or at/after `latest`. */
  earliest: Date;
  latest: Date;
}

const overlaps = (a: Interval, b: Interval) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

export function computeSlots(query: SlotQuery): Interval[] {
  const step = query.durationMinutes * 60_000;
  const slots: Interval[] = [];
  for (let date = query.from; date <= query.to; date = addDays(date, 1)) {
    const weekday = weekdayOf(date);
    const rules = query.rules.filter(
      (r) =>
        r.weekday === weekday &&
        r.effectiveFrom <= date &&
        (r.effectiveTo === null || r.effectiveTo >= date),
    );
    for (const rule of rules) {
      const blockEnd = clinicInstant(date, rule.endTimeLocal).getTime();
      for (
        let start = clinicInstant(date, rule.startTimeLocal).getTime();
        start + step <= blockEnd;
        start += step
      ) {
        const slot = { startsAt: new Date(start), endsAt: new Date(start + step) };
        if (slot.startsAt < query.earliest || slot.startsAt >= query.latest) continue;
        if (query.blocked.some((b) => overlaps(slot, b))) continue;
        slots.push(slot);
      }
    }
  }
  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/** Rules for one weekday must not overlap (they'd produce overlapping slots). */
export function findOverlap(
  rules: { weekday: number; startTimeLocal: string; endTimeLocal: string }[],
): number | null {
  for (let weekday = 0; weekday <= 6; weekday++) {
    const day = rules
      .filter((r) => r.weekday === weekday)
      .sort((a, b) => a.startTimeLocal.localeCompare(b.startTimeLocal));
    for (let i = 1; i < day.length; i++) {
      const prev = day[i - 1];
      const cur = day[i];
      if (prev && cur && cur.startTimeLocal < prev.endTimeLocal) return weekday;
    }
  }
  return null;
}
