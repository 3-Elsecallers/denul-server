import { pino, type DestinationStream, type Logger } from 'pino';
import type { Config } from './config.js';

export type { Logger } from 'pino';

/**
 * Field names that must never appear in logs: secrets and PHI (CLAUDE.md, "No PHI in logs").
 * This is a safety net. The first line of defence is not logging these objects at all:
 * log IDs, not records.
 */
export const SENSITIVE_KEYS = [
  // secrets
  'password',
  'passwordHash',
  'otp',
  'code',
  'token',
  'secret',
  'sessionId',
  'authorization',
  'cookie',
  // identity
  'phone',
  'email',
  'ghanaCard',
  'ghanaCardNumber',
  'fullName',
  'dateOfBirth',
  'address',
  'ghanaPostGps',
  // clinical
  'symptoms',
  'reasonForVisit',
  'notes',
  'diagnosis',
  'assessment',
  'plan',
  'allergies',
  'medications',
] as const;

export const REDACT_PATHS: string[] = [
  ...SENSITIVE_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]),
  'req.headers.cookie',
  'req.headers.authorization',
  'res.headers["set-cookie"]',
];

export function createLogger(
  config: Pick<Config, 'LOG_LEVEL' | 'NODE_ENV'>,
  destination?: DestinationStream,
): Logger {
  const options = {
    level: config.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    base: { service: 'denul-server' },
  };

  if (destination) {
    return pino(options, destination);
  }
  if (config.NODE_ENV === 'development') {
    return pino({ ...options, transport: { target: 'pino-pretty' } });
  }
  return pino(options);
}
