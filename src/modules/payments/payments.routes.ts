import { Router } from 'express';
import { defineRoute } from '../../platform/http.js';
import { RateLimiter } from '../../platform/rate-limit.js';
import { PaystackWebhookSchema, WebhookAckSchema } from './payments.contracts.js';
import { handlePaystackWebhook } from './payments.service.js';

export function paymentsRouter(): Router {
  const router = Router();
  // Generous: Paystack retries and bursts; this only stops floods of forged requests.
  const webhookLimit = new RateLimiter({
    name: 'paystack-webhook',
    limit: 600,
    windowMs: 60_000,
    key: (req) => req.ip,
  });

  defineRoute(router, {
    method: 'post',
    path: '/payments/paystack/webhook',
    summary: 'Paystack webhook (server to server)',
    description:
      'Authenticated by the x-paystack-signature header (HMAC-SHA512 of the raw body with the secret key), not by a session. Idempotent.',
    tags: ['Payments'],
    access: 'public',
    rateLimit: webhookLimit,
    body: PaystackWebhookSchema,
    response: { status: 200, description: 'Received', schema: WebhookAckSchema },
    errors: [{ status: 401, description: 'Missing or invalid signature (invalid_signature)' }],
    handler: async ({ body, req, context }) => {
      await handlePaystackWebhook(
        { rawBody: req.rawBody, signature: req.get('x-paystack-signature'), event: body },
        context,
      );
      return { received: true as const };
    },
  });

  return router;
}
