# scheduling

**Owns:** `availability_rule`, `availability_exception` (appointments arrive in M9).
**Exposes** (`scheduling.service.ts`): `getOwnAvailability`, `setOwnWeeklyHours`, `addOwnTimeOff`, `removeOwnTimeOff`, `listDoctors`, `getSlots`.
**Routes:** `GET /api/scheduling/me/availability`, `PUT /api/scheduling/me/hours`, `POST /api/scheduling/me/time-off`, `DELETE /api/scheduling/me/time-off/:id` (`DOCTOR`, own only); `GET /api/doctors`, `GET /api/doctors/:doctorId/slots` (public).

- **Slots are computed, not stored** (`slots.ts`, pure and unit-tested): weekly hours − time off − booked times, within the booking window (`minBookingNoticeMinutes`, `bookingHorizonDays` in clinic settings). Back to back from the start of each block (ADR-0020). At most 31 days per request.
- **Weekly hours** are clinic wall-clock times (`platform/time.ts`, Africa/Accra). Saving replaces the set from today; earlier rules are kept with an end date. Blocks on the same day may not overlap.
- **Time off** is entered in clinic time (`startsAtLocal`, `endsAtLocal`) and stored as UTC instants. Its reason is seen by staff only.
- **Bookable doctors:** active staff with the `DOCTOR` role who have set their password (from the staff module). Only name, title and specialty are public.
- M9 adds the doctor's active appointments to the blocked times, and the DB exclusion constraint against double booking.
