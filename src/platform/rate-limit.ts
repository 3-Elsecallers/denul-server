import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError } from './errors.js';

/**
 * Fixed-window rate limiting, in memory.
 *
 * Enough for one API process per clinic deployment (ADR-0001). If the API is ever scaled to
 * several processes, move the counters to Postgres or Redis: each process would otherwise
 * allow the full limit on its own.
 */
export interface RateLimitOptions {
  /** Distinguishes limiters that share a key (e.g. the same IP on different routes). */
  name: string;
  limit: number;
  windowMs: number;
  key: (req: Request) => string | undefined;
  now?: () => number;
}

export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly options: RateLimitOptions) {}

  /** Records a hit; returns seconds until the window resets if over the limit, else 0. */
  hit(key: string): number {
    const now = (this.options.now ?? Date.now)();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.options.windowMs });
      this.sweep(now);
      return 0;
    }
    entry.count += 1;
    return entry.count > this.options.limit ? Math.ceil((entry.resetAt - now) / 1000) : 0;
  }

  middleware(): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
      const key = this.options.key(req);
      if (key === undefined) {
        next();
        return;
      }
      const retryAfter = this.hit(`${this.options.name}:${key}`);
      if (retryAfter > 0) {
        res.setHeader('Retry-After', String(retryAfter));
        next(new AppError('rate_limited', 'Too many attempts. Please wait and try again.', 429));
        return;
      }
      next();
    };
  }

  /** Drops expired windows now and then, so memory stays bounded. */
  private sweep(now: number): void {
    if (this.hits.size < 10_000) return;
    for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
  }
}
