# notifications

**Owns:** `notification_log` (one row per delivery attempt).
**Exposes** (`notifications.service.ts`): `deliver({ template, params, to, userId })`, and `memoryOutbox()` for tests.

- A leaf module: renders a template (`templates.ts`), sends it now, logs SENT or FAILED, and rethrows on failure so the calling job retries.
- Callers pass the address; it is never stored. Modules that send later do it in their own jobs with IDs only, loading addresses at send time.
- Templates declare `secretParams` (e.g. invite links): rendered, never logged. Never pass PHI.
- Transports come from config: `EMAIL_TRANSPORT=smtp|memory`, `SMS_TRANSPORT=mailpit|memory`. Until an SMS provider is chosen, SMS arrive in Mailpit as emails titled `SMS → +233…`.
