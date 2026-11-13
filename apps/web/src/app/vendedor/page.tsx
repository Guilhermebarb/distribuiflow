'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, CalendarCheck, CloudOff, LogOut, MapPin, Minus, Navigation, Phone, Plus, RotateCcw, Search, ShoppingCart, Target, Trash2, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Logo } from '@/components/logo';
import { useMe, usePerm } from '@/components/providers';
import { Badge, Button, ErrorBox, Field, Input, Modal, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { brl, cn, date, num, parseDecimal } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { waLink } from '@/lib/orders';

/** App do vendedor externo (celular): carteira, visita, pedido e meta. Envios sem sinal ficam numa fila local. */
type CartLine = { productId: string; description: string; unitCode: string; quantity: number; price: number };
type QueueItem = { kind: 'order' | 'visit'; body: any; label: string; at: number };
const QKEY = 'df:field-queue';
const WEEK = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const PAY = [['CASH', 'Dinheiro'], ['PIX', 'Pix'], ['DEBIT_CARD', 'Cartão de débito'], ['CREDIT_CARD', 'Cartão de crédito'], ['BANK_TRANSFER', 'Transferência'], ['ON_ACCOUNT', 'A prazo (boleto/fiado)']] as const;
const REASONS = ['Estoque ainda cheio', 'Responsável ausente', 'Comprou de outro fornecedor', 'Sem dinheiro no momento', 'Estabelecimento fechado'];

const ref = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const loadQueue = (): QueueItem[] => { try { return JSON.parse(localStorage.getItem(QKEY) || '[]'); } catch { return []; } };
const saveQueue = (q: QueueItem[]) => { try { localStorage.setItem(QKEY, JSON.stringify(q)); } catch { /* armazenamento indisponível */ } };
/** Sem conexão ou servidor fora do ar: guarda para enviar depois. Erro de regra (limite, estoque…) não. */
const isOffline = (e: unknown) => !(e instanceof ApiError) || e.status >= 502;
const getGeo = () => new Promise<{ latitude: number; longitude: number } | null>((res) => {
  try { navigator.geolocation?.getCurrentPosition((p) => res({ latitude: p.coords.latitude, longitude: p.coords.longitude }), () => res(null), { timeout: 6000, maximumAge: 120_000 }); } catch { res(null); }
});

function useQueue(onSent: () => void) {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const toast = useToast();
  // Refs: a função de envio fica estável (o intervalo e o evento "online" não são recriados a cada tela).
  const toastRef = useRef(toast);
  const sentRef = useRef(onSent);
  toastRef.current = toast;
  sentRef.current = onSent;
  const busy = useRef(false);
  useEffect(() => setQueue(loadQueue()), []);
  const flush = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
    const q = loadQueue();
    if (!q.length) return;
    const rest: QueueItem[] = [];
    let sent = 0;
    for (const item of q) {
      try { await api(item.kind === 'order' ? '/field/orders' : '/field/visits', { body: item.body }); sent++; } catch (e) {
        if (isOffline(e)) rest.push(item);
        else toastRef.current.error(`${item.label}: ${(e as Error).message}`);
      }
    }
    saveQueue(rest);
    setQueue(rest);
    if (sent) { toastRef.current.success(`${sent} envio(s) pendente(s) enviado(s)`); sentRef.current(); }
    } finally { busy.current = false; }
  }, []);
  useEffect(() => {
    const t = setInterval(flush, 20_000);
    window.addEventListener('online', flush);
    flush();
    return () => { clearInterval(t); window.removeEventListener('online', flush); };
  }, [flush]);
  const push = (item: QueueItem) => { const q = [...loadQueue(), item]; saveQueue(q); setQueue(q); };
  return { queue, push, flush };
}

