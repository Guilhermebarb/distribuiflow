'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightLeft, CalendarClock, ClipboardCheck, Plus, RotateCcw, SlidersHorizontal, Warehouse } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { ProductPicker } from '@/components/product-picker';
import { LotsList, TransferDialog, TransfersList, useWarehouses, WarehousesDialog } from '@/components/warehouses';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, StatusBadge } from '@/components/ui';
import { api, newKey } from '@/lib/api';
import { brl, cn, date, MOVEMENT_LABELS, num, parseDecimal } from '@/lib/format';
import { useAction, useList } from '@/lib/hooks';

function AdjustDialog({ onClose }: { onClose: () => void }) {
  const [product, setProduct] = useState<any>();
  const [type, setType] = useState('ADJUSTMENT_IN');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [lotCode, setLotCode] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [lotId, setLotId] = useState('');
  const [k] = useState(newKey);
  const whs = useWarehouses();
  const active = (whs.data?.items ?? []).filter((w: any) => w.active);
  const wId = warehouseId || active.find((w: any) => w.isDefault)?.id || '';
  const entering = type === 'ADJUSTMENT_IN';
  const lots = useQuery({ queryKey: ['stock-lots-of', product?.id, wId], queryFn: () => api('/stock/lots', { query: { productId: product.id, warehouseId: wId } }), enabled: !!product?.tracksLots && !entering && !!wId });
  const save = useAction(() => api('/stock/adjustments', {
    body: {
      productId: product.id, type, quantity: parseDecimal(quantity), reason, idempotencyKey: k, warehouseId: wId || undefined,
      ...(product.tracksLots && entering ? { lotCode, expiresAt: expiresAt || undefined } : {}),
      ...(product.tracksLots && !entering && lotId ? { lotId } : {}),
    },
  }), { success: 'Movimentação registrada', invalidate: ['/stock/balances', '/stock/movements', '/products', 'stock-lots'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Ajuste de estoque" footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={save.isPending} disabled={!product || !quantity || reason.length < 3 || (product?.tracksLots && entering && !lotCode.trim())} onClick={() => save.mutate(undefined)}>Registrar</Button></>}>
      <div className="space-y-3">
        {product ? <p className="rounded-lg bg-surface-2 p-2 text-sm">{product.description} — saldo atual {num(product.stock)} {product.baseUnit} <button className="ml-2 text-brand" onClick={() => setProduct(undefined)}>trocar</button></p> : <ProductPicker onPick={setProduct} autoFocus />}
        <Field label="Tipo"><Select value={type} onChange={(e) => setType(e.target.value)}><option value="ADJUSTMENT_IN">Ajuste positivo</option><option value="ADJUSTMENT_OUT">Ajuste negativo</option><option value="LOSS">Perda / avaria</option></Select></Field>
        {active.length > 1 && <Field label="Depósito"><Select value={wId} onChange={(e) => setWarehouseId(e.target.value)}>{active.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>}
        <Field label={`Quantidade (${product?.baseUnit ?? 'unidade base'})`}><Input inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></Field>
        {product?.tracksLots && entering && (
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Lote *"><Input value={lotCode} onChange={(e) => setLotCode(e.target.value)} placeholder="Código do lote na embalagem" /></Field>
            <Field label="Validade"><Input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} /></Field>
          </div>
        )}
        {product?.tracksLots && !entering && (
          <Field label="Lote" hint="Em branco: o que vence primeiro (vencidos só escolhendo aqui)">
            <Select value={lotId} onChange={(e) => setLotId(e.target.value)}>
              <option value="">Automático (vence primeiro)</option>
              {(lots.data ?? []).map((l: any) => <option key={l.lotId} value={l.lotId}>{l.code} · {num(l.quantity)} {product.baseUnit}{l.expiresAt ? ` · val. ${date(l.expiresAt)}` : ''}{l.daysToExpire < 0 ? ' (vencido)' : ''}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Justificativa *" hint="Obrigatória e registrada na auditoria."><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function Balances({ initialLow }: { initialLow: boolean }) {
  const [low, setLow] = useState(initialLow);
  const [warehouseId, setWarehouseId] = useState('');
  const whs = useWarehouses();
  const active = (whs.data?.items ?? []).filter((w: any) => w.active);
  const list = useList('/stock/balances', { lowStock: low ? 'true' : undefined, warehouseId: warehouseId || undefined });
  const wName = (id: string) => whs.data?.items.find((w: any) => w.id === id)?.name ?? '';
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="max-w-sm" placeholder="Buscar produto" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        {active.length > 1 && <Select className="w-52" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} aria-label="Depósito"><option value="">Todos os depósitos</option>{active.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={low} onChange={(e) => setLow(e.target.checked)} /> Somente abaixo do mínimo</label>
      </div>
      {list.isLoading ? <Spinner /> : (
        <DataTable rowKey="productId" rows={list.data?.items ?? []} empty={<Empty title="Nenhum produto" />} columns={[
          { key: 'sku', label: 'SKU' }, { key: 'description', label: 'Produto' }, { key: 'category', label: 'Categoria' },
          { key: 'quantity', label: 'Saldo', align: 'right', render: (r: any) => <div><span className={cn(r.belowMin && 'font-semibold text-danger')}>{num(r.quantity)} {r.baseUnit}</span>{!warehouseId && active.length > 1 && r.byWarehouse?.length > 0 && <p className="text-[11px] text-muted">{r.byWarehouse.filter((b: any) => Number(b.quantity) !== 0).map((b: any) => `${wName(b.warehouseId)}: ${num(b.quantity)}`).join(' · ')}</p>}</div> },
          { key: 'minStock', label: 'Mínimo', align: 'right', render: (r: any) => num(r.minStock) },
          { key: 'avgCost', label: 'Custo médio', align: 'right', render: (r: any) => brl(r.avgCost) },
          { key: 'stockValue', label: 'Valor', align: 'right', render: (r: any) => brl(r.stockValue) },
          { key: 'location', label: 'Local' },
          { key: 'belowMin', label: '', render: (r: any) => r.belowMin && <Badge tone="red">Abaixo do mínimo</Badge> },
        ]} />
      )}
      {list.data && <Pagination page={list.page} pageSize={list.pageSize} total={list.data.total} onPage={list.setPage} />}
    </Card>
  );
}

function Movements() {
  const can = usePerm();
  const [type, setType] = useState('');
  const list = useList('/stock/movements', { type }, 50);
  const [rev, setRev] = useState<any>(null);
  const reverse = useAction((reason: string) => api(`/stock/movements/${rev.id}/reverse`, { body: { reason } }), { success: 'Movimentação estornada', invalidate: ['/stock/movements', '/stock/balances'], onSuccess: () => setRev(null) });
  return (
    <Card>
      <Select className="mb-3 max-w-60" value={type} onChange={(e) => setType(e.target.value)}><option value="">Todos os tipos</option>{Object.entries(MOVEMENT_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
      {list.isLoading ? <Spinner /> : (
        <DataTable rows={list.data?.items ?? []} empty={<Empty title="Nenhuma movimentação" />} columns={[
          { key: 'createdAt', label: 'Data', render: (m: any) => date(m.createdAt, true) },
          { key: 'product', label: 'Produto', render: (m: any) => m.product?.description },
          { key: 'type', label: 'Tipo', render: (m: any) => MOVEMENT_LABELS[m.type] ?? m.type },
          { key: 'quantity', label: 'Qtd', align: 'right', render: (m: any) => <span className={Number(m.quantity) < 0 ? 'text-danger' : 'text-success'}>{Number(m.quantity) > 0 ? '+' : ''}{num(m.quantity)}</span> },
          { key: 'balanceAfter', label: 'Saldo após', align: 'right', render: (m: any) => num(m.balanceAfter) },
          { key: 'reference', label: 'Documento / justificativa', render: (m: any) => <span className="text-xs">{m.reference}{m.reason ? ` — ${m.reason}` : ''}</span> },
          { key: 'userName', label: 'Usuário' },
          { key: 'a', label: '', render: (m: any) => can('stock.adjust') && ['ADJUSTMENT', 'INVENTORY'].includes(m.originType) && m.type !== 'REVERSAL' && !m.reversalOfId && <Button size="sm" variant="ghost" onClick={() => setRev(m)} title="Estornar"><RotateCcw className="h-4 w-4" /></Button> },
        ]} />
      )}
      {list.data && <Pagination page={list.page} pageSize={list.pageSize} total={list.data.total} onPage={list.setPage} />}
      <ConfirmDialog open={!!rev} requireReason title="Estornar movimentação" confirmLabel="Estornar" danger onClose={() => setRev(null)} loading={reverse.isPending} onConfirm={(r) => reverse.mutate(r)}
        message="Será criado um lançamento inverso. O registro original é mantido no histórico." />
    </Card>
  );
}

function InventoryDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const can = usePerm();
  const { data, refetch } = useQuery({ queryKey: ['inventory', id], queryFn: () => api(`/stock/inventories/${id}`) });
  const [counts, setCounts] = useState<Record<string, string>>({});
  const saveCounts = useAction(() => api(`/stock/inventories/${id}/counts`, { method: 'PUT', body: { items: Object.entries(counts).filter(([, v]) => v !== '').map(([productId, v]) => ({ productId, countedQty: parseDecimal(v) })) } }), { success: 'Contagem salva', onSuccess: () => { setCounts({}); refetch(); } });
  const act = (action: string, msg: string) => useAction(() => api(`/stock/inventories/${id}/${action}`, { body: {} }), { success: msg, invalidate: ['inventories', '/stock/balances'], onSuccess: () => refetch() });
  const submit = act('submit', 'Enviado para aprovação');
  const approve = act('approve', 'Ajustes aprovados e lançados');
  const cancel = act('cancel', 'Inventário cancelado');
  if (!data) return <Modal open onClose={onClose} title="Inventário"><Spinner /></Modal>;
  const open = data.status === 'OPEN';
  return (
    <Modal open onClose={onClose} title={`Inventário #${data.number}`} size="xl" footer={<>
      {['OPEN', 'PENDING_APPROVAL'].includes(data.status) && <Button variant="ghost" onClick={() => cancel.mutate(undefined)}>Cancelar inventário</Button>}
      {open && <Button variant="secondary" loading={saveCounts.isPending} disabled={!Object.keys(counts).length} onClick={() => saveCounts.mutate(undefined)}>Salvar contagem</Button>}
      {open && <Button loading={submit.isPending} onClick={() => submit.mutate(undefined)}>Enviar para aprovação</Button>}
      {data.status === 'PENDING_APPROVAL' && can('stock.inventory.approve') && <Button variant="success" loading={approve.isPending} onClick={() => approve.mutate(undefined)}>Aprovar ajustes</Button>}
    </>}>
      <p className="mb-3 text-sm">Situação: <StatusBadge status={data.status} /> {data.status === 'PENDING_APPROVAL' && !can('stock.inventory.approve') && <span className="text-muted">— aguardando aprovação de um gerente.</span>}</p>
      <DataTable rows={data.items} columns={[
        { key: 'p', label: 'Produto', render: (i: any) => `${i.product?.description} (${i.product?.sku})` },
        { key: 'systemQty', label: 'Sistema', align: 'right', render: (i: any) => num(i.systemQty) },
        { key: 'countedQty', label: 'Contado', align: 'right', render: (i: any) => (open ? <Input className="ml-auto h-8 w-24 text-right" inputMode="decimal" placeholder={i.countedQty ?? ''} value={counts[i.productId] ?? ''} onChange={(e) => setCounts({ ...counts, [i.productId]: e.target.value })} /> : num(i.countedQty)) },
        { key: 'difference', label: 'Divergência', align: 'right', render: (i: any) => (i.difference === null ? '—' : <span className={Number(i.difference) !== 0 ? 'font-semibold text-danger' : ''}>{num(i.difference)}</span>) },
      ]} />
    </Modal>
  );
}

function Inventories() {
  const can = usePerm();
  const { data, isLoading } = useQuery({ queryKey: ['inventories'], queryFn: () => api('/stock/inventories') });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api('/categories') });
  const [newOpen, setNewOpen] = useState(false);
  const [desc, setDesc] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const create = useAction(() => api('/stock/inventories', { body: { description: desc || undefined, categoryId: categoryId || undefined } }), { success: 'Inventário criado', invalidate: ['inventories'], onSuccess: (r: any) => { setNewOpen(false); setOpenId(r.id); } });
  return (
    <Card title="Inventários" actions={can('stock.inventory') && <div className="flex gap-2"><Link href="/inventario"><Button size="sm" variant="secondary">Contar pelo celular</Button></Link><Button size="sm" onClick={() => setNewOpen(true)}><Plus className="h-4 w-4" /> Novo inventário</Button></div>}>
      {isLoading ? <Spinner /> : (
        <DataTable rows={data ?? []} onRowClick={(r) => setOpenId(r.id)} empty={<Empty title="Nenhum inventário" description="Crie uma contagem para comparar o físico com o sistema." />} columns={[
          { key: 'number', label: 'Nº', render: (i: any) => `#${i.number}` }, { key: 'description', label: 'Descrição' },
          { key: 'createdAt', label: 'Criado em', render: (i: any) => date(i.createdAt) }, { key: 'items', label: 'Itens', align: 'right', render: (i: any) => i._count.items },
          { key: 'status', label: 'Situação', render: (i: any) => <StatusBadge status={i.status} /> },
        ]} />
      )}
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="Novo inventário" footer={<Button loading={create.isPending} onClick={() => create.mutate(undefined)}>Criar</Button>}>
        <div className="space-y-3">
          <Field label="Descrição"><Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Ex.: Contagem mensal" /></Field>
          <Field label="Categoria" hint="Vazio = todos os produtos ativos"><Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">Todos</option>{cats.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        </div>
      </Modal>
      {openId && <InventoryDetail id={openId} onClose={() => setOpenId(null)} />}
    </Card>
  );
}

function StockInner() {
  const can = usePerm();
  const params = useSearchParams();
  const [tab, setTab] = useState<'balances' | 'movements' | 'inventories' | 'lots' | 'transfers'>('balances');
  const [adjust, setAdjust] = useState(false);
  const [whOpen, setWhOpen] = useState(false);
  const [transfer, setTransfer] = useState(false);
  return (
    <div>
      <PageHeader title="Estoque" description="Saldos na unidade base, livro de movimentações auditável e inventários."
        actions={<>
          {can('settings.manage') && <Button variant="secondary" onClick={() => setWhOpen(true)}><Warehouse className="h-4 w-4" /> Depósitos</Button>}
          {can('stock.adjust') && <Button variant="secondary" onClick={() => setTransfer(true)}><ArrowRightLeft className="h-4 w-4" /> Transferir</Button>}
          {can('stock.adjust') && <Button onClick={() => setAdjust(true)}><SlidersHorizontal className="h-4 w-4" /> Ajuste / perda</Button>}
        </>} />
      <div className="mb-4 flex gap-1 border-b border-base">
        {([['balances', 'Saldos'], ['movements', 'Movimentações'], ['inventories', 'Inventários'], ['lots', 'Lotes e validade'], ['transfers', 'Transferências']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={cn('flex items-center gap-1 border-b-2 px-4 py-2 text-sm', tab === k ? 'border-brand font-medium text-brand' : 'border-transparent text-muted')}>{k === 'inventories' && <ClipboardCheck className="h-4 w-4" />}{k === 'lots' && <CalendarClock className="h-4 w-4" />}{l}</button>
        ))}
      </div>
      {tab === 'balances' && <Balances initialLow={params.get('lowStock') === 'true'} />}
      {tab === 'movements' && <Movements />}
      {tab === 'inventories' && <Inventories />}
      {tab === 'lots' && <LotsList />}
      {tab === 'transfers' && <TransfersList />}
      {whOpen && <WarehousesDialog onClose={() => setWhOpen(false)} />}
      {transfer && <TransferDialog onClose={() => setTransfer(false)} />}
      {adjust && <AdjustDialog onClose={() => setAdjust(false)} />}
    </div>
  );
}

export default function StockPage() {
  return <Suspense><StockInner /></Suspense>;
}
