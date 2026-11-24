import type { NextConfig } from 'next';
import path from 'node:path';

const api = process.env.API_INTERNAL_URL ?? 'http://localhost:3333';

/**
 * Política de conteúdo (CSP): só scripts, estilos e conexões da própria origem; imagens também de links https
 * (fotos de produto informadas por link). Bloqueia scripts de terceiros injetados, envio de dados para outros
 * domínios, <base> e formulários adulterados, plugins e exibição do sistema dentro de sites de terceiros.
 * 'unsafe-inline' em scripts é exigido pelo Next.js sem nonce (melhoria futura: CSP com nonce).
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  'upgrade-insecure-requests',
].join('; ');

const nextConfig: NextConfig = {
  // Não anunciar a tecnologia usada (menos informação para varreduras automáticas).
  poweredByHeader: false,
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
          ...(process.env.NODE_ENV === 'production' ? [{ key: 'Content-Security-Policy', value: CSP }] : []),
          // Câmera (leitor de código de barras) e localização (entregador/vendedor) só para o próprio sistema.
          { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=(), payment=(), usb=(self), serial=(self), bluetooth=(), interest-cohort=()' },
          { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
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
