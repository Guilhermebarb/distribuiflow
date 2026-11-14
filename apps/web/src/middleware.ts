import { NextRequest, NextResponse } from 'next/server';
import { APP_ORIGIN, isSiteHost, isSitePath } from '@/lib/site';

/**
 * No domínio do site (distribuiflow.tech), só o site e as páginas legais; qualquer tela do sistema
 * (login, cadastro, PDV…) vai para app.distribuiflow.tech — onde ficam os cookies de sessão.
 * "www" vai para o domínio sem www.
 */
export function middleware(req: NextRequest) {
  const host = req.headers.get('host') ?? '';
  if (!isSiteHost(host)) return NextResponse.next();
  const { pathname, search } = req.nextUrl;
  if (host.toLowerCase().startsWith('www.')) return NextResponse.redirect(`https://distribuiflow.tech${pathname}${search}`, 308);
  if (isSitePath(pathname)) return NextResponse.next();
  return NextResponse.redirect(`${APP_ORIGIN}${pathname}${search}`, 308);
}

export const config = {
  // Arquivos estáticos do Next não passam pelo filtro.
  matcher: ['/((?!_next/static|_next/image).*)'],
};
