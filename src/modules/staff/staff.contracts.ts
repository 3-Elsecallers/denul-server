import { z } from '../../platform/zod.js';

const StaffRoleSchema = z.enum(['ADMIN', 'DOCTOR', 'PHARMACIST', 'RIDER']);
const RegistrationBodySchema = z.enum(['MDC', 'PHARMACY_COUNCIL', 'NONE']);

export const CreateStaffMemberSchema = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email()),
    phone: z
      .string()
      .trim()
      .regex(/^\+[1-9]\d{7,14}$/, 'must be in international format, e.g. +233201234567'),
    fullName: z.string().trim().min(1).max(120),
    title: z.string().trim().max(20).nullable().default(null).openapi({ example: 'Dr.' }),
    specialty: z.string().trim().max(120).nullable().default(null),
    roles: z.array(StaffRoleSchema).min(1).max(4),
    registrationBody: RegistrationBodySchema,
    registrationNumber: z.string().trim().min(1).max(40).nullable().default(null),
  })
  .superRefine((value, ctx) => {
    // Regulated roles carry their regulator's registration (MDC for doctors, Pharmacy Council
    // for pharmacists). A pharmacist who is also a doctor is not a supported combination.
    const required = value.roles.includes('DOCTOR')
      ? 'MDC'
      : value.roles.includes('PHARMACIST')
        ? 'PHARMACY_COUNCIL'
        : null;
    if (required && value.registrationBody !== required) {
      ctx.addIssue({
        code: 'custom',
        path: ['registrationBody'],
        message: `must be ${required} for this role`,
      });
    }
    if (value.registrationBody !== 'NONE' && !value.registrationNumber) {
      ctx.addIssue({
        code: 'custom',
        path: ['registrationNumber'],
        message: 'is required when there is a registration body',
      });
    }
  })
  .openapi('CreateStaffMember');

export type CreateStaffMemberInput = z.input<typeof CreateStaffMemberSchema>;

export const StaffMemberSchema = z
  .object({
    userId: z.uuid(),
    fullName: z.string(),
    title: z.string().nullable(),
    specialty: z.string().nullable(),
    email: z.string(),
    phone: z.string(),
    roles: z.array(StaffRoleSchema),
    registrationBody: RegistrationBodySchema,
    registrationNumber: z.string().nullable(),
    status: z.enum(['invited', 'active', 'disabled']).openapi({
      description: 'invited: has not set a password yet',
    }),
  })
  .openapi('StaffMember');

export type StaffMember = z.infer<typeof StaffMemberSchema>;

export const StaffListSchema = z.object({ items: z.array(StaffMemberSchema) }).openapi('StaffList');

export const StaffUserIdParamsSchema = z.object({ userId: z.uuid() });
