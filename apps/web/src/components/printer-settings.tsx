'use client';
import { Printer, Usb } from 'lucide-react';
import { useEffect, useState } from 'react';
import { choosePrinterPort, chooseUsbPrinter, DEFAULT_PRINTER, getPrinter, isDirect, openDrawer, PrinterSettings, printText, savePrinter, serialSupported, usbSupported } from '@/lib/printer';
import { Button, Card, Field, Select, useToast } from './ui';

const TEST = [
  'DISTRIBUIFLOW - TESTE DE IMPRESSAO',
  '--------------------------------',
  'Acentuação: ÁÉÍÓÚ ÂÊÔ ÃÕ Ç áéíóú ãõ ç',
  'Valor: R$ 1.234,56',
  '--------------------------------',
  'Se esta linha saiu inteira, está ok.',
].join('\n');

/** Configurações › Operação e PDV › Impressora deste computador. */
export function PrinterSettingsCard() {
  const toast = useToast();
  const [s, setS] = useState<PrinterSettings>(DEFAULT_PRINTER);
  const [supported, setSupported] = useState(false);
  const [usb, setUsb] = useState(false);
  useEffect(() => { setS(getPrinter()); setSupported(serialSupported()); setUsb(usbSupported()); }, []);
  const update = (patch: Partial<PrinterSettings>) => { const n = { ...s, ...patch }; setS(n); savePrinter(n); };
  async function connect() {
    try { await (s.mode === 'usb' ? chooseUsbPrinter() : choosePrinterPort()); toast.success('Impressora conectada neste computador'); } catch (e: any) { if (e?.name !== 'NotFoundError') toast.error(e); }
  }
  async function run(fn: () => Promise<unknown>, ok: string) {
    try { await fn(); toast.success(ok); } catch (e) { toast.error(e); }
  }
  return (
    <Card title={<span className="flex items-center gap-2"><Printer className="h-4 w-4" /> Impressora deste computador</span>} className="lg:col-span-2">
      <p className="mb-3 text-sm text-muted">Vale só para este computador (cada caixa configura a sua). O cupom não fiscal do PDV e a impressão de pedidos usam esta configuração.</p>
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Como imprimir">
          <Select value={s.mode} onChange={(e) => update({ mode: e.target.value as any })}>
            <option value="browser">Pelo navegador (qualquer impressora)</option>
            <option value="serial" disabled={!supported}>Direto na térmica — porta COM (serial){supported ? '' : ' — use Chrome ou Edge'}</option>
            <option value="usb" disabled={!usb}>Direto na térmica — USB{usb ? '' : ' — use Chrome ou Edge'}</option>
          </Select>
        </Field>
        <Field label="Largura do papel"><Select value={s.width} onChange={(e) => update({ width: Number(e.target.value) as 58 | 80 })}><option value={80}>80 mm</option><option value={58}>58 mm</option></Select></Field>
        {s.mode === 'serial' && <Field label="Velocidade (baud)" hint="Padrão 9600; veja o manual da impressora"><Select value={s.baudRate} onChange={(e) => update({ baudRate: Number(e.target.value) })}>{[9600, 19200, 38400, 57600, 115200].map((b) => <option key={b} value={b}>{b}</option>)}</Select></Field>}
      </div>
      <div className="mt-3 space-y-1 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={s.autoPrint} onChange={(e) => update({ autoPrint: e.target.checked })} /> Imprimir o comprovante sozinho ao finalizar a venda no PDV</label>
        {isDirect(s) && <label className="flex items-center gap-2"><input type="checkbox" checked={s.drawerOnCash} onChange={(e) => update({ drawerOnCash: e.target.checked })} /> Abrir a gaveta de dinheiro em vendas com dinheiro</label>}
        {isDirect(s) && <label className="flex items-center gap-2"><input type="checkbox" checked={s.cut} onChange={(e) => update({ cut: e.target.checked })} /> Cortar o papel no fim (se a impressora tiver guilhotina)</label>}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {isDirect(s) && <Button variant="secondary" onClick={connect}><Usb className="h-4 w-4" /> Conectar impressora</Button>}
        <Button variant="secondary" onClick={() => run(() => printText(TEST), 'Teste enviado')}>Imprimir teste</Button>
        {isDirect(s) && <Button variant="secondary" onClick={() => run(openDrawer, 'Comando de abrir gaveta enviado')}>Testar gaveta</Button>}
      </div>
      <p className="mt-3 text-xs text-muted">
        {s.mode === 'usb'
          ? 'USB direto: para térmicas que não aparecem como porta COM. No Windows, se a impressora já tiver o driver de impressão instalado, o navegador pode não conseguir usá-la; nesse caso use a porta COM ou chame o suporte.'
          : s.mode === 'serial'
          ? 'Conexão direta: a impressora precisa aparecer como porta COM (a maioria das térmicas Elgin, Bematech, Epson e Daruma tem esse modo no driver). A gaveta é ligada no conector da própria impressora.'
          : 'Pelo navegador abre a janela de impressão já no tamanho do cupom. Para imprimir sem a janela, abra o Chrome com a opção --kiosk-printing (o suporte pode ajudar).'}
      </p>
    </Card>
  );
}
