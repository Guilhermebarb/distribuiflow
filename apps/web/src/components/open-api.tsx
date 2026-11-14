'use client';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, KeyRound, Plug, Plus, Send } from 'lucide-react';
import { useState } from 'react';
import { API_KEY_SCOPES, PERMISSIONS, WEBHOOK_EVENTS } from '@distribuiflow/shared';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { CopyField } from './integrations';
import { useMe, usePerm, usePlanFeature } from './providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, ErrorBox, Field, Input, Modal, Spinner, Textarea } from './ui';

/** Instruções técnicas ficam numa página pública, para o dono mandar o link ao programador. */
export const DEV_DOCS_URL = 'https://distribuiflow.tech/desenvolvedores';

function Checks<T extends string>({ options, value, onChange }: { options: [T, string][]; value: T[]; onChange: (v: T[]) => void }) {
  return (
    <div className="grid gap-1 sm:grid-cols-2">
      {options.map(([k, l]) => (
        <label key={k} className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={value.includes(k)} onChange={(e) => onChange(e.target.checked ? [...value, k] : value.filter((x) => x !== k))} />
          <span>{l}</span>
        </label>
      ))}
    </div>
  );
}

function ShownOnce({ label, value, onClose }: { label: string; value: string; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} title={label} footer={<Button onClick={onClose}>Já copiei e entreguei</Button>}>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        Copie agora e entregue ao programador. Por segurança, <b>ela não aparece de novo</b>. Se perder, é só criar outra.
      </p>
      <CopyField label={label} value={value} />
    </Modal>
  );
}

function Intro() {
  return (
    <Card>
      <div className="flex gap-3">
        <Plug className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
        <div className="space-y-2 text-sm">
          <p className="font-medium">Ligue o DistribuiFlow à sua loja virtual, a outro sistema ou a uma planilha</p>
          <p className="text-muted">Você só precisa disto se um programador (ou a empresa da sua loja virtual) for fazer essa ligação. O passo a passo é:</p>
          <ol className="list-decimal space-y-1 pl-5 text-muted">
            <li>O proprietário pede a <b>liberação</b> (nossa equipe confirma com você).</li>
            <li>Depois de liberado, o proprietário cria uma <b>chave de acesso</b> e entrega ao programador.</li>
            <li>Se ele pedir, cadastre o endereço para os <b>avisos automáticos</b>.</li>
            <li>Mande para ele o link das instruções técnicas.</li>
          </ol>
          <div className="flex flex-wrap gap-2 pt-1">
            <a href={DEV_DOCS_URL} target="_blank" rel="noreferrer"><Button size="sm" variant="secondary"><ExternalLink className="h-4 w-4" /> Instruções para o programador</Button></a>
          </div>
        </div>
      </div>
    </Card>
  );
}

