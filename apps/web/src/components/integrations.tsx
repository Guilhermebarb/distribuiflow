'use client';
import { useQuery } from '@tanstack/react-query';
import { Copy, CreditCard, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { Badge, Button, Card, ConfirmDialog, ErrorBox, Field, Input, Select, useToast } from './ui';

export function CopyField({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const toast = useToast();
  return (
    <Field label={label} hint={hint}>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button type="button" variant="secondary" onClick={() => { navigator.clipboard?.writeText(value); toast.success('Copiado'); }} aria-label={`Copiar ${label}`}><Copy className="h-4 w-4" /></Button>
      </div>
    </Field>
  );
}

/** Configurações › Integrações › Asaas. A chave é digitada aqui pelo responsável e nunca volta para a tela. */
export function AsaasCard() {
  const { data, refetch } = useQuery({ queryKey: ['asaas'], queryFn: () => api('/integrations/asaas') });
  const [env, setEnv] = useState<'SANDBOX' | 'PRODUCTION'>('SANDBOX');
  const [apiKey, setApiKey] = useState('');
  const [editing, setEditing] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const connect = useAction(() => api('/integrations/asaas', { method: 'PUT', body: { environment: env, apiKey } }), {
    success: 'Conta Asaas conectada', onSuccess: () => { setApiKey(''); setEditing(false); refetch(); },
  });
  const toggle = useAction((enabled: boolean) => api('/integrations/asaas', { method: 'PATCH', body: { enabled } }), { onSuccess: () => refetch() });
  const remove = useAction(() => api('/integrations/asaas', { method: 'DELETE' }), { success: 'Integração removida', onSuccess: () => { setConfirmOff(false); refetch(); } });
  if (!data) return null;

  const showForm = !data.connected || editing;
  return (
    <Card title={<span className="flex items-center gap-2"><CreditCard className="h-4 w-4" /> Asaas — Pix e boleto</span>}
      actions={data.connected ? (data.enabled ? <Badge tone={data.environment === 'PRODUCTION' ? 'green' : 'yellow'}>{data.environment === 'PRODUCTION' ? 'Produção' : 'Testes (sandbox)'}</Badge> : <Badge>Desativada</Badge>) : <Badge>Não conectada</Badge>}>
      <p className="mb-3 text-sm text-muted">
        Cobranças Pix no PDV com QR Code e boletos (com Pix) em contas a receber, com baixa automática quando o cliente paga. O dinheiro cai direto na conta Asaas <b>da sua empresa</b>; as tarifas são as do seu contrato com o Asaas.
      </p>
      {showForm && (
        <div className="space-y-3">
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Crie a conta em <a className="text-brand" href={env === 'SANDBOX' ? 'https://sandbox.asaas.com' : 'https://www.asaas.com'} target="_blank" rel="noreferrer">{env === 'SANDBOX' ? 'sandbox.asaas.com' : 'asaas.com'} <ExternalLink className="inline h-3 w-3" /></a> {env === 'SANDBOX' ? '(ambiente de testes, sem dinheiro real)' : 'e conclua a aprovação da conta'}.</li>
            <li>No Asaas, abra <b>Integrações › Chaves de API</b> e gere uma chave.</li>
            <li>Cole a chave abaixo. Ela fica cifrada no banco e não é exibida novamente.</li>
          </ol>
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Ambiente"><Select value={env} onChange={(e) => setEnv(e.target.value as any)}><option value="SANDBOX">Testes (sandbox)</option><option value="PRODUCTION">Produção (dinheiro real)</option></Select></Field>
            <Field label="Chave de API" hint={env === 'SANDBOX' ? 'Começa com $aact_hmlg_' : 'Começa com $aact_prod_'} className="md:col-span-2">
              <Input type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
            </Field>
          </div>
          <div className="flex gap-2">
            <Button loading={connect.isPending} disabled={apiKey.trim().length < 20} onClick={() => connect.mutate(undefined)}>Validar e conectar</Button>
            {editing && <Button variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>}
          </div>
          <ErrorBox error={connect.error} />
        </div>
      )}
      {data.connected && !editing && (
        <div className="space-y-3">
          <div className="rounded-lg border border-base p-3 text-sm">
            <p className="mb-2 font-medium">Falta 1 passo: cadastrar o webhook no Asaas</p>
            <p className="mb-3 text-muted">No Asaas, abra <b>Integrações › Webhooks › Adicionar</b>, ative o webhook de <b>Cobranças</b>, versão v3, envio <b>sequencial</b>, e preencha:</p>
            <div className="grid gap-3 md:grid-cols-2">
              <CopyField label="URL do webhook" value={data.webhookUrl} />
              <CopyField label="Token de autenticação" value={data.webhookToken ?? ''} hint="Exclusivo da sua empresa" />
            </div>
            <p className="mt-2 text-xs text-muted">Sem o webhook, as cobranças são criadas mas a baixa automática não acontece.</p>
          </div>
          {data.lastCheckAt && <p className="text-xs text-muted">Chave validada em {date(data.lastCheckAt, true)}.</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => { setEnv(data.environment); setEditing(true); }}>Trocar chave / ambiente</Button>
            <Button variant="secondary" loading={toggle.isPending} onClick={() => toggle.mutate(!data.enabled)}>{data.enabled ? 'Desativar' : 'Reativar'}</Button>
            <Button variant="ghost" onClick={() => setConfirmOff(true)}>Remover integração</Button>
          </div>
        </div>
      )}
      <ConfirmDialog open={confirmOff} danger title="Remover integração Asaas" confirmLabel="Remover" loading={remove.isPending} onClose={() => setConfirmOff(false)} onConfirm={() => remove.mutate(undefined)}
        message="A chave é apagada do DistribuiFlow. Cobranças já emitidas continuam no Asaas; revogue a chave lá também, se não for mais usá-la." />
    </Card>
  );
}

/** Financeiro › título a receber: boleto (com Pix) pelo Asaas da empresa, com baixa automática. */
export function ReceivableCharges({ receivableId, open, canManage, onChange }: { receivableId: string; open: boolean; canManage: boolean; onChange: () => void }) {
  const toast = useToast();
  const { data, refetch } = useQuery({ queryKey: ['receivable-charges', receivableId], queryFn: () => api(`/payments/receivables/${receivableId}/charges`), refetchInterval: (q) => ((q.state.data as any)?.charges?.some((c: any) => c.status === 'PENDING') ? 10_000 : false) });
  const after = () => { refetch(); onChange(); };
  const create = useAction(() => api(`/payments/receivables/${receivableId}/boleto`, { body: {} }), { success: 'Boleto gerado', onSuccess: after });
  const cancel = useAction((id: string) => api(`/payments/charges/${id}/cancel`, { body: {} }), { success: 'Cobrança cancelada', onSuccess: after });
  const confirm = useAction((id: string) => api(`/payments/charges/${id}/sandbox-confirm`, { body: {} }), { onSuccess: (r: any) => { toast.success(r.message); setTimeout(after, 3000); } });
  if (!data || (!data.connected && !data.charges.length)) return null;
  const pending = data.charges.find((c: any) => c.status === 'PENDING');
  return (
    <div className="mb-4 rounded-lg border border-base p-3 text-sm">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="font-semibold">Boleto / Pix (Asaas)</h3>
        {canManage && open && !pending && data.connected && <Button size="sm" loading={create.isPending} onClick={() => create.mutate(undefined)}>Gerar boleto com Pix</Button>}
      </div>
      <ErrorBox error={create.error} />
      {pending && (
        <div className="space-y-2">
          <p>Vencimento {date(pending.dueDate)} · {Number(pending.amount).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} · <Badge tone="yellow">Aguardando pagamento</Badge></p>
          {pending.boletoLine && <CopyField label="Linha digitável" value={pending.boletoLine} />}
          {pending.pixPayload && <CopyField label="Pix copia e cola" value={pending.pixPayload} />}
          <div className="flex flex-wrap gap-2">
            {pending.invoiceUrl && <a href={pending.invoiceUrl} target="_blank" rel="noreferrer"><Button size="sm" variant="secondary"><ExternalLink className="h-4 w-4" /> Fatura para o cliente</Button></a>}
            {pending.boletoUrl && <a href={pending.boletoUrl} target="_blank" rel="noreferrer"><Button size="sm" variant="secondary"><ExternalLink className="h-4 w-4" /> PDF do boleto</Button></a>}
            {canManage && <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(pending.id)}>Cancelar cobrança</Button>}
            {canManage && data.sandbox && <Button size="sm" variant="ghost" loading={confirm.isPending} onClick={() => confirm.mutate(pending.id)}>Simular pagamento (sandbox)</Button>}
          </div>
          <p className="text-xs text-muted">A baixa do título é feita automaticamente quando o Asaas avisar o pagamento.</p>
        </div>
      )}
      {data.charges.filter((c: any) => c.status !== 'PENDING').map((c: any) => (
        <p key={c.id} className="text-xs text-muted">{c.chargeId ?? '—'} · {Number(c.amount).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} · {({ CONFIRMED: 'Pago', CANCELLED: 'Cancelado', FAILED: 'Falhou', REFUNDED: 'Devolvido', EXPIRED: 'Expirado' } as Record<string, string>)[c.status] ?? c.status}</p>
      ))}
    </div>
  );
}

/** Painel da plataforma › token de revenda da Focus NFe (cadastro automático das empresas). */
export function FocusPlatformCard() {
  const { data, refetch } = useQuery({ queryKey: ['p-focus'], queryFn: () => api('/platform/settings/focus') });
  const [token, setToken] = useState('');
  const save = useAction(() => api('/platform/settings/focus', { method: 'PUT', body: { token } }), { success: 'Token da Focus salvo', onSuccess: () => { setToken(''); refetch(); } });
  const remove = useAction(() => api('/platform/settings/focus', { method: 'DELETE' }), { success: 'Token removido', onSuccess: () => refetch() });
  const [sim, setSim] = useState<any>(null);
  const simulate = useAction(() => api('/platform/settings/focus/simulate', { body: {} }), { onSuccess: (r: any) => setSim(r) });
  if (!data) return null;
  return (
    <Card title="Focus NFe — conta da plataforma" actions={data.configured ? <Badge tone="green">Cadastro automático ativo</Badge> : <Badge tone="yellow">Não configurado</Badge>}>
      <p className="mb-3 text-sm text-muted">
        Com o token da conta Focus do DistribuiFlow, cada distribuidora cadastra a própria empresa em <b>Configurações › Fiscal</b> enviando o certificado A1, sem contratar a Focus à parte. As empresas cadastradas entram na fatura da sua conta Focus.
        {data.configured && <> Empresas cadastradas pela plataforma: <b>{data.managedCompanies}</b>.</>}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={data.configured ? 'Trocar token' : 'Token da conta (Painel API › Tokens de acesso)'}><Input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} className="w-80" /></Field>
        <Button loading={save.isPending} disabled={token.trim().length < 10} onClick={() => save.mutate(undefined)}>Validar e salvar</Button>
        {data.configured && <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>Remover</Button>}
      </div>
      <ErrorBox error={save.error} />
      {data.configured && (
        <div className="mt-4 border-t border-base pt-3">
          <p className="mb-2 text-sm text-muted">Simulação: envia à Focus o cadastro de uma empresa <b>fictícia</b>, sem certificado, no modo de teste da Focus (<code>dry_run</code>), que valida sem gravar. Serve para conferir token, endereço e formato dos dados.</p>
          <Button variant="secondary" loading={simulate.isPending} onClick={() => { setSim(null); simulate.mutate(undefined); }}>Testar com a Focus (simulação)</Button>
          <ErrorBox error={simulate.error} />
          {sim && <SimulationResult r={sim} />}
        </div>
      )}
      {data.updatedAt && <p className="mt-2 text-xs text-muted">Atualizado em {date(data.updatedAt, true)}. O token fica cifrado e não é exibido.</p>}
    </Card>
  );
}

