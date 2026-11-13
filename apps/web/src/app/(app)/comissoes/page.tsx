'use client';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Download, HandCoins, Percent } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, useToast } from '@/components/ui';
import { api, download } from '@/lib/api';
import { brl, date, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';

/** Início do dia local (Brasília) como ISO. */
const dayIso = (d: Date) => new Date(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T00:00:00-03:00`).toISOString();
function period(kind: string, from: string, to: string) {
  const now = new Date();
  if (kind === 'this') return { from: dayIso(new Date(now.getFullYear(), now.getMonth(), 1)), to: dayIso(new Date(now.getFullYear(), now.getMonth() + 1, 1)) };
  if (kind === 'last') return { from: dayIso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: dayIso(new Date(now.getFullYear(), now.getMonth(), 1)) };
  const f = from ? new Date(`${from}T00:00:00-03:00`) : new Date(now.getFullYear(), now.getMonth(), 1);
  const t = to ? new Date(new Date(`${to}T00:00:00-03:00`).getTime() + 86400_000) : now;
  return { from: f.toISOString(), to: t.toISOString() };
}

function Rates({ onChanged }: { onChanged: () => void }) {
  const can = usePerm();
  const { data, refetch } = useQuery({ queryKey: ['commission-settings'], queryFn: () => api('/commissions/settings') });
  const [edit, setEdit] = useState<Record<string, { percent: string; includePdv: boolean }>>({});
  const [cat, setCat] = useState<Record<string, string>>({});
  const saveRate = useAction((v: { userId: string; percent: string | null; includePdv: boolean }) => api('/commissions/rates', { method: 'PUT', body: v }), { success: 'Percentual salvo', onSuccess: () => { refetch(); onChanged(); } });
  const saveCat = useAction((v: { categoryId: string; percent: string | null }) => api('/commissions/category-rates', { method: 'PUT', body: v }), { success: 'Percentual da categoria salvo', onSuccess: () => { refetch(); onChanged(); } });
  if (!data) return <Spinner />;
  const ro = !can('finance.manage');
  return (
    <Card title={<span className="flex items-center gap-2"><Percent className="h-4 w-4" /> Percentuais</span>}>
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <p className="mb-2 text-sm font-medium">Por vendedor</p>
          <p className="mb-2 text-xs text-muted">Vale para os pedidos tirados por ele (vendedor externo). Marque "balcão" para contar também as vendas que ele fez no PDV.</p>
          <div className="space-y-2">
            {data.people.map((p: any) => {
              const e = edit[p.id] ?? { percent: p.percent != null ? String(p.percent).replace('.', ',') : '', includePdv: p.includePdv };
              return (
                <div key={p.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-40 flex-1">{p.name} <span className="text-xs text-muted">· {p.role}</span></span>
                  <Input disabled={ro} className="w-20" inputMode="decimal" placeholder="—" value={e.percent} onChange={(ev) => setEdit({ ...edit, [p.id]: { ...e, percent: ev.target.value } })} /><span>%</span>
                  <label className="flex items-center gap-1 text-xs"><input disabled={ro} type="checkbox" checked={e.includePdv} onChange={(ev) => setEdit({ ...edit, [p.id]: { ...e, includePdv: ev.target.checked } })} /> balcão</label>
                  {!ro && edit[p.id] && <Button size="sm" variant="secondary" onClick={() => saveRate.mutate({ userId: p.id, percent: e.percent ? Number(parseDecimal(e.percent)).toFixed(2) : null, includePdv: e.includePdv })}>Salvar</Button>}
                </div>
              );
            })}
          </div>
        </div>
        <div>
          <p className="mb-2 text-sm font-medium">Por categoria (opcional)</p>
          <p className="mb-2 text-xs text-muted">Substitui o percentual do vendedor nos produtos da categoria (ex.: destilados 5%).</p>
          <div className="space-y-2">
            {data.categories.length === 0 && <p className="text-xs text-muted">Nenhuma categoria cadastrada.</p>}
            {data.categories.map((c: any) => {
              const v = cat[c.id] ?? (c.percent != null ? String(c.percent).replace('.', ',') : '');
              return (
                <div key={c.id} className="flex items-center gap-2 text-sm">
                  <span className="flex-1">{c.name}</span>
                  <Input disabled={ro} className="w-20" inputMode="decimal" placeholder="—" value={v} onChange={(ev) => setCat({ ...cat, [c.id]: ev.target.value })} /><span>%</span>
                  {!ro && cat[c.id] !== undefined && <Button size="sm" variant="secondary" onClick={() => saveCat.mutate({ categoryId: c.id, percent: v ? Number(parseDecimal(v)).toFixed(2) : null })}>Salvar</Button>}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <ErrorBox error={saveRate.error ?? saveCat.error} />
    </Card>
  );
}

export default function CommissionsPage() {
  const can = usePerm();
  const toast = useToast();
  const [kind, setKind] = useState('this');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [paying, setPaying] = useState<any>(null);
  const [due, setDue] = useState(() => new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10));
  const p = useMemo(() => period(kind, from, to), [kind, from, to]);
  const { data, isLoading, refetch } = useQuery({ queryKey: ['commissions', p], queryFn: () => api('/commissions', { query: p }) });
  const pay = useAction(() => api('/commissions/pay', { body: { userId: paying.userId, ...p, dueDate: new Date(`${due}T12:00:00-03:00`).toISOString() } }), {
    success: 'Comissão lançada em contas a pagar', onSuccess: () => { setPaying(null); refetch(); },
  });
  const total = (data ?? []).reduce((a: number, r: any) => a + Number(r.commission), 0);
  return (
    <div className="space-y-4">
      <PageHeader title="Comissões" description="Comissão dos vendedores sobre o que foi efetivamente vendido (descontando descontos, devoluções e cancelamentos)."
        actions={<Button variant="secondary" onClick={() => download('/commissions/export', p, 'comissoes.xlsx').catch((e) => toast.error(e))}><Download className="h-4 w-4" /> Excel</Button>} />
      <Card>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Período"><Select className="w-44" value={kind} onChange={(e) => setKind(e.target.value)}><option value="this">Este mês</option><option value="last">Mês passado</option><option value="custom">Escolher datas</option></Select></Field>
          {kind === 'custom' && <><Field label="De"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="Até"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field></>}
          <span className="ml-auto text-sm">Total no período: <b>{brl(total)}</b></span>
        </div>
        <div className="mt-4">
          {isLoading ? <Spinner /> : !data?.length ? <p className="p-6 text-center text-sm text-muted">Nenhuma comissão no período. Defina os percentuais abaixo.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-2" /><th>Vendedor</th><th className="text-right">Vendas</th><th className="text-right">Base</th><th className="text-right">Comissão</th><th>Situação</th><th /></tr></thead>
              <tbody>
                {data.map((r: any) => (
                  <Fragment key={r.userId}>
                    <tr className="border-t border-base">
                      <td className="py-2"><button onClick={() => setOpen(open === r.userId ? null : r.userId)} aria-label="Detalhes">{open === r.userId ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button></td>
                      <td className="font-medium">{r.name}</td>
                      <td className="text-right">{r.sales.length}</td>
                      <td className="text-right">{brl(r.base)}</td>
                      <td className="text-right font-semibold">{brl(r.commission)}</td>
                      <td>{r.paid.length ? <Badge tone="green">Paga ({r.paid.map((x: any) => `${date(x.from)}–${date(new Date(new Date(x.to).getTime() - 1).toISOString())}`).join(', ')})</Badge> : <Badge tone="yellow">A pagar</Badge>}</td>
                      <td className="text-right">{can('finance.manage') && !r.paid.length && Number(r.commission) > 0 && <Button size="sm" onClick={() => setPaying(r)}><HandCoins className="h-4 w-4" /> Pagar</Button>}</td>
                    </tr>
                    {open === r.userId && r.sales.map((s: any) => (
                      <tr key={s.saleId} className="text-xs text-muted">
                        <td /><td>Venda #{s.number}{s.orderNumber ? ` · pedido #${s.orderNumber}` : ''} · {s.source === 'PEDIDO' ? 'pedido' : 'balcão'}</td><td className="text-right">{date(s.completedAt, true)}</td>
                        <td className="text-right">{brl(s.base)}</td><td className="text-right">{brl(s.commission)}</td><td /><td />
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
      <Rates onChanged={() => refetch()} />
      <Modal open={!!paying} onClose={() => setPaying(null)} title={`Pagar comissão — ${paying?.name ?? ''}`} footer={<Button loading={pay.isPending} onClick={() => pay.mutate(undefined)}>Lançar em contas a pagar</Button>}>
        {paying && <div className="space-y-3 text-sm">
          <p>Comissão do período: <b className="text-lg">{brl(paying.commission)}</b> (base {brl(paying.base)}, {paying.sales.length} venda(s)).</p>
          <Field label="Vencimento"><Input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
          <p className="text-xs text-muted">Gera uma conta a pagar na categoria "Comissões". O mesmo período não pode ser pago de novo para este vendedor.</p>
          <ErrorBox error={pay.error} />
        </div>}
      </Modal>
    </div>
  );
}
