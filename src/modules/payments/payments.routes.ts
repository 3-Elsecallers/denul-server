import { Router } from 'express';
import { defineRoute } from '../../platform/http.js';
import { RateLimiter } from '../../platform/rate-limit.js';
import {
  CompleteFakeCheckoutSchema,
  FakeCheckoutParamsSchema,
  FakeCheckoutResultSchema,
  FakeCheckoutSchema,
  PaystackWebhookSchema,
  WebhookAckSchema,
} from './payments.contracts.js';
import {
  completeFakeCheckout,
  getFakeCheckout,
  handlePaystackWebhook,
} from './payments.service.js';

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

  // The dev fake checkout (PAYMENT_GATEWAY=fake only; 404 everywhere else). The token in the
  // path is the capability, like Paystack's hosted checkout URL.
  const fakeCheckoutLimit = new RateLimiter({
    name: 'fake-checkout',
    limit: 60,
    windowMs: 60_000,
    key: (req) => req.ip,
  });
  const notFound = [
    { status: 404, description: 'Unknown or ended checkout, or not the fake gateway' },
  ];

  defineRoute(router, {
    method: 'get',
    path: '/payments/fake/:token',
    summary: 'Dev fake checkout: read',
    description: 'Only when PAYMENT_GATEWAY=fake (never in production).',
    tags: ['Payments'],
    access: 'public',
    rateLimit: fakeCheckoutLimit,
    params: FakeCheckoutParamsSchema,
    response: { status: 200, description: 'The checkout', schema: FakeCheckoutSchema },
    errors: notFound,
    handler: ({ params }) => Promise.resolve(getFakeCheckout(params.token)),
  });

  defineRoute(router, {
    method: 'post',
    path: '/payments/fake/:token',
    summary: 'Dev fake checkout: pay or cancel',
    description:
      'Only when PAYMENT_GATEWAY=fake (never in production). Paying confirms at once, as the webhook would.',
    tags: ['Payments'],
    access: 'public',
    rateLimit: fakeCheckoutLimit,
    params: FakeCheckoutParamsSchema,
    body: CompleteFakeCheckoutSchema,
    response: {
      status: 200,
      description: 'Where to send the patient',
      schema: FakeCheckoutResultSchema,
    },
    errors: notFound,
    handler: ({ params, body, context }) =>
      completeFakeCheckout(params.token, body.outcome, context),
  });

  return router;
}
