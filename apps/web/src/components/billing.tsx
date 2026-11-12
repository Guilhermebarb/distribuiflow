'use client';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CreditCard, ExternalLink, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { brl, date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { useMe, usePerm } from './providers';
import { Badge, Button, Card, DataTable, ErrorBox, Field, Input, Select, Spinner, StatusBadge, useToast } from './ui';

const INVOICE: Record<string, [string, 'green' | 'yellow' | 'red' | 'gray' | 'blue']> = {
  OPEN: ['Em aberto', 'blue'], OVERDUE: ['Vencida', 'red'], PAID: ['Paga', 'green'], CANCELLED: ['Cancelada', 'gray'], REFUNDED: ['Estornada', 'gray'],
};
const daysUntil = (d: string | Date) => Math.ceil((new Date(d).getTime() - Date.now()) / 86400_000);

/** Configurações › Assinatura (proprietário/administrador). */
export function SubscriptionCard() {
  const { data, error, refetch } = useQuery({ queryKey: ['billing'], queryFn: () => api('/billing') });
  const subscribe = useAction(() => api('/billing/subscribe', { body: {} }), { success: 'Assinatura criada — a fatura já está disponível', invalidate: ['me'], onSuccess: () => refetch() });
  const sync = useAction(() => api('/billing/sync', { body: {} }), { invalidate: ['me'], onSuccess: () => refetch() });
  if (!data) return <><ErrorBox error={error} /><Spinner /></>;
  const next = data.nextInvoice;
  return (
    <div className="space-y-4">
      <Card title={<span className="flex items-center gap-2"><CreditCard className="h-4 w-4" /> Minha assinatura</span>} actions={<StatusBadge status={data.status} />}>
        <div className="grid gap-3 text-sm md:grid-cols-3">
          <div className="rounded-lg bg-surface-2 p-3"><p className="text-xs text-muted">Plano</p><p className="text-base font-semibold">{data.plan.name}</p></div>
          <div className="rounded-lg bg-surface-2 p-3"><p className="text-xs text-muted">Mensalidade</p><p className="text-base font-semibold">{brl(data.priceMonthly)}</p></div>
          <div className="rounded-lg bg-surface-2 p-3">
            <p className="text-xs text-muted">{data.trialEndsAt ? 'Avaliação gratuita até' : 'Período atual até'}</p>
            <p className="text-base font-semibold">{date(data.trialEndsAt ?? data.currentPeriodEnd)}</p>
          </div>
        </div>

        {data.exempt && <p className="mt-3 text-sm text-muted">Esta empresa está isenta de cobrança.</p>}
        {!data.exempt && !data.automatic && <p className="mt-3 text-sm text-muted">A cobrança automática ainda não está ativa. Em caso de dúvida, fale com suporte@distribuiflow.tech.</p>}

        {data.automatic && data.missingDocument && (
          <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            Para emitir a cobrança, informe o <b>CNPJ (ou CPF)</b> da empresa em <Link className="underline" href="/configuracoes?tab=empresa">Configurações › Empresa</Link>.
          </p>
        )}

        {next && (
          <div className={`mt-4 rounded-lg border p-3 ${next.status === 'OVERDUE' ? 'border-danger/50' : 'border-base'}`}>
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <p className="text-sm font-medium">{next.status === 'OVERDUE' ? 'Fatura vencida' : 'Próxima fatura'}: {brl(next.amount)} · vence em {date(next.dueDate)}</p>
                {data.suspendAt && <p className="text-xs text-danger">Pague até {date(data.suspendAt)} para evitar a suspensão do acesso.</p>}
                {data.suspendedForBilling && <p className="text-xs text-danger">Acesso suspenso (somente consulta). O acesso completo volta assim que o pagamento for identificado.</p>}
              </div>
              <span className="ml-auto flex gap-2">
                {next.invoiceUrl && <a href={next.invoiceUrl} target="_blank" rel="noreferrer"><Button><ExternalLink className="h-4 w-4" /> Pagar (Pix, boleto ou cartão)</Button></a>}
                <Button variant="ghost" loading={sync.isPending} onClick={() => sync.mutate(undefined)} title="Já paguei — atualizar"><RefreshCw className="h-4 w-4" /> Já paguei</Button>
              </span>
            </div>
          </div>
        )}

        {data.automatic && !data.subscribed && !data.missingDocument && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted">{data.trialEndsAt ? 'Quer garantir a continuidade? Você pode ativar a assinatura agora; a primeira cobrança vence no fim da avaliação.' : 'Ative a assinatura para gerar a fatura.'}</p>
            <Button loading={subscribe.isPending} onClick={() => subscribe.mutate(undefined)}>Ativar assinatura</Button>
          </div>
        )}
        <ErrorBox error={subscribe.error ?? sync.error} />
        <p className="mt-4 text-xs text-muted">Cobrança mensal processada pelo Asaas. Em caso de atraso: aviso por e-mail no 1º dia e suspensão do acesso (somente consulta, sem perda de dados) após 10 dias.</p>
      </Card>

      <Card title="Faturas">
        <DataTable rows={data.invoices} empty={<p className="text-sm text-muted">Nenhuma fatura ainda.</p>} columns={[
          { key: 'dueDate', label: 'Vencimento', render: (i: any) => date(i.dueDate) },
          { key: 'amount', label: 'Valor', align: 'right', render: (i: any) => brl(i.amount) },
          { key: 'status', label: 'Situação', render: (i: any) => { const [l, t] = INVOICE[i.status] ?? [i.status, 'gray']; return <Badge tone={t}>{l}</Badge>; } },
          { key: 'paidAt', label: 'Pago em', render: (i: any) => (i.paidAt ? date(i.paidAt) : '—') },
          { key: 'a', label: '', align: 'right', render: (i: any) => i.invoiceUrl && <a className="text-brand" href={i.invoiceUrl} target="_blank" rel="noreferrer">{['OPEN', 'OVERDUE'].includes(i.status) ? 'Pagar' : 'Ver fatura'}</a> },
        ]} />
      </Card>
    </div>
  );
}

