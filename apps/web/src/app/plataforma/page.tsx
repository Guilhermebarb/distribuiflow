'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Building2, LogOut, Mail, Plug, Smile, Tags } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { EmailSettingsCard } from '@/components/email-settings';
import { PlatformAsaasCard } from '@/components/billing';
import { HealthPanel, NpsPanel } from '@/components/health';
import { ApiAccessPlatformCard, CosmosPlatformCard, FocusPlatformCard } from '@/components/integrations';
import { IfoodPlatformCard, MercadoPagoPlatformCard } from '@/components/channels';
import { Logo } from '@/components/logo';
import { useMe } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Field, Input, Modal, Select, Spinner, Stat, StatusBadge } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, cn, date, maskCpfCnpj, parseDecimal } from '@/lib/format';

import { useAction } from '@/lib/hooks';

const TABS = [
  { key: 'empresas', label: 'Empresas', icon: Building2 },
  { key: 'planos', label: 'Planos', icon: Tags },
  { key: 'email', label: 'E-mail do sistema', icon: Mail },
  { key: 'integracoes', label: 'Integrações', icon: Plug },
  { key: 'saude', label: 'Saúde', icon: Activity },
  { key: 'satisfacao', label: 'Satisfação', icon: Smile },
] as const;
type Tab = (typeof TABS)[number]['key'];

