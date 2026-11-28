'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, Camera, ClipboardList, CloudUpload, Gift, Recycle, WifiOff, CreditCard, Minus, Plus, Printer, QrCode, ScanBarcode, Trash2, User, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Logo } from '@/components/logo';
import { OpenCash } from '@/components/open-cash';
import { useMe, usePerm } from '@/components/providers';
import { Badge, Button, Card, DataTable, ErrorBox, Field, Input, Modal, Select, Spinner, StatusBadge, useToast } from '@/components/ui';
import { api, newKey } from '@/lib/api';
import { CameraScanner } from '@/components/camera-scanner';
import { CardTerminalCharge } from '@/components/channels';
import { getPrinter, isDirect, openDrawer, printText } from '@/lib/printer';
import { brl, cn, date, METHOD_LABELS, num, parseDecimal } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { findByCode, isNetworkError, loadCatalog, loadQueue, loadSnapshot, localQuote, nextRef, OfflineCatalog, offlineReceipt, QueuedSale, saveCatalog, saveQueue, saveSnapshot, searchLocal } from '@/lib/offline-pdv';

type CartLine = { key: string; product: any; unitCode: string; quantity: string; discount: string };
type Payment = { method: 'CASH' | 'PIX' | 'DEBIT_CARD' | 'CREDIT_CARD' | 'BANK_TRANSFER'; amount: string; cashReceived?: string; pixChargeId?: string; cardChargeId?: string; cardBrand?: string; cardInstallments?: number; authorizationCode?: string };

const DEFAULT_KEYS: Record<string, string> = { search: 'F2', customer: 'F4', discount: 'F6', payments: 'F8', history: 'F9', finish: 'F10' };
const r2 = (n: number) => Math.round(n * 100) / 100;

function CustomerDialog({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (c: any) => void }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data, isLoading } = useQuery({ queryKey: ['pdv-cust', dq], queryFn: () => api('/customers', { query: { q: dq, pageSize: 10, status: 'ACTIVE' } }), enabled: open });
  return (
    <Modal open={open} onClose={onClose} title="Identificar cliente (F4)">
      <Input autoFocus placeholder="Nome ou CPF/CNPJ" value={q} onChange={(e) => setQ(e.target.value)} />
      {isLoading ? <Spinner /> : (
        <div className="mt-2 max-h-80 overflow-y-auto">
          {data?.items?.map((c: any) => (
            <button key={c.id} onClick={() => onPick(c)} className="flex w-full justify-between rounded px-2 py-2 text-left text-sm hover:bg-surface-2">
              <span>{c.name}<span className="ml-2 text-xs text-muted">{c.document}</span></span><span className="text-xs text-muted">limite {brl(c.creditLimit)}</span>
            </button>
          ))}
          {!data?.items?.length && <p className="p-3 text-sm text-muted">Nenhum cliente ativo encontrado.</p>}
        </div>
      )}
    </Modal>
  );
}

