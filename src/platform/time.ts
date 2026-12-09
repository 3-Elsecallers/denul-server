/**
 * Clinic time. Instants are stored in UTC; dates and times of day that people enter ("Monday
 * 09:00", a date of birth) are in the clinic's zone. Ghana is GMT all year, but the zone is
 * applied properly rather than assumed to be UTC.
 */
export const CLINIC_TIME_ZONE = 'Africa/Accra';

/** A calendar date, "YYYY-MM-DD". */
export type LocalDate = string;

const dateParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: CLINIC_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function partsOf(instant: Date): Record<string, number> {
  return Object.fromEntries(
    dateParts
      .formatToParts(instant)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );
}

/** The clinic's calendar date at an instant. */
export function localDateOf(instant: Date): LocalDate {
  const p = partsOf(instant);
  return `${String(p.year)}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** The zone's offset from UTC at an instant, in ms (positive east of Greenwich). */
function offsetMs(instant: Date): number {
  const p = partsOf(instant);
  const asUtc = Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The instant of a wall-clock time ("HH:MM") on a clinic date. */
export function clinicInstant(date: LocalDate, time: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y ?? 0, (m ?? 1) - 1, d, hh, mm);
  // Two passes handle a zone whose offset differs between the guess and the answer.
  let instant = wall - offsetMs(new Date(wall));
  instant = wall - offsetMs(new Date(instant));
  return new Date(instant);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: LocalDate): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A DATE column value (Prisma gives midnight UTC) as "YYYY-MM-DD". */
export function dateColumnToLocal(value: Date): LocalDate {
  return value.toISOString().slice(0, 10);
}

export function localToDateColumn(date: LocalDate): Date {
  return new Date(`${date}T00:00:00Z`);
}

/** Whole years between a birth date and a date (birthdays count from the day itself). */
export function ageOn(birthDate: LocalDate, on: LocalDate): number {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [y, m, d] = on.split('-').map(Number);
  const years = (y ?? 0) - (by ?? 0);
  const hadBirthday = (m ?? 0) > (bm ?? 0) || ((m ?? 0) === (bm ?? 0) && (d ?? 0) >= (bd ?? 0));
  return hadBirthday ? years : years - 1;
}

const displayDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: CLINIC_TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "Mon, 14 Dec 2026, 09:00 GMT": for messages to people, in clinic time. */
export function formatClinicDateTime(instant: Date): string {
  return `${displayDateTime.format(instant)} GMT`;
}
