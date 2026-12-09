import { describe, expect, it } from 'vitest';
import { computeSlots, findOverlap, type SlotQuery, type WeeklyRule } from './slots.js';

// 2026-12-14 is a Monday. Accra is GMT, so local times equal UTC here.
const monday9to12: WeeklyRule = {
  weekday: 1,
  startTimeLocal: '09:00',
  endTimeLocal: '12:00',
  effectiveFrom: '2026-12-01',
  effectiveTo: null,
};

const base: SlotQuery = {
  rules: [monday9to12],
  blocked: [],
  from: '2026-12-14',
  to: '2026-12-14',
  durationMinutes: 20,
  earliest: new Date('2026-12-01T00:00:00Z'),
  latest: new Date('2027-01-31T00:00:00Z'),
};

const starts = (q: SlotQuery) => computeSlots(q).map((s) => s.startsAt.toISOString().slice(11, 16));
const at = (time: string, date = '2026-12-14') => new Date(`${date}T${time}:00Z`);

describe('computeSlots', () => {
  it('lays slots back to back from the start, dropping one that does not fit', () => {
    expect(starts(base)).toEqual([
      '09:00',
      '09:20',
      '09:40',
      '10:00',
      '10:20',
      '10:40',
      '11:00',
      '11:20',
      '11:40',
    ]);
    expect(starts({ ...base, durationMinutes: 50 })).toEqual(['09:00', '09:50', '10:40']); // 11:30 won't fit
  });

  it('only uses rules for that weekday and within their effective dates', () => {
    expect(starts({ ...base, from: '2026-12-15', to: '2026-12-15' })).toEqual([]); // Tuesday
    expect(starts({ ...base, rules: [{ ...monday9to12, effectiveFrom: '2026-12-15' }] })).toEqual(
      [],
    );
    expect(starts({ ...base, rules: [{ ...monday9to12, effectiveTo: '2026-12-13' }] })).toEqual([]);
    expect(
      starts({ ...base, rules: [{ ...monday9to12, effectiveTo: '2026-12-14' }] }),
    ).toHaveLength(9);
  });

  it('excludes slots that overlap time off', () => {
    const timeOff = { startsAt: at('09:30'), endsAt: at('10:30') };
    expect(starts({ ...base, blocked: [timeOff] })).toEqual([
      '09:00',
      '10:40',
      '11:00',
      '11:20',
      '11:40',
    ]);
  });

  it('excludes booked times, but a booking ending exactly at a slot start does not block it', () => {
    const booked = { startsAt: at('09:20'), endsAt: at('09:40') };
    expect(starts({ ...base, blocked: [booked] })).toEqual([
      '09:00',
      '09:40',
      '10:00',
      '10:20',
      '10:40',
      '11:00',
      '11:20',
      '11:40',
    ]);
  });

  it('respects the booking window (minimum notice and horizon)', () => {
    expect(starts({ ...base, earliest: at('10:05') })).toEqual([
      '10:20',
      '10:40',
      '11:00',
      '11:20',
      '11:40',
    ]);
    expect(starts({ ...base, latest: at('09:40') })).toEqual(['09:00', '09:20']);
  });

  it('covers several days, in order', () => {
    const slots = computeSlots({
      ...base,
      from: '2026-12-14',
      to: '2026-12-21',
      durationMinutes: 60,
    });
    expect(slots.map((s) => s.startsAt.toISOString().slice(0, 16))).toEqual([
      '2026-12-14T09:00',
      '2026-12-14T10:00',
      '2026-12-14T11:00',
      '2026-12-21T09:00',
      '2026-12-21T10:00',
      '2026-12-21T11:00',
    ]);
  });
});

describe('findOverlap', () => {
  it('finds overlapping hours on the same weekday only', () => {
    const r = (weekday: number, s: string, e: string) => ({
      weekday,
      startTimeLocal: s,
      endTimeLocal: e,
    });
    expect(
      findOverlap([r(1, '09:00', '12:00'), r(1, '12:00', '15:00'), r(2, '10:00', '11:00')]),
    ).toBeNull();
    expect(findOverlap([r(1, '09:00', '12:00'), r(1, '11:00', '15:00')])).toBe(1);
  });
});
