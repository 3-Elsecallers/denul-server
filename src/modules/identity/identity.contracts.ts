import { z } from '../../platform/zod.js';

export const StaffLoginSchema = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email()).openapi({ example: 'ama@clinic.test' }),
    // Length is capped so a huge body can't make argon2 do huge work; the policy itself is
    // checked only when a password is set.
    password: z.string().min(1).max(256),
  })
  .openapi('StaffLogin');

export const PasswordSetupSchema = z
  .object({
    token: z.string().min(1).max(100).openapi({ description: 'From the emailed link' }),
    password: z.string().min(1).max(256),
  })
  .openapi('PasswordSetup');

export const SignedInUserSchema = z
  .object({
    userId: z.uuid(),
    email: z.string(),
    roles: z.array(z.enum(['ADMIN', 'DOCTOR', 'PHARMACIST', 'RIDER', 'PATIENT'])),
  })
  .openapi('SignedInUser');

export type SignedInUser = z.infer<typeof SignedInUserSchema>;
