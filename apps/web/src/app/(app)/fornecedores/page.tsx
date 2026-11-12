'use client';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { applyCnpj, CnpjInput, CnpjResult } from '@/components/lookup-fields';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, DataTable, Empty, Field, Input, Modal, PageHeader, Pagination, Spinner, StatusBadge, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { brl, date, maskCpfCnpj, maskPhone } from '@/lib/format';
import { useAction, useList } from '@/lib/hooks';

const SUPPLIER_MAP: Record<string, (d: CnpjResult) => string | null> = {
  name: (d) => d.legalName, tradeName: (d) => d.tradeName, phone: (d) => (d.phone ? maskPhone(d.phone) : null), email: (d) => d.email, city: (d) => d.address.city, state: (d) => d.address.state,
};
const blank = { name: '', tradeName: '', document: '', stateRegistration: '', contactName: '', phone: '', email: '', city: '', state: '', notes: '', active: true };

function SupplierForm({ supplier, onClose }: { supplier?: any; onClose: () => void }) {
  const [f, setF] = useState<any>(() => (supplier ? { ...blank, ...Object.fromEntries(Object.entries(supplier).filter(([k]) => k in blank).map(([k, v]) => [k, v ?? ''])) } : blank));
  const set = (k: string, mask?: (v: string) => string) => (e: any) => setF({ ...f, [k]: mask ? mask(e.target.value) : e.target.value });
  const save = useAction(() => {
    const body: any = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === '' ? null : v]));
    body.name = f.name;
    body.document = f.document ? String(f.document).replace(/\D/g, '') : '';
    return supplier ? api(`/suppliers/${supplier.id}`, { method: 'PATCH', body }) : api('/suppliers', { body });
  }, { success: 'Fornecedor salvo', invalidate: ['/suppliers', 'suppliers-all'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={supplier ? 'Editar fornecedor' : 'Novo fornecedor'} size="lg" footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button></>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Razão social *"><Input value={f.name} onChange={set('name')} /></Field>
        <Field label="Nome fantasia"><Input value={f.tradeName} onChange={set('tradeName')} /></Field>
        <Field label="CNPJ / CPF" hint="Digite o CNPJ para preencher os dados da Receita"><CnpjInput value={f.document} onChange={(v) => setF({ ...f, document: v })} onData={(d, ow) => setF((cur: any) => applyCnpj(cur, d, ow, SUPPLIER_MAP))} /></Field>
        <Field label="Inscrição estadual"><Input value={f.stateRegistration} onChange={set('stateRegistration')} /></Field>
        <Field label="Contato"><Input value={f.contactName} onChange={set('contactName')} /></Field>
        <Field label="Telefone"><Input value={f.phone} onChange={set('phone', maskPhone)} /></Field>
        <Field label="E-mail"><Input type="email" value={f.email} onChange={set('email')} /></Field>
        <div className="grid grid-cols-3 gap-2"><Field label="Cidade" className="col-span-2"><Input value={f.city} onChange={set('city')} /></Field><Field label="UF"><Input maxLength={2} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value.toUpperCase() })} /></Field></div>
        <Field label="Observações" className="md:col-span-2"><Textarea value={f.notes} onChange={set('notes')} /></Field>
        {supplier && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Ativo</label>}
      </div>
    </Modal>
  );
}

function SupplierDetail({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (s: any) => void }) {
  const can = usePerm();
  const { data } = useQuery({ queryKey: ['/suppliers', id], queryFn: () => api(`/suppliers/${id}`) });
  return (
    <Modal open onClose={onClose} title={data?.name ?? 'Fornecedor'} size="lg" footer={can('suppliers.manage') && data && <Button onClick={() => onEdit(data)}>Editar</Button>}>
      {!data ? <Spinner /> : (
        <div className="space-y-4">
          <p className="text-sm text-muted">{data.document ? maskCpfCnpj(data.document) : 'Sem documento'} · {data.phone ?? ''} · {data.email ?? ''}</p>
          <div><h3 className="mb-2 text-sm font-semibold">Histórico de compras</h3>
            <DataTable rows={data.purchaseOrders} empty={<p className="text-sm text-muted">Nenhum pedido.</p>} columns={[
              { key: 'number', label: 'Pedido', render: (p: any) => `#${p.number}` }, { key: 'createdAt', label: 'Data', render: (p: any) => date(p.createdAt) },
              { key: 'itemsTotal', label: 'Total', align: 'right', render: (p: any) => brl(p.itemsTotal) }, { key: 'status', label: 'Situação', render: (p: any) => <StatusBadge status={p.status} /> },
            ]} /></div>
          <div><h3 className="mb-2 text-sm font-semibold">Contas a pagar em aberto</h3>
            <DataTable rows={data.payables} empty={<p className="text-sm text-muted">Nada em aberto.</p>} columns={[
              { key: 'dueDate', label: 'Vencimento', render: (p: any) => date(p.dueDate) }, { key: 'description', label: 'Descrição' },
              { key: 'open', label: 'Em aberto', align: 'right', render: (p: any) => brl(Number(p.amount) - Number(p.paidAmount)) },
            ]} /></div>
        </div>
      )}
    </Modal>
  );
}

export default function SuppliersPage() {
  const can = usePerm();
  const list = useList('/suppliers');
  const [form, setForm] = useState<{ open: boolean; supplier?: any }>({ open: false });
  const [detail, setDetail] = useState<string | null>(null);
  return (
    <div>
      <PageHeader title="Fornecedores" actions={can('suppliers.manage') && <Button onClick={() => setForm({ open: true })}><Plus className="h-4 w-4" /> Novo fornecedor</Button>} />
      <Card>
        <Input className="mb-3 max-w-sm" placeholder="Buscar por nome ou CNPJ" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        {list.isLoading ? <Spinner /> : (
          <DataTable rows={list.data?.items ?? []} onRowClick={(r) => setDetail(r.id)} empty={<Empty title="Nenhum fornecedor cadastrado" />} columns={[
            { key: 'name', label: 'Nome' }, { key: 'document', label: 'CNPJ', render: (s: any) => (s.document ? maskCpfCnpj(s.document) : '—') },
            { key: 'contactName', label: 'Contato' }, { key: 'phone', label: 'Telefone' }, { key: 'city', label: 'Cidade', render: (s: any) => (s.city ? `${s.city}/${s.state ?? ''}` : '—') },
            { key: 'active', label: 'Status', render: (s: any) => (s.active ? <Badge tone="green">Ativo</Badge> : <Badge>Inativo</Badge>) },
          ]} />
        )}
        {list.data && <Pagination page={list.page} pageSize={list.pageSize} total={list.data.total} onPage={list.setPage} />}
      </Card>
      {form.open && <SupplierForm supplier={form.supplier} onClose={() => setForm({ open: false })} />}
      {detail && <SupplierDetail id={detail} onClose={() => setDetail(null)} onEdit={(s) => { setDetail(null); setForm({ open: true, supplier: s }); }} />}
    </div>
  );
}
