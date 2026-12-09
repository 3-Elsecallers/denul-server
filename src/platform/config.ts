import { existsSync } from 'node:fs';
import { z } from 'zod';

/**
 * Every environment variable the server reads is declared and validated here.
 * The process refuses to start if any is missing or invalid (spec 000 §3.8).
 * Clinic-editable settings live in the database (ClinicSettings), not here.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** The restricted application role (member of denul_app). Never the schema owner. */
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
});

export type Config = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/**
 * Parses configuration from the given environment.
 * Error messages name the variables that failed, never their values (they may be secrets).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`Invalid configuration: ${problems}`);
  }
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
