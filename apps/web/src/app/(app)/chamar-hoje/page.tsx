'use client';
import { useQuery } from '@tanstack/react-query';
import { MessageCircle, Phone, PhoneCall, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useMe, usePerm } from '@/components/providers';
import { Badge, Button, Card, DataTable, Empty, ErrorBox, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';

/** Nome curto do que o cliente compra, para a mensagem ("gás", "água" ou o nome do vasilhame). */
function whatOf(name: string) {
  if (/gal[aã]o|[aá]gua/i.test(name)) return 'água';
  if (/botij|g[aá]s|\bP\d{2}\b/i.test(name)) return 'gás';
  return name.replace(/\s*\[Exemplo\]\s*/i, '');
}
const waPhone = (r: any) => {
  const d = String(r.customer.whatsapp || r.customer.phone || '').replace(/\D/g, '');
  if (!d) return '';
  return d.length <= 11 ? `55${d}` : d;
};
const firstName = (n: string) => n.replace(/\s*\[Exemplo\]\s*/i, '').trim().split(/\s+/)[0];

export default function CallTodayPage() {
  const can = usePerm();
  const { data: me } = useMe();
  const store = me?.activeTenant?.company?.tradeName || me?.activeTenant?.company?.legalName || me?.activeTenant?.name || '';
  const [ahead, setAhead] = useState('2');
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['repurchase', ahead], queryFn: () => api('/repurchase', { query: { aheadDays: ahead } }) });
  const mark = useAction((v: { r: any; outcome: 'CALLED' | 'WHATSAPP' | 'NOT_NOW' }) => api('/repurchase/contacts', { body: { customerId: v.r.customer.id, containerTypeId: v.r.containerType.id, outcome: v.outcome } }), {
    success: 'Anotado: some da lista por 3 dias', onSuccess: () => refetch(),
  });

  const message = (r: any) => `Oi, ${firstName(r.customer.name)}! Aqui é da ${store}. Pelas nossas contas, o seu ${whatOf(r.containerType.name)} deve estar acabando. Quer que a gente já leve ${r.usualQuantity > 1 ? `${r.usualQuantity}` : 'um'} para você? 🙂`;
  const openWhatsapp = (r: any) => {
    const phone = waPhone(r);
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message(r))}`, '_blank', 'noopener');
    mark.mutate({ r, outcome: 'WHATSAPP' });
  };
  const status = (r: any) => (r.daysUntil < 0
    ? <Badge tone="red">{-r.daysUntil} dia(s) atrasado</Badge>
    : r.daysUntil === 0 ? <Badge tone="amber">Hoje</Badge> : <Badge tone="blue">Em {r.daysUntil} dia(s)</Badge>);

  return (
    <div className="space-y-4">
      <PageHeader title="Chamar hoje" description="Clientes que devem estar precisando de gás, água ou outro retornável, pelo intervalo de compra de cada um."
        actions={<label className="flex items-center gap-2 text-sm text-muted">Incluir quem acaba em
          <Select className="w-auto" value={ahead} onChange={(e) => setAhead(e.target.value)}>{['0', '2', '5', '7'].map((d) => <option key={d} value={d}>{d === '0' ? 'hoje' : `${d} dias`}</option>)}</Select></label>} />
      <ErrorBox error={error ?? mark.error} />
      {isLoading ? <Spinner /> : !data?.rows.length ? (
        <Card><Empty title="Ninguém para chamar agora" description={data?.hidden ? `${data.hidden} cliente(s) já foram chamados ou têm pedido em aberto.` : 'A lista aparece quando o mesmo cliente compra gás, água ou outro produto com vasilhame mais de uma vez (identifique o cliente na venda).'} /></Card>
      ) : (
        <Card title={`${data.rows.length} cliente(s) para chamar`} actions={data.hidden ? <span className="text-xs text-muted">{data.hidden} já chamado(s) ou com pedido em aberto</span> : null}>
          <DataTable rows={data.rows.map((r: any) => ({ ...r, key: `${r.customer.id}:${r.containerType.id}` }))} rowKey="key" columns={[
            { key: 'customer', label: 'Cliente', render: (r: any) => <div><p className="font-medium">{r.customer.name}</p><p className="text-xs text-muted">{r.customer.whatsapp || r.customer.phone || 'sem telefone'}</p></div> },
            { key: 'type', label: 'Compra', render: (r: any) => <div><p>{r.containerType.name.replace(/\s*\[Exemplo\]/i, '')}</p><p className="text-xs text-muted">costuma levar {r.usualQuantity}</p></div> },
            { key: 'interval', label: 'Intervalo', render: (r: any) => <span>a cada {r.intervalDays} dias{r.estimated && <span className="block text-xs text-muted">estimado (1 compra)</span>}</span> },
            { key: 'last', label: 'Última compra', render: (r: any) => date(r.lastPurchaseAt) },
            { key: 'status', label: 'Situação', render: status },
            { key: 'actions', label: '', align: 'right', render: (r: any) => (
              <div className="flex flex-wrap justify-end gap-1">
                {waPhone(r) && <Button size="sm" onClick={() => openWhatsapp(r)}><MessageCircle className="h-4 w-4" /> WhatsApp</Button>}
                {r.customer.phone && <a href={`tel:${String(r.customer.phone).replace(/\D/g, '')}`} onClick={() => mark.mutate({ r, outcome: 'CALLED' })} className="inline-flex h-8 items-center gap-1 rounded-lg border border-base px-2.5 text-sm hover:bg-surface-2"><Phone className="h-4 w-4" /> Ligar</a>}
                {can('orders.manage') && <Link href={`/pedidos?novo=1&telefone=${encodeURIComponent(r.customer.whatsapp || r.customer.phone || '')}&nome=${encodeURIComponent(r.customer.name)}`} className="inline-flex h-8 items-center gap-1 rounded-lg border border-base px-2.5 text-sm hover:bg-surface-2"><Plus className="h-4 w-4" /> Pedido</Link>}
                <Button size="sm" variant="ghost" title="Não quer agora: some por 3 dias" aria-label="Não quer agora" onClick={() => mark.mutate({ r, outcome: 'NOT_NOW' })}><X className="h-4 w-4" /></Button>
              </div>
            ) },
          ]} />
          <p className="mt-3 flex items-center gap-1.5 text-xs text-muted"><PhoneCall className="h-3.5 w-3.5" /> Ao abrir o WhatsApp ou ligar, o cliente sai da lista por 3 dias. Quando ele comprar de novo, o intervalo se ajusta sozinho.</p>
        </Card>
      )}
    </div>
  );
}
