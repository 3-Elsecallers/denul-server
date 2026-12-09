import { randomBytes } from 'node:crypto';
import type { Actor, RequestContext } from '../../platform/actor.js';
import { getConfig } from '../../platform/config.js';
import { AppError } from '../../platform/errors.js';
import { withTransaction } from '../../platform/transaction.js';
import { record } from '../audit/audit.service.js';
import { getGateway, type FakeGateway, type VerifiedTransaction } from './gateway.js';
import type { PaystackEvent } from './payments.contracts.js';
import * as repo from './payments.repo.js';
import { isValidPaystackSignature } from './signature.js';

/**
 * Payments module: public interface (ADR-0008, ADR-0012). The server sets every amount; a
 * payment is confirmed only by a signature-verified webhook or a server-side verify call.
 * Confirmation is idempotent: the payment row is locked and SUCCEEDED is applied once.
 */

export type PaymentPurpose = repo.PaymentPurpose;
export type PaymentStatus = repo.PaymentStatus;

export interface PaymentSummary {
  paymentId: string;
  reference: string;
  amountPesewas: number;
  status: PaymentStatus;
  authorizationUrl: string | null;
}

const toSummary = (p: repo.Payment): PaymentSummary => ({
  paymentId: p.id,
  reference: p.paystackReference,
  amountPesewas: p.amountPesewas,
  status: p.status,
  authorizationUrl: p.authorizationUrl,
});

/**
 * Called inside the payment's transaction when it first succeeds, by the module that owns the
 * paid-for entity (registered at startup, so payments never imports it). It decides what the
 * payment means (e.g. confirm the appointment, or flag a late payment).
 */
export type SucceededHandler = (subjectId: string, context: RequestContext) => Promise<void>;
const succeededHandlers = new Map<PaymentPurpose, SucceededHandler>();

export function onPaymentSucceeded(purpose: PaymentPurpose, handler: SucceededHandler): void {
  succeededHandlers.set(purpose, handler);
}

/** A new, unguessable reference. Paystack allows letters, digits, "-", "." and "=". */
function newReference(purpose: PaymentPurpose): string {
  return `${purpose === 'APPOINTMENT' ? 'apt' : 'ord'}-${randomBytes(12).toString('hex')}`;
}

/**
 * Records a payment to be made. Call inside the caller's transaction (e.g. booking, A1). The
 * checkout itself is started after commit with `startCheckout`.
 */
export async function createPayment(input: {
  purpose: PaymentPurpose;
  subjectId: string;
  amountPesewas: number;
}): Promise<PaymentSummary> {
  if (!Number.isInteger(input.amountPesewas) || input.amountPesewas <= 0) {
    throw new Error('Payment amount must be a positive integer of pesewas');
  }
  const payment = await repo.insertPayment({
    ...input,
    paystackReference: newReference(input.purpose),
  });
  return toSummary(payment);
}

export class CheckoutUnavailableError extends AppError {
  constructor() {
    super('payment_unavailable', "We couldn't start the payment. Please try again shortly.", 502);
  }
}

/**
 * Opens a checkout with the provider (outside any transaction: it's an HTTP call) and stores
 * its URL. Throws CheckoutUnavailableError if the provider fails.
 */
export async function startCheckout(
  paymentId: string,
  input: { email: string; callbackUrl: string; metadata: Record<string, string> },
  actor: Actor,
  context: RequestContext = {},
): Promise<PaymentSummary> {
  const payment = await findOrThrow(paymentId);
  let authorizationUrl: string;
  try {
    ({ authorizationUrl } = await getGateway().initialize({
      reference: payment.paystackReference,
      amountPesewas: payment.amountPesewas,
      email: input.email,
      callbackUrl: input.callbackUrl,
      metadata: input.metadata,
    }));
  } catch {
    throw new CheckoutUnavailableError();
  }
  await withTransaction(async () => {
    await repo.setAuthorizationUrl(payment.id, authorizationUrl);
    await record({
      actor,
      action: 'payment.initialized',
      resource: { type: 'payment', id: payment.id },
      metadata: {
        purpose: payment.purpose,
        subjectId: payment.subjectId,
        amountPesewas: payment.amountPesewas,
      },
      context,
    });
  });
  return { ...toSummary(payment), authorizationUrl };
}

