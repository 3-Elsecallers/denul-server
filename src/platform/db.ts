import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';

/**
 * Database access (ADR-0006, spec 000 §3.2).
 *
 * - Only *.repo.ts files (and platform/) may import this module. Enforced by dependency-cruiser.
 * - Repos always get their client from `db()`. Inside `withTransaction`, that is the ambient
 *   transaction; outside, it is the root client. So services in different modules can share one
 *   transaction without passing Prisma objects across module boundaries.
 */

/** What repos work with: the root client or a transaction client, which share this shape. */
export type DbClient = Prisma.TransactionClient;

let root: PrismaClient | undefined;
const ambient = new AsyncLocalStorage<DbClient>();

export function initDb(connectionString: string): void {
  if (root) {
    throw new Error('initDb() called twice');
  }
  root = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

function rootClient(): PrismaClient {
  if (!root) {
    throw new Error('Database not initialized: call initDb() at startup');
  }
  return root;
}

/** The client repos must use: the ambient transaction if there is one. */
export function db(): DbClient {
  return ambient.getStore() ?? rootClient();
}

export function inTransaction(): boolean {
  return ambient.getStore() !== undefined;
}

/**
 * The ambient transaction client, if any. For platform code that must join the caller's
 * transaction (e.g. platform/jobs enqueueing). Repos use `db()` instead.
 */
export function currentTransaction(): DbClient | undefined {
  return ambient.getStore();
}

export interface TransactionOptions {
  /** Max time (ms) the whole transaction may run before it is rolled back. */
  timeoutMs?: number;
}

/**
 * Runs `fn` in a database transaction. Everything `fn` does through `db()` commits together,
 * or rolls back together if `fn` throws.
 *
 * Nested calls join the outer transaction (no savepoints): an inner failure rolls back everything.
 */
export async function withTransaction<T>(
  fn: () => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  if (inTransaction()) {
    return fn();
  }
  return rootClient().$transaction((tx) => ambient.run(tx, fn), {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    maxWait: 5_000,
    timeout: options.timeoutMs ?? 10_000,
  });
}

export async function disconnectDb(): Promise<void> {
  if (root) {
    await root.$disconnect();
    root = undefined;
  }
}

export { Prisma };
