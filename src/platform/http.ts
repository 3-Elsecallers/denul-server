import type { Request, Router } from 'express';
import type { z } from 'zod';
import { ErrorBodySchema, registry } from './openapi.js';

/**
 * `defineRoute`: one declaration that is both the Express route and its OpenAPI contract
 * (spec 000 §3.1, §3.10), so the two can never drift apart.
 *
 * - Params, query and body are parsed with their Zod schemas before the handler runs.
 *   A failure is a 400 validation_error (platform/errors.ts).
 * - The handler's result is parsed with the response schema before it is sent. Undeclared
 *   fields are stripped, so a handler can't leak data the contract doesn't mention. A result
 *   that doesn't match is a server bug: 500, never a 400.
 * - Every route must state its `access`. Only 'public' exists until authentication (M6).
 */

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Schema = z.ZodType;
type Infer<T> = T extends Schema ? z.infer<T> : undefined;

export type RouteAccess = 'public';

export interface RouteInput<P, Q, B> {
  params: Infer<P>;
  query: Infer<Q>;
  body: Infer<B>;
  req: Request;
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

  router[definition.method](definition.path, async (req, res) => {
    const input = {
      params: definition.params ? definition.params.parse(req.params) : undefined,
      query: definition.query ? definition.query.parse(req.query) : undefined,
      body: definition.body ? definition.body.parse(req.body) : undefined,
      req,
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
