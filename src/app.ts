import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import { pinoHttp } from 'pino-http';
import { clinicConfigRouter } from './modules/clinic-config/clinic-config.routes.js';
import { identityRouter } from './modules/identity/identity.routes.js';
import { resolveSession } from './modules/identity/identity.service.js';
import { patientsRouter } from './modules/patients/patients.routes.js';
import { paymentsRouter } from './modules/payments/payments.routes.js';
import { schedulingRouter } from './modules/scheduling/scheduling.routes.js';
import { staffRouter } from './modules/staff/staff.routes.js';
import { sessionMiddleware } from './platform/auth.js';
import { getConfig } from './platform/config.js';
import { csrfGuard } from './platform/csrf.js';
import { errorHandler, notFoundHandler } from './platform/errors.js';
import type { Logger } from './platform/logger.js';
import { generateOpenApiDocument } from './platform/openapi.js';
import { isDatabaseReady } from './platform/readiness.js';
import { wireModules } from './wiring.js';

export interface AppDeps {
  logger: Logger;
  /** Serve the OpenAPI document at /api/openapi.json (never in production). */
  exposeApiDocs?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Builds the Express app without listening, so tests can drive it with Supertest.
 * All API routes live under /api (Nginx forwards /api/* here; everything else goes to web).
 */
export function createApp({ logger, exposeApiDocs = false }: AppDeps): Express {
  wireModules();
  const app = express();

  app.disable('x-powered-by');
  // Behind Nginx in every environment: trust only private/loopback proxies for client IPs.
  app.set('trust proxy', 'loopback, uniquelocal');

  app.use(
    pinoHttp({
      logger,
      // Accept an upstream request ID only if it's a well-formed UUID; otherwise make one.
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && UUID_RE.test(incoming) ? incoming : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      // Allow-list what is logged about each request. Query strings are dropped (they can hold PHI).
      serializers: {
        req: (req: { id: unknown; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === '/api/health' || req.url === '/api/ready' },
    }),
  );

  const api = express.Router();

  // Order matters: reject cross-site and non-JSON writes before parsing or touching sessions.
  api.use(csrfGuard(() => getConfig().APP_ORIGIN));
  api.use(
    express.json({
      limit: '100kb',
      // Kept for webhook signature checks, which must use the exact bytes received.
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );
  api.use(sessionMiddleware(resolveSession));

  // Liveness: the process is up. Used by the container healthcheck; never touches dependencies.
  api.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Readiness: the process can serve traffic (database reachable).
  api.get('/ready', async (_req, res) => {
    const database = await isDatabaseReady();
    res.status(database ? 200 : 503).json({ status: database ? 'ready' : 'not_ready', database });
  });

  // Module routers. Every route is declared with defineRoute (platform/http.ts).
  api.use(clinicConfigRouter());
  api.use(identityRouter());
  api.use(staffRouter());
  api.use(patientsRouter());
  api.use(schedulingRouter());
  api.use(paymentsRouter());

  if (exposeApiDocs) {
    api.get('/openapi.json', (_req, res) => {
      res.json(generateOpenApiDocument());
    });
  }

  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  return app;
}
