/**
 * Dois endereços, um só app:
 *  - distribuiflow.tech (e www): site de apresentação + páginas legais;
 *  - app.distribuiflow.tech: o sistema.
 * Em desenvolvimento (localhost) tudo funciona no mesmo endereço.
 */
export const SITE_HOSTS = ['distribuiflow.tech', 'www.distribuiflow.tech'];
export const APP_ORIGIN = 'https://app.distribuiflow.tech';

const bare = (host: string) => host.toLowerCase().split(':')[0];
export const isSiteHost = (host: string) => SITE_HOSTS.includes(bare(host));
export const isAppHost = (host: string) => bare(host).startsWith('app.');
/** Links do site para o sistema: absolutos no domínio público; relativos no desenvolvimento. */
export const appUrlFor = (host: string) => (isSiteHost(host) ? APP_ORIGIN : '');

/** Caminhos que o domínio do site atende; o resto vai para o sistema. */
export function isSitePath(path: string) {
  return (
    path === '/' ||
    ['/termos', '/privacidade', '/tratamento-de-dados', '/desenvolvedores', '/whatsapp', '/sistema-para-adega', '/sistema-para-deposito-de-bebidas', '/sistema-para-distribuidora-de-bebidas', '/sistema-para-disk-gas', '/sistema-para-distribuidora-de-agua', '/api/public/site-event', '/robots.txt', '/sitemap.xml', '/icon.svg', '/favicon.ico', '/manifest.webmanifest'].includes(path) ||
    path.startsWith('/_next/') || path.startsWith('/marca/') || path.startsWith('/icons/') || path.startsWith('/site/')
  );
}

/** Suporte do DistribuiFlow pelo WhatsApp (conversa comum no celular; não é a integração oficial da Meta). */
export const SUPPORT_WHATSAPP = '5561993652073';
export const SUPPORT_WHATSAPP_LABEL = '(61) 99365-2073';
export const whatsappSupport = (message = 'Olá! Preciso de ajuda com o DistribuiFlow.') =>
  `https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(message)}`;

/** Página pública de status (Atlassian Statuspage): serviços, incidentes e inscrição para avisos. Fica fora do nosso servidor. */
export const STATUS_PAGE_URL = 'https://distribuiflow.statuspage.io';
/** Medição automática de disponibilidade (UptimeRobot, verificação a cada 5 min). */
export const UPTIME_PAGE_URL = 'https://stats.uptimerobot.com/oJUq66OU2c';
/** Avaliação no Perfil da Empresa no Google. Trocar pelo link curto de "Solicitar avaliações" (g.page/r/.../review) quando disponível. */
export const GOOGLE_REVIEW_URL = 'https://g.page/r/CcUNJyFosPf4ECE/review';
