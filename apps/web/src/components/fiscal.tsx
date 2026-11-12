'use client';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, FileText, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { SimulationResult } from './integrations';
import { Badge, Button, Card, ConfirmDialog, ErrorBox, Field, Input, Select, Spinner } from './ui';

const STATUS: Record<string, [string, 'green' | 'yellow' | 'red' | 'gray']> = {
  AUTHORIZED: ['Autorizada', 'green'], PENDING: ['Processando', 'yellow'], REJECTED: ['Rejeitada', 'red'], CANCELLED: ['Cancelada', 'gray'],
};
const EMPTY_RULES = { naturezaOperacao: '', cfopNfce: '', cfopNfe: '', icmsOrigem: '', icmsSituacaoTributaria: '', pisSituacaoTributaria: '', cofinsSituacaoTributaria: '' };

/** Configurações › Fiscal: conexão da Focus NFe da empresa + parametrização definida pelo contador. */
export function FiscalSettingsCard() {
  const { data, error, refetch } = useQuery({ queryKey: ['fiscal-settings'], queryFn: () => api('/fiscal/settings') });
  const [env, setEnv] = useState<'SANDBOX' | 'PRODUCTION'>('SANDBOX');
  const [token, setToken] = useState('');
  const [editing, setEditing] = useState(false);
  const [off, setOff] = useState(false);
  const [rules, setRules] = useState<Record<string, string> | null>(null);
  const [regime, setRegime] = useState('');
  useEffect(() => {
    if (data && !rules) { setRules({ ...EMPTY_RULES, ...data.rules }); setRegime(data.taxRegime ?? ''); }
  }, [data, rules]);
  const connect = useAction(() => api('/fiscal/focus', { method: 'PUT', body: { environment: env, token } }), { success: 'Focus NFe conectada', onSuccess: () => { setToken(''); setEditing(false); refetch(); } });
  const remove = useAction(() => api('/fiscal/focus', { method: 'DELETE' }), { success: 'Focus NFe desconectada', onSuccess: () => { setOff(false); refetch(); } });
  const save = useAction(() => api('/fiscal/settings', { method: 'PUT', body: { taxRegime: regime || null, rules } }), { success: 'Parametrização fiscal salva', onSuccess: () => refetch() });
  if (!data || !rules) return <><ErrorBox error={error} /><Spinner /></>;
  const f = data.focus;
  const set = (k: string) => (e: { target: { value: string } }) => setRules({ ...rules, [k]: e.target.value });
  const manualCard = (
      <Card title={<span className="flex items-center gap-2"><FileText className="h-4 w-4" /> Focus NFe — emissão de NFC-e e NF-e</span>}
        actions={f.connected ? <Badge tone={f.environment === 'PRODUCTION' ? 'green' : 'yellow'}>{f.environment === 'PRODUCTION' ? 'Produção' : 'Homologação'}</Badge> : <Badge>Não conectada</Badge>}>
        {!f.connected && <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Sem provedor conectado, o sistema usa um <b>adaptador de teste</b> (documentos simulados, sem valor fiscal, bloqueados em produção).</p>}
        {(!f.connected || editing) ? (
          <div className="space-y-3">
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              <li>Contrate a <a className="text-brand" href="https://focusnfe.com.br" target="_blank" rel="noreferrer">Focus NFe <ExternalLink className="inline h-3 w-3" /></a> e cadastre a empresa (CNPJ, inscrição estadual, certificado A1 e, para NFC-e, o CSC/ID Token de cada ambiente).</li>
              <li>No painel da Focus, copie o <b>token da empresa</b> do ambiente desejado (homologação e produção têm tokens diferentes).</li>
              <li>Cole abaixo. O token fica cifrado e não é exibido novamente.</li>
            </ol>
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Ambiente"><Select value={env} onChange={(e) => setEnv(e.target.value as 'SANDBOX' | 'PRODUCTION')}><option value="SANDBOX">Homologação (sem valor fiscal)</option><option value="PRODUCTION">Produção (notas reais)</option></Select></Field>
              <Field label="Token da empresa" className="md:col-span-2"><Input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} /></Field>
            </div>
            <div className="flex gap-2">
              <Button loading={connect.isPending} disabled={token.trim().length < 10} onClick={() => connect.mutate(undefined)}>Validar e conectar</Button>
              {editing && <Button variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>}
            </div>
            <ErrorBox error={connect.error} />
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <p>Conectada{f.lastCheckAt ? ` · token validado em ${date(f.lastCheckAt, true)}` : ''}. {f.environment === 'PRODUCTION' ? 'As notas emitidas têm valor fiscal.' : 'Notas de homologação não têm valor fiscal e não mudam a situação fiscal das vendas.'}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => { setEnv(f.environment); setEditing(true); }}>Trocar token / ambiente</Button>
              <Button variant="ghost" onClick={() => setOff(true)}>Desconectar</Button>
            </div>
          </div>
        )}
      </Card>
  );
  return (
    <div className="space-y-4">
      {(data.autoRegistration || f.managed) && <FocusAutoCard data={data} onDone={refetch} />}
      {!f.managed && (data.autoRegistration
        ? <details className="rounded-xl border border-base bg-surface p-4"><summary className="cursor-pointer text-sm font-medium">Já tenho minha própria conta na Focus NFe (conectar com token)</summary><div className="mt-3">{manualCard}</div></details>
        : manualCard)}

      <Card title="Parametrização tributária (preencher com o contador)">
        <p className="mb-3 text-sm text-muted">O DistribuiFlow não define tributação. Estes códigos valem para todos os itens das notas; sem eles a emissão é bloqueada. Casos com regras diferentes por produto (substituição tributária, monofásicos etc.) devem ser avaliados com o contador antes de emitir.</p>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Regime tributário"><Select value={regime} onChange={(e) => setRegime(e.target.value)}><option value="">—</option><option value="SIMPLES">Simples Nacional</option><option value="PRESUMIDO">Lucro Presumido</option><option value="REAL">Lucro Real</option></Select></Field>
          <Field label="Natureza da operação" className="md:col-span-2"><Input value={rules.naturezaOperacao} onChange={set('naturezaOperacao')} placeholder="Texto definido pelo contador" /></Field>
          <Field label="CFOP — NFC-e" hint="4 dígitos"><Input inputMode="numeric" maxLength={4} value={rules.cfopNfce} onChange={set('cfopNfce')} /></Field>
          <Field label="CFOP — NF-e" hint="4 dígitos"><Input inputMode="numeric" maxLength={4} value={rules.cfopNfe} onChange={set('cfopNfe')} /></Field>
          <Field label="Origem da mercadoria" hint="0 a 8"><Input inputMode="numeric" maxLength={1} value={rules.icmsOrigem} onChange={set('icmsOrigem')} /></Field>
          <Field label="ICMS — CST ou CSOSN" hint="CST 2 dígitos / CSOSN 3 dígitos"><Input inputMode="numeric" maxLength={3} value={rules.icmsSituacaoTributaria} onChange={set('icmsSituacaoTributaria')} /></Field>
          <Field label="PIS — CST" hint="Opcional, 2 dígitos"><Input inputMode="numeric" maxLength={2} value={rules.pisSituacaoTributaria} onChange={set('pisSituacaoTributaria')} /></Field>
          <Field label="COFINS — CST" hint="Opcional, 2 dígitos"><Input inputMode="numeric" maxLength={2} value={rules.cofinsSituacaoTributaria} onChange={set('cofinsSituacaoTributaria')} /></Field>
        </div>
        <Button className="mt-3" loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar parametrização</Button>
        <ErrorBox error={save.error} />
        {data.missing.NFCE.length > 0 && <p className="mt-2 text-xs text-warning">Falta para NFC-e: {data.missing.NFCE.join(', ')}.</p>}
        <h3 className="mb-1 mt-5 text-sm font-semibold">Requisitos para emissão real</h3>
        <ul className="list-disc pl-5 text-sm text-muted">{data.requirements.map((r: string) => <li key={r}>{r}</li>)}</ul>
      </Card>
      <ConfirmDialog open={off} danger title="Desconectar Focus NFe" confirmLabel="Desconectar" loading={remove.isPending} onClose={() => setOff(false)} onConfirm={() => remove.mutate(undefined)}
        message="O token é apagado do DistribuiFlow. Notas já emitidas continuam na Focus e na SEFAZ." />
    </div>
  );
}

