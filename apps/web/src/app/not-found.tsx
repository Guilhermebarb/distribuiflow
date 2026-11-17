import Link from 'next/link';
import { Illustration } from '@/components/illustrations';
import { SUPPORT_WHATSAPP_LABEL, whatsappSupport } from '@/lib/site';

export const metadata = { title: 'Página não encontrada' };

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
      <Illustration name="tampinha" className="h-40 w-56 df-pop" />
      <h1 className="text-2xl font-bold">Essa página saiu para entrega e não voltou</h1>
      <p className="max-w-md text-muted">O endereço pode estar errado ou a página mudou de lugar. Volte ao início ou fale com a gente.</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <Link href="/" className="rounded-lg bg-brand px-4 py-2 font-medium text-white hover:bg-brand-dark">Voltar ao início</Link>
        <a href={whatsappSupport('Olá! Caí numa página que não existe no DistribuiFlow.')} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-base px-4 py-2 font-medium hover:bg-surface-2">WhatsApp {SUPPORT_WHATSAPP_LABEL}</a>
      </div>
    </main>
  );
}
