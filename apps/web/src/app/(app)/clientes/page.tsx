'use client';
import { useQuery } from '@tanstack/react-query';
import { Plus, Upload } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { applyCnpj, CepInput, CnpjInput, CnpjResult } from '@/components/lookup-fields';
import { usePerm } from '@/components/providers';
import { Button, Card, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, StatusBadge, Textarea, useToast } from '@/components/ui';
import { ExportButtons, SpreadsheetImport } from '@/components/spreadsheet';
import { api } from '@/lib/api';
import { brl, date, maskCpfCnpj, maskPhone, parseDecimal } from '@/lib/format';
import { useAction, useList } from '@/lib/hooks';
import { LoyaltyStatement } from '@/components/loyalty';
import { CustomerReturnables } from '@/components/returnables';

const CUSTOMER_MAP: Record<string, (d: CnpjResult) => string | null> = {
  name: (d) => d.legalName, tradeName: (d) => d.tradeName, phone: (d) => (d.phone ? maskPhone(d.phone) : null), email: (d) => d.email,
  street: (d) => d.address.street, number: (d) => d.address.number, district: (d) => d.address.district, city: (d) => d.address.city,
  state: (d) => d.address.state, zipCode: (d) => d.address.zipCode,
};
const blank = { type: 'PJ', name: '', tradeName: '', document: '', stateRegistration: '', contactName: '', phone: '', whatsapp: '', email: '', street: '', number: '', district: '', city: '', state: '', zipCode: '', creditLimit: '0', paymentTermsDays: '', priceListId: '', status: 'ACTIVE', notes: '' };

function CustomerForm({ customer, onClose }: { customer?: any; onClose: () => void }) {
  const can = usePerm();
  const [f, setF] = useState<any>(() => (customer ? { ...blank, ...Object.fromEntries(Object.entries(customer).filter(([k]) => k in blank).map(([k, v]) => [k, v ?? ''])) } : blank));
  const lists = useQuery({ queryKey: ['price-lists'], queryFn: () => api('/price-lists'), enabled: can('products.view') });
  const set = (k: string, mask?: (v: string) => string) => (e: any) => setF({ ...f, [k]: mask ? mask(e.target.value) : e.target.value });
  const save = useAction(
    () => {
      const body: any = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === '' ? null : v]));
      body.type = f.type;
      body.name = f.name;
      body.document = f.document ? String(f.document).replace(/\D/g, '') : '';
      body.paymentTermsDays = f.paymentTermsDays === '' ? null : Number(f.paymentTermsDays);
      if (can('customers.credit')) body.creditLimit = parseDecimal(String(f.creditLimit || '0'));
      else { delete body.creditLimit; if (body.status === 'BLOCKED') delete body.status; }
      if (customer && body.document?.includes('*')) delete body.document;
      return customer ? api(`/customers/${customer.id}`, { method: 'PATCH', body }) : api('/customers', { body });
    },
    { success: 'Cliente salvo', invalidate: ['/customers'], onSuccess: onClose },
  );
  return (
    <Modal open onClose={onClose} title={customer ? 'Editar cliente' : 'Novo cliente'} size="lg" footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button></>}>
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Tipo"><Select value={f.type} onChange={set('type')}><option value="PJ">Pessoa jurídica</option><option value="PF">Pessoa física</option></Select></Field>
        <Field label={f.type === 'PJ' ? 'Razão social *' : 'Nome *'} className="md:col-span-2"><Input value={f.name} onChange={set('name')} /></Field>
        {f.type === 'PJ' && <Field label="Nome fantasia"><Input value={f.tradeName} onChange={set('tradeName')} /></Field>}
        <Field label={f.type === 'PJ' ? 'CNPJ' : 'CPF'} hint={f.type === 'PJ' ? 'Digite o CNPJ para preencher os dados da Receita' : undefined}>
          <CnpjInput value={f.document} onChange={(v) => setF({ ...f, document: v })} onData={(d, ow) => setF((cur: any) => applyCnpj(cur, d, ow, CUSTOMER_MAP))} />
        </Field>
        {f.type === 'PJ' && <Field label="Inscrição estadual"><Input value={f.stateRegistration} onChange={set('stateRegistration')} /></Field>}
        <Field label="Contato"><Input value={f.contactName} onChange={set('contactName')} /></Field>
        <Field label="Telefone"><Input value={f.phone} onChange={set('phone', maskPhone)} /></Field>
        <Field label="WhatsApp"><Input value={f.whatsapp} onChange={set('whatsapp', maskPhone)} /></Field>
        <Field label="E-mail"><Input type="email" value={f.email} onChange={set('email')} /></Field>
        <Field label="Logradouro" className="md:col-span-2"><Input value={f.street} onChange={set('street')} /></Field>
        <Field label="Número"><Input value={f.number} onChange={set('number')} /></Field>
        <Field label="Bairro"><Input value={f.district} onChange={set('district')} /></Field>
        <Field label="Cidade"><Input value={f.city} onChange={set('city')} /></Field>
        <div className="grid grid-cols-2 gap-2"><Field label="UF"><Input maxLength={2} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value.toUpperCase() })} /></Field><Field label="CEP"><CepInput value={f.zipCode} onChange={(v) => setF({ ...f, zipCode: v })} onData={(c) => setF((cur: any) => ({ ...cur, zipCode: c.zipCode, street: c.street ?? cur.street, district: c.district ?? cur.district, city: c.city ?? cur.city, state: c.state ?? cur.state }))} /></Field></div>
        <Field label="Limite de crédito (R$)" hint={can('customers.credit') ? undefined : 'Requer permissão específica'}><Input inputMode="decimal" value={f.creditLimit} onChange={set('creditLimit')} disabled={!can('customers.credit')} /></Field>
        <Field label="Prazo padrão (dias)"><Input inputMode="numeric" value={f.paymentTermsDays} onChange={set('paymentTermsDays')} /></Field>
        <Field label="Tabela de preços"><Select value={f.priceListId} onChange={set('priceListId')}><option value="">Padrão</option>{lists.data?.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
        <Field label="Situação"><Select value={f.status} onChange={set('status')}><option value="ACTIVE">Ativo</option><option value="BLOCKED" disabled={!can('customers.credit')}>Bloqueado (crédito)</option><option value="INACTIVE">Inativo</option></Select></Field>
        <Field label="Observações internas" className="md:col-span-3"><Textarea value={f.notes} onChange={set('notes')} /></Field>
      </div>
    </Modal>
  );
}