function OrderScreen({ customer, onBack, onDone, push }: { customer: any; onBack: () => void; onDone: (msg: string) => void; push: (i: QueueItem) => void }) {
  const ficha = useQuery({ queryKey: ['field-customer', customer.id], queryFn: () => api(`/field/customers/${customer.id}`) });
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const catalog = useQuery({ queryKey: ['field-catalog', customer.id, dq], queryFn: () => api('/field/catalog', { query: { q: dq, customerId: customer.id } }), enabled: dq.length >= 2 });
  const [cart, setCart] = useState<CartLine[]>([]);
  const [pay, setPay] = useState('CASH');
  const [notes, setNotes] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [noOrder, setNoOrder] = useState(false);
  const [reason, setReason] = useState('');
  const f = ficha.data;
  const total = cart.reduce((a, l) => a + l.quantity * l.price, 0);
  const add = (p: any, u: any) => setCart((c) => {
    const i = c.findIndex((l) => l.productId === p.id && l.unitCode === u.code);
    if (i >= 0) return c.map((l, j) => (j === i ? { ...l, quantity: l.quantity + 1 } : l));
    return [...c, { productId: p.id, description: p.description, unitCode: u.code, quantity: 1, price: Number(u.price) }];
  });
  const setQty = (i: number, v: number) => setCart((c) => (v <= 0 ? c.filter((_, j) => j !== i) : c.map((l, j) => (j === i ? { ...l, quantity: v } : l))));
  const repeat = (o: any) => setCart(o.items.map((i: any) => ({ productId: i.productId, description: i.description, unitCode: i.unitCode, quantity: Number(i.quantity), price: Number(i.unitPrice) })));
  async function send() {
    setSending(true); setError(null);
    const body = { customerId: customer.id, items: cart.map((l) => ({ productId: l.productId, unitCode: l.unitCode, quantity: String(l.quantity) })), paymentMethod: pay, notes: notes || undefined, clientRef: ref(), ...((await getGeo()) ?? {}) };
    try {
      const o = await api('/field/orders', { body });
      onDone(`Pedido #${o.number} enviado: ${brl(o.total)}`);
    } catch (e) {
      if (isOffline(e)) { push({ kind: 'order', body, label: `Pedido de ${customer.name}`, at: Date.now() }); onDone('Sem sinal: o pedido foi guardado e será enviado sozinho quando a conexão voltar.'); }
      else setError(e);
    } finally { setSending(false); }
  }
  async function sendVisit() {
    const body = { customerId: customer.id, reason, clientRef: ref(), ...((await getGeo()) ?? {}) };
    try { await api('/field/visits', { body }); onDone('Visita registrada'); } catch (e) {
      if (isOffline(e)) { push({ kind: 'visit', body, label: `Visita a ${customer.name}`, at: Date.now() }); onDone('Sem sinal: a visita será enviada quando a conexão voltar.'); } else setError(e);
    }
  }
  return (
    <div className="space-y-3">
      <button onClick={onBack} className="flex items-center gap-1 text-sm text-brand"><ArrowLeft className="h-4 w-4" /> Carteira</button>
      <div className="rounded-xl border border-base bg-surface p-4">
        <p className="text-lg font-bold">{customer.name}</p>
        <p className="text-sm text-muted">{[customer.street, customer.number].filter(Boolean).join(', ')}{customer.district ? ` · ${customer.district}` : ''}</p>
        <div className="mt-2 flex gap-2">
          <a href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent([customer.street, customer.number, customer.district, customer.city].filter(Boolean).join(', '))}`} target="_blank" rel="noreferrer"><Button size="sm" variant="secondary"><Navigation className="h-4 w-4" /> Rota</Button></a>
          {customer.phone && <a href={`tel:${customer.phone}`}><Button size="sm" variant="secondary"><Phone className="h-4 w-4" /> Ligar</Button></a>}
          {customer.phone && <a href={waLink(customer.phone, 'Olá! Aqui é o vendedor da distribuidora.')} target="_blank" rel="noreferrer"><Button size="sm" variant="secondary">WhatsApp</Button></a>}
        </div>
        {f && (
          <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
            <div className="rounded bg-surface-2 p-2">Limite livre<br /><b className={Number(f.creditAvailable) <= 0 ? 'text-danger' : ''}>{brl(f.creditAvailable)}</b></div>
            <div className="rounded bg-surface-2 p-2">Em aberto<br /><b>{brl(f.openAmount)}</b></div>
          </div>
        )}
        {f?.status !== 'ACTIVE' && f && <p className="mt-2 rounded bg-danger/10 p-2 text-sm text-danger">Cliente bloqueado: fale com o escritório antes de vender.</p>}
        {f?.overdue?.length > 0 && <p className="mt-2 rounded bg-warning/10 p-2 text-sm"><AlertTriangle className="mr-1 inline h-4 w-4 text-warning" />{f.overdue.length} conta(s) vencida(s): {f.overdue.map((r: any) => `${brl(r.amount)} (venc. ${date(r.dueDate)})`).join(', ')}</p>}
      </div>

      {f?.lastOrders?.length > 0 && !cart.length && (
        <div className="rounded-xl border border-base bg-surface p-3 text-sm">
          <p className="mb-2 font-medium">Últimos pedidos</p>
          {f.lastOrders.map((o: any) => (
            <div key={o.id} className="flex items-center justify-between gap-2 border-t border-base py-2 first:border-0">
              <span className="min-w-0"><span className="text-xs text-muted">{date(o.createdAt)} · {brl(o.total)}</span><span className="block truncate text-xs">{o.items.map((i: any) => `${num(i.quantity)} ${i.unitCode} ${i.description}`).join(' · ')}</span></span>
              <Button size="sm" variant="secondary" onClick={() => repeat(o)}><RotateCcw className="h-4 w-4" /> Repetir</Button>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-base bg-surface p-3">
        <div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-muted" /><Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar produto (nome, marca ou código)" /></div>
        {catalog.isFetching && <Spinner />}
        <div className="mt-2 space-y-2">
          {catalog.data?.map((p: any) => (
            <div key={p.id} className="rounded-lg border border-base p-2 text-sm">
              <p className="font-medium">{p.description}</p>
              <div className="mt-1 flex flex-wrap gap-2">
                {p.units.map((u: any) => (
                  <button key={u.code} onClick={() => add(p, u)} disabled={u.available <= 0} className={cn('rounded-lg border px-2 py-1 text-xs', u.available > 0 ? 'border-brand text-brand' : 'border-base text-muted line-through')}>
                    + {u.code} {brl(u.price)} <span className="text-muted">({u.available} livre)</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          {dq.length >= 2 && catalog.data && !catalog.data.length && <p className="p-2 text-center text-xs text-muted">Nenhum produto encontrado.</p>}
        </div>
      </div>

      {cart.length > 0 && (
        <div className="space-y-3 rounded-xl border-2 border-brand bg-surface p-3">
          <p className="flex items-center gap-2 font-semibold"><ShoppingCart className="h-4 w-4" /> Pedido</p>
          {cart.map((l, i) => (
            <div key={`${l.productId}-${l.unitCode}`} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1"><span className="block truncate">{l.description}</span><span className="text-xs text-muted">{l.unitCode} · {brl(l.price)}</span></span>
              <Button size="sm" variant="ghost" onClick={() => setQty(i, l.quantity - 1)} aria-label="Menos"><Minus className="h-4 w-4" /></Button>
              <Input className="w-14 text-center" inputMode="numeric" value={String(l.quantity)} onChange={(e) => setQty(i, Number(parseDecimal(e.target.value) || 0))} />
              <Button size="sm" variant="ghost" onClick={() => setQty(i, l.quantity + 1)} aria-label="Mais"><Plus className="h-4 w-4" /></Button>
              <Button size="sm" variant="ghost" onClick={() => setQty(i, 0)} aria-label="Remover"><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
          <p className="text-right text-xl font-bold">{brl(total)}</p>
          <p className="text-right text-xs text-muted">Valor estimado; o total oficial é calculado ao lançar.</p>
          <Field label="Pagamento"><Select value={pay} onChange={(e) => setPay(e.target.value)}>{PAY.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Observação (opcional)"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <Button size="lg" className="w-full" loading={sending} onClick={send}>Enviar pedido</Button>
        </div>
      )}
      <ErrorBox error={error} />
      {!cart.length && <Button variant="secondary" className="w-full" onClick={() => setNoOrder(true)}><XCircle className="h-4 w-4" /> Visitei e não comprou</Button>}
      <Modal open={noOrder} onClose={() => setNoOrder(false)} title="Visita sem pedido" footer={<Button className="w-full" disabled={reason.trim().length < 3} onClick={sendVisit}>Registrar visita</Button>}>
        <div className="mb-2 flex flex-wrap gap-2">{REASONS.map((r) => <button key={r} onClick={() => setReason(r)} className={cn('rounded-full border border-base px-3 py-1 text-xs', reason === r && 'border-brand bg-brand text-white')}>{r}</button>)}</div>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo" />
      </Modal>
    </div>
  );
}

export default function SellerPage() {
  const { data: me, isLoading, error } = useMe();
  const can = usePerm();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const enabled = !!me?.activeTenant && can('field.sell');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const portfolio = useQuery({ queryKey: ['field-portfolio', dq], queryFn: () => api('/field/portfolio', { query: { q: dq } }), enabled, refetchOnWindowFocus: 'always' });
  const summary = useQuery({ queryKey: ['field-me'], queryFn: () => api('/field/me'), enabled, refetchInterval: 60_000 });
  const [current, setCurrent] = useState<any>(null);
  const [onlyToday, setOnlyToday] = useState(true);
  const refresh = useCallback(() => { portfolio.refetch(); summary.refetch(); }, []); // eslint-disable-line
  const { queue, flush, push } = useQueue(refresh);
  useEffect(() => { if (error) router.replace('/login?next=/vendedor'); }, [error, router]);
  const list = useMemo(() => (portfolio.data ?? []).filter((c: any) => !onlyToday || c.today || dq), [portfolio.data, onlyToday, dq]);
  if (isLoading || !me) return <Spinner label="Carregando…" />;
  async function logout() { await api('/auth/logout', { body: {} }).catch(() => {}); qc.clear(); router.push('/login'); }
  const s = summary.data;
  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <header className="sticky top-0 z-10 flex h-14 items-center gap-3 bg-brand-dark px-4 text-white">
        <Logo className="[&_span_span]:text-blue-200" />
        <span className="ml-auto truncate text-sm">{me.user.name}</span>
        <button onClick={logout} aria-label="Sair" className="rounded-lg bg-white/15 p-2"><LogOut className="h-4 w-4" /></button>
      </header>
      <main className="mx-auto max-w-xl space-y-3 p-3 pb-16">
        {!can('field.sell') ? <p className="p-6 text-center text-sm">Seu perfil não é de vendedor externo.</p> : (<>
          {queue.length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-warning/15 p-3 text-sm">
              <span><CloudOff className="mr-1 inline h-4 w-4" />{queue.length} envio(s) aguardando sinal</span>
              <Button size="sm" variant="secondary" onClick={flush}>Tentar agora</Button>
            </div>
          )}
          {current ? (
            <OrderScreen customer={current} push={push} onBack={() => setCurrent(null)} onDone={(msg) => { toast.success(msg); setCurrent(null); refresh(); }} />
          ) : (<>
            {s && (
              <div className="grid grid-cols-3 gap-2 text-center text-sm">
                <div className="rounded-xl bg-surface p-2 shadow-sm"><p className="text-xs text-muted">Hoje</p><p className="font-bold">{brl(s.today.sold)}</p><p className="text-[10px] text-muted">{s.today.orders} pedido(s) · {s.today.visits} visita(s)</p></div>
                <div className="rounded-xl bg-surface p-2 shadow-sm"><p className="text-xs text-muted">No mês</p><p className="font-bold">{brl(s.sold)}</p><p className="text-[10px] text-muted">{s.orders} pedido(s)</p></div>
                <div className="rounded-xl bg-surface p-2 shadow-sm"><p className="text-xs text-muted"><Target className="inline h-3 w-3" /> Meta</p><p className="font-bold">{s.goalPercent != null ? `${s.goalPercent}%` : '—'}</p><p className="text-[10px] text-muted">{s.goal ? brl(s.goal) : 'sem meta'}</p></div>
              </div>
            )}
            <div className="flex gap-2">
              <div className="relative flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-muted" /><Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar na carteira" /></div>
              <Button variant={onlyToday ? 'primary' : 'secondary'} onClick={() => setOnlyToday(!onlyToday)}><CalendarCheck className="h-4 w-4" /> Hoje</Button>
            </div>
            {portfolio.isLoading ? <Spinner /> : !list.length ? (
              <div className="p-8 text-center text-sm text-muted"><MapPin className="mx-auto mb-2 h-8 w-8" />{onlyToday && !dq ? 'Nenhuma visita programada para hoje. Toque em "Hoje" para ver toda a carteira.' : 'Nenhum cliente na sua carteira. Peça ao escritório para montar sua carteira.'}</div>
            ) : list.map((c: any) => (
              <button key={c.id} onClick={() => setCurrent(c)} className="w-full rounded-xl border border-base bg-surface p-3 text-left shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0"><span className="block truncate font-semibold">{c.name}</span><span className="block truncate text-xs text-muted">{[c.street, c.number].filter(Boolean).join(', ')}{c.district ? ` · ${c.district}` : ''}</span></span>
                  {c.visitedToday ? <Badge tone={c.visitedToday === 'ORDER' ? 'green' : 'gray'}>{c.visitedToday === 'ORDER' ? 'Pedido feito' : 'Visitado'}</Badge> : c.today ? <Badge tone="blue">Visitar hoje</Badge> : null}
                </div>
                <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-muted">
                  {c.overdue && <span className="text-danger">conta vencida</span>}
                  {c.status === 'BLOCKED' && <span className="text-danger">bloqueado</span>}
                  <span>{c.daysWithoutOrder == null ? 'nunca comprou' : `último pedido há ${c.daysWithoutOrder} dia(s)`}</span>
                  {c.visitWeekdays?.length > 0 && <span>visita: {c.visitWeekdays.map((d: number) => WEEK[d]).join(', ')}</span>}
                </div>
              </button>
            ))}
          </>)}
        </>)}
      </main>
    </div>
  );
}
