import { isIP } from 'node:net';
import type { Context, Next } from 'hono';

/**
 * Fixed-window rate limiter en memoria por IP y por política. Suficiente para
 * una sola instancia del API; para múltiples réplicas se necesita un store
 * compartido.
 *
 * Implementa §1.12 del audit (la env var WHATSAPP_RATE_LIMIT_PER_SECOND
 * existe sin consumir; este middleware aplica el límite genérico HTTP, no el
 * de WhatsApp — ese va en M7 contra la cola de salida).
 *
 * Uso:
 *   app.use('*', rateLimit({ windowMs: 60_000, max: 200 }));     // 200 reqs/min/IP
 *   app.use('/api/auth/*', rateLimit({ windowMs: 60_000, max: 20 }));  // login más estricto
 */

interface RateLimitOptions {
  windowMs: number;
  max: number;
  trustedProxyIps?: readonly string[];
  /** Si true, errores no consumen cupo. Default false. */
  skipFailedRequests?: boolean;
  /** Función para extraer la key. Default: IP. */
  keyGenerator?: (c: Context) => string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const policyBuckets = new Set<Map<string, Bucket>>();

function normalizeIp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const normalized = trimmed.toLowerCase().startsWith('::ffff:')
    ? trimmed.slice('::ffff:'.length)
    : trimmed;
  return isIP(normalized) ? normalized : undefined;
}

function socketRemoteAddress(c: Context): string | undefined {
  const bindings: unknown = c.env;
  if (!bindings || typeof bindings !== 'object' || !('incoming' in bindings)) return undefined;

  const incoming = bindings.incoming;
  if (!incoming || typeof incoming !== 'object' || !('socket' in incoming)) return undefined;

  const socket = incoming.socket;
  if (!socket || typeof socket !== 'object' || !('remoteAddress' in socket)) return undefined;

  return typeof socket.remoteAddress === 'string' ? socket.remoteAddress : undefined;
}

export function resolveClientIp(
  remoteAddress: string | undefined,
  forwardedFor: string | undefined,
  trustedProxyIps: ReadonlySet<string>,
): string {
  const peerIp = normalizeIp(remoteAddress);
  if (!peerIp) return 'unknown';

  if (!trustedProxyIps.has(peerIp)) return peerIp;

  const forwardedIps = (forwardedFor ?? '')
    .split(',')
    .map(normalizeIp)
    .filter((ip): ip is string => ip !== undefined);

  for (let index = forwardedIps.length - 1; index >= 0; index--) {
    const candidate = forwardedIps[index];
    if (candidate && !trustedProxyIps.has(candidate)) return candidate;
  }

  return peerIp;
}

export function rateLimit(opts: RateLimitOptions) {
  const buckets = new Map<string, Bucket>();
  policyBuckets.add(buckets);
  const trustedProxyIps = new Set(
    (opts.trustedProxyIps ?? []).map(normalizeIp).filter((ip): ip is string => ip !== undefined),
  );

  return async (c: Context, next: Next) => {
    const key =
      opts.keyGenerator?.(c) ??
      resolveClientIp(socketRemoteAddress(c), c.req.header('x-forwarded-for'), trustedProxyIps);
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt < now) {
      const resetAt = now + opts.windowMs;
      buckets.set(key, { count: 1, resetAt });
      c.header('X-RateLimit-Limit', String(opts.max));
      c.header('X-RateLimit-Remaining', String(Math.max(opts.max - 1, 0)));
      c.header('X-RateLimit-Reset', String(Math.floor(resetAt / 1000)));
    } else {
      bucket.count++;
      if (bucket.count > opts.max) {
        const retryAfterSec = Math.ceil((bucket.resetAt - now) / 1000);
        c.header('Retry-After', String(retryAfterSec));
        c.header('X-RateLimit-Limit', String(opts.max));
        c.header('X-RateLimit-Remaining', '0');
        c.header('X-RateLimit-Reset', String(Math.floor(bucket.resetAt / 1000)));
        return c.json({ error: 'rate_limit_exceeded', retryAfterSec }, 429);
      }
      c.header('X-RateLimit-Limit', String(opts.max));
      c.header('X-RateLimit-Remaining', String(Math.max(opts.max - bucket.count, 0)));
      c.header('X-RateLimit-Reset', String(Math.floor(bucket.resetAt / 1000)));
    }

    await next();

    if (opts.skipFailedRequests && c.res.status >= 500) {
      const b = buckets.get(key);
      if (b && b.count > 0) b.count--;
    }
  };
}

/**
 * Garbage collection de buckets vencidos. Corre cada 60s sin bloquear el
 * event loop si la app está parada. `unref()` permite que el proceso termine
 * sin esperar este timer.
 */
export function cleanupExpiredRateLimitBuckets(now = Date.now()): number {
  let removed = 0;
  for (const buckets of policyBuckets) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt < now) {
        buckets.delete(key);
        removed++;
      }
    }
  }
  return removed;
}

const cleanup = setInterval(() => {
  cleanupExpiredRateLimitBuckets();
}, 60_000);
if (typeof cleanup.unref === 'function') cleanup.unref();
