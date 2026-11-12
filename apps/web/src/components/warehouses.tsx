'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightLeft, Plus, Star, Trash2, Warehouse } from 'lucide-react';
import { useState } from 'react';
import { api, newKey } from '@/lib/api';
import { brl, date, num, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { ProductPicker } from './product-picker';
import { Badge, Button, Card, DataTable, Empty, ErrorBox, Field, Input, Modal, Select, Spinner } from './ui';

export function useWarehouses() {
  return useQuery({ queryKey: ['warehouses'], queryFn: () => api('/stock/warehouses') });
}

/** Cadastro de depósitos (lojas/filiais) e de qual depósito cada caixa vende. */
export function WarehousesDialog({ onClose }: { onClose: () => void }) {
  const { data, refetch } = useWarehouses();
  const regs = useQuery({ queryKey: ['cash-registers'], queryFn: () => api('/cash/registers') });
  const [name, setName] = useState('');
  const inv = ['warehouses', '/stock/balances'];
  const add = useAction(() => api('/stock/warehouses', { body: { name } }), { success: 'Depósito criado', invalidate: inv, onSuccess: () => { setName(''); refetch(); } });
  const upd = useAction((v: { id: string; body: any }) => api(`/stock/warehouses/${v.id}`, { method: 'PATCH', body: v.body }), { success: 'Depósito atualizado', invalidate: inv, onSuccess: () => refetch() });
  const setReg = useAction((v: { id: string; warehouseId: string | null }) => api(`/stock/registers/${v.id}`, { method: 'PATCH', body: { warehouseId: v.warehouseId } }), { success: 'Caixa atualizado', onSuccess: () => regs.refetch() });
  if (!data) return <Modal open onClose={onClose} title="Depósitos"><Spinner /></Modal>;
  const active = data.items.filter((w: any) => w.active);
  const atLimit = data.maxActive != null && active.length >= data.maxActive;
  return (
    <Modal open onClose={onClose} title="Depósitos e lojas" size="lg" footer={<Button variant="secondary" onClick={onClose}>Fechar</Button>}>
      <div className="space-y-4">
        <div className="divide-y divide-[var(--border)] rounded-lg border border-base">
          {data.items.map((w: any) => (
            <div key={w.id} className={`flex flex-wrap items-center gap-2 p-3 text-sm ${w.active ? '' : 'opacity-60'}`}>
              <Warehouse className="h-4 w-4 text-muted" />
              <span className="font-medium">{w.name}</span>
              {w.isDefault && <Badge tone="blue">Padrão</Badge>}
              {!w.active && <Badge>Inativo</Badge>}
              <span className="text-xs text-muted">{w.products} produto(s) · {num(w.quantity)} un. base</span>
              <span className="ml-auto flex gap-1">
                {w.active && !w.isDefault && <Button size="sm" variant="ghost" onClick={() => upd.mutate({ id: w.id, body: { isDefault: true } })} title="Tornar padrão"><Star className="h-4 w-4" /> Padrão</Button>}
                {w.active && !w.isDefault && <Button size="sm" variant="ghost" onClick={() => upd.mutate({ id: w.id, body: { active: false } })} title="Desativar"><Trash2 className="h-4 w-4" /></Button>}
                {!w.active && <Button size="sm" variant="ghost" onClick={() => upd.mutate({ id: w.id, body: { active: true } })}>Reativar</Button>}
              </span>
            </div>
          ))}
        </div>
        <ErrorBox error={upd.error} />
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Novo depósito ou loja" className="flex-1"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Loja Centro" disabled={atLimit} /></Field>
          <Button loading={add.isPending} disabled={name.trim().length < 2 || atLimit} onClick={() => add.mutate(undefined)}><Plus className="h-4 w-4" /> Adicionar</Button>
        </div>
        {atLimit && <p className="text-xs text-muted">Seu plano permite {data.maxActive} depósito(s) ativo(s). Para mais, veja os planos em Configurações › Assinatura.</p>}
        <ErrorBox error={add.error} />
        {active.length > 1 && (
          <div>
            <h3 className="mb-2 text-sm font-semibold">De qual depósito cada caixa vende</h3>
            <div className="space-y-2">
              {(regs.data ?? []).map((r: any) => (
                <div key={r.id} className="flex items-center gap-2 text-sm">
                  <span className="w-40 truncate">{r.name}</span>
                  <Select className="flex-1" value={r.warehouseId ?? ''} onChange={(e) => setReg.mutate({ id: r.id, warehouseId: e.target.value || null })}>
                    <option value="">Depósito padrão</option>
                    {active.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </Select>
                </div>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted">Pedidos da Central continuam saindo do depósito padrão (onde ficam as reservas).</p>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Transferência entre depósitos (vários produtos de uma vez). */
export function TransferDialog({ onClose }: { onClose: () => void }) {
  const { data } = useWarehouses();
  const active = (data?.items ?? []).filter((w: any) => w.active);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [lines, setLines] = useState<{ product: any; quantity: string }[]>([]);
  const [notes, setNotes] = useState('');
  const [k] = useState(newKey);
  const fromId = from || active.find((w: any) => w.isDefault)?.id || '';
  const toId = to || active.find((w: any) => w.id !== fromId)?.id || '';
  const save = useAction(() => api('/stock/transfers', { body: { fromWarehouseId: fromId, toWarehouseId: toId, notes: notes || undefined, idempotencyKey: k, items: lines.map((l) => ({ productId: l.product.id, quantity: parseDecimal(l.quantity) })) } }),
    { success: 'Transferência registrada', invalidate: ['/stock/balances', '/stock/movements', 'stock-transfers', 'stock-lots', 'warehouses'], onSuccess: onClose });
  if (data && active.length < 2) return (
    <Modal open onClose={onClose} title="Transferir entre depósitos"><p className="text-sm text-muted">Cadastre pelo menos dois depósitos (botão Depósitos) para transferir mercadoria.</p></Modal>
  );
  return (
    <Modal open onClose={onClose} title="Transferir entre depósitos" size="lg" footer={<>
      <Button variant="secondary" onClick={onClose}>Cancelar</Button>
      <Button loading={save.isPending} disabled={!lines.length || fromId === toId || lines.some((l) => !(Number(parseDecimal(l.quantity)) > 0))} onClick={() => save.mutate(undefined)}><ArrowRightLeft className="h-4 w-4" /> Transferir</Button>
    </>}>
      <div className="space-y-3">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="De"><Select value={fromId} onChange={(e) => setFrom(e.target.value)}>{active.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
          <Field label="Para"><Select value={toId} onChange={(e) => setTo(e.target.value)}>{active.filter((w: any) => w.id !== fromId).map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
        </div>
        <ProductPicker onPick={(p) => setLines((ls) => (ls.some((l) => l.product.id === p.id) ? ls : [...ls, { product: p, quantity: '' }]))} placeholder="Adicionar produto…" />
        {lines.length > 0 && (
          <div className="divide-y divide-[var(--border)] rounded-lg border border-base">
            {lines.map((l, i) => (
              <div key={l.product.id} className="flex items-center gap-2 p-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{l.product.description}{l.product.tracksLots && <Badge tone="blue">lote</Badge>}</span>
                <Input className="w-24 text-right" inputMode="decimal" value={l.quantity} placeholder="0" onChange={(e) => setLines((ls) => ls.map((x, k2) => (k2 === i ? { ...x, quantity: e.target.value } : x)))} aria-label={`Quantidade de ${l.product.description}`} />
                <span className="w-10 text-muted">{l.product.baseUnit}</span>
                <Button size="sm" variant="ghost" onClick={() => setLines((ls) => ls.filter((_, k2) => k2 !== i))} aria-label="Remover"><Trash2 className="h-4 w-4" /></Button>
              </div>
            ))}
          </div>
        )}
        <Field label="Observação"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: reposição da loja" /></Field>
        <p className="text-xs text-muted">Quantidades na unidade base. A mercadoria sai e entra na hora, com o mesmo custo médio; produtos com lote levam os lotes que vencem primeiro. Estoque reservado para pedidos não pode ser transferido.</p>
        <ErrorBox error={save.error} />
      </div>
    </Modal>
  );
}

export function TransfersList() {
  const { data, isLoading } = useQuery({ queryKey: ['stock-transfers'], queryFn: () => api('/stock/transfers') });
  return (
    <Card>
      {isLoading ? <Spinner /> : <DataTable rows={data ?? []} empty={<Empty title="Nenhuma transferência" />} columns={[
        { key: 'number', label: 'Nº', render: (t: any) => `#${t.number}` },
        { key: 'createdAt', label: 'Data', render: (t: any) => date(t.createdAt, true) },
        { key: 'route', label: 'De → Para', render: (t: any) => `${t.from} → ${t.to}` },
        { key: 'items', label: 'Itens', render: (t: any) => <span className="text-xs">{t.items.map((i: any) => `${num(i.quantity)} ${i.product?.baseUnit ?? ''} ${i.product?.description ?? ''}`).join(' · ')}</span> },
        { key: 'value', label: 'Valor (custo)', align: 'right', render: (t: any) => brl(t.items.reduce((a: number, i: any) => a + Number(i.quantity) * Number(i.unitCost), 0)) },
        { key: 'notes', label: 'Obs.' },
      ]} />}
    </Card>
  );
}

/** Lotes com saldo, ordenados pela validade, com destaque para vencidos e vencendo. */
export function LotsList() {
  const [days, setDays] = useState('');
  const { data, isLoading } = useQuery({ queryKey: ['stock-lots', days], queryFn: () => api('/stock/lots', { query: days ? { expiringDays: days } : {} }) });
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
        <Select className="w-56" value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="">Todos os lotes com saldo</option><option value="0">Vencidos</option><option value="15">Vencendo em até 15 dias</option><option value="30">Vencendo em até 30 dias</option><option value="90">Vencendo em até 90 dias</option>
        </Select>
        <span className="text-muted">Só produtos marcados como "controla lote e validade". Vencidos não são usados nas vendas: dê baixa em Ajuste / perda escolhendo o lote.</span>
      </div>
      {isLoading ? <Spinner /> : <DataTable rowKey="key" rows={(data ?? []).map((l: any) => ({ ...l, key: `${l.lotId}-${l.warehouseId}` }))} empty={<Empty title="Nenhum lote" />} columns={[
        { key: 'product', label: 'Produto', render: (l: any) => <div><p>{l.product?.description}</p><p className="text-xs text-muted">{l.product?.sku}</p></div> },
        { key: 'code', label: 'Lote', render: (l: any) => <span className="font-mono text-xs">{l.code}</span> },
        { key: 'expiresAt', label: 'Validade', render: (l: any) => (l.expiresAt ? date(l.expiresAt) : '—') },
        { key: 'daysToExpire', label: 'Situação', render: (l: any) => l.daysToExpire == null ? '—' : l.daysToExpire < 0 ? <Badge tone="red">Vencido há {-l.daysToExpire} d</Badge> : l.daysToExpire <= 15 ? <Badge tone="yellow">Vence em {l.daysToExpire} d</Badge> : <span className="text-xs text-muted">{l.daysToExpire} dias</span> },
        { key: 'warehouse', label: 'Depósito' },
        { key: 'quantity', label: 'Saldo', align: 'right', render: (l: any) => `${num(l.quantity)} ${l.product?.baseUnit ?? ''}` },
      ]} />}
    </Card>
  );
}
