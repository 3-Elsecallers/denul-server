# identity

**Owns:** `user`, `user_role`, `session`, `password_setup_token`, `otp_challenge`.
**Exposes** (`identity.service.ts`): `loginStaff`, `resolveSession` (wired into the session middleware), `logout`, `getSignedInUser`, `createStaffAccount` (call inside the caller's transaction), `getStaffAccounts`, `resendInvite`, `setPasswordWithToken`, `requestPatientLoginCode`, `verifyPatientLoginCode`, `requestEmailCode`, `verifyEmailCode`, `hasVerifiedEmail`, `patientSessionMaxAgeMs`; job handlers `sendInvite`, `sendLockoutNotice`.
**Routes:** `POST /api/auth/staff/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/password-setup`, `POST /api/auth/patient/code`, `POST /api/auth/patient/verify`, `POST /api/auth/email/code`, `POST /api/auth/email/verify`.

- **Passwords** (`passwords.ts`): argon2id (19 MiB, t=2, p=1). Policy: 12–128 characters, not common (`common-passwords.ts`, generated), not containing the email's local part.
- **Staff login:** every failure is the same `401 invalid_credentials` with similar timing (dummy verify). 5 consecutive failures lock the account for 15 minutes and email the user; plus 20 attempts per IP per 15 minutes.
- **Patient sign-in (ADR-0020):** phone + 6-digit SMS code (`otp.ts`); the first sign-in creates the account. Codes: 10 minutes, 5 tries, single use, replaced by a newer one; one a minute and 3 per 15 minutes per phone, plus per-IP limits. Stored as HMAC-SHA256 (`OTP_HMAC_KEY`) bound to purpose and target. Staff and disabled accounts' phones get no code, with the same response.
- **Patient email (ADR-0011):** null until verified with an emailed code (bound to the signed-in user). "Already in use" (`409 email_taken`) is revealed only after the code proves ownership.
- **Sessions:** 256-bit random token in cookie `sid` (HttpOnly, Secure, SameSite=Lax); only its SHA-256 is stored (DB CHECK). Staff: 30-minute idle, 12-hour absolute, browser-session cookie. Patients: 7-day idle, 30-day absolute, persistent cookie (env). Disabled users' sessions stop working immediately.
- **Invites:** the job creates the token at send time (never in job data or logs) and puts it in the link's `#fragment` (never sent to servers). 48 hours, single use, replaced by a newer invite. Setting a password verifies the email and signs out other sessions.
- A user's staff roles may combine (pharmacist + rider); `PATIENT` never combines with staff roles.