function CustomerDetail({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (c: any) => void }) {
  const can = usePerm();
  const { data, isLoading, error } = useQuery({ queryKey: ['/customers', id], queryFn: () => api(`/customers/${id}`) });
  return (
    <Modal open onClose={onClose} title={data?.name ?? 'Cliente'} size="xl" footer={can('customers.manage') && data && <Button onClick={() => onEdit(data)}>Editar</Button>}>
      <ErrorBox error={error} />
      {isLoading || !data ? <Spinner /> : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-lg bg-surface-2 p-3"><p className="text-xs text-muted">Limite de crédito</p><p className="font-semibold">{brl(data.creditLimit)}</p></div>
            <div className="rounded-lg bg-surface-2 p-3"><p className="text-xs text-muted">Em aberto</p><p className="font-semibold">{brl(data.summary.openBalance)}</p></div>
            <div className="rounded-lg bg-surface-2 p-3"><p className="text-xs text-muted">Vencido</p><p className="font-semibold text-danger">{brl(data.summary.overdue)}</p></div>
            <div className="rounded-lg bg-surface-2 p-3"><p className="text-xs text-muted">Crédito disponível</p><p className="font-semibold">{brl(data.summary.availableCredit)}</p></div>
          </div>
          <p className="text-sm text-muted">{data.document ? maskCpfCnpj(data.document) : 'Sem documento'} · {data.phone ?? 'sem telefone'} · {data.city ?? ''}{data.state ? `/${data.state}` : ''} · <StatusBadge status={data.status} /></p>
          {data.notes && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{data.notes}</p>}
          <div className="grid gap-4 lg:grid-cols-2">
            <div><h3 className="mb-2 text-sm font-semibold">Contas pendentes</h3>
              <DataTable rows={data.openReceivables} empty={<p className="text-sm text-muted">Nada em aberto.</p>} columns={[
                { key: 'dueDate', label: 'Vencimento', render: (r: any) => date(r.dueDate) }, { key: 'description', label: 'Descrição' },
                { key: 'open', label: 'Em aberto', align: 'right', render: (r: any) => brl(Number(r.amount) - Number(r.receivedAmount)) },
              ]} /></div>
            <div><h3 className="mb-2 text-sm font-semibold">Histórico de compras</h3>
              <DataTable rows={data.sales} empty={<p className="text-sm text-muted">Nenhuma compra.</p>} columns={[
                { key: 'number', label: 'Venda', render: (s: any) => `#${s.number}` }, { key: 'completedAt', label: 'Data', render: (s: any) => date(s.completedAt) },
                { key: 'total', label: 'Total', align: 'right', render: (s: any) => brl(s.total) }, { key: 'paymentStatus', label: 'Pagamento', render: (s: any) => <StatusBadge status={s.status === 'CANCELLED' ? 'CANCELLED' : s.paymentStatus} /> },
              ]} /></div>
          </div>
          <CustomerReturnables customerId={id} />
          <LoyaltyStatement customerId={id} />
          <div><h3 className="mb-2 text-sm font-semibold">Histórico de pagamentos (crediário)</h3>
            <DataTable rows={data.payments} empty={<p className="text-sm text-muted">Nenhum recebimento.</p>} columns={[
              { key: 'settledAt', label: 'Data', render: (s: any) => date(s.settledAt) }, { key: 'principal', label: 'Valor', align: 'right', render: (s: any) => brl(s.principal) },
              { key: 'interest', label: 'Juros', align: 'right', render: (s: any) => brl(s.interest) }, { key: 'rev', label: '', render: (s: any) => (s.reversalOfId ? 'Estorno' : '') },
            ]} /></div>
        </div>
      )}
    </Modal>
  );
}

