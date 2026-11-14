'use client';
import { useQuery } from '@tanstack/react-query';
import { PackageCheck, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { brl, date, num, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { ProductPicker } from './product-picker';
import { usePerm } from './providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, ErrorBox, Field, Input, Modal, Select, Spinner } from './ui';
import { useWarehouses } from './warehouses';

type Pick = { productId: string; description: string; unitCode: string; units: { code: string; factor: string }[]; baseUnit: string; by?: string; quantity: string; unitPrice: string };

/** Entrada de uma NF-e de fornecedor (importada manualmente ou recebida da SEFAZ) em um clique. */
export function NfeEntry({ accessKey, onClose, onDone }: { accessKey: string; onClose: () => void; onDone?: () => void }) {
  const { data, error, isLoading } = useQuery({ queryKey: ['nfe-import', accessKey], queryFn: () => api(`/purchases/nfe-imports/${accessKey}`) });
  const [picks, setPicks] = useState<Record<number, Pick | null>>({});
  const [warehouseId, setWarehouseId] = useState('');
  const [updateCost, setUpdateCost] = useState(true);
  const wh = useWarehouses();
  useEffect(() => {
    if (!data) return;
    const p: Record<number, Pick | null> = {};
    for (const it of data.items) {
      p[it.index] = it.match ? { productId: it.match.productId, description: it.match.description, unitCode: it.match.unitCode, units: it.match.units, baseUnit: it.match.baseUnit, by: it.match.by, quantity: String(Number(it.quantity)), unitPrice: String(Number(it.unitPrice)) } : null;
    }
    setPicks(p);
  }, [data]);
  const entry = useAction(() => api(`/purchases/nfe-imports/${accessKey}/entry`, {
    body: {
      warehouseId: warehouseId || undefined, updateCost,
      items: Object.entries(picks).filter(([, v]) => v).map(([k, v]) => ({ index: Number(k), productId: v!.productId, unitCode: v!.unitCode, quantity: parseDecimal(v!.quantity), unitPrice: parseDecimal(v!.unitPrice) })),
    },
  }), { success: 'Entrada feita: estoque, custo e contas a pagar atualizados', invalidate: ['/purchases', 'purchase-inbox'], onSuccess: () => { onDone?.(); onClose(); } });
  const missing = data ? data.items.filter((it: any) => !picks[it.index]).length : 0;
  const done = !!data?.purchaseOrder;
  return (
    <Modal open onClose={onClose} title={data ? `NF ${data.number}/${data.series} — ${data.emitter.name}` : 'Nota do fornecedor'} size="xl"
      footer={!done && data && <Button loading={entry.isPending} disabled={missing > 0} onClick={() => entry.mutate(undefined)}><PackageCheck className="h-4 w-4" /> Dar entrada {missing ? `(faltam ${missing})` : ''}</Button>}>
      <ErrorBox error={error} />
      {isLoading || !data ? <Spinner /> : (
        <div className="space-y-4 text-sm">
          {done && <p className="rounded-lg bg-green-50 p-2 text-green-800 dark:bg-green-950/30 dark:text-green-300">Entrada já feita no pedido de compra #{data.purchaseOrder.number}.</p>}
          <div className="grid gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Fornecedor</p><p className="font-medium">{data.supplierName ?? data.emitter.name}</p>{!data.supplierId && <p className="text-xs text-warning">Novo: será cadastrado na entrada</p>}</div>
            <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Emissão</p><p className="font-medium">{data.issuedAt ? date(data.issuedAt) : '—'}</p></div>
            <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Total da nota</p><p className="font-semibold">{brl(data.total)}</p></div>
            <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Parcelas</p><p className="font-medium">{data.installments.length ? data.installments.map((d: any) => `${date(d.dueDate)} ${brl(d.amount)}`).join(' · ') : '1x em 30 dias'}</p></div>
          </div>
          <div className="space-y-2">
            {data.items.map((it: any) => {
              const p = picks[it.index];
              const set = (patch: Partial<Pick>) => setPicks({ ...picks, [it.index]: { ...(p as Pick), ...patch } });
              const factor = Number(p?.units.find((u) => u.code === p.unitCode)?.factor ?? 1);
              return (
                <div key={it.index} className="grid gap-2 rounded-lg border border-base p-3 md:grid-cols-[1.3fr_1.7fr]">
                  <div>
                    <p className="font-medium">{it.description}</p>
                    <p className="text-xs text-muted">Cód. {it.code}{it.ean && it.ean !== 'SEM GTIN' ? ` · EAN ${it.ean}` : ''} · {num(it.quantity)} {it.unit} × {brl(it.unitPrice)} = {brl(it.total)}</p>
                  </div>
                  <div className="space-y-2">
                    {p ? (
                      <div className="flex flex-wrap items-end gap-2">
                        <span className="min-w-0 flex-1 truncate font-medium">{p.description} {p.by && <Badge tone="green">{p.by === 'VINCULO' ? 'já ligado' : p.by}</Badge>}</span>
                        {!done && <Button size="sm" variant="ghost" onClick={() => setPicks({ ...picks, [it.index]: null })}>Trocar</Button>}
                      </div>
                    ) : !done && <ProductPicker placeholder="Escolha o produto do seu cadastro…" onPick={(prod: any) => {
                      const units = prod.units.filter((u: any) => u.forPurchase).map((u: any) => ({ code: u.code, factor: String(u.factor) }));
                      const unitCode = units.find((u: any) => u.code === it.unit)?.code ?? prod.baseUnit;
                      setPicks({ ...picks, [it.index]: { productId: prod.id, description: prod.description, unitCode, units, baseUnit: prod.baseUnit, quantity: String(Number(it.quantity)), unitPrice: String(Number(it.unitPrice)) } });
                    }} />}
                    {p && !done && (
                      <div className="grid grid-cols-3 gap-2">
                        <Field label="Embalagem"><Select value={p.unitCode} onChange={(e) => set({ unitCode: e.target.value })}>{p.units.map((u) => <option key={u.code} value={u.code}>{u.code} ({num(u.factor)})</option>)}</Select></Field>
                        <Field label="Quantidade"><Input inputMode="decimal" value={p.quantity} onChange={(e) => set({ quantity: e.target.value })} /></Field>
                        <Field label="Preço / embalagem"><Input inputMode="decimal" value={p.unitPrice} onChange={(e) => set({ unitPrice: e.target.value })} /></Field>
                        <p className="col-span-3 text-xs text-muted">Entra no estoque: {num(Number(parseDecimal(p.quantity) || 0) * factor)} {p.baseUnit}</p>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {!done && (
            <div className="flex flex-wrap items-end gap-3">
              {(wh.data?.length ?? 0) > 1 && <Field label="Depósito que recebe"><Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}><option value="">Padrão</option>{wh.data!.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>}
              <label className="flex items-center gap-2"><input type="checkbox" checked={updateCost} onChange={(e) => setUpdateCost(e.target.checked)} /> Atualizar o custo dos produtos</label>
              <p className="w-full text-xs text-muted">Na entrada, o sistema cria o pedido de compra, dá entrada no estoque, lança as contas a pagar e lembra os produtos escolhidos para as próximas notas deste fornecedor.</p>
            </div>
          )}
          <ErrorBox error={entry.error} />
        </div>
      )}
    </Modal>
  );
}

const STATUS: Record<string, [string, 'green' | 'blue' | 'yellow' | 'gray' | 'red']> = {
  NEW: ['Aguardando XML', 'yellow'], READY: ['Pronta para entrada', 'blue'], ENTERED: ['Entrada feita', 'green'], DISMISSED: ['Ignorada', 'gray'],
};

/** Notas emitidas por fornecedores contra o CNPJ da empresa (busca automática na SEFAZ). */
export function SupplierInbox() {
  const can = usePerm();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['purchase-inbox'], queryFn: () => api('/purchase-inbox'), refetchInterval: 60_000 });
  const [open, setOpen] = useState<string | null>(null);
  const [reject, setReject] = useState<{ key: string; action: 'desconhecimento' | 'nao_realizada' } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const sync = useAction(() => api('/purchase-inbox/sync', { body: {} }), { success: 'Busca concluída', onSuccess: () => refetch() });
  const settings = useAction((autoCiencia: boolean) => api('/purchase-inbox/settings', { method: 'PUT', body: { autoCiencia } }), { onSuccess: () => refetch() });
  const act = useAction((v: { key: string; action: string; justificativa?: string }) => api(`/purchase-inbox/${v.key}/action`, { body: { action: v.action, justificativa: v.justificativa } }), {
    success: 'Registrado', onSuccess: () => { setReject(null); refetch(); },
  });
  if (isLoading || !data) return <Spinner />;
  const rows = (data.invoices as any[]).filter((r) => showAll || ['NEW', 'READY'].includes(r.status));
  const ready = (data.invoices as any[]).filter((r) => r.status === 'READY').length;
  return (
    <Card title="Notas de fornecedores (SEFAZ)" actions={can('purchases.manage') && data.connected && <Button size="sm" variant="secondary" loading={sync.isPending} onClick={() => sync.mutate(undefined)}><RefreshCw className="h-4 w-4" /> Buscar agora</Button>}>
      {!data.connected ? (
        <Empty title="Conecte a Focus NFe para receber as notas automaticamente" description="Em Configurações › Fiscal. Depois disso, as notas que os fornecedores emitirem para o seu CNPJ aparecem aqui sozinhas, de hora em hora." />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <span className="text-muted">Última busca: {data.lastSyncAt ? date(data.lastSyncAt, true) : 'ainda não feita'} · busca automática de hora em hora</span>
            {ready > 0 && <Badge tone="blue">{ready} pronta(s) para entrada</Badge>}
            {can('purchases.manage') && <label className="flex items-center gap-2"><input type="checkbox" checked={data.autoCiencia} onChange={(e) => settings.mutate(e.target.checked)} /> Dar ciência automaticamente (libera o XML completo)</label>}
            <label className="ml-auto flex items-center gap-2 text-xs"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Mostrar também as já resolvidas</label>
          </div>
          {data.lastError && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Última busca com problema: {data.lastError}</p>}
          {!rows.length ? <Empty title="Nenhuma nota pendente" description="Quando um fornecedor emitir uma NF-e para o seu CNPJ, ela aparece aqui." /> : (
            <DataTable rowKey="accessKey" rows={rows} columns={[
              { key: 'issuedAt', label: 'Emissão', render: (r: any) => (r.issuedAt ? date(r.issuedAt) : '—') },
              { key: 'emitterName', label: 'Fornecedor', render: (r: any) => <span>{r.emitterName}{r.lastError && <span className="block text-xs text-warning">{r.lastError}</span>}</span> },
              { key: 'total', label: 'Valor', align: 'right', render: (r: any) => brl(r.total) },
              { key: 'status', label: 'Situação', render: (r: any) => r.situacao !== 'autorizada' ? <Badge tone="red">{r.situacao === 'cancelada' ? 'Cancelada pelo fornecedor' : 'Denegada'}</Badge> : <Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge> },
              { key: 'actions', label: '', align: 'right', render: (r: any) => (
                <div className="flex flex-wrap justify-end gap-1">
                  {r.status === 'READY' && <Button size="sm" onClick={() => setOpen(r.accessKey)}><PackageCheck className="h-4 w-4" /> Dar entrada</Button>}
                  {r.status === 'ENTERED' && <Button size="sm" variant="ghost" onClick={() => setOpen(r.accessKey)}>Ver</Button>}
                  {can('purchases.manage') && r.status === 'NEW' && r.situacao === 'autorizada' && r.manifestacao === 'nulo' && <Button size="sm" variant="secondary" onClick={() => act.mutate({ key: r.accessKey, action: 'ciencia' })}>Dar ciência</Button>}
                  {can('purchases.manage') && ['NEW', 'READY'].includes(r.status) && <>
                    {r.situacao === 'autorizada' && <Button size="sm" variant="ghost" onClick={() => setReject({ key: r.accessKey, action: 'desconhecimento' })}>Não reconheço</Button>}
                    {r.situacao === 'autorizada' && <Button size="sm" variant="ghost" onClick={() => setReject({ key: r.accessKey, action: 'nao_realizada' })}>Não recebi</Button>}
                    <Button size="sm" variant="ghost" onClick={() => act.mutate({ key: r.accessKey, action: 'ignorar' })}>Ignorar</Button>
                  </>}
                </div>
              ) },
            ]} />
          )}
          <ErrorBox error={sync.error ?? act.error} />
        </div>
      )}
      {open && <NfeEntry accessKey={open} onClose={() => setOpen(null)} onDone={() => refetch()} />}
      <ConfirmDialog open={!!reject}
        title={reject?.action === 'desconhecimento' ? 'Não reconheço esta nota' : 'Operação não realizada'}
        message={reject?.action === 'desconhecimento' ? 'Informa à SEFAZ que a empresa não reconhece esta compra (possível uso indevido do CNPJ). A nota sai da lista.' : 'Informa à SEFAZ que a compra não aconteceu (ex.: mercadoria não entregue, pedido cancelado). Explique o motivo (mínimo de 15 caracteres).'}
        confirmLabel="Registrar na SEFAZ" danger requireReason={reject?.action === 'nao_realizada'} loading={act.isPending}
        onConfirm={(reason: string) => reject && act.mutate({ key: reject.key, action: reject.action, justificativa: reason || undefined })}
        onClose={() => setReject(null)} />
    </Card>
  );
}
