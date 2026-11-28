'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bike, Bell, BellOff, MapPin, MessageCircle, Pencil, Phone, Plus, Printer, RotateCcw, Store, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CepInput } from '@/components/lookup-fields';
import { ProductPicker } from '@/components/product-picker';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { useNewIds } from '@/components/alive';
import { api, ApiError, newKey } from '@/lib/api';
import { brl, cn, date, maskPhone, num, parseDecimal } from '@/lib/format';
import { useAction, useDebounced } from '@/lib/hooks';
import { WhatsappInbox } from '@/components/channels';
import { printText } from '@/lib/printer';
import { addressText, APP_CHANNELS, beep, CHANNELS, channelOf, minutesAgo, ORDER_PAYMENT_LABELS, ORDER_STATUS, orderSummaryText, waLink } from '@/lib/orders';

const COLUMNS: { key: string; title: string; statuses: string[] }[] = [
  { key: 'new', title: 'Novos', statuses: ['NEW'] },
  { key: 'confirmed', title: 'Confirmados', statuses: ['CONFIRMED'] },
  { key: 'preparing', title: 'Em separação', statuses: ['PREPARING'] },
  { key: 'route', title: 'Saiu para entrega', statuses: ['OUT_FOR_DELIVERY'] },
  { key: 'done', title: 'Finalizados hoje', statuses: ['DELIVERED', 'CANCELLED'] },
];
const NEXT_ACTION: Record<string, { status: string; label: string } | undefined> = {
  NEW: { status: 'CONFIRMED', label: 'Confirmar' },
  CONFIRMED: { status: 'PREPARING', label: 'Separar' },
};

type Line = { product: any; unitCode: string; quantity: string };
const blankAddr = { street: '', addressNumber: '', complement: '', district: '', city: '', state: '', zipCode: '', reference: '' };

function unitPrice(p: any, code: string) {
  const u = p.units.find((x: any) => x.code === code);
  if (!u) return 0;
  return u.salePrice ? Number(u.salePrice) : Number(p.salePrice) * Number(u.factor);
}

