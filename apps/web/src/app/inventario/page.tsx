'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Camera, Check, CloudOff, ListChecks, LogOut, Minus, Plus, ScanBarcode, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CameraScanner } from '@/components/camera-scanner';
import { Logo } from '@/components/logo';
import { useMe, usePerm } from '@/components/providers';
import { Badge, Button, ConfirmDialog, ErrorBox, Input, Modal, Spinner, useToast } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { cn, date, num, parseDecimal } from '@/lib/format';

/**
 * Inventário pelo celular: leitura por câmera ou leitor bluetooth, contagem por embalagem, contagens somadas
 * entre várias pessoas e fila local quando o sinal cai (cada leitura tem um identificador único: não duplica).
 */
type Item = { productId: string; sku: string; description: string; baseUnit: string; countedQty: string | null; units: { code: string; name: string; factor: string }[]; barcodes: { code: string; unitCode: string }[] };
type Sheet = { id: string; number: number; description: string | null; status: string; items: Item[] };
type QItem = { invId: string; body: { productId: string; quantity: string; unitCode?: string; unitQty?: string; clientRef: string; addIfMissing?: boolean }; label: string; at: number };
const QKEY = 'df:inv-queue';
const SKEY = (id: string) => `df:inv-sheet:${id}`;
const ref = () => `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const loadQ = (): QItem[] => { try { return JSON.parse(localStorage.getItem(QKEY) || '[]'); } catch { return []; } };
const saveQ = (q: QItem[]) => { try { localStorage.setItem(QKEY, JSON.stringify(q)); } catch { /* sem armazenamento */ } };
const isOffline = (e: unknown) => !(e instanceof ApiError) || e.status >= 502;

function useCountQueue(onSent: () => void) {
  const toast = useToast();
  const [queue, setQueue] = useState<QItem[]>([]);
  const busy = useRef(false);
  const toastRef = useRef(toast); toastRef.current = toast;
  const sentRef = useRef(onSent); sentRef.current = onSent;
  useEffect(() => setQueue(loadQ()), []);
  const flush = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      let q = loadQ();
      let sent = 0;
      while (q.length) {
        const it = q[0];
        try { await api(`/stock/count/${it.invId}/entries`, { body: it.body }); sent++; } catch (e) {
          if (isOffline(e)) break; // mantém a ordem: tenta de novo depois
          toastRef.current.error(`${it.label}: ${(e as Error).message}`);
        }
        q = q.slice(1);
        saveQ(q);
      }
      setQueue(q);
      if (sent) sentRef.current();
    } finally { busy.current = false; }
  }, []);
  useEffect(() => {
    const t = setInterval(flush, 15_000);
    window.addEventListener('online', flush);
    flush();
    return () => { clearInterval(t); window.removeEventListener('online', flush); };
  }, [flush]);
  const push = (it: QItem) => { const q = [...loadQ(), it]; saveQ(q); setQueue(q); flush(); };
  const drop = (clientRef: string) => { const q = loadQ().filter((x) => x.body.clientRef !== clientRef); saveQ(q); setQueue(q); };
  return { queue, push, drop, flush };
}

function Counting({ invId, onBack }: { invId: string; onBack: () => void }) {
  const toast = useToast();
  const can = usePerm();
  const [cached, setCached] = useState<Sheet | null>(null);
  useEffect(() => { try { const s = localStorage.getItem(SKEY(invId)); if (s) setCached(JSON.parse(s)); } catch { /* sem cache */ } }, [invId]);
  const sheetQ = useQuery({ queryKey: ['count-sheet', invId], queryFn: () => api(`/stock/count/${invId}`) as Promise<Sheet>, refetchInterval: 30_000 });
  useEffect(() => { if (sheetQ.data) { setCached(sheetQ.data); try { localStorage.setItem(SKEY(invId), JSON.stringify(sheetQ.data)); } catch { /* cheio */ } } }, [sheetQ.data, invId]);
  const entriesQ = useQuery({ queryKey: ['count-entries', invId], queryFn: () => api(`/stock/count/${invId}/entries`) });
  const { queue, push, drop } = useCountQueue(() => { sheetQ.refetch(); entriesQ.refetch(); });
  const sheet = sheetQ.data ?? cached;
  const pendingFor = (id: string) => queue.filter((x) => x.invId === invId && x.body.productId === id).reduce((a, x) => a + Number(x.body.quantity), 0);

  const [tab, setTab] = useState<'count' | 'missing' | 'log'>('count');
  const [code, setCode] = useState('');
  const [sel, setSel] = useState<{ item: Item | null; product?: any; unitCode: string } | null>(null);
  const [qty, setQty] = useState('1');
  const [camera, setCamera] = useState(false);
  const [zeroAsk, setZeroAsk] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [err, setErr] = useState<unknown>();
  const input = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);

  const byCode = useMemo(() => {
    const m = new Map<string, { item: Item; unitCode: string }>();
    for (const it of sheet?.items ?? []) {
      for (const b of it.barcodes) m.set(b.code, { item: it, unitCode: b.unitCode });
      m.set(it.sku.toUpperCase(), { item: it, unitCode: it.baseUnit });
    }
    return m;
  }, [sheet]);
  const matches = useMemo(() => {
    const t = code.trim().toLowerCase();
    if (t.length < 2 || !sheet) return [];
    return sheet.items.filter((i) => i.description.toLowerCase().includes(t) || i.sku.toLowerCase().includes(t)).slice(0, 8);
  }, [code, sheet]);

  const pick = (item: Item | null, unitCode: string, product?: any) => {
    setSel({ item, unitCode, product }); setQty('1'); setCode('');
    setTimeout(() => { qtyRef.current?.focus(); qtyRef.current?.select(); }, 50);
  };
  /** Leitura: código de barras/SKU da lista; senão procura no cadastro (produto fora do inventário). */
  async function find(raw: string): Promise<string> {
    const c = raw.trim();
    if (!c) return '';
    const hit = byCode.get(c) ?? byCode.get(c.toUpperCase());
    if (hit) { pick(hit.item, hit.unitCode); return hit.item.description; }
    const r = await api('/products', { query: { q: c, pageSize: 2 } });
    const p = r.items?.[0];
    if (!p) throw new Error(`Código ${c} não encontrado`);
    const bc = p.barcodes?.find((b: any) => b.code === c && b.productUnitId);
    const unit = bc ? p.units.find((u: any) => u.id === bc.productUnitId)?.code : p.baseUnit;
    pick(null, unit ?? p.baseUnit, p);
    return `${p.description} (fora da lista)`;
  }
  async function onEnter() {
    try { if (matches.length === 1) pick(matches[0], matches[0].baseUnit); else await find(code); } catch (e) { toast.error(e); }
  }

  const units = sel ? (sel.item ? [{ code: sel.item.baseUnit, name: sel.item.baseUnit, factor: '1' }, ...sel.item.units.filter((u) => u.code !== sel.item!.baseUnit)] : (sel.product?.units ?? []).map((u: any) => ({ code: u.code, name: u.name, factor: u.factor }))) : [];
  const factor = Number(units.find((u: any) => u.code === sel?.unitCode)?.factor ?? 1);
  function confirm() {
    if (!sel) return;
    const n = Number(parseDecimal(qty) || 0);
    if (!(n > 0)) return toast.error('Informe a quantidade');
    const productId = sel.item?.productId ?? sel.product.id;
    const desc = sel.item?.description ?? sel.product.description;
    push({
      invId, at: Date.now(), label: desc,
      body: { productId, quantity: String(Math.round(n * factor * 1000) / 1000), unitCode: sel.unitCode, unitQty: String(n), clientRef: ref(), ...(sel.item ? {} : { addIfMissing: true }) },
    });
    toast.success(`+${num(n)} ${sel.unitCode} · ${desc}`);
    setSel(null);
    setTimeout(() => input.current?.focus(), 50);
  }

  const items = sheet?.items ?? [];
  const missing = items.filter((i) => i.countedQty === null && !pendingFor(i.productId));
  const countedN = items.length - missing.length;
  async function zeroMissing() {
    setErr(undefined); setFinishing(true);
    try {
      await api(`/stock/inventories/${invId}/counts`, { method: 'PUT', body: { items: missing.map((i) => ({ productId: i.productId, countedQty: '0' })) } });
      setZeroAsk(false); sheetQ.refetch(); toast.success('Itens não encontrados marcados como zero');
    } catch (e) { setErr(e); } finally { setFinishing(false); }
  }
  async function finish() {
    setErr(undefined); setFinishing(true);
    try {
      await api(`/stock/inventories/${invId}/submit`, { body: {} });
      toast.success('Contagem enviada para aprovação do gerente');
      onBack();
    } catch (e) { setErr(e); } finally { setFinishing(false); }
  }

  if (!sheet) return <Spinner label="Carregando inventário…" />;
  const selCounted = sel?.item ? Number(sel.item.countedQty ?? 0) + pendingFor(sel.item.productId) : null;
  return (
    <div className="mx-auto max-w-xl space-y-3 p-3">
      <div className="flex items-center gap-2">
        <button onClick={onBack} className="rounded-lg p-2 hover:bg-surface-2" aria-label="Voltar"><ArrowLeft className="h-5 w-5" /></button>
        <div className="min-w-0 flex-1"><p className="truncate font-semibold">Inventário #{sheet.number}{sheet.description ? ` · ${sheet.description}` : ''}</p><p className="text-xs text-muted">{countedN} de {items.length} produtos contados</p></div>
        {queue.length > 0 && <Badge tone="yellow"><CloudOff className="mr-1 inline h-3 w-3" />{queue.length} na fila</Badge>}
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-success transition-all" style={{ width: `${items.length ? (countedN / items.length) * 100 : 0}%` }} /></div>
      {sheet.status !== 'OPEN' && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Este inventário não está mais aberto para contagem.</p>}

      <div className="flex border-b border-base text-sm">
        {([['count', 'Contar'], ['missing', `Faltam (${missing.length})`], ['log', 'Lançamentos']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={cn('flex-1 border-b-2 py-2', tab === k ? 'border-brand font-medium text-brand' : 'border-transparent text-muted')}>{l}</button>
        ))}
      </div>

      {tab === 'count' && (
        <div className="space-y-3">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
              <Input ref={input} autoFocus className="h-12 pl-10 text-base" placeholder="Leia o código ou digite o nome" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } }} />
            </div>
            <Button className="h-12" variant="secondary" onClick={() => setCamera(true)} aria-label="Ler com a câmera"><Camera className="h-5 w-5" /></Button>
          </div>
          {matches.length > 0 && !sel && (
            <div className="rounded-lg border border-base">
              {matches.map((m) => <button key={m.productId} onClick={() => pick(m, m.baseUnit)} className="block w-full border-b border-base px-3 py-2.5 text-left text-sm last:border-0 hover:bg-surface-2">{m.description}<span className="ml-2 text-xs text-muted">{m.sku}</span></button>)}
            </div>
          )}
          {sel && (
            <div className="space-y-3 rounded-xl border-2 border-brand bg-surface p-4">
              <div>
                <p className="text-lg font-semibold leading-tight">{sel.item?.description ?? sel.product.description}</p>
                <p className="text-xs text-muted">{sel.item?.sku ?? sel.product.sku}{selCounted !== null ? ` · já contado: ${num(selCounted)} ${sel.item!.baseUnit}` : ''}</p>
                {!sel.item && <p className="mt-1 text-xs font-medium text-warning">Este produto não está na lista do inventário: ao somar, ele será incluído.</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                {units.map((u: any) => (
                  <button key={u.code} onClick={() => setSel({ ...sel, unitCode: u.code })} className={cn('rounded-lg border px-3 py-2 text-sm', sel.unitCode === u.code ? 'border-brand bg-brand text-white' : 'border-base')}>
                    {u.code}{Number(u.factor) !== 1 ? ` (${num(u.factor)})` : ''}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Button variant="secondary" className="h-14 w-14" onClick={() => setQty(String(Math.max(0, Number(parseDecimal(qty) || 0) - 1)))} aria-label="Menos"><Minus className="h-5 w-5" /></Button>
                <Input ref={qtyRef} inputMode="decimal" className="h-14 flex-1 text-center text-2xl font-bold" value={qty} onChange={(e) => setQty(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); confirm(); } }} aria-label="Quantidade" />
                <Button variant="secondary" className="h-14 w-14" onClick={() => setQty(String(Number(parseDecimal(qty) || 0) + 1))} aria-label="Mais"><Plus className="h-5 w-5" /></Button>
              </div>
              {factor !== 1 && <p className="text-center text-sm text-muted">= {num(Number(parseDecimal(qty) || 0) * factor)} {sel.item?.baseUnit ?? sel.product.baseUnit}</p>}
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => { setSel(null); input.current?.focus(); }}>Cancelar</Button>
                <Button size="lg" className="h-12 flex-1 text-base" onClick={confirm}><Plus className="h-5 w-5" /> Somar à contagem</Button>
              </div>
            </div>
          )}
          {!sel && <p className="text-center text-xs text-muted">Conte cada lugar separadamente (gôndola, depósito, câmara fria): as contagens se somam. Se outra pessoa estiver contando, as contagens dela também entram.</p>}
          <CameraScanner open={camera} onClose={() => setCamera(false)} onCode={async (c) => { const r = await find(c); setCamera(false); return r; }} />
        </div>
      )}

      {tab === 'missing' && (
        <div className="space-y-2">
          {missing.length === 0 ? <p className="py-6 text-center text-sm text-success"><Check className="mx-auto mb-1 h-6 w-6" />Todos os produtos foram contados.</p> : (
            <div className="rounded-lg border border-base">
              {missing.map((m) => <button key={m.productId} onClick={() => { setTab('count'); pick(m, m.baseUnit); }} className="block w-full border-b border-base px-3 py-2.5 text-left text-sm last:border-0 hover:bg-surface-2">{m.description}<span className="ml-2 text-xs text-muted">{m.sku}</span></button>)}
            </div>
          )}
        </div>
      )}

      {tab === 'log' && (
        <div className="space-y-1">
          {queue.filter((x) => x.invId === invId).map((x) => (
            <div key={x.body.clientRef} className="flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm dark:bg-amber-950/30">
              <span className="min-w-0 flex-1 truncate">{x.label} · +{num(x.body.unitQty ?? x.body.quantity)} {x.body.unitCode} <span className="text-xs text-muted">(aguardando internet)</span></span>
              <Button size="sm" variant="ghost" onClick={() => drop(x.body.clientRef)}>Cancelar</Button>
            </div>
          ))}
          {(entriesQ.data ?? []).map((e: any) => (
            <div key={e.id} className={cn('flex items-center justify-between gap-2 border-b border-base px-1 py-2 text-sm', (e.undone || Number(e.quantity) < 0) && 'text-muted')}>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{e.product?.description}</span>
                <span className="text-xs text-muted">{Number(e.quantity) < 0 ? 'Desfeito: ' : ''}{num(e.unitQty ?? e.quantity)} {e.unitCode ?? e.product?.baseUnit} · {e.userName} · {date(e.createdAt, true)}</span>
              </span>
              {!e.undone && Number(e.quantity) > 0 && sheet.status === 'OPEN' && (
                <Button size="sm" variant="ghost" onClick={async () => {
                  try { await api(`/stock/count/${invId}/entries`, { body: { productId: e.productId, quantity: '1', undoOfId: e.id, clientRef: ref() } }); entriesQ.refetch(); sheetQ.refetch(); toast.success('Lançamento desfeito'); } catch (x) { toast.error(x); }
                }}><Undo2 className="h-4 w-4" /> Desfazer</Button>
              )}
            </div>
          ))}
          {!entriesQ.data?.length && !queue.length && <p className="py-6 text-center text-sm text-muted">Nenhum lançamento ainda.</p>}
        </div>
      )}

      {sheet.status === 'OPEN' && can('stock.inventory') && (
        <div className="space-y-2 border-t border-base pt-3">
          <ErrorBox error={err} />
          {missing.length > 0
            ? <Button variant="secondary" className="w-full" onClick={() => setZeroAsk(true)}>Terminei: marcar os {missing.length} não encontrados como zero</Button>
            : <Button className="w-full" disabled={queue.length > 0} loading={finishing} onClick={finish}><ListChecks className="h-4 w-4" /> Concluir e enviar para aprovação</Button>}
          {queue.length > 0 && <p className="text-center text-xs text-muted">Aguarde as contagens da fila serem enviadas para concluir.</p>}
        </div>
      )}
      <ConfirmDialog open={zeroAsk} title="Marcar como zero?" message={`Os ${missing.length} produtos que ninguém contou serão registrados com quantidade 0 (não encontrados). Confira a aba "Faltam" antes.`} confirmLabel="Marcar como zero" danger loading={finishing} onConfirm={zeroMissing} onClose={() => setZeroAsk(false)} />
    </div>
  );
}

export default function InventoryMobilePage() {
  const { data: me, isLoading, error } = useMe();
  const can = usePerm();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const enabled = !!me?.activeTenant && can('stock.inventory');
  const open = useQuery({ queryKey: ['count-open'], queryFn: () => api('/stock/count/open'), enabled });
  const [current, setCurrent] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [desc, setDesc] = useState('');
  useEffect(() => { if (error) router.replace('/login?next=/inventario'); }, [error, router]);
  if (isLoading || !me) return <Spinner label="Carregando…" />;
  async function logout() { await api('/auth/logout', { body: {} }).catch(() => {}); qc.clear(); router.push('/login'); }
  async function create() {
    try {
      const inv = await api('/stock/inventories', { body: { description: desc || 'Inventário geral' } });
      setCreating(false); setDesc(''); open.refetch(); setCurrent(inv.id);
    } catch (e) { toast.error(e); }
  }
  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <header className="sticky top-0 z-10 flex h-14 items-center gap-3 bg-brand-dark px-4 text-white">
        <Logo className="[&_span_span]:text-blue-200" />
        <span className="ml-auto truncate text-sm">{me.user.name}</span>
        <button onClick={logout} aria-label="Sair" className="rounded-lg bg-white/15 p-2"><LogOut className="h-4 w-4" /></button>
      </header>
      {!can('stock.inventory') ? <p className="p-6 text-center text-sm text-muted">Seu usuário não tem permissão para contar inventário.</p>
        : current ? <Counting invId={current} onBack={() => { setCurrent(null); open.refetch(); }} />
          : (
            <div className="mx-auto max-w-xl space-y-3 p-3">
              <div className="flex items-center justify-between"><h1 className="text-lg font-semibold">Inventários abertos</h1><Link href="/estoque" className="text-sm text-brand">Ir para o estoque</Link></div>
              {open.isLoading ? <Spinner /> : !open.data?.length ? <p className="py-6 text-center text-sm text-muted">Nenhum inventário aberto.</p> : open.data.map((i: any) => (
                <button key={i.id} onClick={() => setCurrent(i.id)} className="block w-full rounded-xl border border-base bg-surface p-4 text-left">
                  <p className="font-semibold">#{i.number} · {i.description ?? 'Inventário'}</p>
                  <p className="text-sm text-muted">{i.warehouse} · aberto em {date(i.createdAt)}</p>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-success" style={{ width: `${i.total ? (i.counted / i.total) * 100 : 0}%` }} /></div>
                  <p className="mt-1 text-xs text-muted">{i.counted} de {i.total} contados</p>
                </button>
              ))}
              <Button variant="secondary" className="w-full" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Abrir inventário de todos os produtos</Button>
              <p className="text-center text-xs text-muted">Para contar só uma categoria ou alguns produtos, abra o inventário pela tela Estoque no computador; ele aparece aqui.</p>
            </div>
          )}
      <Modal open={creating} onClose={() => setCreating(false)} title="Abrir inventário" footer={<Button onClick={create}>Abrir</Button>}>
        <Input placeholder="Descrição (ex.: Inventário de fim de mês)" value={desc} onChange={(e) => setDesc(e.target.value)} />
        <p className="mt-2 text-xs text-muted">O inventário inclui todos os produtos ativos do depósito padrão. A aprovação do ajuste é feita depois por um gerente.</p>
      </Modal>
    </div>
  );
}
