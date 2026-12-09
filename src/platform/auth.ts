import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Actor, RequestContext } from './actor.js';
import { AppError } from './errors.js';

/**
 * Sessions on requests (spec 000 §3.6).
 *
 * The browser holds an opaque, random session token in the `sid` cookie. This middleware reads
 * it and asks a resolver (the identity module, wired in app.ts) who it belongs to; platform
 * never imports modules. Anonymous requests get `{ type: 'PUBLIC' }`.
 */

export const SESSION_COOKIE = 'sid';

export interface ResolvedSession {
  actor: Exclude<Actor, { type: 'SYSTEM' } | { type: 'PUBLIC' }>;
  sessionId: string;
}

/** Looks up a session token. Returns null for unknown, expired or revoked sessions. */
export type SessionResolver = (token: string) => Promise<ResolvedSession | null>;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express's own augmentation point
  namespace Express {
    interface Request {
      actor: Actor;
      /** The session row's ID (not the token). Present only for signed-in requests. */
      sessionId?: string;
    }
  }
}

/** Reads one cookie from the Cookie header. No dependency: we only ever need `sid`. */
export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

export function sessionMiddleware(resolve: SessionResolver): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    req.actor = { type: 'PUBLIC' };
    const token = readCookie(req, SESSION_COOKIE);
    if (!token) {
      next();
      return;
    }
    resolve(token)
      .then((session) => {
        if (session) {
          req.actor = session.actor;
          req.sessionId = session.sessionId;
        }
        next();
      })
      .catch(next);
  };
}

export function requestContext(req: Request): RequestContext {
  const userAgent = req.get('user-agent');
  return {
    ...(req.ip ? { ip: req.ip } : {}),
    ...(userAgent ? { userAgent: userAgent.slice(0, 300) } : {}),
  };
}

export interface SessionCookieOptions {
  secure: boolean;
}

export function setSessionCookie(
  res: Response,
  token: string,
  options: SessionCookieOptions & {
    /**
     * Keep the cookie across browser restarts for this long (patients, on their own phones).
     * Omitted: a browser-session cookie (staff, often on shared computers). Either way, expiry
     * is enforced server-side (idle + absolute).
     */
    maxAgeMs?: number;
  },
): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: options.secure,
    sameSite: 'lax',
    path: '/',
    ...(options.maxAgeMs === undefined ? {} : { maxAge: options.maxAgeMs }),
  });
}

export function clearSessionCookie(res: Response, options: SessionCookieOptions): void {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: options.secure,
    sameSite: 'lax',
    path: '/',
  });
}

export const unauthenticated = () => new AppError('unauthenticated', 'Sign in to continue', 401);
export const forbidden = () =>
  new AppError('forbidden', "You don't have permission to do that", 403);