/** Faixa no topo do sistema: fim da avaliação próximo, atraso ou suspensão. */
export function BillingBanner() {
  const { data: me } = useMe();
  const can = usePerm();
  const b = (me?.activeTenant as any)?.billing;
  if (!b || b.exempt) return null;
  const link = can('settings.manage') ? <Link href="/configuracoes?tab=assinatura" className="font-medium underline">Ver assinatura e pagar</Link> : <span>Avise o responsável pela empresa.</span>;
  let text: string | null = null;
  let tone = 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-100';
  if (b.suspendedForBilling) {
    text = 'Acesso suspenso por falta de pagamento: apenas consulta e exportação. Seus dados estão preservados.';
    tone = 'bg-red-100 text-red-900 dark:bg-red-950/60 dark:text-red-100';
  } else if (b.status === 'PAST_DUE') {
    text = `Mensalidade em atraso.${b.suspendAt ? ` Regularize até ${date(b.suspendAt)} para evitar a suspensão.` : ''}`;
  } else if (b.status === 'TRIALING' && b.trialEndsAt && daysUntil(b.trialEndsAt) <= 3) {
    const d = daysUntil(b.trialEndsAt);
    text = d <= 0 ? 'Sua avaliação gratuita termina hoje.' : `Sua avaliação gratuita termina em ${d} dia${d > 1 ? 's' : ''}.`;
    tone = 'bg-blue-100 text-blue-900 dark:bg-blue-950/60 dark:text-blue-100';
  }
  if (!text) return null;
  return (
    <div className={`no-print flex flex-wrap items-center gap-2 px-4 py-2 text-sm ${tone}`} role="status">
      <AlertTriangle className="h-4 w-4 shrink-0" /> <span>{text}</span> {link}
    </div>
  );
}

