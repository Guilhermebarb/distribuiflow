'use client';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { applyCnpj, CepInput, CnpjInput } from '@/components/lookup-fields';
import { MfaManager } from '@/components/mfa';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, DataTable, ErrorBox, Field, Input, Pagination, Select, Spinner, Textarea, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { cn, date, maskCpfCnpj, maskPhone, parseDecimal } from '@/lib/format';
import { useAction } from '@/lib/hooks';

const SHORTCUTS: [string, string][] = [['search', 'Buscar produto'], ['customer', 'Pesquisar cliente'], ['discount', 'Desconto'], ['payments', 'Pagamentos'], ['history', 'Consultar venda'], ['finish', 'Finalizar venda']];
const DEFAULT_KEYS: Record<string, string> = { search: 'F2', customer: 'F4', discount: 'F6', payments: 'F8', history: 'F9', finish: 'F10' };
const FKEYS = ['F1', 'F2', 'F3', 'F4', 'F6', 'F7', 'F8', 'F9', 'F10', 'F12'];

function Company({ data }: { data: any }) {
  const can = usePerm();
  const fields = ['legalName', 'tradeName', 'document', 'stateRegistration', 'email', 'phone', 'street', 'number', 'district', 'city', 'state', 'zipCode', 'segment', 'timezone'];
  const [f, setF] = useState<any>(() => Object.fromEntries(fields.map((k) => [k, data.company?.[k] ?? ''])));
  const save = useAction(() => api('/settings/company', { method: 'PUT', body: { ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === '' ? null : v])), legalName: f.legalName, timezone: f.timezone || 'America/Sao_Paulo', document: f.document ? f.document.replace(/\D/g, '') : null } }), { success: 'Dados da empresa salvos', invalidate: ['settings', 'me'] });
  const set = (k: string, m?: (v: string) => string) => (e: any) => setF({ ...f, [k]: m ? m(e.target.value) : e.target.value });
  const ro = !can('settings.manage');
  return (
    <Card title="Cadastro empresarial">
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Razão social" className="md:col-span-2"><Input disabled={ro} value={f.legalName} onChange={set('legalName')} /></Field>
        <Field label="Nome fantasia"><Input disabled={ro} value={f.tradeName} onChange={set('tradeName')} /></Field>
        <Field label="CNPJ"><CnpjInput allowCpf={false} disabled={ro} value={f.document} onChange={(v) => setF({ ...f, document: v })} onData={(d, ow) => setF((cur: any) => applyCnpj(cur, d, ow, {
          legalName: (x) => x.legalName, tradeName: (x) => x.tradeName, email: (x) => x.email, phone: (x) => (x.phone ? maskPhone(x.phone) : null), street: (x) => x.address.street,
          number: (x) => x.address.number, district: (x) => x.address.district, city: (x) => x.address.city, state: (x) => x.address.state, zipCode: (x) => x.address.zipCode,
        }))} /></Field>
        <Field label="Inscrição estadual"><Input disabled={ro} value={f.stateRegistration} onChange={set('stateRegistration')} /></Field>
        <Field label="Segmento"><Input disabled={ro} value={f.segment} onChange={set('segment')} /></Field>
        <Field label="E-mail"><Input disabled={ro} value={f.email} onChange={set('email')} /></Field>
        <Field label="Telefone"><Input disabled={ro} value={f.phone} onChange={set('phone', maskPhone)} /></Field>
        <Field label="Fuso horário"><Select disabled={ro} value={f.timezone} onChange={set('timezone')}>{['America/Sao_Paulo', 'America/Manaus', 'America/Cuiaba', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Rio_Branco', 'America/Noronha'].map((t) => <option key={t}>{t}</option>)}</Select></Field>
        <Field label="Logradouro" className="md:col-span-2"><Input disabled={ro} value={f.street} onChange={set('street')} /></Field>
        <Field label="Número"><Input disabled={ro} value={f.number} onChange={set('number')} /></Field>
        <Field label="Bairro"><Input disabled={ro} value={f.district} onChange={set('district')} /></Field>
        <Field label="Cidade"><Input disabled={ro} value={f.city} onChange={set('city')} /></Field>
        <div className="grid grid-cols-2 gap-2"><Field label="UF"><Input disabled={ro} maxLength={2} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value.toUpperCase() })} /></Field><Field label="CEP"><CepInput disabled={ro} value={f.zipCode} onChange={(v) => setF({ ...f, zipCode: v })} onData={(c) => setF((cur: any) => ({ ...cur, zipCode: c.zipCode, street: c.street ?? cur.street, district: c.district ?? cur.district, city: c.city ?? cur.city, state: c.state ?? cur.state }))} /></Field></div>
      </div>
      {!ro && <Button className="mt-4" loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>}
    </Card>
  );
}

