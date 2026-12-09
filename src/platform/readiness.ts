import { db } from './db.js';

/** True if the database answers a trivial query. Used by GET /api/ready. */
export async function isDatabaseReady(): Promise<boolean> {
  try {
    await db().$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
