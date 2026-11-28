'use client';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, ClipboardCheck, FileText, HandCoins, PackageOpen, Plus, Recycle, Refrigerator, ShoppingCart, Trash2, Truck, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { ProductPicker } from '@/components/product-picker';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, cn, date, num, parseDecimal } from '@/lib/format';
import { printTerm } from '@/lib/print-term';
import { useAction, useDebounced } from '@/lib/hooks';

const qty = (v: string) => String(Number(parseDecimal(v) || 0));

function Balances() {
  const can = usePerm();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['container-balances'], queryFn: () => api('/containers/balances') });
  const [act, setAct] = useState<null | { kind: 'receive' | 'charge'; row: any }>(null);
  const [q, setQ] = useState('');
  const [due, setDue] = useState('7');
  const run = useAction(() => api(`/containers/customers/${act!.row.customer.id}/${act!.kind}`, {
    body: act!.kind === 'receive' ? { containerTypeId: act!.row.containerType.id, quantity: qty(q) } : { containerTypeId: act!.row.containerType.id, quantity: qty(q), dueDays: Number(due || 7) },
  }), { success: act?.kind === 'charge' ? 'Cobrança lançada em contas a receber' : 'Cascos recebidos', invalidate: ['container-balances'], onSuccess: () => { setAct(null); refetch(); } });
  if (isLoading) return <Spinner />;
  const total = (data ?? []).reduce((a: number, r: any) => a + Number(r.depositValue), 0);
  return (
    <Card title="Cascos com clientes" actions={<span className="text-sm text-muted">Valor em cascos: <b>{brl(total)}</b></span>}>
      {!data?.length ? <Empty title="Nenhum cliente devendo cascos" description="Quando um cliente leva produto retornável sem devolver os vazios, o saldo aparece aqui." /> : (
        <DataTable rows={data.map((r: any) => ({ ...r, key: `${r.customer?.id}:${r.containerType.id}` }))} rowKey="key" columns={[
          { key: 'customer', label: 'Cliente', render: (r: any) => <span>{r.customer?.name}{r.customer?.phone && <span className="ml-2 text-xs text-muted">{r.customer.phone}</span>}</span> },
          { key: 'type', label: 'Vasilhame', render: (r: any) => r.containerType.name },
          { key: 'quantity', label: 'Com o cliente', align: 'right', render: (r: any) => <b className={Number(r.quantity) < 0 ? 'text-success' : ''}>{num(r.quantity)}</b> },
          { key: 'depositValue', label: 'Valor', align: 'right', render: (r: any) => brl(r.depositValue) },
          { key: 'last', label: 'Último movimento', render: (r: any) => date(r.lastMovementAt) },
          { key: 'actions', label: '', align: 'right', render: (r: any) => Number(r.quantity) > 0 && (
            <div className="flex justify-end gap-1">
              {can('customers.manage') && <Button size="sm" variant="secondary" onClick={() => { setAct({ kind: 'receive', row: r }); setQ(String(r.quantity)); }}><Undo2 className="h-4 w-4" /> Receber</Button>}
              {can('customers.credit') && <Button size="sm" variant="ghost" onClick={() => { setAct({ kind: 'charge', row: r }); setQ(String(r.quantity)); }}><HandCoins className="h-4 w-4" /> Cobrar</Button>}
            </div>
          ) },
        ]} />
      )}
      <Modal open={!!act} onClose={() => setAct(null)} title={act?.kind === 'charge' ? 'Cobrar cascos não devolvidos' : 'Receber cascos'}
        footer={<Button loading={run.isPending} onClick={() => run.mutate(undefined)}>{act?.kind === 'charge' ? 'Lançar cobrança' : 'Registrar recebimento'}</Button>}>
        {act && <div className="space-y-3 text-sm">
          <p>{act.row.customer?.name} está com <b>{num(act.row.quantity)} {act.row.containerType.name}</b>.</p>
          <Field label="Quantidade"><Input inputMode="decimal" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          {act.kind === 'charge' && <>
            <Field label="Vencimento em (dias)"><Input inputMode="numeric" value={due} onChange={(e) => setDue(e.target.value.replace(/\D/g, ''))} /></Field>
            <p className="text-xs text-muted">Gera uma conta a receber pelo valor do casco cadastrado. Os cascos cobrados saem do saldo do cliente.</p>
          </>}
          <ErrorBox error={run.error} />
        </div>}
      </Modal>
    </Card>
  );
}

