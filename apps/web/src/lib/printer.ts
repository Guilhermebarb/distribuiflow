'use client';
/**
 * Impressão de cupom/pedido neste computador.
 *  - "browser": janela de impressão do navegador, formatada para 58 ou 80 mm (qualquer impressora instalada).
 *    Dica: no Chrome com --kiosk-printing a janela não aparece e imprime direto na impressora padrão.
 *  - "serial": conexão direta (Web Serial, Chrome/Edge) com impressora térmica ESC/POS — imprime na hora,
 *    corta o papel e abre a gaveta de dinheiro ligada à impressora.
 *  - "usb": conexão direta por USB (WebUSB, Chrome/Edge) para térmicas que NÃO aparecem como porta COM.
 *    No Windows, se a impressora já tem driver de impressão instalado, o sistema pode não liberar o acesso;
 *    nesse caso use "serial" (driver com porta COM virtual) ou o modo navegador.
 * A configuração é deste computador (localStorage), não da empresa.
 */
export interface PrinterSettings { mode: 'browser' | 'serial' | 'usb'; width: 58 | 80; autoPrint: boolean; drawerOnCash: boolean; baudRate: number; cut: boolean }
const KEY = 'df:printer';
export const DEFAULT_PRINTER: PrinterSettings = { mode: 'browser', width: 80, autoPrint: false, drawerOnCash: false, baudRate: 9600, cut: true };

export function getPrinter(): PrinterSettings {
  try { return { ...DEFAULT_PRINTER, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return DEFAULT_PRINTER; }
}
export function savePrinter(s: PrinterSettings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* sem armazenamento */ }
}
export const serialSupported = () => typeof navigator !== 'undefined' && 'serial' in navigator;
export const usbSupported = () => typeof navigator !== 'undefined' && 'usb' in navigator;
/** Modo de conexão direta (ESC/POS): imprime na hora, corta o papel e abre a gaveta. */
export const isDirect = (s: PrinterSettings) => s.mode === 'serial' || s.mode === 'usb';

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

// ---------- Conexão USB (WebUSB) ----------

let usbOpen: { device: any; endpoint: number } | null = null;
let usbChosen: any = null;
const USB_KEY = 'df:printer-usb';
const usbId = (d: any) => `${d.vendorId}:${d.productId}:${d.serialNumber ?? ''}`;

/** Pede ao usuário para escolher a impressora USB (precisa de clique). Prefere dispositivos da classe "impressora". */
export async function chooseUsbPrinter() {
  if (!usbSupported()) throw new Error('Este navegador não permite conexão USB direta. Use o Chrome ou o Edge no computador.');
  const device = await (navigator as any).usb.requestDevice({ filters: [{ classCode: 7 }, { classCode: 0xff }, { classCode: 0 }] });
  watchUsbDisconnect();
  usbPending = device;
  // A troca entra na mesma fila dos cupons: espera o cupom em andamento terminar antes de fechar a impressora anterior.
  const swap = usbQueue.then(async () => {
    if (usbOpen && usbOpen.device !== device) { try { await usbOpen.device.close(); } catch { /* já fechada */ } }
    usbOpen = null;
    // Se a impressora escolhida foi desconectada enquanto esperava, não a usa (a próxima impressão procura de novo).
    usbChosen = usbPending === device ? device : null;
    if (usbPending === device) usbPending = null;
  });
  usbQueue = swap.catch(() => undefined);
  await swap;
  try { localStorage.setItem(USB_KEY, usbId(device)); } catch { /* sem armazenamento */ }
  return device;
}

/** Ao desconectar o cabo, o navegador cria outro objeto na reconexão: esquece o antigo para a próxima impressão achar o novo. */
let usbWatching = false;
let usbPending: any = null;
function watchUsbDisconnect() {
  if (usbWatching || !usbSupported()) return;
  usbWatching = true;
  (navigator as any).usb.addEventListener?.('disconnect', (ev: any) => {
    if (ev.device === usbChosen) usbChosen = null;
    if (ev.device === usbPending) usbPending = null;
    if (ev.device === usbOpen?.device) usbOpen = null;
  });
}

