'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { Button, Card, Field, Input, Select } from './ui';

/** Abertura de sessão de caixa (operador, terminal, fundo de troco, observações). */
export function OpenCash({ onOpened, className }: { onOpened?: () => void; className?: string }) {
  const regs = useQuery({ queryKey: ['registers'], queryFn: () => api('/cash/registers') });
  const [registerId, setRegisterId] = useState('');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const free = regs.data?.filter((r: any) => !r.sessions.length) ?? [];
  const selected = registerId || (free.length === 1 ? free[0].id : '');
  const open = useAction(
    () => api('/cash/sessions', { body: { cashRegisterId: selected, openingAmount: parseDecimal(amount) || '0', notes: notes || undefined } }),
    { success: 'Caixa aberto', invalidate: ['cash-current', 'registers', 'cash-sessions'], onSuccess: () => onOpened?.() },
  );
  return (
    <Card className={className} title="Abrir caixa">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (selected) open.mutate(undefined); }}>
        <Field label="Terminal">
          <Select value={selected} onChange={(e) => setRegisterId(e.target.value)}>
            <option value="">Selecione…</option>
            {regs.data?.map((r: any) => <option key={r.id} value={r.id} disabled={r.sessions.length > 0}>{r.name}{r.sessions.length ? ' (em uso)' : ''}</option>)}
          </Select>
        </Field>
        <Field label="Fundo de troco em dinheiro (R$)"><Input autoFocus inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" /></Field>
        <Field label="Observações"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <Button type="submit" className="w-full" disabled={!selected} loading={open.isPending}>Abrir caixa</Button>
        {regs.data && !free.length && <p className="text-xs text-danger">Todos os terminais estão em uso. Peça ao gerente para fechar um caixa ou cadastrar outro terminal.</p>}
      </form>
    </Card>
  );
}