function Operation({ data }: { data: any }) {
  const can = usePerm();
  const s = data.settings;
  const [maxDiscount, setMaxDiscount] = useState(String(s.maxDiscountPercent));
  const [footer, setFooter] = useState(s.receiptFooter ?? '');
  const [pixManual, setPixManual] = useState(!!s.pixManualAllowed);
  const [negative, setNegative] = useState(!!s.allowNegativeStock);
  const [requireMfa, setRequireMfa] = useState(!!s.requireMfaForAdmins);
  const [keys, setKeys] = useState<Record<string, string>>({ ...DEFAULT_KEYS, ...(s.pdvShortcuts ?? {}) });
  const [link, setLink] = useState({ enabled: !!s.orderLinkEnabled, fee: String(s.orderLinkDeliveryFee ?? '0'), min: String(s.orderLinkMinValue ?? '0'), whatsapp: s.orderLinkWhatsapp ?? '', message: s.orderLinkMessage ?? '' });
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const storeUrl = `${origin}/loja/${data.storeSlug}`;
  const dup = new Set(Object.values(keys)).size !== Object.values(keys).length;
  const save = useAction(() => api('/settings', { method: 'PUT', body: { maxDiscountPercent: parseDecimal(maxDiscount), receiptFooter: footer || null, pixManualAllowed: pixManual, pdvShortcuts: keys, requireMfaForAdmins: requireMfa,
      orderLinkEnabled: link.enabled, orderLinkDeliveryFee: parseDecimal(link.fee) || '0', orderLinkMinValue: parseDecimal(link.min) || '0',
      orderLinkWhatsapp: link.whatsapp.replace(/\D/g, '') || null, orderLinkMessage: link.message || null, ...(can('stock.negative') ? { allowNegativeStock: negative } : {}) } }), { success: 'Configurações salvas', invalidate: ['settings'] });
  const ro = !can('settings.manage');
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Vendas e estoque">
        <div className="space-y-3">
          <Field label="Desconto máximo sem autorização (%)"><Input disabled={ro} inputMode="decimal" value={maxDiscount} onChange={(e) => setMaxDiscount(e.target.value)} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={ro} checked={pixManual} onChange={(e) => setPixManual(e.target.checked)} /> Permitir registro manual de Pix (sem confirmação do provedor)</label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" disabled={ro || !can('stock.negative')} checked={negative} onChange={(e) => setNegative(e.target.checked)} /> <span>Permitir estoque negativo <span className="block text-xs text-muted">Exceção: só vale para usuários com permissão "Autorizar estoque negativo" e cada ocorrência é auditada.</span></span></label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" disabled={ro} checked={requireMfa} onChange={(e) => setRequireMfa(e.target.checked)} /> <span>Exigir verificação em duas etapas (2FA) de proprietários e administradores <span className="block text-xs text-muted">Quem não tiver 2FA ativo é levado a configurar antes de usar o sistema. Ative primeiro na sua conta (aba Segurança).</span></span></label>
          <Field label="Rodapé do comprovante não fiscal"><Textarea disabled={ro} value={footer} onChange={(e) => setFooter(e.target.value)} /></Field>
        </div>
      </Card>
      <Card title="Atalhos do PDV">
        <div className="space-y-2">
          {SHORTCUTS.map(([k, label]) => (
            <div key={k} className="flex items-center justify-between gap-3 text-sm"><span>{label}</span>
              <Select disabled={ro} className="w-28" value={keys[k]} onChange={(e) => setKeys({ ...keys, [k]: e.target.value })}>{FKEYS.map((x) => <option key={x}>{x}</option>)}</Select></div>
          ))}
          <p className="text-xs text-muted">F5 (recarregar) e F11 (tela cheia) não são oferecidos para evitar conflito com o navegador. ESC sempre fecha diálogos.</p>
          {dup && <p className="text-xs text-danger">Há teclas repetidas.</p>}
        </div>
      </Card>
      <Card title="Link de pedidos (catálogo para clientes)" className="lg:col-span-2">
        <div className="grid gap-3 md:grid-cols-4">
          <label className="flex items-center gap-2 text-sm md:col-span-4"><input type="checkbox" disabled={ro} checked={link.enabled} onChange={(e) => setLink({ ...link, enabled: e.target.checked })} /> Ativar link público de pedidos</label>
          <Field label="Taxa de entrega (R$)"><Input disabled={ro} inputMode="decimal" value={link.fee} onChange={(e) => setLink({ ...link, fee: e.target.value })} /></Field>
          <Field label="Pedido mínimo (R$)"><Input disabled={ro} inputMode="decimal" value={link.min} onChange={(e) => setLink({ ...link, min: e.target.value })} /></Field>
          <Field label="WhatsApp da loja" hint="Cliente pode avisar a loja após pedir"><Input disabled={ro} inputMode="tel" value={maskPhone(link.whatsapp)} onChange={(e) => setLink({ ...link, whatsapp: e.target.value })} /></Field>
          <Field label="Mensagem no topo"><Input disabled={ro} value={link.message} placeholder="Ex.: Entregamos das 9h às 22h" onChange={(e) => setLink({ ...link, message: e.target.value })} /></Field>
        </div>
        {s.orderLinkEnabled && data.storeSlug && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 p-3 text-sm">
            <code className="break-all">{storeUrl}</code>
            <Button size="sm" variant="secondary" onClick={() => navigator.clipboard?.writeText(storeUrl)}>Copiar link</Button>
            <a href={storeUrl} target="_blank" rel="noreferrer"><Button size="sm" variant="ghost">Abrir</Button></a>
          </div>
        )}
        <p className="mt-2 text-xs text-muted">Compartilhe o link no WhatsApp, Instagram ou Google. O cliente vê apenas produtos com estoque disponível e preços de venda; os pedidos caem na Central de pedidos como “Link de pedidos”.</p>
      </Card>
      {!ro && <div><Button disabled={dup} loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar configurações</Button></div>}
    </div>
  );
}

