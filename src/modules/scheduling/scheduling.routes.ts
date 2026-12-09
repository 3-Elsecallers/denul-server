import { Router } from 'express';
import { defineRoute } from '../../platform/http.js';
import { RateLimiter } from '../../platform/rate-limit.js';
import {
  AddTimeOffSchema,
  AppointmentIdParamsSchema,
  AppointmentListSchema,
  AppointmentSchema,
  BookAppointmentSchema,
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
  abandonBooking,
  addOwnTimeOff,
  bookAppointment,
  checkBookingPayment,
  getOwnAppointment,
  listOwnAppointments,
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

  const patientOnly = { roles: ['PATIENT'] } as const;
  // Each booking opens a Paystack checkout: limit bursts per IP.
  const bookLimit = new RateLimiter({
    name: 'book-appointment',
    limit: 20,
    windowMs: 60 * 60_000,
    key: (req) => req.ip,
  });

  defineRoute(router, {
    method: 'post',
    path: '/appointments',
    summary: 'Book a slot (A1): holds it and opens a Paystack checkout',
    description:
      'The appointment is pending_payment until Paystack confirms the payment (webhook or server-side verify). Pay at payment.authorizationUrl before holdExpiresAt.',
    tags: ['Appointments'],
    access: patientOnly,
    rateLimit: bookLimit,
    body: BookAppointmentSchema,
    response: { status: 201, description: 'Booked, awaiting payment', schema: AppointmentSchema },
    errors: [
      {
        status: 403,
        description:
          'Email not verified (email_not_verified) or not registered (registration_incomplete)',
      },
      { status: 404, description: 'Unknown doctor or consultation type' },
      {
        status: 409,
        description:
          'Slot not available (slot_taken), another unpaid booking (pending_booking_exists), or policies changed',
      },
      {
        status: 502,
        description: 'Checkout could not be started (payment_unavailable); slot released',
      },
    ],
    handler: ({ actor, body, context }) => bookAppointment(actor, body, context),
  });

  defineRoute(router, {
    method: 'get',
    path: '/appointments',
    summary: "The signed-in patient's appointments, latest first",
    tags: ['Appointments'],
    access: patientOnly,
    response: { status: 200, description: 'Appointments', schema: AppointmentListSchema },
    handler: async ({ actor }) => ({ items: await listOwnAppointments(actor) }),
  });

  defineRoute(router, {
    method: 'get',
    path: '/appointments/:id',
    summary: "One of the signed-in patient's appointments",
    tags: ['Appointments'],
    access: patientOnly,
    params: AppointmentIdParamsSchema,
    response: { status: 200, description: 'The appointment', schema: AppointmentSchema },
    errors: [{ status: 404, description: 'Not found (or not yours)' }],
    handler: ({ actor, params }) => getOwnAppointment(actor, params.id),
  });

  defineRoute(router, {
    method: 'post',
    path: '/appointments/:id/payment/check',
    summary: 'After checkout: ask Paystack (server to server) whether the payment succeeded',
    tags: ['Appointments'],
    access: patientOnly,
    params: AppointmentIdParamsSchema,
    response: { status: 200, description: 'The appointment, updated', schema: AppointmentSchema },
    errors: [
      { status: 404, description: 'Not found (or not yours)' },
      { status: 503, description: 'Paystack unreachable (payment_check_unavailable)' },
    ],
    handler: ({ actor, params, context }) => checkBookingPayment(actor, params.id, context),
  });

  defineRoute(router, {
    method: 'post',
    path: '/appointments/:id/abandon',
    summary: 'Give up an unpaid booking (A3), releasing the slot',
    tags: ['Appointments'],
    access: patientOnly,
    params: AppointmentIdParamsSchema,
    response: { status: 200, description: 'Expired', schema: AppointmentSchema },
    errors: [
      { status: 404, description: 'Not found (or not yours)' },
      {
        status: 409,
        description: 'Not awaiting payment (not_pending), or paid after all (already_paid)',
      },
    ],
    handler: ({ actor, params, context }) => abandonBooking(actor, params.id, context),
  });

  return router;
}
