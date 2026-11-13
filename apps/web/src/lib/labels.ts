import { barcodeSvg } from './barcode';

/** Papéis suportados: folhas (várias etiquetas por página) e rolos de impressora térmica (uma por página). */
export type Paper = {
  key: string; name: string; kind: 'sheet' | 'roll';
  w: number; h: number; // etiqueta (mm)
  page?: { w: number; h: number; cols: number; rows: number; top: number; left: number; gapX: number; gapY: number };
};
export const PAPERS: Paper[] = [
  { key: 'roll-40x25', name: 'Rolo térmico 40 × 25 mm', kind: 'roll', w: 40, h: 25 },
  { key: 'roll-50x30', name: 'Rolo térmico 50 × 30 mm', kind: 'roll', w: 50, h: 30 },
  { key: 'roll-60x40', name: 'Rolo térmico 60 × 40 mm', kind: 'roll', w: 60, h: 40 },
  { key: 'roll-100x50', name: 'Rolo térmico 100 × 50 mm', kind: 'roll', w: 100, h: 50 },
  { key: 'a4-3x8', name: 'Folha A4 — 24 etiquetas 70 × 37 mm', kind: 'sheet', w: 70, h: 37, page: { w: 210, h: 297, cols: 3, rows: 8, top: 0.5, left: 0, gapX: 0, gapY: 0 } },
  { key: 'pimaco-6180', name: 'Pimaco 6180 (Carta) — 30 etiquetas 66,7 × 25,4 mm', kind: 'sheet', w: 66.7, h: 25.4, page: { w: 215.9, h: 279.4, cols: 3, rows: 10, top: 12.7, left: 4.8, gapX: 3.1, gapY: 0 } },
  { key: 'pimaco-6181', name: 'Pimaco 6181 (Carta) — 20 etiquetas 101,6 × 25,4 mm', kind: 'sheet', w: 101.6, h: 25.4, page: { w: 215.9, h: 279.4, cols: 2, rows: 10, top: 12.7, left: 4, gapX: 4.8, gapY: 0 } },
  { key: 'pimaco-6182', name: 'Pimaco 6182 (Carta) — 14 etiquetas 101,6 × 33,9 mm', kind: 'sheet', w: 101.6, h: 33.9, page: { w: 215.9, h: 279.4, cols: 2, rows: 7, top: 21.2, left: 4, gapX: 4.8, gapY: 0 } },
];

export type LabelItem = {
  id: string; sku: string; description: string; baseUnit: string; barcode: string | null; price: string;
  promo: { price: string; name: string; endsAt: string | null } | null;
  qtyPromo: { minQty: string; price: string } | null;
  wholesale: { minQty: string; price: string } | null;
  units: { code: string; name: string; factor: string; price: string }[];
};
export type LabelOptions = { model: 'gondola' | 'product'; paper: Paper; showPrice: boolean; startAt: number; offsetX: number; offsetY: number; company: string };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const brl = (v: string | number) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const n = (v: string | number) => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const ddmm = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });

/** Conteúdo de uma etiqueta. Tamanhos de fonte em mm, proporcionais à altura. */
function label(it: LabelItem, o: LabelOptions) {
  const h = o.paper.h;
  const small = h < 30;
  const extras: string[] = [];
  if (it.units[0]) extras.push(`${esc(it.units[0].code)} c/ ${n(it.units[0].factor)}: <b>${brl(it.units[0].price)}</b>`);
  if (it.qtyPromo) extras.push(`A partir de ${n(it.qtyPromo.minQty)}: <b>${brl(it.qtyPromo.price)}</b>/${esc(it.baseUnit)}`);
  else if (it.wholesale) extras.push(`Atacado a partir de ${n(it.wholesale.minQty)}: <b>${brl(it.wholesale.price)}</b>/${esc(it.baseUnit)}`);
  const bc = it.barcode || it.sku;
  if (o.model === 'product') {
    return `<div class="desc" style="font-size:${(h * 0.1).toFixed(2)}mm">${esc(it.description)}</div>
      <div class="bc" style="height:${(h * (o.showPrice ? 0.42 : 0.52)).toFixed(2)}mm">${barcodeSvg(bc)}</div>
      <div class="row" style="font-size:${(h * 0.085).toFixed(2)}mm"><span>${esc(bc)}</span>${o.showPrice ? `<b style="font-size:${(h * 0.13).toFixed(2)}mm">${brl(it.promo?.price ?? it.price)}</b>` : ''}</div>`;
  }
  // Gôndola
  // Preço o maior possível sem estourar a largura (dígitos ~0,6 da altura da fonte, em negrito).
  const shown = brl(it.promo?.price ?? it.price);
  const usable = o.paper.w - 2 * Math.min(2, h * 0.06);
  const fit = usable / (shown.length * 0.62 + (it.baseUnit.length + 1) * 0.62 * 0.35 + 0.3);
  const priceSize = Math.min(h * (it.promo ? 0.3 : 0.36), fit);
  const priceBlock = it.promo
    ? `<div class="de" style="font-size:${(h * 0.085).toFixed(2)}mm">DE <s>${brl(it.price)}</s> POR</div>
       <div class="price promo" style="font-size:${priceSize.toFixed(2)}mm">${brl(it.promo.price)}<small>/${esc(it.baseUnit)}</small></div>`
    : `<div class="price" style="font-size:${priceSize.toFixed(2)}mm">${brl(it.price)}<small>/${esc(it.baseUnit)}</small></div>`;
  return `<div class="desc" style="font-size:${(h * (small ? 0.11 : 0.095)).toFixed(2)}mm">${esc(it.description)}</div>
    ${priceBlock}
    ${extras.length && !small ? `<div class="extra" style="font-size:${(h * 0.075).toFixed(2)}mm">${extras.slice(0, 2).join(' · ')}</div>` : ''}
    <div class="foot" style="font-size:${(h * 0.06).toFixed(2)}mm"><span>${esc(it.sku)}${it.promo?.endsAt ? ` · promoção até ${ddmm(it.promo.endsAt)}` : ''}</span>${!small && o.paper.w >= 60 && it.barcode ? `<span class="mini">${barcodeSvg(it.barcode)}</span>` : `<span>${esc(o.company)}</span>`}</div>`;
}

