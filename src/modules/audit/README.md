# audit

**Owns:** `audit_log` (model `AuditLog`).
**Exposes** (`audit.service.ts`): `record(entry)`, `AUDIT_ACTIONS`, types `AuditAction`, `AuditEntry`, `AuditMetadata`.

- Append-only. The app's database role (`denul_app`) has INSERT and SELECT on `audit_log`, but no
  UPDATE, DELETE or TRUNCATE (migration `audit_log`). There is deliberately no update or delete code.
- Call `record` **inside the same transaction** as the action it describes.
- `metadata` holds IDs, counts, flags and codes, never PHI. Keys that look like PHI or secrets
  (the logger's `SENSITIVE_KEYS`) are rejected at runtime.
- New actions are added to `AUDIT_ACTIONS` (`<resource>.<past-tense verb>`).
