'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Bike, CheckCircle2, MapPin, Printer, Route, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { PlanLock } from '@/components/plan-lock';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { brl, cn, date, maskPhone, num, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { addressText, channelOf, ORDER_PAYMENT_LABELS } from '@/lib/orders';

const ROUTE_STATUS: Record<string, { label: string; tone: 'gray' | 'blue' | 'yellow' | 'green' | 'red' }> = {
  PLANNED: { label: 'Montando', tone: 'gray' }, IN_PROGRESS: { label: 'Na rua', tone: 'blue' }, RETURNED: { label: 'Aguardando acerto', tone: 'yellow' },
  SETTLED: { label: 'Acertada', tone: 'green' }, CANCELLED: { label: 'Cancelada', tone: 'red' },
};
const METHOD: Record<string, string> = { CASH: 'Dinheiro', PIX: 'Pix', DEBIT_CARD: 'Débito', CREDIT_CARD: 'Crédito', BANK_TRANSFER: 'Transferência' };

function printManifest(r: any, store: string) {
  const w = window.open('', '_blank', 'width=820,height=900');
  if (!w) return;
  const esc = (s: any) => String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!);
  const stops = r.stops.map((s: any) => `
    <tr><td style="vertical-align:top;font-weight:700">${s.sequence}</td>
    <td><b>#${s.order.number}</b> ${esc(s.order.customerName)}${s.order.customerPhone ? ` · ${esc(maskPhone(s.order.customerPhone))}` : ''}<br>${esc(addressText(s.order))}
    <br><small>${s.order.items.map((i: any) => `${num(i.quantity)} ${esc(i.unitCode)} ${esc(i.description)}`).join(' · ')}</small>${s.order.notes ? `<br><small>Obs.: ${esc(s.order.notes)}</small>` : ''}</td>
    <td style="text-align:right;white-space:nowrap">${brl(s.order.total)}<br><small>${esc(ORDER_PAYMENT_LABELS[s.order.paymentMethod] ?? s.order.paymentMethod)}${s.order.changeFor ? ` · troco p/ ${brl(s.order.changeFor)}` : ''}</small></td>
    <td style="width:110px">&nbsp;</td></tr>`).join('');
  w.document.write(`<html><head><title>Romaneio ${r.number}</title><style>body{font:13px system-ui,sans-serif;margin:24px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #999;padding:6px;text-align:left}h1{font-size:18px;margin:0}small{color:#444}</style></head><body>
    <h1>Romaneio de entrega #${r.number} — ${esc(store)}</h1>
    <p>Entregador: <b>${esc(r.driver?.name ?? '—')}</b>${r.vehicle ? ` · Veículo: ${esc(r.vehicle)}` : ''} · ${r.stops.length} entrega(s) · Total ${brl(r.totals.value)} · ${date(new Date().toISOString(), true)}</p>
    <h2 style="font-size:15px">Carga</h2>
    <table><tr><th>Produto</th><th style="width:120px">Quantidade</th></tr>${r.load.map((l: any) => `<tr><td>${esc(l.description)}</td><td>${num(l.quantity)} ${esc(l.unitCode)}</td></tr>`).join('')}</table>
    <h2 style="font-size:15px">Paradas</h2>
    <table><tr><th>#</th><th>Cliente / endereço / itens</th><th>Valor</th><th>Assinatura</th></tr>${stops}</table>
    <p style="margin-top:32px">Saída: ____:____ &nbsp;&nbsp; Retorno: ____:____ &nbsp;&nbsp; Conferido por: ______________________</p>
  </body></html>`);
  w.document.close();
  w.print();
}