/** A impressora escolhida (ou, depois de recarregar a página, a autorizada com a mesma identificação). */
async function chosenUsbDevice() {
  watchUsbDisconnect();
  if (usbChosen) return usbChosen;
  const devices = await (navigator as any).usb.getDevices();
  let saved: string | null = null;
  try { saved = localStorage.getItem(USB_KEY); } catch { /* sem armazenamento */ }
  const same = devices.filter((d: any) => usbId(d) === saved);
  // Duas impressoras iguais sem número de série não dão para distinguir: pede para escolher de novo.
  usbChosen = same.length === 1 ? same[0] : same.length === 0 && devices.length === 1 ? devices[0] : null;
  return usbChosen;
}

/** Acha a saída de dados (endpoint bulk OUT) da impressora e reserva a interface. */
async function usbPrinter() {
  if (usbOpen?.device.opened) return usbOpen;
  if (!usbSupported()) throw new Error('Este navegador não permite conexão USB direta. Use o Chrome ou o Edge no computador.');
  const device = await chosenUsbDevice();
  if (!device) throw new Error('Impressora USB não conectada. Em Configurações › Operação e PDV › Impressora, clique em "Conectar impressora".');
  try {
    if (!device.opened) await device.open();
    if (!device.configuration) await device.selectConfiguration(1);
    for (const iface of device.configuration.interfaces) {
      for (const alt of iface.alternates) {
        const out = alt.endpoints.find((e: any) => e.direction === 'out' && e.type === 'bulk');
        if (!out) continue;
        await device.claimInterface(iface.interfaceNumber);
        if (iface.alternates.length > 1) await device.selectAlternateInterface(iface.interfaceNumber, alt.alternateSetting);
        usbOpen = { device, endpoint: out.endpointNumber };
        return usbOpen;
      }
    }
  } catch (e: any) {
    if (e?.name === 'SecurityError' || /access denied|Unable to claim/i.test(String(e?.message))) {
      throw new Error('O computador não liberou a impressora USB para o navegador (ela já está em uso pelo driver do Windows). Use a conexão serial (porta COM) ou peça ajuda ao suporte.');
    }
    throw e;
  }
  throw new Error('Não encontramos a saída de dados desta impressora USB. Confira se escolheu a impressora certa.');
}

/** Fecha a conexão com problema (libera a interface) para a próxima impressão abrir de novo. */
async function dropUsb(p: { device: any }) {
  try { await p.device.close(); } catch { /* já fechada */ }
  if (usbOpen?.device === p.device) usbOpen = null;
}

/** Fila: um cupom só começa depois que o anterior terminou (os blocos não se misturam). */
let usbQueue: Promise<unknown> = Promise.resolve();

function writeUsb(bytes: Uint8Array) {
  const job = usbQueue.then(async () => {
    const p = await usbPrinter();
    // Envia em blocos para não estourar o buffer de impressoras mais simples.
    for (let i = 0; i < bytes.length; i += 4096) {
      let r: any;
      try { r = await p.device.transferOut(p.endpoint, bytes.slice(i, i + 4096)); } catch (e) { await dropUsb(p); throw e; }
      if (r.status === 'stall') {
        // Destrava a saída para a próxima impressão; esta não é reenviada (parte pode já ter saído).
        try { await p.device.clearHalt('out', p.endpoint); } catch { await dropUsb(p); }
        throw new Error('A impressora USB travou no meio do cupom. Confira o papel e imprima de novo.');
      }
      if (r.status !== 'ok') { await dropUsb(p); throw new Error('A impressora USB não recebeu os dados. Confira o cabo e se ela está ligada.'); }
    }
  });
  usbQueue = job.catch(() => undefined);
  return job;
}

function writeDirect(bytes: Uint8Array, s: PrinterSettings) {
  return s.mode === 'usb' ? writeUsb(bytes) : writeSerial(bytes, s);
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
  if (isDirect(s)) return writeDirect(escposBytes(text, { cut: s.cut, drawer: opts.drawer }), s);
  printInBrowser(text, s.width);
}

export async function openDrawer() {
  const s = getPrinter();
  if (!isDirect(s)) throw new Error('A gaveta abre pela impressora em conexão direta. Configure em Configurações › Operação e PDV › Impressora.');
  return writeDirect(drawerBytes(), s);
}
