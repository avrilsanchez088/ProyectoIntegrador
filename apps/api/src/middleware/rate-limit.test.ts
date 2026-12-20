import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupExpiredRateLimitBuckets, rateLimit, resolveClientIp } from './rate-limit.js';

type TestBindings = {
  incoming: {
    socket: {
      remoteAddress: string;
    };
  };
};

function createApp(
  globalMax: number,
  authMax = globalMax,
  trustedProxyIps: readonly string[] = [],
) {
  const app = new Hono<{ Bindings: TestBindings }>();
  app.use('*', rateLimit({ windowMs: 1_000, max: globalMax, trustedProxyIps }));
  app.use('/api/auth/*', rateLimit({ windowMs: 1_000, max: authMax, trustedProxyIps }));
  app.get('*', (c) => c.text('ok'));
  return app;
}

function request(
  app: ReturnType<typeof createApp>,
  path: string,
  remoteAddress = '203.0.113.10',
  forwardedFor?: string,
) {
  const headers = forwardedFor ? { 'x-forwarded-for': forwardedFor } : undefined;
  return app.fetch(new Request(`http://localhost${path}`, { headers }), {
    incoming: { socket: { remoteAddress } },
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('rateLimit', () => {
  it('keeps global and auth policies in separate buckets', async () => {
    const app = createApp(100, 2);

    expect((await request(app, '/api/auth/test')).status).toBe(200);
    for (let index = 0; index < 8; index++) {
      expect((await request(app, '/api/other')).status).toBe(200);
    }

    expect((await request(app, '/api/auth/test')).status).toBe(200);
    expect((await request(app, '/api/auth/test')).status).toBe(429);
  });

  it('enforces the configured limit and resets it after the window', async () => {
    vi.useFakeTimers();
    const app = createApp(2);

    const firstResponse = await request(app, '/api/test');
    expect(firstResponse.status).toBe(200);
    expect(firstResponse.headers.get('x-ratelimit-limit')).toBe('2');
    expect(firstResponse.headers.get('x-ratelimit-remaining')).toBe('1');
    expect(firstResponse.headers.get('x-ratelimit-reset')).toBeTruthy();

    expect((await request(app, '/api/test')).status).toBe(200);
    expect((await request(app, '/api/test')).status).toBe(429);

    await vi.advanceTimersByTimeAsync(1_001);
    expect((await request(app, '/api/test')).status).toBe(200);
  });

  it('continues cleaning a policy after its empty bucket receives new requests', async () => {
    vi.useFakeTimers();
    cleanupExpiredRateLimitBuckets(Date.now() + 60_000);
    const app = createApp(10);

    expect((await request(app, '/api/test')).status).toBe(200);

    await vi.advanceTimersByTimeAsync(1_001);
    cleanupExpiredRateLimitBuckets();
    expect((await request(app, '/api/test')).status).toBe(200);

    await vi.advanceTimersByTimeAsync(1_001);
    expect(cleanupExpiredRateLimitBuckets()).toBe(1);
  });

  it('uses the socket IP by default and ignores forwarding from an untrusted peer', async () => {
    const app = createApp(1);

    expect((await request(app, '/api/test', '203.0.113.10', '198.51.100.20')).status).toBe(200);
    expect((await request(app, '/api/test', '203.0.113.10', '198.51.100.21')).status).toBe(429);
    expect((await request(app, '/api/test', '203.0.113.11')).status).toBe(200);
  });

  it('resolves forwarding headers only through trusted proxies', () => {
    expect(resolveClientIp('203.0.113.10', '198.51.100.20', new Set())).toBe('203.0.113.10');

    expect(
      resolveClientIp('127.0.0.1', '198.51.100.20, 10.0.0.2', new Set(['127.0.0.1', '10.0.0.2'])),
    ).toBe('198.51.100.20');
  });
});
