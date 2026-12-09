import { PhoneSchema } from '../../platform/phone.js';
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
    /** Patients have none until they verify one. */
    email: z.string().nullable(),
    emailVerified: z.boolean(),
    phone: z.string(),
    roles: z.array(z.enum(['ADMIN', 'DOCTOR', 'PHARMACIST', 'RIDER', 'PATIENT'])),
  })
  .openapi('SignedInUser');

const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email())
  .openapi({ example: 'ama@example.com' });

const CodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'enter the 6-digit code')
  .openapi({ example: '123456' });

export const RequestLoginCodeSchema = z.object({ phone: PhoneSchema }).openapi('RequestLoginCode');

export const VerifyLoginCodeSchema = z
  .object({ phone: PhoneSchema, code: CodeSchema })
  .openapi('VerifyLoginCode');

export const RequestEmailCodeSchema = z.object({ email: EmailSchema }).openapi('RequestEmailCode');

export const VerifyEmailCodeSchema = z
  .object({ email: EmailSchema, code: CodeSchema })
  .openapi('VerifyEmailCode');

export const CodeSentSchema = z
  .object({
    expiresInSeconds: z.int(),
    /** Ask for another code no sooner than this. */
    resendAfterSeconds: z.int(),
  })
  .openapi('CodeSent');

export type SignedInUser = z.infer<typeof SignedInUserSchema>;
