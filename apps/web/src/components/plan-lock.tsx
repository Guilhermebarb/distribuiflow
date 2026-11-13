'use client';
import { Lock } from 'lucide-react';
import Link from 'next/link';
import { usePerm, usePlanFeature } from './providers';

/** Aviso de recurso fora do plano: o que já existe continua visível; criar algo novo pede o plano certo. */
export function PlanLock({ feature, plan, what }: { feature: string; plan: string; what: string }) {
  const has = usePlanFeature(feature);
  const can = usePerm();
  if (has) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
      <span><Lock className="mr-1 inline h-4 w-4" /><b>{what}</b> faz parte {plan}. Você pode consultar o que já existe, mas não criar novos registros.</span>
      {can('subscription.manage') || can('settings.manage') ? <Link href="/configuracoes?tab=assinatura" className="rounded-lg bg-brand px-3 py-1.5 text-white">Ver planos</Link> : <span className="text-xs text-muted">Fale com o responsável pela assinatura.</span>}
    </div>
  );
}
