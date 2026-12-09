import { defineJob } from '../../platform/jobs.js';
import { z } from '../../platform/zod.js';

// IDs only: contact details and links are loaded when the job runs.

/** At the hold's expiry: confirm if paid after all (checked with Paystack), else expire (A3). */
export const expireHoldJob = defineJob({
  name: 'scheduling.expireHold',
  schema: z.object({ appointmentId: z.uuid() }),
  retryLimit: 10,
  retryDelaySeconds: 30,
  retryBackoff: true,
});

export const sendConfirmationJob = defineJob({
  name: 'scheduling.sendConfirmation',
  schema: z.object({ appointmentId: z.uuid() }),
});

export const sendReminderJob = defineJob({
  name: 'scheduling.sendReminder',
  schema: z.object({ appointmentId: z.uuid(), hoursBefore: z.int().positive() }),
});

export const alertLatePaymentJob = defineJob({
  name: 'scheduling.alertLatePayment',
  schema: z.object({ appointmentId: z.uuid() }),
});
