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

// --- Dev fake checkout (only when PAYMENT_GATEWAY=fake) --------------------------------------

export const FakeCheckoutParamsSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
});

export const FakeCheckoutSchema = z
  .object({
    amountPesewas: z.number().int(),
    currency: z.string(),
    status: z.enum(['success', 'failed', 'abandoned', 'pending']),
    returnUrl: z.url(),
  })
  .openapi('FakeCheckout');

export const CompleteFakeCheckoutSchema = z
  .object({ outcome: z.enum(['paid', 'cancelled']) })
  .openapi('CompleteFakeCheckout');

export const FakeCheckoutResultSchema = z
  .object({ returnUrl: z.url() })
  .openapi('FakeCheckoutResult');

export type PaystackEvent = z.infer<typeof PaystackWebhookSchema>;
