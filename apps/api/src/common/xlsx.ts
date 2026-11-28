import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { BusinessError } from './errors';

/**
 * Planilhas Excel (.xlsx): exportação com colunas tipadas e importação da primeira aba.
 * Textos que começam com = + - @ recebem apóstrofo (mesma proteção do CSV contra fórmulas).
 */
export type XlsxColumn = { key: string; label: string; type?: 'text' | 'money' | 'number' | 'percent' | 'date' | 'datetime'; width?: number };

const safeText = (v: unknown) => {
  const s = String(v);
  return /^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s) ? `'${s}` : s;
};

export async function toXlsx(sheetName: string, rows: Record<string, unknown>[], columns: XlsxColumn[], opts: { title?: string } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'DistribuiFlow';
  wb.created = new Date();
  const ws = wb.addWorksheet(sheetName.slice(0, 31).replace(/[\\/*?:[\]]/g, ' '), { views: [{ state: 'frozen', ySplit: opts.title ? 2 : 1 }] });
  if (opts.title) {
    ws.addRow([opts.title]).font = { bold: true, size: 13 };
  }
  const header = ws.addRow(columns.map((c) => c.label));
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } }; });
  for (const r of rows) {
    ws.addRow(columns.map((c) => {
      const v = r[c.key];
      if (v === null || v === undefined || v === '') return null;
      switch (c.type) {
        case 'money': case 'number': case 'percent': { const n = Number(v); return Number.isFinite(n) ? (c.type === 'percent' ? n / 100 : n) : safeText(v); }
        case 'date': case 'datetime': { const d = v instanceof Date ? v : new Date(String(v)); return Number.isNaN(d.getTime()) ? safeText(v) : d; }
        default: return typeof v === 'boolean' ? (v ? 'sim' : 'não') : safeText(v);
      }
    }));
  }
  columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.width ?? Math.min(48, Math.max(10, c.label.length + 2, ...rows.slice(0, 200).map((r) => String(r[c.key] ?? '').length + 2)));
    if (c.type === 'money') col.numFmt = '"R$" #,##0.00;[Red]-"R$" #,##0.00';
    else if (c.type === 'number') col.numFmt = '#,##0.###';
    else if (c.type === 'percent') col.numFmt = '0.00%';
    else if (c.type === 'date') col.numFmt = 'dd/mm/yyyy';
    else if (c.type === 'datetime') col.numFmt = 'dd/mm/yyyy hh:mm';
  });
  ws.autoFilter = { from: { row: opts.title ? 2 : 1, column: 1 }, to: { row: opts.title ? 2 : 1, column: columns.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function sendXlsx(res: Response, filename: string, buf: Buffer) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`);
  res.send(buf);
}

/** Nome de coluna normalizado: "Código de Barras" → "codigo_de_barras". */
export function normalizeHeader(h: string) {
  return h.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

const MAX_ROWS = 10_000;

/** Lê a primeira aba: primeira linha = cabeçalho. Valores viram texto (números com ponto decimal). */
export async function parseXlsx(buf: Buffer): Promise<Record<string, string>[]> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as any); } catch { throw new BusinessError('INVALID_FILE', 'Arquivo não é uma planilha .xlsx válida'); }
  const ws = wb.worksheets[0];
  if (!ws) throw new BusinessError('INVALID_FILE', 'Planilha vazia');
  if (ws.rowCount > MAX_ROWS + 1) throw new BusinessError('TOO_MANY_ROWS', `Máximo de ${MAX_ROWS} linhas por importação`);
  const headers: string[] = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => { headers[col] = normalizeHeader(String(cell.text ?? '')); });
  const out: Record<string, string>[] = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const rec: Record<string, string> = {};
    let any = false;
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const h = headers[col];
      if (!h) return;
      const v: any = cell.value;
      let s: string;
      if (v instanceof Date) s = v.toISOString().slice(0, 10);
      else if (typeof v === 'number') s = String(v); // ponto decimal
      else if (v && typeof v === 'object' && 'result' in v) s = String(v.result ?? '');
      else if (v && typeof v === 'object' && 'richText' in v) s = v.richText.map((t: any) => t.text).join('');
      else if (v && typeof v === 'object' && 'text' in v) s = String(v.text);
      else s = String(v ?? '');
      s = s.trim();
      if (s) { rec[h] = s; any = true; }
    });
    if (any) out.push(rec);
  });
  return out;
}

/** Arquivo enviado pela tela (base64) → linhas, aceitando .xlsx ou .csv. */
export async function rowsFromUpload(input: { csv?: string; file?: string; fileName?: string; mapping?: Record<string, string> | null }, parseCsv: (t: string) => Record<string, string>[]) {
  return applyMapping(await readUpload(input, parseCsv), input.mapping);
}

/**
 * Planilha exportada de outro sistema: cada coluna nossa pode vir com outro nome ("Produto" em vez de "descricao").
 * mapping = { campo_nosso: cabecalho_da_planilha }. Os cabeçalhos são comparados já normalizados.
 */
export function applyMapping(rows: Record<string, string>[], mapping?: Record<string, string> | null) {
  const pairs = Object.entries(mapping ?? {}).map(([ours, theirs]) => [normalizeHeader(ours), normalizeHeader(String(theirs ?? ''))] as const).filter(([o, t]) => o && t && o !== t);
  if (!pairs.length) return rows;
  return rows.map((r) => {
    const out = { ...r };
    for (const [o, t] of pairs) out[o] = r[t] ?? '';
    return out;
  });
}

/** Cabeçalhos (normalizados) presentes nas linhas, na ordem em que aparecem. */
export function headersOf(rows: Record<string, string>[]) {
  const seen: string[] = [];
  for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) if (!seen.includes(k)) seen.push(k);
  return seen;
}

async function readUpload(input: { csv?: string; file?: string; fileName?: string }, parseCsv: (t: string) => Record<string, string>[]) {
  if (input.csv) return normalizeKeys(parseCsv(input.csv));
  if (!input.file) throw new BusinessError('FILE_REQUIRED', 'Envie um arquivo .xlsx ou .csv');
  const buf = Buffer.from(input.file, 'base64');
  if (buf.length > 5 * 1024 * 1024) throw new BusinessError('FILE_TOO_BIG', 'Arquivo maior que 5 MB');
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b; // .xlsx é um zip
  if (isZip) return parseXlsx(buf);
  return normalizeKeys(parseCsv(buf.toString('utf8')));
}

function normalizeKeys(rows: Record<string, string>[]) {
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [normalizeHeader(k), v])));
}
