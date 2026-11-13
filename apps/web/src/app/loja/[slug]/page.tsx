'use client';
import { useQuery } from '@tanstack/react-query';
import { Bike, CheckCircle2, MapPin, MessageCircle, Minus, Plus, Search, ShoppingBag, Store, X } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { CepInput } from '@/components/lookup-fields';
import { Button, ErrorBox, Field, Input, Select, Spinner, Textarea } from '@/components/ui';
import { api, newKey } from '@/lib/api';
import { brl, cn, maskPhone, num, parseDecimal } from '@/lib/format';
import { waLink } from '@/lib/orders';

const norm = (s?: string | null) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

type CartItem = { productId: string; description: string; unitCode: string; unitName: string; factor: number; price: number; quantity: number; max: number };

export default function StorePage() {
  const { slug } = useParams<{ slug: string }>();
  const { data: store, isLoading, error } = useQuery({ queryKey: ['store', slug], queryFn: () => api(`/public/store/${slug}`), retry: false });
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [units, setUnits] = useState<Record<string, string>>({});
  const [cart, setCart] = useState<CartItem[]>([]);
  const [checkout, setCheckout] = useState(false);
  const [done, setDone] = useState<any>(null);
  const [form, setForm] = useState({ name: '', phone: '', deliveryType: 'DELIVERY', street: '', addressNumber: '', complement: '', district: '', city: '', state: '', zipCode: '', reference: '', payment: 'PIX', changeFor: '', notes: '', website: '' });
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<unknown>();
  const [k, setK] = useState(newKey);

  const categories = useMemo(() => [...new Set((store?.products ?? []).map((p: any) => p.category))] as string[], [store]);
  const products = (store?.products ?? []).filter((p: any) => (!cat || p.category === cat) && (!q || p.description.toLowerCase().includes(q.toLowerCase())));
  const itemsTotal = cart.reduce((a, i) => a + i.price * i.quantity, 0);
  // Taxa por bairro (a loja confirma o valor no servidor ao receber o pedido)
  const zones: any[] = store?.zones ?? [];
  const zone = zones.find((z) => norm(z.district) === norm(form.district));
  const refused = form.deliveryType === 'DELIVERY' && zones.length > 0 && !zone && store?.outsideZones === 'REFUSE' && !!form.district;
  const fee = form.deliveryType === 'DELIVERY' ? Number(zone ? zone.fee : store?.deliveryFee ?? 0) : 0;
  const minValue = Number(form.deliveryType === 'DELIVERY' && zone?.minOrder ? zone.minOrder : store?.minValue ?? 0);
  const count = cart.reduce((a, i) => a + i.quantity, 0);

  function add(p: any, delta: number) {
    const code = units[p.id] ?? p.units[0].code;
    const u = p.units.find((x: any) => x.code === code);
    setCart((c) => {
      const idx = c.findIndex((i) => i.productId === p.id && i.unitCode === code);
      const usedBase = c.filter((i) => i.productId === p.id && i.unitCode !== code).reduce((a, i) => a + i.quantity * i.factor, 0);
      const maxQty = Math.floor((p.maxBaseQuantity - usedBase) / Number(u.factor));
      if (idx < 0) return delta > 0 && maxQty >= 1 ? [...c, { productId: p.id, description: p.description, unitCode: code, unitName: u.name, factor: Number(u.factor), price: Number(u.price), quantity: 1, max: maxQty }] : c;
      const qty = Math.min(maxQty, c[idx].quantity + delta);
      return qty <= 0 ? c.filter((_, i) => i !== idx) : c.map((x, i) => (i === idx ? { ...x, quantity: qty } : x));
    });
  }
  const qtyOf = (p: any) => cart.find((i) => i.productId === p.id && i.unitCode === (units[p.id] ?? p.units[0].code))?.quantity ?? 0;

  async function send() {
    setSending(true);
    setSendError(undefined);
    try {
      const r = await api(`/public/store/${slug}/orders`, {
        body: {
          customerName: form.name, customerPhone: form.phone, deliveryType: form.deliveryType,
          address: form.deliveryType === 'DELIVERY' ? { street: form.street, addressNumber: form.addressNumber || undefined, complement: form.complement || undefined, district: form.district || undefined, city: form.city || undefined, state: form.state || undefined, zipCode: form.zipCode || undefined, reference: form.reference || undefined } : undefined,
          items: cart.map((i) => ({ productId: i.productId, unitCode: i.unitCode, quantity: String(i.quantity) })),
          paymentMethod: form.payment, changeFor: form.payment === 'CASH' && form.changeFor ? parseDecimal(form.changeFor) : undefined,
          notes: form.notes || undefined, idempotencyKey: k, ...(form.website ? { website: form.website } : {}),
        },
      });
      setDone(r);
      setCart([]);
      setCheckout(false);
      setK(newKey());
    } catch (e) {
      setSendError(e);
    } finally {
      setSending(false);
    }
  }

  if (isLoading) return <Spinner label="Carregando cardápio…" />;
  if (error || !store) return <div className="flex min-h-screen items-center justify-center p-6 text-center"><div><Store className="mx-auto h-10 w-10 text-muted" /><p className="mt-2 font-medium">Loja indisponível</p><p className="text-sm text-muted">Este link de pedidos não está ativo.</p></div></div>;

  if (done) {
    const waText = `Olá! Acabei de fazer o pedido *#${done.number}* pelo link.\n\n${done.items.map((i: any) => `• ${num(i.quantity)} ${i.unitCode} ${i.description}`).join('\n')}\n\n*Total: ${brl(done.total)}*\nNome: ${form.name}${done.trackingUrl ? `\nAcompanhar: ${done.trackingUrl}` : ''}`;
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6 text-center">
        <CheckCircle2 className="h-14 w-14 text-success" />
        <h1 className="mt-3 text-xl font-semibold">Pedido #{done.number} enviado!</h1>
        <p className="mt-1 text-sm text-muted">{done.storeName} vai confirmar seu pedido em instantes.</p>
        <div className="mt-4 w-full rounded-xl border border-base bg-surface p-4 text-left text-sm">
          {done.items.map((i: any, idx: number) => <div key={idx} className="flex justify-between"><span>{num(i.quantity)} {i.unitCode} {i.description}</span><span>{brl(i.total)}</span></div>)}
          {Number(done.deliveryFee) > 0 && <div className="flex justify-between text-muted"><span>Entrega</span><span>{brl(done.deliveryFee)}</span></div>}
          <div className="mt-2 flex justify-between border-t border-base pt-2 font-semibold"><span>Total</span><span>{brl(done.total)}</span></div>
        </div>
        {done.trackingUrl && <a className="mt-4 w-full" href={done.trackingUrl}><Button size="lg" className="w-full"><MapPin className="h-5 w-5" /> Acompanhar pedido</Button></a>}
        {done.etaMinutes && <p className="mt-2 text-xs text-muted">Previsão de entrega: cerca de {done.etaMinutes} minutos após a confirmação.</p>}
        {done.whatsapp && <a className="mt-2 w-full" href={waLink(done.whatsapp, waText)} target="_blank" rel="noreferrer"><Button size="lg" className="w-full bg-green-600 hover:bg-green-700"><MessageCircle className="h-5 w-5" /> Avisar a loja pelo WhatsApp</Button></a>}
        <Button variant="ghost" className="mt-2" onClick={() => setDone(null)}>Fazer outro pedido</Button>
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-2xl pb-28">
      <header className="sticky top-0 z-10 border-b border-base bg-surface px-4 py-3">
        <h1 className="text-lg font-semibold">{store.name}</h1>
        {store.message && <p className="text-sm text-muted">{store.message}</p>}
        <p className="text-xs text-muted">{zones.length ? `Entrega a partir de ${brl(Math.min(...zones.map((z) => Number(z.fee))))} (conforme o bairro)` : Number(store.deliveryFee) > 0 ? `Entrega ${brl(store.deliveryFee)}` : 'Entrega grátis'}{minValue > 0 ? ` · pedido mínimo ${brl(minValue)}` : ''}</p>
        <div className="relative mt-2"><Search className="absolute left-3 top-3 h-4 w-4 text-muted" /><Input className="pl-9" placeholder="Buscar produto" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="mt-2 flex gap-1 overflow-x-auto pb-1">
          {['', ...categories].map((c) => <button key={c || 'all'} onClick={() => setCat(c)} className={cn('whitespace-nowrap rounded-full border border-base px-3 py-1 text-xs', cat === c ? 'bg-brand text-white' : 'bg-surface')}>{c || 'Todos'}</button>)}
        </div>
      </header>
      <ul className="divide-y divide-[var(--border)]">
        {products.map((p: any) => {
          const code = units[p.id] ?? p.units[0].code;
          const u = p.units.find((x: any) => x.code === code);
          const inCart = qtyOf(p);
          return (
            <li key={p.id} className="flex items-center gap-3 px-4 py-3">
              {p.imageUrl ? <img src={p.imageUrl} alt="" className="h-14 w-14 rounded-lg object-cover" /> : <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-surface-2"><ShoppingBag className="h-6 w-6 text-muted" /></div>}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{p.description}{p.isKit && <span className="ml-1 rounded bg-brand/10 px-1.5 py-0.5 text-[10px] font-semibold text-brand">COMBO</span>}</p>
                <div className="mt-1 flex items-center gap-2">
                  {p.units.length > 1 ? (
                    <Select className="h-8 w-auto text-xs" value={code} onChange={(e) => setUnits({ ...units, [p.id]: e.target.value })}>{p.units.map((x: any) => <option key={x.code} value={x.code}>{x.name}{Number(x.factor) !== 1 ? ` (${num(x.factor)} ${p.baseUnit})` : ''}</option>)}</Select>
                  ) : <span className="text-xs text-muted">{u.name}</span>}
                  {u.fromPrice && <span className="text-xs text-muted line-through">{brl(u.fromPrice)}</span>}
                  <span className={u.fromPrice ? 'text-sm font-semibold text-success' : 'text-sm font-semibold'}>{brl(u.price)}</span>
                </div>
                {p.tiers?.length > 0 && <p className="mt-0.5 text-[11px] text-success">{p.tiers.map((t: any) => `${t.name}: a partir de ${num(t.minBaseQty)} ${p.baseUnit}, ${brl(t.price)} cada`).join(' · ')}</p>}
              </div>
              {inCart ? (
                <div className="flex items-center gap-2">
                  <button className="rounded-full border border-base p-1.5" onClick={() => add(p, -1)} aria-label="Diminuir"><Minus className="h-4 w-4" /></button>
                  <span className="w-5 text-center text-sm font-semibold">{inCart}</span>
                  <button className="rounded-full bg-brand p-1.5 text-white" onClick={() => add(p, 1)} aria-label="Aumentar"><Plus className="h-4 w-4" /></button>
                </div>
              ) : <button className="rounded-full bg-brand p-2 text-white" onClick={() => add(p, 1)} aria-label={`Adicionar ${p.description}`}><Plus className="h-4 w-4" /></button>}
            </li>
          );
        })}
        {!products.length && <li className="p-8 text-center text-sm text-muted">Nenhum produto encontrado.</li>}
      </ul>

      {count > 0 && !checkout && (
        <div className="fixed inset-x-0 bottom-0 border-t border-base bg-surface p-3">
          <Button size="lg" className="mx-auto flex w-full max-w-2xl justify-between" onClick={() => setCheckout(true)}>
            <span>{count} item(ns)</span><span>Ver pedido · {brl(itemsTotal)}</span>
          </Button>
        </div>
      )}

      {checkout && (
        <div className="fixed inset-0 z-20 overflow-y-auto bg-black/40">
          <div className="mx-auto min-h-screen max-w-2xl bg-[var(--bg)] p-4">
            <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Seu pedido</h2><button onClick={() => setCheckout(false)} aria-label="Fechar"><X className="h-5 w-5" /></button></div>
            <div className="space-y-1 rounded-xl border border-base bg-surface p-3 text-sm">
              {cart.map((i, idx) => <div key={idx} className="flex justify-between"><span>{i.quantity}× {i.description} <span className="text-muted">({i.unitName})</span></span><span>{brl(i.price * i.quantity)}</span></div>)}
              {fee > 0 && <div className="flex justify-between text-muted"><span>Entrega</span><span>{brl(fee)}</span></div>}
              <div className="flex justify-between border-t border-base pt-2 font-semibold"><span>Total</span><span>{brl(itemsTotal + fee)}</span></div>
              {itemsTotal < minValue && <p className="text-xs text-danger">Pedido mínimo de {brl(minValue)} em produtos.</p>}
            </div>
            <div className="mt-4 space-y-3">
              <Field label="Seu nome *"><Input autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="WhatsApp *"><Input inputMode="tel" autoComplete="tel" value={maskPhone(form.phone)} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
              <div className="grid grid-cols-2 gap-2">
                <Button variant={form.deliveryType === 'DELIVERY' ? 'primary' : 'secondary'} onClick={() => setForm({ ...form, deliveryType: 'DELIVERY' })}><Bike className="h-4 w-4" /> Entrega</Button>
                <Button variant={form.deliveryType === 'PICKUP' ? 'primary' : 'secondary'} onClick={() => setForm({ ...form, deliveryType: 'PICKUP' })}><Store className="h-4 w-4" /> Retirar</Button>
              </div>
              {form.deliveryType === 'DELIVERY' && (
                <div className="grid grid-cols-3 gap-2">
                  <Field label="CEP"><CepInput value={form.zipCode} onChange={(v) => setForm({ ...form, zipCode: v })} onData={(c) => setForm((f) => ({ ...f, zipCode: c.zipCode, street: c.street ?? f.street, district: c.district ?? f.district, city: c.city ?? f.city, state: c.state ?? f.state }))} /></Field>
                  <Field label="Rua *" className="col-span-2"><Input value={form.street} onChange={(e) => setForm({ ...form, street: e.target.value })} /></Field>
                  <Field label="Número"><Input value={form.addressNumber} onChange={(e) => setForm({ ...form, addressNumber: e.target.value })} /></Field>
                  <Field label={zones.length ? 'Bairro *' : 'Bairro'} className="col-span-2"><Input list="bairros-atendidos" value={form.district} onChange={(e) => setForm({ ...form, district: e.target.value })} /></Field>
                  {zones.length > 0 && <datalist id="bairros-atendidos">{zones.map((z) => <option key={z.district} value={z.district} />)}</datalist>}
                  {zones.length > 0 && form.district && (
                    <p className={cn('col-span-3 text-xs', refused ? 'text-danger' : 'text-muted')}><MapPin className="mr-1 inline h-3.5 w-3.5" />
                      {refused ? `Ainda não entregamos em ${form.district}. Escolha um bairro da lista ou retire na loja.` : zone ? `Entrega em ${zone.district}: ${Number(zone.fee) > 0 ? brl(zone.fee) : 'grátis'}${zone.etaMinutes ? ` · cerca de ${zone.etaMinutes} min` : ''}` : `Taxa de entrega: ${brl(store.deliveryFee)}`}
                    </p>
                  )}
                  <Field label="Complemento / referência" className="col-span-3"><Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></Field>
                </div>
              )}
              <Field label="Pagamento (na entrega ou retirada)">
                <Select value={form.payment} onChange={(e) => setForm({ ...form, payment: e.target.value })}><option value="PIX">Pix</option><option value="CASH">Dinheiro</option><option value="DEBIT_CARD">Cartão de débito</option><option value="CREDIT_CARD">Cartão de crédito</option></Select>
              </Field>
              {form.payment === 'CASH' && <Field label="Troco para quanto?"><Input inputMode="decimal" value={form.changeFor} onChange={(e) => setForm({ ...form, changeFor: e.target.value })} /></Field>}
              <Field label="Observações"><Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
              {/* Campo invisível anti-robô: pessoas não preenchem */}
              <input tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} name="website" />
              <ErrorBox error={sendError} />
              <Button size="lg" className="w-full" loading={sending} disabled={!form.name || form.phone.replace(/\D/g, '').length < 10 || (form.deliveryType === 'DELIVERY' && (!form.street || (zones.length > 0 && !form.district))) || refused || itemsTotal < minValue} onClick={send}>Enviar pedido · {brl(itemsTotal + fee)}</Button>
              <p className="text-center text-xs text-muted">{store.notice} Seus dados são usados apenas para entregar este pedido.</p>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
