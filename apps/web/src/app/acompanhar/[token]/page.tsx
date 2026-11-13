'use client';
import { useQuery } from '@tanstack/react-query';
import { Bike, Check, Clock, MessageCircle, PackageCheck, Phone, Store, XCircle } from 'lucide-react';
import { useParams } from 'next/navigation';
import { Button, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, cn, date, num } from '@/lib/format';
import { waLink } from '@/lib/orders';

/** Acompanhamento público do pedido (link enviado ao cliente). Atualiza sozinho. */
export default function TrackPage() {
  const { token } = useParams<{ token: string }>();
  const { data: t, isLoading, error } = useQuery({ queryKey: ['track', token], queryFn: () => api(`/public/track/${token}`), retry: false, refetchInterval: 15_000, refetchIntervalInBackground: true });
  if (isLoading) return <Spinner label="Carregando seu pedido…" />;
  if (error || !t) return <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6 text-center"><XCircle className="h-12 w-12 text-muted" /><p className="mt-3 font-medium">Pedido não encontrado</p><p className="text-sm text-muted">Confira o link recebido ou fale com a loja.</p></main>;
  const doneIdx = t.cancelled ? -1 : t.steps.findIndex((s: any) => s.status === t.status);
  return (
    <main className="mx-auto min-h-screen max-w-md p-4 pb-10">
      <header className="mb-4 text-center">
        <p className="text-sm text-muted">{t.store.name}</p>
        <h1 className="text-2xl font-bold">Pedido #{t.number}</h1>
        <p className="text-sm text-muted">Olá, {t.customerFirstName}! · feito em {date(t.createdAt, true)}</p>
      </header>

      <section className={cn('rounded-2xl p-4 text-center text-white shadow', t.cancelled ? 'bg-danger' : t.status === 'DELIVERED' ? 'bg-success' : 'bg-brand')}>
        {t.cancelled ? <XCircle className="mx-auto h-10 w-10" /> : t.status === 'OUT_FOR_DELIVERY' ? <Bike className="mx-auto h-10 w-10" /> : t.status === 'DELIVERED' ? <PackageCheck className="mx-auto h-10 w-10" /> : <Clock className="mx-auto h-10 w-10" />}
        <p className="mt-2 text-xl font-semibold">{t.statusLabel}</p>
        {t.etaAt && !['DELIVERED', 'CANCELLED'].includes(t.status) && <p className="text-sm opacity-90">Previsão: por volta das {new Date(t.etaAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</p>}
        {!t.etaAt && t.etaMinutes && t.status === 'NEW' && <p className="text-sm opacity-90">Entrega em cerca de {t.etaMinutes} min após a confirmação</p>}
      </section>

      {!t.cancelled && (
        <ol className="mt-5 space-y-3">
          {t.steps.map((s: any, i: number) => {
            const reached = i <= doneIdx;
            return (
              <li key={s.status} className="flex items-center gap-3">
                <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2', reached ? 'border-success bg-success text-white' : 'border-base text-muted')}>{reached ? <Check className="h-4 w-4" /> : i + 1}</span>
                <span className={cn('flex-1 text-sm', reached ? 'font-medium' : 'text-muted')}>{s.label}</span>
                {s.at && reached && <span className="text-xs text-muted">{new Date(s.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>}
              </li>
            );
          })}
        </ol>
      )}

      <section className="mt-6 rounded-xl border border-base bg-surface p-4 text-sm">
        <p className="mb-2 flex items-center gap-1 font-medium">{t.deliveryType === 'DELIVERY' ? <><Bike className="h-4 w-4" /> Entrega</> : <><Store className="h-4 w-4" /> Retirada na loja</>}</p>
        {t.items.map((i: any, idx: number) => <div key={idx} className="flex justify-between gap-2"><span>{num(i.quantity)} {i.unitCode} {i.description}</span><span>{brl(i.total)}</span></div>)}
        {Number(t.deliveryFee) > 0 && <div className="flex justify-between text-muted"><span>Entrega</span><span>{brl(t.deliveryFee)}</span></div>}
        {Number(t.discount) > 0 && <div className="flex justify-between text-muted"><span>Desconto</span><span>-{brl(t.discount)}</span></div>}
        <div className="mt-2 flex justify-between border-t border-base pt-2 font-semibold"><span>Total</span><span>{brl(t.total)}</span></div>
        <p className="mt-1 text-xs text-muted">Pagamento: {t.payment}{t.changeFor ? ` · troco para ${brl(t.changeFor)}` : ''}</p>
      </section>

      <div className="mt-4 grid gap-2">
        {t.store.whatsapp && <a href={waLink(t.store.whatsapp, `Olá! Sobre o meu pedido #${t.number}…`)} target="_blank" rel="noreferrer"><Button className="w-full bg-green-600 hover:bg-green-700"><MessageCircle className="h-4 w-4" /> Falar com a loja</Button></a>}
        {!t.store.whatsapp && t.store.phone && <a href={`tel:${t.store.phone}`}><Button variant="secondary" className="w-full"><Phone className="h-4 w-4" /> Ligar para a loja</Button></a>}
      </div>
      <p className="mt-6 text-center text-[11px] text-muted">Esta página atualiza sozinha.</p>
    </main>
  );
}
