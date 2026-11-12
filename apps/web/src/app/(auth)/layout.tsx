import Link from 'next/link';
import { AuthShowcase, Conveyor } from '@/components/auth-showcase';
import { Logo } from '@/components/logo';
import { dfFonts } from '@/lib/fonts';


export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className={`grid min-h-screen lg:grid-cols-[1.1fr_1fr] ${dfFonts}`}>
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
