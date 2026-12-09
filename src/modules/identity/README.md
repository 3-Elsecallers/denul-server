# identity

**Owns:** `user`, `user_role`, `session`, `password_setup_token`.
**Exposes** (`identity.service.ts`): `loginStaff`, `resolveSession` (wired into the session middleware), `logout`, `getSignedInUser`, `createStaffAccount` (call inside the caller's transaction), `getStaffAccounts`, `resendInvite`, `setPasswordWithToken`; job handlers `sendInvite`, `sendLockoutNotice`.
**Routes:** `POST /api/auth/staff/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/password-setup`.

- **Passwords** (`passwords.ts`): argon2id (19 MiB, t=2, p=1). Policy: 12–128 characters, not common (`common-passwords.ts`, generated), not containing the email's local part.
- **Login:** every failure is the same `401 invalid_credentials` with similar timing (dummy verify). 5 consecutive failures lock the account for 15 minutes and email the user; plus 20 attempts per IP per 15 minutes.
- **Sessions:** 256-bit random token in cookie `sid` (HttpOnly, Secure, SameSite=Lax); only its SHA-256 is stored (DB CHECK). Staff: 30-minute idle, 12-hour absolute (env). Disabled users' sessions stop working immediately.
- **Invites:** the job creates the token at send time (never in job data or logs) and puts it in the link's `#fragment` (never sent to servers). 48 hours, single use, replaced by a newer invite. Setting a password verifies the email and signs out other sessions.
- A user's staff roles may combine (pharmacist + rider); `PATIENT` never combines with staff roles (patients arrive in M8).
