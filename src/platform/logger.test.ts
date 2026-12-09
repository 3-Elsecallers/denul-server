import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';

function captureLogger() {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  const logger = createLogger({ LOG_LEVEL: 'info', NODE_ENV: 'test' }, sink);
  return { logger, output: () => lines.join('') };
}

describe('logger redaction', () => {
  it('redacts secrets and PHI at the top level and when nested', () => {
    const { logger, output } = captureLogger();

    logger.info(
      {
        password: 'hunter2',
        user: { phone: '+233201234567', email: 'ama@example.com', ghanaCard: 'GHA-123456789-0' },
        intake: { details: { symptoms: 'chest pain' } },
        appointmentId: 'a1b2c3',
      },
      'test',
    );

    const out = output();
    for (const secret of [
      'hunter2',
      '+233201234567',
      'ama@example.com',
      'GHA-123456789-0',
      'chest pain',
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('[REDACTED]');
    // IDs are fine to log and should survive.
    expect(out).toContain('a1b2c3');
  });

  it('redacts cookies and authorization headers on requests', () => {
    const { logger, output } = captureLogger();
    logger.info({ req: { headers: { cookie: 'sid=abc123', authorization: 'Bearer xyz' } } }, 'req');
    const out = output();
    expect(out).not.toContain('abc123');
    expect(out).not.toContain('xyz');
  });
});