async function findOrThrow(paymentId: string): Promise<repo.Payment> {
  const payment = await repo.findPaymentById(paymentId);
  if (!payment) throw new Error(`Payment ${paymentId} not found`);
  return payment;
}

export async function getPayment(
  purpose: PaymentPurpose,
  subjectId: string,
): Promise<PaymentSummary | null> {
  const payment = await repo.findPaymentBySubject(purpose, subjectId);
  return payment ? toSummary(payment) : null;
}

export type SettleOutcome =
  'succeeded' | 'already_succeeded' | 'unpaid' | 'amount_mismatch' | 'unknown';

/**
 * Applies a provider-confirmed result. Runs in one transaction with the payment row locked:
 * the first success marks it SUCCEEDED and calls the purpose's handler; later ones do nothing.
 */
async function applyVerified(
  reference: string,
  verified: VerifiedTransaction,
  source: 'webhook' | 'verify',
  context: RequestContext,
): Promise<SettleOutcome> {
  if (verified.status !== 'success') return 'unpaid';
  const system: Actor = { type: 'SYSTEM', job: `payments.${source}` };
  return withTransaction(async () => {
    const payment = await repo.lockPaymentByReference(reference);
    if (!payment) return 'unknown';
    if (payment.status === 'SUCCEEDED') return 'already_succeeded';

    if (
      verified.amountPesewas !== payment.amountPesewas ||
      verified.currency !== payment.currency
    ) {
      // ADR-0008 rule 5: never move forward on a different amount or currency.
      await record({
        actor: system,
        action: 'payment.amount_mismatch',
        resource: { type: 'payment', id: payment.id },
        metadata: {
          expectedPesewas: payment.amountPesewas,
          receivedPesewas: verified.amountPesewas,
          receivedCurrency: verified.currency,
        },
        context,
      });
      return 'amount_mismatch';
    }

    await repo.markSucceeded(payment.id, {
      channel: verified.channel,
      paidAt: verified.paidAt ?? new Date(),
    });
    await record({
      actor: system,
      action: 'payment.succeeded',
      resource: { type: 'payment', id: payment.id },
      metadata: { source, channel: verified.channel, amountPesewas: payment.amountPesewas },
      context,
    });
    const handler = succeededHandlers.get(payment.purpose);
    if (!handler) throw new Error(`No payment handler registered for ${payment.purpose}`);
    await handler(payment.subjectId, context);
    return 'succeeded';
  });
}

/** Asks the provider (server to server) and applies the result. Throws if the provider fails. */
export async function settleFromProvider(
  reference: string,
  context: RequestContext = {},
): Promise<SettleOutcome> {
  const verified = await getGateway().verify(reference);
  return applyVerified(reference, verified, 'verify', context);
}

/** After the paid-for thing expired unpaid. A succeeded payment is never touched. */
export async function markAbandoned(purpose: PaymentPurpose, subjectId: string): Promise<void> {
  const payment = await repo.findPaymentBySubject(purpose, subjectId);
  if (payment) await repo.markUnpaid(payment.id, 'ABANDONED');
}

// --- Paystack webhook ------------------------------------------------------------------------

/**
 * Handles a Paystack webhook (ADR-0008). The signature is checked against the exact bytes
 * received. Every event is stored; a genuine one is processed once (a retry of a processed
 * event is acknowledged and ignored; a retry of an unprocessed one is processed).
 */