/** Documento HTML completo pronto para imprimir (cada item repetido pela sua quantidade). */
export function labelsHtml(items: { item: LabelItem; qty: number }[], o: LabelOptions) {
  const list = items.flatMap(({ item, qty }) => Array.from({ length: Math.max(0, qty) }, () => item));
  const p = o.paper;
  const pad = Math.min(2, p.h * 0.06);
  const css = `
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff}
    .l{width:${p.w}mm;height:${p.h}mm;padding:${pad}mm;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between}
    .desc{font-weight:700;line-height:1.1;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;text-transform:uppercase}
    .price{font-weight:800;line-height:1;text-align:right;white-space:nowrap}
    .price small{font-size:35%;font-weight:600;margin-left:.5mm}
    .promo{color:#000}
    .de{text-align:right;font-weight:700}
    .extra{line-height:1.15}
    .foot{display:flex;justify-content:space-between;align-items:flex-end;gap:1mm;color:#333}
    .foot .mini{display:block;width:40%;height:5mm}
    .bc{width:100%}
    .row{display:flex;justify-content:space-between;align-items:baseline}
    ${p.kind === 'roll'
      ? `@page{size:${p.w}mm ${p.h}mm;margin:0} .l{page-break-after:always;margin-left:${o.offsetX}mm;margin-top:${o.offsetY}mm}`
      : `@page{size:${p.page!.w}mm ${p.page!.h}mm;margin:0}
         .sheet{width:${p.page!.w}mm;height:${p.page!.h}mm;padding:${p.page!.top + o.offsetY}mm 0 0 ${p.page!.left + o.offsetX}mm;display:grid;
           grid-template-columns:repeat(${p.page!.cols},${p.w}mm);grid-auto-rows:${p.h}mm;column-gap:${p.page!.gapX}mm;row-gap:${p.page!.gapY}mm;page-break-after:always;overflow:hidden}
         .sheet:last-child{page-break-after:auto}`}
    @media screen{body{background:#e5e7eb;padding:8px}.l{background:#fff;outline:1px dashed #9ca3af}.sheet{background:#fff;margin-bottom:8px}}`;
  let body = '';
  if (p.kind === 'roll') body = list.map((it) => `<div class="l">${label(it, o)}</div>`).join('');
  else {
    const per = p.page!.cols * p.page!.rows;
    const cells = [...Array.from({ length: Math.max(0, Math.min(o.startAt - 1, per - 1)) }, () => null), ...list];
    for (let i = 0; i < cells.length; i += per) {
      body += `<div class="sheet">${cells.slice(i, i + per).map((it) => (it ? `<div class="l">${label(it, o)}</div>` : '<div></div>')).join('')}</div>`;
    }
  }
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Etiquetas</title><style>${css}</style></head><body>${body}</body></html>`;
}

export function printHtml(html: string) {
  const w = window.open('', '_blank', 'width=900,height=900');
  if (!w) throw new Error('O navegador bloqueou a janela de impressão. Permita pop-ups para este site.');
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 400);
}
