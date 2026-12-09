import { randomBytes } from 'node:crypto';
import { getConfig } from '../../platform/config.js';

/**
 * The payment provider port (spec 000 §3.9). Paystack in every real environment (test or live
 * key); a fake that settles in-process for tests and offline development.
 */
export interface VerifiedTransaction {
  /** Paystack's status, reduced to what matters here. */
  status: 'success' | 'failed' | 'abandoned' | 'pending';
  amountPesewas: number;
  currency: string;
  channel: string | null;
  paidAt: Date | null;
}

export interface PaymentGateway {
  initialize(input: {
    reference: string;
    amountPesewas: number;
    email: string;
    callbackUrl: string;
    metadata: Record<string, string>;
  }): Promise<{ authorizationUrl: string }>;
  verify(reference: string): Promise<VerifiedTransaction>;
}

export class GatewayError extends Error {
  override readonly name = 'GatewayError';
}

const TIMEOUT_MS = 15_000;

function reduceStatus(status: unknown): VerifiedTransaction['status'] {
  if (status === 'success' || status === 'failed' || status === 'abandoned') return status;
  return 'pending'; // ongoing, pending, processing, queued, reversed…
}

export function paystackGateway(secretKey: string, baseUrl: string): PaymentGateway {
  async function call(method: 'GET' | 'POST', path: string, body?: object): Promise<unknown> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secretKey}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => null)) as {
      status?: boolean;
      message?: string;
      data?: unknown;
    } | null;
    if (!res.ok || !json?.status) {
      // Paystack's message is about the request (e.g. "Invalid key"), never card details.
      throw new GatewayError(
        `Paystack ${path.split('/')[2] ?? ''}: ${String(res.status)} ${json?.message ?? ''}`.slice(
          0,
          200,
        ),
      );
    }
    return json.data;
  }

  return {
    async initialize(input) {
      const data = (await call('POST', '/transaction/initialize', {
        email: input.email,
        amount: input.amountPesewas, // GHS subunit: pesewas
        currency: 'GHS',
        reference: input.reference,
        callback_url: input.callbackUrl,
        channels: ['mobile_money', 'card'],
        metadata: input.metadata,
      })) as { authorization_url?: string };
      if (!data.authorization_url)
        throw new GatewayError('Paystack initialize: no authorization_url');
      return { authorizationUrl: data.authorization_url };
    },
    async verify(reference) {
      const data = (await call('GET', `/transaction/verify/${encodeURIComponent(reference)}`)) as {
        status?: string;
        amount?: number;
        currency?: string;
        channel?: string;
        paid_at?: string | null;
      };
      return {
        status: reduceStatus(data.status),
        amountPesewas: data.amount ?? 0,
        currency: data.currency ?? '',
        channel: data.channel ?? null,
        paidAt: data.paid_at ? new Date(data.paid_at) : null,
      };
    },
  };
}

/** A checkout page's view of a fake transaction (the dev fake checkout page). */
export interface FakeCheckout {
  reference: string;
  amountPesewas: number;
  currency: string;
  /** Where the page sends the patient afterwards, with Paystack's query parameters. */
  returnUrl: string;
  status: VerifiedTransaction['status'];
}

/**
 * In-process gateway. Tests settle payments with `settle()`; the dev checkout page uses
 * `checkout()` and `complete()` with the token from the authorization URL (it acts as the
 * capability, like Paystack's access code). Never allowed in production (config).
 */
export interface FakeGateway extends PaymentGateway {
  settle(reference: string, outcome?: Partial<VerifiedTransaction>): void;
  checkout(token: string): FakeCheckout | null;
  /** Pays or cancels an open checkout; returns its reference, or null if unknown or closed. */
  complete(token: string, outcome: 'paid' | 'cancelled'): string | null;
  failNext: number;
}

export function fakeGateway(appOrigin: string): FakeGateway {
  const transactions = new Map<string, { amountPesewas: number; result: VerifiedTransaction }>();
  const checkouts = new Map<string, { reference: string; callbackUrl: string }>();
  const gateway: FakeGateway = {
    failNext: 0,
    initialize(input) {
      if (gateway.failNext > 0) {
        gateway.failNext -= 1;
        return Promise.reject(new GatewayError('fake gateway: simulated failure'));
      }
      transactions.set(input.reference, {
        amountPesewas: input.amountPesewas,
        result: {
          status: 'pending',
          amountPesewas: input.amountPesewas,
          currency: 'GHS',
          channel: null,
          paidAt: null,
        },
      });
      const token = randomBytes(16).toString('base64url');
      checkouts.set(token, { reference: input.reference, callbackUrl: input.callbackUrl });
      return Promise.resolve({ authorizationUrl: `${appOrigin}/dev/fake-checkout/${token}` });
    },
    verify(reference) {
      if (gateway.failNext > 0) {
        gateway.failNext -= 1;
        return Promise.reject(new GatewayError('fake gateway: simulated failure'));
      }
      const tx = transactions.get(reference);
      // Unknown here (e.g. initialized by another process: the worker doesn't share the API's
      // memory): never paid through this fake, which Paystack reports as abandoned.
      if (!tx) {
        return Promise.resolve({
          status: 'abandoned',
          amountPesewas: 0,
          currency: 'GHS',
          channel: null,
          paidAt: null,
        });
      }
      return Promise.resolve(tx.result);
    },
    checkout(token) {
      const open = checkouts.get(token);
      const tx = open && transactions.get(open.reference);
      if (!open || !tx) return null;
      const returnUrl = new URL(open.callbackUrl);
      // Paystack appends both on return.
      returnUrl.searchParams.set('trxref', open.reference);
      returnUrl.searchParams.set('reference', open.reference);
      return {
        reference: open.reference,
        amountPesewas: tx.amountPesewas,
        currency: 'GHS',
        returnUrl: returnUrl.toString(),
        status: tx.result.status,
      };
    },
    complete(token, outcome) {
      const open = gateway.checkout(token);
      if (open?.status !== 'pending') return null;
      gateway.settle(
        open.reference,
        outcome === 'paid' ? {} : { status: 'abandoned', channel: null, paidAt: null },
      );
      return open.reference;
    },
    settle(reference, outcome = {}) {
      const tx = transactions.get(reference);
      if (!tx) throw new Error('fake gateway: unknown reference');
      tx.result = {
        status: 'success',
        amountPesewas: tx.amountPesewas,
        currency: 'GHS',
        channel: 'mobile_money',
        paidAt: new Date(),
        ...outcome,
      };
    },
  };
  return gateway;
}

let current: PaymentGateway | undefined;

export function getGateway(): PaymentGateway {
  if (current) return current;
  const config = getConfig();
  current =
    config.PAYMENT_GATEWAY === 'fake'
      ? fakeGateway(config.APP_ORIGIN)
      : paystackGateway(config.PAYSTACK_SECRET_KEY ?? '', config.PAYSTACK_BASE_URL);
  return current;
}
