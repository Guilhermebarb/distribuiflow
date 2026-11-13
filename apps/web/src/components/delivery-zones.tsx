'use client';
import { useQuery } from '@tanstack/react-query';
import { MapPin, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { usePerm } from './providers';
import { Button, Card, ErrorBox, Input, Select } from './ui';

type Row = { district: string; fee: string; minOrder: string; etaMinutes: string };

/** Configurações › Operação › Taxa de entrega por bairro. */
export function DeliveryZonesCard() {
  const can = usePerm();
  const ro = !can('settings.manage');
  const { data, refetch } = useQuery({ queryKey: ['delivery-zones'], queryFn: () => api('/settings/delivery-zones') });
  const [rows, setRows] = useState<Row[] | null>(null);
  const [outside, setOutside] = useState<'DEFAULT' | 'REFUSE'>('DEFAULT');
  useEffect(() => {
    if (!data) return;
    setRows(data.zones.map((z: any) => ({ district: z.district, fee: String(z.fee).replace('.', ','), minOrder: z.minOrder ? String(z.minOrder).replace('.', ',') : '', etaMinutes: z.etaMinutes ? String(z.etaMinutes) : '' })));
    setOutside(data.outside);
  }, [data]);
  const save = useAction(() => api('/settings/delivery-zones', {
    method: 'PUT',
    body: {
      outside,
      zones: (rows ?? []).filter((r) => r.district.trim()).map((r) => ({ district: r.district.trim(), fee: parseDecimal(r.fee) || '0', minOrder: r.minOrder ? parseDecimal(r.minOrder) : null, etaMinutes: r.etaMinutes ? Number(r.etaMinutes) : null })),
    },
  }), { success: 'Taxas por bairro salvas', onSuccess: () => refetch() });
  if (!data || !rows) return null;
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Card title={<span className="flex items-center gap-2"><MapPin className="h-4 w-4" /> Taxa de entrega por bairro</span>} className="lg:col-span-2">
      <p className="mb-3 text-sm text-muted">
        Cadastre os bairros que você atende com a taxa de cada um. No link de pedidos, o cliente escolhe o bairro e a taxa é calculada sozinha; na Central de pedidos, a taxa é sugerida ao digitar o bairro. Sem bairros cadastrados, vale a taxa padrão do link.
      </p>
      {rows.length > 0 && (
        <div className="mb-2 grid grid-cols-[1fr_90px_110px_100px_36px] gap-2 text-xs font-medium text-muted">
          <span>Bairro</span><span>Taxa (R$)</span><span>Pedido mínimo</span><span>Prazo (min)</span><span />
        </div>
      )}
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_90px_110px_100px_36px] gap-2">
            <Input disabled={ro} value={r.district} onChange={(e) => set(i, { district: e.target.value })} placeholder="Ex.: Centro" />
            <Input disabled={ro} inputMode="decimal" value={r.fee} onChange={(e) => set(i, { fee: e.target.value })} placeholder="0,00" />
            <Input disabled={ro} inputMode="decimal" value={r.minOrder} onChange={(e) => set(i, { minOrder: e.target.value })} placeholder="padrão" />
            <Input disabled={ro} inputMode="numeric" value={r.etaMinutes} onChange={(e) => set(i, { etaMinutes: e.target.value.replace(/\D/g, '') })} placeholder="—" />
            {!ro && <Button variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remover bairro"><Trash2 className="h-4 w-4" /></Button>}
          </div>
        ))}
      </div>
      {!ro && <Button variant="secondary" size="sm" className="mt-2" onClick={() => setRows([...rows, { district: '', fee: '', minOrder: '', etaMinutes: '' }])}><Plus className="h-4 w-4" /> Adicionar bairro</Button>}
      <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
        <span>Bairro fora da lista:</span>
        <Select className="w-72" disabled={ro} value={outside} onChange={(e) => setOutside(e.target.value as any)}>
          <option value="DEFAULT">Entregar com a taxa padrão do link</option>
          <option value="REFUSE">Não entregar (só retirada)</option>
        </Select>
      </div>
      {!ro && <Button className="mt-3" loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar taxas</Button>}
      <ErrorBox error={save.error} />
    </Card>
  );
}
