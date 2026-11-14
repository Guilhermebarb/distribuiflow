'use client';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, CreditCard, ExternalLink, Minus, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { brl, date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { useMe, usePerm } from './providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, ErrorBox, Field, Input, Select, Spinner, StatusBadge, useToast } from './ui';

const INVOICE: Record<string, [string, 'green' | 'yellow' | 'red' | 'gray' | 'blue']> = {
  OPEN: ['Em aberto', 'blue'], OVERDUE: ['Vencida', 'red'], PAID: ['Paga', 'green'], CANCELLED: ['Cancelada', 'gray'], REFUNDED: ['Estornada', 'gray'],
};
const daysUntil = (d: string | Date) => Math.ceil((new Date(d).getTime() - Date.now()) / 86400_000);

/** Configurações › Assinatura (proprietário/administrador). */
export function SubscriptionCard() {
  const { data, error, refetch } = useQuery({ queryKey: ['billing'], queryFn: () => api('/billing') });
  const subscribe = useAction(() => api('/billing/subscribe', { body: {} }), { success: 'Assinatura criada — a fatura já está disponível', invalidate: ['me'], onSuccess: () => refetch() });
  const sync = useAction(() => api('/billing/sync', { body: {} }), { invalidate: ['me'], onSuccess: () => refetch() });
  const [cycleTo, setCycleTo] = useState<'MONTHLY' | 'YEARLY' | null>(null);
  const cycle = useAction(() => api('/billing/cycle', { body: { cycle: cycleTo } }), { success: 'Forma de cobrança alterada', invalidate: ['billing-plans'], onSuccess: () => { setCycleTo(null); refetch(); } });
  if (!data) return <><ErrorBox error={error} /><Spinner /></>;
  const yearly = data.billingCycle === 'YEARLY';
  const next = data.nextInvoice;
  return (
    <div className="space-y-4">
      <Card title={<span className="flex items-center gap-2"><CreditCard className="h-4 w-4" /> Minha assinatura</span>} actions={<StatusBadge status={data.status} />}>
        <div className="grid gap-3 text-sm md:grid-cols-3">
          <div className="rounded-lg bg-surface-2 p-3"><p className="text-xs text-muted">Plano</p><p className="text-base font-semibold">{data.plan?.name ?? 'Nenhum'}</p></div>
          <div className="rounded-lg bg-surface-2 p-3">
            <p className="text-xs text-muted">{yearly ? 'Anuidade (12 meses)' : 'Mensalidade'}</p>
            <p className="text-base font-semibold">{brl(data.chargeValue ?? data.priceMonthly)}</p>
            {yearly && <p className="text-xs text-success">{12 - (data.yearlyMonths ?? 10)} meses grátis</p>}
            {data.founder && data.founder.chargesLeft > 0 && <p className="text-xs text-success">Cliente fundador: {data.founder.pct}% nas próximas {data.founder.chargesLeft} mensalidade(s)</p>}
          </div>
          <div className="rounded-lg bg-surface-2 p-3">
            <p className="text-xs text-muted">{data.trialEndsAt ? 'Avaliação gratuita até' : 'Período atual até'}</p>
            <p className="text-base font-semibold">{date(data.trialEndsAt ?? data.currentPeriodEnd)}</p>
          </div>
        </div>

        {data.noPlan && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><b>Nenhum plano ativo.</b> Escolha um plano abaixo para voltar a lançar dados. Enquanto isso, consulta e exportação continuam liberadas.</p>}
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

        {data.automatic && !data.subscribed && !data.missingDocument && !data.noPlan && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted">{data.trialEndsAt ? 'Quer garantir a continuidade? Você pode ativar a assinatura agora; a primeira cobrança vence no fim da avaliação.' : 'Ative a assinatura para gerar a fatura.'}</p>
            <Button loading={subscribe.isPending} onClick={() => subscribe.mutate(undefined)}>Ativar assinatura</Button>
          </div>
        )}
        {!data.exempt && !data.noPlan && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-base p-3 text-sm">
            <span className="font-medium">Forma de cobrança:</span>
            <span className="inline-flex overflow-hidden rounded-lg border border-base">
              <button className={`px-3 py-1.5 ${!yearly ? 'bg-brand text-white' : ''}`} onClick={() => yearly && setCycleTo('MONTHLY')}>Mensal</button>
              <button className={`px-3 py-1.5 ${yearly ? 'bg-brand text-white' : ''}`} onClick={() => !yearly && setCycleTo('YEARLY')}>Anual — {12 - (data.yearlyMonths ?? 10)} meses grátis</button>
            </span>
          </div>
        )}
        <ErrorBox error={subscribe.error ?? sync.error ?? cycle.error} />
        <p className="mt-4 text-xs text-muted">Cobrança {yearly ? 'anual' : 'mensal'} processada pelo Asaas. Em caso de atraso: aviso por e-mail no 1º dia e suspensão do acesso (somente consulta, sem perda de dados) após 10 dias.</p>
        <ConfirmDialog open={!!cycleTo} title={cycleTo === 'YEARLY' ? 'Passar para o plano anual' : 'Voltar para o mensal'} confirmLabel="Confirmar" loading={cycle.isPending}
          onClose={() => setCycleTo(null)} onConfirm={() => cycle.mutate(undefined)}
          message={<div className="space-y-2 text-sm">
            {cycleTo === 'YEARLY' ? <>
              <p>Você paga <b>{brl(String(Number(data.priceMonthly) * (data.yearlyMonths ?? 10)))}</b> uma vez e usa por 12 meses ({12 - (data.yearlyMonths ?? 10)} meses grátis).</p>
              <p>Vale a partir da próxima cobrança (inclusive a que já está em aberto).</p>
              {data.founder && data.founder.chargesLeft > 0 && <p className="text-warning">O desconto de cliente fundador nas mensalidades restantes deixa de valer (o anual já tem desconto).</p>}
            </> : <>
              <p>A cobrança volta a ser mensal, de <b>{brl(data.priceMonthly)}</b>, a partir da próxima cobrança. O período anual já pago continua valendo até o fim.</p>
            </>}
          </div>} />
      </Card>

      <PlansCompare onChanged={() => refetch()} />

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
  if (!b || (b.exempt && !b.noPlan)) return null;
  const link = can('settings.manage') ? <Link href="/configuracoes?tab=assinatura" className="font-medium underline">Ver assinatura e pagar</Link> : <span>Avise o responsável pela empresa.</span>;
  let text: string | null = null;
  const noPlan = !!b.noPlan;
  let tone = 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-100';
  if (noPlan) {
    text = 'Nenhum plano ativo: o sistema está só para consulta. Escolha um plano para voltar a lançar dados.';
    tone = 'bg-red-100 text-red-900 dark:bg-red-950/60 dark:text-red-100';
  } else if (b.suspendedForBilling) {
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

/** Recursos por plano, na ordem de exibição. */
const FEATURES: [string, string][] = [
  ['sales', 'PDV, frente de caixa e vendas'],
  ['stock', 'Estoque com embalagens, inventário e movimentações'],
  ['purchases', 'Compras, recebimento e fornecedores'],
  ['cash', 'Controle de caixa (abertura, sangria e fechamento)'],
  ['finance_basic', 'Contas a pagar e receber, fluxo de caixa e DRE gerencial'],
  ['price_lists', 'Tabelas de preço por cliente'],
  ['advanced_permissions', 'Permissões personalizadas por usuário'],
  ['extra_reports', 'Relatórios avançados'],
  ['integrations', 'Integrações: Pix e boleto, WhatsApp oficial, iFood, maquininha, régua de cobrança'],
  ['deliveries', 'Entregas e rotas: romaneio, app do entregador e acerto no caixa'],
  ['field_sales', 'Vendedor externo: carteira, visitas, pedido no celular e metas'],
  ['automations', 'Automações: resumo do dia e alerta de estoque mínimo por e-mail'],
];

/** Comparação dos planos com troca pela própria empresa. */
function PlansCompare({ onChanged }: { onChanged: () => void }) {
  const { data } = useQuery({ queryKey: ['billing-plans'], queryFn: () => api('/billing/plans') });
  const [target, setTarget] = useState<any>(null);
  const change = useAction(() => api('/billing/plan', { body: { planCode: target.code } }), {
    success: 'Plano alterado', invalidate: ['me', 'billing-plans'], onSuccess: () => { setTarget(null); onChanged(); },
  });
  if (!data) return null;
  const current = data.plans.find((p: any) => p.current);
  return (
    <Card title="Planos">
      <div className="grid gap-3 md:grid-cols-3">
        {data.plans.map((p: any) => (
          <div key={p.code} className={`flex flex-col rounded-xl border p-4 ${p.current ? 'border-brand ring-1 ring-brand' : 'border-base'}`}>
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold">{p.name}</h3>
              {p.current && <Badge tone="blue">Plano atual</Badge>}
            </div>
            <p className="mt-1"><span className="text-2xl font-bold">{brl(p.priceMonthly)}</span><span className="text-sm text-muted"> /mês</span></p>
            <p className="text-xs text-muted">ou {brl(String(Number(p.priceMonthly) * (data.yearlyMonths ?? 10)))}/ano</p>
            <ul className="mt-3 flex-1 space-y-1.5 text-sm">
              <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />{p.maxUsers == null ? 'Usuários ilimitados' : `Até ${p.maxUsers} usuário${p.maxUsers > 1 ? 's' : ''}`}</li>
              <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />{p.maxUnits == null ? 'Unidades ilimitadas' : `${p.maxUnits} unidade${p.maxUnits > 1 ? 's' : ''} (loja/depósito)`}</li>
              {FEATURES.map(([k, label]) => {
                const has = p.features.includes(k);
                return <li key={k} className={`flex gap-2 ${has ? '' : 'text-muted line-through decoration-transparent opacity-60'}`}>{has ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <Minus className="mt-0.5 h-4 w-4 shrink-0" />}{label}</li>;
              })}
            </ul>
            {!p.current && (
              <div className="mt-4">
                <Button className="w-full" variant={current && Number(p.priceMonthly) > Number(current.priceMonthly) ? 'primary' : 'secondary'} disabled={!p.fitsUsers} onClick={() => setTarget(p)}>
                  {current && Number(p.priceMonthly) > Number(current.priceMonthly) ? 'Fazer upgrade' : 'Mudar para este plano'}
                </Button>
                {!p.fitsUsers && <p className="mt-1 text-xs text-muted">A empresa tem {data.activeUsers} usuários ativos; desative alguns para usar este plano.</p>}
              </div>
            )}
          </div>
        ))}
      </div>
      <ConfirmDialog open={!!target} title={`Mudar para o plano ${target?.name ?? ''}`} confirmLabel="Confirmar troca" loading={change.isPending}
        onClose={() => setTarget(null)} onConfirm={() => change.mutate(undefined)}
        message={target && <div className="space-y-2 text-sm">
          <p>{current ? <>A mensalidade passa de <b>{brl(current.priceMonthly)}</b> para <b>{brl(target.priceMonthly)}</b>.</> : <>A mensalidade será de <b>{brl(target.priceMonthly)}</b>.</>}</p>
          {data.billingCycle === 'YEARLY'
            ? <p>Os recursos do novo plano ficam disponíveis na hora. No plano anual, ao subir de plano é gerada uma cobrança avulsa só com a diferença dos dias que faltam; a próxima anuidade já vem com o novo valor.</p>
            : <p>Os recursos do novo plano ficam disponíveis na hora. O novo valor vale para as faturas ainda não pagas e as próximas; não há cobrança proporcional.</p>}
        </div>} />
      <ErrorBox error={change.error} />
    </Card>
  );
}