function NewRoute({ onCreated }: { onCreated: (r: any) => void }) {
  const avail = useQuery({ queryKey: ['deliveries-available'], queryFn: () => api('/deliveries/available'), refetchInterval: 10_000 });
  const drivers = useQuery({ queryKey: ['deliveries-drivers'], queryFn: () => api('/deliveries/drivers') });
  const [sel, setSel] = useState<string[]>([]);
  const [driverId, setDriverId] = useState('');
  const [vehicle, setVehicle] = useState('');
  const create = useAction(() => api('/deliveries/routes', { body: { orderIds: sel, driverId: driverId || null, vehicle: vehicle || null } }), {
    success: 'Rota montada', invalidate: ['deliveries-routes', 'deliveries-available'], onSuccess: (r: any) => { setSel([]); onCreated(r); },
  });
  const rows = avail.data ?? [];
  const byDistrict = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const o of rows) { const k = o.district || 'Sem bairro'; m.set(k, [...(m.get(k) ?? []), o]); }
    return [...m.entries()];
  }, [rows]);
  const total = rows.filter((o: any) => sel.includes(o.id)).reduce((a: number, o: any) => a + Number(o.total), 0);
  const toggle = (id: string) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  if (avail.isLoading) return <Spinner />;
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <Card title="Pedidos prontos para entrega" actions={<span className="text-xs text-muted">Confirmados, para entrega, fora de outra rota</span>}>
        {!rows.length ? <p className="p-4 text-center text-sm text-muted">Nenhum pedido confirmado para entrega. Confirme pedidos na <Link href="/pedidos" className="text-brand">Central de pedidos</Link>.</p> : (
          <div className="space-y-4">
            {byDistrict.map(([district, list]) => (
              <div key={district}>
                <div className="mb-1 flex items-center justify-between">
                  <h3 className="text-sm font-semibold"><MapPin className="mr-1 inline h-4 w-4" />{district} <span className="text-muted">({list.length})</span></h3>
                  <button className="text-xs text-brand" onClick={() => { const ids = list.map((o) => o.id); const all = ids.every((i) => sel.includes(i)); setSel(all ? sel.filter((x) => !ids.includes(x)) : [...new Set([...sel, ...ids])]); }}>Marcar bairro</button>
                </div>
                <div className="space-y-1">
                  {list.map((o) => (
                    <label key={o.id} className={cn('flex cursor-pointer items-center gap-3 rounded-lg border border-base px-3 py-2 text-sm', sel.includes(o.id) && 'border-brand bg-brand/5')}>
                      <input type="checkbox" checked={sel.includes(o.id)} onChange={() => toggle(o.id)} />
                      <span className="w-12 font-semibold">#{o.number}</span>
                      <span className="min-w-0 flex-1"><span className="block truncate">{o.customerName}</span><span className="block truncate text-xs text-muted">{[o.street, o.addressNumber].filter(Boolean).join(', ')}</span></span>
                      <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-semibold text-white', channelOf(o.channel).color)}>{channelOf(o.channel).label}</span>
                      <span className="w-20 text-right font-medium">{brl(o.total)}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      <Card title="Nova rota" className="h-fit">
        <div className="space-y-3 text-sm">
          <p><b>{sel.length}</b> pedido(s) · {brl(total)}</p>
          <Field label="Entregador">
            <Select value={driverId} onChange={(e) => setDriverId(e.target.value)}>
              <option value="">Escolher depois</option>
              {drivers.data?.map((d: any) => <option key={d.id} value={d.id}>{d.name}{d.isDriver ? '' : ` (${d.role})`}</option>)}
            </Select>
          </Field>
          {drivers.data && !drivers.data.some((d: any) => d.isDriver) && <p className="text-xs text-muted">Cadastre os entregadores em <Link href="/usuarios" className="text-brand">Usuários</Link> com o perfil <b>Entregador</b>: eles veem só as próprias entregas no celular.</p>}
          <Field label="Veículo (opcional)"><Input value={vehicle} onChange={(e) => setVehicle(e.target.value)} placeholder="Ex.: Fiorino ABC1D23" /></Field>
          <Button className="w-full" disabled={!sel.length} loading={create.isPending} onClick={() => create.mutate(undefined)}><Route className="h-4 w-4" /> Montar rota</Button>
          <ErrorBox error={create.error} />
        </div>
      </Card>
    </div>
  );
}

function RouteDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const can = usePerm();
  const { data: r, refetch } = useQuery({ queryKey: ['delivery-route', id], queryFn: () => api(`/deliveries/routes/${id}`), refetchInterval: 5000, refetchIntervalInBackground: true });
  const drivers = useQuery({ queryKey: ['deliveries-drivers'], queryFn: () => api('/deliveries/drivers') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const inv = ['deliveries-routes', 'deliveries-available', 'orders'];
  const update = useAction((body: any) => api(`/deliveries/routes/${id}`, { method: 'PATCH', body }), { invalidate: inv, onSuccess: () => refetch() });
  const start = useAction(() => api(`/deliveries/routes/${id}/start`, { body: {} }), { success: 'Saída registrada: pedidos em "Saiu para entrega"', invalidate: inv, onSuccess: () => refetch() });
  const cancel = useAction(() => api(`/deliveries/routes/${id}/cancel`, { body: {} }), { success: 'Rota cancelada', invalidate: inv, onSuccess: () => { setConfirmCancel(false); refetch(); } });
  const [cash, setCash] = useState('');
  const [failed, setFailed] = useState<'requeue' | 'cancel'>('requeue');
  const settle = useAction(() => api(`/deliveries/routes/${id}/settle`, { body: { cashReceived: Number(parseDecimal(cash) || 0).toFixed(2), failed } }), { success: 'Acerto concluído: vendas registradas', invalidate: [...inv, '/sales', 'cash-current'], onSuccess: () => refetch() });
  const [confirmCancel, setConfirmCancel] = useState(false);
  if (!r) return <Modal open onClose={onClose} title="Rota"><Spinner /></Modal>;
  const st = ROUTE_STATUS[r.status];
  const move = (i: number, d: number) => { const ids = r.stops.map((s: any) => s.order.id); const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; update.mutate({ orderIds: ids }); };
  const remove = (orderId: string) => update.mutate({ orderIds: r.stops.map((s: any) => s.order.id).filter((x: string) => x !== orderId) });
  const store = settings.data?.company?.tradeName || settings.data?.company?.legalName || '';
  const diff = cash ? Number(parseDecimal(cash)) - Number(r.totals.cash) : null;
  const cashNotOpen = settle.error instanceof ApiError && settle.error.code === 'CASH_NOT_OPEN';
  return (
    <Modal open onClose={onClose} title={`Rota #${r.number}`} size="xl" footer={<>
      <Button variant="secondary" onClick={() => printManifest(r, store)}><Printer className="h-4 w-4" /> Romaneio</Button>
      {['PLANNED', 'IN_PROGRESS'].includes(r.status) && <Button variant="ghost" onClick={() => setConfirmCancel(true)}>Cancelar rota</Button>}
      {r.status === 'PLANNED' && <Button loading={start.isPending} disabled={!r.driver} onClick={() => start.mutate(undefined)}><Bike className="h-4 w-4" /> Dar saída</Button>}
    </>}>
      <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
        <Badge tone={st.tone}>{st.label}</Badge>
        <span>{r.totals.stops} entrega(s) · {brl(r.totals.value)}</span>
        {r.status !== 'PLANNED' && <span className="text-muted">{r.totals.delivered} entregue(s) · {r.totals.failed} não entregue(s) · {r.totals.pending} pendente(s)</span>}
        {r.startedAt && <span className="text-muted">saiu {date(r.startedAt, true)}</span>}
      </div>
      <div className="mb-4 grid gap-3 md:grid-cols-2">
        <Field label="Entregador">
          <Select value={r.driver?.id ?? ''} disabled={['SETTLED', 'CANCELLED'].includes(r.status)} onChange={(e) => update.mutate({ driverId: e.target.value || null })}>
            <option value="">Selecione…</option>
            {drivers.data?.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </Field>
        <Field label="Veículo"><Input defaultValue={r.vehicle ?? ''} disabled={['SETTLED', 'CANCELLED'].includes(r.status)} onBlur={(e) => e.target.value !== (r.vehicle ?? '') && update.mutate({ vehicle: e.target.value || null })} /></Field>
      </div>
      <ErrorBox error={update.error ?? start.error} />
      <div className="space-y-2">
        {r.stops.map((s: any, i: number) => (
          <div key={s.id} className={cn('rounded-lg border border-base p-3 text-sm', s.status === 'DELIVERED' && 'border-success/50 bg-success/5', s.status === 'FAILED' && 'border-danger/50 bg-danger/5')}>
            <div className="flex flex-wrap items-start gap-3">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs font-bold">{s.sequence}</span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">#{s.order.number} · {s.order.customerName} <span className="font-normal text-muted">· {brl(s.order.total)} · {ORDER_PAYMENT_LABELS[s.order.paymentMethod]}</span></p>
                <p className="text-xs text-muted">{addressText(s.order)}</p>
                {s.status === 'DELIVERED' && <p className="df-flip mt-1 text-xs text-success"><CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />Entregue {date(s.deliveredAt, true)}{s.receiverName ? ` a ${s.receiverName}` : ''} · {s.onAccount ? 'a prazo' : s.payments.length ? s.payments.map((p: any) => `${METHOD[p.method]} ${brl(p.amount)}${p.cashReceived ? ` (recebeu ${brl(p.cashReceived)})` : ''}`).join(' + ') : 'pago no app'}{s.latitude && <> · <a className="underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${s.latitude},${s.longitude}`}>local</a></>}{s.hasPhoto && <> · <a className="underline" target="_blank" rel="noreferrer" href={`/api/deliveries/stops/${s.id}/proof/photo`}>foto</a></>}{s.hasSignature && <> · <a className="underline" target="_blank" rel="noreferrer" href={`/api/deliveries/stops/${s.id}/proof/signature`}>assinatura</a></>}</p>}
                {s.status === 'FAILED' && <p className="df-flip mt-1 text-xs text-danger"><XCircle className="mr-1 inline h-3.5 w-3.5" />Não entregue: {s.failReason}</p>}
              </div>
              {r.status === 'PLANNED' && can('deliveries.manage') && (
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Subir"><ArrowUp className="h-4 w-4" /></Button>
                  <Button size="sm" variant="ghost" disabled={i === r.stops.length - 1} onClick={() => move(i, 1)} aria-label="Descer"><ArrowDown className="h-4 w-4" /></Button>
                  <Button size="sm" variant="ghost" disabled={r.stops.length === 1} onClick={() => remove(s.order.id)}>Tirar</Button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      {r.status === 'RETURNED' && (
        <div className="mt-4 rounded-lg border border-brand/40 bg-brand/5 p-4 text-sm">
          <h3 className="mb-2 font-semibold">Acerto da rota</h3>
          <p className="mb-3 text-muted">Cada entrega vira venda no <b>seu caixa aberto</b> (baixa do estoque e financeiro). Pagamentos em cartão/Pix entram nas contas de cada forma; o dinheiro entra no seu caixa.</p>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded bg-surface p-2">Dinheiro esperado<br /><b className="text-lg">{brl(r.totals.cash)}</b></div>
            <Field label="Dinheiro entregue pelo entregador" hint={diff !== null ? (Math.abs(diff) < 0.005 ? 'Confere' : diff < 0 ? `Faltam ${brl(-diff)}` : `Sobram ${brl(diff)}`) : undefined}><Input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} placeholder={String(r.totals.cash).replace('.', ',')} /></Field>
            {r.empties?.length > 0 && (
              <div className="rounded bg-surface p-2">Vazios que o entregador traz
                {r.empties.map((e: any) => <p key={e.containerTypeId}><b className="text-lg">{e.received}</b> {e.name.replace(/\s*\[Exemplo\]/i, '')}{e.received < e.expected && <span className="text-xs text-muted"> (de {e.expected}; o resto fica com os clientes)</span>}</p>)}
              </div>
            )}
            {r.totals.failed > 0 && <Field label="Não entregues"><Select value={failed} onChange={(e) => setFailed(e.target.value as any)}><option value="requeue">Voltar para a fila (nova tentativa)</option><option value="cancel">Cancelar os pedidos</option></Select></Field>}
          </div>
          <Button className="mt-3" variant="success" loading={settle.isPending} disabled={!cash} onClick={() => settle.mutate(undefined)}>Concluir acerto</Button>
          {cashNotOpen ? <p className="mt-2 text-danger">Abra seu caixa para fazer o acerto. <Link className="underline" href="/caixa">Ir para o caixa</Link></p> : <ErrorBox error={settle.error} />}
        </div>
      )}
      {r.status === 'SETTLED' && (
        <div className="mt-4 rounded-lg border border-base p-3 text-sm">
          Acertada em {date(r.settledAt, true)} · dinheiro esperado {brl(r.cashExpected)} · entregue {brl(r.cashReceived)} · <b className={Number(r.cashDifference) < 0 ? 'text-danger' : Number(r.cashDifference) > 0 ? 'text-warning' : 'text-success'}>{Number(r.cashDifference) === 0 ? 'sem diferença' : `diferença ${brl(r.cashDifference)}`}</b>
        </div>
      )}
      <ConfirmDialog open={confirmCancel} danger title="Cancelar rota" confirmLabel="Cancelar rota" loading={cancel.isPending} onClose={() => setConfirmCancel(false)} onConfirm={() => cancel.mutate(undefined)}
        message={r.status === 'PLANNED' ? 'Os pedidos ficam livres para outra rota.' : 'Os pedidos voltam para "Confirmado" na Central (a reserva de estoque continua).'} />
    </Modal>
  );
}

export default function DeliveriesPage() {
  const [tab, setTab] = useState<'new' | 'routes'>('routes');
  const [status, setStatus] = useState('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const routes = useQuery({ queryKey: ['deliveries-routes', status], queryFn: () => api('/deliveries/routes', { query: { status } }), refetchInterval: 10_000 });
  return (
    <div>
      <PageHeader live title="Entregas" description="Monte as rotas, imprima o romaneio, acompanhe as entregas ao vivo e faça o acerto do entregador."
        actions={<div className="flex gap-1">
          <Button variant={tab === 'routes' ? 'primary' : 'secondary'} onClick={() => setTab('routes')}>Rotas</Button>
          <Button variant={tab === 'new' ? 'primary' : 'secondary'} onClick={() => setTab('new')}><Route className="h-4 w-4" /> Montar rota</Button>
        </div>} />
      <PlanLock feature="deliveries" plan="dos planos Pro e Business" what="Entregas e rotas" />
      {tab === 'new' ? <NewRoute onCreated={(r) => { setTab('routes'); setOpenId(r.id); }} /> : (
        <Card actions={<Select className="w-48" value={status} onChange={(e) => setStatus(e.target.value)}><option value="open">Em andamento</option><option value="SETTLED">Acertadas</option><option value="CANCELLED">Canceladas</option><option value="">Todas</option></Select>}>
          {routes.isLoading ? <Spinner /> : (
            <DataTable rows={routes.data ?? []} onRowClick={(r: any) => setOpenId(r.id)} empty={<p className="p-6 text-center text-sm text-muted">Nenhuma rota. Clique em <b>Montar rota</b> para juntar os pedidos confirmados.</p>} columns={[
              { key: 'number', label: 'Rota', render: (r: any) => <b>#{r.number}</b> },
              { key: 'status', label: 'Situação', render: (r: any) => <Badge tone={ROUTE_STATUS[r.status].tone}>{ROUTE_STATUS[r.status].label}</Badge> },
              { key: 'driver', label: 'Entregador', render: (r: any) => r.driver?.name ?? <span className="text-muted">—</span> },
              { key: 'stops', label: 'Entregas', render: (r: any) => <span key={`${r.delivered}-${r.failed}`} className="df-flip inline-block">{`${r.delivered}/${r.stops}${r.failed ? ` · ${r.failed} não entregue(s)` : ''}`}</span> },
              { key: 'createdAt', label: 'Criada', render: (r: any) => date(r.createdAt, true) },
              { key: 'diff', label: 'Diferença', align: 'right', render: (r: any) => r.cashDifference == null ? '' : <span className={Number(r.cashDifference) < 0 ? 'text-danger' : ''}>{brl(r.cashDifference)}</span> },
            ]} />
          )}
        </Card>
      )}
      {openId && <RouteDetail id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}