function Types() {
  const can = usePerm();
  const ro = !can('products.manage');
  const { data, isLoading, refetch } = useQuery({ queryKey: ['container-types'], queryFn: () => api('/containers/types') });
  const [form, setForm] = useState<null | { id?: string; name: string; depositPrice: string }>(null);
  const save = useAction(() => api(form!.id ? `/containers/types/${form!.id}` : '/containers/types', { method: form!.id ? 'PUT' : 'POST', body: { name: form!.name, depositPrice: Number(parseDecimal(form!.depositPrice) || 0).toFixed(2) } }), {
    success: 'Vasilhame salvo', onSuccess: () => { setForm(null); refetch(); },
  });
  const link = useAction((v: { productId: string; containerTypeId: string | null; containerQty?: string }) => api(`/containers/products/${v.productId}`, { method: 'PUT', body: { containerTypeId: v.containerTypeId, containerQty: v.containerQty ?? '1' } }), {
    success: 'Produto atualizado', invalidate: ['/products'], onSuccess: () => refetch(),
  });
  const linkSale = useAction((v: { productId: string; containerTypeId: string | null }) => api(`/containers/products/${v.productId}/sale`, { method: 'PUT', body: { containerTypeId: v.containerTypeId } }), {
    success: 'Produto atualizado', invalidate: ['/products'], onSuccess: () => refetch(),
  });
  const [qtyFor, setQtyFor] = useState<Record<string, string>>({});
  if (isLoading) return <Spinner />;
  return (
    <div className="space-y-4">
      <Card>
        <p className="text-sm text-muted">
          Cadastre os vasilhames retornáveis (garrafa 600ml, litrinho, engradado, galão 20L, barril de chope) e ligue cada produto ao vasilhame que ele usa. No PDV, ao vender esses produtos, o caixa informa quantos vazios recebeu; o que faltar fica no saldo de cascos do cliente.
        </p>
        {!ro && <Button className="mt-3" onClick={() => setForm({ name: '', depositPrice: '' })}><Plus className="h-4 w-4" /> Novo vasilhame</Button>}
      </Card>
      {!data?.length && <Empty title="Nenhum vasilhame cadastrado" />}
      {data?.map((t: any) => (
        <Card key={t.id} title={<span className="flex items-center gap-2"><Recycle className="h-4 w-4" /> {t.name} <span className="text-xs font-normal text-muted">casco {brl(t.depositPrice)} · {num(t.withCustomers)} com clientes</span></span>}
          actions={!ro && <Button size="sm" variant="ghost" onClick={() => setForm({ id: t.id, name: t.name, depositPrice: String(t.depositPrice).replace('.', ',') })}>Editar</Button>}>
          {t.products.length === 0 && <p className="text-sm text-muted">Nenhum produto ligado ainda.</p>}
          {t.products.map((p: any) => (
            <div key={p.id} className="flex items-center gap-2 border-b border-base py-1.5 text-sm last:border-0">
              <span className="min-w-0 flex-1 truncate">{p.description} <span className="text-xs text-muted">{p.sku}</span></span>
              <span className="text-xs text-muted">{num(p.containerQty)} por {p.baseUnit}</span>
              {!ro && <Button size="sm" variant="ghost" aria-label="Desligar produto" onClick={() => link.mutate({ productId: p.id, containerTypeId: null })}><Trash2 className="h-4 w-4" /></Button>}
            </div>
          ))}
          {!ro && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <div className="min-w-64 flex-1"><ProductPicker placeholder="Ligar produto a este vasilhame…" onPick={(p) => link.mutate({ productId: p.id, containerTypeId: t.id, containerQty: qty(qtyFor[t.id] || '1') })} /></div>
              <Input className="w-20" inputMode="decimal" value={qtyFor[t.id] ?? '1'} onChange={(e) => setQtyFor({ ...qtyFor, [t.id]: e.target.value })} aria-label="Cascos por unidade" />
              <span className="text-xs text-muted">casco(s) por unidade</span>
            </div>
          )}
          <div className="mt-3 border-t border-base pt-2">
            <p className="text-xs font-medium text-muted">Venda completa (o cliente fica com o vasilhame, sem devolver o vazio)</p>
            {t.saleProducts?.map((p: any) => (
              <div key={p.id} className="flex items-center gap-2 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate">{p.description} <span className="text-xs text-muted">{brl(p.salePrice)}</span></span>
                {!ro && <Button size="sm" variant="ghost" aria-label="Desligar venda completa" onClick={() => linkSale.mutate({ productId: p.id, containerTypeId: null })}><Trash2 className="h-4 w-4" /></Button>}
              </div>
            ))}
            {!t.saleProducts?.length && <p className="py-1 text-xs text-muted">Nenhum. Ex.: produto "Vasilhame P13 vazio" com o preço do botijão; no caixa aparece o botão "Completo".</p>}
            {!ro && <div className="mt-1 max-w-md"><ProductPicker placeholder="Produto que é a venda deste vasilhame…" onPick={(p) => linkSale.mutate({ productId: p.id, containerTypeId: t.id })} /></div>}
          </div>
        </Card>
      ))}
      <ErrorBox error={link.error ?? linkSale.error} />
      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Editar vasilhame' : 'Novo vasilhame'} footer={<Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>}>
        {form && <div className="space-y-3">
          <Field label="Nome"><Input autoFocus placeholder="Ex.: Garrafa 600ml" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Valor do casco (R$)" hint="Usado para cobrar o cliente que não devolver"><Input inputMode="decimal" value={form.depositPrice} onChange={(e) => setForm({ ...form, depositPrice: e.target.value })} /></Field>
          <ErrorBox error={save.error} />
        </div>}
      </Modal>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = {
  SALE: 'Recebidos na venda', SALE_REVERSAL: 'Venda cancelada', CUSTOMER_RETURN: 'Devolvidos por cliente',
  SUPPLIER_RETURN: 'Devolvidos ao distribuidor', PURCHASE: 'Compra', ADJUST: 'Contagem/ajuste',
};

function EmptyStock() {
  const can = usePerm();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['container-stock'], queryFn: () => api('/containers/stock') });
  const [act, setAct] = useState<null | { kind: 'SUPPLIER_RETURN' | 'PURCHASE' | 'COUNT'; row: any }>(null);
  const [q, setQ] = useState('');
  const [note, setNote] = useState('');
  const [hist, setHist] = useState<any>(null);
  const history = useQuery({ queryKey: ['container-stock-history', hist?.containerTypeId], queryFn: () => api(`/containers/types/${hist.containerTypeId}/stock`), enabled: !!hist });
  const run = useAction(() => api(`/containers/types/${act!.row.containerTypeId}/stock`, { body: { kind: act!.kind, quantity: qty(q), note: note || undefined } }), {
    success: 'Vazios atualizados', invalidate: ['container-stock'], onSuccess: () => { setAct(null); setNote(''); refetch(); },
  });
  if (isLoading) return <Spinner />;
  const title = { SUPPLIER_RETURN: 'Devolver vazios ao distribuidor', PURCHASE: 'Entrada de vazios (compra)', COUNT: 'Contagem de vazios' };
  return (
    <Card title="Cheios e vazios na empresa">
      <p className="mb-3 text-sm text-muted">Os vazios entram sozinhos quando o cliente troca (no caixa e na entrega) ou devolve cascos. Quando o caminhão do distribuidor levar os vazios, registre a devolução. Se tiver várias marcas, cadastre um vasilhame por marca (ex.: "Botijão P13 marca A").</p>
      {!data?.length ? <Empty title="Nenhum vasilhame cadastrado" description="Cadastre na aba Vasilhames e produtos." /> : (
        <DataTable rows={data} rowKey="containerTypeId" columns={[
          { key: 'name', label: 'Vasilhame', render: (r: any) => <button className="text-left hover:underline" onClick={() => setHist(r)}>{r.name}</button> },
          { key: 'full', label: 'Cheios', align: 'right', render: (r: any) => <b>{num(r.full)}</b> },
          { key: 'empty', label: 'Vazios', align: 'right', render: (r: any) => <b className={Number(r.empty) < 0 ? 'text-danger' : ''}>{num(r.empty)}</b> },
          { key: 'withCustomers', label: 'Com clientes', align: 'right', render: (r: any) => num(r.withCustomers) },
          { key: 'actions', label: '', align: 'right', render: (r: any) => can('stock.adjust') && (
            <div className="flex flex-wrap justify-end gap-1">
              <Button size="sm" variant="secondary" onClick={() => { setAct({ kind: 'SUPPLIER_RETURN', row: r }); setQ(String(Math.max(0, Number(r.empty)))); }}><Truck className="h-4 w-4" /> Devolver</Button>
              <Button size="sm" variant="ghost" onClick={() => { setAct({ kind: 'PURCHASE', row: r }); setQ(''); }}><ShoppingCart className="h-4 w-4" /> Entrada</Button>
              <Button size="sm" variant="ghost" onClick={() => { setAct({ kind: 'COUNT', row: r }); setQ(String(Math.max(0, Number(r.empty)))); }}><ClipboardCheck className="h-4 w-4" /> Contagem</Button>
            </div>
          ) },
        ]} />
      )}
      <Modal open={!!act} onClose={() => setAct(null)} title={act ? `${title[act.kind]}: ${act.row.name}` : ''} footer={<Button loading={run.isPending} onClick={() => run.mutate(undefined)}>Confirmar</Button>}>
        {act && <div className="space-y-3">
          <p className="text-sm text-muted">Vazios agora: <b>{num(act.row.empty)}</b></p>
          <Field label={act.kind === 'COUNT' ? 'Quantidade contada' : 'Quantidade'}><Input autoFocus inputMode="decimal" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          <Field label="Observação (opcional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={act.kind === 'SUPPLIER_RETURN' ? 'Ex.: caminhão de quinta-feira' : ''} /></Field>
          <ErrorBox error={run.error} />
        </div>}
      </Modal>
      <Modal open={!!hist} onClose={() => setHist(null)} title={hist ? `Movimentos de vazios: ${hist.name}` : ''}>
        {history.isLoading ? <Spinner /> : !history.data?.length ? <Empty title="Sem movimentos" /> : (
          <DataTable rows={history.data} rowKey="id" columns={[
            { key: 'createdAt', label: 'Quando', render: (m: any) => date(m.createdAt, true) },
            { key: 'kind', label: 'Tipo', render: (m: any) => KIND_LABEL[m.kind] ?? m.kind },
            { key: 'quantity', label: 'Qtd.', align: 'right', render: (m: any) => <span className={Number(m.quantity) < 0 ? 'text-danger' : 'text-success'}>{Number(m.quantity) > 0 ? '+' : ''}{num(m.quantity)}</span> },
            { key: 'note', label: 'Observação', render: (m: any) => <span className="text-xs text-muted">{m.note}</span> },
          ]} />
        )}
      </Modal>
    </Card>
  );
}

