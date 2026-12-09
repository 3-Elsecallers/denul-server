import { z } from '../../platform/zod.js';

/** Public clinic profile: everything the web app needs to brand itself. No internal settings. */
export const ClinicProfileSchema = z
  .object({
    clinicName: z.string(),
    logoUrl: z.string().nullable(),
    primaryColor: z.string().openapi({ example: '#0F766E' }),
    accentColor: z.string().openapi({ example: '#F59E0B' }),
    contactPhone: z.string(),
    contactEmail: z.string(),
    address: z.string(),
    /** Versions a patient accepts at registration (sent back with POST /patients/me). */
    policies: z.object({
      termsVersion: z.string(),
      privacyVersion: z.string(),
      refundPolicyVersion: z.string(),
    }),
  })
  .openapi('ClinicProfile');

export const ConsultationTypeListSchema = z
  .object({
    items: z.array(
      z
        .object({
          id: z.uuid(),
          name: z.string(),
          description: z.string().nullable(),
          durationMinutes: z.int(),
          /** Integer pesewas (GHS 1 = 100 pesewas). */
          feePesewas: z.int(),
        })
        .openapi('ConsultationType'),
    ),
  })
  .openapi('ConsultationTypeList');

export type ClinicProfile = z.infer<typeof ClinicProfileSchema>;

const hexColour = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #RRGGBB colour');
const policyVersion = z.string().min(1).max(32);

/** Input to configure the clinic (seed command now, admin screen later). */
export const ConfigureClinicSchema = z.object({
  clinicName: z.string().min(1).max(120),
  legalName: z.string().min(1).max(200),
  logoUrl: z.url().nullable().default(null),
  primaryColor: hexColour,
  accentColor: hexColour,
  contactPhone: z.string().regex(/^\+233\d{9}$/, 'must be a Ghana number in E.164 (+233…)'),
  contactEmail: z.email(),
  address: z.string().min(1).max(300),
  termsVersion: policyVersion,
  privacyVersion: policyVersion,
  refundPolicyVersion: policyVersion,
  bookingHoldMinutes: z.int().positive().default(10),
  bookingHorizonDays: z.int().positive().max(365).default(30),
  minBookingNoticeMinutes: z.int().nonnegative().max(10_080).default(120),
  orderPaymentHoldMinutes: z.int().positive().default(30),
  noShowGraceMinutes: z.int().positive().default(15),
  rescheduleCutoffHours: z.int().nonnegative().default(24),
  maxPatientReschedules: z.int().nonnegative().default(1),
  earlyStartMinutes: z.int().nonnegative().default(10),
  maxRescheduleOptions: z.int().positive().default(3),
  rescheduleOptionCutoffMinutes: z.int().nonnegative().default(60),
  noShowDisputeWindowHours: z.int().nonnegative().default(48),
  prescriptionValidityDays: z.int().positive().default(30),
  releaseCodeTtlMinutes: z.int().positive().default(30),
  releaseCodeMaxAttempts: z.int().positive().default(5),
});

export type ConfigureClinicInput = z.input<typeof ConfigureClinicSchema>;

export const SaveConsultationTypeSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).nullable().default(null),
  durationMinutes: z.int().min(5).max(240),
  feePesewas: z.int().nonnegative(),
  isActive: z.boolean().default(true),
});

export type SaveConsultationTypeInput = z.input<typeof SaveConsultationTypeSchema>;