export default function PlatformPage() {
  const { data: me, isLoading } = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const metrics = useQuery({ queryKey: ['p-metrics'], queryFn: () => api('/platform/metrics'), enabled: !!me?.user.isPlatformAdmin });
  const tenants = useQuery({ queryKey: ['p-tenants'], queryFn: () => api('/platform/tenants'), enabled: !!me?.user.isPlatformAdmin });
  const activity = useQuery({ queryKey: ['p-activity'], queryFn: () => api('/platform/tenants/activity'), enabled: !!me?.user.isPlatformAdmin });
  const usage = new Map<string, any>((activity.data ?? []).map((a: any) => [a.tenantId, a]));
  const attention = activity.data ? activity.data.filter((a: any) => a.health === 'IDLE' || a.health === 'STUCK').length : null;
  const plans = useQuery({ queryKey: ['p-plans'], queryFn: () => api('/platform/plans'), enabled: !!me?.user.isPlatformAdmin });
  const [action, setAction] = useState<{ tenant: any; status: string } | null>(null);
  const [planFor, setPlanFor] = useState<any>(null);
  const [planCode, setPlanCode] = useState('');
  const [editPlan, setEditPlan] = useState<any>(null);
  const [tab, setTab] = useState<Tab>('empresas');
  useEffect(() => {
    const h = window.location.hash.slice(1);
    if (TABS.some((t) => t.key === h)) setTab(h as Tab);
  }, []);
  const go = (t: Tab) => { setTab(t); history.replaceState(null, '', `#${t}`); };
  const inv = ['p-metrics', 'p-tenants', 'p-plans', 'p-activity'];
  const setStatus = useAction((reason: string) => api(`/platform/tenants/${action!.tenant.id}/status`, { method: 'PATCH', body: { status: action!.status, reason } }), { success: 'Status atualizado', invalidate: inv, onSuccess: () => setAction(null) });
  const exempt = useAction((v: { id: string; exempt: boolean }) => api(`/platform/tenants/${v.id}/billing-exempt`, { method: 'PATCH', body: { exempt: v.exempt } }), { success: 'Cobrança atualizada', invalidate: inv });
  const founder = useAction((v: { id: string; enabled: boolean }) => api(`/platform/tenants/${v.id}/founder`, { method: 'PATCH', body: { enabled: v.enabled } }), { success: 'Oferta de fundador atualizada', invalidate: inv });
  const changePlan = useAction((reason: string) => api(`/platform/tenants/${planFor.id}/plan`, { method: 'PATCH', body: { planCode, reason } }), { success: 'Plano alterado', invalidate: inv, onSuccess: () => setPlanFor(null) });
  const savePlan = useAction(() => api(`/platform/plans/${editPlan.code}`, { method: 'PUT', body: { name: editPlan.name, priceMonthly: parseDecimal(String(editPlan.priceMonthly)), maxUsers: editPlan.maxUsers ? Number(editPlan.maxUsers) : null, maxUnits: editPlan.maxUnits ? Number(editPlan.maxUnits) : null, active: !!editPlan.active, features: String(editPlan.featuresText).split(',').map((s: string) => s.trim()).filter(Boolean) } }), { success: 'Plano salvo', invalidate: inv, onSuccess: () => setEditPlan(null) });

  if (isLoading) return <Spinner />;
  if (!me?.user.isPlatformAdmin) return <div className="p-10 text-center"><p>Acesso exclusivo da administração da plataforma.</p><Link href="/login" className="text-brand">Voltar</Link></div>;

  return (
    <div className="min-h-screen">
      <header className="flex h-14 items-center justify-between border-b border-base bg-surface px-5">
        <span className="flex items-center gap-3"><Logo /> <span className="rounded bg-brand-dark px-2 py-0.5 text-xs font-medium text-white">Plataforma</span></span>
        <div className="flex items-center gap-2">
          {me.activeTenant && <Link href="/boas-vindas"><Button size="sm" variant="secondary">Ambiente da empresa</Button></Link>}
          <Button size="sm" variant="ghost" onClick={async () => { await api('/auth/logout', { body: {} }); qc.clear(); router.push('/login'); }}><LogOut className="h-4 w-4" /> Sair</Button>
        </div>
      </header>
      <main className="space-y-4 p-5">
        <p className="text-sm text-muted">Painel separado do ambiente das distribuidoras. Exibe somente dados cadastrais e comerciais — dados operacionais das empresas não são acessíveis aqui. Todas as ações são auditadas.</p>
        <nav className="flex gap-1 overflow-x-auto border-b border-base" role="tablist">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button key={key} role="tab" aria-selected={tab === key} onClick={() => go(key)}
              className={cn('flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2 text-sm', tab === key ? 'border-brand font-medium text-brand' : 'border-transparent text-muted hover:text-current')}>
              <Icon className="h-4 w-4" /> {label}
            </button>
          ))}
        </nav>
        {tab === 'empresas' && metrics.data && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-7">
            <Stat label="MRR (pagantes)" value={brl(metrics.data.mrr)} tone="success" />
            <Stat label="MRR potencial" value={brl(metrics.data.potentialMrr)} hint="inclui avaliações" />
            <Stat label="Empresas ativas" value={metrics.data.tenantsActive} hint={`${metrics.data.tenantsTotal} no total`} />
            <Stat label="Em avaliação" value={metrics.data.tenantsTrial} />
            <Stat label="Suspensas" value={metrics.data.tenantsSuspended} tone={metrics.data.tenantsSuspended ? 'warning' : undefined} />
            <Stat label="Precisam de atenção" value={attention ?? '—'} hint={activity.isError ? <button className="underline" onClick={() => activity.refetch()}>Não carregou. Tentar de novo</button> : 'paradas ou travadas no começo'} tone={attention ? 'warning' : undefined} />
            <Stat label="Faturas vencidas" value={metrics.data.overdueInvoices} hint={brl(metrics.data.overdueAmount)} tone={metrics.data.overdueInvoices ? 'danger' : undefined} />
          </div>
        )}
        {tab === 'empresas' && <Card title="Empresas">
          {tenants.isLoading ? <Spinner /> : <DataTable rows={tenants.data ?? []} columns={[
            { key: 'name', label: 'Empresa', render: (t: any) => <div><p>{t.company?.legalName ?? t.name}{t.isDemo && <span className="ml-1 text-xs text-warning">[DEMO]</span>}</p><p className="text-xs text-muted">{t.company?.document ? maskCpfCnpj(t.company.document) : ''} {t.company?.city ? `· ${t.company.city}/${t.company.state ?? ''}` : ''}</p></div> },
            { key: 'plan', label: 'Plano', render: (t: any) => t.subscription?.plan?.name ?? <span className="text-warning">Sem plano</span> }, { key: 'price', label: 'Mensalidade', align: 'right', render: (t: any) => brl(t.subscription?.priceMonthly) },
            { key: 'sub', label: 'Assinatura', render: (t: any) => <div className="flex flex-wrap gap-1"><StatusBadge status={t.subscription?.status} />{t.subscription?.billingExempt && <span className="text-xs text-muted">isenta</span>}{t.subscription?.billingCycle === 'YEARLY' && <span className="text-xs text-muted">anual</span>}{t.subscription?.founderGrantedAt && <span className="text-xs text-success">fundador{t.subscription.founderChargesLeft > 0 ? ` (${t.subscription.founderChargesLeft} c/ desconto)` : ''}</span>}{t.subscription?.providerSubscriptionId && <span className="text-xs text-muted">Asaas</span>}</div> }, { key: 'status', label: 'Acesso', render: (t: any) => <StatusBadge status={t.status} /> },
            { key: 'usage', label: 'Uso', render: (t: any) => <UsageCell a={usage.get(t.id)} /> },
            { key: 'users', label: 'Usuários', align: 'right', render: (t: any) => t._count.memberships }, { key: 'createdAt', label: 'Desde', render: (t: any) => date(t.createdAt) },
            { key: 'a', label: '', align: 'right', render: (t: any) => (
              <div className="flex justify-end gap-1">
                <Button size="sm" variant="ghost" onClick={() => { setPlanFor(t); setPlanCode(t.subscription?.plan?.code ?? 'none'); }}>Plano</Button>
                {!t.isDemo && <Button size="sm" variant="ghost" onClick={() => exempt.mutate({ id: t.id, exempt: !t.subscription?.billingExempt })}>{t.subscription?.billingExempt ? 'Cobrar' : 'Isentar'}</Button>}
                {!t.isDemo && <Button size="sm" variant="ghost" loading={founder.isPending && founder.variables?.id === t.id} onClick={() => founder.mutate({ id: t.id, enabled: !t.subscription?.founderGrantedAt })}>{t.subscription?.founderGrantedAt ? 'Tirar fundador' : 'Fundador (50%)'}</Button>}
                {t.status === 'ACTIVE' ? <Button size="sm" variant="ghost" onClick={() => setAction({ tenant: t, status: 'SUSPENDED' })}>Suspender</Button> : <Button size="sm" variant="ghost" onClick={() => setAction({ tenant: t, status: 'ACTIVE' })}>Reativar</Button>}
              </div>
            ) },
          ]} />}
        </Card>}
        {tab === 'email' && <EmailSettingsCard />}
        {tab === 'saude' && <HealthPanel />}
        {tab === 'satisfacao' && <NpsPanel />}
        {tab === 'integracoes' && <div className="space-y-4"><PlatformAsaasCard /><ApiAccessPlatformCard /><FocusPlatformCard /><CosmosPlatformCard /><MercadoPagoPlatformCard /><IfoodPlatformCard /></div>}
        {tab === 'planos' && <Card title="Planos comerciais (valores editáveis)">
          <DataTable rows={plans.data ?? []} columns={[
            { key: 'name', label: 'Plano' }, { key: 'priceMonthly', label: 'Preço/mês', align: 'right', render: (p: any) => brl(p.priceMonthly) },
            { key: 'maxUsers', label: 'Usuários', align: 'right', render: (p: any) => p.maxUsers ?? 'ilimitado' }, { key: 'features', label: 'Recursos', render: (p: any) => <span className="text-xs">{p.features.map((f: any) => f.featureKey).join(', ')}</span> },
            { key: 'active', label: '', render: (p: any) => <StatusBadge status={p.active ? 'ACTIVE' : 'INACTIVE'} /> },
            { key: 'a', label: '', align: 'right', render: (p: any) => <Button size="sm" variant="ghost" onClick={() => setEditPlan({ ...p, featuresText: p.features.map((f: any) => f.featureKey).join(', ') })}>Editar</Button> },
          ]} />
        </Card>}
      </main>
      <ConfirmDialog open={!!action} requireReason danger={action?.status === 'SUSPENDED'} title={action?.status === 'SUSPENDED' ? 'Suspender empresa' : 'Reativar empresa'} confirmLabel="Confirmar" loading={setStatus.isPending} onClose={() => setAction(null)} onConfirm={(r) => setStatus.mutate(r)}
        message={action?.status === 'SUSPENDED' ? 'A suspensão preserva todos os registros; a empresa mantém acesso de consulta e exportação conforme a política contratual.' : 'O acesso completo será restabelecido.'} />
      <ConfirmDialog open={!!planFor} requireReason title="Alterar plano" confirmLabel="Alterar" loading={changePlan.isPending} onClose={() => setPlanFor(null)} onConfirm={(r) => changePlan.mutate(r)}
        message={<Field label="Novo plano"><Select value={planCode} onChange={(e) => setPlanCode(e.target.value)}>{plans.data?.filter((p: any) => p.active).map((p: any) => <option key={p.code} value={p.code}>{p.name} — {brl(p.priceMonthly)}</option>)}<option value="none">Sem plano — só consulta até o cliente escolher</option></Select>{planCode === 'none' && <p className="mt-2 text-xs text-muted">A empresa continua acessando para consultar e exportar, mas não lança nada até escolher um plano em Configurações › Assinatura. A cobrança no Asaas é encerrada e faturas em aberto são canceladas.</p>}</Field>} />
      <Modal open={!!editPlan} onClose={() => setEditPlan(null)} title={`Plano ${editPlan?.code}`} footer={<Button loading={savePlan.isPending} onClick={() => savePlan.mutate(undefined)}>Salvar</Button>}>
        {editPlan && <div className="space-y-3">
          <Field label="Nome"><Input value={editPlan.name} onChange={(e) => setEditPlan({ ...editPlan, name: e.target.value })} /></Field>
          <Field label="Preço mensal (R$)"><Input value={editPlan.priceMonthly} onChange={(e) => setEditPlan({ ...editPlan, priceMonthly: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-2"><Field label="Máx. usuários"><Input value={editPlan.maxUsers ?? ''} onChange={(e) => setEditPlan({ ...editPlan, maxUsers: e.target.value })} /></Field><Field label="Máx. unidades"><Input value={editPlan.maxUnits ?? ''} onChange={(e) => setEditPlan({ ...editPlan, maxUnits: e.target.value })} /></Field></div>
          <Field label="Recursos (separados por vírgula)" hint="stock, purchases, sales, cash, finance_basic, price_lists, advanced_permissions, extra_reports, integrations, automations, deliveries, field_sales"><Input value={editPlan.featuresText} onChange={(e) => setEditPlan({ ...editPlan, featuresText: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!editPlan.active} onChange={(e) => setEditPlan({ ...editPlan, active: e.target.checked })} /> Ativo para novas contratações</label>
          <p className="text-xs text-muted">Alterar o preço não muda assinaturas existentes (o valor contratado é mantido).</p>
        </div>}
      </Modal>
    </div>
  );
}

const HEALTH: Record<string, { label: string; tone: 'green' | 'yellow' | 'red' | 'blue' | 'gray'; tip: string }> = {
  ACTIVE: { label: 'Usando', tone: 'green', tip: 'Fez vendas ou pedidos nos últimos 7 dias.' },
  EXPLORING: { label: 'Começando', tone: 'blue', tip: 'Entrou recentemente, ainda sem vender.' },
  STUCK: { label: 'Travada', tone: 'yellow', tip: 'Passos obrigatórios incompletos há mais de 3 dias: vale ligar e ajudar.' },
  IDLE: { label: 'Parada', tone: 'red', tip: 'Ninguém entra há 7 dias ou mais (ou nunca entrou).' },
  INACTIVE: { label: 'Sem acesso', tone: 'gray', tip: 'Empresa suspensa ou cancelada.' },
};

/** Indicador de uso da empresa: só contagens e datas, nunca dados do negócio. */
function UsageCell({ a }: { a?: any }) {
  if (!a) return <span className="text-xs text-muted">—</span>;
  const h = HEALTH[a.health] ?? HEALTH.EXPLORING;
  const seen = a.idleDays === null ? 'nunca entrou' : a.idleDays === 0 ? 'entrou hoje' : `último acesso há ${a.idleDays} dia${a.idleDays > 1 ? 's' : ''}`;
  return (
    <div title={h.tip}>
      <div className="flex flex-wrap items-center gap-1"><Badge tone={h.tone}>{h.label}</Badge>{a.trialDaysLeft !== null && <span className="text-xs text-muted">teste: {a.trialDaysLeft > 0 ? `${a.trialDaysLeft} dia${a.trialDaysLeft > 1 ? 's' : ''}` : 'acabou'}</span>}</div>
      <p className="mt-0.5 text-xs text-muted">{seen} · em 7 dias: {a.sales7d} {a.sales7d === 1 ? 'venda' : 'vendas'} e {a.orders7d} {a.orders7d === 1 ? 'pedido' : 'pedidos'} · passos {a.onboardingDone}/{a.onboardingTotal}{a.activeUsers7d > 1 ? ` · ${a.activeUsers7d} pessoas` : ''}</p>
    </div>
  );
}
