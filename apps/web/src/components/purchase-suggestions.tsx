'use client';
import { useQuery } from '@tanstack/react-query';
import { Lightbulb, ShoppingCart } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { brl, num } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { usePerm } from './providers';
import { Badge, Button, Card, DataTable, Empty, ErrorBox, Field, Input, Select, Spinner } from './ui';

/**
 * Compras › Sugestão de compra: o que comprar de cada fornecedor para os próximos dias,
 * pelo estoque mínimo e pela venda média. Dá para ajustar as quantidades e gerar o pedido em rascunho.
 */
export function PurchaseSuggestions({ onCreated }: { onCreated: (id: string) => void }) {
  const can = usePerm();
  const [coverDays, setCoverDays] = useState('15');
  const [historyDays, setHistoryDays] = useState('30');
  const { data, error, isLoading } = useQuery({
    queryKey: ['purchase-suggestions', coverDays, historyDays],
    queryFn: () => api('/purchase-suggestions', { query: { coverDays, historyDays } }),
  });
  const [qty, setQty] = useState<Record<string, string>>({});
  const create = useAction((g: any) => api('/purchases', {
    body: {
      supplierId: g.supplierId, installments: 1, firstDueDays: 30, notes: `Gerado pela sugestão de compra (cobertura de ${coverDays} dias)`,
      items: g.items.map((i: any) => ({ productId: i.productId, unitCode: i.unitCode, quantity: String(qty[i.productId] ?? i.quantity), unitPrice: i.unitPrice }))
        .filter((i: any) => Number(i.quantity) > 0),
    },
  }), { success: 'Pedido de compra criado em rascunho', invalidate: ['/purchases', 'purchase-suggestions'], onSuccess: (po: any) => onCreated(po.id) });

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Lightbulb className="mb-2 h-5 w-5 text-amber-500" />
          <p className="mb-1 flex-1 text-sm">O sistema calcula quanto comprar para o estoque durar os próximos dias, usando o <b>estoque mínimo</b> de cada produto e a <b>venda média</b>. Já desconta o que está em pedidos de compra ainda não recebidos.</p>
          <Field label="Comprar para"><Select value={coverDays} onChange={(e) => setCoverDays(e.target.value)}>{['7', '15', '30', '45'].map((d) => <option key={d} value={d}>{d} dias</option>)}</Select></Field>
          <Field label="Venda média dos últimos"><Select value={historyDays} onChange={(e) => setHistoryDays(e.target.value)}>{['15', '30', '60', '90'].map((d) => <option key={d} value={d}>{d} dias</option>)}</Select></Field>
        </div>
      </Card>
      <ErrorBox error={error} />
      {isLoading || !data ? <Spinner /> : !data.groups.length ? (
        <Card><Empty title="Nada para comprar agora" description="Todos os produtos estão acima do estoque mínimo e cobrem a venda dos próximos dias. Dica: cadastre o estoque mínimo e o fornecedor principal nos produtos para a sugestão ficar mais precisa." /></Card>
      ) : data.groups.map((g: any) => (
        <Card key={g.supplierId ?? 'sem'} title={<span className="flex items-center gap-2">{g.supplierName} <Badge tone="blue">{g.items.length} produto(s)</Badge></span>}
          actions={can('purchases.manage') && (g.supplierId
            ? <Button size="sm" loading={create.isPending && create.variables?.supplierId === g.supplierId} onClick={() => create.mutate(g)}><ShoppingCart className="h-4 w-4" /> Gerar pedido · {brl(g.items.reduce((t: number, i: any) => t + Number(i.unitPrice) * Number(qty[i.productId] ?? i.quantity), 0))}</Button>
            : <span className="text-xs text-muted">Defina o fornecedor principal no cadastro do produto para gerar o pedido</span>)}>
          <DataTable rowKey="productId" rows={g.items} columns={[
            { key: 'description', label: 'Produto', render: (i: any) => <div><p className="font-medium">{i.description}</p><p className="text-xs text-muted">{i.sku}</p></div> },
            { key: 'stock', label: 'Estoque', align: 'right', render: (i: any) => `${num(i.stock)} ${i.baseUnit}` },
            { key: 'pending', label: 'A caminho', align: 'right', render: (i: any) => (Number(i.pending) ? num(i.pending) : '—') },
            { key: 'dailySales', label: 'Venda/dia', align: 'right', render: (i: any) => num(i.dailySales) },
            { key: 'daysLeft', label: 'Dura', align: 'right', render: (i: any) => (i.reason === 'below_min' ? <Badge tone="red">Abaixo do mínimo</Badge> : i.daysLeft == null ? '—' : `${i.daysLeft} dia(s)`) },
            { key: 'quantity', label: 'Comprar', align: 'right', render: (i: any) => (
              <div className="flex items-center justify-end gap-1">
                <Input className="h-8 w-20 text-right" inputMode="numeric" value={qty[i.productId] ?? String(i.quantity)} onChange={(e) => setQty({ ...qty, [i.productId]: e.target.value.replace(/[^\d]/g, '') })} />
                <span className="text-xs text-muted">{i.unitCode}{Number(i.factor) !== 1 ? ` (${num(i.factor)})` : ''}</span>
              </div>
            ) },
            { key: 'total', label: 'Custo', align: 'right', render: (i: any) => brl(Number(i.unitPrice) * Number(qty[i.productId] ?? i.quantity)) },
          ]} />
        </Card>
      ))}
    </div>
  );
}
