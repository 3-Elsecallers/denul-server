import { z } from '../../platform/zod.js';

/** Only what the handler reads; Paystack's other fields are kept as received. */
export const PaystackWebhookSchema = z
  .looseObject({
    event: z.string().max(100),
    data: z.looseObject({
      id: z.union([z.number(), z.string()]).optional(),
      reference: z.string().max(100).optional(),
      status: z.string().optional(),
      amount: z.number().optional(),
      currency: z.string().optional(),
      channel: z.string().optional(),
      paid_at: z.string().nullable().optional(),
    }),
  })
  .openapi('PaystackWebhook');

export const WebhookAckSchema = z.object({ received: z.literal(true) }).openapi('WebhookAck');

export type PaystackEvent = z.infer<typeof PaystackWebhookSchema>;
