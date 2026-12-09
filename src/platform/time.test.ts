import { describe, expect, it } from 'vitest';
import { addDays, ageOn, clinicInstant, localDateOf, weekdayOf } from './time.js';

describe('clinic time (Africa/Accra, GMT all year)', () => {
  it('converts wall-clock times to instants', () => {
    expect(clinicInstant('2026-12-14', '09:00').toISOString()).toBe('2026-12-14T09:00:00.000Z');
    expect(clinicInstant('2026-06-14', '23:30').toISOString()).toBe('2026-06-14T23:30:00.000Z');
  });

  it('gives the clinic date of an instant', () => {
    expect(localDateOf(new Date('2026-12-14T23:59:59Z'))).toBe('2026-12-14');
    expect(localDateOf(new Date('2026-12-15T00:00:00Z'))).toBe('2026-12-15');
  });

  it('knows weekdays and adds days across months and leap years', () => {
    expect(weekdayOf('2026-12-14')).toBe(1); // Monday
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('counts age by birthdays', () => {
    expect(ageOn('2008-12-09', '2026-12-09')).toBe(18);
    expect(ageOn('2008-12-10', '2026-12-09')).toBe(17);
    expect(ageOn('2008-02-29', '2026-02-28')).toBe(17);
    expect(ageOn('2008-02-29', '2026-03-01')).toBe(18);
  });
});
