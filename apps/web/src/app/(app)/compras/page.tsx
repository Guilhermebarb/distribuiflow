'use client';
import { useQuery } from '@tanstack/react-query';
import { FileCode2, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ProductPicker } from '@/components/product-picker';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, StatusBadge, Textarea } from '@/components/ui';
import { useWarehouses } from '@/components/warehouses';
import { NfeEntry, SupplierInbox } from '@/components/supplier-invoices';
import { PurchaseSuggestions } from '@/components/purchase-suggestions';
import { api, newKey } from '@/lib/api';
import { brl, date, num, parseDecimal } from '@/lib/format';
import { useAction, useList } from '@/lib/hooks';

type Line = { product: any; unitCode: string; quantity: string; unitPrice: string };

function NewOrder({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const sups = useQuery({ queryKey: ['suppliers-all'], queryFn: () => api('/suppliers', { query: { pageSize: 200 } }) });
  const [supplierId, setSupplierId] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [installments, setInstallments] = useState('1');
  const [firstDueDays, setFirstDueDays] = useState('30');
  const [intervalDays, setIntervalDays] = useState('30');
  const [notes, setNotes] = useState('');
  const total = lines.reduce((a, l) => a + Number(parseDecimal(l.quantity) || 0) * Number(parseDecimal(l.unitPrice) || 0), 0);
  const add = (p: any) => {
    const unit = p.units.find((u: any) => u.forPurchase && Number(u.factor) > 1) ?? p.units[0];
    setLines([...lines, { product: p, unitCode: unit.code, quantity: '1', unitPrice: (Number(p.costPrice) * Number(unit.factor)).toFixed(2) }]);
  };
  const upd = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const save = useAction(() => api('/purchases', {
    body: {
      supplierId, installments: Number(installments), firstDueDays: Number(firstDueDays), intervalDays: Number(intervalDays), notes: notes || undefined,
      items: lines.map((l) => ({ productId: l.product.id, unitCode: l.unitCode, quantity: parseDecimal(l.quantity), unitPrice: parseDecimal(l.unitPrice) })),
    },
  }), { success: 'Pedido de compra criado', invalidate: ['/purchases'], onSuccess: (r: any) => onCreated(r.id) });
  return (
    <Modal open onClose={onClose} title="Novo pedido de compra" size="xl" footer={<><span className="mr-auto self-center font-semibold">Total {brl(total)}</span><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={save.isPending} disabled={!supplierId || !lines.length} onClick={() => save.mutate(undefined)}>Salvar rascunho</Button></>}>
      <div className="grid gap-3 md:grid-cols-4">
        <Field label="Fornecedor *" className="md:col-span-2"><Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}><option value="">Selecione…</option>{sups.data?.items?.filter((s: any) => s.active).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Parcelas"><Input inputMode="numeric" value={installments} onChange={(e) => setInstallments(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2"><Field label="1º venc. (dias)"><Input value={firstDueDays} onChange={(e) => setFirstDueDays(e.target.value)} /></Field><Field label="Intervalo"><Input value={intervalDays} onChange={(e) => setIntervalDays(e.target.value)} /></Field></div>
      </div>
      <div className="mt-4"><ProductPicker onPick={add} placeholder="Adicionar produto ao pedido…" /></div>
      <div className="mt-3 space-y-2">
        {lines.map((l, i) => {
          const unit = l.product.units.find((u: any) => u.code === l.unitCode);
          const base = Number(parseDecimal(l.quantity) || 0) * Number(unit?.factor ?? 1);
          return (
            <div key={i} className="grid grid-cols-2 items-end gap-2 rounded-lg border border-base p-2 md:grid-cols-6">
              <div className="col-span-2 text-sm"><p className="font-medium">{l.product.description}</p><p className="text-xs text-muted">= {num(base)} {l.product.baseUnit}</p></div>
              <Field label="Embalagem"><Select value={l.unitCode} onChange={(e) => upd(i, { unitCode: e.target.value })}>{l.product.units.filter((u: any) => u.forPurchase).map((u: any) => <option key={u.code} value={u.code}>{u.code} ({num(u.factor)})</option>)}</Select></Field>
              <Field label="Quantidade"><Input inputMode="decimal" value={l.quantity} onChange={(e) => upd(i, { quantity: e.target.value })} /></Field>
              <Field label="Preço / embalagem"><Input inputMode="decimal" value={l.unitPrice} onChange={(e) => upd(i, { unitPrice: e.target.value })} /></Field>
              <Button variant="ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remover"><Trash2 className="h-4 w-4" /></Button>
            </div>
          );
        })}
        {!lines.length && <p className="text-sm text-muted">Nenhum item adicionado.</p>}
      </div>
      <Field label="Observações / condições" className="mt-3"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
    </Modal>
  );
}

function OrderDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const can = usePerm();
  const { data, refetch, error } = useQuery({ queryKey: ['/purchases', id], queryFn: () => api(`/purchases/${id}`) });
  const [recv, setRecv] = useState<Record<string, string>>({});
  const [notesMap, setNotesMap] = useState<Record<string, string>>({});
  const [lotMap, setLotMap] = useState<Record<string, { code: string; expiresAt: string }>>({});
  const [warehouseId, setWarehouseId] = useState('');
  const whs = useWarehouses();
  const activeWh = (whs.data?.items ?? []).filter((w: any) => w.active);
  const [invoice, setInvoice] = useState('');
  const [extra, setExtra] = useState('');
  const [updateCost, setUpdateCost] = useState(true);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [rk, setRk] = useState(newKey);
  const approve = useAction(() => api(`/purchases/${id}/approve`, { body: {} }), { success: 'Pedido aprovado', invalidate: ['/purchases'], onSuccess: () => refetch() });
  const cancel = useAction((reason: string) => api(`/purchases/${id}/cancel`, { body: { reason } }), { success: 'Pedido cancelado', invalidate: ['/purchases'], onSuccess: () => { setCancelOpen(false); refetch(); } });
  const receive = useAction(() => api(`/purchases/${id}/receipts`, {
    body: {
      invoiceNumber: invoice || undefined, additionalCosts: parseDecimal(extra) || '0', updateCost, idempotencyKey: rk, warehouseId: warehouseId || undefined,
      items: Object.entries(recv).filter(([, v]) => Number(parseDecimal(v)) > 0).map(([purchaseOrderItemId, v]) => ({ purchaseOrderItemId, quantity: parseDecimal(v), divergenceNote: notesMap[purchaseOrderItemId] || undefined, ...(lotMap[purchaseOrderItemId]?.code ? { lotCode: lotMap[purchaseOrderItemId].code, expiresAt: lotMap[purchaseOrderItemId].expiresAt || undefined } : {}) })),
    },
  }), { success: 'Recebimento registrado: estoque e contas a pagar atualizados', invalidate: ['/purchases', '/stock/balances', '/products'], onSuccess: () => { setRecv({}); setNotesMap({}); setLotMap({}); setInvoice(''); setExtra(''); setRk(newKey()); refetch(); } });

  if (!data) return <Modal open onClose={onClose} title="Pedido"><ErrorBox error={error} /><Spinner /></Modal>;
  const canReceive = can('purchases.receive') && ['APPROVED', 'PARTIALLY_RECEIVED'].includes(data.status);
  return (
    <Modal open onClose={onClose} title={`Pedido de compra #${data.number} — ${data.supplier.name}`} size="xl" footer={<>
      {data.status === 'DRAFT' && can('purchases.manage') && <Button loading={approve.isPending} onClick={() => approve.mutate(undefined)}>Aprovar pedido</Button>}
      {['DRAFT', 'APPROVED'].includes(data.status) && !data.receipts.length && can('purchases.manage') && <Button variant="ghost" onClick={() => setCancelOpen(true)}>Cancelar pedido</Button>}
      {canReceive && <Button variant="success" loading={receive.isPending} disabled={!Object.values(recv).some((v) => Number(parseDecimal(v)) > 0)} onClick={() => receive.mutate(undefined)}>Confirmar recebimento</Button>}
    </>}>
      <div className="mb-3 flex flex-wrap gap-3 text-sm"><StatusBadge status={data.status} /><span>Total {brl(data.itemsTotal)}</span><span className="text-muted">{data.installments}x · 1º venc. em {data.firstDueDays} dias</span></div>
      <p className="mb-3 text-xs text-muted">Fluxo: Pedido → Recebimento → Conferência → Entrada no estoque → Contas a pagar. Cada quantidade só pode ser recebida uma vez.</p>
      <DataTable rows={data.items} columns={[
        { key: 'p', label: 'Produto', render: (i: any) => i.product?.description },
        { key: 'q', label: 'Pedido', align: 'right', render: (i: any) => `${num(i.quantity)} ${i.unitCode}` },
        { key: 'u', label: 'Preço', align: 'right', render: (i: any) => brl(i.unitPrice) },
        { key: 'r', label: 'Recebido (base)', align: 'right', render: (i: any) => `${num(i.receivedBaseQuantity)} / ${num(i.baseQuantity)}` },
        ...(canReceive ? [
          { key: 'in', label: `Receber agora (${'emb.'})`, align: 'right' as const, render: (i: any) => Number(i.pendingBaseQuantity) > 0 ? <Input className="ml-auto h-8 w-24 text-right" inputMode="decimal" placeholder={num(Number(i.pendingBaseQuantity) / Number(i.factor))} value={recv[i.id] ?? ''} onChange={(e) => setRecv({ ...recv, [i.id]: e.target.value })} /> : <Badge tone="green">Completo</Badge> },
          ...(data.items.some((i: any) => i.product?.tracksLots) ? [{ key: 'lot', label: 'Lote e validade', render: (i: any) => i.product?.tracksLots && Number(i.pendingBaseQuantity) > 0 && (
            <div className="flex gap-1">
              <Input className="h-8 w-24" placeholder="Lote *" value={lotMap[i.id]?.code ?? ''} onChange={(e) => setLotMap({ ...lotMap, [i.id]: { code: e.target.value, expiresAt: lotMap[i.id]?.expiresAt ?? '' } })} />
              <Input className="h-8 w-36" type="date" value={lotMap[i.id]?.expiresAt ?? ''} onChange={(e) => setLotMap({ ...lotMap, [i.id]: { code: lotMap[i.id]?.code ?? '', expiresAt: e.target.value } })} aria-label="Validade" />
            </div>
          ) }] : []),
          { key: 'div', label: 'Divergência', render: (i: any) => Number(i.pendingBaseQuantity) > 0 && <Input className="h-8" placeholder="opcional" value={notesMap[i.id] ?? ''} onChange={(e) => setNotesMap({ ...notesMap, [i.id]: e.target.value })} /> },
        ] : []),
      ]} />
      {canReceive && (
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          {activeWh.length > 1 && <Field label="Receber no depósito"><Select value={warehouseId || activeWh.find((w: any) => w.isDefault)?.id} onChange={(e) => setWarehouseId(e.target.value)}>{activeWh.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>}
          <Field label="Nº da NF do fornecedor"><Input value={invoice} onChange={(e) => setInvoice(e.target.value)} /></Field>
          <Field label="Custos adicionais (frete etc.)" hint="Rateado pelo valor dos itens"><Input inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)} /></Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={updateCost} onChange={(e) => setUpdateCost(e.target.checked)} /> Atualizar custo dos produtos</label>
        </div>
      )}
      {!!data.receipts.length && (
        <div className="mt-4"><h3 className="mb-2 text-sm font-semibold">Recebimentos</h3>
          <DataTable rows={data.receipts} columns={[{ key: 'number', label: 'Nº', render: (r: any) => `#${r.number}` }, { key: 'receivedAt', label: 'Data', render: (r: any) => date(r.receivedAt, true) }, { key: 'invoiceNumber', label: 'NF' }, { key: 'total', label: 'Total', align: 'right', render: (r: any) => brl(r.total) }]} />
        </div>
      )}
      {!!data.payables.length && (
        <div className="mt-4"><h3 className="mb-2 text-sm font-semibold">Contas a pagar geradas</h3>
          <DataTable rows={data.payables} columns={[{ key: 'dueDate', label: 'Vencimento', render: (p: any) => date(p.dueDate) }, { key: 'description', label: 'Descrição' }, { key: 'amount', label: 'Valor', align: 'right', render: (p: any) => brl(p.amount) }, { key: 'status', label: 'Situação', render: (p: any) => <StatusBadge status={p.status} /> }]} />
        </div>
      )}
      <ConfirmDialog open={cancelOpen} requireReason danger title="Cancelar pedido" confirmLabel="Cancelar pedido" loading={cancel.isPending} onClose={() => setCancelOpen(false)} onConfirm={(r) => cancel.mutate(r)} message="O pedido será mantido no histórico como cancelado." />
    </Modal>
  );
}

