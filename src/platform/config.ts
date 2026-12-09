import { existsSync } from 'node:fs';
import { z } from 'zod';

/**
 * Every environment variable the server reads is declared and validated here.
 * The process refuses to start if any is missing or invalid (spec 000 §3.8).
 * Clinic-editable settings live in the database (ClinicSettings), not here.
 */
/** 32 random bytes, base64-encoded, decoded to a Buffer. */
const secretKey = z
  .string()
  .transform((value) => Buffer.from(value, 'base64'))
  .refine((key) => key.length === 32, 'must be 32 random bytes, base64 (openssl rand -base64 32)');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** The restricted application role (member of denul_app). Never the schema owner. */
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),

  /**
   * The one origin browsers use (Nginx), e.g. https://clinic.example or http://localhost:8080.
   * Used for links in emails and the CSRF Origin check.
   */
  APP_ORIGIN: z.url().transform((url) => new URL(url).origin),
  /** Send the session cookie only over HTTPS. Browsers also accept Secure cookies on localhost. */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  SESSION_IDLE_MINUTES_STAFF: z.coerce.number().int().positive().default(30),
  SESSION_ABSOLUTE_HOURS_STAFF: z.coerce.number().int().positive().default(12),
  SESSION_IDLE_DAYS_PATIENT: z.coerce.number().int().positive().default(7),
  SESSION_ABSOLUTE_DAYS_PATIENT: z.coerce.number().int().positive().default(30),

  /**
   * Secret keys: 32 random bytes, base64 (`openssl rand -base64 32`). Never reuse one for
   * another purpose. Losing GHANA_CARD_ENC_KEY makes stored Ghana Card numbers unreadable.
   */
  OTP_HMAC_KEY: secretKey,
  GHANA_CARD_ENC_KEY: secretKey,
  GHANA_CARD_HMAC_KEY: secretKey,

  /** "smtp" sends real email (Mailpit locally); "memory" keeps messages in-process (tests). */
  EMAIL_TRANSPORT: z.enum(['smtp', 'memory']).default('smtp'),
  /** "mailpit" delivers SMS as emails to Mailpit (no provider chosen yet); "memory" for tests. */
  SMS_TRANSPORT: z.enum(['mailpit', 'memory']).default('mailpit'),
  SMTP_HOST: z.string().min(1).default('localhost'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  /** Implicit TLS (port 465). STARTTLS is negotiated automatically when offered. */
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().min(3).default('Clinic <no-reply@localhost>'),

  /** "paystack" (test or live key); "fake" settles in-process (tests and offline development). */
  PAYMENT_GATEWAY: z.enum(['paystack', 'fake']).default('paystack'),
  /** Also verifies webhook signatures (HMAC-SHA512). Required with PAYMENT_GATEWAY=paystack. */
  PAYSTACK_SECRET_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value), // Compose passes unset variables as ''
    z
      .string()
      .regex(
        /^sk_(test|live)_[A-Za-z0-9]+$/,
        'must be a Paystack secret key (sk_test_… or sk_live_…)',
      )
      .optional(),
  ),
  PAYSTACK_BASE_URL: z.url().default('https://api.paystack.co'),
  /** Only "fake" for now (spec Q3); Google Meet follows once Workspace credentials exist. */
  MEETING_PROVIDER: z.enum(['fake']).default('fake'),
});

const ConfigSchema = EnvSchema.superRefine((env, ctx) => {
  if (env.PAYMENT_GATEWAY === 'paystack' && !env.PAYSTACK_SECRET_KEY) {
    ctx.addIssue({
      code: 'custom',
      path: ['PAYSTACK_SECRET_KEY'],
      message: 'required when PAYMENT_GATEWAY=paystack',
    });
  }
  if (env.NODE_ENV === 'production' && env.PAYMENT_GATEWAY === 'fake') {
    ctx.addIssue({
      code: 'custom',
      path: ['PAYMENT_GATEWAY'],
      message: 'the fake gateway is not allowed in production',
    });
  }
});

export type Config = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/**
 * Parses configuration from the given environment.
 * Error messages name the variables that failed, never their values (they may be secrets).
 */
let current: Config | undefined;

/** The configuration loaded at startup. Throws if called before loadConfig(). */
export function getConfig(): Config {
  if (!current) throw new ConfigError('Configuration not loaded: call loadConfig() at startup');
  return current;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = ConfigSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`Invalid configuration: ${problems}`);
  }
  current = result.data;
  return result.data;
}

/**
 * Local development convenience: loads ./.env if present.
 * Never used in production, where configuration comes from the environment only.
 */
export function loadLocalEnvFile(path = '.env'): void {
  if (process.env.NODE_ENV !== 'production' && existsSync(path)) {
    process.loadEnvFile(path);
  }
}
