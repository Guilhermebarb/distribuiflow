'use client';
import { useQuery } from '@tanstack/react-query';
import { Lock, Mail, Send } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { Badge, Button, Card, ErrorBox, Field, Input, Select, Spinner, useToast } from './ui';

/** Configurações › Automações: resumo do dia e alerta de estoque mínimo por e-mail. */
export function AutomationsCard() {
  const toast = useToast();
  const { data, error, refetch } = useQuery({ queryKey: ['automations'], queryFn: () => api('/automations') });
  const [f, setF] = useState<any>(null);
  const [extra, setExtra] = useState('');
  useEffect(() => { if (data && !f) { setF({ dailySummary: data.dailySummary, lowStock: data.lowStock }); setExtra((data.extraEmails ?? []).join(', ')); } }, [data, f]);
  const save = useAction(() => api('/automations', { method: 'PUT', body: { ...f, extraEmails: extra.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean) } }), { success: 'Automações salvas', onSuccess: () => refetch() });
  const test = useAction(() => api('/automations/test', { body: {} }), { onSuccess: (r: any) => toast.success(`E-mail de teste enviado para ${r.sentTo} pessoa(s)`) });
  if (!data || !f) return <><ErrorBox error={error} /><Spinner /></>;
  const locked = !data.available;
  return (
    <Card title={<span className="flex items-center gap-2"><Mail className="h-4 w-4" /> Automações por e-mail</span>} actions={locked ? <Badge tone="yellow"><Lock className="mr-1 inline h-3 w-3" />Plano Business</Badge> : null}>
      {locked && <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Disponível no plano Business. <Link className="underline" href="/configuracoes?tab=assinatura">Ver planos</Link></p>}
      <div className={`space-y-4 ${locked ? 'pointer-events-none opacity-60' : ''}`}>
        <label className="flex items-start gap-3 rounded-lg border border-base p-3">
          <input type="checkbox" className="mt-1" checked={f.dailySummary.enabled} onChange={(e) => setF({ ...f, dailySummary: { ...f.dailySummary, enabled: e.target.checked } })} />
          <span className="flex-1 text-sm"><b>Resumo do dia</b><br /><span className="text-muted">Vendas de ontem (total, ticket médio, por forma de pagamento), pedidos, diferenças de caixa, contas a receber vencidas e a pagar hoje.</span></span>
        </label>
        <label className="flex items-start gap-3 rounded-lg border border-base p-3">
          <input type="checkbox" className="mt-1" checked={f.lowStock.enabled} onChange={(e) => setF({ ...f, lowStock: { enabled: e.target.checked } })} />
          <span className="flex-1 text-sm"><b>Alerta de estoque mínimo</b><br /><span className="text-muted">Lista os produtos abaixo do estoque mínimo. Se estiver sozinho, só chega quando houver produto abaixo.</span></span>
        </label>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Horário de envio"><Select value={String(f.dailySummary.hour)} onChange={(e) => setF({ ...f, dailySummary: { ...f.dailySummary, hour: Number(e.target.value) } })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</Select></Field>
          <Field label="E-mails extras" hint="Até 5, separados por vírgula" className="md:col-span-2"><Input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="gerente@empresa.com.br" /></Field>
        </div>
        <p className="text-xs text-muted">Recebem: {data.recipients.join(', ') || '—'} (proprietários e administradores, mais os extras).{data.lastSentOn ? ` Último envio: ${data.lastSentOn.split('-').reverse().join('/')}.` : ''}</p>
        <div className="flex flex-wrap gap-2">
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>
          <Button variant="secondary" loading={test.isPending} onClick={() => test.mutate(undefined)}><Send className="h-4 w-4" /> Enviar teste agora</Button>
        </div>
        <ErrorBox error={save.error ?? test.error} />
      </div>
    </Card>
  );
}
