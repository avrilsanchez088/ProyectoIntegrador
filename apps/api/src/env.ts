import { isIP } from 'node:net';
import { sharedEnvSchema } from '@impacto/shared/env';
import { z } from 'zod';

/**
 * API-specific env. Extends the shared schema with stuff only the API needs.
 */
export const apiEnvSchema = sharedEnvSchema
  .extend({
    PORT: z.coerce.number().int().positive().default(3101),
    TRUSTED_PROXY_IPS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((ip) => ip.trim())
          .filter(Boolean),
      )
      .pipe(
        z.array(
          z.string().refine((ip) => isIP(ip) !== 0, 'TRUSTED_PROXY_IPS must contain literal IPs'),
        ),
      ),
    E2E_TEST_MODE: z.enum(['1']).optional(),
    E2E_RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().positive().optional(),
    E2E_RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().optional(),

    // OAuth providers (optional in dev)
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    FACEBOOK_CLIENT_ID: z.string().optional(),
    FACEBOOK_CLIENT_SECRET: z.string().optional(),

    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('debug'),

    // Email verification gate. Default off para dev (Mailhog captura igual).
    // En prod auth.ts asume 'true' si la var no esta seteada (fail-closed).
    REQUIRE_EMAIL_VERIFICATION: z.enum(['true', 'false']).optional(),

    // Channex white-label — credenciales propias de Impacto (no del tenant).
    CHANNEX_API_KEY: z.string().min(1, 'CHANNEX_API_KEY es requerida'),
    CHANNEX_BASE_URL: z.string().url().default('https://staging.channex.io/api/v1'),
    CHANNEX_WEBHOOK_SECRET: z.string().min(1).optional(),
  })
  .superRefine((config, ctx) => {
    const hasE2eRateLimitOverride =
      config.E2E_RATE_LIMIT_GLOBAL_MAX !== undefined ||
      config.E2E_RATE_LIMIT_AUTH_MAX !== undefined;

    if (
      config.NODE_ENV === 'production' &&
      (config.E2E_TEST_MODE === '1' || hasE2eRateLimitOverride)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['E2E_TEST_MODE'],
        message: 'E2E rate limit configuration is not allowed in production',
      });
    }

    if (hasE2eRateLimitOverride && config.E2E_TEST_MODE !== '1') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['E2E_TEST_MODE'],
        message: 'E2E rate limit overrides require E2E_TEST_MODE=1',
      });
    }

    if (config.NODE_ENV === 'production' && !config.CHANNEX_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CHANNEX_WEBHOOK_SECRET'],
        message: 'CHANNEX_WEBHOOK_SECRET is required in production',
      });
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export const env = apiEnvSchema.parse(process.env);