const isoDay = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
const clean = (n: string) => n.replace(/\s*\[Exemplo\]/i, '');

function Report() {
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 29 * 86_400_000)));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const { data, isLoading, error } = useQuery({ queryKey: ['containers-report', from, to], queryFn: () => api('/repurchase/report', { query: { from, to } }), enabled: !!from && !!to });
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="De"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Até"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <p className="mb-2 text-xs text-muted">Vendas concluídas no período (inclui as entregas acertadas).</p>
        </div>
      </Card>
      <ErrorBox error={error} />
      {isLoading || !data ? <Spinner /> : !data.totals.length ? <Card><Empty title="Sem vendas de gás, água ou retornáveis no período" /></Card> : (
        <>
          <Card title="Resumo por vasilhame">
            <DataTable rows={data.totals} rowKey="containerTypeId" columns={[
              { key: 'name', label: 'Vasilhame', render: (t: any) => clean(t.name) },
              { key: 'full', label: 'Cheios vendidos', align: 'right', render: (t: any) => <b>{num(t.full)}</b> },
              { key: 'complete', label: 'Completos', align: 'right', render: (t: any) => num(t.complete) },
              { key: 'empties', label: 'Vazios recebidos', align: 'right', render: (t: any) => num(t.empties) },
              { key: 'revenue', label: 'Faturamento', align: 'right', render: (t: any) => brl(t.revenue) },
              { key: 'margin', label: 'Margem', align: 'right', render: (t: any) => <span>{brl(t.margin)} <span className="text-xs text-muted">({num(t.marginPercent)}%)</span></span> },
              { key: 'marginPerUnit', label: 'Margem por unidade', align: 'right', render: (t: any) => <b>{brl(t.marginPerUnit)}</b> },
            ]} />
            <p className="mt-2 text-xs text-muted">Margem = faturamento dos produtos cheios menos o custo deles (preço de custo no momento da venda).</p>
          </Card>
          <Card title="Por dia">
            <DataTable rows={data.days.map((d: any) => ({ ...d, key: `${d.day}|${d.containerTypeId}` }))} rowKey="key" columns={[
              { key: 'day', label: 'Dia', render: (d: any) => date(`${d.day}T12:00:00`) },
              { key: 'name', label: 'Vasilhame', render: (d: any) => clean(d.name) },
              { key: 'full', label: 'Cheios', align: 'right', render: (d: any) => num(d.full) },
              { key: 'complete', label: 'Completos', align: 'right', render: (d: any) => num(d.complete) },
              { key: 'empties', label: 'Vazios', align: 'right', render: (d: any) => num(d.empties) },
            ]} />
          </Card>
        </>
      )}
      {data && (
        <Card title="Clientes que pararam de comprar">
          {!data.stopped.length ? <p className="text-sm text-muted">Ninguém sumiu: todos os clientes frequentes estão dentro do ritmo de compra.</p> : (
            <DataTable rows={data.stopped.map((r: any) => ({ ...r, key: `${r.customer.id}|${r.containerType.id}` }))} rowKey="key" columns={[
              { key: 'customer', label: 'Cliente', render: (r: any) => <div><p className="font-medium">{r.customer.name}</p><p className="text-xs text-muted">{r.customer.whatsapp || r.customer.phone || ''}</p></div> },
              { key: 'type', label: 'Comprava', render: (r: any) => `${clean(r.containerType.name)} a cada ${r.intervalDays} dias` },
              { key: 'last', label: 'Última compra', render: (r: any) => date(r.lastPurchaseAt) },
              { key: 'late', label: 'Sem comprar há', align: 'right', render: (r: any) => <Badge tone="red">{r.daysLate + r.intervalDays} dias</Badge> },
            ]} />
          )}
          <p className="mt-2 text-xs text-muted">Passaram mais de 60 dias do ponto de recompra. Vale uma ligação para saber o motivo (preço, atendimento, mudou de endereço).</p>
        </Card>
      )}
    </div>
  );
}

