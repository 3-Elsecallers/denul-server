import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { withTransaction } from '../src/platform/transaction.js';
import {
  defineJob,
  enqueue,
  registerHandler,
  runMaintenanceNow,
  startJobs,
  stopJobs,
} from '../src/platform/jobs.js';
import { createLogger } from '../src/platform/logger.js';
import { ownerClient } from './helpers/db.js';

/**
 * Transactional enqueue (spec 000 §3.4): a job commits or rolls back with the transaction that
 * enqueued it. pg-boss runs as the restricted app role, exactly as in production.
 */

const testJob = defineJob({
  name: 'test.record',
  schema: z.object({ marker: z.string() }),
});

const flakyJob = defineJob({
  name: 'test.flaky',
  schema: z.object({ marker: z.string() }),
  retryLimit: 2,
  retryDelaySeconds: 1,
  retryBackoff: false,
});

const received: string[] = [];
// Everything pg-boss reports at warn/error level lands here (e.g. privilege errors in maintenance).
const problems: string[] = [];
const logSink = new Writable({
  write(chunk: Buffer, _enc, cb) {
    problems.push(chunk.toString());
    cb();
  },
});
const flakyAttempts = new Map<string, number>();

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function jobRowsWithMarker(marker: string): Promise<number> {
  const client = await ownerClient();
  const { rows } = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM pgboss.job WHERE data->>'marker' = $1",
    [marker],
  );
  return rows[0]?.n ?? 0;
}

class Boom extends Error {}

beforeAll(async () => {
  await startJobs({
    connectionString: inject('appDatabaseUrl'),
    logger: createLogger({ LOG_LEVEL: 'error', NODE_ENV: 'test' }, logSink),
    mode: 'worker',
    definitions: [testJob, flakyJob],
    pollingIntervalSeconds: 0.5,
  });
  await registerHandler(testJob, (data) => {
    received.push(data.marker);
    return Promise.resolve();
  });
  await registerHandler(flakyJob, (data) => {
    const attempt = (flakyAttempts.get(data.marker) ?? 0) + 1;
    flakyAttempts.set(data.marker, attempt);
    if (attempt === 1) throw new Error('first attempt fails');
    received.push(data.marker);
    return Promise.resolve();
  });
});

afterAll(async () => {
  await stopJobs();
});

describe('transactional enqueue', () => {
  it('runs a job enqueued in a committed transaction', async () => {
    await withTransaction(async () => {
      await enqueue(testJob, { marker: 'committed' });
    });
    await waitFor(() => received.includes('committed'));
  });

  it('never runs a job enqueued in a rolled-back transaction', async () => {
    await expect(
      withTransaction(async () => {
        await enqueue(testJob, { marker: 'rolled-back' });
        throw new Boom();
      }),
    ).rejects.toBeInstanceOf(Boom);

    expect(await jobRowsWithMarker('rolled-back')).toBe(0);
    // Give a worker more than enough polling cycles to (wrongly) pick it up.
    await new Promise((r) => setTimeout(r, 2_000));
    expect(received).not.toContain('rolled-back');
  });

  it('keeps the job invisible to other connections until the transaction commits', async () => {
    let visibleBeforeCommit = -1;
    await withTransaction(async () => {
      await enqueue(testJob, { marker: 'isolation' });
      visibleBeforeCommit = await jobRowsWithMarker('isolation'); // owner connection, outside the tx
    });
    expect(visibleBeforeCommit).toBe(0);
    expect(await jobRowsWithMarker('isolation')).toBe(1);
    await waitFor(() => received.includes('isolation'));
  });

  it('enqueues outside a transaction too', async () => {
    await enqueue(testJob, { marker: 'no-tx' });
    await waitFor(() => received.includes('no-tx'));
  });

  it('validates data before writing anything', async () => {
    await expect(
      // @ts-expect-error — wrong shape on purpose
      enqueue(testJob, { marker: 42 }),
    ).rejects.toThrow();
    expect(await jobRowsWithMarker('42')).toBe(0);
  });
});

describe('job execution', () => {
  it('retries a failed attempt according to the job definition', async () => {
    await enqueue(flakyJob, { marker: 'flaky' });
    await waitFor(() => received.includes('flaky'), 15_000);
    expect(flakyAttempts.get('flaky')).toBe(2);
  });

  it('holds a job until startAfter', async () => {
    const startAfter = new Date(Date.now() + 2_500);
    await enqueue(testJob, { marker: 'delayed' }, { startAfter });
    await new Promise((r) => setTimeout(r, 1_500));
    expect(received).not.toContain('delayed');
    await waitFor(() => received.includes('delayed'));
    expect(Date.now()).toBeGreaterThanOrEqual(startAfter.getTime());
  });
});

// Last on purpose: checks what pg-boss reported during all the tests above.
describe('pg-boss under the restricted app role', () => {
  it('can run maintenance (needs no DDL privileges)', async () => {
    await runMaintenanceNow();
  });

  it('reported no errors (e.g. missing privileges) while starting, working and maintaining', () => {
    expect(problems).toEqual([]);
  });
});