/** Documentos fiscais de uma venda (status, DANFE/XML, consulta e cancelamento). */
export function SaleFiscalDocs({ saleId, canManage, onChange }: { saleId: string; canManage: boolean; onChange: () => void }) {
  const { data, refetch } = useQuery({ queryKey: ['fiscal-docs', saleId], queryFn: () => api('/fiscal/documents', { query: { saleId } }), enabled: canManage });
  const [cancelId, setCancelId] = useState<string | null>(null);
  const after = () => { refetch(); onChange(); };
  const refresh = useAction((id: string) => api(`/fiscal/documents/${id}/refresh`, { body: {} }), { onSuccess: after });
  const cancel = useAction((reason: string) => api(`/fiscal/documents/${cancelId}/cancel`, { body: { reason } }), { success: 'Cancelamento processado', onSuccess: () => { setCancelId(null); after(); } });
  if (!canManage || !data?.length) return null;
  return (
    <div className="mb-3">
      <h3 className="mb-2 text-sm font-semibold">Documentos fiscais</h3>
      <div className="space-y-2">
        {data.map((d: any) => {
          const [label, tone] = STATUS[d.status] ?? [d.status, 'gray'];
          return (
            <div key={d.id} className="rounded-lg border border-base p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <b>{d.type === 'NFCE' ? 'NFC-e' : 'NF-e'}{d.number ? ` nº ${d.number}` : ''}</b>
                <Badge tone={tone}>{label}</Badge>
                {d.isTest && <Badge tone="yellow">{d.provider === 'test' ? 'Simulação' : 'Homologação'} — sem valor fiscal</Badge>}
                <span className="text-xs text-muted">{date(d.createdAt, true)}</span>
                <span className="ml-auto flex gap-1">
                  {d.danfeUrl && <a href={d.danfeUrl} target="_blank" rel="noreferrer"><Button size="sm" variant="ghost"><ExternalLink className="h-4 w-4" /> DANFE</Button></a>}
                  {d.xmlUrl && <a href={d.xmlUrl} target="_blank" rel="noreferrer"><Button size="sm" variant="ghost">XML</Button></a>}
                  {d.provider !== 'test' && d.status === 'PENDING' && <Button size="sm" variant="ghost" loading={refresh.isPending} onClick={() => refresh.mutate(d.id)}><RefreshCw className="h-4 w-4" /> Consultar</Button>}
                  {d.status === 'AUTHORIZED' && <Button size="sm" variant="ghost" onClick={() => setCancelId(d.id)}>Cancelar</Button>}
                </span>
              </div>
              {d.lastMessage && <p className="mt-1 text-xs text-muted">{d.lastMessage}</p>}
              {d.accessKey && <p className="mt-1 break-all font-mono text-xs text-muted">Chave {d.accessKey}</p>}
            </div>
          );
        })}
      </div>
      <ConfirmDialog open={!!cancelId} danger requireReason title="Cancelar documento fiscal" confirmLabel="Cancelar documento" loading={cancel.isPending} onClose={() => setCancelId(null)} onConfirm={(r) => cancel.mutate(r)}
        message="Justificativa de 15 a 255 caracteres. Prazos: NFC-e até 30 minutos e NF-e até 24 horas após a autorização (regra geral; confirme a do seu estado)." />
    </div>
  );
}

