'use client';
import { useQuery } from '@tanstack/react-query';
import { Gift } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { brl, date, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { usePerm } from './providers';
import { Button, Card, DataTable, ErrorBox, Field, Input } from './ui';

/** Configurações › Operação e PDV › Fidelidade (cashback). */
export function LoyaltyCard() {
  const can = usePerm();
  const ro = !can('settings.manage');
  const { data, refetch } = useQuery({ queryKey: ['loyalty-settings'], queryFn: () => api('/loyalty') });
  const [f, setF] = useState<{ enabled: boolean; percent: string; maxRedeemPercent: string; expiryDays: string } | null>(null);
  useEffect(() => {
    if (data) setF({ enabled: data.enabled, percent: String(data.percent).replace('.', ','), maxRedeemPercent: String(data.maxRedeemPercent), expiryDays: data.expiryDays ? String(data.expiryDays) : '' });
  }, [data]);
  const save = useAction(() => api('/loyalty', {
    method: 'PUT',
    body: { enabled: f!.enabled, percent: Number(parseDecimal(f!.percent) || 0), maxRedeemPercent: Number(f!.maxRedeemPercent || 100), expiryDays: f!.expiryDays ? Number(f!.expiryDays) : null },
  }), { success: 'Fidelidade salva', onSuccess: () => refetch() });
  if (!data || !f) return null;
  return (
    <Card title={<span className="flex items-center gap-2"><Gift className="h-4 w-4" /> Fidelidade (cashback)</span>} className="lg:col-span-2">
      <p className="mb-3 text-sm text-muted">
        O cliente identificado ganha uma porcentagem de cada compra como saldo e usa esse saldo como desconto nas próximas compras no PDV. Cancelamentos e devoluções acertam o saldo sozinhos. O comprovante mostra quanto ele ganhou e o saldo.
      </p>
      <label className="mb-3 flex items-center gap-2 text-sm font-medium"><input type="checkbox" disabled={ro} checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Ativar cashback</label>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Cliente ganha (% da compra)"><Input disabled={ro} inputMode="decimal" value={f.percent} onChange={(e) => setF({ ...f, percent: e.target.value })} /></Field>
        <Field label="Pode pagar até (% da compra)" hint="Ex.: 50 = o cashback cobre no máximo metade"><Input disabled={ro} inputMode="numeric" value={f.maxRedeemPercent} onChange={(e) => setF({ ...f, maxRedeemPercent: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Saldo vence após (dias sem comprar)" hint="Vazio = não vence"><Input disabled={ro} inputMode="numeric" value={f.expiryDays} onChange={(e) => setF({ ...f, expiryDays: e.target.value.replace(/\D/g, '') })} /></Field>
      </div>
      {data.summary && Number(data.summary.earned) > 0 && (
        <p className="mt-3 text-xs text-muted">
          Até hoje: {brl(data.summary.earned)} dados · {brl(data.summary.redeemed)} usados · {brl(data.summary.expired)} vencidos · <b>{brl(data.summary.outstanding)}</b> em saldo dos clientes.
        </p>
      )}
      <ErrorBox error={save.error} />
      {!ro && <div className="mt-3"><Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar fidelidade</Button></div>}
    </Card>
  );
}

const TYPE: Record<string, string> = { EARN: 'Ganhou', REDEEM: 'Usou', EXPIRE: 'Venceu', REVERSAL: 'Estorno', ADJUST: 'Ajuste' };

/** Ficha do cliente › saldo e extrato de cashback. */
export function LoyaltyStatement({ customerId }: { customerId: string }) {
  const can = usePerm();
  const { data, refetch } = useQuery({ queryKey: ['loyalty', customerId], queryFn: () => api(`/loyalty/customers/${customerId}`) });
  const [adj, setAdj] = useState({ amount: '', note: '' });
  const adjust = useAction(() => api(`/loyalty/customers/${customerId}/adjust`, { body: { amount: parseDecimal(adj.amount), note: adj.note } }), {
    success: 'Saldo ajustado', onSuccess: () => { setAdj({ amount: '', note: '' }); refetch(); },
  });
  if (!data || (!data.enabled && !data.entries.length)) return null;
  return (
    <div>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Gift className="h-4 w-4" /> Cashback — saldo {brl(data.balance)}</h3>
      <DataTable rows={data.entries} empty={<p className="text-sm text-muted">Nenhum lançamento.</p>} columns={[
        { key: 'createdAt', label: 'Data', render: (e: any) => date(e.createdAt, true) },
        { key: 'type', label: 'Tipo', render: (e: any) => TYPE[e.type] ?? e.type },
        { key: 'note', label: 'Descrição', render: (e: any) => e.note ?? '' },
        { key: 'amount', label: 'Valor', align: 'right', render: (e: any) => <span className={Number(e.amount) < 0 ? 'text-danger' : ''}>{brl(e.amount)}</span> },
      ]} />
      {can('customers.credit') && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <Field label="Ajuste (R$, use - para tirar)"><Input className="w-32" inputMode="decimal" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} /></Field>
          <Field label="Motivo"><Input className="w-56" value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} /></Field>
          <Button size="sm" variant="secondary" disabled={!adj.amount || adj.note.trim().length < 3} loading={adjust.isPending} onClick={() => adjust.mutate(undefined)}>Ajustar</Button>
        </div>
      )}
      <ErrorBox error={adjust.error} />
    </div>
  );
}
