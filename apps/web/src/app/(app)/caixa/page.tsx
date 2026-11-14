'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownCircle, ArrowUpCircle, Lock, ShoppingCart } from 'lucide-react';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { OpenCash } from '@/components/open-cash';
import { useMe, usePerm } from '@/components/providers';
import { loadQueue } from '@/lib/offline-pdv';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Stat, StatusBadge } from '@/components/ui';
import { api, newKey } from '@/lib/api';
import { brl, date, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';

const MOV: Record<string, string> = { OPENING: 'Abertura (fundo de troco)', SALE_CASH: 'Venda em dinheiro', RECEIVABLE_CASH: 'Recebimento de título', WITHDRAWAL: 'Sangria / retirada', SUPPLY: 'Suprimento', REFUND: 'Devolução / estorno', CORRECTION: 'Correção' };

function SessionSummary({ s, own }: { s: any; own?: boolean }) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Fundo inicial" value={brl(s.openingAmount)} />
        <Stat label="Entradas em dinheiro" value={brl(s.cashIn)} hint={`Vendas ${brl(s.salesCash)} · Suprimentos ${brl(s.supplies)}`} />
        <Stat label="Saídas em dinheiro" value={brl(s.cashOut)} hint={`Sangrias ${brl(s.withdrawals)} · Devoluções ${brl(s.refunds)}`} />
        <Stat label="Dinheiro esperado" value={brl(s.expectedCash)} tone="success" />
        <Stat label="Pix" value={brl(s.totalPix)} />
        <Stat label="Cartão de débito" value={brl(s.totalDebit)} />
        <Stat label="Cartão de crédito" value={brl(s.totalCredit)} />
        <Stat label="A prazo" value={brl(s.totalOnAccount)} hint={`${s.salesCount} venda(s) · ${s.cancelledCount} cancelada(s)`} />
      </div>
      <Card title="Movimentos de dinheiro físico">
        <DataTable rows={s.movements} columns={[
          { key: 'createdAt', label: 'Hora', render: (m: any) => date(m.createdAt, true) }, { key: 'type', label: 'Tipo', render: (m: any) => MOV[m.type] ?? m.type },
          { key: 'reason', label: 'Motivo' }, { key: 'amount', label: 'Valor', align: 'right', render: (m: any) => <span className={Number(m.amount) < 0 ? 'text-danger' : ''}>{brl(m.amount)}</span> },
        ]} />
      </Card>
      {!own && s.closing && (
        <Card title="Fechamento">
          <p className="text-sm">Contado {brl(s.closing.countedCash)} · Esperado {brl(s.closing.expectedCash)} · Diferença <b className={Number(s.closing.difference) !== 0 ? 'text-danger' : 'text-success'}>{brl(s.closing.difference)}</b> {s.closing.reviewedById ? <Badge tone="green">Conferido</Badge> : <Badge tone="yellow">Não conferido</Badge>}</p>
        </Card>
      )}
    </div>
  );
}

function CurrentSession({ data }: { data: any }) {
  const can = usePerm();
  const s = data.summary;
  const [mv, setMv] = useState<null | 'WITHDRAWAL' | 'SUPPLY'>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [accountId, setAccountId] = useState('');
  const [closeOpen, setCloseOpen] = useState(false);
  // Vendas feitas sem internet ainda não registradas neste computador: fechar o caixa agora deixaria o dinheiro
  // dessas vendas fora do fechamento.
  const { data: me } = useMe();
  const [offlinePending, setOfflinePending] = useState(0);
  useEffect(() => {
    const id = me?.activeTenant?.id;
    if (!id) return;
    const check = () => loadQueue(id).then((q) => setOfflinePending(q.length)).catch(() => undefined);
    check();
    const t = setInterval(check, 10_000);
    return () => clearInterval(t);
  }, [me?.activeTenant?.id]);
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');
  const [k, setK] = useState(newKey);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const move = useAction(() => api(`/cash/sessions/${data.session.id}/movements`, { body: { type: mv, amount: parseDecimal(amount), reason, accountId: accountId || undefined, idempotencyKey: k } }), { success: 'Movimento registrado', invalidate: ['cash-current'], onSuccess: () => { setMv(null); setAmount(''); setReason(''); setAccountId(''); setK(newKey()); } });
  const close = useAction(() => api(`/cash/sessions/${data.session.id}/close`, { body: { countedCash: parseDecimal(counted) || '0', notes: notes || undefined } }), { success: 'Caixa fechado', invalidate: ['cash-current', 'cash-sessions', 'registers'], onSuccess: () => setCloseOpen(false) });
  const diff = counted ? Number(parseDecimal(counted)) - Number(s.expectedCash) : 0;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge tone="green">Aberto</Badge><span className="text-sm">{s.session.register} · desde {date(s.session.openedAt, true)}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {can('sales.create') && <Link href="/pdv"><Button variant="success"><ShoppingCart className="h-4 w-4" /> Ir para a tela de vendas (PDV)</Button></Link>}
          {can('cash.manage') && <Button variant="secondary" onClick={() => setMv('WITHDRAWAL')}><ArrowUpCircle className="h-4 w-4" /> Sangria</Button>}
          {can('cash.manage') && <Button variant="secondary" onClick={() => setMv('SUPPLY')}><ArrowDownCircle className="h-4 w-4" /> Suprimento</Button>}
          <Button variant="danger" disabled={offlinePending > 0} onClick={() => setCloseOpen(true)}><Lock className="h-4 w-4" /> Fechar caixa</Button>
        </div>
      </div>
      {offlinePending > 0 && <p className="mb-4 rounded bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Há {offlinePending} venda(s) feita(s) sem internet neste computador ainda não registrada(s). Abra o PDV com internet para registrá-las antes de fechar o caixa.</p>}
      <SessionSummary s={s} own />
      <Modal open={!!mv} onClose={() => setMv(null)} title={mv === 'WITHDRAWAL' ? 'Sangria / retirada' : 'Suprimento'} footer={<Button loading={move.isPending} disabled={!amount || reason.length < 3} onClick={() => move.mutate(undefined)}>Registrar</Button>}>
        <div className="space-y-3">
          <Field label="Valor (R$)"><Input autoFocus inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Motivo *"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Field label={mv === 'WITHDRAWAL' ? 'Destino do dinheiro (opcional)' : 'Origem do dinheiro (opcional)'} hint="Com conta informada, é registrada transferência entre contas (não é receita nem despesa).">
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">Somente gaveta</option>{settings.data?.accounts?.filter((a: any) => a.type !== 'CASH').map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
          </Field>
        </div>
      </Modal>
      <Modal open={closeOpen} onClose={() => setCloseOpen(false)} title="Fechamento de caixa" footer={<Button variant="danger" loading={close.isPending} disabled={counted === ''} onClick={() => close.mutate(undefined)}>Confirmar fechamento</Button>}>
        <div className="space-y-3 text-sm">
          <p>Conte o dinheiro físico da gaveta. Pix e cartões são conferidos separadamente pelo financeiro.</p>
          <Field label="Dinheiro contado (R$)"><Input autoFocus inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
          {counted !== '' && <p>Esperado {brl(s.expectedCash)} · Diferença <b className={Math.abs(diff) > 0.004 ? 'text-danger' : 'text-success'}>{brl(diff)}</b></p>}
          <Field label="Observações"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <p className="text-xs text-muted">Após o fechamento o caixa fica bloqueado; correções exigem procedimento auditado por um supervisor.</p>
        </div>
      </Modal>
    </div>
  );
}

