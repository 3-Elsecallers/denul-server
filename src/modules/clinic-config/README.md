# clinic-config

**Owns:** `clinic_settings` (exactly one row, `id = 1`), `consultation_type`.
**Exposes** (`clinic-config.service.ts`): `getSettings()`, `getPublicProfile()`, `configureClinic(actor, input)`,
`saveConsultationType(actor, input)`, `listActiveConsultationTypes()`, `getConsultationType(id)`.
**Routes:** `GET /api/clinic`, `GET /api/consultation-types` (public).

- Everything clinic-specific that isn't a secret lives here (ADR-0001). Secrets stay in env.
- `GET /api/clinic` returns only the public profile, including the current policy versions patients accept; internal settings (hold times, grace periods…) never leave the server.
- Booking window: `bookingHorizonDays` (30) and `minBookingNoticeMinutes` (120), used by scheduling (ADR-0020).
- DB CHECKs (hand-written in the migration): single row, `#RRGGBB` colours, positive settings, fee ≥ 0, duration 5–240 minutes.
- Set up by the seed command (`src/cli/seed.ts`) until an admin settings screen exists.
