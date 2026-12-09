import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

// URL de la API desplegada (Render). Si no está definida (dev local), no se aplica el rewrite.
const apiProxyTarget =
  process.env.API_PROXY_TARGET ??
  (process.env.VERCEL ? 'https://proyectointegrador-06gm.onrender.com' : undefined);

const config: NextConfig = {
  reactStrictMode: true,
  experimental: {
    typedRoutes: true,
  },
  // En el monorepo, el web está en apps/web. transpilePackages le dice a Next
  // que también transpile los packages workspace que importamos.
  transpilePackages: ['@impacto/shared', '@impacto/ui'],
  async rewrites() {
    if (!apiProxyTarget) return [];
    return [{ source: '/api/:path*', destination: `${apiProxyTarget}/api/:path*` }];
  },
};

export default withNextIntl(config);
