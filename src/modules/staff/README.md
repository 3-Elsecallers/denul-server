# staff

**Owns:** `staff_profile` (one per staff user; `user_id` is identity's user ID, no relation).
**Exposes** (`staff.service.ts`): `createStaffMember(actor, input)`, `listStaff()`, `resendStaffInvite(actor, userId)`.
**Routes (ADMIN only):** `POST /api/staff`, `GET /api/staff`, `POST /api/staff/:userId/invite`.

- Creating a staff member creates the identity account, the profile and the invite job in **one transaction**.
- Doctors must be registered with MDC, pharmacists with the Pharmacy Council (contract + DB CHECK on the number).
- Deferred until needed: photo and signature image (file storage), the consultation types a doctor offers (for now every doctor offers every active type), disabling staff.
