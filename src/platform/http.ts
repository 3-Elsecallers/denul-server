import type { Request, Response, Router } from 'express';
import type { z } from 'zod';
import { hasRole, type Actor, type RequestContext, type Role } from './actor.js';
import { forbidden, requestContext, unauthenticated } from './auth.js';
import { ErrorBodySchema, registry } from './openapi.js';
import type { RateLimiter } from './rate-limit.js';

/**
 * `defineRoute`: one declaration that is both the Express route and its OpenAPI contract
 * (spec 000 §3.1, §3.10), so the two can never drift apart.
 *
 * - Params, query and body are parsed with their Zod schemas before the handler runs.
 *   A failure is a 400 validation_error (platform/errors.ts).
 * - The handler's result is parsed with the response schema before it is sent. Undeclared
 *   fields are stripped, so a handler can't leak data the contract doesn't mention. A result
 *   that doesn't match is a server bug: 500, never a 400.
 * - Every route must state its `access`, checked before anything else (so anonymous callers
 *   learn nothing about a route's inputs): 401 when not signed in, 403 without a listed role.
 *   Access is the coarse check; services still check relationships (e.g. "my own patients").
 */

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Schema = z.ZodType;
type Infer<T> = T extends Schema ? z.infer<T> : undefined;

export type RouteAccess =
  /** Anyone, signed in or not. */
  | 'public'
  /** Any signed-in user. */
  | 'signed-in'
  /** Signed in with at least one of these roles. */
  | { roles: readonly Role[] };

export interface RouteInput<P, Q, B> {
  params: Infer<P>;
  query: Infer<Q>;
  body: Infer<B>;
  /** Who is calling: PUBLIC when not signed in. */
  actor: Actor;
  /** IP and user agent, for audit entries. */
  context: RequestContext;
  req: Request;
  /** For the few handlers that set cookies (login, logout). Don't send responses with it. */
  res: Response;
}

export interface RouteDefinition<
  P extends Schema | undefined,
  Q extends Schema | undefined,
  B extends Schema | undefined,
  R extends Schema | null,
> {
  method: Method;
  /** Express-style path relative to /api, e.g. "/appointments/:id". */
  path: string;
  summary: string;
  description?: string;
  tags: string[];
  access: RouteAccess;
  params?: P;
  query?: Q;
  body?: B;
  response: {
    status: 200 | 201 | 202 | 204;
    description: string;
    /** null for responses without a body (204). */
    schema: R;
  };
  /** Expected error responses, documented in the contract (e.g. 404, 409). */
  errors?: { status: number; description: string }[];
  /** Applied before access checks and validation; adds a documented 429. */
  rateLimit?: RateLimiter;
  handler: (input: RouteInput<P, Q, B>) => Promise<R extends Schema ? z.input<R> : undefined>;
}

export class ResponseContractError extends Error {
  override readonly name = 'ResponseContractError';
}

/** "/appointments/:id" → "/appointments/{id}" */
function toOpenApiPath(path: string): string {
  return path.replace(/:(\w+)/g, '{$1}');
}

const registered = new Set<string>();

function registerContract(
  definition: RouteDefinition<
    Schema | undefined,
    Schema | undefined,
    Schema | undefined,
    Schema | null
  >,
): void {
  const key = `${definition.method} ${definition.path}`;
  if (registered.has(key)) return; // createApp may run more than once (tests); register once.
  registered.add(key);

  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorBodySchema } },
  });

  const hasInput = Boolean(definition.params ?? definition.query ?? definition.body);

  registry.registerPath({
    method: definition.method,
    path: toOpenApiPath(definition.path),
    summary: definition.summary,
    ...(definition.description ? { description: definition.description } : {}),
    tags: definition.tags,
    request: {
      ...(definition.params ? { params: definition.params as z.ZodObject } : {}),
      ...(definition.query ? { query: definition.query as z.ZodObject } : {}),
      ...(definition.body
        ? { body: { required: true, content: { 'application/json': { schema: definition.body } } } }
        : {}),
    },
    responses: {
      [definition.response.status]: {
        description: definition.response.description,
        ...(definition.response.schema
          ? { content: { 'application/json': { schema: definition.response.schema } } }
          : {}),
      },
      ...(hasInput
        ? { 400: errorResponse('Invalid request (validation_error, invalid_json)') }
        : {}),
      ...(definition.access === 'public'
        ? {}
        : { 401: errorResponse('Not signed in (unauthenticated)') }),
      ...(typeof definition.access === 'object'
        ? {
            403: errorResponse(
              `Requires role: ${definition.access.roles.join(' or ')} (forbidden)`,
            ),
          }
        : {}),
      ...(definition.rateLimit ? { 429: errorResponse('Too many attempts (rate_limited)') } : {}),
      ...Object.fromEntries(
        (definition.errors ?? []).map((e) => [e.status, errorResponse(e.description)]),
      ),
      500: errorResponse('Unexpected server error (internal_error)'),
    },
  });
}

export function defineRoute<
  P extends Schema | undefined = undefined,
  Q extends Schema | undefined = undefined,
  B extends Schema | undefined = undefined,
  R extends Schema | null = null,
>(router: Router, definition: RouteDefinition<P, Q, B, R>): void {
  registerContract(definition);

  const handlers = definition.rateLimit ? [definition.rateLimit.middleware()] : [];

  router[definition.method](definition.path, ...handlers, async (req, res) => {
    checkAccess(definition.access, req.actor);

    const input = {
      params: definition.params ? definition.params.parse(req.params) : undefined,
      query: definition.query ? definition.query.parse(req.query) : undefined,
      body: definition.body ? definition.body.parse(req.body) : undefined,
      actor: req.actor,
      context: requestContext(req),
      req,
      res,
    } as RouteInput<P, Q, B>;

    const result = await definition.handler(input);
    const { status, schema } = definition.response;

    if (!schema) {
      res.status(status).end();
      return;
    }
    const checked = schema.safeParse(result);
    if (!checked.success) {
      throw new ResponseContractError(
        `Response for ${definition.method.toUpperCase()} ${definition.path} does not match its contract`,
      );
    }
    res.status(status).json(checked.data);
  });
}

function checkAccess(access: RouteAccess, actor: Actor | undefined): void {
  if (access === 'public') return;
  if (!actor || actor.type === 'PUBLIC' || actor.type === 'SYSTEM') throw unauthenticated();
  if (access === 'signed-in') return;
  if (!access.roles.some((role) => hasRole(actor, role))) throw forbidden();
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** The JSON body's exact bytes (set by express.json in app.ts), for webhook signatures. */
      rawBody?: Buffer;
    }
  }
}
