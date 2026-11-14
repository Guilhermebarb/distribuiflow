'use client';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { useState } from 'react';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, StatusBadge } from '@/components/ui';
import { SaleFiscalDocs } from '@/components/fiscal';
import { api, newKey } from '@/lib/api';
import { brl, date, METHOD_LABELS, num, parseDecimal } from '@/lib/format';
import { useAction, useList } from '@/lib/hooks';

function SaleDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const can = usePerm();
  const { data, refetch, error } = useQuery({ queryKey: ['/sales', id], queryFn: () => api(`/sales/${id}`) });
  const [cancelOpen, setCancelOpen] = useState(false);
  const [retOpen, setRetOpen] = useState(false);
  const [ret, setRet] = useState<Record<string, string>>({});
  const [refund, setRefund] = useState('CASH');
  const [reason, setReason] = useState('');
  const [rk, setRk] = useState(newKey);
  const cancel = useAction((r: string) => api(`/sales/${id}/cancel`, { body: { reason: r } }), { success: 'Venda cancelada — estoque e pagamentos estornados', invalidate: ['/sales', 'cash-current'], onSuccess: () => { setCancelOpen(false); refetch(); } });
  const doReturn = useAction(() => api(`/sales/${id}/returns`, { body: { reason, refundMethod: refund, idempotencyKey: rk, items: Object.entries(ret).filter(([, v]) => Number(parseDecimal(v)) > 0).map(([saleItemId, v]) => ({ saleItemId, baseQuantity: parseDecimal(v) })) } }), { success: 'Devolução registrada', invalidate: ['/sales', 'cash-current'], onSuccess: () => { setRetOpen(false); setRet({}); setRk(newKey()); refetch(); } });
  const issue = useAction((type: string) => api('/fiscal/documents', { body: { saleId: id, type } }), { success: 'Documento fiscal processado', invalidate: ['fiscal-docs'], onSuccess: () => refetch() });
  async function print() {
    const r = await api(`/sales/${id}/receipt`);
    const w = window.open('', '_blank', 'width=380,height=600');
    if (w) { w.document.write(`<pre style="font:12px monospace;white-space:pre-wrap">${r.text.replace(/[<>&]/g, (c: string) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' } as any)[c])}</pre>`); w.document.close(); w.print(); }
  }
  if (!data) return <Modal open onClose={onClose} title="Venda"><ErrorBox error={error} /><Spinner /></Modal>;
  const active = data.status === 'COMPLETED';
  return (
    <Modal open onClose={onClose} title={`Venda #${data.number}`} size="xl" footer={<>
      <Button variant="secondary" onClick={print}><Printer className="h-4 w-4" /> Reimprimir comprovante</Button>
      {active && can('fiscal.manage') && <Button variant="secondary" loading={issue.isPending} onClick={() => issue.mutate('NFCE')}>Emitir NFC-e</Button>}
      {active && can('fiscal.manage') && data.customer && <Button variant="secondary" loading={issue.isPending} onClick={() => issue.mutate('NFE')}>Emitir NF-e</Button>}
      {active && can('sales.return') && <Button variant="secondary" onClick={() => setRetOpen(true)}>Devolução</Button>}
      {active && can('sales.cancel') && <Button variant="danger" onClick={() => setCancelOpen(true)}>Cancelar venda</Button>}
    </>}>
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        <StatusBadge status={data.status} /><StatusBadge status={data.paymentStatus} /><StatusBadge status={data.fulfillmentStatus} /><Badge>Fiscal: {data.fiscalStatus === 'NOT_REQUESTED' ? 'não emitido' : data.fiscalStatus}</Badge>
        <span className="text-muted">{date(data.completedAt, true)} · {data.operatorName} · {data.customer?.name ?? 'Consumidor não identificado'}</span>
      </div>
      <SaleFiscalDocs saleId={id} canManage={can('fiscal.manage')} onChange={refetch} />
      {data.offlineAt && (
        <div className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <p>Venda feita <b>sem internet</b> ({data.offlineRef}) em {date(data.offlineAt, true)} e registrada depois.</p>
          {(data.offlineFlags ?? []).map((f: any, i: number) => (
            <p key={i} className="mt-1">⚠ {f.kind === 'PRICE' ? `${f.description}: cobrado ${brl(f.offline)} (o sistema calcula ${brl(f.system)})` : f.description}</p>
          ))}
        </div>
      )}
      {data.cancelReason && <p className="mb-3 rounded bg-red-50 p-2 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-300">Cancelada em {date(data.cancelledAt, true)}: {data.cancelReason}</p>}
      <DataTable rows={data.items} columns={[
        { key: 'description', label: 'Produto' }, { key: 'q', label: 'Qtd', align: 'right', render: (i: any) => `${num(i.quantity)} ${i.unitCode}` },
        { key: 'unitPrice', label: 'Preço', align: 'right', render: (i: any) => brl(i.unitPrice) }, { key: 'discount', label: 'Desconto', align: 'right', render: (i: any) => brl(i.discount) },
        { key: 'total', label: 'Total', align: 'right', render: (i: any) => brl(i.total) }, { key: 'ret', label: 'Devolvido (base)', align: 'right', render: (i: any) => num(i.returnedBaseQuantity) },
      ]} />
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-semibold">Pagamentos</h3>
          <DataTable rows={data.payments} empty={<p className="text-sm text-muted">Sem pagamentos à vista.</p>} columns={[
            { key: 'methodCode', label: 'Forma', render: (p: any) => <span>{METHOD_LABELS[p.methodCode]} {p.confirmationSource === 'PROVIDER' && <Badge tone="green">conciliado</Badge>}{p.methodCode === 'PIX' && p.confirmationSource === 'MANUAL' && <Badge tone="yellow">manual</Badge>}</span> },
            { key: 'amount', label: 'Valor', align: 'right', render: (p: any) => brl(p.amount) }, { key: 'feeAmount', label: 'Taxa', align: 'right', render: (p: any) => brl(p.feeAmount) },
            { key: 'status', label: '', render: (p: any) => <StatusBadge status={p.status} /> },
          ]} />
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold">A prazo</h3>
          <DataTable rows={data.receivables} empty={<p className="text-sm text-muted">Sem parcelas.</p>} columns={[
            { key: 'dueDate', label: 'Vencimento', render: (r: any) => date(r.dueDate) }, { key: 'amount', label: 'Valor', align: 'right', render: (r: any) => brl(r.amount) },
            { key: 'receivedAmount', label: 'Recebido', align: 'right', render: (r: any) => brl(r.receivedAmount) }, { key: 'status', label: '', render: (r: any) => <StatusBadge status={r.status} /> },
          ]} />
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-6 text-sm"><span>Subtotal {brl(data.subtotal)}</span><span>Descontos {brl(data.discountTotal)}</span><span>Devoluções {brl(data.returnedTotal)}</span><b>Total {brl(data.total)}</b></div>
      {!!data.fiscalDocuments?.length && (
        <div className="mt-3"><h3 className="mb-1 text-sm font-semibold">Documentos fiscais</h3>
          {data.fiscalDocuments.map((d: any) => <p key={d.id} className="text-sm">{d.type} · <StatusBadge status={d.status} /> {d.isTest && <Badge tone="yellow">TESTE — sem valor fiscal</Badge>}</p>)}
        </div>
      )}
      <ConfirmDialog open={cancelOpen} danger requireReason title="Cancelar venda" confirmLabel="Cancelar venda" loading={cancel.isPending} onClose={() => setCancelOpen(false)} onConfirm={(r) => cancel.mutate(r)}
        message="O estoque será devolvido e os pagamentos estornados pelo mesmo meio (dinheiro sai do seu caixa aberto). A venda permanece no histórico como cancelada." />
      <Modal open={retOpen} onClose={() => setRetOpen(false)} title="Devolução de mercadorias" size="lg" footer={<Button loading={doReturn.isPending} disabled={reason.length < 3 || !Object.values(ret).some((v) => Number(parseDecimal(v)) > 0)} onClick={() => doReturn.mutate(undefined)}>Registrar devolução</Button>}>
        <DataTable rows={data.items} columns={[
          { key: 'description', label: 'Produto' }, { key: 'avail', label: 'Disponível (base)', align: 'right', render: (i: any) => num(Number(i.baseQuantity) - Number(i.returnedBaseQuantity)) },
          { key: 'r', label: 'Devolver (base)', align: 'right', render: (i: any) => <Input className="ml-auto h-8 w-24 text-right" inputMode="decimal" value={ret[i.id] ?? ''} onChange={(e) => setRet({ ...ret, [i.id]: e.target.value })} /> },
        ]} />
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <Field label="Reembolso"><Select value={refund} onChange={(e) => setRefund(e.target.value)}><option value="CASH">Dinheiro (caixa aberto)</option><option value="REDUCE_RECEIVABLE">Abater do saldo a prazo</option><option value="ORIGINAL_METHOD">Estornar no meio eletrônico original</option></Select></Field>
          <Field label="Motivo *"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
      </Modal>
    </Modal>
  );
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export default function SalesPage() {
  const [from, setFrom] = useState(iso(new Date(Date.now() - 30 * 86400_000)));
  const [to, setTo] = useState(iso(new Date()));
  const [status, setStatus] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');
  const list = useList('/sales', { from: `${from}T00:00:00`, to: `${to}T23:59:59`, status, paymentStatus });
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <div>
      <PageHeader title="Vendas" description="Histórico, comprovantes, cancelamentos e devoluções." />
      <Card>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <Field label="Cliente"><Input placeholder="Nome do cliente" value={list.q} onChange={(e) => list.setQ(e.target.value)} /></Field>
          <Field label="De"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Até"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Situação"><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todas</option><option value="COMPLETED">Concluídas</option><option value="CANCELLED">Canceladas</option></Select></Field>
          <Field label="Pagamento"><Select value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value)}><option value="">Todos</option><option value="PAID">Pago</option><option value="PARTIAL">Parcial</option><option value="PENDING">Pendente</option><option value="REFUNDED">Estornado</option></Select></Field>
        </div>
        {list.isLoading ? <Spinner /> : (
          <DataTable rows={list.data?.items ?? []} onRowClick={(r) => setOpenId(r.id)} empty={<Empty title="Nenhuma venda no período" />} columns={[
            { key: 'number', label: 'Nº', render: (s: any) => <span className="inline-flex items-center gap-1">#{s.number}{s.offlineAt && <Badge tone={s.offlineFlags ? 'yellow' : 'gray'}>sem internet</Badge>}</span> }, { key: 'completedAt', label: 'Data', render: (s: any) => date(s.completedAt, true) },
            { key: 'customer', label: 'Cliente', render: (s: any) => s.customer?.name ?? '—' },
            { key: 'pay', label: 'Formas', render: (s: any) => <span className="text-xs">{[...new Set(s.payments.map((p: any) => METHOD_LABELS[p.methodCode]))].join(', ')}{Number(s.creditTotal) > 0 ? ' + a prazo' : ''}</span> },
            { key: 'total', label: 'Total', align: 'right', render: (s: any) => brl(s.total) },
            { key: 'status', label: 'Situação', render: (s: any) => <StatusBadge status={s.status} /> },
            { key: 'paymentStatus', label: 'Pagamento', render: (s: any) => <StatusBadge status={s.paymentStatus} /> },
          ]} />
        )}
        {list.data && <Pagination page={list.page} pageSize={list.pageSize} total={list.data.total} onPage={list.setPage} />}
      </Card>
      {openId && <SaleDetail id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}
