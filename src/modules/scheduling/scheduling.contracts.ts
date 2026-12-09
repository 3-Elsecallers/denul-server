import { z } from '../../platform/zod.js';

const TimeOfDay = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time like 09:00')
  .openapi({ example: '09:00' });

export const WeeklyHoursEntrySchema = z
  .object({
    /** 0 = Sunday … 6 = Saturday. */
    weekday: z.int().min(0).max(6),
    startTime: TimeOfDay,
    endTime: TimeOfDay.openapi({ example: '13:00' }),
  })
  .refine((e) => e.startTime < e.endTime, { path: ['endTime'], error: 'must be after the start' })
  .openapi('WeeklyHoursEntry');

export const SetWeeklyHoursSchema = z
  .object({ hours: z.array(WeeklyHoursEntrySchema).max(21) })
  .openapi('SetWeeklyHours');

export const AddTimeOffSchema = z
  .object({
    /** Clinic time (Africa/Accra), e.g. "2026-12-24T09:00". */
    startsAtLocal: z.iso.datetime({ local: true }).openapi({ example: '2026-12-24T00:00' }),
    endsAtLocal: z.iso.datetime({ local: true }).openapi({ example: '2026-12-27T00:00' }),
    reason: z
      .string()
      .trim()
      .max(120)
      .nullable()
      .default(null)
      .openapi({ description: 'Seen by staff only', example: 'Annual leave' }),
  })
  .openapi('AddTimeOff');

export const TimeOffSchema = z
  .object({
    id: z.uuid(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    reason: z.string().nullable(),
  })
  .openapi('TimeOff');

export const AvailabilitySchema = z
  .object({
    hours: z.array(WeeklyHoursEntrySchema),
    /** Upcoming and current time off. */
    timeOff: z.array(TimeOffSchema),
  })
  .openapi('Availability');

export const TimeOffIdParamsSchema = z.object({ id: z.uuid() });

export const DoctorSchema = z
  .object({ userId: z.uuid(), displayName: z.string(), specialty: z.string().nullable() })
  .openapi('Doctor');

export const DoctorListSchema = z.object({ items: z.array(DoctorSchema) }).openapi('DoctorList');

export const SlotsParamsSchema = z.object({ doctorId: z.uuid() });

export const SlotsQuerySchema = z
  .object({
    consultationTypeId: z.uuid(),
    /** Clinic dates, inclusive; at most 31 days. */
    from: z.iso.date(),
    to: z.iso.date(),
  })
  .refine((q) => q.from <= q.to, { path: ['to'], error: 'must not be before from' });

export const SlotsSchema = z
  .object({
    doctorId: z.uuid(),
    consultationTypeId: z.uuid(),
    durationMinutes: z.int(),
    slots: z.array(z.object({ startsAt: z.iso.datetime(), endsAt: z.iso.datetime() })),
  })
  .openapi('Slots');

export type Availability = z.infer<typeof AvailabilitySchema>;
export type WeeklyHoursEntry = z.infer<typeof WeeklyHoursEntrySchema>;
export type AddTimeOffInput = z.input<typeof AddTimeOffSchema>;
export type TimeOff = z.infer<typeof TimeOffSchema>;
export type Slots = z.infer<typeof SlotsSchema>;
