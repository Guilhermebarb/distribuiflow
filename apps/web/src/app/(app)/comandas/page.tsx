'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightLeft, ClipboardList, Minus, Plus, Printer, Settings2, Trash2, Users, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ProductPicker } from '@/components/product-picker';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, cn, num, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { printText } from '@/lib/printer';

/** Tempo desde a abertura ("1h05"). */
function since(iso: string) {
  const m = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
}

function TabDetail({ id, onClose, others }: { id: string; onClose: () => void; others: any[] }) {
  const can = usePerm();
  const toast = useToast();
  const { data: t, refetch, isLoading } = useQuery({ queryKey: ['tab', id], queryFn: () => api(`/tabs/${id}`), refetchInterval: 10_000 });
  const [pick, setPick] = useState<any>(null);
  const [unit, setUnit] = useState('');
  const [qty, setQty] = useState('1');
  const [notes, setNotes] = useState('');
  const [cancelIt, setCancelIt] = useState<any>(null);
  const [moving, setMoving] = useState(false);
  const [target, setTarget] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const inv = ['tabs'];
  const add = useAction(() => api(`/tabs/${id}/items`, { body: { items: [{ productId: pick.id, unitCode: unit, quantity: parseDecimal(qty), notes: notes || null }] } }), {
    invalidate: inv, onSuccess: () => { toast.success(`+${qty} ${unit} · ${pick.description}`); setPick(null); setQty('1'); setNotes(''); refetch(); },
  });
  const cancel = useAction((reason: string) => api(`/tabs/${id}/items/${cancelIt.id}/cancel`, { body: { reason } }), { success: 'Item cancelado', invalidate: inv, onSuccess: () => { setCancelIt(null); refetch(); } });
  const people = useAction((n: number) => api(`/tabs/${id}`, { method: 'PUT', body: { people: n } }), { onSuccess: () => refetch() });
  const move = useAction(() => api(`/tabs/${id}/transfer`, { body: { targetId: target, itemIds: sel.length ? sel : undefined } }), {
    success: 'Itens transferidos', invalidate: inv, onSuccess: () => { setMoving(false); setSel([]); refetch(); },
  });
  const empty = useAction(() => api(`/tabs/${id}/cancel`, { body: {} }), { success: 'Comanda cancelada', invalidate: inv, onSuccess: onClose });
  async function print() {
    try { const b = await api(`/tabs/${id}/bill`); await printText(b.text); } catch (e) { toast.error(e); }
  }
  useEffect(() => { if (pick) setUnit(pick.units.find((u: any) => u.code === pick.baseUnit && u.forSale)?.code ?? pick.units.find((u: any) => u.forSale)?.code ?? pick.baseUnit); }, [pick]);
  if (isLoading || !t) return <Spinner />;
  const active = t.items.filter((i: any) => !i.cancelledAt);
  const open = t.status === 'OPEN';
  return (
    <Modal open onClose={onClose} title={`${t.label} · comanda #${t.number}`} size="lg"
      footer={<div className="flex w-full flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={print} disabled={!active.length}><Printer className="h-4 w-4" /> Conta</Button>
        {open && <Button variant="secondary" onClick={() => setMoving(true)} disabled={!active.length || !others.length}><ArrowRightLeft className="h-4 w-4" /> Transferir</Button>}
        {open && !active.length && can('tabs.cancel_item') && <Button variant="ghost" loading={empty.isPending} onClick={() => empty.mutate(undefined)}>Cancelar comanda</Button>}
        {open && can('sales.create') && active.length > 0 && <Link href={`/pdv?tab=${t.id}`} className="ml-auto"><Button><Wallet className="h-4 w-4" /> Fechar no caixa</Button></Link>}
      </div>}>
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-2 text-center text-sm">
          <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Consumo</p><p className="font-semibold">{brl(t.subtotal)}</p></div>
          <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Serviço {num(t.serviceFeePercent)}%</p><p className="font-semibold">{brl(t.serviceFee)}</p></div>
          <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Total</p><p className="text-lg font-bold">{brl(t.totalWithService)}</p></div>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Users className="h-4 w-4" /> Pessoas:
          <Button size="sm" variant="ghost" disabled={!open || t.people <= 1} onClick={() => people.mutate(t.people - 1)} aria-label="Menos pessoas"><Minus className="h-3 w-3" /></Button>
          <b>{t.people}</b>
          <Button size="sm" variant="ghost" disabled={!open} onClick={() => people.mutate(t.people + 1)} aria-label="Mais pessoas"><Plus className="h-3 w-3" /></Button>
          {t.people > 1 && <span className="text-muted">· {brl(Number(t.totalWithService) / t.people)} por pessoa</span>}
        </div>

        {open && (
          <div className="rounded-lg border border-base p-3">
            {!pick ? <ProductPicker autoFocus placeholder="Lançar produto (nome ou código)…" onPick={setPick} /> : (
              <div className="space-y-2">
                <p className="font-medium">{pick.description}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {pick.units.filter((u: any) => u.forSale).map((u: any) => (
                    <button key={u.code} onClick={() => setUnit(u.code)} className={cn('rounded-lg border px-3 py-1.5 text-sm', unit === u.code ? 'border-brand bg-brand text-white' : 'border-base')}>{u.code}{Number(u.factor) !== 1 ? ` (${num(u.factor)})` : ''}</button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="secondary" onClick={() => setQty(String(Math.max(1, Number(parseDecimal(qty) || 1) - 1)))} aria-label="Menos"><Minus className="h-4 w-4" /></Button>
                  <Input className="w-20 text-center text-lg font-semibold" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} aria-label="Quantidade" />
                  <Button variant="secondary" onClick={() => setQty(String(Number(parseDecimal(qty) || 0) + 1))} aria-label="Mais"><Plus className="h-4 w-4" /></Button>
                  <Input className="flex-1" placeholder="Observação (ex.: sem gelo)" value={notes} onChange={(e) => setNotes(e.target.value)} />
                </div>
                <div className="flex gap-2"><Button variant="ghost" onClick={() => setPick(null)}>Cancelar</Button><Button className="flex-1" loading={add.isPending} onClick={() => add.mutate(undefined)}><Plus className="h-4 w-4" /> Lançar</Button></div>
                <ErrorBox error={add.error} />
              </div>
            )}
          </div>
        )}

        <div>
          {!t.items.length ? <p className="py-4 text-center text-sm text-muted">Nada lançado ainda.</p> : t.items.map((i: any) => (
            <div key={i.id} className={cn('flex items-center gap-2 border-b border-base py-2 text-sm', i.cancelledAt && 'text-muted line-through')}>
              {moving && !i.cancelledAt && <input type="checkbox" checked={sel.includes(i.id)} onChange={(e) => setSel(e.target.checked ? [...sel, i.id] : sel.filter((x) => x !== i.id))} aria-label="Transferir este item" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{num(i.quantity)} {i.unitCode} · {i.description}</span>
                <span className="text-xs text-muted no-underline">{i.notes ? `${i.notes} · ` : ''}{i.addedByName} · {since(i.createdAt)}{i.cancelReason ? ` · cancelado: ${i.cancelReason}` : ''}</span>
              </span>
              <span className="tabular-nums">{brl(i.total)}</span>
              {open && !i.cancelledAt && can('tabs.cancel_item') && <Button size="sm" variant="ghost" aria-label="Cancelar item" onClick={() => setCancelIt(i)}><Trash2 className="h-4 w-4 text-danger" /></Button>}
            </div>
          ))}
        </div>

        {moving && (
          <div className="space-y-2 rounded-lg border border-brand p-3">
            <p className="text-sm font-medium">Transferir {sel.length ? `${sel.length} item(ns) marcado(s)` : 'todos os itens (juntar mesas)'} para:</p>
            <div className="flex gap-2">
              <Select className="flex-1" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Escolha a comanda…</option>{others.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>
              <Button disabled={!target} loading={move.isPending} onClick={() => move.mutate(undefined)}>Transferir</Button>
              <Button variant="ghost" onClick={() => { setMoving(false); setSel([]); }}>Cancelar</Button>
            </div>
            <p className="text-xs text-muted">Sem marcar itens, todos vão para a outra comanda e esta é encerrada (juntar mesas).</p>
            <ErrorBox error={move.error} />
          </div>
        )}
      </div>
      <ConfirmDialog open={!!cancelIt} title="Cancelar item" message={cancelIt ? `${num(cancelIt.quantity)} ${cancelIt.unitCode} · ${cancelIt.description} (${brl(cancelIt.total)})` : ''} confirmLabel="Cancelar item" danger requireReason loading={cancel.isPending} onConfirm={(r?: string) => cancel.mutate(r ?? '')} onClose={() => setCancelIt(null)} />
    </Modal>
  );
}

function SettingsModal({ open, onClose, config }: { open: boolean; onClose: () => void; config: any }) {
  const [pct, setPct] = useState(''); const [tables, setTables] = useState('');
  useEffect(() => { if (open && config) { setPct(String(config.serviceFeePercent).replace('.', ',')); setTables(String(config.tables || '')); } }, [open, config]);
  const save = useAction(() => api('/tabs/settings', { method: 'PUT', body: { serviceFeePercent: Number(parseDecimal(pct) || 0), tables: Number(tables || 0) } }), { success: 'Configuração salva', invalidate: ['tabs'], onSuccess: onClose });
  return (
    <Modal open={open} onClose={onClose} title="Configurar comandas" footer={<Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Taxa de serviço (%)" hint="0 = sem taxa. O cliente pode recusar no fechamento."><Input inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></Field>
        <Field label="Quantidade de mesas" hint="Mostra os botões Mesa 1, Mesa 2…"><Input inputMode="numeric" value={tables} onChange={(e) => setTables(e.target.value.replace(/\D/g, ''))} /></Field>
      </div>
      <ErrorBox error={save.error} />
    </Modal>
  );
}

export default function TabsPage() {
  const can = usePerm();
  const { data, isLoading } = useQuery({ queryKey: ['tabs'], queryFn: () => api('/tabs'), refetchInterval: 10_000, refetchIntervalInBackground: true });
  const [openId, setOpenId] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [config, setConfig] = useState(false);
  const create = useAction((label: string) => api('/tabs', { body: { label } }), { invalidate: ['tabs'], onSuccess: (t: any) => { setNewLabel(''); setOpenId(t.id); } });
  if (isLoading || !data) return <Spinner />;
  const tabs: any[] = data.tabs;
  const byLabel = new Map(tabs.map((t) => [t.label.toLowerCase(), t]));
  const tables = Array.from({ length: data.config.tables }, (_, i) => `Mesa ${i + 1}`);
  const others = tabs.filter((t) => t.id !== openId);
  const total = tabs.reduce((a, t) => a + Number(t.subtotal), 0);
  return (
    <div className="space-y-4">
      <PageHeader title="Comandas e mesas" description="Lance o consumo por mesa ou comanda; o fechamento é feito no caixa (PDV)."
        actions={can('settings.manage') && <Button variant="secondary" onClick={() => setConfig(true)}><Settings2 className="h-4 w-4" /> Configurar</Button>} />
      <Card>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (newLabel.trim()) create.mutate(newLabel.trim()); }}>
          <Field label="Abrir comanda" className="min-w-56 flex-1"><Input placeholder="Mesa, número ou nome (ex.: Comanda 12, João)" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} /></Field>
          <Button type="submit" loading={create.isPending} disabled={!newLabel.trim()}><Plus className="h-4 w-4" /> Abrir</Button>
          <span className="ml-auto text-sm text-muted">{tabs.length} aberta(s) · consumo {brl(total)}</span>
        </form>
        <ErrorBox error={create.error} />
      </Card>
      {tables.length > 0 && (
        <Card title="Mesas">
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
            {tables.map((label) => {
              const t = byLabel.get(label.toLowerCase());
              return (
                <button key={label} onClick={() => (t ? setOpenId(t.id) : create.mutate(label))}
                  className={cn('rounded-xl border p-3 text-left transition', t ? 'border-brand bg-brand/10' : 'border-base hover:bg-surface-2')}>
                  <p className="font-semibold">{label.replace('Mesa ', '')}</p>
                  <p className="text-xs text-muted">{t ? `${brl(t.subtotal)} · ${since(t.openedAt)}` : 'livre'}</p>
                </button>
              );
            })}
          </div>
        </Card>
      )}
      <Card title={<span className="flex items-center gap-2"><ClipboardList className="h-4 w-4" /> Abertas</span>}>
        {!tabs.length ? <Empty title="Nenhuma comanda aberta" description="Abra uma comanda acima ou toque numa mesa livre." /> : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {tabs.map((t) => (
              <button key={t.id} onClick={() => setOpenId(t.id)} className="rounded-xl border border-base bg-surface p-3 text-left hover:bg-surface-2">
                <div className="flex items-center justify-between"><p className="font-semibold">{t.label}</p><Badge tone={Date.now() - new Date(t.openedAt).getTime() > 3 * 3600_000 ? 'yellow' : 'blue'}>{since(t.openedAt)}</Badge></div>
                <p className="text-xs text-muted">{t.itemCount} item(ns){t.people > 1 ? ` · ${t.people} pessoas` : ''}</p>
                <p className="mt-1 text-lg font-bold tabular-nums">{brl(t.subtotal)}</p>
              </button>
            ))}
          </div>
        )}
      </Card>
      {openId && <TabDetail id={openId} onClose={() => setOpenId(null)} others={others} />}
      <SettingsModal open={config} onClose={() => setConfig(false)} config={data.config} />
    </div>
  );
}
