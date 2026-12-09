import { loadConfig, loadLocalEnvFile } from './platform/config.js';
import { createLogger } from './platform/logger.js';
import { handleProcessLifecycle } from './platform/process.js';

/**
 * Background-job entrypoint: same image as the API, different command.
 * Placeholder until M3 wires up pg-boss; it stays alive so `docker compose` doesn't restart-loop.
 */
loadLocalEnvFile();
const config = loadConfig();
const logger = createLogger(config);

const keepAlive = setInterval(() => undefined, 60 * 60 * 1000);
logger.info('worker started (no jobs registered yet)');

handleProcessLifecycle(logger, () => {
  clearInterval(keepAlive);
  return Promise.resolve();
});
