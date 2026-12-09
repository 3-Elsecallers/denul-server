import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { record } from '../src/modules/audit/audit.service.js';
import { inTransaction, withTransaction } from '../src/platform/transaction.js';
import { ownerClient } from './helpers/db.js';

/**
 * withTransaction (spec 000 §3.2): everything done through db() inside it commits or rolls back
 * together, across modules, without passing Prisma objects around. audit_log serves as a
 * convenient real table here.
 */

const entry = (resourceId: string) => ({
  actor: { type: 'SYSTEM' as const },
  action: 'appointment.booked' as const,
  resource: { type: 'appointment', id: resourceId },
});

async function storedResourceIds(): Promise<string[]> {
  const client = await ownerClient();
  const { rows } = await client.query<{ resource_id: string }>(
    'SELECT resource_id FROM audit_log ORDER BY resource_id',
  );
  return rows.map((r) => r.resource_id);
}

class Boom extends Error {}

describe('withTransaction', () => {
  it('commits everything when the function succeeds', async () => {
    await withTransaction(async () => {
      await record(entry('a'));
      await record(entry('b'));
    });
    expect(await storedResourceIds()).toEqual(['a', 'b']);
  });

  it('rolls back everything when the function throws', async () => {
    await expect(
      withTransaction(async () => {
        await record(entry('a'));
        throw new Boom();
      }),
    ).rejects.toBeInstanceOf(Boom);
    expect(await storedResourceIds()).toEqual([]);
  });

  it('nested calls join the outer transaction', async () => {
    await expect(
      withTransaction(async () => {
        await withTransaction(async () => {
          await record(entry('inner'));
        });
        await record(entry('outer'));
        throw new Boom();
      }),
    ).rejects.toBeInstanceOf(Boom);
    // The inner "commit" was not a commit: the outer failure rolled back both.
    expect(await storedResourceIds()).toEqual([]);
  });

  it('keeps concurrent transactions separate', async () => {
    const results = await Promise.allSettled([
      withTransaction(async () => {
        await record(entry('ok'));
        await new Promise((r) => setTimeout(r, 30));
      }),
      withTransaction(async () => {
        await record(entry('fails'));
        await new Promise((r) => setTimeout(r, 10));
        throw new Boom();
      }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(await storedResourceIds()).toEqual(['ok']);
  });

  it('exposes whether code is running inside a transaction', async () => {
    expect(inTransaction()).toBe(false);
    await withTransaction(() => {
      expect(inTransaction()).toBe(true);
      return Promise.resolve();
    });
    expect(inTransaction()).toBe(false);
  });

  it('writes outside a transaction commit immediately', async () => {
    const id = randomUUID();
    await record(entry(id));
    expect(await storedResourceIds()).toEqual([id]);
  });
});