/** Painel da plataforma › liberação da integração (API) por empresa. */
export function ApiAccessPlatformCard() {
  const { data, refetch } = useQuery({ queryKey: ['p-api-access'], queryFn: () => api('/platform/api-access') });
  const set = useAction((v: { id: string; status: string }) => api(`/platform/api-access/${v.id}`, { method: 'PATCH', body: { status: v.status } }), { success: 'Atualizado', onSuccess: () => refetch() });
  const [block, setBlock] = useState<any>(null);
  if (!data) return null;
  const tone: Record<string, 'yellow' | 'green' | 'red'> = { REQUESTED: 'yellow', ENABLED: 'green', BLOCKED: 'red' };
  const label: Record<string, string> = { REQUESTED: 'Pedido', ENABLED: 'Liberada', BLOCKED: 'Bloqueada' };
  const pending = data.filter((t: any) => t.apiAccess === 'REQUESTED').length;
  return (
    <Card title="Liberação da integração (API)" actions={pending > 0 && <Badge tone="yellow">{pending} pedido(s)</Badge>}>
      <p className="mb-3 text-sm text-muted">As empresas pedem em Configurações › Conectar sistemas; você recebe um e-mail. Ao liberar, o proprietário é avisado e passa a criar as chaves. Bloquear para todas as chaves e avisos da empresa na hora.</p>
      {!data.length ? <p className="text-sm text-muted">Nenhum pedido até agora.</p> : (
        <div className="space-y-2">
          {data.map((t: any) => (
            <div key={t.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-base p-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium">{t.company?.tradeName || t.company?.legalName || t.name} <Badge tone={tone[t.apiAccess]}>{label[t.apiAccess]}</Badge></p>
                <p className="text-xs text-muted">{t.company?.document ?? ''} · {t.subscription?.plan?.name ?? 'sem plano'}{t.apiAccessRequestedAt ? ` · pedido em ${date(t.apiAccessRequestedAt, true)}` : ''}</p>
                {t.apiAccessNote && <p className="mt-1 text-xs">“{t.apiAccessNote}”</p>}
                {t.apiAccess === 'ENABLED' && <p className="mt-1 text-xs text-muted">{t.activeKeys} chave(s) ativa(s) · {t.activeWebhooks} aviso(s) ligado(s)</p>}
              </div>
              <div className="flex gap-1">
                {t.apiAccess !== 'ENABLED' && <Button size="sm" loading={set.isPending && set.variables?.id === t.id} onClick={() => set.mutate({ id: t.id, status: 'ENABLED' })}>Liberar</Button>}
                {t.apiAccess !== 'BLOCKED' && <Button size="sm" variant="ghost" onClick={() => setBlock(t)}>{t.apiAccess === 'REQUESTED' ? 'Recusar' : 'Bloquear'}</Button>}
              </div>
            </div>
          ))}
        </div>
      )}
      <ErrorBox error={set.error} />
      <ConfirmDialog open={!!block} title={`${block?.apiAccess === 'REQUESTED' ? 'Recusar' : 'Bloquear'} a integração de ${block?.company?.tradeName || block?.name}?`}
        message="As chaves e os avisos automáticos desta empresa param na hora. Dá para liberar de novo depois." confirmLabel="Confirmar" danger loading={set.isPending}
        onConfirm={() => { set.mutate({ id: block.id, status: 'BLOCKED' }); setBlock(null); }} onClose={() => setBlock(null)} />
    </Card>
  );
}

/** Painel da plataforma › token da Cosmos (base de produtos por código de barras para todas as empresas). */
export function CosmosPlatformCard() {
  const { data, refetch } = useQuery({ queryKey: ['p-cosmos'], queryFn: () => api('/platform/settings/cosmos') });
  const [token, setToken] = useState('');
  const save = useAction(() => api('/platform/settings/cosmos', { method: 'PUT', body: { token } }), { success: 'Token da Cosmos salvo', onSuccess: () => { setToken(''); refetch(); } });
  const remove = useAction(() => api('/platform/settings/cosmos', { method: 'DELETE' }), { success: 'Token removido', onSuccess: () => refetch() });
  if (!data) return null;
  return (
    <Card title="Cosmos — base de produtos por código de barras" actions={data.configured ? <Badge tone="green">Ativa</Badge> : <Badge tone="yellow">Usando só a base gratuita</Badge>}>
      <p className="mb-3 text-sm text-muted">
        No cadastro de produto, o cliente lê o código de barras e o sistema preenche descrição, marca, NCM, CEST, foto e embalagens.
        Sem token, usa a Open Food Facts (gratuita, sem NCM e com menos produtos brasileiros). Com o token da Cosmos, a busca fica bem mais completa.
        Cada código é consultado fora uma vez só e fica na memória da plataforma ({data.knownProducts} produtos conhecidos, {data.fromCosmos} vindos da Cosmos).
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={data.configured ? 'Trocar token' : 'Token da Cosmos (cosmos.bluesoft.com.br › API)'}><Input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} className="w-80" /></Field>
        <Button loading={save.isPending} disabled={token.trim().length < 10} onClick={() => save.mutate(undefined)}>Validar e salvar</Button>
        {data.configured && <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>Remover</Button>}
      </div>
      <ErrorBox error={save.error} />
      {data.updatedAt && <p className="mt-2 text-xs text-muted">Atualizado em {date(data.updatedAt, true)}. O token fica cifrado e não é exibido.</p>}
    </Card>
  );
}

