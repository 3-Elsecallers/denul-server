import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const required = { DATABASE_URL: 'postgresql://app:pw@localhost:5432/denul' };

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig(required)).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      LOG_LEVEL: 'info',
      DATABASE_URL: required.DATABASE_URL,
    });
  });

  it('coerces PORT from a string', () => {
    expect(loadConfig({ ...required, PORT: '8081' }).PORT).toBe(8081);
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-postgres DATABASE_URL without echoing it', () => {
    expect(() => loadConfig({ DATABASE_URL: 'mysql://u:s3cret@h/db' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: 'mysql://u:s3cret@h/db' })).not.toThrow(/s3cret/);
  });

  it('rejects invalid values, naming the variable but not echoing the value', () => {
    let error: unknown;
    try {
      loadConfig({ ...required, PORT: 'not-a-port-s3cret' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain('PORT');
    expect((error as Error).message).not.toContain('s3cret');
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => loadConfig({ ...required, NODE_ENV: 'staging' })).toThrow(ConfigError);
  });
});
