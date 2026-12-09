import { z } from '../../platform/zod.js';
import { GHANA_CARD_PATTERN, normalizeGhanaCard } from './ghana-card.js';

export const MINIMUM_AGE = 18;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((v) => (v === '' ? null : v));

/** The policy versions the patient was shown and accepted (must be the current ones). */
export const AcceptedPoliciesSchema = z
  .object({
    termsVersion: z.string().min(1).max(40),
    privacyVersion: z.string().min(1).max(40),
    refundPolicyVersion: z.string().min(1).max(40),
  })
  .openapi('AcceptedPolicies');

export const RegisterPatientSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).openapi({ example: 'Ama Owusu' }),
    dateOfBirth: z.iso.date().openapi({ example: '1990-04-12' }),
    sex: z.enum(['MALE', 'FEMALE']),
    ghanaCard: z
      .string()
      .transform(normalizeGhanaCard)
      .pipe(z.string().regex(GHANA_CARD_PATTERN, 'must look like GHA-123456789-0'))
      .openapi({ example: 'GHA-123456789-0' }),
    ghanaPostGps: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}-\d{3,4}-\d{3,4}$/, 'must look like GA-492-3954')
      .openapi({ example: 'GA-492-3954', description: 'Ghana Post GPS digital address' }),
    addressLandmark: optionalText(200).openapi({ example: 'Opposite the Shell station' }),
    city: z.string().trim().min(1).max(80).openapi({ example: 'Accra' }),
    acceptedPolicies: AcceptedPoliciesSchema,
  })
  .openapi('RegisterPatient');

export type RegisterPatientInput = z.input<typeof RegisterPatientSchema>;

export const PatientProfileSchema = z
  .object({
    patientId: z.uuid(),
    fullName: z.string(),
    dateOfBirth: z.iso.date(),
    sex: z.enum(['MALE', 'FEMALE']),
    /** Never the full number. */
    ghanaCardMasked: z.string().openapi({ example: 'GHA-•••••••89-0' }),
    ghanaPostGps: z.string(),
    addressLandmark: z.string().nullable(),
    city: z.string(),
    /** False when the clinic has published new policy versions the patient hasn't accepted. */
    policiesCurrent: z.boolean(),
  })
  .openapi('PatientProfile');

export type PatientProfile = z.infer<typeof PatientProfileSchema>;