function NewOrder({ onClose, onCreated, initial }: { onClose: () => void; onCreated: (o: any) => void; initial?: { phone: string; name: string } }) {
  const toast = useToast();
  const [channel, setChannel] = useState('WHATSAPP');
  const [externalRef, setExternalRef] = useState('');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [customer, setCustomer] = useState<any>(null);
  const [lastOrder, setLastOrder] = useState<any>(null);
  const [deliveryType, setDeliveryType] = useState<'DELIVERY' | 'PICKUP'>('DELIVERY');
  const [addr, setAddr] = useState(blankAddr);
  const [lines, setLines] = useState<Line[]>([]);
  const [fee, setFee] = useState('');
  const [feeTouched, setFeeTouched] = useState(false);
  const [discount, setDiscount] = useState('');
  const [payment, setPayment] = useState('CASH');
  const [changeFor, setChangeFor] = useState('');
  const [notes, setNotes] = useState('');
  const [confirm, setConfirm] = useState(true);
  const [k] = useState(newKey);
  const isApp = APP_CHANNELS.includes(channel);
  // Taxa sugerida pelo bairro (tabela em Configurações › Operação); o operador pode mudar.
  const dDistrict = useDebounced(addr.district, 500);
  const feeQuote = useQuery({ queryKey: ['fee-quote', dDistrict], queryFn: () => api('/orders-delivery-fee', { query: { district: dDistrict } }), enabled: deliveryType === 'DELIVERY' && dDistrict.trim().length >= 2 });
  useEffect(() => { if (feeQuote.data?.allowed && !feeTouched) setFee(String(feeQuote.data.fee).replace('.', ',')); }, [feeQuote.data]); // eslint-disable-line
  useEffect(() => { if (isApp) setPayment('PAID_IN_APP'); else if (payment === 'PAID_IN_APP') setPayment('CASH'); }, [channel]); // eslint-disable-line

  // Veio com telefone (WhatsApp ou "Chamar hoje"): já busca o cadastro e o último pedido.
  useEffect(() => { if (initial?.phone) lookupPhone(); }, []); // eslint-disable-line

  async function lookupPhone() {
    if (phone.replace(/\D/g, '').length < 10) return;
    try {
      const r = await api('/orders/customer-by-phone', { query: { phone } });
      setCustomer(r.customer);
      setLastOrder(r.lastOrder);
      if (r.customer) {
        setName(r.customer.name);
        setAddr({ ...blankAddr, street: r.customer.street ?? '', addressNumber: r.customer.number ?? '', district: r.customer.district ?? '', city: r.customer.city ?? '', state: r.customer.state ?? '', zipCode: r.customer.zipCode ?? '' });
      } else if (r.lastOrder) {
        setName(r.lastOrder.customerName);
      }
      if (r.lastOrder?.deliveryType === 'DELIVERY' && r.lastOrder.street) {
        const o = r.lastOrder;
        setAddr({ street: o.street ?? '', addressNumber: o.addressNumber ?? '', complement: o.complement ?? '', district: o.district ?? '', city: o.city ?? '', state: o.state ?? '', zipCode: o.zipCode ?? '', reference: o.reference ?? '' });
      }
      if (!r.customer && !r.lastOrder) toast.success('Telefone sem cadastro: preencha os dados do cliente');
    } catch (e) {
      toast.error(e);
    }
  }

  async function repeatLast() {
    const products = await Promise.all(lastOrder.items.map((i: any) => api(`/products/${i.productId}`).catch(() => null)));
    setLines(lastOrder.items.map((i: any, idx: number) => products[idx] && { product: products[idx], unitCode: i.unitCode, quantity: String(Number(i.quantity)) }).filter(Boolean));
    if (Number(lastOrder.deliveryFee) > 0) setFee(String(lastOrder.deliveryFee));
    setPayment(lastOrder.paymentMethod === 'PAID_IN_APP' && !isApp ? 'CASH' : lastOrder.paymentMethod);
  }

  const itemsTotal = lines.reduce((a, l) => a + unitPrice(l.product, l.unitCode) * Number(parseDecimal(l.quantity) || 0), 0);
  const total = itemsTotal - Number(parseDecimal(discount) || 0) + (deliveryType === 'DELIVERY' ? Number(parseDecimal(fee) || 0) : 0);
  const create = useAction(() => api('/orders', {
    body: {
      channel, externalRef: externalRef || undefined, customerId: customer?.id, customerName: name, customerPhone: phone || undefined, deliveryType,
      address: deliveryType === 'DELIVERY' ? Object.fromEntries(Object.entries(addr).filter(([, v]) => v)) : undefined,
      items: lines.map((l) => ({ productId: l.product.id, unitCode: l.unitCode, quantity: parseDecimal(l.quantity) })),
      deliveryFee: deliveryType === 'DELIVERY' && fee ? parseDecimal(fee) : undefined, discount: discount ? parseDecimal(discount) : undefined,
      paymentMethod: payment, changeFor: payment === 'CASH' && changeFor ? parseDecimal(changeFor) : undefined, notes: notes || undefined, idempotencyKey: k, confirm,
    },
  }), { success: 'Pedido lançado', invalidate: ['orders', 'orders-summary'], onSuccess: onCreated });

  return (
    <Modal open onClose={onClose} title="Novo pedido" size="xl" footer={<>
      <span className="mr-auto self-center text-sm">Itens {brl(itemsTotal)} · <b>Total estimado {brl(total)}</b></span>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> Já confirmar (reserva estoque)</label>
      <Button loading={create.isPending} disabled={!name || !lines.length || (deliveryType === 'DELIVERY' && !addr.street)} onClick={() => create.mutate(undefined)}>Lançar pedido</Button>
    </>}>
      <div className="grid gap-3 md:grid-cols-4">
        <Field label="Canal"><Select value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNELS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</Select></Field>
        {isApp && <Field label={`Nº do pedido no ${channelOf(channel).label}`}><Input value={externalRef} onChange={(e) => setExternalRef(e.target.value)} placeholder="evita lançamento duplicado" /></Field>}
        <Field label="Telefone / WhatsApp" hint="Enter busca cliente e último pedido">
          <div className="flex gap-1">
            <Input autoFocus inputMode="tel" value={maskPhone(phone)} onChange={(e) => setPhone(e.target.value)} onBlur={lookupPhone} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); lookupPhone(); } }} />
            <Button type="button" variant="secondary" onClick={lookupPhone} aria-label="Buscar telefone"><Phone className="h-4 w-4" /></Button>
          </div>
        </Field>
        <Field label="Cliente *" className={isApp ? '' : 'md:col-span-2'}><Input value={name} onChange={(e) => { setName(e.target.value); if (customer && e.target.value !== customer.name) setCustomer(null); }} /></Field>
      </div>
      {(customer || lastOrder) && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 p-2 text-sm">
          {customer ? <Badge tone="green">Cliente cadastrado</Badge> : <Badge>Sem cadastro</Badge>}
          {lastOrder && <span>Último pedido #{lastOrder.number} em {date(lastOrder.createdAt)} · {brl(lastOrder.total)}</span>}
          {lastOrder && <Button size="sm" variant="secondary" onClick={repeatLast}><RotateCcw className="h-4 w-4" /> Repetir último pedido</Button>}
        </div>
      )}

      <div className="mt-4 flex gap-2">
        <Button size="sm" variant={deliveryType === 'DELIVERY' ? 'primary' : 'secondary'} onClick={() => setDeliveryType('DELIVERY')}><Bike className="h-4 w-4" /> Entrega</Button>
        <Button size="sm" variant={deliveryType === 'PICKUP' ? 'primary' : 'secondary'} onClick={() => setDeliveryType('PICKUP')}><Store className="h-4 w-4" /> Retirada</Button>
      </div>
      {deliveryType === 'DELIVERY' && (
        <div className="mt-3 grid gap-2 md:grid-cols-6">
          <Field label="CEP"><CepInput value={addr.zipCode} onChange={(v) => setAddr({ ...addr, zipCode: v })} onData={(c) => setAddr((a) => ({ ...a, zipCode: c.zipCode, street: c.street ?? a.street, district: c.district ?? a.district, city: c.city ?? a.city, state: c.state ?? a.state }))} /></Field>
          <Field label="Rua *" className="md:col-span-3"><Input value={addr.street} onChange={(e) => setAddr({ ...addr, street: e.target.value })} /></Field>
          <Field label="Número"><Input value={addr.addressNumber} onChange={(e) => setAddr({ ...addr, addressNumber: e.target.value })} /></Field>
          <Field label="Complemento"><Input value={addr.complement} onChange={(e) => setAddr({ ...addr, complement: e.target.value })} /></Field>
          <Field label="Bairro" className="md:col-span-2"><Input value={addr.district} onChange={(e) => setAddr({ ...addr, district: e.target.value })} /></Field>
          <Field label="Cidade" className="md:col-span-2"><Input value={addr.city} onChange={(e) => setAddr({ ...addr, city: e.target.value })} /></Field>
          <Field label="Referência" className="md:col-span-2"><Input value={addr.reference} onChange={(e) => setAddr({ ...addr, reference: e.target.value })} /></Field>
        </div>
      )}

      <div className="mt-4"><ProductPicker onPick={(p) => setLines([...lines, { product: p, unitCode: (p.units.find((u: any) => u.forSale && Number(u.factor) > 1) ?? p.units.find((u: any) => u.forSale) ?? p.units[0]).code, quantity: '1' }])} placeholder="Adicionar produto ao pedido…" /></div>
      <div className="mt-2 space-y-1">
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-12 items-center gap-2 rounded-lg border border-base p-2 text-sm">
            <span className="col-span-5">{l.product.description}<span className="block text-xs text-muted">estoque {num(l.product.stock)} {l.product.baseUnit}</span></span>
            <Select className="col-span-2 h-8" value={l.unitCode} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, unitCode: e.target.value } : x)))}>{l.product.units.filter((u: any) => u.forSale).map((u: any) => <option key={u.code} value={u.code}>{u.code}{Number(u.factor) !== 1 ? ` (${num(u.factor)})` : ''}</option>)}</Select>
            <Input className="col-span-2 h-8 text-center" inputMode="decimal" value={l.quantity} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
            <span className="col-span-2 text-right tabular-nums">{brl(unitPrice(l.product, l.unitCode) * Number(parseDecimal(l.quantity) || 0))}</span>
            <button className="col-span-1 justify-self-end text-danger" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remover"><Trash2 className="h-4 w-4" /></button>
          </div>
        ))}
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-4">
        <Field label="Pagamento"><Select value={payment} onChange={(e) => setPayment(e.target.value)}>
          {Object.entries(ORDER_PAYMENT_LABELS).filter(([k2]) => (k2 === 'PAID_IN_APP' ? isApp : true)).map(([k2, v]) => <option key={k2} value={k2}>{v}</option>)}
        </Select></Field>
        {payment === 'CASH' && <Field label="Troco para (R$)"><Input inputMode="decimal" value={changeFor} onChange={(e) => setChangeFor(e.target.value)} /></Field>}
        {deliveryType === 'DELIVERY' && <Field label="Taxa de entrega (R$)" hint={feeQuote.data ? (feeQuote.data.allowed ? (feeQuote.data.zone ? `Tabela: ${feeQuote.data.zone}${feeQuote.data.etaMinutes ? ` · ~${feeQuote.data.etaMinutes} min` : ''}` : 'Taxa padrão (bairro fora da tabela)') : 'Bairro fora da área de entrega') : undefined}><Input inputMode="decimal" value={fee} onChange={(e) => { setFee(e.target.value); setFeeTouched(true); }} /></Field>}
        <Field label="Desconto (R$)"><Input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
        <Field label="Observações" className="md:col-span-4"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: entregar após 18h, cerveja gelada…" /></Field>
      </div>
      {payment === 'ON_ACCOUNT' && !customer && <p className="mt-2 text-xs text-danger">Pedido a prazo exige cliente cadastrado (busque pelo telefone).</p>}
      <p className="mt-2 text-xs text-muted">Valores estimados pela tabela padrão; o total oficial (tabela do cliente, atacado) é calculado ao lançar.</p>
      <ErrorBox error={create.error} />
    </Modal>
  );
}