function AccessKeys({ owner }: { owner: boolean }) {
  const can = usePerm();
  const { data, refetch, isLoading } = useQuery({ queryKey: ['api-keys'], queryFn: () => api('/api-keys') });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['products.view', 'stock.view']);
  const [token, setToken] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<any>(null);
  const create = useAction(() => api('/api-keys', { body: { name, scopes } }), { onSuccess: (r: any) => { setOpen(false); setName(''); setToken(r.token); refetch(); } });
  const del = useAction((id: string) => api(`/api-keys/${id}`, { method: 'DELETE' }), { success: 'Chave cancelada', onSuccess: () => { setRevoke(null); refetch(); } });
  const options = API_KEY_SCOPES.filter((s) => can(s)).map((s) => [s, PERMISSIONS[s]] as [string, string]);
  const active = (data ?? []).filter((k: any) => !k.revokedAt);
  return (
    <Card title="Chaves de acesso" actions={owner && <Button size="sm" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Nova chave</Button>}>
      <p className="mb-3 text-sm text-muted">Cada sistema ligado recebe a própria chave, só com o que ele precisa fazer. Usuários, configurações, caixa e notas fiscais continuam só aqui no sistema.{!owner && ' Só o proprietário cria chaves; você pode cancelar uma chave se precisar.'}</p>
      {isLoading ? <Spinner /> : !active.length ? <Empty title="Nenhuma chave ativa" description="Crie uma quando for ligar outro sistema." /> : (
        <DataTable rows={active} columns={[
          { key: 'name', label: 'Para quem', render: (k: any) => k.name },
          { key: 'scopes', label: 'Pode', render: (k: any) => <span className="text-xs">{k.scopes.map((s: string) => (PERMISSIONS as any)[s] ?? s).join(' · ')}</span> },
          { key: 'lastUsedAt', label: 'Usada pela última vez', render: (k: any) => (k.lastUsedAt ? date(k.lastUsedAt, true) : 'ainda não usada') },
          { key: 'actions', label: '', align: 'right', render: (k: any) => <Button size="sm" variant="ghost" onClick={() => setRevoke(k)}>Cancelar chave</Button> },
        ]} />
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Nova chave de acesso" size="lg"
        footer={<Button loading={create.isPending} disabled={name.trim().length < 2 || !scopes.length} onClick={() => create.mutate(undefined)}><KeyRound className="h-4 w-4" /> Criar chave</Button>}>
        <div className="space-y-3">
          <Field label="Para quem é a chave"><Input value={name} placeholder="Ex.: Loja virtual" onChange={(e) => setName(e.target.value)} /></Field>
          <div><p className="mb-1 text-sm font-medium">O que o outro sistema pode fazer</p><Checks options={options} value={scopes} onChange={setScopes} /></div>
          <p className="text-xs text-muted">Na dúvida, marque só o que o programador pediu. A chave funciona enquanto você tiver acesso à empresa.</p>
          <ErrorBox error={create.error} />
        </div>
      </Modal>
      {token && <ShownOnce label="Chave de acesso" value={token} onClose={() => setToken(null)} />}
      <ConfirmDialog open={!!revoke} title={`Cancelar a chave "${revoke?.name}"?`} message="O sistema que usa esta chave para de funcionar na hora. Não dá para desfazer (se precisar, crie outra)." confirmLabel="Cancelar chave" danger loading={del.isPending} onConfirm={() => del.mutate(revoke.id)} onClose={() => setRevoke(null)} />
    </Card>
  );
}

const STATUS: Record<string, [string, 'green' | 'yellow' | 'red']> = { DELIVERED: ['Entregue', 'green'], PENDING: ['Tentando de novo', 'yellow'], FAILED: ['Não entregue', 'red'] };

/** Erro técnico → frase simples. */
function friendly(d: { lastStatusCode?: number | null; lastError?: string | null }) {
  if (!d.lastStatusCode && !d.lastError) return '';
  if (d.lastStatusCode && d.lastStatusCode >= 500) return 'O outro sistema estava com problema';
  if (d.lastStatusCode && d.lastStatusCode >= 400) return 'O outro sistema recusou o aviso';
  if (d.lastError?.includes('10 s')) return 'O outro sistema demorou para responder';
  if (d.lastError?.includes('bloqueado')) return 'Endereço não permitido';
  return 'Não foi possível chegar no outro sistema';
}

function History({ endpoint, onClose }: { endpoint: any; onClose: () => void }) {
  const { data, refetch, isLoading } = useQuery({ queryKey: ['wh-deliveries', endpoint.id], queryFn: () => api(`/outbound-webhooks/${endpoint.id}/deliveries`) });
  const resend = useAction((id: string) => api(`/outbound-webhooks/deliveries/${id}/resend`, { body: {} }), { onSuccess: () => refetch() });
  return (
    <Modal open onClose={onClose} title={`Avisos enviados — ${endpoint.description || 'outro sistema'}`} size="xl">
      {isLoading ? <Spinner /> : !data?.length ? <Empty title="Nenhum aviso enviado ainda" description="Eles aparecem aqui assim que algo acontecer." /> : (
        <DataTable rows={data} columns={[
          { key: 'createdAt', label: 'Quando', render: (d: any) => date(d.createdAt, true) },
          { key: 'event', label: 'Aviso', render: (d: any) => (d.event === 'webhook.test' ? 'Teste' : (WEBHOOK_EVENTS as any)[d.event] ?? d.event) },
          { key: 'status', label: 'Situação', render: (d: any) => <span><Badge tone={STATUS[d.status][1]}>{STATUS[d.status][0]}</Badge>{d.status === 'PENDING' && d.attempts > 0 && <span className="block text-xs text-muted">nova tentativa: {date(d.nextAttemptAt, true)}</span>}</span> },
          { key: 'lastError', label: 'Detalhe', render: (d: any) => <span className="text-xs" title={[d.lastStatusCode && `HTTP ${d.lastStatusCode}`, d.lastError].filter(Boolean).join(' — ')}>{d.status === 'DELIVERED' ? '' : friendly(d)}</span> },
          { key: 'actions', label: '', align: 'right', render: (d: any) => d.status !== 'DELIVERED' && <Button size="sm" variant="ghost" loading={resend.isPending && resend.variables === d.id} onClick={() => resend.mutate(d.id)}>Enviar de novo</Button> },
        ]} />
      )}
      <ErrorBox error={resend.error} />
    </Modal>
  );
}

function Notifications({ owner }: { owner: boolean }) {
  const { data, refetch, isLoading } = useQuery({ queryKey: ['outbound-webhooks'], queryFn: () => api('/outbound-webhooks') });
  const [form, setForm] = useState<{ id?: string; url: string; description: string; events: string[] } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [logs, setLogs] = useState<any>(null);
  const [remove, setRemove] = useState<any>(null);
  const [testResult, setTestResult] = useState<Record<string, any>>({});
  const save = useAction(() => (form!.id
    ? api(`/outbound-webhooks/${form!.id}`, { method: 'PATCH', body: { url: form!.url, description: form!.description, events: form!.events } })
    : api('/outbound-webhooks', { body: { url: form!.url, description: form!.description || undefined, events: form!.events } })), {
    onSuccess: (r: any) => { if (r.secret) setSecret(r.secret); setForm(null); refetch(); },
  });
  const toggle = useAction((v: { id: string; active: boolean }) => api(`/outbound-webhooks/${v.id}`, { method: 'PATCH', body: { active: v.active } }), { onSuccess: () => refetch() });
  const rotate = useAction((id: string) => api(`/outbound-webhooks/${id}/rotate-secret`, { body: {} }), { onSuccess: (r: any) => setSecret(r.secret) });
  const test = useAction((id: string) => api(`/outbound-webhooks/${id}/test`, { body: {} }).then((r: any) => ({ ...r, id })), { onSuccess: (r: any) => { setTestResult((cur) => ({ ...cur, [r.id]: r })); refetch(); } });
  const del = useAction((id: string) => api(`/outbound-webhooks/${id}`, { method: 'DELETE' }), { success: 'Avisos removidos', onSuccess: () => { setRemove(null); refetch(); } });
  const events = Object.entries(WEBHOOK_EVENTS) as [string, string][];
  return (
    <Card title="Avisos automáticos (opcional)" actions={owner && <Button size="sm" variant="secondary" onClick={() => setForm({ url: '', description: '', events: ['order.created', 'sale.completed'] })}><Plus className="h-4 w-4" /> Cadastrar endereço</Button>}>
      <p className="mb-3 text-sm text-muted">Só se o programador pedir. O DistribuiFlow avisa o outro sistema na hora em que algo acontece (pedido novo, venda concluída, produto alterado…). Se o outro sistema estiver fora do ar, tentamos de novo por até 2 dias.</p>
      {isLoading ? <Spinner /> : !data?.length ? null : (
        <div className="space-y-2">
          {data.map((e: any) => {
            const tr = testResult[e.id];
            return (
              <div key={e.id} className="rounded-lg border border-base p-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">{e.description || 'Outro sistema'} {e.active ? <Badge tone="green">Ligado</Badge> : <Badge tone="red">Desligado</Badge>}</p>
                    <p className="truncate text-xs text-muted">{e.url}</p>
                    <p className="mt-1 text-xs text-muted">Avisa quando: {e.events.map((k: string) => ((WEBHOOK_EVENTS as any)[k] ?? k).toLowerCase()).join(', ')}</p>
                    <p className="mt-1 text-xs text-muted">Últimos 7 dias: {e.last7d.DELIVERED ?? 0} entregues{e.last7d.PENDING ? ` · ${e.last7d.PENDING} tentando de novo` : ''}{e.last7d.FAILED ? ` · ${e.last7d.FAILED} não entregues` : ''}</p>
                    {!e.active && e.disabledReason && <p className="mt-1 text-xs text-warning">Desligamos porque o outro sistema não respondia. Peça ao programador para conferir e depois religue.</p>}
                    {tr && <p className={`mt-1 text-xs ${tr.status === 'DELIVERED' ? 'text-green-700 dark:text-green-400' : 'text-warning'}`}>Teste: {tr.status === 'DELIVERED' ? 'chegou certinho' : `não chegou — ${friendly({ lastStatusCode: tr.statusCode, lastError: tr.error })}`}</p>}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {owner && <Button size="sm" variant="secondary" loading={test.isPending && test.variables === e.id} onClick={() => test.mutate(e.id)}><Send className="h-4 w-4" /> Testar</Button>}
                    <Button size="sm" variant="ghost" onClick={() => setLogs(e)}>Histórico</Button>
                    {owner && <Button size="sm" variant="ghost" onClick={() => setForm({ id: e.id, url: e.url, description: e.description ?? '', events: e.events })}>Editar</Button>}
                    {(owner || e.active) && <Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: e.id, active: !e.active })}>{e.active ? 'Desligar' : 'Religar'}</Button>}
                    {owner && <Button size="sm" variant="ghost" onClick={() => rotate.mutate(e.id)}>Novo código de segurança</Button>}
                    <Button size="sm" variant="ghost" onClick={() => setRemove(e)}>Excluir</Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <ErrorBox error={toggle.error ?? rotate.error ?? test.error} />
      {form && (
        <Modal open onClose={() => setForm(null)} title={form.id ? 'Editar avisos' : 'Cadastrar endereço para avisos'} size="lg"
          footer={<Button loading={save.isPending} disabled={!form.url || !form.events.length} onClick={() => save.mutate(undefined)}>Salvar</Button>}>
          <div className="space-y-3">
            <Field label="Endereço (o programador informa)"><Input value={form.url} placeholder="https://…" onChange={(e) => setForm({ ...form, url: e.target.value })} /></Field>
            <Field label="Nome"><Input value={form.description} placeholder="Ex.: Loja virtual" onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <div><p className="mb-1 text-sm font-medium">Avisar quando</p><Checks options={events} value={form.events} onChange={(v) => setForm({ ...form, events: v })} /></div>
            <ErrorBox error={save.error} />
          </div>
        </Modal>
      )}
      {secret && <ShownOnce label="Código de segurança dos avisos" value={secret} onClose={() => setSecret(null)} />}
      {logs && <History endpoint={logs} onClose={() => setLogs(null)} />}
      <ConfirmDialog open={!!remove} title="Excluir estes avisos?" message="O outro sistema deixa de ser avisado e o histórico é apagado." confirmLabel="Excluir" danger loading={del.isPending} onConfirm={() => del.mutate(remove.id)} onClose={() => setRemove(null)} />
    </Card>
  );
}

/** Configurações › Conectar sistemas. */
export function OpenApiSettings() {
  const allowed = usePlanFeature('integrations');
  if (!allowed) {
    return (
      <Card>
        <div className="flex gap-3 text-sm">
          <Plug className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
          <div className="space-y-1">
            <p className="font-medium">Ligue o DistribuiFlow à sua loja virtual ou a outros sistemas</p>
            <p className="text-muted">Disponível nos planos Pro e Business. Veja os planos na aba Assinatura.</p>
          </div>
        </div>
      </Card>
    );
  }
  return <Gate />;
}

/** Situação da liberação: pedir, aguardando, bloqueada ou liberada. */
function Gate() {
  const me = useMe();
  const owner = me.data?.activeTenant?.role.key === 'owner';
  const { data, refetch, isLoading } = useQuery({ queryKey: ['api-access'], queryFn: () => api('/api-keys/access') });
  const [ask, setAsk] = useState(false);
  const [message, setMessage] = useState('');
  const request = useAction(() => api('/api-keys/access/request', { body: { message: message || undefined } }), { success: 'Pedido enviado', onSuccess: () => { setAsk(false); refetch(); } });
  if (isLoading || !data) return <Spinner />;
  if (data.status === 'ENABLED') {
    return (
      <div className="space-y-4">
        <Intro />
        <AccessKeys owner={owner} />
        <Notifications owner={owner} />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <Intro />
      <Card>
        {data.status === 'REQUESTED' && (
          <div className="text-sm">
            <Badge tone="yellow">Pedido enviado</Badge>
            <p className="mt-2">Recebemos o pedido de liberação{data.requestedAt ? ` em ${date(data.requestedAt, true)}` : ''}. Nossa equipe vai falar com você e liberar em seguida. Você recebe um e-mail quando estiver pronto.</p>
          </div>
        )}
        {data.status === 'BLOCKED' && (
          <div className="text-sm">
            <Badge tone="red">Bloqueada</Badge>
            <p className="mt-2">A integração desta empresa está bloqueada. Para entender o motivo ou pedir de novo, fale com o suporte: <a className="text-brand" href="mailto:suporte@distribuiflow.tech">suporte@distribuiflow.tech</a>.</p>
          </div>
        )}
        {data.status === 'NONE' && (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p>A integração é liberada sob pedido, para combinarmos com você como ela vai ser usada.</p>
            {owner ? <Button onClick={() => setAsk(true)}>Solicitar liberação</Button> : <p className="text-muted">Peça ao proprietário da empresa para solicitar.</p>}
          </div>
        )}
      </Card>
      <Modal open={ask} onClose={() => setAsk(false)} title="Solicitar liberação da integração"
        footer={<Button loading={request.isPending} onClick={() => request.mutate(undefined)}>Enviar pedido</Button>}>
        <div className="space-y-3 text-sm">
          <p className="text-muted">Nossa equipe recebe o pedido e fala com você antes de liberar.</p>
          <Field label="O que você quer ligar? (opcional)"><Textarea value={message} placeholder="Ex.: minha loja virtual na Nuvemshop, feita pelo programador João" onChange={(e) => setMessage(e.target.value)} /></Field>
          <ErrorBox error={request.error} />
        </div>
      </Modal>
    </div>
  );
}
