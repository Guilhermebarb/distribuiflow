'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Plus, RotateCcw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { MoneyBars } from '@/components/charts';
import { ReceivableCharges } from '@/components/integrations';
import { AccountantButton } from '@/components/accountant';
import { SendCollectionButton } from '@/components/collection';
import { usePerm } from '@/components/providers';
import { Reconciliation } from '@/components/reconciliation';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, Stat, StatusBadge, Textarea } from '@/components/ui';
import { api, newKey } from '@/lib/api';
import { brl, cn, date, parseDecimal, pct } from '@/lib/format';
import { useAction, useList } from '@/lib/hooks';

const iso = (d: Date) => d.toISOString().slice(0, 10);

function TitleForm({ kind, onClose }: { kind: 'payables' | 'receivables'; onClose: () => void }) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const partners = useQuery({ queryKey: [kind === 'payables' ? 'suppliers-all' : 'customers-all'], queryFn: () => api(kind === 'payables' ? '/suppliers' : '/customers', { query: { pageSize: 200 } }) });
  const [f, setF] = useState({ partnerId: '', description: '', categoryId: '', documentNumber: '', costCenter: '', amount: '', installments: '1', firstDueDate: iso(new Date(Date.now() + 30 * 86400_000)), intervalDays: '30' });
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = useAction(() => api(`/finance/${kind}`, {
    body: { partnerId: f.partnerId || undefined, description: f.description, categoryId: f.categoryId || undefined, documentNumber: f.documentNumber || undefined, costCenter: f.costCenter || undefined, amount: parseDecimal(f.amount), installments: Number(f.installments) || 1, firstDueDate: `${f.firstDueDate}T12:00:00`, intervalDays: Number(f.intervalDays) || 30 },
  }), { success: 'Lançamento criado', invalidate: [`/finance/${kind}`, 'fin-summary'], onSuccess: onClose });
  const cats = settings.data?.financialCategories?.filter((c: any) => c.kind === (kind === 'payables' ? 'EXPENSE' : 'REVENUE')) ?? [];
  return (
    <Modal open onClose={onClose} title={kind === 'payables' ? 'Nova conta a pagar' : 'Nova conta a receber'} size="lg" footer={<Button loading={save.isPending} disabled={!f.description || !f.amount} onClick={() => save.mutate(undefined)}>Salvar</Button>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label={kind === 'payables' ? 'Fornecedor' : 'Cliente'}><Select value={f.partnerId} onChange={set('partnerId')}><option value="">—</option>{partners.data?.items?.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Field label="Categoria"><Select value={f.categoryId} onChange={set('categoryId')}><option value="">—</option>{cats.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Descrição *" className="md:col-span-2"><Input value={f.description} onChange={set('description')} /></Field>
        <Field label="Valor total (R$) *"><Input inputMode="decimal" value={f.amount} onChange={set('amount')} /></Field>
        <Field label="Nº documento"><Input value={f.documentNumber} onChange={set('documentNumber')} /></Field>
        <Field label="Parcelas"><Input value={f.installments} onChange={set('installments')} /></Field>
        <Field label="1º vencimento"><Input type="date" value={f.firstDueDate} onChange={set('firstDueDate')} /></Field>
        <Field label="Intervalo entre parcelas (dias)"><Input value={f.intervalDays} onChange={set('intervalDays')} /></Field>
        {kind === 'payables' && <Field label="Centro de custo (opcional)"><Input value={f.costCenter} onChange={set('costCenter')} /></Field>}
      </div>
      <p className="mt-3 text-xs text-muted">O lançamento não altera saldos: só a baixa (pagamento/recebimento) movimenta a conta financeira.</p>
    </Modal>
  );
}

function TitleDetail({ kind, id, onClose }: { kind: 'payables' | 'receivables'; id: string; onClose: () => void }) {
  const can = usePerm();
  const { data, refetch } = useQuery({ queryKey: ['title', kind, id], queryFn: () => api(`/finance/titles/${kind}/${id}`) });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const [accountId, setAccountId] = useState('');
  const [principal, setPrincipal] = useState('');
  const [interest, setInterest] = useState('');
  const [discount, setDiscount] = useState('');
  const [inCash, setInCash] = useState(false);
  const [note, setNote] = useState('');
  const [rev, setRev] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [k, setK] = useState(newKey);
  const inv = [`/finance/${kind}`, 'fin-summary', 'fin-accounts', 'cash-current', '/sales'];
  const settle = useAction(() => api(`/finance/titles/${kind}/${id}/settle`, { body: { accountId: inCash ? undefined : accountId, inCashSession: inCash || undefined, principal: parseDecimal(principal), interest: parseDecimal(interest) || undefined, discount: parseDecimal(discount) || undefined, idempotencyKey: k } }), { success: 'Baixa registrada', invalidate: inv, onSuccess: () => { setPrincipal(''); setInterest(''); setDiscount(''); setK(newKey()); refetch(); } });
  const reverse = useAction((reason: string) => api(`/finance/settlements/${rev}/reverse`, { body: { reason } }), { success: 'Baixa estornada', invalidate: inv, onSuccess: () => { setRev(null); refetch(); } });
  const cancel = useAction((reason: string) => api(`/finance/titles/${kind}/${id}/cancel`, { body: { reason } }), { success: 'Título cancelado', invalidate: inv, onSuccess: () => { setCancelOpen(false); refetch(); } });
  const addNote = useAction(() => api(`/finance/receivables/${id}/collection-notes`, { body: { note } }), { success: 'Registro de cobrança salvo', onSuccess: () => { setNote(''); refetch(); } });
  if (!data) return <Modal open onClose={onClose} title="Título"><Spinner /></Modal>;
  const paid = Number(kind === 'payables' ? data.paidAmount : data.receivedAmount);
  const open = Number(data.amount) - paid;
  const canSettle = can('finance.manage') && ['OPEN', 'PARTIAL'].includes(data.status);
  return (
    <Modal open onClose={onClose} title={data.description} size="lg" footer={<>
      {can('finance.manage') && data.status === 'OPEN' && paid === 0 && !data.saleId && <Button variant="ghost" onClick={() => setCancelOpen(true)}>Cancelar título</Button>}
      {canSettle && <Button loading={settle.isPending} disabled={!principal || (!inCash && !accountId)} onClick={() => settle.mutate(undefined)}>{kind === 'payables' ? 'Registrar pagamento' : 'Registrar recebimento'}</Button>}
    </>}>
      <div className="mb-3 flex flex-wrap gap-3 text-sm"><StatusBadge status={data.status} /><span>Vencimento {date(data.dueDate)}</span><span>{data.supplier?.name ?? data.customer?.name ?? ''}</span><span>Parcela {data.installmentNumber}/{data.installmentCount}</span></div>
      <div className="mb-4 grid grid-cols-3 gap-2 text-center text-sm">
        <div className="rounded bg-surface-2 p-2">Valor<br /><b>{brl(data.amount)}</b></div>
        <div className="rounded bg-surface-2 p-2">Baixado<br /><b>{brl(paid)}</b></div>
        <div className="rounded bg-surface-2 p-2">Em aberto<br /><b className="text-danger">{brl(open)}</b></div>
      </div>
      {kind === 'receivables' && <ReceivableCharges receivableId={id} open={['OPEN', 'PARTIAL'].includes(data.status)} canManage={can('finance.manage')} onChange={refetch} />}
      {kind === 'receivables' && ['OPEN', 'PARTIAL'].includes(data.status) && data.customer && can('finance.manage') && <SendCollectionButton receivableId={id} onSent={refetch} />}
      {canSettle && (
        <div className="mb-4 grid gap-3 rounded-lg border border-base p-3 md:grid-cols-2">
          <Field label="Valor principal (abate o saldo)"><Input inputMode="decimal" value={principal} placeholder={open.toFixed(2).replace('.', ',')} onChange={(e) => setPrincipal(e.target.value)} /></Field>
          <Field label="Conta financeira"><Select value={accountId} disabled={inCash} onChange={(e) => setAccountId(e.target.value)}><option value="">Selecione…</option>{settings.data?.accounts?.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label="Juros / multa"><Input inputMode="decimal" value={interest} onChange={(e) => setInterest(e.target.value)} /></Field>
          <Field label="Desconto"><Input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
          {kind === 'receivables' && <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" checked={inCash} onChange={(e) => setInCash(e.target.checked)} /> Recebido em dinheiro no meu caixa aberto</label>}
        </div>
      )}
      <h3 className="mb-2 text-sm font-semibold">Baixas</h3>
      <DataTable rows={data.settlements} empty={<p className="text-sm text-muted">Nenhuma baixa.</p>} columns={[
        { key: 'settledAt', label: 'Data', render: (s: any) => date(s.settledAt, true) }, { key: 'principal', label: 'Principal', align: 'right', render: (s: any) => brl(s.principal) },
        { key: 'interest', label: 'Juros', align: 'right', render: (s: any) => brl(s.interest) }, { key: 'discount', label: 'Desconto', align: 'right', render: (s: any) => brl(s.discount) },
        { key: 'total', label: 'Movimentado', align: 'right', render: (s: any) => brl(s.total) },
        { key: 'r', label: '', render: (s: any) => (s.reversalOfId ? <Badge tone="red">Estorno</Badge> : can('finance.manage') && !data.settlements.some((x: any) => x.reversalOfId === s.id) && <Button size="sm" variant="ghost" onClick={() => setRev(s.id)} title="Estornar"><RotateCcw className="h-4 w-4" /></Button>) },
      ]} />
      {kind === 'receivables' && (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-semibold">Histórico de cobrança</h3>
          {(data.collectionNotes ?? []).map((n: any, i: number) => <p key={i} className="text-sm"><span className="text-muted">{date(n.at, true)} · {n.userName}:</span> {n.note}</p>)}
          {can('finance.manage') && <div className="mt-2 flex gap-2"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: contato por WhatsApp, promessa de pagamento…" /><Button disabled={note.length < 2} onClick={() => addNote.mutate(undefined)}>Registrar</Button></div>}
        </div>
      )}
      <ConfirmDialog open={!!rev} danger requireReason title="Estornar baixa" confirmLabel="Estornar" loading={reverse.isPending} onClose={() => setRev(null)} onConfirm={(r) => reverse.mutate(r)} message="Será criado um lançamento inverso na conta financeira. A baixa original permanece no histórico." />
      <ConfirmDialog open={cancelOpen} danger requireReason title="Cancelar título" confirmLabel="Cancelar título" loading={cancel.isPending} onClose={() => setCancelOpen(false)} onConfirm={(r) => cancel.mutate(r)} message="O título ficará como cancelado (não é excluído)." />
    </Modal>
  );
}

function Titles({ kind, initialOverdue }: { kind: 'payables' | 'receivables'; initialOverdue: boolean }) {
  const can = usePerm();
  const [status, setStatus] = useState('OPEN,PARTIAL');
  const [overdue, setOverdue] = useState(initialOverdue);
  const list = useList(`/finance/${kind}`, { status, overdue: overdue ? 'true' : undefined });
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const paidKey = kind === 'payables' ? 'paidAmount' : 'receivedAmount';
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input className="max-w-xs" placeholder="Buscar descrição" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        <Select className="max-w-48" value={status} onChange={(e) => setStatus(e.target.value)}><option value="OPEN,PARTIAL">Em aberto</option><option value="PAID">Quitados</option><option value="CANCELLED">Cancelados</option><option value="">Todos</option></Select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} /> Somente vencidos</label>
        {list.data?.totals && <span className="ml-auto text-sm">Total {brl(list.data.totals.amount)} · baixado {brl(list.data.totals.paid ?? list.data.totals.received)}</span>}
        {can('finance.manage') && <Button size="sm" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Novo lançamento</Button>}
      </div>
      {list.isLoading ? <Spinner /> : (
        <DataTable rows={list.data?.items ?? []} onRowClick={(r) => setOpenId(r.id)} empty={<Empty title="Nenhum título encontrado" />} columns={[
          { key: 'dueDate', label: 'Vencimento', render: (t: any) => <span className={cn(new Date(t.dueDate) < new Date() && ['OPEN', 'PARTIAL'].includes(t.status) && 'font-medium text-danger')}>{date(t.dueDate)}</span> },
          { key: 'partner', label: kind === 'payables' ? 'Fornecedor' : 'Cliente', render: (t: any) => t.supplier?.name ?? t.customer?.name ?? '—' },
          { key: 'description', label: 'Descrição' },
          { key: 'amount', label: 'Valor', align: 'right', render: (t: any) => brl(t.amount) },
          { key: 'open', label: 'Em aberto', align: 'right', render: (t: any) => brl(Number(t.amount) - Number(t[paidKey])) },
          { key: 'status', label: 'Situação', render: (t: any) => <StatusBadge status={t.status} /> },
        ]} />
      )}
      {list.data && <Pagination page={list.page} pageSize={list.pageSize} total={list.data.total} onPage={list.setPage} />}
      {creating && <TitleForm kind={kind} onClose={() => setCreating(false)} />}
      {openId && <TitleDetail kind={kind} id={openId} onClose={() => setOpenId(null)} />}
    </Card>
  );
}

function Accounts() {
  const can = usePerm();
  const summary = useQuery({ queryKey: ['fin-summary'], queryFn: () => api('/finance/summary') });
  const [selected, setSelected] = useState<string | null>(null);
  const movs = useQuery({ queryKey: ['fin-accounts', selected], queryFn: () => api(`/finance/accounts/${selected}/movements`), enabled: !!selected });
  const [tr, setTr] = useState(false);
  const [t, setT] = useState({ fromAccountId: '', toAccountId: '', amount: '', description: '' });
  const [newAcc, setNewAcc] = useState(false);
  const [acc, setAcc] = useState({ name: '', type: 'BANK' });
  const transfer = useAction(() => api('/finance/transfers', { body: { ...t, amount: parseDecimal(t.amount), description: t.description || undefined } }), { success: 'Transferência registrada (não é receita)', invalidate: ['fin-summary', 'fin-accounts'], onSuccess: () => setTr(false) });
  const createAcc = useAction(() => api('/finance/accounts', { body: acc }), { success: 'Conta criada', invalidate: ['fin-summary', 'settings'], onSuccess: () => setNewAcc(false) });
  if (!summary.data) return <Spinner />;
  const s = summary.data;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="A pagar em aberto" value={brl(s.payableOpen)} />
        <Stat label="A pagar vencido" value={brl(s.payableOverdue)} tone={Number(s.payableOverdue) ? 'danger' : undefined} />
        <Stat label="A receber em aberto" value={brl(s.receivableOpen)} />
        <Stat label="A receber vencido" value={brl(s.receivableOverdue)} tone={Number(s.receivableOverdue) ? 'danger' : undefined} />
      </div>
      <Card title="Contas financeiras" actions={<div className="flex gap-2">{can('finance.manage') && <Button size="sm" variant="secondary" onClick={() => setNewAcc(true)}><Plus className="h-4 w-4" /> Conta</Button>}{can('finance.transfer') && <Button size="sm" onClick={() => setTr(true)}><ArrowLeftRight className="h-4 w-4" /> Transferência</Button>}</div>}>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {s.accounts.map((a: any) => (
            <button key={a.id} onClick={() => setSelected(a.id)} className={cn('rounded-lg border border-base p-3 text-left hover:bg-surface-2', selected === a.id && 'ring-2 ring-brand')}>
              <p className="text-xs text-muted">{a.name} · {({ CASH: 'Caixa', BANK: 'Banco', SETTLEMENT: 'Liquidação', OTHER: 'Outros' } as any)[a.type]}</p>
              <p className={cn('text-lg font-semibold', Number(a.balance) < 0 && 'text-danger')}>{brl(a.balance)}</p>
            </button>
          ))}
        </div>
        {selected && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-semibold">Extrato — {movs.data?.account?.name}</h3>
            {movs.isLoading ? <Spinner /> : <DataTable rows={movs.data?.items ?? []} empty={<Empty title="Sem movimentos" />} columns={[
              { key: 'occurredAt', label: 'Data', render: (m: any) => date(m.occurredAt, true) }, { key: 'description', label: 'Descrição' },
              { key: 'kind', label: 'Tipo', render: (m: any) => <span className="text-xs">{m.kind}</span> },
              { key: 'amount', label: 'Valor', align: 'right', render: (m: any) => <span className={Number(m.amount) < 0 ? 'text-danger' : 'text-success'}>{brl(m.amount)}</span> },
              { key: 'balanceAfter', label: 'Saldo', align: 'right', render: (m: any) => brl(m.balanceAfter) },
            ]} />}
          </div>
        )}
      </Card>
      <Modal open={tr} onClose={() => setTr(false)} title="Transferência entre contas próprias" footer={<Button loading={transfer.isPending} disabled={!t.fromAccountId || !t.toAccountId || !t.amount} onClick={() => transfer.mutate(undefined)}>Transferir</Button>}>
        <div className="space-y-3">
          <Field label="Origem"><Select value={t.fromAccountId} onChange={(e) => setT({ ...t, fromAccountId: e.target.value })}><option value="">—</option>{s.accounts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label="Destino"><Select value={t.toAccountId} onChange={(e) => setT({ ...t, toAccountId: e.target.value })}><option value="">—</option>{s.accounts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label="Valor (R$)"><Input inputMode="decimal" value={t.amount} onChange={(e) => setT({ ...t, amount: e.target.value })} /></Field>
          <Field label="Descrição"><Input value={t.description} onChange={(e) => setT({ ...t, description: e.target.value })} /></Field>
          <p className="text-xs text-muted">Transferências entre contas próprias não aumentam receita nem despesa.</p>
        </div>
      </Modal>
      <Modal open={newAcc} onClose={() => setNewAcc(false)} title="Nova conta financeira" footer={<Button loading={createAcc.isPending} disabled={acc.name.length < 2} onClick={() => createAcc.mutate(undefined)}>Criar</Button>}>
        <div className="space-y-3">
          <Field label="Nome"><Input value={acc.name} onChange={(e) => setAcc({ ...acc, name: e.target.value })} /></Field>
          <Field label="Tipo"><Select value={acc.type} onChange={(e) => setAcc({ ...acc, type: e.target.value })}><option value="BANK">Conta bancária</option><option value="CASH">Caixa físico</option><option value="SETTLEMENT">Conta de liquidação</option><option value="OTHER">Outros</option></Select></Field>
        </div>
      </Modal>
    </div>
  );
}

function CashFlowAndResult() {
  const can = usePerm();
  const [from, setFrom] = useState(iso(new Date(Date.now() - 29 * 86400_000)));
  const [to, setTo] = useState(iso(new Date()));
  const q = { from: `${from}T00:00:00`, to: `${to}T23:59:59` };
  const flow = useQuery({ queryKey: ['cash-flow', from, to], queryFn: () => api('/finance/cash-flow', { query: q }), enabled: can('reports.financial') });
  const dre = useQuery({ queryKey: ['dre', from, to], queryFn: () => api('/finance/management-result', { query: q }), enabled: can('reports.financial') });
  if (!can('reports.financial')) return <Empty title="Sem permissão para relatórios financeiros" />;
  const d = dre.data;
  const line = (label: string, v: any, strong?: boolean, neg?: boolean) => <div className={cn('flex justify-between border-b border-base py-1.5 text-sm', strong && 'font-semibold')}><span>{label}</span><span className={cn('tabular-nums', neg && 'text-danger')}>{neg ? '- ' : ''}{brl(v)}</span></div>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2"><Field label="De"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="Até"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field></div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Resultado gerencial (DRE simplificado)">
          {!d ? <Spinner /> : (
            <div>
              {line('Faturamento bruto', d.billing)}
              {line('(−) Descontos', d.discounts, false, true)}
              {line('(−) Devoluções', d.returns, false, true)}
              {Number(d.deliveryFees) > 0 && line('(+) Taxas de entrega', d.deliveryFees)}
              {line('Receita líquida', d.netRevenue, true)}
              {line('(−) Custo da mercadoria vendida (CMV)', d.cogs, false, true)}
              {line(`Lucro bruto · margem ${pct(d.grossMarginPercent)}`, d.grossProfit, true)}
              {d.expensesByCategory.map((e: any) => <div key={e.category}>{line(`(−) ${e.category}`, e.amount, false, true)}</div>)}
              {line('Resultado gerencial', d.managementResult, true)}
              <div className="mt-3 rounded-lg bg-surface-2 p-2 text-sm">Recebido no período (caixa): <b>{brl(d.receivedInPeriod)}</b></div>
              <ul className="mt-3 list-disc pl-5 text-xs text-muted">{d.notes.map((n: string) => <li key={n}>{n}</li>)}</ul>
            </div>
          )}
        </Card>
        <Card title="Fluxo de caixa realizado">
          {!flow.data ? <Spinner /> : flow.data.realized.length ? (
            <>
              <MoneyBars data={flow.data.realized} x="day" y="net" formatX={(v) => date(v).slice(0, 5)} />
              <DataTable rowKey="day" rows={flow.data.realized} columns={[{ key: 'day', label: 'Dia', render: (r: any) => date(r.day) }, { key: 'inflow', label: 'Entradas', align: 'right', render: (r: any) => brl(r.inflow) }, { key: 'outflow', label: 'Saídas', align: 'right', render: (r: any) => brl(r.outflow) }, { key: 'net', label: 'Líquido', align: 'right', render: (r: any) => brl(r.net) }]} />
            </>
          ) : <Empty title="Sem movimentos no período" />}
        </Card>
      </div>
      <Card title={`Fluxo de caixa projetado (próximos 90 dias) · saldo atual ${flow.data ? brl(flow.data.currentBalance) : ''}`}>
        {!flow.data ? <Spinner /> : <DataTable rowKey="day" rows={flow.data.projected} empty={<Empty title="Nenhum título em aberto" />} columns={[
          { key: 'day', label: 'Data', render: (r: any) => date(r.day) }, { key: 'inflow', label: 'A receber', align: 'right', render: (r: any) => brl(r.inflow) },
          { key: 'outflow', label: 'A pagar', align: 'right', render: (r: any) => brl(r.outflow) },
          { key: 'projectedBalance', label: 'Saldo projetado', align: 'right', render: (r: any) => <span className={Number(r.projectedBalance) < 0 ? 'font-medium text-danger' : ''}>{brl(r.projectedBalance)}</span> },
        ]} />}
        {flow.data && <ul className="mt-2 list-disc pl-5 text-xs text-muted">{flow.data.notes.map((n: string) => <li key={n}>{n}</li>)}</ul>}
      </Card>
    </div>
  );
}

function FinanceInner() {
  const params = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') ?? 'accounts');
  const tabs = [['accounts', 'Contas e saldos'], ['payables', 'Contas a pagar'], ['receivables', 'Contas a receber'], ['reconciliation', 'Conciliação bancária'], ['results', 'Fluxo e resultado']];
  return (
    <div>
      <PageHeader title="Financeiro" description="Faturamento, recebimentos, despesas e transferências são tratados separadamente." actions={<AccountantButton />} />
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-base">
        {tabs.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={cn('whitespace-nowrap border-b-2 px-4 py-2 text-sm', tab === k ? 'border-brand font-medium text-brand' : 'border-transparent text-muted')}>{l}</button>)}
      </div>
      {tab === 'accounts' && <Accounts />}
      {tab === 'payables' && <Titles key="p" kind="payables" initialOverdue={params.get('overdue') === 'true'} />}
      {tab === 'receivables' && <Titles key="r" kind="receivables" initialOverdue={params.get('overdue') === 'true'} />}
      {tab === 'reconciliation' && <Reconciliation />}
      {tab === 'results' && <CashFlowAndResult />}
    </div>
  );
}

export default function FinancePage() {
  return <Suspense><FinanceInner /></Suspense>;
}
