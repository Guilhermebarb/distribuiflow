'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCircle2, LogOut, MapPin, MessageCircle, Navigation, Phone, RotateCcw, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Logo } from '@/components/logo';
import { shrinkImage } from '@/components/product-photo';
import { SignaturePad } from '@/components/signature-pad';
import { useMe, usePerm } from '@/components/providers';
import { Badge, Button, ErrorBox, Field, Input, Modal, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, cn, maskPhone, num, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { addressText, ORDER_PAYMENT_LABELS, waLink } from '@/lib/orders';

/** Tela do entregador (celular): só as próprias entregas, com mapa, contato e registro de cada parada. */
const METHODS = [['CASH', 'Dinheiro'], ['PIX', 'Pix'], ['DEBIT_CARD', 'Cartão de débito'], ['CREDIT_CARD', 'Cartão de crédito']] as const;
const ORDER_TO_DOOR: Record<string, string> = { CASH: 'CASH', PIX: 'PIX', DEBIT_CARD: 'DEBIT_CARD', CREDIT_CARD: 'CREDIT_CARD', BANK_TRANSFER: 'PIX' };

function mapsUrl(o: any) {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addressText(o))}`;
}

function DeliverDialog({ stop, onClose, onDone }: { stop: any; onClose: () => void; onDone: () => void }) {
  const o = stop.order;
  const appPaid = o.paymentMethod === 'PAID_IN_APP';
  const [mode, setMode] = useState<string>(o.paymentMethod === 'ON_ACCOUNT' ? 'ON_ACCOUNT' : ORDER_TO_DOOR[o.paymentMethod] ?? 'CASH');
  const [received, setReceived] = useState(o.changeFor ? String(o.changeFor) : '');
  const [receiver, setReceiver] = useState('');
  const [geo, setGeo] = useState<{ latitude: number; longitude: number } | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [signature, setSignature] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  // Vazios (gás/água): quantos o entregador recebeu de cada tipo; padrão = troca completa.
  const containers: { containerTypeId: string; name: string; quantity: string }[] = stop.containers ?? [];
  const [empties, setEmpties] = useState<Record<string, string>>(() => Object.fromEntries(containers.map((c) => [c.containerTypeId, String(Number(c.quantity))])));
  const short = containers.some((c) => Number(parseDecimal(empties[c.containerTypeId] ?? '') || 0) < Number(c.quantity));
  const toast = useToast();
  async function pickPhoto(file?: File) {
    if (!file) return;
    setPhotoBusy(true);
    try { setPhoto(await shrinkImage(file)); } catch (e) { toast.error(e); } finally { setPhotoBusy(false); }
  }
  useEffect(() => {
    try { navigator.geolocation?.getCurrentPosition((p) => setGeo({ latitude: p.coords.latitude, longitude: p.coords.longitude }), () => undefined, { enableHighAccuracy: true, timeout: 8000 }); } catch { /* sem GPS */ }
  }, []);
  const total = Number(o.total);
  const recv = Number(parseDecimal(received) || 0);
  const change = mode === 'CASH' && recv ? recv - total : 0;
  const save = useAction(() => api(`/deliveries/stops/${stop.id}/deliver`, {
    body: {
      payments: appPaid || mode === 'ON_ACCOUNT' ? [] : [{ method: mode, amount: total.toFixed(2), ...(mode === 'CASH' && recv ? { cashReceived: recv.toFixed(2) } : {}) }],
      onAccount: mode === 'ON_ACCOUNT', receiverName: receiver || null, ...(geo ?? {}), photo, signature,
      containerReturns: containers.length ? containers.map((c) => ({ containerTypeId: c.containerTypeId, quantity: String(Number(parseDecimal(empties[c.containerTypeId] ?? '') || 0)) })) : undefined,
    },
  }), { success: 'Entrega registrada', onSuccess: onDone });
  return (
    <Modal open onClose={onClose} title={`Entregar #${o.number}`} footer={<Button variant="success" className="w-full" loading={save.isPending} disabled={photoBusy || (mode === 'CASH' && !!received && change < 0) || (short && !o.customerId)} onClick={() => save.mutate(undefined)}><CheckCircle2 className="h-4 w-4" /> Confirmar entrega</Button>}>
      <div className="space-y-3">
        <p className="text-center text-3xl font-bold">{brl(total)}</p>
        {appPaid ? <p className="rounded bg-success/10 p-2 text-center text-sm text-success">Pago no aplicativo — não cobre nada do cliente.</p> : (
          <Field label="Como o cliente pagou">
            <Select value={mode} onChange={(e) => setMode(e.target.value)}>
              {METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              {o.customerId && <option value="ON_ACCOUNT">A prazo (fiado/boleto)</option>}
            </Select>
          </Field>
        )}
        {!appPaid && mode === 'CASH' && (
          <Field label="Quanto o cliente deu" hint={recv ? (change >= 0 ? `Troco: ${brl(change)}` : 'Valor menor que o total') : o.changeFor ? `Pediu troco para ${brl(o.changeFor)}` : undefined}>
            <Input inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} placeholder={total.toFixed(2).replace('.', ',')} />
          </Field>
        )}
        {containers.length > 0 && (
          <div className="rounded-lg border border-base p-3">
            <p className="mb-2 text-sm font-medium">Vazios recebidos</p>
            {containers.map((c) => (
              <div key={c.containerTypeId} className="flex items-center justify-between gap-2 py-1 text-sm">
                <span className="min-w-0 flex-1 truncate">{c.name.replace(/\s*\[Exemplo\]/i, '')} <span className="text-xs text-muted">(levou {Number(c.quantity)})</span></span>
                <Input className="h-9 w-20 text-right" inputMode="numeric" value={empties[c.containerTypeId] ?? ''} onChange={(e) => setEmpties({ ...empties, [c.containerTypeId]: e.target.value.replace(/[^\d]/g, '') })} aria-label={`Vazios de ${c.name}`} />
              </div>
            ))}
            {short && <p className={cn('mt-1 text-xs', o.customerId ? 'text-muted' : 'text-danger')}>{o.customerId ? 'O que faltar fica no saldo de vasilhames do cliente.' : 'Pedido sem cliente cadastrado: receba todos os vazios.'}</p>}
          </div>
        )}
        <Field label="Quem recebeu (opcional)"><Input value={receiver} onChange={(e) => setReceiver(e.target.value)} placeholder="Nome de quem recebeu" /></Field>
        <Field label="Foto da entrega (opcional)" hint="Mercadoria entregue, canhoto ou fachada: evita o 'não recebi'.">
          <div className="flex items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-base px-3 py-2 text-sm hover:bg-surface-2">
              <Camera className="h-4 w-4" /> {photoBusy ? 'Preparando foto…' : photo ? 'Trocar foto' : 'Tirar foto'}
              <input type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Foto da entrega" disabled={photoBusy} onChange={(e) => pickPhoto(e.target.files?.[0])} />
            </label>
            {photo && <img src={photo} alt="Foto da entrega" className="h-14 w-14 rounded object-cover" />}
          </div>
        </Field>
        <Field label="Assinatura de quem recebeu (opcional)"><SignaturePad onChange={setSignature} /></Field>
        <p className="text-xs text-muted">{geo ? 'Localização registrada.' : 'Localização: permita o GPS para registrar onde foi entregue (opcional).'}</p>
        <ErrorBox error={save.error} />
      </div>
    </Modal>
  );
}

