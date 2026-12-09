# payments

**Owns:** `payment`, `webhook_event` (refunds come after the skeleton).
**Exposes** (`payments.service.ts`): `createPayment` (inside the caller's transaction), `startCheckout`, `getPayment`, `settleFromProvider`, `markAbandoned`, `onPaymentSucceeded` (handler registration), `handlePaystackWebhook`; for tests and tools `fakeGatewayForTests`, `signPaystackBody`.
**Routes:** `POST /api/payments/paystack/webhook` (public; authenticated by signature). `GET|POST /api/payments/fake/:token`: the dev fake checkout, 404 unless `PAYMENT_GATEWAY=fake`; the random token in the checkout URL is the capability, and paying confirms at once (the worker can't see the API's in-memory fake).

- **ADR-0008, ADR-0021.** The server sets every amount (integer pesewas). A payment is confirmed only by a webhook whose `x-paystack-signature` (HMAC-SHA512 of the raw body with the secret key) is valid, or by the server calling Paystack's verify. The browser's return proves nothing.
- **Idempotent:** confirmation locks the payment row (`FOR UPDATE`); SUCCEEDED is applied once and the purpose's handler (e.g. scheduling's A2) runs once, in the same transaction. Wrong amount or currency → audited, never confirmed.
- **Webhooks:** stored before processing, valid or not. Unique `(provider, event_key)` among signature-valid rows only; a forged event can't block the real one. Processing failures return 500 so Paystack retries; a processed event is acknowledged and ignored.
- **Gateway port** (`gateway.ts`): `paystack` (fetch, 15 s timeout; channels mobile money and card) or `fake` (in-process; refused when `NODE_ENV=production`). Config: `PAYMENT_GATEWAY`, `PAYSTACK_SECRET_KEY`, `PAYSTACK_BASE_URL`.
- Paystack's webhook payloads are stored as received (they include the customer's email); they're never logged.
