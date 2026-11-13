'use client';
import { useQuery } from '@tanstack/react-query';
import { BadgePercent, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ProductPicker } from '@/components/product-picker';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, date, num, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';

const STATUS: Record<string, { label: string; tone: 'green' | 'blue' | 'gray' | 'red' }> = {
  ACTIVE: { label: 'Valendo', tone: 'green' }, SCHEDULED: { label: 'Agendada', tone: 'blue' }, ENDED: { label: 'Encerrada', tone: 'gray' }, INACTIVE: { label: 'Desligada', tone: 'red' },
};
const toIso = (d: string, end = false) => (d ? new Date(`${d}T${end ? '23:59:59' : '00:00:00'}-03:00`).toISOString() : null);

function NewPromotion({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [product, setProduct] = useState<any>(null);
  const [mode, setMode] = useState<'PRICE' | 'TAKE' | 'QTY'>('PRICE');
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [take, setTake] = useState('12');
  const [pay, setPay] = useState('10');
  const [minQty, setMinQty] = useState('12');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const base = product ? Number(product.salePrice) : 0;
  const takeNum = Number(parseDecimal(take) || 0);
  const payNum = Number(parseDecimal(pay) || 0);
  const takePrice = takeNum > 0 && payNum > 0 ? (base * payNum) / takeNum : 0;
  const finalPrice = mode === 'TAKE' ? takePrice.toFixed(4) : parseDecimal(price);
  const auto = mode === 'PRICE' ? `${product?.description ?? ''} por ${brl(finalPrice || 0)}` : mode === 'TAKE' ? `Leve ${take} pague ${pay} — ${product?.description ?? ''}` : `A partir de ${minQty} ${product?.baseUnit ?? 'UN'} — ${product?.description ?? ''}`;
  const save = useAction(() => api('/promotions', {
    body: {
      name: (name || auto).slice(0, 80), productId: product.id, kind: mode === 'PRICE' ? 'PRICE' : 'QTY', price: finalPrice,
      ...(mode !== 'PRICE' ? { minBaseQty: mode === 'TAKE' ? String(takeNum) : parseDecimal(minQty) } : {}),
      startsAt: toIso(from), endsAt: toIso(to, true),
    },
  }), { success: 'Promoção criada', onSuccess: onSaved });
  const valid = product && Number(finalPrice) > 0 && (mode !== 'TAKE' || (takeNum > payNum && payNum > 0)) && (mode !== 'QTY' || Number(parseDecimal(minQty)) > 1);
  return (
    <Modal open onClose={onClose} title="Nova promoção" size="lg" footer={<Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate(undefined)}>Criar promoção</Button>}>
      <div className="space-y-3 text-sm">
        <Field label="Produto">{product ? <div className="flex items-center justify-between rounded-lg border border-base px-3 py-2"><span>{product.description} <span className="text-muted">· preço normal {brl(product.salePrice)}/{product.baseUnit}</span></span><Button size="sm" variant="ghost" onClick={() => setProduct(null)}>Trocar</Button></div> : <ProductPicker onPick={setProduct} autoFocus />}</Field>
        <Field label="Tipo">
          <Select value={mode} onChange={(e) => setMode(e.target.value as any)}>
            <option value="PRICE">Preço promocional (por período)</option>
            <option value="TAKE">Leve X, pague Y</option>
            <option value="QTY">Preço a partir de uma quantidade (atacarejo)</option>
          </Select>
        </Field>
        {mode === 'PRICE' && <Field label={`Preço promocional por ${product?.baseUnit ?? 'unidade'} (R$)`}><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>}
        {mode === 'TAKE' && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Leve"><Input inputMode="numeric" value={take} onChange={(e) => setTake(e.target.value)} /></Field>
            <Field label="Pague"><Input inputMode="numeric" value={pay} onChange={(e) => setPay(e.target.value)} /></Field>
            {product && takePrice > 0 && <p className="col-span-2 text-xs text-muted">A partir de {take} {product.baseUnit}, cada um sai por {brl(takePrice)} (em vez de {brl(base)}). Vale também na caixa fechada, se ela tiver {take} ou mais.</p>}
          </div>
        )}
        {mode === 'QTY' && (
          <div className="grid grid-cols-2 gap-2">
            <Field label={`A partir de (${product?.baseUnit ?? 'UN'})`}><Input inputMode="decimal" value={minQty} onChange={(e) => setMinQty(e.target.value)} /></Field>
            <Field label={`Preço por ${product?.baseUnit ?? 'unidade'} (R$)`}><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Começa em (opcional)"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Termina em (opcional)"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <Field label="Nome (aparece para o cliente)"><Input value={name} placeholder={auto} onChange={(e) => setName(e.target.value)} /></Field>
        <p className="text-xs text-muted">Vale no PDV, na Central de pedidos, no link de pedidos e no app do vendedor. Se o cliente tiver tabela de preço, vale o menor preço.</p>
        <ErrorBox error={save.error} />
      </div>
    </Modal>
  );
}

export default function PromotionsPage() {
  const can = usePerm();
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<any>(null);
  const { data, isLoading, refetch } = useQuery({ queryKey: ['promotions', status], queryFn: () => api('/promotions', { query: { status } }) });
  const toggle = useAction((p: any) => api(`/promotions/${p.id}`, { method: 'PATCH', body: { active: !p.active } }), { onSuccess: () => refetch() });
  const remove = useAction(() => api(`/promotions/${removing.id}`, { method: 'DELETE' }), { success: 'Promoção excluída', onSuccess: () => { setRemoving(null); refetch(); } });
  return (
    <div>
      <PageHeader title="Promoções" description="Preço promocional por período, leve X pague Y e preço por quantidade. Combos e kits são montados na ficha do produto."
        actions={can('products.price') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Nova promoção</Button>} />
      <Card actions={<Select className="w-44" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todas</option><option value="ACTIVE">Valendo</option><option value="SCHEDULED">Agendadas</option><option value="ENDED">Encerradas</option><option value="INACTIVE">Desligadas</option></Select>}>
        {isLoading ? <Spinner /> : (
          <DataTable rows={data ?? []} empty={<div className="p-8 text-center text-sm text-muted"><BadgePercent className="mx-auto mb-2 h-8 w-8" />Nenhuma promoção. Crie a primeira em <b>Nova promoção</b>.</div>} columns={[
            { key: 'name', label: 'Promoção', render: (p: any) => <span><b>{p.name}</b><br /><span className="text-xs text-muted">{p.product?.description}</span></span> },
            { key: 'rule', label: 'Regra', render: (p: any) => p.kind === 'PRICE' ? `${brl(p.price)}/${p.product?.baseUnit ?? 'UN'}` : `${brl(p.price)}/${p.product?.baseUnit ?? 'UN'} a partir de ${num(p.minBaseQty)}` },
            { key: 'normal', label: 'Normal', align: 'right', render: (p: any) => brl(p.product?.salePrice ?? 0) },
            { key: 'period', label: 'Período', render: (p: any) => p.startsAt || p.endsAt ? `${p.startsAt ? date(p.startsAt) : '…'} a ${p.endsAt ? date(p.endsAt) : '…'}` : 'Sem prazo' },
            { key: 'status', label: 'Situação', render: (p: any) => <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge> },
            { key: 'actions', label: '', align: 'right', render: (p: any) => can('products.price') && <span className="flex justify-end gap-1"><Button size="sm" variant="secondary" onClick={() => toggle.mutate(p)}>{p.active ? 'Desligar' : 'Ligar'}</Button><Button size="sm" variant="ghost" onClick={() => setRemoving(p)} aria-label="Excluir"><Trash2 className="h-4 w-4" /></Button></span> },
          ]} />
        )}
      </Card>
      {creating && <NewPromotion onClose={() => setCreating(false)} onSaved={() => { setCreating(false); refetch(); }} />}
      <ConfirmDialog open={!!removing} danger title="Excluir promoção" confirmLabel="Excluir" loading={remove.isPending} onClose={() => setRemoving(null)} onConfirm={() => remove.mutate(undefined)} message="As vendas já feitas não mudam. Para pausar sem perder a configuração, use Desligar." />
    </div>
  );
}
