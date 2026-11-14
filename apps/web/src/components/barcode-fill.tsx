'use client';
import { ScanBarcode } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Button, Input } from './ui';

export type BarcodeInfo = {
  gtin: string; description: string; brand: string | null; ncm: string | null; cest: string | null; imageUrl: string | null;
  packages: { gtin: string; type: string; quantity: number }[]; source: string;
  ncmSuggestion?: { ncm: string; label: string } | null;
};

/** Código curto para a embalagem sugerida pela base (Fardo → FD, Caixa → CX…). */
export function packageCode(type: string) {
  const t = type.toLowerCase();
  if (t.startsWith('cai')) return 'CX';
  if (t.startsWith('far')) return 'FD';
  if (t.startsWith('pac')) return 'PCT';
  if (t.startsWith('dis')) return 'DP';
  if (t.startsWith('eng')) return 'ENG';
  return type.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'EMB';
}

/**
 * Primeiro passo do cadastro: lê ou digita o código de barras e o sistema preenche o que as bases de produtos
 * conhecem (descrição, marca, NCM, CEST, foto e embalagens). Nada é salvo sem o usuário conferir.
 */
export function BarcodeFill({ value, onChange, onFound }: {
  value: string; onChange: (v: string) => void;
  onFound: (info: BarcodeInfo, photo: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn' | 'muted'; text: string } | null>(null);
  async function search() {
    const code = value.replace(/\D/g, '');
    if (code.length < 8) { setMsg({ tone: 'warn', text: 'Digite ou leia o código de barras completo.' }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await api('/products/barcode-info', { query: { code } });
      if (r.existing) setMsg({ tone: 'warn', text: `Este código já está cadastrado: ${r.existing.sku} — ${r.existing.description}.` });
      else if (!r.info) setMsg({ tone: 'muted', text: 'Não encontramos este código nas bases de produtos. Preencha os dados abaixo.' });
      else {
        const photo = r.info.imageUrl ? await api('/products/barcode-info/image', { query: { code } }).then((x: any) => x.data).catch(() => null) : null;
        onFound(r.info, photo);
        const fonte = r.info.source === 'NF-e de fornecedor' ? 'pela nota fiscal de um fornecedor' : `pela base ${r.info.source}`;
        const ncmTxt = r.info.ncm ? ' (confirme o NCM com o contador)' : r.info.ncmSuggestion ? '. Sem NCM na base: veja a sugestão abaixo do campo NCM' : '';
        setMsg({ tone: 'ok', text: `Dados preenchidos ${fonte}. Confira antes de salvar${ncmTxt}.` });
      }
    } catch (e: any) {
      setMsg({ tone: 'warn', text: e?.message ?? 'Consulta indisponível. Preencha manualmente.' });
    } finally { setBusy(false); }
  }
  const tone = msg?.tone === 'ok' ? 'text-green-700 dark:text-green-400' : msg?.tone === 'warn' ? 'text-warning' : 'text-muted';
  return (
    <div className="rounded-lg border border-base bg-surface-2 p-3">
      <label className="mb-1 block text-sm font-medium">Comece pelo código de barras</label>
      <div className="flex gap-2">
        <Input autoFocus inputMode="numeric" placeholder="Leia com o leitor ou digite o EAN" value={value} onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } }} />
        <Button variant="secondary" className="shrink-0 whitespace-nowrap" loading={busy} onClick={search}><ScanBarcode className="h-4 w-4" /> Buscar dados</Button>
      </div>
      <p className={`mt-1 text-xs ${msg ? tone : 'text-muted'}`}>{msg?.text ?? 'O sistema preenche descrição, marca, NCM, foto e embalagens quando o produto é conhecido.'}</p>
    </div>
  );
}
