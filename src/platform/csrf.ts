import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError } from './errors.js';

/**
 * CSRF defence for cookie sessions (spec 000 §3.6), in addition to SameSite=Lax:
 *
 * 1. State-changing requests (POST, PUT, PATCH, DELETE) that carry an Origin header must come
 *    from APP_ORIGIN. Browsers always send Origin on cross-site requests, so a forged
 *    cross-site form or fetch is rejected. Requests without Origin (curl, server-to-server)
 *    carry no browser cookies by accident, so they are not a CSRF vector.
 * 2. `Sec-Fetch-Site: cross-site` is rejected too (belt and braces for older paths).
 * 3. A request with a body must be application/json. HTML forms can't send JSON cross-site
 *    without a CORS preflight, which this API never grants.
 */
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** `appOrigin` is read per request, so the app can be built before configuration is loaded. */
export function csrfGuard(appOrigin: () => string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!UNSAFE.has(req.method)) {
      next();
      return;
    }
    const origin = req.get('origin');
    if ((origin && origin !== appOrigin()) || req.get('sec-fetch-site') === 'cross-site') {
      next(new AppError('cross_origin_rejected', 'Cross-origin request rejected', 403));
      return;
    }
    const hasBody =
      req.headers['transfer-encoding'] !== undefined ||
      Number(req.headers['content-length'] ?? 0) > 0;
    if (hasBody && !req.is('application/json')) {
      next(new AppError('unsupported_media_type', 'Request body must be application/json', 415));
      return;
    }
    next();
  };
}
