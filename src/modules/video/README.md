# video

**Owns:** `video_meeting`.
**Exposes** (`video.service.ts`): `requestMeeting` (inside the confirming transaction), `getMeetingUrl`; job handlers `createMeeting`, `sendMeetingLink`; `fakeMeetingProviderForTests`.
**Routes:** none.

- **ADR-0007, ADR-0021.** One meeting per appointment, requested when the appointment is confirmed. The job creates it with the provider (`provider.ts`; only the fake exists until Workspace credentials do, spec Q3), then a second job sends the link: SMS and email to the patient, email to the doctor.
- The meeting row holds its own copy of the times and attendees (user IDs), so this module never calls scheduling. Contacts are loaded from identity when the job runs.
- The calendar title is non-clinical only ("Consultation — Dr. Kofi Mensah"). The link is a secret notification parameter (never logged).
- Retries: 5, with backoff. After the last attempt the meeting is FAILED and admins are emailed; cancelling with a refund (A6) comes with refunds.
