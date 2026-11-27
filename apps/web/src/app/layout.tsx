import type { Metadata, Viewport } from 'next';
import { Providers } from '@/components/providers';
import '@/lib/fonts';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'DistribuiFlow', template: '%s · DistribuiFlow' },
  description: 'Gestão de depósitos e distribuidoras — PDV, pedidos, entregas, estoque e financeiro.',
  applicationName: 'DistribuiFlow',
  // Verificação do domínio no portfólio da Meta (DistribuiFlow) — código público
  verification: { other: { 'facebook-domain-verification': 'mi9pio5jvuix06vc5ijngp6zi7ihon' } },
  appleWebApp: { capable: true, title: 'DistribuiFlow', statusBarStyle: 'black-translucent' },
  icons: { apple: '/icons/apple-touch-icon.png' },
};

export const viewport: Viewport = { themeColor: '#1E3A8A' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