function Fiscal() {
  const can = usePerm();
  const { data, error } = useQuery({ queryKey: ['fiscal-settings'], queryFn: () => api('/fiscal/settings'), enabled: can('fiscal.manage') });
  const [env, setEnv] = useState('');
  const [regime, setRegime] = useState('');
  useEffect(() => { if (data) { setEnv(data.environment); setRegime(data.taxRegime ?? ''); } }, [data]);
  const save = useAction(() => api('/fiscal/settings', { method: 'PUT', body: { environment: env, taxRegime: regime || null } }), { success: 'Configuração fiscal salva', invalidate: ['fiscal-settings'] });
  if (!can('fiscal.manage')) return <Card><p className="text-sm text-muted">Sem permissão para configurações fiscais.</p></Card>;
  if (!data) return <><ErrorBox error={error} /><Spinner /></>;
  return (
    <Card title="Fiscal (NF-e / NFC-e)">
      {data.providerIsTest && <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><b>Adaptador fiscal de TESTE ativo.</b> Documentos gerados são simulados, sem valor fiscal, e nunca marcam a venda como autorizada. Emissão em produção é bloqueada.</p>}
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Ambiente"><Select value={env} onChange={(e) => setEnv(e.target.value)}><option value="HOMOLOGACAO">Homologação</option><option value="PRODUCAO">Produção</option></Select></Field>
        <Field label="Regime tributário" hint="Definir com o contador"><Select value={regime} onChange={(e) => setRegime(e.target.value)}><option value="">—</option><option value="SIMPLES">Simples Nacional</option><option value="PRESUMIDO">Lucro Presumido</option><option value="REAL">Lucro Real</option></Select></Field>
        <Field label="Provedor"><Input disabled value={data.provider} /></Field>
      </div>
      <Button className="mt-3" loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>
      <h3 className="mb-1 mt-5 text-sm font-semibold">Requisitos para emissão real</h3>
      <ul className="list-disc pl-5 text-sm text-muted">{data.requirements.map((r: string) => <li key={r}>{r}</li>)}</ul>
    </Card>
  );
}