function CustomersInner() {
  const can = usePerm();
  const toast = useToast();
  const params = useSearchParams();
  const [status, setStatus] = useState('');
  const [overdue, setOverdue] = useState('');
  const list = useList('/customers', { status, overdue });
  const [form, setForm] = useState<{ open: boolean; customer?: any }>({ open: false });
  const [detail, setDetail] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  useEffect(() => { const id = params.get('id'); if (id) setDetail(id); }, [params]);
  return (
    <div>
      <PageHeader title="Clientes" description="Pessoas físicas e jurídicas, crédito e histórico."
        actions={<>
          {can('customers.export') && <ExportButtons path="/customers/export" name="clientes" />}
          {can('customers.manage') && <Button variant="secondary" onClick={() => setImporting(true)}><Upload className="h-4 w-4" /> Importar</Button>}
          {can('customers.manage') && <Button onClick={() => setForm({ open: true })}><Plus className="h-4 w-4" /> Novo cliente</Button>}
        </>} />
      {importing && (
        <SpreadsheetImport title="Importar clientes" endpoint="/customers/import" template={{ path: '/customers/import-template', name: 'modelo-clientes' }} onClose={() => setImporting(false)}
          columns="nome, tipo, cpf_cnpj, inscricao_estadual, telefone, whatsapp, email, cep, logradouro, numero, bairro, cidade, uf, limite_credito, prazo_dias"
          invalidate={['/customers']} label={(r) => r.name}
          notes="Com CPF/CNPJ: atualiza o cliente se já existir (só as colunas preenchidas), senão cria. Documentos são validados. Limite de crédito e situação exigem a permissão de crédito." />
      )}
      <Card>
        <div className="mb-3 flex flex-wrap gap-2">
          <Input className="max-w-sm" placeholder="Buscar por nome ou documento" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
          <Select className="max-w-40" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todas situações</option><option value="ACTIVE">Ativos</option><option value="BLOCKED">Bloqueados</option><option value="INACTIVE">Inativos</option></Select>
          <Select className="max-w-44" value={overdue} onChange={(e) => setOverdue(e.target.value)}><option value="">Todos</option><option value="true">Inadimplentes</option></Select>
        </div>
        {list.isLoading ? <Spinner /> : (
          <DataTable rows={list.data?.items ?? []} onRowClick={(r) => setDetail(r.id)} empty={<Empty title="Nenhum cliente encontrado" />} columns={[
            { key: 'name', label: 'Nome', render: (c: any) => <div><p>{c.name}</p>{c.tradeName && <p className="text-xs text-muted">{c.tradeName}</p>}</div> },
            { key: 'document', label: 'Documento', render: (c: any) => c.document ?? '—' },
            { key: 'phone', label: 'Telefone' },
            { key: 'city', label: 'Cidade', render: (c: any) => (c.city ? `${c.city}/${c.state ?? ''}` : '—') },
            { key: 'creditLimit', label: 'Limite', align: 'right', render: (c: any) => brl(c.creditLimit) },
            { key: 'status', label: 'Situação', render: (c: any) => <StatusBadge status={c.status} /> },
          ]} />
        )}
        {list.data && <Pagination page={list.page} pageSize={list.pageSize} total={list.data.total} onPage={list.setPage} />}
      </Card>
      {form.open && <CustomerForm customer={form.customer} onClose={() => setForm({ open: false })} />}
      {detail && <CustomerDetail id={detail} onClose={() => setDetail(null)} onEdit={(c) => { setDetail(null); setForm({ open: true, customer: c }); }} />}
    </div>
  );
}

export default function CustomersPage() {
  return <Suspense><CustomersInner /></Suspense>;
}
