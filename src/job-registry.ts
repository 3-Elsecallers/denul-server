import type { JobDefinition, JobHandler } from './platform/jobs.js';

/**
 * The one place that lists every background job in the system.
 *
 * Each module declares its jobs in <module>.jobs.ts (definition + handler) and they are added
 * here. The API process uses `jobDefinitions` (to enqueue); the worker also registers handlers.
 */

export interface RegisteredJob<T extends object> {
  definition: JobDefinition<T>;
  handler: JobHandler<T>;
}

// Helper so each entry keeps its own data type while living in one array.
export function job<T extends object>(
  definition: JobDefinition<T>,
  handler: JobHandler<T>,
): RegisteredJob<object> {
  return { definition, handler } as unknown as RegisteredJob<object>;
}

export const registeredJobs: readonly RegisteredJob<object>[] = [
  // Added by modules from M8 onwards, e.g. job(expireHoldJob, expireHold)
];

export const jobDefinitions = registeredJobs.map((j) => j.definition);
