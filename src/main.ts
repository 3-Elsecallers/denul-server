import { createApp } from './app.js';
import { loadConfig, loadLocalEnvFile } from './platform/config.js';
import { disconnectDb, initDb } from './platform/db.js';
import { createLogger } from './platform/logger.js';
import { handleProcessLifecycle } from './platform/process.js';

loadLocalEnvFile();
const config = loadConfig();
const logger = createLogger(config);
initDb(config.DATABASE_URL);
const app = createApp({ logger });

const server = app.listen(config.PORT, (error) => {
  if (error) {
    logger.fatal({ err: error }, 'failed to start HTTP server');
    process.exit(1);
  }
  logger.info({ port: config.PORT, env: config.NODE_ENV }, 'server listening');
});

handleProcessLifecycle(logger, async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
  await disconnectDb();
});
