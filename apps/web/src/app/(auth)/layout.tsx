import Link from 'next/link';
import { AuthShowcase, Conveyor } from '@/components/auth-showcase';
import { Logo } from '@/components/logo';
import { dfFonts } from '@/lib/fonts';


export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className={`grid min-h-screen lg:grid-cols-[1.1fr_1fr] ${dfFonts}`}>
      <AuthShowcase />
      <div className="df-form-side relative flex flex-col items-center justify-center overflow-hidden p-6">
        {/* Ondas nas cores da marca, no rodapé do lado do formulário */}
        <svg className="df-auth-waves" viewBox="0 0 800 220" preserveAspectRatio="none" aria-hidden="true">
          <path d="M-40 120 C 120 70 260 170 420 120 S 700 60 860 110 V 240 H -40 Z" fill="#2563EB" opacity="0.08" />
          <path d="M-40 160 C 140 120 300 200 460 160 S 720 120 860 150 V 240 H -40 Z" fill="#2563EB" opacity="0.12" />
          <circle cx="680" cy="70" r="5" fill="#FACC15" opacity="0.7" />
          <circle cx="110" cy="40" r="3.5" fill="#93C5FD" opacity="0.8" />
        </svg>
        <div className="df-form-in relative w-full max-w-md">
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