function NfeImport({ onClose }: { onClose: () => void }) {
  const [xml, setXml] = useState('');
  const [result, setResult] = useState<any>();
  const imp = useAction(() => api('/purchases/nfe-import', { body: { xml } }), { onSuccess: setResult });
  const [entry, setEntry] = useState<string | null>(null);
  if (entry) return <NfeEntry accessKey={entry} onClose={onClose} />;
  return (
    <Modal open onClose={onClose} title="Importar XML de NF-e do fornecedor" size="lg" footer={<Button loading={imp.isPending} disabled={!xml} onClick={() => imp.mutate(undefined)}>Analisar XML</Button>}>
      <p className="mb-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Pré-conferência estrutural: valida estrutura, destinatário e associa itens. NÃO verifica assinatura digital nem situação na SEFAZ.</p>
      <input type="file" accept=".xml,text/xml" className="mb-2 text-sm" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setXml(await f.text()); }} />
      {result && (
        <div className="space-y-2 text-sm">
          <p><b>NF {result.number}</b> série {result.series} · {result.emitter.name} · Total {brl(result.total)}</p>
          <p className="text-xs text-muted">Chave {result.accessKey} · {result.supplierId ? 'Fornecedor reconhecido' : 'Fornecedor não cadastrado (CNPJ do emitente)'} · {result.unmatched} item(ns) sem correspondência</p>
          <DataTable rowKey="code" rows={result.items} columns={[
            { key: 'description', label: 'Item na NF' }, { key: 'quantity', label: 'Qtd', align: 'right', render: (i: any) => `${num(i.quantity)} ${i.unit}` },
            { key: 'unitPrice', label: 'Preço', align: 'right', render: (i: any) => brl(i.unitPrice) },
            { key: 'match', label: 'Produto no sistema', render: (i: any) => (i.match ? <span>{i.match.description} <Badge tone="green">{i.match.by}</Badge></span> : <Badge tone="red">Sem correspondência</Badge>) },
          ]} />
          <div className="flex justify-end"><Button onClick={() => setEntry(result.accessKey)}>Escolher produtos e dar entrada</Button></div>
        </div>
      )}
    </Modal>
  );
}

