import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { ErrorBody } from '../src/platform/errors.js';
import { createLogger } from '../src/platform/logger.js';

const app = createApp({ logger: createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' }) });

describe('GET /api/health', () => {
  it('returns ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('does not advertise Express', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('GET /api/ready', () => {
  it('is ready when the database answers', async () => {
    const res = await request(app).get('/api/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready', database: true });
  });
});

describe('request IDs', () => {
  it('generates a UUID request ID when none is sent', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('propagates a well-formed incoming request ID', async () => {
    const id = randomUUID();
    const res = await request(app).get('/api/health').set('x-request-id', id);
    expect(res.headers['x-request-id']).toBe(id);
  });

  it('replaces a malformed incoming request ID', async () => {
    const res = await request(app).get('/api/health').set('x-request-id', 'not a uuid; <script>');
    expect(res.headers['x-request-id']).not.toBe('not a uuid; <script>');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('error responses', () => {
  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'not_found', message: 'Not found' } });
  });

  it('returns 400 invalid_json for a malformed JSON body', async () => {
    const res = await request(app)
      .post('/api/anything')
      .set('content-type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect((res.body as ErrorBody).error.code).toBe('invalid_json');
  });

  it('returns 413 for an oversized JSON body', async () => {
    const res = await request(app)
      .post('/api/anything')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(200 * 1024) }));
    expect(res.status).toBe(413);
    expect((res.body as ErrorBody).error.code).toBe('payload_too_large');
  });
});
