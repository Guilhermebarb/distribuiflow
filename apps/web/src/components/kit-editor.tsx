'use client';
import { useQuery } from '@tanstack/react-query';
import { Boxes, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { brl, num, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { ProductPicker } from './product-picker';
import { usePerm } from './providers';
import { Button, ErrorBox, Input } from './ui';

/** Produto › Combo: componentes (o combo não tem estoque próprio; vende e reserva os componentes). */
export function KitEditor({ productId }: { productId: string }) {
  const can = usePerm();
  const { data, refetch } = useQuery({ queryKey: ['kit', productId], queryFn: () => api(`/products/${productId}/kit`) });
  const [rows, setRows] = useState<{ productId: string; description: string; baseUnit: string; quantity: string }[] | null>(null);
  useEffect(() => { if (data) setRows(data.components.map((c: any) => ({ productId: c.productId, description: c.description, baseUnit: c.baseUnit, quantity: String(c.quantity).replace('.', ',') }))); }, [data]);
  const save = useAction(() => api(`/products/${productId}/kit`, { method: 'PUT', body: { components: (rows ?? []).map((r) => ({ productId: r.productId, quantity: parseDecimal(r.quantity) || '0' })) } }), {
    success: 'Combo salvo', invalidate: ['products'], onSuccess: () => refetch(),
  });
  if (!data || !rows) return null;
  const ro = !can('products.manage');
  return (
    <div className="mt-5 rounded-lg border border-base p-3">
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Boxes className="h-4 w-4" /> Combo / kit</h3>
      <p className="mb-3 text-xs text-muted">
        Monte o combo com outros produtos (ex.: 12 cervejas + 1 gelo + 1 carvão). O combo não tem estoque próprio: ao vender ou reservar, o sistema baixa os componentes, e a disponibilidade é calculada por eles.
        {data.isKit && <> Disponível agora: <b>{num(data.available)}</b> · custo estimado {brl(data.estimatedCost)}.</>}
      </p>
      {rows.map((r, i) => (
        <div key={r.productId} className="mb-2 flex items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate">{r.description}</span>
          <Input disabled={ro} className="w-24" inputMode="decimal" value={r.quantity} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
          <span className="w-10 text-xs text-muted">{r.baseUnit}</span>
          {!ro && <Button variant="ghost" size="sm" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remover componente"><Trash2 className="h-4 w-4" /></Button>}
        </div>
      ))}
      {!ro && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div className="min-w-64 flex-1"><ProductPicker placeholder="Adicionar componente…" onPick={(p) => !rows.some((r) => r.productId === p.id) && p.id !== productId && setRows([...rows, { productId: p.id, description: p.description, baseUnit: p.baseUnit, quantity: '1' }])} /></div>
          <Button size="sm" loading={save.isPending} onClick={() => save.mutate(undefined)}>{rows.length ? 'Salvar combo' : data.isKit ? 'Deixar de ser combo' : 'Salvar'}</Button>
        </div>
      )}
      <ErrorBox error={save.error} />
    </div>
  );
}