function CustomerSearch({ onPick }: { onPick: (c: any) => void }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data } = useQuery({ queryKey: ['asset-cust', dq], queryFn: () => api('/customers', { query: { q: dq, pageSize: 8, status: 'ACTIVE' } }), enabled: dq.length >= 2 });
  return (
    <div>
      <Input placeholder="Buscar cliente (nome ou CPF/CNPJ)" value={q} onChange={(e) => setQ(e.target.value)} />
      {dq.length >= 2 && <div className="mt-1 max-h-56 overflow-y-auto rounded-lg border border-base">
        {data?.items?.map((c: any) => <button key={c.id} onClick={() => onPick(c)} className="block w-full px-3 py-2 text-left text-sm hover:bg-surface-2">{c.name} <span className="text-xs text-muted">{c.document}</span></button>)}
        {!data?.items?.length && <p className="p-2 text-xs text-muted">Nenhum cliente encontrado.</p>}
      </div>}
    </div>
  );
}

const STATUS: Record<string, [string, 'green' | 'blue' | 'yellow' | 'gray']> = { AVAILABLE: ['Disponível', 'green'], LOANED: ['Emprestado', 'blue'], MAINTENANCE: ['Manutenção', 'yellow'], RETIRED: ['Baixado', 'gray'] };

function Assets() {
  const can = usePerm();
  const ro = !can('customers.manage');
  const { data, isLoading, refetch } = useQuery({ queryKey: ['assets'], queryFn: () => api('/assets') });
  const [form, setForm] = useState<any>(null);
  const [loan, setLoan] = useState<any>(null);
  const [back, setBack] = useState<any>(null);
  const save = useAction(() => api(form.id ? `/assets/${form.id}` : '/assets', {
    method: form.id ? 'PUT' : 'POST',
    body: { code: form.code, name: form.name, serial: form.serial || null, value: Number(parseDecimal(form.value) || 0).toFixed(2), notes: form.notes || null, ...(form.id && form.status !== 'LOANED' ? { status: form.status } : {}) },
  }), { success: 'Equipamento salvo', onSuccess: () => { setForm(null); refetch(); } });
  const doLoan = useAction(() => api(`/assets/${loan.asset.id}/loan`, {
    body: { customerId: loan.customer.id, minMonthlyPurchase: loan.min ? Number(parseDecimal(loan.min)).toFixed(2) : null, expectedReturnAt: loan.until ? new Date(`${loan.until}T12:00:00-03:00`).toISOString() : null, notes: loan.notes || null },
  }), { success: 'Empréstimo registrado', onSuccess: async (l: any) => { setLoan(null); refetch(); try { printTerm(await api(`/assets/loans/${l.id}/term`)); } catch { /* impressão opcional */ } } });
  const doBack = useAction(() => api(`/assets/loans/${back.loan.id}/return`, { body: { status: back.status, returnNotes: back.notes || null } }), { success: 'Devolução registrada', onSuccess: () => { setBack(null); refetch(); } });
  if (isLoading) return <Spinner />;
  const below = (data ?? []).filter((a: any) => a.loan?.belowMinimum).length;
  return (
    <div className="space-y-4">
      <Card>
        <p className="text-sm text-muted">Freezers, chopeiras, jogos de mesa e outros equipamentos emprestados aos clientes. Ao emprestar, o termo de comodato sai pronto para imprimir e assinar (modelo simples: peça para seu advogado revisar).</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {!ro && <Button onClick={() => setForm({ code: '', name: '', serial: '', value: '', notes: '' })}><Plus className="h-4 w-4" /> Novo equipamento</Button>}
          {below > 0 && <Badge tone="yellow">{below} cliente(s) abaixo do consumo mínimo neste mês</Badge>}
        </div>
      </Card>
      <Card>
        {!data?.length ? <Empty title="Nenhum equipamento cadastrado" /> : (
          <DataTable rows={data} columns={[
            { key: 'code', label: 'Patrimônio', render: (a: any) => <b>{a.code}</b> },
            { key: 'name', label: 'Equipamento', render: (a: any) => <span>{a.name}{a.serial && <span className="ml-1 text-xs text-muted">SN {a.serial}</span>}</span> },
            { key: 'status', label: 'Situação', render: (a: any) => <Badge tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</Badge> },
            { key: 'customer', label: 'Com o cliente', render: (a: any) => a.loan ? <span>{a.loan.customer?.name}<span className="block text-xs text-muted">desde {date(a.loan.startedAt)}</span></span> : '—' },
            { key: 'min', label: 'Compras no mês', align: 'right', render: (a: any) => a.loan ? (
              <span className={cn(a.loan.belowMinimum && 'text-danger')}>{brl(a.loan.monthPurchases)}{a.loan.minMonthlyPurchase && <span className="block text-xs text-muted">mínimo {brl(a.loan.minMonthlyPurchase)}</span>}</span>
            ) : '' },
            { key: 'actions', label: '', align: 'right', render: (a: any) => (
              <div className="flex justify-end gap-1">
                {a.loan && <Button size="sm" variant="ghost" aria-label="Imprimir termo" onClick={async () => printTerm(await api(`/assets/loans/${a.loan.id}/term`))}><FileText className="h-4 w-4" /></Button>}
                {!ro && a.status === 'AVAILABLE' && <Button size="sm" variant="secondary" onClick={() => setLoan({ asset: a, customer: null, min: '', until: '', notes: '' })}>Emprestar</Button>}
                {!ro && a.loan && <Button size="sm" variant="secondary" onClick={() => setBack({ loan: a.loan, asset: a, status: 'AVAILABLE', notes: '' })}>Devolução</Button>}
                {!ro && <Button size="sm" variant="ghost" onClick={() => setForm({ id: a.id, code: a.code, name: a.name, serial: a.serial ?? '', value: String(a.value).replace('.', ','), notes: a.notes ?? '', status: a.status })}>Editar</Button>}
              </div>
            ) },
          ]} />
        )}
      </Card>
      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Editar equipamento' : 'Novo equipamento'} footer={<Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>}>
        {form && <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Patrimônio (código)"><Input autoFocus placeholder="Ex.: FZ-01" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></Field>
          <Field label="Valor (R$)" hint="Vai no termo como valor de avaliação"><Input inputMode="decimal" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} /></Field>
          <Field label="Equipamento" className="sm:col-span-2"><Input placeholder="Ex.: Freezer horizontal 400L" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Número de série"><Input value={form.serial} onChange={(e) => setForm({ ...form, serial: e.target.value })} /></Field>
          {form.id && form.status !== 'LOANED' && <Field label="Situação"><Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="AVAILABLE">Disponível</option><option value="MAINTENANCE">Manutenção</option><option value="RETIRED">Baixado</option></Select></Field>}
          <Field label="Observações" className="sm:col-span-2"><Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
          <div className="sm:col-span-2"><ErrorBox error={save.error} /></div>
        </div>}
      </Modal>
      <Modal open={!!loan} onClose={() => setLoan(null)} title={`Emprestar ${loan?.asset.code ?? ''}`} footer={<Button disabled={!loan?.customer} loading={doLoan.isPending} onClick={() => doLoan.mutate(undefined)}>Emprestar e imprimir termo</Button>}>
        {loan && <div className="space-y-3">
          {loan.customer
            ? <div className="flex items-center justify-between rounded-lg bg-surface-2 p-2 text-sm"><b>{loan.customer.name}</b><Button size="sm" variant="ghost" onClick={() => setLoan({ ...loan, customer: null })}>Trocar</Button></div>
            : <CustomerSearch onPick={(c) => setLoan({ ...loan, customer: c })} />}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Consumo mínimo por mês (R$)" hint="Opcional"><Input inputMode="decimal" value={loan.min} onChange={(e) => setLoan({ ...loan, min: e.target.value })} /></Field>
            <Field label="Devolver até" hint="Vazio = prazo indeterminado"><Input type="date" value={loan.until} onChange={(e) => setLoan({ ...loan, until: e.target.value })} /></Field>
          </div>
          <Field label="Observações (vão no termo)"><Textarea value={loan.notes} onChange={(e) => setLoan({ ...loan, notes: e.target.value })} /></Field>
          <ErrorBox error={doLoan.error} />
        </div>}
      </Modal>
      <Modal open={!!back} onClose={() => setBack(null)} title={`Devolução ${back?.asset.code ?? ''}`} footer={<Button loading={doBack.isPending} onClick={() => doBack.mutate(undefined)}>Registrar devolução</Button>}>
        {back && <div className="space-y-3">
          <p className="text-sm">{back.asset.name} com <b>{back.loan.customer?.name}</b> desde {date(back.loan.startedAt)}.</p>
          <Field label="Volta para"><Select value={back.status} onChange={(e) => setBack({ ...back, status: e.target.value })}><option value="AVAILABLE">Disponível para emprestar</option><option value="MAINTENANCE">Manutenção</option></Select></Field>
          <Field label="Estado na devolução"><Textarea placeholder="Ex.: borracha da tampa gasta" value={back.notes} onChange={(e) => setBack({ ...back, notes: e.target.value })} /></Field>
          <ErrorBox error={doBack.error} />
        </div>}
      </Modal>
    </div>
  );
}