/** Painel da plataforma › Integrações › Asaas da plataforma (cobrança das mensalidades). */
export function PlatformAsaasCard() {
  const toast = useToast();
  const { data, refetch } = useQuery({ queryKey: ['p-asaas'], queryFn: () => api('/platform/settings/asaas') });
  const [env, setEnv] = useState<'SANDBOX' | 'PRODUCTION'>('PRODUCTION');
  const [key, setKey] = useState('');
  const save = useAction(() => api('/platform/settings/asaas', { method: 'PUT', body: { environment: env, apiKey: key } }), { success: 'Asaas da plataforma conectado', onSuccess: () => { setKey(''); refetch(); } });
  const remove = useAction(() => api('/platform/settings/asaas', { method: 'DELETE' }), { success: 'Desconectado', onSuccess: () => refetch() });
  const run = useAction(() => api('/platform/billing/run', { body: {} }), { invalidate: ['p-tenants', 'p-metrics'], onSuccess: (r: any) => { toast.success(`Rotina executada: ${r.subscriptionsCreated} assinatura(s) criada(s), ${r.reminders} aviso(s), ${r.suspended} suspensão(ões)${r.errors ? `, ${r.errors} erro(s)` : ''}.`); refetch(); } });
  const copy = (v: string) => { navigator.clipboard?.writeText(v); toast.success('Copiado'); };
  if (!data) return null;
  return (
    <Card title="Asaas — cobrança das mensalidades" actions={data.configured ? <Badge tone={data.environment === 'PRODUCTION' ? 'green' : 'yellow'}>{data.environment === 'PRODUCTION' ? 'Produção' : 'Testes'}</Badge> : <Badge tone="yellow">Não conectado</Badge>}>
      <p className="mb-3 text-sm text-muted">Conta Asaas do DistribuiFlow. No fim da avaliação, cada empresa recebe uma assinatura mensal (Pix, boleto ou cartão); pagamentos baixam as faturas sozinhos; atraso gera aviso no 1º dia e suspensão aos {data.suspendAfterDays ?? 10} dias. Empresas de demonstração e isentas não são cobradas.</p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Ambiente"><Select value={env} onChange={(e) => setEnv(e.target.value as any)}><option value="PRODUCTION">Produção</option><option value="SANDBOX">Testes (sandbox)</option></Select></Field>
        <Field label={data.configured ? 'Trocar chave de API' : 'Chave de API'}><Input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} className="w-80" /></Field>
        <Button loading={save.isPending} disabled={key.trim().length < 20} onClick={() => save.mutate(undefined)}>Validar e salvar</Button>
        {data.configured && <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>Desconectar</Button>}
      </div>
      <ErrorBox error={save.error} />
      {data.configured && (
        <div className="mt-4 space-y-3 border-t border-base pt-3 text-sm">
          <p className="font-medium">Webhook (cadastre no Asaas como um webhook <b>separado</b> do das empresas: Cobranças, v3, sequencial)</p>
          <div className="grid gap-2 md:grid-cols-2">
            <div className="flex gap-2"><Input readOnly value={data.webhookUrl} className="font-mono text-xs" /><Button variant="secondary" onClick={() => copy(data.webhookUrl)}>Copiar</Button></div>
            <div className="flex gap-2"><Input readOnly value={data.webhookToken} className="font-mono text-xs" /><Button variant="secondary" onClick={() => copy(data.webhookToken)}>Copiar token</Button></div>
          </div>
          <p className="text-muted">Assinaturas ativas no Asaas: <b>{data.subscribed}</b> · em atraso: <b>{data.pastDue}</b> · suspensas por falta de pagamento: <b>{data.suspended}</b></p>
          <p className="text-xs text-muted">A rotina roda sozinha a cada hora. Use o botão para executá-la agora.</p>
          <Button variant="secondary" loading={run.isPending} onClick={() => run.mutate(undefined)}>Executar rotina agora</Button>
        </div>
      )}
    </Card>
  );
}
