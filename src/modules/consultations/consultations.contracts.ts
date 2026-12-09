import { z } from '../../platform/zod.js';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((v) => (v === '' ? null : v));

/** 🩺 Filled in by the patient when booking. */
export const IntakeInputSchema = z
  .object({
    reasonForVisit: z.string().trim().min(3).max(500).openapi({ example: 'Persistent headache' }),
    symptoms: z.string().trim().min(3).max(2000),
    symptomDurationText: optionalText(100).openapi({ example: '3 days' }),
    additionalNotes: optionalText(2000),
  })
  .openapi('IntakeInput');

export type IntakeInput = z.input<typeof IntakeInputSchema>;
