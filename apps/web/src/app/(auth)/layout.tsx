import { Bricolage_Grotesque, JetBrains_Mono, Saira_Stencil_One } from 'next/font/google';
import Link from 'next/link';
import { AuthShowcase, Conveyor } from '@/components/auth-showcase';
import { Logo } from '@/components/logo';

const display = Bricolage_Grotesque({ subsets: ['latin'], weight: ['700'], variable: '--font-df-display', display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-df-mono', display: 'swap' });
const stencil = Saira_Stencil_One({ subsets: ['latin'], weight: '400', variable: '--font-df-stencil', display: 'swap' });

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className={`grid min-h-screen lg:grid-cols-[1.1fr_1fr] ${display.variable} ${mono.variable} ${stencil.variable}`}>
      <AuthShowcase />
      <div className="df-form-side flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-md">
          <div className="mb-6 lg:hidden">
            <Logo />
            <div className="mt-4 overflow-hidden rounded-lg bg-[#0A1630] px-3 pt-2"><Conveyor compact /></div>
          </div>
          {children}
          <p className="mt-8 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted">
            <Link href="/termos" className="hover:text-brand">Termos de Uso</Link>
            <Link href="/privacidade" className="hover:text-brand">Privacidade</Link>
            <Link href="/tratamento-de-dados" className="hover:text-brand">LGPD</Link>
          </p>
        </div>
      </div>
    </main>
  );
}
