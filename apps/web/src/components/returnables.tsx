'use client';
import { useQuery } from '@tanstack/react-query';
import { FileText, Recycle, Refrigerator } from 'lucide-react';
import { api } from '@/lib/api';
import { brl, date, num } from '@/lib/format';
import { printTerm } from '@/lib/print-term';
import { Button } from './ui';

/** Ficha do cliente › cascos e equipamentos em comodato que estão com ele. */
export function CustomerReturnables({ customerId }: { customerId: string }) {
  const c = useQuery({ queryKey: ['container-customer', customerId], queryFn: () => api(`/containers/customers/${customerId}`) });
  const a = useQuery({ queryKey: ['assets-customer', customerId], queryFn: () => api(`/assets/customer/${customerId}`) });
  const balances = c.data?.balances ?? [];
  const assets = a.data ?? [];
  if (!balances.length && !assets.length) return null;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {balances.length > 0 && (
        <div>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Recycle className="h-4 w-4" /> Cascos com o cliente</h3>
          {balances.map((b: any) => <p key={b.containerTypeId} className="text-sm">{b.name}: <b>{num(b.quantity)}</b></p>)}
          <p className="mt-1 text-xs text-muted">Receber ou cobrar em Vasilhames e comodato.</p>
        </div>
      )}
      {assets.length > 0 && (
        <div>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Refrigerator className="h-4 w-4" /> Equipamentos em comodato</h3>
          {assets.map((x: any) => (
            <div key={x.id} className="flex items-center justify-between gap-2 text-sm">
              <span>{x.code} · {x.name} <span className="text-xs text-muted">desde {date(x.loan.startedAt)}{x.loan.minMonthlyPurchase ? ` · mínimo ${brl(x.loan.minMonthlyPurchase)}/mês, comprou ${brl(x.loan.monthPurchases)}` : ''}</span></span>
              <Button size="sm" variant="ghost" aria-label="Imprimir termo" onClick={async () => printTerm(await api(`/assets/loans/${x.loan.id}/term`))}><FileText className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