export default function PurchasesPage() {
  const can = usePerm();
  const [status, setStatus] = useState('');
  const list = useList('/purchases', { status });
  const [creating, setCreating] = useState(false);
  const [nfe, setNfe] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState<'pedidos' | 'sugestao' | 'notas'>('pedidos');
  return (
    <div className="space-y-4">
      <PageHeader title="Compras" description="Pedidos a fornecedores, recebimento total ou parcial e conferência."
        actions={can('purchases.manage') && <>
          <Button variant="secondary" onClick={() => setNfe(true)}><FileCode2 className="h-4 w-4" /> Importar XML NF-e</Button>
          <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Novo pedido</Button>
        </>} />
      <div className="flex border-b border-base">
        {([['pedidos', 'Pedidos de compra'], ['sugestao', 'Sugestão de compra'], ['notas', 'Notas de fornecedores (SEFAZ)']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`border-b-2 px-4 py-2 text-sm ${tab === k ? 'border-brand font-medium text-brand' : 'border-transparent text-muted'}`}>{l}</button>
        ))}
      </div>
      {tab === 'sugestao' && <PurchaseSuggestions onCreated={(id) => { setTab('pedidos'); setOpenId(id); }} />}
      {tab === 'notas' ? <SupplierInbox /> : tab === 'pedidos' && <Card>
        <div className="mb-3 flex flex-wrap gap-2">
          <Input className="max-w-xs" placeholder="Buscar fornecedor" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
          <Select className="max-w-48" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todas situações</option>{Object.entries(PO_STATUS).map(([s, l]) => <option key={s} value={s}>{l}</option>)}</Select>
        </div>
        {list.isLoading ? <Spinner /> : (
          <DataTable rows={list.data?.items ?? []} onRowClick={(r) => setOpenId(r.id)} empty={<Empty title="Nenhum pedido de compra" />} columns={[
            { key: 'number', label: 'Nº', render: (p: any) => `#${p.number}` }, { key: 'supplier', label: 'Fornecedor', render: (p: any) => p.supplier.name },
            { key: 'createdAt', label: 'Data', render: (p: any) => date(p.createdAt) }, { key: 'items', label: 'Itens', align: 'right', render: (p: any) => p._count.items },
            { key: 'itemsTotal', label: 'Total', align: 'right', render: (p: any) => brl(p.itemsTotal) }, { key: 'status', label: 'Situação', render: (p: any) => <StatusBadge status={p.status} /> },
          ]} />
        )}
        {list.data && <Pagination page={list.page} pageSize={list.pageSize} total={list.data.total} onPage={list.setPage} />}
      </Card>}
      {creating && <NewOrder onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setOpenId(id); }} />}
      {openId && <OrderDetail id={openId} onClose={() => setOpenId(null)} />}
      {nfe && <NfeImport onClose={() => setNfe(false)} />}
    </div>
  );
}

const PO_STATUS: Record<string, string> = { DRAFT: 'Rascunho', APPROVED: 'Aprovado', PARTIALLY_RECEIVED: 'Receb. parcial', RECEIVED: 'Recebido', CANCELLED: 'Cancelado' };