function FailDialog({ stop, onClose, onDone }: { stop: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const save = useAction(() => api(`/deliveries/stops/${stop.id}/fail`, { body: { reason } }), { success: 'Registrado', onSuccess: onDone });
  return (
    <Modal open onClose={onClose} title={`Não entregue #${stop.order.number}`} footer={<Button variant="danger" className="w-full" loading={save.isPending} disabled={reason.trim().length < 3} onClick={() => save.mutate(undefined)}>Registrar</Button>}>
      <div className="mb-2 flex flex-wrap gap-2">
        {['Cliente ausente', 'Estabelecimento fechado', 'Endereço não encontrado', 'Cliente recusou', 'Sem dinheiro para pagar'].map((r) => <button key={r} onClick={() => setReason(r)} className={cn('rounded-full border border-base px-3 py-1 text-xs', reason === r && 'border-brand bg-brand text-white')}>{r}</button>)}
      </div>
      <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo" />
      <ErrorBox error={save.error} />
    </Modal>
  );
}

export default function DriverPage() {
  const { data: me, isLoading, error } = useMe();
  const can = usePerm();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const routes = useQuery({ queryKey: ['deliveries-mine'], queryFn: () => api('/deliveries/mine'), enabled: !!me?.activeTenant && can('deliveries.driver'), refetchInterval: 15_000, refetchOnWindowFocus: 'always' });
  const [deliver, setDeliver] = useState<any>(null);
  const [fail, setFail] = useState<any>(null);
  const reopen = useAction((id: string) => api(`/deliveries/stops/${id}/reopen`, { body: {} }), { onSuccess: () => routes.refetch() });
  useEffect(() => { if (error) router.replace('/login?next=/entregador'); }, [error, router]);
  if (isLoading || !me) return <Spinner label="Carregando entregas…" />;
  async function logout() { await api('/auth/logout', { body: {} }).catch(() => {}); qc.clear(); router.push('/login'); }
  const done = () => { setDeliver(null); setFail(null); routes.refetch(); };
  const list = routes.data ?? [];
  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <header className="sticky top-0 z-10 flex h-14 items-center gap-3 bg-brand-dark px-4 text-white">
        <Logo className="[&_span_span]:text-blue-200" />
        <span className="ml-auto truncate text-sm">{me.user.name}</span>
        <button onClick={logout} aria-label="Sair" className="rounded-lg bg-white/15 p-2"><LogOut className="h-4 w-4" /></button>
      </header>
      <main className="mx-auto max-w-xl space-y-4 p-3 pb-16">
        {!can('deliveries.driver') ? <p className="p-6 text-center text-sm">Seu perfil não faz entregas.</p> : routes.isLoading ? <Spinner /> : !list.length ? (
          <div className="p-10 text-center text-muted"><MapPin className="mx-auto mb-2 h-10 w-10" /><p>Nenhuma entrega para você agora.</p><p className="text-xs">Quando montarem sua rota, ela aparece aqui.</p><Button className="mt-4" variant="secondary" onClick={() => routes.refetch()}>Atualizar</Button></div>
        ) : list.map((r: any) => (
          <section key={r.id} className="space-y-3">
            <div className="flex items-center justify-between">
              <h1 className="text-lg font-bold">Rota #{r.number}</h1>
              <Badge tone={r.status === 'IN_PROGRESS' ? 'blue' : r.status === 'RETURNED' ? 'green' : 'gray'}>{r.status === 'PLANNED' ? 'Aguardando saída' : r.status === 'IN_PROGRESS' ? `${r.totals.delivered + r.totals.failed}/${r.totals.stops} feitas` : 'Tudo registrado — volte para o acerto'}</Badge>
            </div>
            {r.status === 'RETURNED' && <p className="rounded-lg bg-success/10 p-3 text-sm text-success">Rota concluída. Entregue {brl(r.totals.cash)} em dinheiro no caixa para o acerto.</p>}
            {r.stops.map((s: any) => {
              const o = s.order;
              const active = r.status === 'IN_PROGRESS' && s.status === 'PENDING';
              return (
                <article key={s.id} className={cn('rounded-xl border border-base bg-surface p-4 shadow-sm', s.status === 'DELIVERED' && 'opacity-70', s.status === 'FAILED' && 'opacity-70')}>
                  <div className="flex items-start gap-3">
                    <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold', s.status === 'DELIVERED' ? 'bg-success text-white' : s.status === 'FAILED' ? 'bg-danger text-white' : 'bg-brand text-white')}>{s.sequence}</span>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{o.customerName} <span className="text-xs font-normal text-muted">#{o.number}</span></p>
                      <p className="text-sm">{addressText(o)}</p>
                      {o.reference && <p className="text-xs text-muted">Ref.: {o.reference}</p>}
                    </div>
                  </div>
                  <div className="mt-2 rounded-lg bg-surface-2 p-2 text-sm">
                    <p className="text-xs text-muted">{o.items.map((i: any) => `${num(i.quantity)} ${i.unitCode} ${i.description}`).join(' · ')}</p>
                    <p className="mt-1"><b className="text-lg">{brl(o.total)}</b> · {ORDER_PAYMENT_LABELS[o.paymentMethod]}{o.changeFor ? ` · troco p/ ${brl(o.changeFor)}` : ''}</p>
                    {o.notes && <p className="mt-1 text-xs">Obs.: {o.notes}</p>}
                  </div>
                  {s.status === 'DELIVERED' && <p className="mt-2 text-sm text-success"><CheckCircle2 className="mr-1 inline h-4 w-4" />Entregue{s.receiverName ? ` a ${s.receiverName}` : ''}</p>}
                  {s.status === 'FAILED' && <p className="mt-2 text-sm text-danger"><XCircle className="mr-1 inline h-4 w-4" />Não entregue: {s.failReason}</p>}
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    <a href={mapsUrl(o)} target="_blank" rel="noreferrer"><Button variant="secondary" className="w-full"><Navigation className="h-4 w-4" /> Rota</Button></a>
                    {o.customerPhone ? <a href={`tel:${o.customerPhone}`}><Button variant="secondary" className="w-full"><Phone className="h-4 w-4" /> Ligar</Button></a> : <Button variant="secondary" disabled>Sem fone</Button>}
                    {o.customerPhone ? <a href={waLink(o.customerPhone, `Olá, ${o.customerName.split(' ')[0]}! Sou o entregador do seu pedido #${o.number}.`)} target="_blank" rel="noreferrer"><Button variant="secondary" className="w-full"><MessageCircle className="h-4 w-4 text-green-600" /> Zap</Button></a> : <span />}
                  </div>
                  {active && (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <Button variant="success" size="lg" onClick={() => setDeliver(s)}><CheckCircle2 className="h-5 w-5" /> Entregue</Button>
                      <Button variant="secondary" size="lg" onClick={() => setFail(s)}><XCircle className="h-5 w-5" /> Não entregue</Button>
                    </div>
                  )}
                  {!s.settled && s.status !== 'PENDING' && ['IN_PROGRESS', 'RETURNED'].includes(r.status) && (
                    <button className="mt-2 text-xs text-muted underline" onClick={() => reopen.mutate(s.id, { onError: (e) => toast.error(e) })}><RotateCcw className="mr-1 inline h-3 w-3" />Desfazer registro</button>
                  )}
                </article>
              );
            })}
          </section>
        ))}
      </main>
      {deliver && <DeliverDialog stop={deliver} onClose={() => setDeliver(null)} onDone={done} />}
      {fail && <FailDialog stop={fail} onClose={() => setFail(null)} onDone={done} />}
    </div>
  );
}