function printOrder(o: any, store: string) {
  const text = [
    store, '------------------------------', `PEDIDO #${o.number}  ${channelOf(o.channel).label}${o.externalRef ? ` ${o.externalRef}` : ''}`, date(o.createdAt, true),
    '*** NÃO É DOCUMENTO FISCAL ***', '------------------------------', `Cliente: ${o.customerName}`, o.customerPhone ? `Fone: ${maskPhone(o.customerPhone)}` : '', addressText(o),
    '------------------------------', ...o.items.map((i: any) => `${num(i.quantity)} ${i.unitCode}  ${i.description}
   ${brl(i.total)}`), '------------------------------',
    Number(o.deliveryFee) > 0 ? `Entrega: ${brl(o.deliveryFee)}` : '', Number(o.discount) > 0 ? `Desconto: -${brl(o.discount)}` : '', `TOTAL: ${brl(o.total)}`,
    `Pagamento: ${ORDER_PAYMENT_LABELS[o.paymentMethod]}${o.changeFor ? ` · troco p/ ${brl(o.changeFor)}` : ''}`, o.notes ? `Obs.: ${o.notes}` : '',
  ].filter(Boolean).join('\n');
  printText(text).catch((e) => alert(e?.message ?? 'Falha ao imprimir'));
}

/** Editar pedido ainda não despachado: itens, taxa, desconto, pagamento e observações (com motivo). */
function EditOrder({ order, onClose, onSaved }: { order: any; onClose: () => void; onSaved: () => void }) {
  const [lines, setLines] = useState<{ productId: string; description: string; unitCode: string; quantity: string; unitPrice: number; units: any[] }[]>(
    () => order.items.map((i: any) => ({ productId: i.productId, description: i.description, unitCode: i.unitCode, quantity: String(Number(i.quantity)), unitPrice: Number(i.unitPrice), units: [{ code: i.unitCode, name: i.unitCode }] })),
  );
  const [fee, setFee] = useState(Number(order.deliveryFee) ? String(order.deliveryFee).replace('.', ',') : '');
  const [discount, setDiscount] = useState(Number(order.discount) ? String(order.discount).replace('.', ',') : '');
  const [payment, setPayment] = useState(order.paymentMethod);
  const [notes, setNotes] = useState(order.notes ?? '');
  const [reason, setReason] = useState('');
  const itemsTotal = lines.reduce((a, l) => a + l.unitPrice * Number(parseDecimal(l.quantity) || 0), 0);
  const total = itemsTotal - Number(parseDecimal(discount) || 0) + (order.deliveryType === 'DELIVERY' ? Number(parseDecimal(fee) || 0) : 0);
  const save = useAction(() => api(`/orders/${order.id}`, {
    method: 'PATCH',
    body: {
      items: lines.map((l) => ({ productId: l.productId, unitCode: l.unitCode, quantity: parseDecimal(l.quantity) })),
      ...(order.deliveryType === 'DELIVERY' ? { deliveryFee: parseDecimal(fee) || '0' } : {}),
      discount: parseDecimal(discount) || '0', paymentMethod: payment, notes: notes || null, reason,
    },
  }), { success: 'Pedido alterado', invalidate: ['orders', 'orders-summary', '/stock/balances'], onSuccess: onSaved });
  const add = (p: any) => {
    const unit = p.units?.find((u: any) => u.code === p.baseUnit && u.forSale) ?? p.units?.find((u: any) => u.forSale);
    if (!unit) return;
    setLines((ls) => {
      const i = ls.findIndex((l) => l.productId === p.id && l.unitCode === unit.code);
      if (i >= 0) return ls.map((l, k) => (k === i ? { ...l, quantity: String(Number(parseDecimal(l.quantity)) + 1) } : l));
      return [...ls, { productId: p.id, description: p.description, unitCode: unit.code, quantity: '1', unitPrice: unitPrice(p, unit.code), units: p.units.filter((u: any) => u.forSale) }];
    });
  };
  return (
    <Modal open onClose={onClose} title={`Editar pedido #${order.number}`} size="xl" footer={<>
      <Button variant="ghost" onClick={onClose}>Voltar</Button>
      <Button loading={save.isPending} disabled={!lines.length || reason.trim().length < 3} onClick={() => save.mutate(undefined)}>Salvar alterações</Button>
    </>}>
      <div className="space-y-3">
        <ProductPicker onPick={add} placeholder="Adicionar produto…" />
        <div className="divide-y divide-[var(--border)] rounded-lg border border-base">
          {lines.map((l, i) => (
            <div key={`${l.productId}-${l.unitCode}`} className="flex items-center gap-2 p-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{l.description}</span>
              {l.units.length > 1 ? (
                <Select className="w-24" value={l.unitCode} onChange={(e) => setLines((ls) => ls.map((x, k) => (k === i ? { ...x, unitCode: e.target.value } : x)))}>{l.units.map((u: any) => <option key={u.code} value={u.code}>{u.code}</option>)}</Select>
              ) : <span className="w-12 text-muted">{l.unitCode}</span>}
              <Input className="w-20 text-right" inputMode="decimal" value={l.quantity} onChange={(e) => setLines((ls) => ls.map((x, k) => (k === i ? { ...x, quantity: e.target.value } : x)))} aria-label={`Quantidade de ${l.description}`} />
              <span className="w-24 text-right">{brl(l.unitPrice * Number(parseDecimal(l.quantity) || 0))}</span>
              <Button size="sm" variant="ghost" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))} aria-label="Remover item"><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted">Itens que já estavam no pedido mantêm o preço combinado; itens novos entram pelo preço atual (valores aqui são estimativa até salvar).{order.status !== 'NEW' ? ' A reserva de estoque é refeita com as novas quantidades.' : ''}</p>
        <div className="grid gap-3 md:grid-cols-3">
          {order.deliveryType === 'DELIVERY' && <Field label="Taxa de entrega (R$)"><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></Field>}
          <Field label="Desconto (R$)"><Input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
          <Field label="Pagamento"><Select value={payment} onChange={(e) => setPayment(e.target.value)}>{Object.entries(ORDER_PAYMENT_LABELS).filter(([k2]) => (k2 === 'PAID_IN_APP' ? APP_CHANNELS.includes(order.channel) : true)).map(([k2, v]) => <option key={k2} value={k2}>{v}</option>)}</Select></Field>
        </div>
        <Field label="Observações"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <Field label="Motivo da alteração" hint="Fica no histórico do pedido"><Input value={reason} placeholder="Ex.: cliente pediu mais 2 caixas" onChange={(e) => setReason(e.target.value)} /></Field>
        <p className="text-right text-sm">Total estimado: <b>{brl(total)}</b> <span className="text-muted">(antes: {brl(order.total)})</span></p>
        <ErrorBox error={save.error} />
      </div>
    </Modal>
  );
}

