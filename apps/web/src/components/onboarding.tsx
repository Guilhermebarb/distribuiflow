'use client';
import { SUPPORT_WHATSAPP_LABEL, whatsappSupport } from '@/lib/site';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronRight, Circle, FlaskConical, LifeBuoy, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { celebrate } from './alive';
import { api } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { usePerm } from './providers';
import { Badge, Button, Card, ConfirmDialog, useToast } from './ui';

/** Painel › "Primeiros passos": some quando tudo obrigatório foi feito ou quando a empresa esconde. */
export function OnboardingCard() {
  const can = usePerm();
  const { data, refetch } = useQuery({ queryKey: ['onboarding'], queryFn: () => api('/onboarding') });
  const dismiss = useAction(() => api('/onboarding/dismiss', { body: { dismissed: true } }), { onSuccess: () => refetch() });
  const toast = useToast();
  // Comemora quando a empresa conclui os Primeiros passos (só se este navegador viu a lista incompleta antes).
  useEffect(() => {
    if (!data || data.dismissed) return;
    try {
      if (!data.allRequiredDone) { localStorage.setItem('df-onb-pendente', '1'); return; }
      if (localStorage.getItem('df-onb-pendente')) {
        localStorage.removeItem('df-onb-pendente');
        celebrate();
        toast.success('Tudo pronto! Você concluiu os primeiros passos. Boas vendas! 🎉');
      }
    } catch { /* sem armazenamento local: sem comemoração */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.allRequiredDone, data?.dismissed]);
  if (!data || data.dismissed || data.allRequiredDone) return <SampleDataBanner />;
  const pct = Math.round((data.requiredDone / data.requiredTotal) * 100);
  const next = data.steps.find((s: any) => !s.done && !s.optional);
  return (
    <>
    <SampleDataBanner />
    <Card className="mb-4" title={<span className="flex items-center gap-2">Primeiros passos <Badge tone="blue">{data.requiredDone} de {data.requiredTotal}</Badge></span>}
      actions={can('settings.manage') && <Button size="sm" variant="ghost" onClick={() => dismiss.mutate(undefined)} title="Esconder"><X className="h-4 w-4" /> Esconder</Button>}>
      <div className="mb-4 h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-brand transition-all duration-700 ease-out" style={{ width: `${pct}%` }} />
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        {data.steps.map((s: any) => (
          <Link key={s.key} href={s.href} className={`group flex items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-surface-2 ${s.key === next?.key ? 'border-brand df-next' : 'border-base'}`}>
            {s.done ? <CheckCircle2 className="df-tick mt-0.5 h-5 w-5 shrink-0 text-success" /> : <Circle className="mt-0.5 h-5 w-5 shrink-0 text-muted" />}
            <div className="min-w-0 flex-1">
              <p className={`text-sm font-medium ${s.done ? 'text-muted line-through' : ''}`}>{s.title}{s.optional && <span className="ml-1 text-xs font-normal text-muted">(opcional)</span>}</p>
              {!s.done && <p className="text-xs text-muted">{s.hint}</p>}
            </div>
            {!s.done && <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted group-hover:text-brand" />}
          </Link>
        ))}
      </div>
      <p className="mt-3 flex items-center gap-2 text-xs text-muted"><LifeBuoy className="h-4 w-4" /> Dúvidas? Veja a <Link href="/ajuda" className="text-brand">central de ajuda</Link> ou chame o suporte no <a href={whatsappSupport()} target="_blank" rel="noreferrer" className="text-brand">WhatsApp {SUPPORT_WHATSAPP_LABEL}</a>.</p>
      {can('settings.manage') && <SampleDataOffer />}
    </Card>
    </>
  );
}

const SAMPLE_INVALIDATE = ['onboarding', 'sample-data', 'products', 'orders', 'customers'];

/** Convite para experimentar com dados de exemplo (só enquanto os primeiros passos não foram concluídos). */
function SampleDataOffer() {
  const { data } = useQuery({ queryKey: ['sample-data'], queryFn: () => api('/onboarding/sample-data') });
  const load = useAction(() => api('/onboarding/sample-data', { method: 'POST' }), { success: 'Exemplos carregados: veja Produtos, PDV e a Central de pedidos.', invalidate: SAMPLE_INVALIDATE });
  if (!data || data.loaded) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-base p-3">
      <p className="flex items-center gap-2 text-sm"><FlaskConical className="h-4 w-4 text-brand" /> Quer só experimentar antes? Carregue produtos, clientes e pedidos de exemplo. Depois é só remover.</p>
      <Button size="sm" variant="secondary" loading={load.isPending} onClick={() => load.mutate(undefined)}>Carregar exemplos</Button>
    </div>
  );
}

/** Aviso fixo enquanto houver dados de exemplo, com o botão para remover. */
export function SampleDataBanner() {
  const can = usePerm();
  const [confirm, setConfirm] = useState(false);
  const { data } = useQuery({ queryKey: ['sample-data'], queryFn: () => api('/onboarding/sample-data') });
  const remove = useAction(() => api('/onboarding/sample-data', { method: 'DELETE' }), { success: 'Exemplos removidos.', invalidate: SAMPLE_INVALIDATE, onSuccess: () => setConfirm(false) });
  if (!data?.loaded) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200">
      <p className="flex items-center gap-2"><FlaskConical className="h-4 w-4" /> Há dados de exemplo no sistema (marcados com [Exemplo]). Use à vontade para testar.</p>
      {can('settings.manage') && <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" /> Remover exemplos</Button>}
      <ConfirmDialog open={confirm} title="Remover dados de exemplo?" confirmLabel="Remover" loading={remove.isPending}
        message="Os pedidos de exemplo em aberto serão cancelados, o estoque de exemplo zerado e os produtos e clientes de exemplo desativados. Seus cadastros de verdade não são tocados."
        onConfirm={() => remove.mutate(undefined)} onClose={() => setConfirm(false)} />
    </div>
  );
}