function TabsDialog({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (id: string) => void }) {
  const { data, isLoading } = useQuery({ queryKey: ['tabs-open'], queryFn: () => api('/tabs'), enabled: open, refetchOnMount: 'always' });
  return (
    <Modal open={open} onClose={onClose} title="Fechar comanda">
      {isLoading ? <Spinner /> : !data?.tabs?.length ? <p className="p-3 text-sm text-muted">Nenhuma comanda aberta.</p> : (
        <div className="grid max-h-96 gap-2 overflow-y-auto sm:grid-cols-2">
          {data.tabs.map((t: any) => (
            <button key={t.id} onClick={() => onPick(t.id)} disabled={!t.itemCount} className="rounded-lg border border-base p-3 text-left hover:bg-surface-2 disabled:opacity-50">
              <p className="font-semibold">{t.label}</p>
              <p className="text-xs text-muted">{t.itemCount} item(ns) · aberta {date(t.openedAt, true)}</p>
              <p className="mt-1 font-medium tabular-nums">{brl(t.subtotal)}</p>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}

function PixCharge({ amount, customerId, onConfirmed }: { amount: number; customerId?: string; onConfirmed: (id: string) => void }) {
  const toast = useToast();
  const [charge, setCharge] = useState<any>();
  const [loading, setLoading] = useState(false);
  const status = useQuery({ queryKey: ['pix', charge?.id], queryFn: () => api(`/payments/pix/charges/${charge.id}`), enabled: !!charge && charge.status === 'PENDING', refetchInterval: 2000 });
  const current = status.data?.status ?? charge?.status;
  useEffect(() => { if (current === 'CONFIRMED' && charge) onConfirmed(charge.id); }, [current]); // eslint-disable-line
  async function create() {
    setLoading(true);
    try { setCharge(await api('/payments/pix/charges', { body: { amount: amount.toFixed(2), customerId } })); } catch (e) { toast.error(e); } finally { setLoading(false); }
  }
  async function simulate() {
    try { await api(`/payments/pix/charges/${charge.id}/simulate-payment`, { body: {} }); status.refetch(); } catch (e) { toast.error(e); }
  }
  if (!charge) return <Button variant="secondary" size="sm" loading={loading} onClick={create}><QrCode className="h-4 w-4" /> Gerar cobrança Pix integrada de {brl(amount)}</Button>;
  return (
    <div className="space-y-2 rounded-lg border border-base p-3 text-sm">
      <div className="flex items-center justify-between"><span>Cobrança {brl(charge.amount)}</span><StatusBadge status={current} /></div>
      {charge.qrCodeImage && <img src={`data:image/png;base64,${charge.qrCodeImage}`} alt="QR Code Pix" className="mx-auto h-48 w-48 rounded bg-white p-2" />}
      <code className="block break-all rounded bg-surface-2 p-2 text-xs">{charge.payload}</code>
      <Button size="sm" variant="ghost" onClick={() => { navigator.clipboard?.writeText(charge.payload); toast.success('Pix copia e cola copiado'); }}>Copiar código Pix</Button>
      {charge.sandbox && <p className="text-xs text-warning">Ambiente de TESTES{charge.provider === 'asaas' ? ' do Asaas' : ''} — nenhum valor real é cobrado.</p>}
      {current === 'PENDING' && <p className="text-xs text-muted">Aguardando confirmação do provedor (webhook)… O pagamento só é aceito após a liquidação.</p>}
      {current === 'PENDING' && charge.sandbox && <Button size="sm" variant="ghost" onClick={simulate}>Simular pagamento (sandbox)</Button>}
    </div>
  );
}

function PaymentsDialog({ open, onClose, total, payments, setPayments, customer, onAccount, setOnAccount, offline }: {
  open: boolean; onClose: () => void; total: number; payments: Payment[]; setPayments: (p: Payment[]) => void; customer: any;
  onAccount: { installments: number; firstDueDays: number; intervalDays: number } | null; setOnAccount: (v: any) => void; offline?: boolean;
}) {
  const paid = payments.reduce((a, p) => a + Number(parseDecimal(p.amount) || 0), 0);
  const remaining = r2(total - paid);
  const [method, setMethod] = useState<Payment['method']>('CASH');
  const [amount, setAmount] = useState('');
  const [received, setReceived] = useState('');
  const [brand, setBrand] = useState('');
  const [nsu, setNsu] = useState('');
  const [inst, setInst] = useState('1');
  const [pixMode, setPixMode] = useState<'manual' | 'integrated'>('integrated');
  const terminal = useQuery({ queryKey: ['card-terminal'], queryFn: () => api('/payments/card/terminal'), enabled: open && !offline, staleTime: 60_000 });
  // Sem internet: nada integrado (Pix e cartão conferidos na hora, registrados como manuais).
  useEffect(() => { if (offline) { setPixMode('manual'); setCardMode('manual'); } }, [offline]);
  const [cardMode, setCardMode] = useState<'terminal' | 'manual'>('terminal');
  const useTerminal = !offline && method.includes('CARD') && !!terminal.data?.ready && cardMode === 'terminal';
  useEffect(() => { if (open) { setAmount(remaining > 0 ? remaining.toFixed(2) : ''); setReceived(''); } }, [open, remaining]);
  const value = Number(parseDecimal(amount) || 0);
  const change = method === 'CASH' && received ? r2(Number(parseDecimal(received)) - value) : 0;

  function add(extra: Partial<Payment> = {}) {
    if (value <= 0) return;
    setPayments([...payments, { method, amount: value.toFixed(2), ...(method === 'CASH' && received ? { cashReceived: Number(parseDecimal(received)).toFixed(2) } : {}), ...(method.includes('CARD') ? { cardBrand: brand || undefined, authorizationCode: nsu || undefined, cardInstallments: Number(inst) || 1 } : {}), ...extra }]);
    setBrand(''); setNsu(''); setReceived('');
  }
  return (
    <Modal open={open} onClose={onClose} title="Pagamentos (F8)" size="lg" footer={<Button onClick={onClose}>Concluir</Button>}>
      <div className="mb-4 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Total</p><p className="text-lg font-semibold">{brl(total)}</p></div>
        <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Pago</p><p className="text-lg font-semibold text-success">{brl(paid)}</p></div>
        <div className="rounded-lg bg-surface-2 p-2"><p className="text-xs text-muted">Restante</p><p className={cn('text-lg font-semibold', remaining > 0 && 'text-danger')}>{brl(remaining)}</p></div>
      </div>
      {!!payments.length && (
        <div className="mb-4 space-y-1">
          {payments.map((p, i) => (
            <div key={i} className="flex items-center justify-between rounded-lg border border-base px-3 py-2 text-sm">
              <span>{METHOD_LABELS[p.method]} {p.pixChargeId || p.cardChargeId ? <Badge tone="green">integrado</Badge> : p.method === 'PIX' ? <Badge tone="yellow">registro manual</Badge> : null} {p.cardBrand && <span className="text-muted">· {p.cardBrand}</span>} {p.cashReceived && <span className="text-muted">· recebido {brl(p.cashReceived)} · troco {brl(Number(p.cashReceived) - Number(p.amount))}</span>}</span>
              <span className="flex items-center gap-2 font-medium">{brl(p.amount)}<button onClick={() => setPayments(payments.filter((_, j) => j !== i))} aria-label="Remover"><X className="h-4 w-4" /></button></span>
            </div>
          ))}
        </div>
      )}
      {remaining > 0 && (
        <div className="space-y-3 rounded-lg border border-base p-3">
          <div className="flex flex-wrap gap-1">
            {(['CASH', 'PIX', 'DEBIT_CARD', 'CREDIT_CARD', 'BANK_TRANSFER'] as const).map((m) => (
              <Button key={m} size="sm" variant={method === m ? 'primary' : 'secondary'} onClick={() => setMethod(m)}>
                {m === 'CASH' ? <Banknote className="h-4 w-4" /> : m === 'PIX' ? <QrCode className="h-4 w-4" /> : <CreditCard className="h-4 w-4" />} {METHOD_LABELS[m]}
              </Button>
            ))}
          </div>
          <div className="grid gap-2 md:grid-cols-3">
            <Field label="Valor"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            {method === 'CASH' && <Field label="Valor recebido" hint={change > 0 ? `Troco: ${brl(change)}` : undefined}><Input inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} /></Field>}
            {method.includes('CARD') && terminal.data?.ready && !offline && <Field label="Modalidade"><Select value={cardMode} onChange={(e) => setCardMode(e.target.value as any)}><option value="terminal">Maquininha integrada (aprovação automática)</option><option value="manual">Registro manual (outra maquininha)</option></Select></Field>}
            {useTerminal && method === 'CREDIT_CARD' && <Field label="Parcelas"><Input value={inst} onChange={(e) => setInst(e.target.value)} /></Field>}
            {method.includes('CARD') && !useTerminal && <>
              <Field label="Bandeira"><Input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="VISA, MASTER…" /></Field>
              <Field label="NSU / autorização"><Input value={nsu} onChange={(e) => setNsu(e.target.value)} /></Field>
              {method === 'CREDIT_CARD' && <Field label="Parcelas"><Input value={inst} onChange={(e) => setInst(e.target.value)} /></Field>}
            </>}
            {method === 'PIX' && !offline && <Field label="Modalidade"><Select value={pixMode} onChange={(e) => setPixMode(e.target.value as any)}><option value="integrated">Cobrança integrada (confirmação automática)</option><option value="manual">Registro manual (sem conciliação)</option></Select></Field>}
          </div>
          {method === 'PIX' && pixMode === 'integrated'
            ? value > 0 && <PixCharge key={value} amount={value} customerId={customer?.id} onConfirmed={(id) => add({ pixChargeId: id })} />
            : useTerminal
            ? value > 0 && <CardTerminalCharge key={`${method}-${value}-${inst}`} amount={value} method={method as any} installments={method === 'CREDIT_CARD' ? Math.max(1, Math.min(12, Number(inst) || 1)) : 1} onConfirmed={(c) => add({ cardChargeId: c.id, cardBrand: c.cardBrand ?? undefined, cardInstallments: c.installments ?? 1 })} />
            : <Button size="sm" disabled={value <= 0 || (method === 'CASH' && !!received && change < 0)} onClick={() => add()}><Plus className="h-4 w-4" /> Adicionar pagamento</Button>}
          {method === 'PIX' && pixMode === 'manual' && <p className="text-xs text-warning">O Pix manual fica marcado como registrado pelo operador, sem confirmação do provedor.</p>}
          {method.includes('CARD') && !useTerminal && <p className="text-xs text-muted">{terminal.data?.ready ? 'Registro manual' : 'Sem maquininha integrada'}: informe os dados do comprovante. Dados completos de cartão nunca são armazenados.{!terminal.data?.ready && ' Integre a Point do Mercado Pago em Configurações › Integrações.'}</p>}
        </div>
      )}
      {offline && <p className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Sem internet: confira o Pix no app do banco e o cartão na maquininha antes de registrar. Crediário (a prazo) não está disponível até a internet voltar.</p>}
      {remaining > 0 && !offline && (
        <div className="mt-3 rounded-lg border border-dashed border-base p-3 text-sm">
          <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={!!onAccount} disabled={!customer} onChange={(e) => setOnAccount(e.target.checked ? { installments: 1, firstDueDays: customer?.paymentTermsDays ?? 30, intervalDays: 30 } : null)} /> Lançar restante ({brl(remaining)}) a prazo — crediário</label>
          {!customer && <p className="mt-1 text-xs text-muted">Identifique o cliente (F4) para vender a prazo.</p>}
          {onAccount && (
            <div className="mt-2 grid grid-cols-3 gap-2">
              <Field label="Parcelas"><Input value={onAccount.installments} onChange={(e) => setOnAccount({ ...onAccount, installments: Number(e.target.value) || 1 })} /></Field>
              <Field label="1º vencimento (dias)"><Input value={onAccount.firstDueDays} onChange={(e) => setOnAccount({ ...onAccount, firstDueDays: Number(e.target.value) || 0 })} /></Field>
              <Field label="Intervalo (dias)"><Input value={onAccount.intervalDays} onChange={(e) => setOnAccount({ ...onAccount, intervalDays: Number(e.target.value) || 30 })} /></Field>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function HistoryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isLoading } = useQuery({ queryKey: ['/sales', 'pdv'], queryFn: () => api('/sales', { query: { pageSize: 15 } }), enabled: open });
  const [receipt, setReceipt] = useState<string>();
  return (
    <Modal open={open} onClose={() => { setReceipt(undefined); onClose(); }} title="Consultar vendas (F9)" size="lg">
      {receipt ? (
        <div><pre className="whitespace-pre-wrap rounded bg-surface-2 p-3 font-mono text-xs">{receipt}</pre><div className="mt-2 flex gap-2"><Button size="sm" onClick={() => printReceipt(receipt)}><Printer className="h-4 w-4" /> Reimprimir</Button><Button size="sm" variant="ghost" onClick={() => setReceipt(undefined)}>Voltar</Button></div></div>
      ) : isLoading ? <Spinner /> : (
        <DataTable rows={data?.items ?? []} onRowClick={async (s) => setReceipt((await api(`/sales/${s.id}/receipt`)).text)} columns={[
          { key: 'number', label: 'Nº', render: (s: any) => `#${s.number}` }, { key: 'completedAt', label: 'Hora', render: (s: any) => date(s.completedAt, true) },
          { key: 'customer', label: 'Cliente', render: (s: any) => s.customer?.name ?? '—' }, { key: 'total', label: 'Total', align: 'right', render: (s: any) => brl(s.total) },
          { key: 'status', label: '', render: (s: any) => <StatusBadge status={s.status === 'CANCELLED' ? 'CANCELLED' : s.paymentStatus} /> },
        ]} />
      )}
      <p className="mt-2 text-xs text-muted">Cancelamentos e devoluções: menu Vendas.</p>
    </Modal>
  );
}

/** Comprovante pela impressora configurada neste computador (navegador ou térmica direta). */
function printReceipt(text: string, opts: { drawer?: boolean } = {}) {
  printText(text, opts).catch((e) => alert(e?.message ?? 'Falha ao imprimir'));
}

function PdvTerminal() {
  const can = usePerm();
  const toast = useToast();
  const qc = useQueryClient();
  const searchRef = useRef<HTMLInputElement>(null);
  const cash = useQuery({ queryKey: ['cash-current'], queryFn: () => api('/cash/current') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const keys = { ...DEFAULT_KEYS, ...(settings.data?.settings?.pdvShortcuts ?? {}) };

  const [cart, setCart] = useState<CartLine[]>([]);
  const [customer, setCustomer] = useState<any>(null);
  const [saleDiscount, setSaleDiscount] = useState('');
  const [cashback, setCashback] = useState(0);
  const [returned, setReturned] = useState<Record<string, string>>({});
  // Fechamento de comanda: os itens vêm da comanda (só leitura).
  const [tab, setTab] = useState<any>(null);
  const [withFee, setWithFee] = useState(true);
  const tabRef = useRef<any>(null);
  tabRef.current = tab;
  const loadTab = useCallback(async (id: string) => {
    try {
      const t = await api(`/tabs/${id}`);
      if (t.status !== 'OPEN') { toast.error('Esta comanda já foi fechada'); return; }
      setCart([]); setPayments([]); setTab(t); setWithFee(true);
      if (t.customer) setCustomer(t.customer);
    } catch (e) { toast.error(e); }
  }, []); // eslint-disable-line
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('tab');
    if (id) loadTab(id);
  }, [loadTab]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [onAccount, setOnAccount] = useState<any>(null);
  const [dialog, setDialog] = useState<null | 'customer' | 'discount' | 'payments' | 'history' | 'tabs'>(null);
  const [code, setCode] = useState('');
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<unknown>();
  const [done, setDone] = useState<{ sale: any; receipt: string } | null>(null);
  const [idemKey, setIdemKey] = useState(newKey);
  const [camera, setCamera] = useState(false);
  const [cartCount, setCartCount] = useState(0);

  // ---------- Contingência: PDV sem internet ----------
  const { data: me } = useMe();
  const tenantId: string | undefined = me?.activeTenant?.id;
  const [offline, setOffline] = useState(false);
  const [catalog, setCatalog] = useState<OfflineCatalog | null>(null);
  const [queue, setQueue] = useState<QueuedSale[]>([]);
  const [showFailed, setShowFailed] = useState(false);
  const markNet = useCallback((e: unknown) => { if (isNetworkError(e)) setOffline(true); }, []);
  useEffect(() => {
    if (!tenantId) return;
    loadCatalog(tenantId).then((c) => c && setCatalog((cur) => cur ?? c));
    loadQueue(tenantId).then(setQueue);
  }, [tenantId]);
  // Catálogo local atualizado ao abrir e a cada 10 min (enquanto houver internet).
  useEffect(() => {
    if (!tenantId || offline) return;
    const refresh = () => api('/products/offline-catalog').then((c: OfflineCatalog) => { setCatalog(c); saveCatalog(tenantId, c).catch(() => undefined); }).catch(markNet);
    refresh();
    const t = setInterval(refresh, 10 * 60_000);
    return () => clearInterval(t);
  }, [tenantId, offline, markNet]);
  // Queda/volta da conexão: eventos do navegador + teste a cada 10 s enquanto estiver sem internet.
  useEffect(() => {
    const down = () => setOffline(true);
    window.addEventListener('offline', down);
    if (!navigator.onLine) setOffline(true);
    return () => window.removeEventListener('offline', down);
  }, []);
  useEffect(() => {
    if (!offline) return;
    const ping = () => fetch('/api/health', { cache: 'no-store' }).then((r) => { if (r.ok) setOffline(false); }).catch(() => undefined);
    const t = setInterval(ping, 10_000);
    window.addEventListener('online', ping);
    return () => { clearInterval(t); window.removeEventListener('online', ping); };
  }, [offline]);
  // Envio da fila quando a internet volta (uma de cada vez, na ordem; reenviar não duplica).
  const syncing = useRef(false);
  const sync = useCallback(async () => {
    if (!tenantId || syncing.current) return;
    syncing.current = true;
    try {
      let q = await loadQueue(tenantId);
      let sent = 0;
      for (const it of q.filter((x) => x.status === 'pending')) {
        try {
          await api('/sales/checkout', { body: it.body });
          q = q.filter((x) => x.idempotencyKey !== it.idempotencyKey);
          sent++;
        } catch (e) {
          if (isNetworkError(e)) { setOffline(true); break; }
          q = q.map((x) => (x.idempotencyKey === it.idempotencyKey ? { ...x, status: 'failed' as const, error: (e as Error).message, tries: x.tries + 1 } : x));
        }
        await saveQueue(tenantId, q);
      }
      setQueue(q);
      if (sent) {
        toast.success(`${sent} venda(s) feita(s) sem internet registrada(s) no sistema`);
        qc.invalidateQueries({ queryKey: ['cash-current'] });
        qc.invalidateQueries({ queryKey: ['/sales'] });
      }
      if (q.some((x) => x.status === 'failed')) setShowFailed(true);
    } finally { syncing.current = false; }
  }, [tenantId]); // eslint-disable-line
  useEffect(() => {
    if (offline || !queue.some((x) => x.status === 'pending')) return;
    sync();
    const t = setInterval(sync, 30_000);
    return () => clearInterval(t);
  }, [offline, queue, sync]);
  // Sem internet não há cliente, crediário nem cashback (dependem do servidor).
  useEffect(() => {
    if (!offline) return;
    setOnAccount(null); setCashback(0);
    setCustomer((c: any) => { if (c) toast.error('Sem internet: a venda será feita sem cliente identificado'); return null; });
    setPayments((p) => p.filter((x) => !x.pixChargeId && !x.cardChargeId));
  }, [offline]); // eslint-disable-line
  async function retryFailed() {
    if (!tenantId) return;
    const q = (await loadQueue(tenantId)).map((x) => ({ ...x, status: 'pending' as const }));
    await saveQueue(tenantId, q); setQueue(q); setShowFailed(false);
  }

  const dcode = useDebounced(code, 250);
  useEffect(() => {
    if (dcode.length < 2 || /^\d{8,}$/.test(dcode)) return setSuggestions([]);
    if (offline && catalog) return setSuggestions(searchLocal(catalog, dcode));
    api('/products', { query: { q: dcode, pageSize: 8 } }).then((r) => setSuggestions(r.items)).catch((e) => { markNet(e); if (catalog && isNetworkError(e)) setSuggestions(searchLocal(catalog, dcode)); });
  }, [dcode, offline, catalog, markNet]);
  /** Código de barras/SKU: no servidor; sem internet, no catálogo guardado. */
  const lookup = useCallback(async (c: string): Promise<{ product: any; unitCode: string }> => {
    const local = () => { const r = catalog && findByCode(catalog, c); if (!r) throw new Error(`Produto não encontrado: ${c}`); return r; };
    if (offline) return local();
    try { return await api('/products/lookup', { query: { code: c } }); } catch (e) {
      if (isNetworkError(e)) { setOffline(true); return local(); }
      throw e;
    }
  }, [offline, catalog]);

  const quote = useQuery({
    queryKey: ['quote', customer?.id, cart.map((l) => `${l.product.id}:${l.unitCode}:${l.quantity}`).join('|')],
    queryFn: () => api('/sales/quote', { body: { customerId: customer?.id, items: cart.filter((l) => Number(parseDecimal(l.quantity)) > 0).map((l) => ({ productId: l.product.id, unitCode: l.unitCode, quantity: parseDecimal(l.quantity) })) } }),
    enabled: cart.length > 0 && !offline,
    placeholderData: (p) => p,
  });
  useEffect(() => { if (quote.error) markNet(quote.error); }, [quote.error, markNet]);
  // Preços: do servidor; sem internet, calculados aqui com a mesma regra (catálogo guardado).
  const qd: any = offline ? (catalog ? localQuote(catalog, cart, parseDecimal) : undefined) : quote.data;
  const lineGross = (i: number) => Number(qd?.lines?.[i]?.gross ?? 0);
  const subtotal = tab ? Number(tab.subtotal) : cart.reduce((a, _, i) => a + lineGross(i), 0);
  const itemDiscounts = cart.reduce((a, l) => a + Number(parseDecimal(l.discount) || 0), 0);
  const loyalty = useQuery({ queryKey: ['loyalty', customer?.id], queryFn: () => api(`/loyalty/customers/${customer.id}`), enabled: !!customer?.id && can('customers.view') });
  const cashbackBalance = Number(loyalty.data?.balance ?? 0);
  const afterDiscounts = r2(subtotal - itemDiscounts - Number(parseDecimal(saleDiscount) || 0));
  const cashbackMax = loyalty.data?.enabled ? Math.min(cashbackBalance, Math.floor(afterDiscounts * Number(loyalty.data.maxRedeemPercent)) / 100) : 0;
  // Taxa de serviço: mesma regra do servidor (sobre o consumo já com descontos e cashback).
  const serviceFee = tab && withFee ? r2(((afterDiscounts - cashback) * Number(tab.serviceFeePercent)) / 100) : 0;
  const total = r2(afterDiscounts - cashback + serviceFee);
  // Vasilhames: cascos que o carrinho leva, por tipo (troca é o padrão).
  const containerTypes = useQuery({ queryKey: ['container-types'], queryFn: () => api('/containers/types'), enabled: can('customers.view'), staleTime: 60_000 });
  const containers = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of cart) {
      if (!l.product.containerTypeId || !(Number(l.product.containerQty) > 0)) continue;
      const factor = Number(l.product.units.find((u: any) => u.code === l.unitCode)?.factor ?? 1);
      m.set(l.product.containerTypeId, (m.get(l.product.containerTypeId) ?? 0) + Number(parseDecimal(l.quantity) || 0) * factor * Number(l.product.containerQty));
    }
    // "Completo": o vasilhame vendido junto dispensa a devolução do vazio (mesma regra do servidor).
    for (const l of cart) {
      const t = l.product.containerSaleTypeId;
      if (!t || !m.has(t)) continue;
      const factor = Number(l.product.units.find((u: any) => u.code === l.unitCode)?.factor ?? 1);
      const left = m.get(t)! - Number(parseDecimal(l.quantity) || 0) * factor;
      if (left > 0.0005) m.set(t, left); else m.delete(t);
    }
    return [...m.entries()].map(([id, qty]) => ({ id, qty: Math.round(qty * 1000) / 1000, name: containerTypes.data?.find((t: any) => t.id === id)?.name ?? 'Vasilhame', given: returned[id] ?? String(Math.round(qty * 1000) / 1000) }));
  }, [cart, containerTypes.data, returned]);
  const containerShort = containers.some((c) => Number(parseDecimal(c.given) || 0) !== c.qty);
  const paid = payments.reduce((a, p) => a + Number(p.amount), 0);
  const remaining = r2(total - paid);
  const discountPct = subtotal > 0 ? ((itemDiscounts + Number(parseDecimal(saleDiscount) || 0)) / subtotal) * 100 : 0;
  useEffect(() => { if (cashback > cashbackMax + 0.0001) setCashback(cashbackMax > 0 ? cashbackMax : 0); }, [cashback, cashbackMax]);
  useEffect(() => { setCashback(0); }, [customer?.id]);
  const discountBlocked = qd && !qd.canOverrideDiscount && discountPct > Number(qd.maxDiscountPercent);
  const ready = (cart.length > 0 || !!tab) && !(quote.isFetching && !offline) && !(offline && (!!tab || !qd)) && total >= 0 && (remaining <= 0.0001 || (!offline && !!onAccount && !!customer)) && remaining >= -0.0001 && !discountBlocked && !(containerShort && !customer);

  const addProduct = useCallback((product: any, unitCode?: string) => {
    if (tabRef.current) { toast.error('Fechando comanda: lance novos itens na comanda (tela Comandas) ou solte a comanda'); return; }
    const unit = unitCode ?? product.units.find((u: any) => u.code === product.baseUnit && u.forSale)?.code ?? product.units.find((u: any) => u.forSale)?.code;
    setCart((c) => {
      const idx = c.findIndex((l) => l.product.id === product.id && l.unitCode === unit);
      if (idx >= 0) return c.map((l, i) => (i === idx ? { ...l, quantity: String(Number(parseDecimal(l.quantity)) + 1) } : l));
      return [...c, { key: newKey(), product, unitCode: unit, quantity: '1', discount: '' }];
    });
    setCode(''); setSuggestions([]); setPayments([]);
    searchRef.current?.focus();
  }, []);

  /** Leitura pela câmera: mesma busca do leitor USB (código de barras, depois SKU); aceita "3*código". */
  const onCameraCode = useCallback(async (raw: string) => {
    const m = raw.match(/^(\d+(?:[.,]\d+)?)\*(.+)$/);
    const qty = m ? Number(parseDecimal(m[1])) : 1;
    const lookupCode = m ? m[2] : raw;
    const r = await lookup(lookupCode).catch(() => { throw new Error(`Produto não encontrado: ${lookupCode}`); });
    for (let i = 0; i < qty; i++) addProduct(r.product, r.unitCode);
    setCartCount((n) => n + qty);
    return `+${qty} ${r.unitCode} · ${r.product.description}`;
  }, [addProduct, lookup]);

  async function onScan(e: React.FormEvent) {
    e.preventDefault();
    const c = code.trim();
    if (!c) return;
    // Quantidade rápida: "3*7891234" adiciona 3 unidades.
    const m = c.match(/^(\d+(?:[.,]\d+)?)\*(.+)$/);
    const qty = m ? parseDecimal(m[1]) : '1';
    const lookupCode = m ? m[2] : c;
    try {
      const r = await lookup(lookupCode);
      addProduct(r.product, r.unitCode);
      if (qty !== '1') setCart((cart) => cart.map((l) => (l.product.id === r.product.id && l.unitCode === r.unitCode ? { ...l, quantity: String(Number(parseDecimal(l.quantity)) - 1 + Number(qty)) } : l)));
    } catch {
      if (suggestions.length === 1) addProduct(suggestions[0]);
      else if (!suggestions.length) toast.error(new Error(`Produto não encontrado: ${lookupCode}`));
    }
  }

  const reset = () => { setTab(null); setWithFee(true); try { if (window.location.search.includes('tab=')) window.history.replaceState(null, '', '/pdv'); } catch { /* sem histórico */ } setCart([]); setCustomer(null); setSaleDiscount(''); setCashback(0); setReturned({}); setPayments([]); setOnAccount(null); setError(undefined); setIdemKey(newKey()); searchRef.current?.focus(); };

  /** Venda sem internet: guarda na fila deste computador e imprime o comprovante de contingência. */
  async function finishOffline() {
    if (!tenantId || !qd) throw new Error('Catálogo offline indisponível neste computador');
    const ref = nextRef();
    const at = new Date();
    const pays = payments.map(({ pixChargeId, cardChargeId, ...p }) => p);
    const body = {
      idempotencyKey: idemKey,
      items: cart.map((l) => ({ productId: l.product.id, unitCode: l.unitCode, quantity: parseDecimal(l.quantity), ...(l.discount ? { discount: parseDecimal(l.discount) } : {}) })),
      saleDiscount: saleDiscount ? parseDecimal(saleDiscount) : undefined,
      containerReturns: containers.length ? containers.map((c) => ({ containerTypeId: c.id, quantity: String(Number(parseDecimal(c.given) || 0)) })) : undefined,
      payments: pays,
      offline: { at: at.toISOString(), ref, unitPrices: qd.lines.map((l: any) => l.unitPrice) },
    };
    const receipt = offlineReceipt({
      company: me?.activeTenant?.company?.tradeName || me?.activeTenant?.company?.legalName || me?.activeTenant?.name || '', ref, at, operator: me?.user?.name ?? '',
      lines: cart.map((l, i) => ({ description: l.product.description, quantity: l.quantity, unitCode: l.unitCode, unitPrice: qd.lines[i].unitPrice, discount: Number(parseDecimal(l.discount) || 0), total: Number(qd.lines[i].gross) - Number(parseDecimal(l.discount) || 0) })),
      subtotal, discount: itemDiscounts + Number(parseDecimal(saleDiscount) || 0), total,
      payments: pays.map((p) => ({ label: METHOD_LABELS[p.method], amount: Number(p.amount), change: p.cashReceived ? Number(p.cashReceived) - Number(p.amount) : 0 })),
    });
    const q = [...(await loadQueue(tenantId)), { idempotencyKey: idemKey, ref, at: at.toISOString(), total, body, receipt, status: 'pending' as const, tries: 0 }];
    await saveQueue(tenantId, q); // se falhar, a venda NÃO some: o erro aparece e o carrinho continua
    setQueue(q);
    setDone({ sale: { number: ref, total: total.toFixed(2), offline: true, payments: pays.map((p) => ({ ...p, changeGiven: p.cashReceived ? Number(p.cashReceived) - Number(p.amount) : 0 })) }, receipt });
    const pr = getPrinter();
    const hasCash = pays.some((p) => p.method === 'CASH');
    if (pr.autoPrint) printReceipt(receipt, { drawer: isDirect(pr) && pr.drawerOnCash && hasCash });
    else if (isDirect(pr) && pr.drawerOnCash && hasCash) openDrawer().catch(() => undefined);
    reset();
  }

  const finish = useCallback(async () => {
    if (!ready || finishing) return;
    setFinishing(true);
    setError(undefined);
    if (offline) {
      try { await finishOffline(); } catch (e) { setError(e); } finally { setFinishing(false); }
      return;
    }
    try {
      const sale = await api('/sales/checkout', {
        body: {
          idempotencyKey: idemKey, customerId: customer?.id,
          items: tab ? [] : cart.map((l) => ({ productId: l.product.id, unitCode: l.unitCode, quantity: parseDecimal(l.quantity), ...(l.discount ? { discount: parseDecimal(l.discount) } : {}) })),
          ...(tab ? { tabId: tab.id, withServiceFee: withFee } : {}),
          saleDiscount: saleDiscount ? parseDecimal(saleDiscount) : undefined,
          cashbackAmount: cashback > 0 ? cashback.toFixed(2) : undefined,
          containerReturns: containers.length ? containers.map((c) => ({ containerTypeId: c.id, quantity: String(Number(parseDecimal(c.given) || 0)) })) : undefined,
          payments, onAccount: remaining > 0 ? onAccount : undefined,
        },
      });
      const receipt = await api(`/sales/${sale.id}/receipt`);
      setDone({ sale, receipt: receipt.text });
      // Impressora deste computador: comprovante automático e gaveta em venda com dinheiro.
      const pr = getPrinter();
      const cash = (sale.payments ?? []).some((p: any) => p.methodCode === 'CASH');
      if (pr.autoPrint) printReceipt(receipt.text, { drawer: isDirect(pr) && pr.drawerOnCash && cash });
      else if (isDirect(pr) && pr.drawerOnCash && cash) openDrawer().catch(() => undefined);
      qc.invalidateQueries({ queryKey: ['cash-current'] });
      qc.invalidateQueries({ queryKey: ['/sales'] });
      reset();
    } catch (e) {
      // Caiu a internet ao finalizar: a mesma chave garante que, se o servidor chegou a registrar, não duplica.
      if (isNetworkError(e)) { setOffline(true); setError(new Error('A internet caiu ao finalizar. Confira os pagamentos e finalize de novo: a venda será guardada neste computador.')); }
      else setError(e);
    } finally {
      setFinishing(false);
    }
  }, [ready, finishing, offline, qd, idemKey, customer, cart, tab, withFee, saleDiscount, cashback, containers, payments, remaining, onAccount, qc]); // eslint-disable-line

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const map: Record<string, () => void> = {
        [keys.search]: () => { setDialog(null); searchRef.current?.focus(); searchRef.current?.select(); },
        [keys.customer]: () => !offline && setDialog('customer'),
        [keys.discount]: () => setDialog('discount'),
        [keys.payments]: () => (cart.length || tabRef.current) && setDialog('payments'),
        [keys.history]: () => setDialog('history'),
        [keys.finish]: () => finish(),
      };
      const fn = map[e.key];
      if (fn) { e.preventDefault(); fn(); }
      if (e.key === 'Escape' && done) setDone(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys.search, keys.customer, keys.discount, keys.payments, keys.history, keys.finish, cart.length, finish, done, offline]);

  if (cash.isLoading) return <Spinner />;
  if (!cash.data?.session) {
    return (
      <div className="mx-auto mt-10 max-w-md">
        <div className="mb-4 text-center">
          <Banknote className="mx-auto h-10 w-10 text-muted" />
          <h1 className="mt-2 text-lg font-semibold">Caixa fechado</h1>
          <p className="text-sm text-muted">Abra sua sessão de caixa para começar a vender.</p>
        </div>
        {can('cash.operate') ? <OpenCash onOpened={() => cash.refetch()} /> : <Card><p className="text-sm text-muted">Seu perfil não tem permissão para abrir caixa.</p></Card>}
      </div>
    );
  }

  const pending = queue.filter((x) => x.status === 'pending').length;
  const failed = queue.filter((x) => x.status === 'failed');
  return (
    <div className="flex flex-col gap-3 lg:h-full">
    {offline && (
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-red-600 px-3 py-2 text-sm text-white">
        <WifiOff className="h-4 w-4" /> <b>SEM INTERNET — modo contingência.</b>
        <span>As vendas ficam guardadas neste computador e são registradas sozinhas quando a internet voltar.{pending ? ` ${pending} aguardando.` : ''}</span>
        {!catalog && <span className="font-semibold">Este computador ainda não tem o catálogo guardado: abra o PDV com internet ao menos uma vez.</span>}
        {tab && <span className="font-semibold">Fechamento de comanda só com internet.</span>}
      </div>
    )}
    {!offline && pending > 0 && <div className="flex items-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-sm text-white"><CloudUpload className="h-4 w-4" /> Registrando {pending} venda(s) feita(s) sem internet…</div>}
    {failed.length > 0 && <button onClick={() => setShowFailed(true)} className="rounded-lg bg-amber-100 px-3 py-2 text-left text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">{failed.length} venda(s) feita(s) sem internet não puderam ser registradas. Clique para ver.</button>}
    <div className="grid gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[1fr_360px]">
      <div className="flex min-h-0 flex-col gap-3">
        <Card className="p-3">
          <form onSubmit={onScan} className="relative flex gap-2">
            <ScanBarcode className="absolute left-3 top-3 h-5 w-5 text-muted" />
            <Input ref={searchRef} autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder={`(${keys.search}) Código de barras, SKU ou nome — use 3*código para quantidade`} className="h-11 pl-10 text-base" />
            <Button type="button" variant="secondary" className="h-11" onClick={() => { setCartCount(0); setCamera(true); }} title="Ler código de barras ou QR code com a câmera" aria-label="Ler com a câmera"><Camera className="h-5 w-5" /></Button>
            <Button type="submit" className="h-11">Adicionar</Button>
            {!!suggestions.length && (
              <div className="absolute top-12 z-20 w-full rounded-lg border border-base bg-surface shadow-lg">
                {suggestions.map((p) => (
                  <button type="button" key={p.id} onClick={() => addProduct(p)} className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-surface-2">
                    <span>{p.description} <span className="text-xs text-muted">{p.sku}</span></span><span className="text-xs text-muted">estoque {num(p.stock)} · {brl(p.salePrice)}</span>
                  </button>
                ))}
              </div>
            )}
          </form>
        </Card>
        <Card className="max-h-[50vh] min-h-[240px] overflow-y-auto p-0 lg:max-h-none lg:flex-1">
          {tab ? (
            <div>
              <div className="flex items-center justify-between border-b border-base bg-surface-2 px-3 py-2">
                <span className="flex items-center gap-2 font-medium"><ClipboardList className="h-4 w-4" /> Comanda: {tab.label} <span className="text-xs text-muted">#{tab.number} · {tab.people} pessoa(s)</span></span>
                <Button size="sm" variant="ghost" onClick={reset}>Soltar comanda</Button>
              </div>
              <table className="w-full text-sm">
                <tbody>
                  {tab.items.filter((i: any) => !i.cancelledAt).map((i: any) => (
                    <tr key={i.id} className="border-b border-base">
                      <td className="p-2"><p className="font-medium">{i.description}</p>{i.notes && <p className="text-xs text-muted">{i.notes}</p>}</td>
                      <td className="p-2 text-center">{num(i.quantity)} {i.unitCode}</td>
                      <td className="p-2 text-right tabular-nums">{brl(i.unitPrice)}</td>
                      <td className="p-2 text-right font-medium tabular-nums">{brl(i.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : !cart.length ? (
            <div className="flex h-full min-h-60 flex-col items-center justify-center text-muted"><ScanBarcode className="h-12 w-12" /><p className="mt-2 text-sm">Leia um código de barras ou pesquise um produto para começar.</p></div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface"><tr className="border-b border-base text-left text-xs uppercase text-muted"><th className="p-2">Produto</th><th className="p-2">Embalagem</th><th className="p-2 text-center">Qtd</th><th className="p-2 text-right">Preço</th><th className="p-2 text-right">Desconto</th><th className="p-2 text-right">Subtotal</th><th /></tr></thead>
              <tbody>
                {cart.map((l, i) => {
                  const q = qd?.lines?.[i];
                  const setLine = (patch: Partial<CartLine>) => { setCart(cart.map((x, j) => (j === i ? { ...x, ...patch } : x))); setPayments([]); };
                  return (
                    <tr key={l.key} className="border-b border-base">
                      <td className="p-2"><p className="font-medium">{l.product.description}</p><p className="text-xs text-muted">{l.product.sku} · estoque {num(l.product.stock)} {l.product.baseUnit}{q && Number(q.baseQuantity) > Number(l.product.stock) && <span className="ml-1 text-danger">insuficiente</span>}</p></td>
                      <td className="p-2"><Select className="h-8 w-28" value={l.unitCode} onChange={(e) => setLine({ unitCode: e.target.value })}>{l.product.units.filter((u: any) => u.forSale).map((u: any) => <option key={u.code} value={u.code}>{u.code}{Number(u.factor) !== 1 ? ` (${num(u.factor)})` : ''}</option>)}</Select></td>
                      <td className="p-2"><div className="flex items-center justify-center gap-1">
                        <button className="rounded p-1 hover:bg-surface-2" onClick={() => setLine({ quantity: String(Math.max(1, Number(parseDecimal(l.quantity)) - 1)) })} aria-label="Diminuir"><Minus className="h-3 w-3" /></button>
                        <Input className="h-8 w-16 text-center" inputMode="decimal" value={l.quantity} onChange={(e) => setLine({ quantity: e.target.value })} />
                        <button className="rounded p-1 hover:bg-surface-2" onClick={() => setLine({ quantity: String(Number(parseDecimal(l.quantity)) + 1) })} aria-label="Aumentar"><Plus className="h-3 w-3" /></button>
                      </div></td>
                      <td className="p-2 text-right tabular-nums">{q ? brl(q.unitPrice) : '…'}{q && q.priceSource !== 'DEFAULT' && <p className="text-[10px] text-brand">{({ PRICE_LIST: 'tabela', WHOLESALE: 'atacado', UNIT: 'embalagem' } as any)[q.priceSource]}</p>}</td>
                      <td className="p-2 text-right"><Input className="ml-auto h-8 w-20 text-right" inputMode="decimal" placeholder="0,00" value={l.discount} onChange={(e) => setLine({ discount: e.target.value })} /></td>
                      <td className="p-2 text-right font-medium tabular-nums">{brl(lineGross(i) - Number(parseDecimal(l.discount) || 0))}</td>
                      <td className="p-2"><button onClick={() => { setCart(cart.filter((_, j) => j !== i)); setPayments([]); }} aria-label="Remover item" className="rounded p-1 text-danger hover:bg-surface-2"><Trash2 className="h-4 w-4" /></button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
        <p className="text-xs text-muted">Atalhos: {keys.search} buscar · {keys.customer} cliente · {keys.discount} desconto · {keys.payments} pagamentos · {keys.history} consultar venda · {keys.finish} finalizar · ESC fechar. Configure em Configurações › PDV.</p>
      </div>

      <div className="flex flex-col gap-3">
        <Card className="p-3">
          <div className="flex items-center justify-between text-sm">
            <span className="flex items-center gap-2"><User className="h-4 w-4" /> {customer ? <b>{customer.name}</b> : <span className="text-muted">{offline ? 'Sem internet: venda sem cliente' : 'Consumidor não identificado'}</span>}</span>
            <div className="flex gap-1">{customer && <Button size="sm" variant="ghost" onClick={() => { setCustomer(null); setOnAccount(null); setCashback(0); setPayments([]); }}>Remover</Button>}<Button size="sm" variant="secondary" disabled={offline} onClick={() => setDialog('customer')}>{keys.customer}</Button></div>
          </div>
          {customer && loyalty.data?.enabled && (
            <div className="mt-2 flex items-center justify-between rounded-lg bg-surface-2 px-2 py-1.5 text-sm">
              <span className="flex items-center gap-1.5"><Gift className="h-4 w-4 text-primary" /> Cashback: <b>{brl(cashbackBalance)}</b></span>
              {cashback > 0
                ? <Button size="sm" variant="ghost" onClick={() => { setCashback(0); setPayments([]); }}>Não usar</Button>
                : cashbackMax >= 0.01 && <Button size="sm" variant="secondary" onClick={() => { setCashback(cashbackMax); setPayments([]); }}>Usar {brl(cashbackMax)}</Button>}
            </div>
          )}
        </Card>
        {containers.length > 0 && (
          <Card className="space-y-1.5 p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium"><Recycle className="h-4 w-4 text-primary" /> Vasilhames (cascos)</p>
            {containers.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{c.name}: leva <b>{num(c.qty)}</b></span>
                {(() => {
                  const sp = containerTypes.data?.find((t: any) => t.id === c.id)?.saleProducts?.[0];
                  return sp && (
                    <Button size="sm" variant="ghost" title={`Cliente fica com o vasilhame: adiciona "${sp.description}"`}
                      onClick={async () => { try { addProduct(await api(`/products/${sp.id}`)); } catch (e) { toast.error(e); } }}>
                      Completo +{brl(sp.salePrice)}
                    </Button>
                  );
                })()}
                <span className="text-xs text-muted">vazios recebidos</span>
                <Input className="h-8 w-20 text-right" inputMode="decimal" value={c.given} onChange={(e) => setReturned({ ...returned, [c.id]: e.target.value })} aria-label={`Vazios de ${c.name} recebidos`} />
              </div>
            ))}
            {containerShort && <p className={cn('text-xs', customer ? 'text-muted' : 'text-danger')}>{customer ? 'A diferença fica no saldo de cascos do cliente.' : 'Faltou casco: identifique o cliente (F4) para ele ficar devendo.'}</p>}
          </Card>
        )}
        <Card className="space-y-2 p-4">
          <div className="flex justify-between text-sm"><span>Subtotal</span><span className="tabular-nums">{brl(subtotal)}</span></div>
          <div className="flex justify-between text-sm"><span>Descontos</span><span className="tabular-nums text-danger">- {brl(itemDiscounts + Number(parseDecimal(saleDiscount) || 0))}</span></div>
          {tab && (
            <label className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2"><input type="checkbox" checked={withFee} onChange={(e) => { setWithFee(e.target.checked); setPayments([]); }} /> Taxa de serviço ({num(tab.serviceFeePercent)}%)</span>
              <span className="tabular-nums">{brl(serviceFee)}</span>
            </label>
          )}
          {cashback > 0 && <div className="flex justify-between text-sm"><span>Cashback usado</span><span className="tabular-nums text-danger">- {brl(cashback)}</span></div>}
          {discountBlocked && <p className="text-xs text-danger">Desconto de {discountPct.toFixed(2)}% acima do limite ({qd?.maxDiscountPercent}%) — requer autorização de um gerente.</p>}
          <div className="flex items-end justify-between border-t border-base pt-2"><span className="font-semibold">TOTAL</span><span className="text-3xl font-bold tabular-nums">{brl(total)}</span></div>
          {payments.map((p, i) => <div key={i} className="flex justify-between text-xs text-muted"><span>{METHOD_LABELS[p.method]}</span><span>{brl(p.amount)}</span></div>)}
          {onAccount && remaining > 0 && <div className="flex justify-between text-xs text-muted"><span>A prazo ({onAccount.installments}x)</span><span>{brl(remaining)}</span></div>}
          {remaining > 0 && !onAccount && <div className="flex justify-between text-sm font-medium text-danger"><span>Falta pagar</span><span>{brl(remaining)}</span></div>}
        </Card>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" onClick={() => setDialog('discount')} disabled={!cart.length && !tab}>Desconto ({keys.discount})</Button>
          <Button variant="secondary" onClick={() => setDialog('payments')} disabled={!cart.length && !tab}>Pagamentos ({keys.payments})</Button>
          <Button variant="secondary" onClick={() => setDialog('history')}>Consultar ({keys.history})</Button>
          {can('tabs.operate') && <Button variant="secondary" onClick={() => setDialog('tabs')} disabled={cart.length > 0 || offline}><ClipboardList className="h-4 w-4" /> Fechar comanda</Button>}
          <Button variant="ghost" onClick={reset} disabled={!cart.length && !tab}>Limpar venda</Button>
        </div>
        <ErrorBox error={error} />
        <Button size="lg" variant="success" className="h-14 text-lg" disabled={!ready || !can('sales.create')} loading={finishing} onClick={finish}>FINALIZAR VENDA ({keys.finish})</Button>
        <p className="text-center text-xs text-muted">Caixa: {cash.data.session.register.name} · aberto {date(cash.data.session.openedAt, true)}</p>
      </div>

      <CustomerDialog open={dialog === 'customer'} onClose={() => setDialog(null)} onPick={(c) => { setCustomer(c); setDialog(null); setPayments([]); }} />
      <Modal open={dialog === 'discount'} onClose={() => setDialog(null)} title="Desconto geral (F6)" footer={<Button onClick={() => setDialog(null)}>Aplicar</Button>}>
        <Field label="Desconto sobre o total (R$)" hint={qd ? `Limite sem autorização: ${qd.maxDiscountPercent}% do subtotal` : undefined}><Input autoFocus inputMode="decimal" value={saleDiscount} onChange={(e) => { setSaleDiscount(e.target.value); setPayments([]); }} /></Field>
        <div className="mt-2 flex gap-2">{[2, 5, 10].map((p) => <Button key={p} size="sm" variant="secondary" onClick={() => { setSaleDiscount(((subtotal - itemDiscounts) * p / 100).toFixed(2)); setPayments([]); }}>{p}%</Button>)}</div>
      </Modal>
      <TabsDialog open={dialog === 'tabs'} onClose={() => setDialog(null)} onPick={(id) => { setDialog(null); loadTab(id); }} />
      <PaymentsDialog offline={offline} open={dialog === 'payments'} onClose={() => setDialog(null)} total={total} payments={payments} setPayments={setPayments} customer={customer} onAccount={onAccount} setOnAccount={setOnAccount} />
      <HistoryDialog open={dialog === 'history'} onClose={() => setDialog(null)} />
      <CameraScanner open={camera} onClose={() => { setCamera(false); searchRef.current?.focus(); }} onCode={onCameraCode} lastResult={cartCount ? `${cartCount} item(ns) lido(s) nesta leitura` : undefined} />
      <Modal open={!!done} onClose={() => setDone(null)} title={`Venda #${done?.sale.number} concluída`} footer={<><Button variant="secondary" onClick={() => done && printReceipt(done.receipt)}><Printer className="h-4 w-4" /> Imprimir comprovante</Button><Button onClick={() => setDone(null)}>Nova venda (ESC)</Button></>}>
        <svg viewBox="0 0 52 52" className="df-check mx-auto mb-3 h-14 w-14" aria-hidden="true"><circle cx="26" cy="26" r="23" fill="none" stroke="currentColor" strokeWidth="4" /><path d="M15 27l7 7 15-16" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {done?.sale.offline
          ? <p className="mb-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Total {brl(done.sale.total)} · <b>guardada neste computador</b>: será registrada no sistema quando a internet voltar.</p>
          : <p className="mb-2 text-sm">Total {brl(done?.sale.total)} · <StatusBadge status={done?.sale.paymentStatus} /></p>}
        {done?.sale.payments?.find((p: any) => Number(p.changeGiven) > 0) && <p className="df-pop mb-2 text-2xl font-bold text-success">Troco: {brl(done.sale.payments.find((p: any) => Number(p.changeGiven) > 0).changeGiven)}</p>}
        <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded bg-surface-2 p-3 font-mono text-xs">{done?.receipt}</pre>
      </Modal>
    </div>
      <Modal open={showFailed} onClose={() => setShowFailed(false)} title="Vendas sem internet com problema" size="lg" footer={<Button onClick={retryFailed}>Tentar registrar de novo</Button>}>
        <p className="mb-3 text-sm text-muted">Estas vendas já aconteceram (o cliente pagou e levou), mas o sistema não aceitou o registro. Resolva o motivo (ex.: abrir o caixa) e tente de novo. Elas continuam guardadas neste computador.</p>
        <div className="space-y-2">
          {failed.map((f) => (
            <div key={f.idempotencyKey} className="rounded-lg border border-base p-2 text-sm">
              <p className="font-medium">{f.ref} · {brl(f.total)} · {date(f.at, true)}</p>
              <p className="text-xs text-danger">{f.error}</p>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  return <span className="tabular-nums">{now?.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>;
}

/** Frente de caixa em tela cheia: sem menu administrativo, focada em operação rápida. */
function DrawerButton() {
  const [show, setShow] = useState(false);
  useEffect(() => setShow(isDirect(getPrinter())), []);
  if (!show) return null;
  return <button onClick={() => openDrawer().catch((e) => alert(e?.message))} className="rounded-lg bg-white/15 px-3 py-1.5 hover:bg-white/25">Abrir gaveta</button>;
}

export default function PdvPage() {
  const meQ = useMe();
  const { data: me, isLoading } = meQ;
  const can = usePerm();
  const qc = useQueryClient();
  const cash = useQuery({ queryKey: ['cash-current'], queryFn: () => api('/cash/current'), enabled: !!me?.activeTenant });
  // Guarda o mínimo (usuário, caixa aberto, atalhos) para conseguir abrir o PDV mesmo sem internet.
  useEffect(() => {
    if (me?.activeTenant && cash.data?.session) saveSnapshot({ me, cash: cash.data, settings: qc.getQueryData(['settings']) ?? null });
  }, [me, cash.data, qc]);
  useEffect(() => {
    const offlineNow = typeof navigator !== 'undefined' && !navigator.onLine;
    if (me || !(offlineNow || (meQ.isError && isNetworkError(meQ.error)))) return;
    const snap = loadSnapshot();
    if (!snap) return;
    qc.setQueryData(['me'], snap.me);
    qc.setQueryData(['cash-current'], snap.cash);
    if (snap.settings) qc.setQueryData(['settings'], snap.settings);
  }, [me, meQ.isError, meQ.error, qc]);
  if (isLoading || !me) return <Spinner label="Carregando frente de caixa…" />;
  const t = me.activeTenant;
  if (!t) return <Spinner label="Redirecionando…" />;
  const session = cash.data?.session;
  return (
    <div className="flex h-screen flex-col bg-[var(--bg)]">
      <header className="no-print flex h-14 shrink-0 items-center gap-4 border-b border-base bg-brand-dark px-4 text-white">
        <Logo className="[&_span_span]:text-blue-200" />
        <span className="hidden rounded bg-white/15 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide sm:inline">Frente de caixa</span>
        <div className="hidden min-w-0 text-sm leading-tight md:block">
          <p className="truncate font-medium">{t.company?.tradeName || t.company?.legalName || t.name}</p>
          <p className="truncate text-xs text-blue-200">{session ? `${session.register.name} · aberto ${date(session.openedAt, true)}` : 'Caixa fechado'}</p>
        </div>
        <div className="ml-auto flex items-center gap-3 text-sm">
          <span className="hidden text-blue-100 lg:inline"><Clock /></span>
          <span className="hidden sm:inline">Operador: <b>{me.user.name}</b></span>
          {session && can('cash.operate') && <DrawerButton />}
          {session && can('cash.operate') && <Link href="/caixa" className="rounded-lg bg-white/15 px-3 py-1.5 hover:bg-white/25">Sangria / fechar caixa</Link>}
          <Link href={can('dashboard.view') ? '/dashboard' : '/vendas'} className="rounded-lg bg-white/15 px-3 py-1.5 hover:bg-white/25">Sair do PDV</Link>
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto p-3 lg:p-4">
        {can('sales.create') ? <PdvTerminal /> : <Card className="mx-auto mt-10 max-w-md"><p className="text-sm">Seu perfil não tem permissão para registrar vendas.</p></Card>}
      </main>
    </div>
  );
}
