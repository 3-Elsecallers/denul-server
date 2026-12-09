import express, { Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { errorHandler, type ErrorBody } from '../src/platform/errors.js';
import { defineRoute } from '../src/platform/http.js';
import { createLogger } from '../src/platform/logger.js';
import { generateOpenApiDocument } from '../src/platform/openapi.js';
import { z } from '../src/platform/zod.js';

/** defineRoute (spec 000 §3.1, §3.10): one declaration = Express route + validation + contract. */

const ItemSchema = z.object({ id: z.string(), name: z.string() }).openapi('TestItem');

function buildApp(handlerResult: unknown) {
  const router = Router();
  defineRoute(router, {
    method: 'post',
    path: '/test-items/:id',
    summary: 'Test route',
    tags: ['Test'],
    access: 'public',
    params: z.object({ id: z.uuid() }),
    query: z.object({ verbose: z.enum(['true', 'false']).optional() }),
    body: z.object({ name: z.string().min(1) }),
    response: { status: 201, description: 'Created', schema: ItemSchema },
    errors: [{ status: 409, description: 'Conflict' }],
    handler: () => Promise.resolve(handlerResult as z.input<typeof ItemSchema>),
  });
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  app.use(errorHandler(createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' })));
  return app;
}

const ID = '0193b6a0-0000-7000-8000-000000000001';

describe('defineRoute', () => {
  it('validates params, query and body, then responds with the declared status', async () => {
    const res = await request(buildApp({ id: ID, name: 'Ama' }))
      .post(`/api/test-items/${ID}?verbose=true`)
      .send({ name: 'Ama' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: ID, name: 'Ama' });
  });

  it('rejects invalid input with 400 validation_error naming the fields', async () => {
    const res = await request(buildApp({ id: ID, name: 'x' }))
      .post('/api/test-items/not-a-uuid')
      .send({ name: '' });
    const body = res.body as ErrorBody;
    expect(res.status).toBe(400);
    expect(body.error.code).toBe('validation_error');
    expect(body.error.issues?.map((i) => i.path)).toEqual(['id']); // params are checked first
  });

  it('strips fields the response contract does not declare', async () => {
    const res = await request(
      buildApp({ id: ID, name: 'Ama', ghanaCard: 'GHA-123456789-0', internalNote: 'secret' }),
    )
      .post(`/api/test-items/${ID}`)
      .send({ name: 'Ama' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: ID, name: 'Ama' });
  });

  it('treats a response that breaks its contract as a 500 server bug, not a 400', async () => {
    const res = await request(buildApp({ id: ID })) // missing "name"
      .post(`/api/test-items/${ID}`)
      .send({ name: 'Ama' });
    expect(res.status).toBe(500);
    expect((res.body as ErrorBody).error.code).toBe('internal_error');
  });

  it('documents the route in the OpenAPI contract', () => {
    buildApp(null);
    const doc = generateOpenApiDocument();
    const op = doc.paths?.['/test-items/{id}']?.post;
    expect(op?.summary).toBe('Test route');
    expect(Object.keys(op?.responses ?? {}).sort()).toEqual(['201', '400', '409', '500']);
    expect(doc.components?.schemas?.TestItem).toBeDefined();
  });
});
