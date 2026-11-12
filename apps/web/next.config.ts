import type { NextConfig } from 'next';
import path from 'node:path';

const api = process.env.API_INTERNAL_URL ?? 'http://localhost:3333';

const nextConfig: NextConfig = {
  // O navegador fala apenas com a própria origem (/api); cookies de sessão ficam same-origin.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
  // Build "standalone" apenas para imagem Docker (NEXT_OUTPUT=standalone); local usa `next start`.
  ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' as const } : {}),
  // Monorepo: rastreia dependências a partir da raiz (pacotes hoisted em /node_modules).
  outputFileTracingRoot: path.join(__dirname, '../../'),
};

export default nextConfig;
