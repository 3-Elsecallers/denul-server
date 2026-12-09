import { registeredJobs } from './job-registry.js';
import { loadConfig, loadLocalEnvFile } from './platform/config.js';
import { disconnectDb, initDb } from './platform/db.js';
import { registerHandler, startJobs, stopJobs } from './platform/jobs.js';
import { createLogger } from './platform/logger.js';
import { handleProcessLifecycle } from './platform/process.js';
import { wireModules } from './wiring.js';

/**
 * Background-job entrypoint: same image as the API, different command.
 * Runs every registered job handler, plus pg-boss maintenance (expiry, retries, archiving).
 */
loadLocalEnvFile();
const config = loadConfig();
const logger = createLogger(config);
initDb(config.DATABASE_URL);
wireModules();

await startJobs({
  connectionString: config.DATABASE_URL,
  logger,
  mode: 'worker',
  definitions: registeredJobs.map((j) => j.definition),
});
for (const { definition, handler } of registeredJobs) {
  await registerHandler(definition, handler);
}
logger.info({ jobs: registeredJobs.map((j) => j.definition.name) }, 'worker started');

handleProcessLifecycle(logger, async () => {
  await stopJobs();
  await disconnectDb();
});
