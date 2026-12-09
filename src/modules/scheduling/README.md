# scheduling

**Owns:** `availability_rule`, `availability_exception`, `appointment`, `appointment_event`.
**Exposes** (`scheduling.service.ts`): `getOwnAvailability`, `setOwnWeeklyHours`, `addOwnTimeOff`, `removeOwnTimeOff`, `listDoctors`, `getSlots`, `bookAppointment`, `checkBookingPayment`, `abandonBooking`, `getOwnAppointment`, `listOwnAppointments`, `registerPaymentHandlers` (startup); job handlers in `booking.ts`.
**Routes:** `GET /api/scheduling/me/availability`, `PUT /api/scheduling/me/hours`, `POST /api/scheduling/me/time-off`, `DELETE /api/scheduling/me/time-off/:id` (`DOCTOR`, own only); `GET /api/doctors`, `GET /api/doctors/:doctorId/slots` (public); `POST /api/appointments`, `GET /api/appointments`, `GET /api/appointments/:id`, `POST /api/appointments/:id/payment/check`, `POST /api/appointments/:id/abandon` (`PATIENT`, own only).

- **Slots are computed, not stored** (`slots.ts`, pure and unit-tested): weekly hours − time off − booked times, within the booking window (`minBookingNoticeMinutes`, `bookingHorizonDays` in clinic settings). Back to back from the start of each block (ADR-0020). At most 31 days per request.
- **Weekly hours** are clinic wall-clock times (`platform/time.ts`, Africa/Accra). Saving replaces the set from today; earlier rules are kept with an end date. Blocks on the same day may not overlap.
- **Time off** is entered in clinic time (`startsAtLocal`, `endsAtLocal`) and stored as UTC instants. Its reason is seen by staff only.
- **Bookable doctors:** active staff with the `DOCTOR` role who have set their password (from the staff module). Only name, title and specialty are public.
- **Appointments** (`booking.ts`, `appointment.machine.ts`; ADR-0021): A1 book → `pending_payment` (slot held 10 minutes, intake, payment, expiry job), A2 confirm on payment (handler registered with payments; meeting request, confirmation and reminder jobs), A3 expire (job at the hold's end, after asking Paystack; or the patient abandons). Every change locks the row and writes an `appointment_event` (append-only). Transitions not in the machine are rejected (tested exhaustively).
- **No double booking:** the `appointment_no_overlap` exclusion constraint (active statuses) is the final word; booking also only accepts a slot the slots endpoint offers. Bookings for one doctor take an advisory lock first, so racing bookings get `slot_taken` rather than a deadlock. One unpaid booking per patient (partial unique index).
- **Booking guards:** verified email, registered with current policies, active consultation type, bookable doctor.
- **Messages** (jobs, IDs only): confirmation, reminders 24 h and 1 h before, late-payment alert to admins. No clinical content.
