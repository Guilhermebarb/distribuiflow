'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { brl, num } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { Input } from './ui';

/** Busca de produto com lista suspensa (nome, SKU ou código de barras). */
export function ProductPicker({ onPick, placeholder = 'Buscar produto…', autoFocus }: { onPick: (p: any) => void; placeholder?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ['picker', dq], queryFn: () => api('/products', { query: { q: dq, pageSize: 10 } }), enabled: dq.length >= 2 });
  return (
    <div className="relative">
      <Input autoFocus={autoFocus} value={q} placeholder={placeholder} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && dq.length >= 2 && !!data?.items?.length && (
        <div className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-base bg-surface shadow-lg">
          {data.items.map((p: any) => (
            <button key={p.id} type="button" onMouseDown={() => { onPick(p); setQ(''); setOpen(false); }} className="flex w-full justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-surface-2">
              <span>{p.description} <span className="text-xs text-muted">{p.sku}</span></span>
              <span className="whitespace-nowrap text-xs text-muted">{num(p.stock)} {p.baseUnit} · {brl(p.salePrice)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