function OrderDetail({ id, onClose, waConnected }: { id: string; onClose: () => void; waConnected?: boolean }) {
  const can = usePerm();
  const { data: o, refetch } = useQuery({ queryKey: ['order', id], queryFn: () => api(`/orders/${id}`), refetchInterval: 5_000, refetchIntervalInBackground: true, refetchOnWindowFocus: 'always', staleTime: 0 });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const [cancelOpen, setCancelOpen] = useState(false);
  const [deliverOpen, setDeliverOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [cashReceived, setCashReceived] = useState('');
  const [payMethod, setPayMethod] = useState('');
  const inv = ['orders', 'orders-summary', '/stock/balances'];
  const advance = useAction((status: string) => api(`/orders/${id}/status`, { body: { status } }), { success: 'Pedido atualizado', invalidate: inv, onSuccess: () => refetch() });
  const cancel = useAction((v: string | { reason: string; ifoodReasonCode?: string }) => api(`/orders/${id}/cancel`, { body: typeof v === 'string' ? { reason: v } : v }), { success: 'Pedido cancelado e reserva liberada', invalidate: inv, onSuccess: () => { setCancelOpen(false); refetch(); } });
  const notify = useAction(() => api(`/whatsapp/orders/${id}/notify`, { body: {} }), { success: 'Aviso enviado pelo WhatsApp' });
  const toast = useToast();
  async function copyTracking() {
    try {
      const r = o.trackingToken ? { url: `${window.location.origin}/acompanhar/${o.trackingToken}` } : await api(`/orders/${id}/tracking`, { body: {} });
      await navigator.clipboard?.writeText(r.url);
      toast.success('Link de acompanhamento copiado');
    } catch (e) { toast.error(e); }
  }
  const deliver = useAction(() => {
    const m = payMethod || o.paymentMethod;
    const payments = m === 'PAID_IN_APP' || m === 'ON_ACCOUNT' ? [] : [{ method: m, amount: Number(o.total).toFixed(2), ...(m === 'CASH' && cashReceived ? { cashReceived: parseDecimal(cashReceived) } : {}) }];
    return api(`/orders/${id}/deliver`, { body: { payments, ...(m === 'ON_ACCOUNT' ? { onAccount: { installments: 1, firstDueDays: 30, intervalDays: 30 } } : {}) } });
  }, { success: 'Pedido entregue: venda registrada', invalidate: [...inv, '/sales', 'cash-current'], onSuccess: () => { setDeliverOpen(false); refetch(); } });

  if (!o) return <Modal open onClose={onClose} title="Pedido"><Spinner /></Modal>;
  const store = settings.data?.company?.tradeName || settings.data?.company?.legalName || '';
  const ch = channelOf(o.channel);
  const active = !['DELIVERED', 'CANCELLED'].includes(o.status);
  const next = NEXT_ACTION[o.status];
  const canRoute = ['CONFIRMED', 'PREPARING'].includes(o.status) && o.deliveryType === 'DELIVERY';
  const trackLink = o.trackingToken && typeof window !== 'undefined' ? `\n\nAcompanhe: ${window.location.origin}/acompanhar/${o.trackingToken}` : '';
  const msgConfirm = `Olá, ${o.customerName.split(' ')[0]}! Seu pedido #${o.number} na ${store} foi confirmado ✅\n\n${orderSummaryText(o)}\n\n${o.deliveryType === 'DELIVERY' ? `Entrega em: ${addressText(o)}` : 'Retirada no local.'}${trackLink}`;
  const msgRoute = `Olá, ${o.customerName.split(' ')[0]}! Seu pedido #${o.number} saiu para entrega 🛵\nTotal: ${brl(o.total)} · ${ORDER_PAYMENT_LABELS[o.paymentMethod]}${o.changeFor ? ` (troco para ${brl(o.changeFor)})` : ''}${trackLink}`;
  const deliverError = deliver.error instanceof ApiError && deliver.error.code === 'CASH_NOT_OPEN';
  return (
    <Modal open onClose={onClose} title={`Pedido #${o.number}`} size="xl" footer={<>
      <Button variant="secondary" onClick={() => printOrder(o, store)}><Printer className="h-4 w-4" /> Imprimir</Button>
      <Button variant="secondary" onClick={copyTracking}><MapPin className="h-4 w-4" /> Link de acompanhamento</Button>
      {active && can('orders.manage') && <Button variant="ghost" onClick={() => setCancelOpen(true)}>Cancelar</Button>}
      {['NEW', 'CONFIRMED', 'PREPARING'].includes(o.status) && can('orders.manage') && <Button variant="secondary" onClick={() => setEditOpen(true)}><Pencil className="h-4 w-4" /> Editar</Button>}
      {next && can('orders.manage') && <Button loading={advance.isPending} onClick={() => advance.mutate(next.status)}>{next.label}</Button>}
      {canRoute && can('orders.manage') && <Button variant="secondary" loading={advance.isPending} onClick={() => advance.mutate('OUT_FOR_DELIVERY')}><Bike className="h-4 w-4" /> Saiu para entrega</Button>}
      {['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY'].includes(o.status) && can('sales.create') && <Button variant="success" onClick={() => setDeliverOpen(true)}>Finalizar (entregue)</Button>}
    </>}>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className={cn('rounded px-2 py-0.5 text-xs font-semibold text-white', ch.color)}>{ch.label}</span>
        {o.externalRef && <Badge>{o.externalRef}</Badge>}
        <Badge tone={o.status === 'CANCELLED' ? 'red' : o.status === 'DELIVERED' ? 'green' : 'blue'}>{ORDER_STATUS[o.status]}</Badge>
        <span className="text-muted">{date(o.createdAt, true)} · há {minutesAgo(o.createdAt)}</span>
        {o.saleId && <Link href="/vendas" className="text-brand">venda gerada</Link>}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1 text-sm">
          <p className="font-semibold">{o.customerName}</p>
          {o.customerPhone && <p className="text-muted">{maskPhone(o.customerPhone)}</p>}
          <p className="flex items-start gap-1">{o.deliveryType === 'DELIVERY' ? <MapPin className="mt-0.5 h-4 w-4 shrink-0" /> : <Store className="mt-0.5 h-4 w-4 shrink-0" />}{addressText(o)}</p>
          {o.deliveryType === 'DELIVERY' && o.street && <a className="text-xs text-brand" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addressText(o))}`}>Abrir no mapa</a>}
          <p>Pagamento: <b>{ORDER_PAYMENT_LABELS[o.paymentMethod]}</b>{o.changeFor ? ` · troco para ${brl(o.changeFor)}` : ''}</p>
          {o.notes && <p className="rounded bg-amber-50 p-2 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{o.notes}</p>}
          {o.cancelReason && <p className="text-danger">Cancelado: {o.cancelReason}</p>}
          {o.customerPhone && waConnected && can('orders.manage') && (
            <div className="pt-2"><Button size="sm" variant="secondary" loading={notify.isPending} onClick={() => notify.mutate(undefined)}><MessageCircle className="h-4 w-4 text-green-600" /> Enviar situação pelo WhatsApp oficial</Button></div>
          )}
          {o.customerPhone && active && !waConnected && (
            <div className="flex flex-wrap gap-2 pt-2">
              <a href={waLink(o.customerPhone, msgConfirm)} target="_blank" rel="noreferrer"><Button size="sm" variant="secondary"><MessageCircle className="h-4 w-4 text-green-600" /> Confirmar pelo WhatsApp</Button></a>
              <a href={waLink(o.customerPhone, msgRoute)} target="_blank" rel="noreferrer"><Button size="sm" variant="secondary"><MessageCircle className="h-4 w-4 text-green-600" /> Avisar saída</Button></a>
            </div>
          )}
        </div>
        <div>
          <h3 className="mb-1 text-sm font-semibold">Histórico</h3>
          <ol className="space-y-1 text-xs">
            {o.events.map((e: any) => <li key={e.id}><span className="text-muted">{date(e.createdAt, true)}</span> · <b>{ORDER_STATUS[e.status] ?? e.status}</b>{e.userName ? ` · ${e.userName}` : ''}{e.note ? ` — ${e.note}` : ''}</li>)}
          </ol>
        </div>
      </div>
      <div className="mt-4">
        <DataTable rows={o.items} columns={[
          { key: 'description', label: 'Produto' }, { key: 'q', label: 'Qtd', align: 'right', render: (i: any) => `${num(i.quantity)} ${i.unitCode}` },
          { key: 'unitPrice', label: 'Preço', align: 'right', render: (i: any) => brl(i.unitPrice) }, { key: 'total', label: 'Total', align: 'right', render: (i: any) => brl(i.total) },
          { key: 'stock', label: 'Estoque (livre)', align: 'right', render: (i: any) => <span className={Number(i.stock) - Number(i.reserved) < 0 ? 'text-danger' : 'text-muted'}>{num(i.stock)} ({num(Number(i.stock) - Number(i.reserved))})</span> },
        ]} />
        <div className="mt-2 flex justify-end gap-5 text-sm"><span>Itens {brl(o.itemsTotal)}</span>{Number(o.discount) > 0 && <span>Desconto -{brl(o.discount)}</span>}{Number(o.deliveryFee) > 0 && <span>Entrega {brl(o.deliveryFee)}</span>}<b>Total {brl(o.total)}</b></div>
      </div>
      {editOpen && <EditOrder order={o} onClose={() => setEditOpen(false)} onSaved={() => { setEditOpen(false); refetch(); }} />}
      {o.channel === 'IFOOD' && cancelOpen && <IfoodCancelDialog orderId={id} loading={cancel.isPending} onClose={() => setCancelOpen(false)} onConfirm={(v) => cancel.mutate(v)} />}
      <ConfirmDialog open={cancelOpen && o.channel !== 'IFOOD'} danger requireReason title="Cancelar pedido" confirmLabel="Cancelar pedido" loading={cancel.isPending} onClose={() => setCancelOpen(false)} onConfirm={(r) => cancel.mutate(r)} message="A reserva de estoque será liberada. O pedido fica no histórico como cancelado." />
      <Modal open={deliverOpen} onClose={() => setDeliverOpen(false)} title="Finalizar pedido (entregue)" footer={<Button variant="success" loading={deliver.isPending} onClick={() => deliver.mutate(undefined)}>Confirmar entrega e registrar venda</Button>}>
        <div className="space-y-3 text-sm">
          <p>Total: <b className="text-lg">{brl(o.total)}</b></p>
          <Field label="Como foi pago">
            <Select value={payMethod || o.paymentMethod} onChange={(e) => setPayMethod(e.target.value)}>
              {Object.entries(ORDER_PAYMENT_LABELS).filter(([k2]) => (k2 === 'PAID_IN_APP' ? APP_CHANNELS.includes(o.channel) : true)).map(([k2, v]) => <option key={k2} value={k2}>{v}</option>)}
            </Select>
          </Field>
          {(payMethod || o.paymentMethod) === 'CASH' && <Field label="Valor recebido em dinheiro" hint={cashReceived ? `Troco: ${brl(Number(parseDecimal(cashReceived)) - Number(o.total))}` : o.changeFor ? `Cliente pediu troco para ${brl(o.changeFor)}` : undefined}><Input inputMode="decimal" value={cashReceived} placeholder={o.changeFor ? String(o.changeFor) : ''} onChange={(e) => setCashReceived(e.target.value)} /></Field>}
          {(payMethod || o.paymentMethod) === 'PAID_IN_APP' && <p className="text-xs text-muted">Gera um valor a receber do {channelOf(o.channel).label} (repasse), conciliável quando o dinheiro cair no banco.</p>}
          {(payMethod || o.paymentMethod) === 'ON_ACCOUNT' && <p className="text-xs text-muted">Gera conta a receber do cliente (vencimento em 30 dias), respeitando o limite de crédito.</p>}
          <p className="text-xs text-muted">A venda é registrada no seu caixa aberto, com baixa do estoque reservado.</p>
          {deliverError && <p className="text-sm text-danger">Abra seu caixa para finalizar pedidos. <Link className="underline" href="/caixa">Ir para o caixa</Link></p>}
          {!deliverError && <ErrorBox error={deliver.error} />}
        </div>
      </Modal>
    </Modal>
  );
}

/** Cancelar pedido do iFood: o motivo vem da lista que o iFood aceita para este pedido (afeta os indicadores da loja). */
function IfoodCancelDialog({ orderId, loading, onClose, onConfirm }: { orderId: string; loading: boolean; onClose: () => void; onConfirm: (v: { reason: string; ifoodReasonCode?: string }) => void }) {
  const { data, isLoading } = useQuery({ queryKey: ['ifood-reasons', orderId], queryFn: () => api(`/orders/${orderId}/ifood-cancel-reasons`), staleTime: 0 });
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const chosen = data?.reasons?.find((r: any) => r.code === code);
  const reason = (note.trim() || chosen?.description || '').trim();
  const canSend = data?.available ? !!code && reason.length >= 3 : note.trim().length >= 3;
  return (
    <Modal open onClose={onClose} title="Cancelar pedido do iFood" footer={<>
      <Button variant="ghost" onClick={onClose}>Voltar</Button>
      <Button variant="danger" loading={loading} disabled={!canSend} onClick={() => onConfirm({ reason, ...(data?.available ? { ifoodReasonCode: code } : {}) })}>{data?.available ? 'Cancelar aqui e no iFood' : 'Cancelar só na central'}</Button>
    </>}>
      {isLoading ? <Spinner label="Consultando os motivos no iFood…" /> : (
        <div className="space-y-3 text-sm">
          {data?.available ? <>
            <p className="text-muted">O iFood registra o motivo nos indicadores da sua loja. Escolha o que realmente aconteceu.</p>
            <Field label="Motivo (lista do iFood)">
              <Select value={code} onChange={(e) => setCode(e.target.value)}>
                <option value="">Selecione…</option>
                {data.reasons.map((r: any) => <option key={r.code} value={r.code}>{r.description}</option>)}
              </Select>
            </Field>
          </> : <p className="rounded bg-amber-50 p-2 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{data?.message ?? 'Não foi possível consultar o iFood.'}</p>}
          <Field label={data?.available ? 'Observação (opcional; vai para o iFood e para o histórico)' : 'Motivo (fica no histórico)'}><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={chosen?.description ?? ''} /></Field>
          <p className="text-xs text-muted">A reserva de estoque é liberada e o pedido fica no histórico como cancelado.</p>
        </div>
      )}
    </Modal>
  );
}

function OrderCard({ o, onOpen, isNew }: { o: any; onOpen: () => void; isNew?: boolean }) {
  const ch = channelOf(o.channel);
  const late = o.status === 'NEW' && Date.now() - new Date(o.createdAt).getTime() > 10 * 60_000;
  return (
    <button onClick={onOpen} className={cn('df-flip w-full rounded-lg border border-base bg-surface p-3 text-left shadow-sm transition hover:shadow-md', isNew && 'df-new', o.status === 'NEW' && 'ring-2 ring-brand/60', late && 'ring-danger', o.status === 'CANCELLED' && 'opacity-60')}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">#{o.number}</span>
        <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-semibold text-white', ch.color)}>{ch.label}</span>
      </div>
      <p className="mt-1 truncate text-sm">{o.customerName}</p>
      <p className="truncate text-xs text-muted">{o.items.map((i: any) => `${num(i.quantity)} ${i.unitCode} ${i.description}`).join(', ')}</p>
      <div className="mt-2 flex items-center justify-between text-xs">
        <span className="flex items-center gap-1">{o.deliveryType === 'DELIVERY' ? <Bike className="h-3.5 w-3.5" /> : <Store className="h-3.5 w-3.5" />}<span className={cn(late && 'font-semibold text-danger')}>{minutesAgo(o.createdAt)}</span></span>
        <b className="text-sm">{brl(o.total)}</b>
      </div>
      {o.status === 'CANCELLED' && <p className="mt-1 text-[10px] text-danger">Cancelado</p>}
    </button>
  );
}

export default function OrdersPage() {
  const can = usePerm();
  const toast = useToast();
  const qc = useQueryClient();
  const [channel, setChannel] = useState('');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [inbox, setInbox] = useState(false);
  const [fromChat, setFromChat] = useState<{ phone: string; name: string } | undefined>();
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      if (q.get('novo') === '1') {
        setFromChat({ phone: q.get('telefone') ?? '', name: q.get('nome') ?? '' });
        setCreating(true);
        window.history.replaceState(null, '', '/pedidos');
      }
    } catch { /* sem histórico */ }
  }, []); // eslint-disable-line
  const [sound, setSound] = useState(true);
  const wa = useQuery({ queryKey: ['wa-unread'], queryFn: () => api('/whatsapp/unread'), refetchInterval: 10_000, refetchIntervalInBackground: true, refetchOnWindowFocus: 'always' });
  const known = useRef<Set<string> | null>(null);
  useEffect(() => { try { setSound(localStorage.getItem('df:orders-sound') !== '0'); } catch {} }, []);
  // Ao vivo: consulta a cada 5 s, também com a aba em segundo plano, e na hora em que a aba volta ao foco.
  const { data, isLoading } = useQuery({ queryKey: ['orders', 'board'], queryFn: () => api('/orders', { query: { board: 'true' } }), refetchInterval: 5_000, refetchIntervalInBackground: true, refetchOnWindowFocus: 'always', staleTime: 0 });

  // Alerta de pedido novo (som + aviso) comparando com a última leitura.
  useEffect(() => {
    if (!data) return;
    const ids = new Set<string>(data.filter((o: any) => o.status === 'NEW').map((o: any) => o.id));
    if (known.current) {
      const fresh = data.filter((o: any) => o.status === 'NEW' && !known.current!.has(o.id));
      if (fresh.length) {
        if (sound) beep();
        toast.success(`${fresh.length} novo(s) pedido(s): ${fresh.map((o: any) => `#${o.number} (${channelOf(o.channel).label})`).join(', ')}`);
        qc.invalidateQueries({ queryKey: ['orders-summary'] });
      }
    }
    known.current = ids;
  }, [data]); // eslint-disable-line

  const freshIds = useNewIds(data?.map((o: any) => o.id));
  const filtered = useMemo(() => (data ?? []).filter((o: any) => !channel || o.channel === channel), [data, channel]);
  return (
    <div>
      <PageHeader live title="Central de pedidos" description="WhatsApp, telefone, balcão, link de pedidos e apps de delivery num só lugar, ao vivo."
        actions={<>
          <Select className="w-44" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">Todos os canais</option>{CHANNELS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</Select>
          <Button variant="secondary" onClick={() => { const v = !sound; setSound(v); try { localStorage.setItem('df:orders-sound', v ? '1' : '0'); } catch {} if (v) beep(); }} title="Som de novo pedido">{sound ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}</Button>
          {wa.data?.connected && <Button variant="secondary" onClick={() => setInbox(true)}><MessageCircle className="h-4 w-4 text-green-600" /> WhatsApp{wa.data.unread > 0 && <span className="rounded-full bg-green-600 px-1.5 text-[10px] font-semibold text-white">{wa.data.unread}</span>}</Button>}
          {can('orders.manage') && <Button onClick={() => { setFromChat(undefined); setCreating(true); }}><Plus className="h-4 w-4" /> Novo pedido</Button>}
        </>} />
      {isLoading ? <Spinner /> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
          {COLUMNS.map((col) => {
            const items = filtered.filter((o: any) => col.statuses.includes(o.status));
            const total = items.filter((o: any) => o.status !== 'CANCELLED').reduce((a: number, o: any) => a + Number(o.total), 0);
            return (
              <Card key={col.key} className="bg-surface-2 p-2">
                <div className="mb-2 flex items-center justify-between px-1">
                  <h2 className="text-sm font-semibold">{col.title} <span className="text-muted">({items.length})</span></h2>
                  <span className="text-xs text-muted">{brl(total)}</span>
                </div>
                <div className="space-y-2">
                  {items.map((o: any) => <OrderCard key={o.id} o={o} isNew={freshIds.has(o.id)} onOpen={() => setOpenId(o.id)} />)}
                  {!items.length && <p className="p-4 text-center text-xs text-muted">Nenhum pedido</p>}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {creating && <NewOrder initial={fromChat} onClose={() => setCreating(false)} onCreated={(o) => { setCreating(false); setOpenId(o.id); }} />}
      {openId && <OrderDetail id={openId} waConnected={!!wa.data?.connected} onClose={() => setOpenId(null)} />}
      <WhatsappInbox open={inbox} canManage={can('orders.manage')} onClose={() => { setInbox(false); wa.refetch(); }} onNewOrder={(c) => { setInbox(false); setFromChat(c); setCreating(true); }} />
    </div>
  );
}
