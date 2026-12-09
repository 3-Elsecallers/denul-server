import { Router } from 'express';
import { defineRoute } from '../../platform/http.js';
import {
  AddTimeOffSchema,
  AvailabilitySchema,
  DoctorListSchema,
  SetWeeklyHoursSchema,
  SlotsParamsSchema,
  SlotsQuerySchema,
  SlotsSchema,
  TimeOffIdParamsSchema,
  TimeOffSchema,
} from './scheduling.contracts.js';
import {
  addOwnTimeOff,
  getOwnAvailability,
  getSlots,
  listDoctors,
  removeOwnTimeOff,
  setOwnWeeklyHours,
} from './scheduling.service.js';

export function schedulingRouter(): Router {
  const router = Router();
  const doctorOnly = { roles: ['DOCTOR'] } as const;

  defineRoute(router, {
    method: 'get',
    path: '/scheduling/me/availability',
    summary: "The signed-in doctor's weekly hours and upcoming time off",
    tags: ['Scheduling'],
    access: doctorOnly,
    response: { status: 200, description: 'Availability', schema: AvailabilitySchema },
    handler: ({ actor }) => getOwnAvailability(actor),
  });

  defineRoute(router, {
    method: 'put',
    path: '/scheduling/me/hours',
    summary: "Replace the signed-in doctor's weekly hours (from today)",
    tags: ['Scheduling'],
    access: doctorOnly,
    body: SetWeeklyHoursSchema,
    response: { status: 200, description: 'Updated availability', schema: AvailabilitySchema },
    errors: [{ status: 400, description: 'Hours overlap on a day (hours_overlap)' }],
    handler: ({ actor, body, context }) => setOwnWeeklyHours(actor, body.hours, context),
  });

  defineRoute(router, {
    method: 'post',
    path: '/scheduling/me/time-off',
    summary: 'Add time off (no bookings in this period)',
    tags: ['Scheduling'],
    access: doctorOnly,
    body: AddTimeOffSchema,
    response: { status: 201, description: 'Added', schema: TimeOffSchema },
    errors: [{ status: 400, description: 'Ends before it starts, in the past, or too long' }],
    handler: ({ actor, body, context }) => addOwnTimeOff(actor, body, context),
  });

  defineRoute(router, {
    method: 'delete',
    path: '/scheduling/me/time-off/:id',
    summary: 'Remove time off',
    tags: ['Scheduling'],
    access: doctorOnly,
    params: TimeOffIdParamsSchema,
    response: { status: 204, description: 'Removed', schema: null },
    errors: [{ status: 404, description: 'Not found (or not yours)' }],
    handler: async ({ actor, params, context }) => {
      await removeOwnTimeOff(actor, params.id, context);
      return undefined;
    },
  });

  defineRoute(router, {
    method: 'get',
    path: '/doctors',
    summary: 'Doctors patients can book',
    tags: ['Scheduling'],
    access: 'public',
    response: { status: 200, description: 'Doctors', schema: DoctorListSchema },
    handler: async () => ({ items: await listDoctors() }),
  });

  defineRoute(router, {
    method: 'get',
    path: '/doctors/:doctorId/slots',
    summary: "A doctor's free slots for a consultation type",
    description: 'Clinic dates, inclusive, at most 31 days; limited to the booking window.',
    tags: ['Scheduling'],
    access: 'public',
    params: SlotsParamsSchema,
    query: SlotsQuerySchema,
    response: { status: 200, description: 'Free slots, earliest first', schema: SlotsSchema },
    errors: [
      { status: 400, description: 'Range longer than 31 days (range_too_long)' },
      { status: 404, description: 'Unknown doctor or consultation type' },
    ],
    handler: ({ params, query }) => getSlots({ doctorId: params.doctorId, ...query }),
  });

  return router;
}
