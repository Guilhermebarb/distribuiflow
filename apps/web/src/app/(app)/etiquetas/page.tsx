'use client';
import { useQuery } from '@tanstack/react-query';
import { Printer, RefreshCw, Tag, Trash2, Truck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ProductPicker } from '@/components/product-picker';
import { Button, Card, ErrorBox, Field, Input, PageHeader, Select, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { LabelItem, labelsHtml, PAPERS, printHtml } from '@/lib/labels';

type Row = { id: string; description: string; sku: string; qty: string; note?: string };
const PREF = 'df_labels';

export default function LabelsPage() {
  const toast = useToast();
  const [rows, setRows] = useState<Row[]>([]);
  const [model, setModel] = useState<'gondola' | 'product'>('gondola');
  const [paperKey, setPaperKey] = useState('a4-3x8');
  const [showPrice, setShowPrice] = useState(true);
  const [startAt, setStartAt] = useState('1');
  const [offX, setOffX] = useState('0');
  const [offY, setOffY] = useState('0');
  const [since, setSince] = useState(() => new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10));
  const [receipt, setReceipt] = useState('');
  const [data, setData] = useState<{ company: string; items: LabelItem[] } | null>(null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const receipts = useQuery({ queryKey: ['label-receipts'], queryFn: () => api('/labels/receipts') });

  // Preferências deste computador (papel, modelo, ajuste fino)
  useEffect(() => {
    try {
      const p = JSON.parse(localStorage.getItem(PREF) ?? '{}');
      if (p.model) setModel(p.model); if (p.paperKey) setPaperKey(p.paperKey); if (p.showPrice !== undefined) setShowPrice(p.showPrice);
      if (p.offX) setOffX(p.offX); if (p.offY) setOffY(p.offY);
    } catch { /* sem preferências */ }
  }, []);
  useEffect(() => {
    try { localStorage.setItem(PREF, JSON.stringify({ model, paperKey, showPrice, offX, offY })); } catch { /* armazenamento indisponível */ }
  }, [model, paperKey, showPrice, offX, offY]);

  const paper = PAPERS.find((p) => p.key === paperKey) ?? PAPERS[0];
  const add = (list: Row[]) => {
    setData(null);
    setRows((cur) => {
      const next = [...cur];
      for (const r of list) {
        const i = next.findIndex((x) => x.id === r.id);
        if (i >= 0) next[i] = { ...next[i], qty: String(Number(next[i].qty || 0) + Number(r.qty || 1)), note: r.note ?? next[i].note };
        else next.push(r);
      }
      return next;
    });
  };
  async function loadChanged() {
    try {
      const list = await api('/labels/changed', { query: { since: new Date(`${since}T00:00:00-03:00`).toISOString() } });
      if (!list.length) return toast.success('Nenhum produto com preço ou promoção alterados nesse período');
      add(list.map((p: any) => ({ id: p.id, description: p.description, sku: p.sku, qty: '1', note: p.reasons.join(' · ') })));
      toast.success(`${list.length} produto(s) adicionados`);
    } catch (e) { toast.error(e); }
  }
  async function loadReceipt(id: string) {
    setReceipt(id);
    if (!id) return;
    try {
      const list = await api(`/labels/receipts/${id}`);
      add(list.map((p: any) => ({ id: p.id, description: p.description, sku: p.sku, qty: String(p.quantity) })));
      toast.success(`${list.length} produto(s) do recebimento adicionados`);
    } catch (e) { toast.error(e); }
  }

  const total = rows.reduce((a, r) => a + (Number(r.qty) || 0), 0);
  const opts = { model, paper, showPrice, startAt: Math.max(1, Number(startAt) || 1), offsetX: Number(offX.replace(',', '.')) || 0, offsetY: Number(offY.replace(',', '.')) || 0, company: data?.company ?? '' };
  const build = (d: { company: string; items: LabelItem[] }, onlyFirst = false) => {
    const pairs = rows.map((r) => ({ item: d.items.find((x) => x.id === r.id)!, qty: Number(r.qty) || 0 })).filter((x) => x.item);
    return labelsHtml(onlyFirst ? pairs.slice(0, 1).map((x) => ({ ...x, qty: 1 })) : pairs, { ...opts, startAt: onlyFirst ? 1 : opts.startAt, company: d.company });
  };
  async function fetchData() {
    const d = await api('/labels/data', { body: { productIds: rows.map((r) => r.id) } });
    setData(d);
    return d;
  }
  async function preview() {
    setError(undefined); setBusy(true);
    try { await fetchData(); } catch (e) { setError(e); } finally { setBusy(false); }
  }
  async function print() {
    setError(undefined); setBusy(true);
    try { printHtml(build(data ?? (await fetchData()))); } catch (e) { setError(e); } finally { setBusy(false); }
  }
  const previewHtml = useMemo(() => (data && rows.length ? build(data, true) : ''), [data, rows, model, paperKey, showPrice]); // eslint-disable-line

  return (
    <div className="space-y-4">
      <PageHeader title="Etiquetas" description="Etiquetas de gôndola (preço, promoção DE/POR, preço da caixa) e de produto (código de barras), em folha ou em impressora térmica." />
      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <div className="space-y-4">
          <Card title={<span className="flex items-center gap-2"><Tag className="h-4 w-4" /> Produtos</span>}>
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Buscar produto"><ProductPicker placeholder="Nome, código ou código de barras…" onPick={(p) => add([{ id: p.id, description: p.description, sku: p.sku, qty: '1' }])} /></Field>
              <Field label="Preço ou promoção mudou desde">
                <div className="flex gap-2"><Input type="date" value={since} onChange={(e) => setSince(e.target.value)} /><Button variant="secondary" onClick={loadChanged} aria-label="Adicionar alterados"><RefreshCw className="h-4 w-4" /></Button></div>
              </Field>
              <Field label="Da mercadoria recebida">
                <Select value={receipt} onChange={(e) => loadReceipt(e.target.value)}>
                  <option value="">Escolher recebimento…</option>
                  {receipts.data?.map((r: any) => <option key={r.id} value={r.id}>{date(r.receivedAt)} · {r.supplier ?? 'Fornecedor'} · compra #{r.purchaseNumber}{r.invoiceNumber ? ` · NF ${r.invoiceNumber}` : ''}</option>)}
                </Select>
              </Field>
            </div>
            <div className="mt-4">
              {!rows.length ? <p className="py-6 text-center text-sm text-muted"><Truck className="mx-auto mb-2 h-6 w-6" />Adicione produtos pela busca, pelos preços alterados ou por uma mercadoria recebida.</p> : (
                <div className="divide-y divide-[var(--border)]">
                  {rows.map((r, i) => (
                    <div key={r.id} className="flex items-center gap-2 py-1.5 text-sm">
                      <span className="min-w-0 flex-1"><span className="block truncate">{r.description}</span><span className="text-xs text-muted">{r.sku}{r.note ? ` · ${r.note}` : ''}</span></span>
                      <Input className="h-8 w-20 text-right" inputMode="numeric" value={r.qty} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} aria-label={`Quantidade de etiquetas de ${r.description}`} />
                      <span className="w-14 text-xs text-muted">etiq.</span>
                      <Button size="sm" variant="ghost" aria-label="Remover" onClick={() => { setRows(rows.filter((_, j) => j !== i)); setData(null); }}><Trash2 className="h-4 w-4" /></Button>
                    </div>
                  ))}
                </div>
              )}
              {rows.length > 0 && <div className="mt-2 flex items-center justify-between text-sm"><span className="text-muted">{rows.length} produto(s) · <b>{total}</b> etiqueta(s)</span><Button size="sm" variant="ghost" onClick={() => { setRows([]); setData(null); }}>Limpar lista</Button></div>}
            </div>
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Modelo e papel">
            <div className="space-y-3">
              <Field label="Modelo"><Select value={model} onChange={(e) => setModel(e.target.value as any)}><option value="gondola">Gôndola (preço em destaque)</option><option value="product">Produto (código de barras)</option></Select></Field>
              {model === 'product' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} /> Mostrar o preço</label>}
              <Field label="Papel"><Select value={paperKey} onChange={(e) => setPaperKey(e.target.value)}>{PAPERS.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</Select></Field>
              {paper.kind === 'sheet' && <Field label="Começar na etiqueta nº" hint="Para aproveitar uma folha já usada"><Input inputMode="numeric" value={startAt} onChange={(e) => setStartAt(e.target.value.replace(/\D/g, ''))} /></Field>}
              <div className="grid grid-cols-2 gap-2">
                <Field label="Ajuste → (mm)"><Input inputMode="decimal" value={offX} onChange={(e) => setOffX(e.target.value)} /></Field>
                <Field label="Ajuste ↓ (mm)"><Input inputMode="decimal" value={offY} onChange={(e) => setOffY(e.target.value)} /></Field>
              </div>
              <p className="text-xs text-muted">
                Na janela de impressão, use escala 100% (ou "Tamanho real") e margens "Nenhuma". Na impressora térmica, escolha o tamanho do papel igual ao da etiqueta. Se sair deslocado, corrija com o ajuste fino (fica salvo neste computador).
              </p>
              <ErrorBox error={error} />
              <div className="flex gap-2">
                <Button variant="secondary" disabled={!rows.length} loading={busy && !data} onClick={preview}>Pré-visualizar</Button>
                <Button className="flex-1" disabled={!rows.length || total === 0} loading={busy} onClick={print}><Printer className="h-4 w-4" /> Imprimir {total > 0 ? `${total} etiqueta(s)` : ''}</Button>
              </div>
            </div>
          </Card>
          {previewHtml && (
            <Card title="Pré-visualização (1ª etiqueta)">
              <iframe title="Pré-visualização da etiqueta" srcDoc={previewHtml} className="w-full rounded border border-base bg-white" style={{ height: paper.kind === 'roll' ? `${Math.min(320, paper.h * 4 + 30)}px` : '320px' }} />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