export default function ReturnablesPage() {
  const [tab, setTab] = useState<'saldos' | 'vazios' | 'relatorio' | 'tipos' | 'comodato'>('saldos');
  const tabs: [typeof tab, string, any][] = [['saldos', 'Cascos com clientes', Recycle], ['vazios', 'Cheios e vazios', PackageOpen], ['relatorio', 'Relatório', BarChart3], ['tipos', 'Vasilhames e produtos', Recycle], ['comodato', 'Comodato (equipamentos)', Refrigerator]];
  return (
    <div className="space-y-4">
      <PageHeader title="Vasilhames e comodato" description="Controle de cascos retornáveis com os clientes e dos equipamentos emprestados." />
      <div className="flex overflow-x-auto border-b border-base">
        {tabs.map(([k, l, Icon]) => <button key={k} onClick={() => setTab(k)} className={cn('flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2 text-sm', tab === k ? 'border-brand font-medium text-brand' : 'border-transparent text-muted')}><Icon className="h-4 w-4" />{l}</button>)}
      </div>
      {tab === 'saldos' && <Balances />}
      {tab === 'vazios' && <EmptyStock />}
      {tab === 'relatorio' && <Report />}
      {tab === 'tipos' && <Types />}
      {tab === 'comodato' && <Assets />}
    </div>
  );
}
