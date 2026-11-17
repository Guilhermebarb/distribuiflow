'use client';
import { useEffect } from 'react';
import Link from 'next/link';
import { Illustration } from '@/components/illustrations';
import { SUPPORT_WHATSAPP_LABEL, whatsappSupport } from '@/lib/site';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <main className="flex min-h-[70vh] flex-col items-center justify-center gap-3 p-6 text-center">
      <Illustration name="erro" className="h-40 w-56 df-pop" />
      <h1 className="text-2xl font-bold">Ops, algo quebrou por aqui</h1>
      <p className="max-w-md text-muted">Seus dados estão seguros. Tente de novo; se continuar, chame o suporte{error.digest ? ` e informe o código ${error.digest}` : ''}.</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={reset} className="rounded-lg bg-brand px-4 py-2 font-medium text-white hover:bg-brand-dark">Tentar de novo</button>
        <Link href="/" className="rounded-lg border border-base px-4 py-2 font-medium hover:bg-surface-2">Ir para o início</Link>
        <a href={whatsappSupport(`Olá! Deu erro no DistribuiFlow${error.digest ? ` (código ${error.digest})` : ''}.`)} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-base px-4 py-2 font-medium hover:bg-surface-2">WhatsApp {SUPPORT_WHATSAPP_LABEL}</a>
      </div>
    </main>
  );
}
