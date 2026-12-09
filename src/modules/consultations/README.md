# consultations

**Owns:** `intake` 🩺 (encounters and clinical notes come after the skeleton).
**Exposes** (`consultations.service.ts`): `createIntake` (inside the booking transaction), `IntakeInputSchema`.
**Routes:** none yet: the intake is submitted with the booking (`POST /api/appointments`).

- Intake writes are audited (`intake.created`, IDs only). The text is PHI: never logged, never in notifications.
