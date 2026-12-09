import { identityJobs } from './modules/identity/identity.jobs.js';
import { schedulingJobs } from './modules/scheduling/scheduling.jobs.js';
import { videoJobs } from './modules/video/video.jobs.js';
import type { RegisteredJob } from './platform/jobs.js';

/**
 * The one place that lists every background job in the system.
 *
 * Each module declares its jobs in <module>.jobs.ts (definitions + handlers, built with `job()`
 * from platform/jobs.ts) and they are added here. The API process uses `jobDefinitions`
 * (to enqueue); the worker also registers the handlers.
 */
export const registeredJobs: readonly RegisteredJob<object>[] = [
  ...identityJobs,
  ...schedulingJobs,
  ...videoJobs,
];

export const jobDefinitions = registeredJobs.map((j) => j.definition);
