'use client';
import { useQuery } from '@tanstack/react-query';
import { MapPin, Target, Users } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { PlanLock } from '@/components/plan-lock';
import { Badge, Button, Card, DataTable, ErrorBox, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, cn, date, parseDecimal } from '@/lib/format';
import { useAction, useDebounced } from '@/lib/hooks';

const WEEK = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function GoalInput({ seller, month, onSaved }: { seller: any; month: string; onSaved: () => void }) {
  const [v, setV] = useState(seller.goal ? String(seller.goal).replace('.', ',') : '');
  const save = useAction(() => api('/field/goals', { method: 'PUT', body: { sellerId: seller.id, month, amount: Number(parseDecimal(v) || 0).toFixed(2) } }), { success: 'Meta salva', onSuccess: onSaved });
  return (
    <div className="flex items-center gap-1">
      <Input className="h-8 w-24" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} placeholder="0,00" />
      <Button size="sm" variant="secondary" loading={save.isPending} disabled={!v} onClick={() => save.mutate(undefined)}>Salvar</Button>
    </div>
  );
}

function Portfolio({ sellers, onChanged }: { sellers: any[]; onChanged: () => void }) {
  const [filter, setFilter] = useState<'unassigned' | string>('unassigned');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const list = useQuery({ queryKey: ['field-assignable', filter, dq], queryFn: () => api('/field/assign/customers', { query: { q: dq, ...(filter === 'unassigned' ? { unassigned: 'true' } : filter ? { sellerId: filter } : {}) } }) });
  const [sel, setSel] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [days, setDays] = useState<number[]>([]);
  const assign = useAction(() => api('/field/assign', { body: { sellerId: target === 'none' ? null : target, customerIds: sel, ...(days.length || target === 'none' ? { visitWeekdays: days } : {}) } }), {
    success: 'Carteira atualizada', onSuccess: () => { setSel([]); list.refetch(); onChanged(); },
  });
  const rows = list.data ?? [];
  const name = (id: string | null) => sellers.find((s) => s.id === id)?.name ?? '—';
  return (
    <Card title={<span className="flex items-center gap-2"><Users className="h-4 w-4" /> Montar carteiras</span>}>
      <div className="mb-3 flex flex-wrap gap-2">
        <Select className="w-56" value={filter} onChange={(e) => { setFilter(e.target.value); setSel([]); }}>
          <option value="unassigned">Clientes sem vendedor</option>
          <option value="">Todos os clientes</option>
          {sellers.map((s) => <option key={s.id} value={s.id}>Carteira de {s.name}</option>)}
        </Select>
        <Input className="w-64" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nome, bairro ou cidade" />
        {rows.length > 0 && <Button variant="ghost" onClick={() => setSel(sel.length === rows.length ? [] : rows.map((r: any) => r.id))}>{sel.length === rows.length ? 'Desmarcar todos' : 'Marcar todos'}</Button>}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="max-h-[28rem] overflow-y-auto rounded-lg border border-base">
          {list.isLoading ? <Spinner /> : !rows.length ? <p className="p-4 text-center text-sm text-muted">Nenhum cliente.</p> : rows.map((c: any) => (
            <label key={c.id} className={cn('flex cursor-pointer items-center gap-3 border-b border-base px-3 py-2 text-sm last:border-0', sel.includes(c.id) && 'bg-brand/5')}>
              <input type="checkbox" checked={sel.includes(c.id)} onChange={() => setSel(sel.includes(c.id) ? sel.filter((x) => x !== c.id) : [...sel, c.id])} />
              <span className="min-w-0 flex-1"><span className="block truncate">{c.tradeName || c.name}</span><span className="text-xs text-muted">{[c.district, c.city].filter(Boolean).join(' · ') || 'sem endereço'}</span></span>
              <span className="text-right text-xs text-muted">{c.sellerId ? name(c.sellerId) : 'sem vendedor'}{c.visitWeekdays?.length ? <><br />{c.visitWeekdays.map((d: number) => WEEK[d]).join(', ')}</> : null}</span>
            </label>
          ))}
        </div>
        <div className="space-y-3 text-sm">
          <p><b>{sel.length}</b> cliente(s) marcado(s)</p>
          <Field label="Passar para">
            <Select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Escolha o vendedor…</option>
              {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value="none">Tirar da carteira (sem vendedor)</option>
            </Select>
          </Field>
          {target !== 'none' && (
            <div>
              <p className="mb-1 text-xs font-medium">Dias de visita (opcional)</p>
              <div className="flex flex-wrap gap-1">{WEEK.map((d, i) => <button key={d} type="button" onClick={() => setDays(days.includes(i) ? days.filter((x) => x !== i) : [...days, i].sort())} className={cn('rounded-full border px-2.5 py-1 text-xs', days.includes(i) ? 'border-brand bg-brand text-white' : 'border-base')}>{d}</button>)}</div>
              <p className="mt-1 text-xs text-muted">Os clientes aparecem como "Visitar hoje" no celular do vendedor nesses dias.</p>
            </div>
          )}
          <Button className="w-full" disabled={!sel.length || !target} loading={assign.isPending} onClick={() => assign.mutate(undefined)}>Aplicar</Button>
          <ErrorBox error={assign.error} />
        </div>
      </div>
    </Card>
  );
}

export default function SalesTeamPage() {
  const sellers = useQuery({ queryKey: ['field-sellers'], queryFn: () => api('/field/sellers') });
  const [sellerFilter, setSellerFilter] = useState('');
  const visits = useQuery({ queryKey: ['field-visits', sellerFilter], queryFn: () => api('/field/visits', { query: { sellerId: sellerFilter } }), refetchInterval: 30_000 });
  const month = sellers.data?.[0]?.month ?? new Date().toISOString().slice(0, 7);
  const list = sellers.data ?? [];
  return (
    <div className="space-y-4">
      <PageHeader title="Equipe de vendas" description="Vendedores externos: carteiras, metas do mês, vendas e visitas. Os pedidos tirados na rua caem na Central de pedidos." />
      <PlanLock feature="field_sales" plan="do plano Business" what="Vendedor externo" />
      {sellers.isLoading ? <Spinner /> : !list.length ? (
        <Card><p className="text-sm">Nenhum vendedor externo. Cadastre em <Link href="/usuarios" className="text-brand">Usuários</Link> com o perfil <b>Vendedor externo</b>: ele usa o celular (endereço <code>/vendedor</code>) e vê só a carteira dele.</p></Card>
      ) : (<>
        <Card title={<span className="flex items-center gap-2"><Target className="h-4 w-4" /> Mês {month.split('-').reverse().join('/')}</span>}>
          <DataTable rows={list} columns={[
            { key: 'name', label: 'Vendedor', render: (s: any) => <span>{s.name}{!s.isSeller && <span className="ml-1 text-xs text-muted">({s.role})</span>}</span> },
            { key: 'customers', label: 'Carteira', align: 'right', render: (s: any) => s.customers },
            { key: 'today', label: 'Hoje', align: 'right', render: (s: any) => <span>{brl(s.today.sold)}<br /><span className="text-xs text-muted">{s.today.visits} visita(s)</span></span> },
            { key: 'sold', label: 'Vendido no mês', align: 'right', render: (s: any) => <b>{brl(s.sold)}</b> },
            { key: 'orders', label: 'Pedidos', align: 'right', render: (s: any) => s.orders },
            { key: 'visitsMonth', label: 'Visitas', align: 'right', render: (s: any) => s.visitsMonth },
            { key: 'goalPercent', label: 'Meta', align: 'right', render: (s: any) => s.goalPercent == null ? '—' : <Badge tone={s.goalPercent >= 100 ? 'green' : s.goalPercent >= 70 ? 'yellow' : 'gray'}>{s.goalPercent}%</Badge> },
            { key: 'goal', label: 'Definir meta (R$)', render: (s: any) => <GoalInput seller={s} month={month} onSaved={() => sellers.refetch()} /> },
          ]} />
        </Card>
        <Portfolio sellers={list} onChanged={() => sellers.refetch()} />
        <Card title={<span className="flex items-center gap-2"><MapPin className="h-4 w-4" /> Visitas de hoje</span>} actions={<Select className="w-48" value={sellerFilter} onChange={(e) => setSellerFilter(e.target.value)}><option value="">Todos os vendedores</option>{list.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}>
          <DataTable rows={visits.data ?? []} empty={<p className="p-4 text-center text-sm text-muted">Nenhuma visita registrada hoje.</p>} columns={[
            { key: 'createdAt', label: 'Hora', render: (v: any) => date(v.createdAt, true) },
            { key: 'seller', label: 'Vendedor' },
            { key: 'customer', label: 'Cliente', render: (v: any) => v.customer ? `${v.customer.name}${v.customer.district ? ` · ${v.customer.district}` : ''}` : '—' },
            { key: 'outcome', label: 'Resultado', render: (v: any) => v.outcome === 'ORDER' ? <Badge tone="green">Pedido #{v.order?.number} · {brl(v.order?.total ?? 0)}</Badge> : <span className="text-xs">Sem pedido: {v.reason}</span> },
            { key: 'geo', label: 'Local', render: (v: any) => v.latitude ? <a className="text-xs text-brand underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${v.latitude},${v.longitude}`}>ver no mapa</a> : <span className="text-xs text-muted">—</span> },
          ]} />
        </Card>
      </>)}
    </div>
  );
}
