/**
 * PDV sem internet (contingência).
 *  - Catálogo (produtos, embalagens, códigos de barras, preços, promoções) guardado neste computador (IndexedDB).
 *  - Preço calculado aqui com a MESMA regra do servidor (embalagem → atacado → padrão; promoção vigente se menor).
 *    Tabela de preço por cliente não vale offline (venda sem cliente).
 *  - Vendas ficam numa fila local com identificador único (idempotencyKey): ao voltar a internet, são registradas
 *    com a hora real; reenviar não duplica.
 */
import { ApiError } from './api';

export type OfflineCatalog = {
  generatedAt: string;
  products: any[];
  promotions: { productId: string; price: string; minBaseQty: string; name: string }[];
  maxDiscountPercent: string;
  canOverrideDiscount: boolean;
};
export type QueuedSale = {
  idempotencyKey: string; ref: string; at: string; total: number; body: any; receipt: string;
  status: 'pending' | 'failed'; error?: string; tries: number;
};

/** Falta de conexão ou servidor fora do ar (não é erro de regra). */
export const isNetworkError = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status >= 502;

// ---------- IndexedDB mínimo (chave → valor) ----------
const DB = 'df-pdv';
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function get<T>(key: string): Promise<T | undefined> {
  try {
    const db = await idb();
    return await new Promise<T | undefined>((res, rej) => {
      const q = db.transaction('kv').objectStore('kv').get(key);
      q.onsuccess = () => res(q.result as T | undefined);
      q.onerror = () => rej(q.error);
    });
  } catch { return undefined; }
}
async function set(key: string, value: unknown) {
  const db = await idb();
  await new Promise<void>((res, rej) => {
    const t = db.transaction('kv', 'readwrite');
    t.objectStore('kv').put(value, key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}

export const loadCatalog = (tenantId: string) => get<OfflineCatalog>(`catalog:${tenantId}`);
export const saveCatalog = (tenantId: string, c: OfflineCatalog) => set(`catalog:${tenantId}`, c);
export const loadQueue = async (tenantId: string) => (await get<QueuedSale[]>(`queue:${tenantId}`)) ?? [];
export const saveQueue = (tenantId: string, q: QueuedSale[]) => set(`queue:${tenantId}`, q);

/** Número local da venda offline (ex.: OFF-7K2P-0003), único por computador. */
export function nextRef() {
  let dev = '';
  let n = 0;
  try {
    dev = localStorage.getItem('df:pdv-device') || Math.random().toString(36).slice(2, 6).toUpperCase();
    localStorage.setItem('df:pdv-device', dev);
    n = Number(localStorage.getItem('df:pdv-seq') || 0) + 1;
    localStorage.setItem('df:pdv-seq', String(n));
  } catch { dev = 'LOCAL'; n = Date.now() % 10000; }
  return `OFF-${dev}-${String(n).padStart(4, '0')}`;
}

// ---------- Busca e preço locais ----------
export function findByCode(c: OfflineCatalog, code: string): { product: any; unitCode: string } | null {
  for (const p of c.products) {
    const b = p.barcodes?.find((x: any) => x.code === code);
    if (b) return { product: p, unitCode: p.units.find((u: any) => u.id === b.productUnitId)?.code ?? p.baseUnit };
  }
  const p = c.products.find((x) => x.sku?.toUpperCase() === code.toUpperCase());
  return p ? { product: p, unitCode: p.baseUnit } : null;
}

export function searchLocal(c: OfflineCatalog, q: string, limit = 8) {
  const t = q.trim().toLowerCase();
  if (t.length < 2) return [];
  return c.products.filter((p) => p.description.toLowerCase().includes(t) || p.sku?.toLowerCase().includes(t) || p.brand?.toLowerCase?.().includes(t)).slice(0, limit);
}

const money = (n: number) => Math.round(n * 100) / 100;

/** Preço unitário da embalagem: mesma regra do servidor (sem tabela de cliente). */
export function localUnitPrice(c: OfflineCatalog, product: any, unitCode: string, baseQty: number) {
  const unit = product.units.find((u: any) => u.code === unitCode) ?? { factor: '1', salePrice: null };
  const factor = Number(unit.factor);
  let price: number;
  let source = 'DEFAULT';
  if (unit.salePrice != null) { price = money(Number(unit.salePrice)); source = 'UNIT'; }
  else if (product.wholesalePrice && product.wholesaleMinQty && baseQty >= Number(product.wholesaleMinQty)) { price = money(Number(product.wholesalePrice) * factor); source = 'WHOLESALE'; }
  else price = money(Number(product.salePrice) * factor);
  const promos = c.promotions.filter((p) => p.productId === product.id && Number(p.minBaseQty) <= baseQty);
  if (promos.length) {
    const best = promos.reduce((a, b) => (Number(b.price) < Number(a.price) ? b : a));
    const pp = money(Number(best.price) * factor);
    if (pp < price) { price = pp; source = 'PROMOTION'; }
  }
  return { unitPrice: price, source, factor };
}

/** Equivalente local de /sales/quote. */
export function localQuote(c: OfflineCatalog, cart: { product: any; unitCode: string; quantity: string }[], parse: (s: string) => string) {
  const lines = cart.map((l) => {
    const qty = Number(parse(l.quantity) || 0);
    const factor = Number(l.product.units.find((u: any) => u.code === l.unitCode)?.factor ?? 1);
    const base = qty * factor;
    const { unitPrice, source } = localUnitPrice(c, l.product, l.unitCode, base);
    return { unitPrice: unitPrice.toFixed(2), gross: money(unitPrice * qty).toFixed(2), baseQuantity: String(base), priceSource: source };
  });
  return { lines, subtotal: lines.reduce((a, l) => a + Number(l.gross), 0).toFixed(2), maxDiscountPercent: c.maxDiscountPercent, canOverrideDiscount: c.canOverrideDiscount };
}

/** Comprovante não fiscal da venda feita sem internet. */
export function offlineReceipt(o: { company: string; ref: string; at: Date; operator: string; lines: { description: string; quantity: string; unitCode: string; unitPrice: string; discount: number; total: number }[]; subtotal: number; discount: number; total: number; payments: { label: string; amount: number; change?: number }[] }) {
  const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' ');
  return [
    o.company,
    '----------------------------------------',
    '*** COMPROVANTE NÃO FISCAL ***',
    '*** VENDA SEM INTERNET (CONTINGÊNCIA) ***',
    `Venda ${o.ref}  ${o.at.toLocaleString('pt-BR')}`,
    `Operador: ${o.operator}`,
    '----------------------------------------',
    ...o.lines.map((l) => `${l.description}\n  ${l.quantity} ${l.unitCode} x ${brl(Number(l.unitPrice))}${l.discount > 0 ? ` -${brl(l.discount)}` : ''} = ${brl(l.total)}`),
    '----------------------------------------',
    `Subtotal: ${brl(o.subtotal)}`,
    o.discount > 0 ? `Descontos: -${brl(o.discount)}` : '',
    `TOTAL: ${brl(o.total)}`,
    ...o.payments.map((p) => `${p.label}: ${brl(p.amount)}${p.change ? ` (troco ${brl(p.change)})` : ''}`),
    '----------------------------------------',
    'Registrada no sistema quando a internet voltar.',
  ].filter(Boolean).join('\n');
}

// ---------- Dados mínimos para abrir o PDV sem internet ----------
const SNAP = 'df:pdv-snapshot';
export function saveSnapshot(s: { me: any; cash: any; settings: any }) {
  try { localStorage.setItem(SNAP, JSON.stringify({ ...s, savedAt: new Date().toISOString() })); } catch { /* sem armazenamento */ }
}
export function loadSnapshot(): { me: any; cash: any; settings: any; savedAt: string } | null {
  try { const s = localStorage.getItem(SNAP); return s ? JSON.parse(s) : null; } catch { return null; }
}
export function clearSnapshot() {
  try { localStorage.removeItem(SNAP); } catch { /* sem armazenamento */ }
}
