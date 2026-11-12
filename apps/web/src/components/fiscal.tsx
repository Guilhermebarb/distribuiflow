'use client';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, FileText, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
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
  return (
    <div className="space-y-4">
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
