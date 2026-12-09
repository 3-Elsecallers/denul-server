import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import type { Logger } from './logger.js';

/**
 * An expected, client-facing error. `code` is a stable machine-readable identifier;
 * `message` must be safe to show to the user and must never contain PHI.
 */
export class AppError extends Error {
  override readonly name = 'AppError';
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    /** Present for validation errors: which fields failed and why. Never the submitted values. */
    issues?: { path: string; message: string }[];
  };
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  const body: ErrorBody = { error: { code: 'not_found', message: 'Not found' } };
  res.status(404).json(body);
};

/** Errors raised by express.json() carry a `type` and `status`. */
function isBodyParserError(err: unknown): err is { type: string; status: number } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    typeof err.type === 'string' &&
    'status' in err &&
    typeof err.status === 'number'
  );
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    let status: number;
    let body: ErrorBody;

    if (err instanceof AppError) {
      status = err.status;
      body = { error: { code: err.code, message: err.message } };
    } else if (err instanceof ZodError) {
      status = 400;
      body = {
        error: {
          code: 'validation_error',
          message: 'The request is invalid',
          issues: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      };
    } else if (isBodyParserError(err) && err.type === 'entity.parse.failed') {
      status = 400;
      body = { error: { code: 'invalid_json', message: 'Request body is not valid JSON' } };
    } else if (isBodyParserError(err) && err.type === 'entity.too.large') {
      status = 413;
      body = { error: { code: 'payload_too_large', message: 'Request body is too large' } };
    } else {
      // Unexpected: full detail goes to the (redacted) log, never to the client.
      logger.error({ err, reqId: req.id }, 'unhandled error');
      status = 500;
      body = { error: { code: 'internal_error', message: 'Something went wrong' } };
    }

    res.status(status).json(body);
  };
}
