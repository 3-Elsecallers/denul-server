import { fromPrisma, PgBoss } from 'pg-boss';
import type { z } from 'zod';
import { currentTransaction } from './db.js';
import type { Logger } from './logger.js';

/**
 * Background jobs on pg-boss (spec 000 §3.4).
 *
 * - Jobs are declared with `defineJob` in a module's <module>.jobs.ts, with a Zod schema for data.
 * - `enqueue` joins the caller's transaction when there is one: the job row commits or rolls back
 *   with the business change that caused it. A job can never fire for a change that didn't happen.
 * - pg-boss never runs DDL here (migrate/createSchema off); its schema comes from a migration.
 * - Job data must not contain PHI: pass IDs and let the handler load what it needs.
 */

const JOB_NAME_RE = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/; // e.g. "video.createMeeting"

export interface JobDefinition<T extends object> {
  /** "<module>.<action>", e.g. "appointment.expireHold". Also the pg-boss queue name. */
  name: string;
  schema: z.ZodType<T>;
  /** Attempts after the first failure. Default 5. */
  retryLimit?: number;
  /** Seconds before the first retry; doubles each time when retryBackoff is on. Default 10. */
  retryDelaySeconds?: number;
  retryBackoff?: boolean;
  /** How long one attempt may run before pg-boss considers it failed. Default 60. */
  expireInSeconds?: number;
}

export function defineJob<T extends object>(definition: JobDefinition<T>): JobDefinition<T> {
  if (!JOB_NAME_RE.test(definition.name)) {
    throw new Error(`Invalid job name "${definition.name}": use "<module>.<action>"`);
  }
  return definition;
}

export interface JobContext {
  jobId: string;
  logger: Logger;
}

export type JobHandler<T extends object> = (data: T, context: JobContext) => Promise<void>;

export interface StartJobsOptions {
  connectionString: string;
  logger: Logger;
  /** "producer" (API: enqueue only) or "worker" (also runs handlers and pg-boss maintenance). */
  mode: 'producer' | 'worker';
  /** Every job definition in the system; their queues are created if missing. */
  definitions: readonly JobDefinition<object>[];
  /** Idle polling interval for workers. Default 2s. Tests use 0.5s. */
  pollingIntervalSeconds?: number;
}

let boss: PgBoss | undefined;
let runtime: { logger: Logger; pollingIntervalSeconds: number } | undefined;

function requireBoss(): PgBoss {
  if (!boss) {
    throw new Error('Jobs not started: call startJobs() at startup');
  }
  return boss;
}

export async function startJobs(options: StartJobsOptions): Promise<void> {
  if (boss) {
    throw new Error('startJobs() called twice');
  }
  const instance = new PgBoss({
    connectionString: options.connectionString,
    schema: 'pgboss',
    migrate: false,
    createSchema: false,
    supervise: options.mode === 'worker',
    schedule: false,
  });
  instance.on('error', (err: unknown) => {
    options.logger.error({ err }, 'pg-boss error');
  });
  await instance.start();

  for (const definition of options.definitions) {
    await ensureQueue(instance, definition);
  }

  boss = instance;
  runtime = {
    logger: options.logger,
    pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2,
  };
}

async function ensureQueue(instance: PgBoss, definition: JobDefinition<object>): Promise<void> {
  const queueOptions = {
    retryLimit: definition.retryLimit ?? 5,
    retryDelay: definition.retryDelaySeconds ?? 10,
    retryBackoff: definition.retryBackoff ?? true,
    expireInSeconds: definition.expireInSeconds ?? 60,
  };
  if (await instance.getQueue(definition.name)) {
    await instance.updateQueue(definition.name, queueOptions);
  } else {
    await instance.createQueue(definition.name, queueOptions);
  }
}

export interface EnqueueOptions {
  /** Run no earlier than this time (e.g. a hold expiry). */
  startAfter?: Date;
  /** Deduplicates: at most one queued job per key per queue. */
  singletonKey?: string;
}

/**
 * Enqueues a job. Inside `withTransaction`, the job is inserted in that transaction.
 * Data is validated against the job's schema before anything is written.
 */
export async function enqueue<T extends object>(
  definition: JobDefinition<T>,
  data: T,
  options: EnqueueOptions = {},
): Promise<string | null> {
  const parsed = definition.schema.parse(data);
  const tx = currentTransaction();
  return requireBoss().send(definition.name, parsed, {
    ...(options.startAfter ? { startAfter: options.startAfter } : {}),
    ...(options.singletonKey ? { singletonKey: options.singletonKey } : {}),
    ...(tx ? { db: fromPrisma(tx) } : {}),
  });
}

/**
 * Worker only: runs `handler` for each job. Invalid data fails the job without calling the
 * handler. A thrown error fails the attempt; pg-boss retries per the job's retry policy.
 */
export async function registerHandler<T extends object>(
  definition: JobDefinition<T>,
  handler: JobHandler<T>,
): Promise<void> {
  const instance = requireBoss();
  if (!runtime) throw new Error('Jobs not started: call startJobs() at startup');
  const { logger, pollingIntervalSeconds } = runtime;

  await instance.work<object>(
    definition.name,
    { batchSize: 1, pollingIntervalSeconds },
    async (jobs) => {
      for (const job of jobs) {
        const jobLogger = logger.child({ job: definition.name, jobId: job.id });
        const data = definition.schema.safeParse(job.data);
        if (!data.success) {
          jobLogger.error('job data failed validation; failing job');
          throw new Error(`Invalid data for job ${definition.name}`);
        }
        try {
          await handler(data.data, { jobId: job.id, logger: jobLogger });
        } catch (err) {
          jobLogger.warn({ err }, 'job attempt failed');
          throw err;
        }
      }
    },
  );
}

/** Runs pg-boss maintenance (expire, retry, archive, delete) now, instead of waiting for its timer. */
export async function runMaintenanceNow(): Promise<void> {
  await requireBoss().supervise();
}

export async function stopJobs(): Promise<void> {
  if (boss) {
    await boss.stop({ graceful: true, timeout: 10_000 });
    boss = undefined;
    runtime = undefined;
  }
}

/** A job definition with its handler, as listed in src/job-registry.ts. */
export interface RegisteredJob<T extends object> {
  definition: JobDefinition<T>;
  handler: JobHandler<T>;
}

/** Pairs a definition with its handler; keeps each entry's data type in a shared list. */
export function job<T extends object>(
  definition: JobDefinition<T>,
  handler: JobHandler<T>,
): RegisteredJob<object> {
  return { definition, handler } as unknown as RegisteredJob<object>;
}
