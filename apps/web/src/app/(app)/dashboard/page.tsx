'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { celebrateOnce, CountUp, DashboardSkeleton, Greeting } from '@/components/alive';
import { DueBuckets, Donut, MoneyBars, MoneyLine } from '@/components/charts';
import { OnboardingCard } from '@/components/onboarding';
import { NpsPrompt } from '@/components/nps';
import { useMe } from '@/components/providers';
import { Card, DataTable, Empty, ErrorBox, Field, Input, PageHeader, Select, Stat, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, date, METHOD_LABELS, num, pct } from '@/lib/format';

const iso = (d: Date) => d.toISOString().slice(0, 10);

export default function DashboardPage() {
  const [from, setFrom] = useState(iso(new Date(Date.now() - 29 * 86400_000)));
  const [to, setTo] = useState(iso(new Date()));
  const [categoryId, setCategoryId] = useState('');
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api('/categories') });
  const { data, isLoading, error } = useQuery({
    queryKey: ['dashboard', from, to, categoryId],
    queryFn: () => api('/dashboard', { query: { from: `${from}T00:00:00`, to: `${to}T23:59:59`, categoryId } }),
  });
  const { data: me } = useMe();
  const toast = useToast();
  const money = (v: unknown) => <CountUp value={Number(v)} format={brl} />;
  const count = (v: unknown) => <CountUp value={Number(v)} format={(n) => num(Math.round(n))} />;

  // Recorde: vendas de hoje acima do melhor dia anterior do período (com pelo menos 7 dias de histórico). Comemora uma vez por dia.
  useEffect(() => {
    if (!data || to !== iso(new Date())) return;
    const today = Number(data.kpis.salesToday);
    const prev = data.charts.dailySales.filter((d: any) => String(d.day).slice(0, 10) !== to).map((d: any) => Number(d.net));
    if (prev.length >= 7 && today > 0 && today > Math.max(...prev) && celebrateOnce(`df-recorde-${to}`)) {
      toast.success(`Recorde! Hoje já é o melhor dia de vendas do período: ${brl(today)}.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, to]);

  return (
    <div>
      <PageHeader
        title="Dashboard"
        description={data ? `Valores calculados a partir dos registros do sistema · atualizado ${date(data.generatedAt, true)}` : undefined}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Field label="De"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="Até"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            <Field label="Categoria (produtos)">
              <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Todas</option>
                {cats.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
          </div>
        }
      />
      <Greeting name={me?.user.name}>
        {data ? (Number(data.kpis.salesTodayCount) ? <>Hoje já são <b>{num(data.kpis.salesTodayCount)} venda(s)</b>, somando <b>{brl(data.kpis.salesToday)}</b>. Bora vender mais!</> : 'Ainda sem vendas hoje. A primeira está chegando!') : 'Preparando os números do seu negócio…'}
      </Greeting>
      <OnboardingCard />
      <NpsPrompt />
      <ErrorBox error={error} />
      {isLoading || !data ? <DashboardSkeleton /> : (
        <div className="space-y-4">
          <div className="df-stagger grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Stat label="Vendas de hoje" value={money(data.kpis.salesToday)} hint={`${data.kpis.salesTodayCount} venda(s)`} />
            <Stat label="Vendas do mês" value={money(data.kpis.salesMonth)} />
            <Stat label="Recebido no período" value={data.kpis.receivedInPeriod !== null ? money(data.kpis.receivedInPeriod) : '—'} tone="success" />
            <Stat label="A receber (aberto)" value={money(data.kpis.pendingReceivable)} />
            <Stat label="Compras no período" value={money(data.kpis.purchasesInPeriod)} />
            <Stat label="Despesas no período" value={data.kpis.expensesInPeriod !== null ? money(data.kpis.expensesInPeriod) : '—'} />
            <Stat label="Contas vencidas" value={count(data.kpis.overdueCount)} hint={`Pagar ${brl(data.kpis.overduePayable)} · Receber ${brl(data.kpis.overdueReceivable)}`} tone={data.kpis.overdueCount ? 'danger' : undefined} />
            <Stat label="Estoque baixo" value={count(data.kpis.lowStockCount)} hint="produtos abaixo do mínimo" tone={data.kpis.lowStockCount ? 'warning' : undefined} />
            <Stat label="Produtos ativos" value={count(data.kpis.productsCount)} />
            <Stat label="Margem bruta estimada" value={data.kpis.grossMarginPercent !== null ? pct(data.kpis.grossMarginPercent) : '—'} />
            <Stat label="Diferenças de caixa" value={brl(data.kpis.cashDifferences)} hint={`${data.kpis.cashDifferencesCount} fechamento(s)`} tone={Number(data.kpis.cashDifferences) < 0 ? 'danger' : undefined} />
            <Stat label="Saldo total em contas" value={data.accounts.length ? money(data.accounts.reduce((a: number, x: any) => a + Number(x.balance), 0)) : '—'} />
          </div>

          {!!data.accounts.length && (
            <Card title="Saldo por conta financeira">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {data.accounts.map((a: any) => (
                  <div key={a.id} className="rounded-lg bg-surface-2 p-3"><p className="text-xs text-muted">{a.name}</p><p className="font-semibold">{brl(a.balance)}</p></div>
                ))}
              </div>
            </Card>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Vendas diárias (líquido)">{data.charts.dailySales.length ? <MoneyBars data={data.charts.dailySales} x="day" y="net" formatX={(v) => date(v).slice(0, 5)} /> : <Empty title="Sem vendas no período" />}</Card>
            <Card title="Evolução mensal do faturamento">{data.charts.monthlyRevenue.length ? <MoneyLine data={data.charts.monthlyRevenue} x="month" y="revenue" /> : <Empty title="Sem histórico" />}</Card>
            <Card title="Vendas por categoria">{data.charts.salesByCategory.length ? <MoneyBars data={data.charts.salesByCategory} x="category" y="revenue" horizontal /> : <Empty title="Sem vendas no período" />}</Card>
            <Card title="Formas de pagamento">{data.charts.paymentMix.length ? <Donut data={data.charts.paymentMix} name="method" value="amount" labels={METHOD_LABELS} /> : <Empty title="Sem pagamentos no período" />}</Card>
            {data.charts.dueBuckets && <Card title="Contas a pagar e receber por vencimento"><DueBuckets payable={data.charts.dueBuckets.payable} receivable={data.charts.dueBuckets.receivable} /></Card>}
            {data.charts.dueBuckets && <Card title="Despesas por categoria">{data.charts.expensesByCategory.length ? <MoneyBars data={data.charts.expensesByCategory} x="category" y="amount" horizontal /> : <Empty title="Sem despesas no período" />}</Card>}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Produtos mais vendidos" actions={<Link href="/relatorios?r=top-products" className="text-xs text-brand">Ver relatório</Link>}>
              <DataTable rowKey="sku" rows={data.charts.topProducts} empty={<Empty title="Sem vendas no período" />} columns={[
                { key: 'description', label: 'Produto' },
                { key: 'quantity', label: 'Qtd', align: 'right', render: (r: any) => `${num(r.quantity)} ${r.unit}` },
                { key: 'revenue', label: 'Receita', align: 'right', render: (r: any) => brl(r.revenue) },
                { key: 'marginPercent', label: 'Margem', align: 'right', render: (r: any) => pct(r.marginPercent) },
              ]} />
            </Card>
            <Card title="Estoque abaixo do mínimo" actions={<Link href="/estoque?lowStock=true" className="text-xs text-brand">Ver estoque</Link>}>
              <DataTable rowKey="sku" rows={data.lowStock} empty={<Empty title="Nenhum produto abaixo do mínimo" />} columns={[
                { key: 'description', label: 'Produto' },
                { key: 'quantity', label: 'Saldo', align: 'right', render: (r: any) => num(r.quantity) },
                { key: 'minStock', label: 'Mínimo', align: 'right', render: (r: any) => num(r.minStock) },
              ]} />
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
