# patients

**Owns:** `patient` 🩺, `consent`.
**Exposes** (`patients.service.ts`): `registerPatient`, `getOwnProfile`, `acceptCurrentPolicies`, `isReadyToBook` (for booking, M9).
**Routes:** `POST /api/patients/me`, `GET /api/patients/me`, `POST /api/patients/me/policies` (all `PATIENT`).

- **Registration** (ADR-0017, ADR-0020): profile, Ghana Card and consents in one transaction. Adults only (18+ in clinic time). The client sends the policy versions it showed; they must be the current ones (`GET /api/clinic` → `policies`).
- **Ghana Card** (`ghana-card.ts`): format `GHA-123456789-0`, normalized to upper case. AES-256-GCM with the user ID as associated data (`GHANA_CARD_ENC_KEY`), stored as `v1.<base64url>`; HMAC-SHA256 (`GHANA_CARD_HMAC_KEY`) for duplicate detection; a masked form for display. The number is never returned or logged.
- **Duplicate card:** `422 registration_refused` with a message that doesn't say why (no enumeration), an audit entry with the reason, and a per-IP limit (10 per hour). A race between two registrations is caught by the unique index and refused the same way.
- **Reads are audited** (`patient.viewed`), including a patient reading their own profile.
- **Consents** are append-only in the database (the app role can't UPDATE or DELETE).
- Deferred: allergies, medication and conditions (medical history); admin view and Ghana Card reveal.