const REGIMES = [['1', 'Simples Nacional'], ['2', 'Simples Nacional — excesso de sublimite'], ['3', 'Regime normal (Lucro Presumido/Real)'], ['4', 'MEI']];

function readBase64(file: File): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => fail(new Error('Não foi possível ler o arquivo'));
    r.readAsDataURL(file);
  });
}

/**
 * Cadastro automático na Focus NFe pela conta do DistribuiFlow: a distribuidora envia o certificado A1,
 * que segue direto para a Focus (não fica gravado aqui), e a emissão já fica conectada.
 */
function FocusAutoCard({ data, onDone }: { data: any; onDone: () => void }) {
  const f = data.focus;
  const [open, setOpen] = useState(!f.managed);
  const [file, setFile] = useState<File | null>(null);
  const [form, setForm] = useState({
    stateRegistration: data.companyStateRegistration ?? '', municipalRegistration: '', regimeTributario: '1',
    habilitaNfe: f.habilitaNfe ?? true, habilitaNfce: f.habilitaNfce ?? true,
    cscHomologacao: '', idTokenHomologacao: '', cscProducao: '', idTokenProducao: '', certificatePassword: '', environment: f.environment ?? 'SANDBOX',
  });
  const set = (k: string) => (e: any) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const send = useAction(async () => {
    const certificateBase64 = file ? await readBase64(file) : undefined;
    const clean = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ''));
    return api('/fiscal/focus/company', { body: { ...clean, regimeTributario: Number(form.regimeTributario), certificateBase64, ...(file ? {} : { certificatePassword: undefined }) } });
  }, {
    onSuccess: (r: any) => { setFile(null); setForm((x) => ({ ...x, certificatePassword: '' })); setOpen(false); onDone(); },
    success: 'Empresa cadastrada na Focus NFe',
  });
  const [sim, setSim] = useState<any>(null);
  const simulate = useAction(async () => {
    const certificateBase64 = file ? await readBase64(file) : undefined;
    const clean = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ''));
    return api('/fiscal/focus/company/simulate', { body: { ...clean, regimeTributario: Number(form.regimeTributario), certificateBase64, ...(file ? {} : { certificatePassword: undefined }) } });
  }, { onSuccess: (r: any) => setSim(r) });
  const switchEnv = useAction((environment: string) => api('/fiscal/focus/environment', { method: 'PATCH', body: { environment } }), { success: 'Ambiente alterado', onSuccess: onDone });
  const validUntil = f.certificadoValidoAte ? new Date(f.certificadoValidoAte) : null;
  const expiring = validUntil && validUntil.getTime() - Date.now() < 30 * 86400_000;
  return (
    <Card title={<span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4" /> Emissão de notas — cadastro automático</span>}
      actions={f.managed ? (f.connected ? <Badge tone={f.environment === 'PRODUCTION' ? 'green' : 'yellow'}>{f.environment === 'PRODUCTION' ? 'Produção' : 'Homologação'}</Badge> : <Badge>Desativada</Badge>) : <Badge>Não cadastrada</Badge>}>
      {f.managed && (
        <div className="mb-3 space-y-2 text-sm">
          <p>Empresa cadastrada na Focus NFe (código {f.companyId}). {f.connected ? (f.environment === 'PRODUCTION' ? 'Emitindo notas com valor fiscal.' : 'Emitindo em homologação (testes, sem valor fiscal).') : 'Emissão desativada.'}</p>
          {validUntil && <p className={expiring ? 'text-danger' : 'text-muted'}>Certificado A1 válido até {date(f.certificadoValidoAte)}.{expiring ? ' Renove e envie o novo certificado.' : ''}</p>}
          {f.lastError && <p className="text-warning">{f.lastError}</p>}
          <div className="flex flex-wrap gap-2">
            {f.environment !== 'PRODUCTION' || !f.connected
              ? <Button size="sm" variant="secondary" disabled={!f.tokens?.producao} loading={switchEnv.isPending} onClick={() => switchEnv.mutate('PRODUCTION')}>Usar produção</Button>
              : null}
            {f.environment !== 'SANDBOX' || !f.connected
              ? <Button size="sm" variant="secondary" disabled={!f.tokens?.homologacao} loading={switchEnv.isPending} onClick={() => switchEnv.mutate('SANDBOX')}>Usar homologação</Button>
              : null}
            <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>{open ? 'Fechar' : 'Atualizar dados / enviar novo certificado'}</Button>
          </div>
          <ErrorBox error={switchEnv.error} />
        </div>
      )}
      {open && (
        <div className="space-y-3">
          {!f.managed && <p className="text-sm text-muted">Sem contratar nada à parte: o DistribuiFlow cadastra a sua empresa no emissor fiscal (Focus NFe). Antes, confira razão social, CNPJ e endereço em <b>Configurações › Empresa</b>.</p>}
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Inscrição estadual"><Input inputMode="numeric" value={form.stateRegistration} onChange={set('stateRegistration')} /></Field>
            <Field label="Inscrição municipal" hint="Opcional"><Input inputMode="numeric" value={form.municipalRegistration} onChange={set('municipalRegistration')} /></Field>
            <Field label="Regime tributário"><Select value={form.regimeTributario} onChange={set('regimeTributario')}>{REGIMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.habilitaNfce} onChange={set('habilitaNfce')} /> NFC-e (venda no balcão)</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.habilitaNfe} onChange={set('habilitaNfe')} /> NF-e (venda para empresas)</label>
          </div>
          {form.habilitaNfce && (
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="CSC homologação" hint="Gerado no site da SEFAZ"><Input value={form.cscHomologacao} onChange={set('cscHomologacao')} autoComplete="off" /></Field>
              <Field label="ID do token (homolog.)"><Input inputMode="numeric" value={form.idTokenHomologacao} onChange={set('idTokenHomologacao')} placeholder="000001" /></Field>
              <Field label="CSC produção" hint="Pode enviar depois"><Input value={form.cscProducao} onChange={set('cscProducao')} autoComplete="off" /></Field>
              <Field label="ID do token (produção)"><Input inputMode="numeric" value={form.idTokenProducao} onChange={set('idTokenProducao')} /></Field>
            </div>
          )}
          <div className="grid gap-3 md:grid-cols-3">
            <Field label={f.managed ? 'Novo certificado A1 (opcional)' : 'Certificado digital A1'} hint="Arquivo .pfx ou .p12">
              <label className="flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-base px-3 text-sm">
                <Upload className="h-4 w-4" /> <span className="truncate">{file ? file.name : 'Escolher arquivo…'}</span>
                <input type="file" accept=".pfx,.p12,application/x-pkcs12" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </label>
            </Field>
            <Field label="Senha do certificado"><Input type="password" autoComplete="new-password" value={form.certificatePassword} onChange={set('certificatePassword')} disabled={!file} /></Field>
            <Field label="Emitir em"><Select value={form.environment} onChange={set('environment')}><option value="SANDBOX">Homologação (testes)</option><option value="PRODUCTION">Produção (notas reais)</option></Select></Field>
          </div>
          <p className="text-xs text-muted">O certificado e a senha vão direto para a Focus NFe pela conexão segura e não ficam gravados no DistribuiFlow. Comece em homologação e só passe para produção depois de testar com o contador.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={simulate.isPending} disabled={!!file && !form.certificatePassword} onClick={() => { setSim(null); simulate.mutate(undefined); }}>Simular (não grava nada)</Button>
            <Button loading={send.isPending} disabled={!f.managed && (!file || !form.certificatePassword)} onClick={() => send.mutate(undefined)}>{f.managed ? 'Atualizar cadastro' : 'Cadastrar empresa e conectar'}</Button>
          </div>
          <ErrorBox error={simulate.error} />
          {sim && <SimulationResult r={sim} />}
          <ErrorBox error={send.error} />
        </div>
      )}
    </Card>
  );
}
