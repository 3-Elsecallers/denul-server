/**
 * The transaction API for services (spec 000 §3.2).
 *
 * Services decide transaction boundaries; repos do the queries. So services import from here,
 * while only repos may import platform/db.ts (the Prisma client), enforced by dependency-cruiser.
 */
export { inTransaction, withTransaction, type TransactionOptions } from './db.js';