export async function handlePaystackWebhook(
  input: { rawBody: Buffer | undefined; signature: string | undefined; event: PaystackEvent },
  context: RequestContext = {},
): Promise<void> {
  const signatureValid = isValidPaystackSignature(
    input.rawBody,
    input.signature,
    getConfig().PAYSTACK_SECRET_KEY,
  );
  const { event, data } = input.event;
  const eventKey = `${event}:${String(data.id ?? data.reference ?? 'none')}`;
  const system: Actor = { type: 'SYSTEM', job: 'payments.webhook' };

  if (!signatureValid) {
    await withTransaction(async () => {
      const stored = await repo.insertWebhookEvent({
        provider: 'paystack',
        eventType: event.slice(0, 100),
        eventKey: eventKey.slice(0, 200),
        reference: data.reference?.slice(0, 100) ?? null,
        payload: input.event as unknown as object,
        signatureValid: false,
      });
      await record({
        actor: { type: 'PUBLIC' },
        action: 'payment.webhook_rejected',
        resource: { type: 'webhook_event', id: stored.id },
        metadata: { eventType: event.slice(0, 100) },
        context,
      });
    });
    throw new AppError('invalid_signature', 'Invalid signature', 401);
  }

  let stored = await repo.findValidWebhookEvent('paystack', eventKey);
  if (stored?.processedAt) return; // a retry of something already handled
  if (!stored) {
    try {
      stored = await withTransaction(async () => {
        const created = await repo.insertWebhookEvent({
          provider: 'paystack',
          eventType: event,
          eventKey,
          reference: data.reference ?? null,
          payload: input.event as unknown as object,
          signatureValid: true,
        });
        await record({
          actor: system,
          action: 'payment.webhook_received',
          resource: { type: 'webhook_event', id: created.id },
          metadata: { eventType: event },
          context,
        });
        return created;
      });
    } catch (err) {
      if (!repo.isUniqueViolation(err)) throw err;
      return; // the same event, arriving twice at once: the other request handles it
    }
  }

  if (event === 'charge.success' && data.reference) {
    // A failure here leaves the event unprocessed and returns 500, so Paystack retries it.
    await applyVerified(
      data.reference,
      {
        status: data.status === 'success' ? 'success' : 'pending',
        amountPesewas: data.amount ?? 0,
        currency: data.currency ?? '',
        channel: data.channel ?? null,
        paidAt: data.paid_at ? new Date(data.paid_at) : null,
      },
      'webhook',
      context,
    );
  }
  await repo.markWebhookProcessed(stored.id, new Date());
}

/** Tests only: the in-process gateway (PAYMENT_GATEWAY=fake), to settle payments. */
// --- Dev fake checkout ------------------------------------------------------------------------

const fakeCheckoutNotFound = () =>
  new AppError('not_found', 'This checkout has ended or does not exist', 404);

/** The fake gateway, or "not found" in any environment that uses Paystack. */
function devFakeGateway(): FakeGateway {
  if (getConfig().PAYMENT_GATEWAY !== 'fake') throw fakeCheckoutNotFound();
  return getGateway() as FakeGateway;
}

export function getFakeCheckout(token: string) {
  const checkout = devFakeGateway().checkout(token);
  if (!checkout) throw fakeCheckoutNotFound();
  return {
    amountPesewas: checkout.amountPesewas,
    currency: checkout.currency,
    status: checkout.status,
    returnUrl: checkout.returnUrl,
  };
}

/**
 * Pays or cancels a fake checkout. Paying also confirms it at once, as Paystack's webhook would
 * (the worker runs in another process and can't see this in-memory gateway).
 */
export async function completeFakeCheckout(
  token: string,
  outcome: 'paid' | 'cancelled',
  context: RequestContext = {},
): Promise<{ returnUrl: string }> {
  const gateway = devFakeGateway();
  const reference = gateway.complete(token, outcome);
  const checkout = gateway.checkout(token);
  if (!reference || !checkout) throw fakeCheckoutNotFound();
  if (outcome === 'paid') await settleFromProvider(reference, context);
  return { returnUrl: checkout.returnUrl };
}

export function fakeGatewayForTests(): FakeGateway {
  if (getConfig().PAYMENT_GATEWAY !== 'fake') throw new Error('Needs PAYMENT_GATEWAY=fake');
  return getGateway() as FakeGateway;
}

/** Signs a body the way Paystack does: for tests and local tools that simulate webhooks. */
export { signPaystackBody } from './signature.js';