function History() {
  const can = usePerm();
  const { data, isLoading } = useQuery({ queryKey: ['cash-sessions'], queryFn: () => api('/cash/sessions', { query: { status: 'CLOSED' } }) });
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = useQuery({ queryKey: ['cash-session', openId], queryFn: () => api(`/cash/sessions/${openId}`), enabled: !!openId });
  const [corr, setCorr] = useState(false);
  const [corrAmount, setCorrAmount] = useState('');
  const review = useAction(() => api(`/cash/sessions/${openId}/review`, { body: {} }), { success: 'Fechamento conferido', invalidate: ['cash-sessions', 'cash-session'] });
  const correction = useAction((reason: string) => api(`/cash/sessions/${openId}/correction`, { body: { amount: parseDecimal(corrAmount), reason } }), { success: 'Correção registrada', invalidate: ['cash-session'], onSuccess: () => setCorr(false) });
  return (
    <Card title="Fechamentos anteriores">
      {isLoading ? <Spinner /> : (
        <DataTable rows={data ?? []} onRowClick={(r) => setOpenId(r.id)} empty={<Empty title="Nenhum caixa fechado" />} columns={[
          { key: 'register', label: 'Terminal', render: (s: any) => s.register.name }, { key: 'openedByName', label: 'Operador' },
          { key: 'openedAt', label: 'Abertura', render: (s: any) => date(s.openedAt, true) }, { key: 'closedAt', label: 'Fechamento', render: (s: any) => date(s.closedAt, true) },
          { key: 'diff', label: 'Diferença', align: 'right', render: (s: any) => <span className={Number(s.closing?.difference) !== 0 ? 'font-medium text-danger' : ''}>{brl(s.closing?.difference)}</span> },
          { key: 'rev', label: 'Conferência', render: (s: any) => (s.closing?.reviewedById ? <Badge tone="green">Conferido</Badge> : <Badge tone="yellow">Pendente</Badge>) },
        ]} />
      )}
      <Modal open={!!openId} onClose={() => setOpenId(null)} title="Sessão de caixa" size="xl" footer={can('cash.review') && detail.data && <>
        <Button variant="secondary" onClick={() => setCorr(true)}>Correção auditada</Button>
        {!detail.data.closing?.reviewedById && <Button loading={review.isPending} onClick={() => review.mutate(undefined)}>Marcar como conferido</Button>}
      </>}>
        {detail.isLoading || !detail.data ? <Spinner /> : <SessionSummary s={detail.data} />}
      </Modal>
      <ConfirmDialog open={corr} requireReason title="Correção após fechamento" confirmLabel="Registrar correção" onClose={() => setCorr(false)} loading={correction.isPending} onConfirm={(r) => correction.mutate(r)}
        message={<div className="space-y-2"><p>Gera um ajuste na conta Caixa físico sem alterar o fechamento original.</p><Field label="Valor (+ entrada / − saída)"><Input inputMode="decimal" value={corrAmount} onChange={(e) => setCorrAmount(e.target.value)} /></Field></div>} />
    </Card>
  );
}

export default function CashPage() {
  const can = usePerm();
  const router = useRouter();
  const { data, isLoading, error } = useQuery({ queryKey: ['cash-current'], queryFn: () => api('/cash/current') });
  return (
    <div>
      <PageHeader title="Frente de caixa" description="Sessões individuais: dinheiro físico separado dos recebimentos eletrônicos." />
      <ErrorBox error={error} />
      {isLoading ? <Spinner /> : data?.session ? <CurrentSession data={data} /> : <OpenCash className="max-w-lg" onOpened={() => can('sales.create') && router.push('/pdv')} />}
      <div className="mt-6">{(can('cash.view_all') || can('cash.operate')) && <History />}</div>
      <p className="mt-2 text-xs text-muted"><StatusBadge status="CLOSED" /> Caixas fechados não aceitam alterações diretas.</p>
    </div>
  );
}
