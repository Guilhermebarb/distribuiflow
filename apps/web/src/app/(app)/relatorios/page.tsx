'use client';
import { useQuery } from '@tanstack/react-query';
import { Download, FileSpreadsheet, Lock, Printer } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Button, Card, DataTable, Empty, ErrorBox, Field, Input, PageHeader, Select, Spinner, useToast } from '@/components/ui';
import { api, download } from '@/lib/api';
import { brl, cn, date, MOVEMENT_LABELS, num, pct } from '@/lib/format';

const iso = (d: Date) => d.toISOString().slice(0, 10);

function fmt(type: string | undefined, v: any, key: string) {
  if (v === null || v === undefined || v === '') return '—';
  if (type === 'money') return brl(v);
  if (type === 'number') return num(v);
  if (type === 'percent') return pct(v);
  if (type === 'date') return date(v, typeof v === 'string' && v.length > 10);
  if (key === 'type') return MOVEMENT_LABELS[v] ?? v;
  return String(v);
}

function ReportsInner() {
  const toast = useToast();
  const params = useSearchParams();
  const catalog = useQuery({ queryKey: ['reports'], queryFn: () => api('/reports') });
  const [key, setKey] = useState(params.get('r') ?? 'sales-by-day');
  const [from, setFrom] = useState(iso(new Date(Date.now() - 29 * 86400_000)));
  const [to, setTo] = useState(iso(new Date()));
  const q = { from: `${from}T00:00:00`, to: `${to}T23:59:59` };
  const report = useQuery({ queryKey: ['report', key, from, to], queryFn: () => api(`/reports/${key}`, { query: q }), enabled: !!catalog.data?.some((r: any) => r.key === key && !r.locked) });
  const locked = !!catalog.data?.find((r: any) => r.key === key)?.locked;
  const groups = (catalog.data ?? []).reduce((acc: Record<string, any[]>, r: any) => ({ ...acc, [r.group]: [...(acc[r.group] ?? []), r] }), {});

  return (
    <div>
      <PageHeader title="Central de relatórios" description="Dados filtrados pela sua empresa e pelas suas permissões." />
      <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
        <Card className="no-print h-fit p-2">
          {catalog.isLoading ? <Spinner /> : (Object.entries(groups) as [string, any[]][]).map(([g, items]) => (
            <div key={g} className="mb-2">
              <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{g}</p>
              {items.map((r: any) => <button key={r.key} onClick={() => setKey(r.key)} className={cn('flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm', key === r.key ? 'bg-brand/10 font-medium text-brand' : 'hover:bg-surface-2', r.locked && 'text-muted')}>{r.label}{r.locked && <span className="flex items-center gap-1 text-[10px] font-semibold uppercase"><Lock className="h-3 w-3" />Pro</span>}</button>)}
            </div>
          ))}
        </Card>
        <Card>
          <div className="no-print mb-4 flex flex-wrap items-end gap-2">
            <Field label="De"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="Até"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            <div className="ml-auto flex gap-2">
              <Button variant="secondary" disabled={locked} onClick={() => download(`/reports/${key}`, { ...q, format: 'xlsx' }, `${key}.xlsx`).catch(toast.error)}><FileSpreadsheet className="h-4 w-4" /> Excel</Button>
              <Button variant="ghost" disabled={locked} onClick={() => download(`/reports/${key}`, { ...q, format: 'csv' }, `${key}.csv`).catch(toast.error)}><Download className="h-4 w-4" /> CSV</Button>
              <Button variant="secondary" onClick={() => window.print()} title="Use 'Salvar como PDF' na janela de impressão"><Printer className="h-4 w-4" /> Imprimir / PDF</Button>
            </div>
          </div>
          <ErrorBox error={report.error} />
          {locked ? (
            <div className="py-10 text-center">
              <Lock className="mx-auto mb-2 h-6 w-6 text-muted" />
              <p className="font-medium">Relatório avançado</p>
              <p className="mb-3 text-sm text-muted">Disponível nos planos Pro e Business.</p>
              <Link href="/configuracoes?tab=assinatura" className="text-sm text-brand">Ver planos</Link>
            </div>
          ) : report.isLoading ? <Spinner /> : report.data ? (
            <div>
              <h2 className="text-lg font-semibold">{report.data.title}</h2>
              <p className="mb-3 text-xs text-muted">Período {date(report.data.period.gte)} a {date(report.data.period.lte)} · {report.data.rows.length} linha(s)</p>
              <DataTable rows={report.data.rows.map((r: any, i: number) => ({ ...r, __i: i }))} rowKey="__i" empty={<Empty title="Sem dados para o período" />}
                columns={report.data.columns.map((c: any) => ({ key: c.key, label: c.label, align: ['money', 'number', 'percent'].includes(c.type) ? 'right' : undefined, render: (r: any) => fmt(c.type, r[c.key], c.key) }))} />
              {report.data.totals && (
                <div className="mt-3 flex flex-wrap justify-end gap-4 text-sm font-medium">
                  {Object.entries(report.data.totals).map(([k, v]) => <span key={k}>{({ net: 'Líquido', count: 'Qtd', value: 'Valor', open: 'Em aberto', difference: 'Diferença', revenue: 'Receita', cost: 'CMV', margin: 'Margem', marginPercent: 'Margem %', amount: 'Total' } as any)[k] ?? k}: {['count'].includes(k) ? String(v) : k === 'marginPercent' ? pct(v) : brl(v)}</span>)}
                </div>
              )}
              {report.data.notes && <ul className="mt-3 list-disc pl-5 text-xs text-muted">{report.data.notes.map((n: string) => <li key={n}>{n}</li>)}</ul>}
              <p className="no-print mt-4 text-xs text-muted">Excel (.xlsx) com valores numéricos e título do período; PDF pela impressão do navegador.</p>
            </div>
          ) : <Empty title="Selecione um relatório" />}
        </Card>
      </div>
    </div>
  );
}

export default function ReportsPage() {
  return <Suspense><ReportsInner /></Suspense>;
}
