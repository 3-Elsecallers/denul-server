import { Writable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError, errorHandler, type ErrorBody } from './errors.js';
import { createLogger } from './logger.js';

function appThatThrows(error: unknown, logLines: string[] = []) {
  const sink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      logLines.push(chunk.toString());
      cb();
    },
  });
  const logger = createLogger({ LOG_LEVEL: 'error', NODE_ENV: 'test' }, sink);
  const app = express();
  app.get('/boom', () => {
    throw error;
  });
  app.use(errorHandler(logger));
  return app;
}

describe('errorHandler', () => {
  it('maps AppError to its status, code and message', async () => {
    const res = await request(
      appThatThrows(new AppError('slot_taken', 'That slot is no longer available', 409)),
    ).get('/boom');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: { code: 'slot_taken', message: 'That slot is no longer available' },
    });
  });

  it('maps ZodError to 400 with field paths but never the submitted values', async () => {
    const schema = z.object({ phone: z.string().regex(/^\+233\d{9}$/) });
    const parsed = schema.safeParse({ phone: '+15551234567' });
    expect(parsed.success).toBe(false);

    const res = await request(appThatThrows(parsed.error)).get('/boom');
    const body = res.body as ErrorBody;
    expect(res.status).toBe(400);
    expect(body.error.code).toBe('validation_error');
    expect(body.error.issues?.[0]?.path).toBe('phone');
    expect(JSON.stringify(res.body)).not.toContain('+15551234567');
  });

  it('hides unexpected errors from the client but logs them', async () => {
    const logLines: string[] = [];
    const res = await request(appThatThrows(new Error('db password is hunter2'), logLines)).get(
      '/boom',
    );

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong' },
    });
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    expect(logLines.join('')).toContain('unhandled error');
  });
});
