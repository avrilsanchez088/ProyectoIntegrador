import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let apiEnvSchema: typeof import('./env.js').apiEnvSchema;

const requiredEnvironment = {
  DATABASE_URL: 'postgres://localhost:5432/impacto',
  APP_DATABASE_URL: 'postgres://localhost:5432/impacto',
  REDIS_URL: 'redis://localhost:6379',
  BETTER_AUTH_SECRET: 'test-secret-with-at-least-32-characters',
  BETTER_AUTH_URL: 'http://localhost:3101',
  PUBLIC_WEB_URL: 'http://localhost:3100',
  PUBLIC_API_URL: 'http://localhost:3101',
  CHANNEX_API_KEY: 'test-placeholder',
};

describe('API environment validation', () => {
  beforeAll(async () => {
    for (const [key, value] of Object.entries({
      ...requiredEnvironment,
      NODE_ENV: 'test',
    })) {
      vi.stubEnv(key, value);
    }

    ({ apiEnvSchema } = await import('./env.js'));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('rejects E2E rate limit configuration in production', () => {
    const withMode = apiEnvSchema.safeParse({
      ...requiredEnvironment,
      NODE_ENV: 'production',
      E2E_TEST_MODE: '1',
      E2E_RATE_LIMIT_GLOBAL_MAX: '1000',
      E2E_RATE_LIMIT_AUTH_MAX: '1000',
    });

    const withOverridesOnly = apiEnvSchema.safeParse({
      ...requiredEnvironment,
      NODE_ENV: 'production',
      E2E_RATE_LIMIT_GLOBAL_MAX: '1000',
    });

    expect(withMode.success).toBe(false);
    expect(withOverridesOnly.success).toBe(false);
  });

  it('allows E2E rate limit overrides outside production only with the explicit mode', () => {
    const result = apiEnvSchema.safeParse({
      ...requiredEnvironment,
      NODE_ENV: 'test',
      E2E_TEST_MODE: '1',
      E2E_RATE_LIMIT_GLOBAL_MAX: '1000',
      E2E_RATE_LIMIT_AUTH_MAX: '1000',
    });

    expect(result.success).toBe(true);
  });

  it('requires the Channex webhook secret in production but not in development', () => {
    const productionWithoutSecret = apiEnvSchema.safeParse({
      ...requiredEnvironment,
      NODE_ENV: 'production',
    });
    const productionWithSecret = apiEnvSchema.safeParse({
      ...requiredEnvironment,
      NODE_ENV: 'production',
      CHANNEX_WEBHOOK_SECRET: 'webhook-secret',
    });
    const developmentWithoutSecret = apiEnvSchema.safeParse({
      ...requiredEnvironment,
      NODE_ENV: 'development',
    });

    expect(productionWithoutSecret.success).toBe(false);
    expect(productionWithSecret.success).toBe(true);
    expect(developmentWithoutSecret.success).toBe(true);
  });
});