function Security() {
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api('/auth/sessions') });
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const change = useAction(() => api('/auth/change-password', { body: { currentPassword: cur, newPassword: next } }), { success: 'Senha alterada. Outras sessões foram encerradas.', invalidate: ['sessions'], onSuccess: () => { setCur(''); setNext(''); } });
  const revoke = useAction((id: string) => api(`/auth/sessions/${id}`, { method: 'DELETE' }), { success: 'Sessão encerrada', invalidate: ['sessions'] });
  const others = useAction(() => api('/auth/sessions/revoke-others', { body: {} }), { success: 'Demais sessões encerradas', invalidate: ['sessions'] });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="lg:col-span-2"><MfaManager /></div>
      <Card title="Alterar senha">
        <div className="space-y-3">
          <Field label="Senha atual"><Input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
          <Field label="Nova senha" hint="Mínimo 8 caracteres, com letras e números."><Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
          <Button loading={change.isPending} disabled={!cur || next.length < 8} onClick={() => change.mutate(undefined)}>Alterar senha</Button>
        </div>
      </Card>
      <Card title="Dispositivos e sessões" actions={<Button size="sm" variant="secondary" onClick={() => others.mutate(undefined)}>Encerrar as demais</Button>}>
        {sessions.isLoading ? <Spinner /> : <DataTable rows={sessions.data ?? []} columns={[
          { key: 'userAgent', label: 'Dispositivo', render: (s: any) => <span className="line-clamp-1 text-xs">{s.userAgent ?? '—'}</span> },
          { key: 'ip', label: 'IP' }, { key: 'lastSeenAt', label: 'Último acesso', render: (s: any) => date(s.lastSeenAt, true) },
          { key: 'a', label: '', align: 'right', render: (s: any) => (s.current ? <Badge tone="green">Esta sessão</Badge> : <Button size="sm" variant="ghost" onClick={() => revoke.mutate(s.id)}>Encerrar</Button>) },
        ]} />}
      </Card>
    </div>
  );
}

function Audit() {
  const [page, setPage] = useState(1);
  const { data, isLoading } = useQuery({ queryKey: ['audit', page], queryFn: () => api('/settings/audit', { query: { page } }) });
  return (
    <Card title="Auditoria">
      {isLoading ? <Spinner /> : <DataTable rows={data?.items ?? []} columns={[
        { key: 'createdAt', label: 'Data', render: (a: any) => date(a.createdAt, true) }, { key: 'userName', label: 'Usuário' },
        { key: 'action', label: 'Ação' }, { key: 'entity', label: 'Entidade' }, { key: 'ip', label: 'IP' },
        { key: 'data', label: 'Detalhes', render: (a: any) => <code className="line-clamp-2 max-w-md text-[10px]">{a.data ? JSON.stringify(a.data) : ''}</code> },
      ]} />}
      {data && <Pagination page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </Card>
  );
}

function SettingsInner() {
  const can = usePerm();
  const params = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') ?? 'empresa');
  const { data, isLoading } = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const tabs = [['empresa', 'Empresa'], ['operacao', 'Operação e PDV'], ['fiscal', 'Fiscal'], ['seguranca', 'Segurança'], ...(can('audit.view') ? [['auditoria', 'Auditoria']] : [])];
  return (
    <div>
      <PageHeader title="Configurações" />
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-base">
        {tabs.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={cn('whitespace-nowrap border-b-2 px-4 py-2 text-sm', tab === k ? 'border-brand font-medium text-brand' : 'border-transparent text-muted')}>{l}</button>)}
      </div>
      {isLoading || !data ? <Spinner /> : <>
        {tab === 'empresa' && <Company data={data} />}
        {tab === 'operacao' && <Operation data={data} />}
        {tab === 'fiscal' && <Fiscal />}
        {tab === 'seguranca' && <Security />}
        {tab === 'auditoria' && <Audit />}
      </>}
    </div>
  );
}

export default function SettingsPage() {
  return <Suspense><SettingsInner /></Suspense>;
}
