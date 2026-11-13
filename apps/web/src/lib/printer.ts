'use client';
/**
 * Impressão de cupom/pedido neste computador.
 *  - "browser": janela de impressão do navegador, formatada para 58 ou 80 mm (qualquer impressora instalada).
 *    Dica: no Chrome com --kiosk-printing a janela não aparece e imprime direto na impressora padrão.
 *  - "serial": conexão direta (Web Serial, Chrome/Edge) com impressora térmica ESC/POS — imprime na hora,
 *    corta o papel e abre a gaveta de dinheiro ligada à impressora.
 * A configuração é deste computador (localStorage), não da empresa.
 */
export interface PrinterSettings { mode: 'browser' | 'serial'; width: 58 | 80; autoPrint: boolean; drawerOnCash: boolean; baudRate: number; cut: boolean }
const KEY = 'df:printer';
export const DEFAULT_PRINTER: PrinterSettings = { mode: 'browser', width: 80, autoPrint: false, drawerOnCash: false, baudRate: 9600, cut: true };

export function getPrinter(): PrinterSettings {
  try { return { ...DEFAULT_PRINTER, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return DEFAULT_PRINTER; }
}
export function savePrinter(s: PrinterSettings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* sem armazenamento */ }
}
export const serialSupported = () => typeof navigator !== 'undefined' && 'serial' in navigator;

// ---------- ESC/POS ----------

/** Página de código 850 (Latin-1/português) para os acentos mais comuns. */
const CP850: Record<string, number> = {
  'Ç': 0x80, 'ü': 0x81, 'é': 0x82, 'â': 0x83, 'ä': 0x84, 'à': 0x85, 'å': 0x86, 'ç': 0x87, 'ê': 0x88, 'ë': 0x89, 'è': 0x8a, 'ï': 0x8b, 'î': 0x8c, 'ì': 0x8d, 'Ä': 0x8e, 'Å': 0x8f,
  'É': 0x90, 'ô': 0x93, 'ö': 0x94, 'ò': 0x95, 'û': 0x96, 'ù': 0x97, 'Ö': 0x99, 'Ü': 0x9a, 'á': 0xa0, 'í': 0xa1, 'ó': 0xa2, 'ú': 0xa3, 'ñ': 0xa4, 'Ñ': 0xa5, 'ª': 0xa6, 'º': 0xa7,
  'Á': 0xb5, 'Â': 0xb6, 'À': 0xb7, 'ã': 0xc6, 'Ã': 0xc7, 'Ê': 0xd2, 'Í': 0xd6, 'Ó': 0xe0, 'Ô': 0xe2, 'õ': 0xe4, 'Õ': 0xe5, 'Ú': 0xe9, '°': 0xf8,
};
export function encodeCp850(text: string) {
  const out: number[] = [];
  for (const ch of text.replace(/\r\n/g, '\n')) {
    const c = ch.codePointAt(0)!;
    if (c === 0x0a || (c >= 0x20 && c < 0x7f)) out.push(c);
    else if (CP850[ch] !== undefined) out.push(CP850[ch]);
    else if (ch === '•' || ch === '·') out.push(0x2d);
    else if (ch === '—' || ch === '–') out.push(0x2d);
    else out.push(0x3f); // ?
  }
  return out;
}
const ESC = 0x1b;
const GS = 0x1d;
/** Bytes ESC/POS: inicializa, página 850, texto, avanço, corte (opcional) e gaveta (opcional). */
export function escposBytes(text: string, opts: { cut?: boolean; drawer?: boolean } = {}) {
  const b: number[] = [ESC, 0x40, ESC, 0x74, 2];
  b.push(...encodeCp850(text.endsWith('\n') ? text : `${text}\n`), 0x0a, 0x0a, 0x0a);
  if (opts.cut) b.push(GS, 0x56, 0x42, 0x00); // corte parcial com avanço
  if (opts.drawer) b.push(ESC, 0x70, 0x00, 0x19, 0xfa); // pulso no pino 2 (gaveta)
  return new Uint8Array(b);
}
export const drawerBytes = () => new Uint8Array([ESC, 0x40, ESC, 0x70, 0x00, 0x19, 0xfa]);

// ---------- Conexão serial ----------

async function grantedPort(): Promise<any | null> {
  if (!serialSupported()) return null;
  const ports = await (navigator as any).serial.getPorts();
  return ports[0] ?? null;
}
/** Pede ao usuário para escolher a impressora (precisa de clique). */
export async function choosePrinterPort() {
  if (!serialSupported()) throw new Error('Este navegador não permite conexão direta. Use o Chrome ou o Edge no computador.');
  return (navigator as any).serial.requestPort();
}
async function writeSerial(bytes: Uint8Array, s: PrinterSettings) {
  const port = await grantedPort();
  if (!port) throw new Error('Impressora não conectada. Em Configurações › Operação e PDV › Impressora, clique em "Conectar impressora".');
  if (!port.readable && !port.writable) await port.open({ baudRate: s.baudRate });
  else if (!port.writable) await port.open({ baudRate: s.baudRate });
  const writer = port.writable.getWriter();
  try { await writer.write(bytes); } finally { writer.releaseLock(); }
}

// ---------- API usada pelas telas ----------

function printInBrowser(text: string, width: 58 | 80) {
  const w = window.open('', '_blank', `width=${width === 58 ? 300 : 380},height=640`);
  if (!w) throw new Error('O navegador bloqueou a janela de impressão. Permita pop-ups para este site.');
  const esc = (s: string) => s.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!);
  w.document.write(`<html><head><title>Imprimir</title><style>@page{size:${width}mm auto;margin:2mm}body{margin:0}pre{font:${width === 58 ? 10 : 12}px/1.25 'Courier New',monospace;white-space:pre-wrap;word-break:break-word;margin:0}</style></head><body><pre>${esc(text)}</pre><script>window.onload=function(){window.print();setTimeout(function(){window.close()},500)}<\/script></body></html>`);
  w.document.close();
}

/** Imprime um texto (cupom, pedido, romaneio curto). drawer=true abre a gaveta junto (modo direto). */
export async function printText(text: string, opts: { drawer?: boolean } = {}) {
  const s = getPrinter();
  if (s.mode === 'serial') return writeSerial(escposBytes(text, { cut: s.cut, drawer: opts.drawer }), s);
  printInBrowser(text, s.width);
}

export async function openDrawer() {
  const s = getPrinter();
  if (s.mode !== 'serial') throw new Error('A gaveta abre pela impressora em conexão direta. Configure em Configurações › Operação e PDV › Impressora.');
  return writeSerial(drawerBytes(), s);
}
