'use client';
import { SUPPORT_WHATSAPP_LABEL, whatsappSupport } from '@/lib/site';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronRight, Circle, LifeBuoy, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect } from 'react';
import { celebrate } from './alive';
import { api } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { usePerm } from './providers';
import { Badge, Button, Card, useToast } from './ui';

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
  if (!data || data.dismissed || data.allRequiredDone) return null;
  const pct = Math.round((data.requiredDone / data.requiredTotal) * 100);
  const next = data.steps.find((s: any) => !s.done && !s.optional);
  return (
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
    </Card>
  );
}
