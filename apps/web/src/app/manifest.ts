import type { MetadataRoute } from 'next';

/** Aplicativo instalável (PWA): ícone na área de trabalho/celular e janela própria. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'DistribuiFlow',
    short_name: 'DistribuiFlow',
    description: 'Gestão de depósitos e distribuidoras: PDV, pedidos, entregas, estoque e financeiro.',
    start_url: '/boas-vindas',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#0B1B3A',
    theme_color: '#1E3A8A',
    lang: 'pt-BR',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Frente de caixa (PDV)', short_name: 'PDV', url: '/pdv', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
      { name: 'Central de pedidos', short_name: 'Pedidos', url: '/pedidos', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
      { name: 'Minhas entregas', short_name: 'Entregas', url: '/entregador', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
      { name: 'Minha carteira (vendedor)', short_name: 'Vendedor', url: '/vendedor', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
    ],
  };
}