/** Resultado de uma simulação de cadastro na Focus (dry_run). */
export function SimulationResult({ r }: { r: any }) {
  const tone = !r.reached ? 'border-danger/40 bg-danger/5' : r.ok ? 'border-success/40 bg-success/5' : 'border-warning/40 bg-warning/5';
  return (
    <div className={`mt-3 space-y-1 rounded-lg border p-3 text-sm ${tone}`}>
      <p className="font-medium">
        {!r.reached ? 'Não foi possível falar com a Focus.' : r.status === 401 ? 'A Focus recusou o token.' : r.ok ? 'A Focus aceitou os dados (simulação, nada foi gravado).' : `A Focus respondeu e apontou problemas (HTTP ${r.status}).`}
      </p>
      {r.reached && r.status !== 401 && <p className="text-xs text-muted">Comunicação OK: token aceito e endereço da API correto.</p>}
      {r.messages?.length > 0 && <ul className="list-disc pl-5">{r.messages.map((m: string, i: number) => <li key={i}>{m}</li>)}</ul>}
      {r.summary && <p className="text-xs text-muted">{[r.summary.nome, r.summary.cnpj, r.summary.municipio && `${r.summary.municipio}/${r.summary.uf}`, r.summary.certificadoValidoAte && `certificado até ${date(r.summary.certificadoValidoAte)}`].filter(Boolean).join(' · ')}</p>}
      {r.persisted && <p className="font-medium text-danger">Atenção: a Focus gravou a empresa de teste (código {String(r.persisted.id)}). Exclua-a em “Minhas Empresas” no painel da Focus.</p>}
    </div>
  );
}
