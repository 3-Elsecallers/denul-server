import {
  Prisma,
  type Payment,
  type PaymentPurpose,
  type PaymentStatus,
  type WebhookEvent,
} from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export type { Payment, PaymentPurpose, PaymentStatus, WebhookEvent };

export async function insertPayment(data: {
  purpose: PaymentPurpose;
  subjectId: string;
  amountPesewas: number;
  paystackReference: string;
}): Promise<Payment> {
  return db().payment.create({ data });
}

export async function findPaymentBySubject(
  purpose: PaymentPurpose,
  subjectId: string,
): Promise<Payment | null> {
  return db().payment.findUnique({ where: { purpose_subjectId: { purpose, subjectId } } });
}

export async function findPaymentById(id: string): Promise<Payment | null> {
  return db().payment.findUnique({ where: { id } });
}

export async function findPaymentByReference(reference: string): Promise<Payment | null> {
  return db().payment.findUnique({ where: { paystackReference: reference } });
}

/**
 * Locks the payment row for the rest of the transaction (SELECT … FOR UPDATE), so concurrent
 * confirmations (webhook, verify, expiry job) for one payment run one after another.
 */
export async function lockPaymentByReference(reference: string): Promise<Payment | null> {
  const rows = await db().$queryRaw<{ id: string }[]>`
    SELECT id FROM payment WHERE paystack_reference = ${reference} FOR UPDATE`;
  const id = rows[0]?.id;
  return id ? db().payment.findUnique({ where: { id } }) : null;
}

export async function setAuthorizationUrl(id: string, authorizationUrl: string): Promise<void> {
  await db().payment.update({ where: { id }, data: { authorizationUrl } });
}

export async function markSucceeded(
  id: string,
  data: { channel: string | null; paidAt: Date },
): Promise<void> {
  await db().payment.update({ where: { id }, data: { status: 'SUCCEEDED', ...data } });
}

/** INITIALIZED → ABANDONED or FAILED (never touches a succeeded payment). */
export async function markUnpaid(id: string, status: 'ABANDONED' | 'FAILED'): Promise<void> {
  await db().payment.updateMany({ where: { id, status: 'INITIALIZED' }, data: { status } });
}

// --- Webhooks ---------------------------------------------------------------------------------

export async function findValidWebhookEvent(
  provider: string,
  eventKey: string,
): Promise<WebhookEvent | null> {
  return db().webhookEvent.findFirst({ where: { provider, eventKey, signatureValid: true } });
}

export async function insertWebhookEvent(data: {
  provider: string;
  eventType: string;
  eventKey: string;
  reference: string | null;
  payload: Prisma.InputJsonValue;
  signatureValid: boolean;
}): Promise<WebhookEvent> {
  return db().webhookEvent.create({ data });
}

export async function markWebhookProcessed(id: string, at: Date): Promise<void> {
  await db().webhookEvent.update({ where: { id }, data: { processedAt: at } });
}

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}
