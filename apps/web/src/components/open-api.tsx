'use client';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Plus, Send, Webhook } from 'lucide-react';
import { useState } from 'react';
import { API_KEY_SCOPES, PERMISSIONS, WEBHOOK_EVENTS } from '@distribuiflow/shared';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { CopyField } from './integrations';
import { usePerm } from './providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, ErrorBox, Field, Input, Modal, Spinner } from './ui';

const API_BASE = typeof window !== 'undefined' ? `${window.location.origin}/api` : 'https://app.distribuiflow.tech/api';

function Checks<T extends string>({ options, value, onChange, label }: { options: [T, string][]; value: T[]; onChange: (v: T[]) => void; label: (k: T, l: string) => React.ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-2">
      {options.map(([k, l]) => (
        <label key={k} className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={value.includes(k)} onChange={(e) => onChange(e.target.checked ? [...value, k] : value.filter((x) => x !== k))} />
          <span>{label(k, l)}</span>
        </label>
      ))}
    </div>
  );
}

function ShownOnce({ label, value, onClose }: { label: string; value: string; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} title={label} footer={<Button onClick={onClose}>Já copiei e guardei</Button>}>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        Copie agora e guarde em local seguro (no sistema que vai usar). Por segurança, <b>ela não aparece de novo</b>. Se perder, crie outra.
      </p>
      <CopyField label={label} value={value} />
    </Modal>
  );
}

function ApiKeys() {
  const can = usePerm();
  const { data, refetch, isLoading } = useQuery({ queryKey: ['api-keys'], queryFn: () => api('/api-keys') });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['products.view', 'stock.view']);
  const [token, setToken] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<any>(null);
  const create = useAction(() => api('/api-keys', { body: { name, scopes } }), { onSuccess: (r: any) => { setOpen(false); setName(''); setToken(r.token); refetch(); } });
  const del = useAction((id: string) => api(`/api-keys/${id}`, { method: 'DELETE' }), { success: 'Chave revogada', onSuccess: () => { setRevoke(null); refetch(); } });
  const options = API_KEY_SCOPES.filter((s) => can(s)).map((s) => [s, PERMISSIONS[s]] as [string, string]);
  return (
    <Card title="Chaves de API" actions={<Button size="sm" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Nova chave</Button>}>
      <p className="mb-3 text-sm text-muted">Cada sistema que vai se conectar (loja virtual, ERP, planilha, automação) recebe a própria chave, só com as permissões de que precisa. Usuários, configurações, caixa e fiscal nunca ficam disponíveis por chave.</p>
      {isLoading ? <Spinner /> : !data?.length ? <Empty title="Nenhuma chave criada" description="Crie uma chave para conectar outro sistema." /> : (
        <DataTable rows={data} columns={[
          { key: 'name', label: 'Nome', render: (k: any) => <span>{k.name}<span className="block font-mono text-xs text-muted">{k.prefix}…</span></span> },
          { key: 'scopes', label: 'Permissões', render: (k: any) => <span className="text-xs">{k.scopes.map((s: string) => (PERMISSIONS as any)[s] ?? s).join(' · ')}</span> },
          { key: 'lastUsedAt', label: 'Último uso', render: (k: any) => (k.lastUsedAt ? date(k.lastUsedAt, true) : 'nunca') },
          { key: 'createdAt', label: 'Criada', render: (k: any) => <span className="text-xs">{date(k.createdAt)}{k.createdByName && ` por ${k.createdByName}`}</span> },
          { key: 'actions', label: '', align: 'right', render: (k: any) => (k.revokedAt ? <Badge tone="gray">Revogada</Badge> : <Button size="sm" variant="ghost" onClick={() => setRevoke(k)}>Revogar</Button>) },
        ]} />
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Nova chave de API" size="lg"
        footer={<Button loading={create.isPending} disabled={name.trim().length < 2 || !scopes.length} onClick={() => create.mutate(undefined)}><KeyRound className="h-4 w-4" /> Criar chave</Button>}>
        <div className="space-y-3">
          <Field label="Nome (para quem é a chave)"><Input value={name} placeholder="Ex.: Loja virtual" onChange={(e) => setName(e.target.value)} /></Field>
          <div><p className="mb-1 text-sm font-medium">O que a chave pode fazer</p><Checks options={options} value={scopes} onChange={setScopes} label={(_, l) => l} /></div>
          <p className="text-xs text-muted">A chave age em nome de quem a criou: se a pessoa perder o acesso à empresa, a chave para de funcionar.</p>
          <ErrorBox error={create.error} />
        </div>
      </Modal>
      {token && <ShownOnce label="Sua chave de API" value={token} onClose={() => setToken(null)} />}
      <ConfirmDialog open={!!revoke} title={`Revogar a chave "${revoke?.name}"?`} message="O sistema que usa esta chave perde o acesso na hora. Não dá para desfazer." confirmLabel="Revogar" danger loading={del.isPending} onConfirm={() => del.mutate(revoke.id)} onClose={() => setRevoke(null)} />
    </Card>
  );
}

const STATUS: Record<string, [string, 'green' | 'yellow' | 'red']> = { DELIVERED: ['Entregue', 'green'], PENDING: ['Tentando de novo', 'yellow'], FAILED: ['Falhou', 'red'] };

function Deliveries({ endpoint, onClose }: { endpoint: any; onClose: () => void }) {
  const { data, refetch, isLoading } = useQuery({ queryKey: ['wh-deliveries', endpoint.id], queryFn: () => api(`/outbound-webhooks/${endpoint.id}/deliveries`) });
  const [show, setShow] = useState<any>(null);
  const resend = useAction((id: string) => api(`/outbound-webhooks/deliveries/${id}/resend`, { body: {} }), { onSuccess: () => refetch() });
  return (
    <Modal open onClose={onClose} title={`Envios — ${endpoint.description || endpoint.url}`} size="xl">
      {isLoading ? <Spinner /> : !data?.length ? <Empty title="Nenhum envio ainda" description="Os eventos aparecem aqui assim que acontecerem." /> : (
        <DataTable rows={data} columns={[
          { key: 'createdAt', label: 'Quando', render: (d: any) => date(d.createdAt, true) },
          { key: 'event', label: 'Evento', render: (d: any) => <button className="text-left underline decoration-dotted" onClick={() => setShow(d)}>{(WEBHOOK_EVENTS as any)[d.event] ?? d.event}</button> },
          { key: 'status', label: 'Situação', render: (d: any) => <span><Badge tone={STATUS[d.status][1]}>{STATUS[d.status][0]}</Badge>{d.status === 'PENDING' && d.attempts > 0 && <span className="block text-xs text-muted">próxima: {date(d.nextAttemptAt, true)}</span>}</span> },
          { key: 'attempts', label: 'Tentativas', align: 'right' },
          { key: 'lastError', label: 'Resposta', render: (d: any) => <span className="text-xs">{d.lastStatusCode ? `HTTP ${d.lastStatusCode}` : ''} {d.lastError ?? ''}</span> },
          { key: 'actions', label: '', align: 'right', render: (d: any) => d.status !== 'DELIVERED' && <Button size="sm" variant="ghost" loading={resend.isPending && resend.variables === d.id} onClick={() => resend.mutate(d.id)}>Reenviar</Button> },
        ]} />
      )}
      <ErrorBox error={resend.error} />
      {show && <Modal open onClose={() => setShow(null)} title="Conteúdo enviado"><pre className="overflow-auto rounded bg-surface-2 p-3 text-xs">{JSON.stringify(show.payload, null, 2)}</pre></Modal>}
    </Modal>
  );
}

function Webhooks() {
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
  const del = useAction((id: string) => api(`/outbound-webhooks/${id}`, { method: 'DELETE' }), { success: 'Webhook removido', onSuccess: () => { setRemove(null); refetch(); } });
  const events = Object.entries(WEBHOOK_EVENTS) as [string, string][];
  return (
    <Card title="Webhooks (avisos automáticos)" actions={<Button size="sm" onClick={() => setForm({ url: '', description: '', events: ['order.created', 'sale.completed'] })}><Plus className="h-4 w-4" /> Novo webhook</Button>}>
      <p className="mb-3 text-sm text-muted">O DistribuiFlow avisa outro sistema na hora em que algo acontece (venda concluída, pedido novo, produto alterado…). Se o endereço estiver fora do ar, tentamos de novo por até 2 dias.</p>
      {isLoading ? <Spinner /> : !data?.length ? <Empty title="Nenhum webhook" description="Cadastre o endereço do sistema que deve receber os avisos." /> : (
        <div className="space-y-2">
          {data.map((e: any) => (
            <div key={e.id} className="rounded-lg border border-base p-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium">{e.description || 'Webhook'} {e.active ? <Badge tone="green">Ativo</Badge> : <Badge tone="red">Desligado</Badge>}</p>
                  <p className="truncate font-mono text-xs text-muted">{e.url}</p>
                  <p className="mt-1 text-xs text-muted">{e.events.map((k: string) => (WEBHOOK_EVENTS as any)[k] ?? k).join(' · ')}</p>
                  <p className="mt-1 text-xs text-muted">Últimos 7 dias: {e.last7d.DELIVERED ?? 0} entregues · {e.last7d.PENDING ?? 0} tentando · {e.last7d.FAILED ?? 0} falharam</p>
                  {e.disabledReason && <p className="mt-1 text-xs text-warning">{e.disabledReason}</p>}
                  {testResult[e.id] && <p className={`mt-1 text-xs ${testResult[e.id].status === 'DELIVERED' ? 'text-green-700 dark:text-green-400' : 'text-warning'}`}>Teste: {testResult[e.id].status === 'DELIVERED' ? `entregue (HTTP ${testResult[e.id].statusCode})` : `falhou — ${testResult[e.id].error}`}</p>}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="secondary" loading={test.isPending && test.variables === e.id} onClick={() => test.mutate(e.id)}><Send className="h-4 w-4" /> Testar</Button>
                  <Button size="sm" variant="ghost" onClick={() => setLogs(e)}>Envios</Button>
                  <Button size="sm" variant="ghost" onClick={() => setForm({ id: e.id, url: e.url, description: e.description ?? '', events: e.events })}>Editar</Button>
                  <Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: e.id, active: !e.active })}>{e.active ? 'Desligar' : 'Religar'}</Button>
                  <Button size="sm" variant="ghost" onClick={() => rotate.mutate(e.id)}>Nova chave secreta</Button>
                  <Button size="sm" variant="ghost" onClick={() => setRemove(e)}>Excluir</Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <ErrorBox error={toggle.error ?? rotate.error ?? test.error} />
      {form && (
        <Modal open onClose={() => setForm(null)} title={form.id ? 'Editar webhook' : 'Novo webhook'} size="lg"
          footer={<Button loading={save.isPending} disabled={!form.url || !form.events.length} onClick={() => save.mutate(undefined)}><Webhook className="h-4 w-4" /> Salvar</Button>}>
          <div className="space-y-3">
            <Field label="Endereço que recebe (https://)"><Input value={form.url} placeholder="https://sualoja.com.br/webhooks/distribuiflow" onChange={(e) => setForm({ ...form, url: e.target.value })} /></Field>
            <Field label="Descrição"><Input value={form.description} placeholder="Ex.: Loja virtual" onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <div><p className="mb-1 text-sm font-medium">Avisar quando</p><Checks options={events} value={form.events} onChange={(v) => setForm({ ...form, events: v })} label={(_, l) => l} /></div>
            <ErrorBox error={save.error} />
          </div>
        </Modal>
      )}
      {secret && <ShownOnce label="Chave secreta do webhook" value={secret} onClose={() => setSecret(null)} />}
      {logs && <Deliveries endpoint={logs} onClose={() => setLogs(null)} />}
      <ConfirmDialog open={!!remove} title="Excluir este webhook?" message="Os avisos param e o histórico de envios é apagado." confirmLabel="Excluir" danger loading={del.isPending} onConfirm={() => del.mutate(remove.id)} onClose={() => setRemove(null)} />
    </Card>
  );
}

const verifySnippet = `// Node.js — confira a assinatura antes de usar o aviso
const crypto = require('crypto');
function avisoValido(corpoBruto, cabecalho, segredo) {
  const [, t, assinatura] = cabecalho.match(/^t=(\\d+),v1=([a-f0-9]+)$/) || [];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // até 5 min
  const esperado = crypto.createHmac('sha256', segredo).update(t + '.' + corpoBruto).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(assinatura));
}`;

function Guide() {
  const rows: [string, string, string][] = [
    ['GET', '/products?search=&page=1&pageSize=50', 'Produtos (com preços e embalagens)'],
    ['GET', '/products/lookup?code=7891234567890', 'Produto pelo código de barras'],
    ['GET', '/stock/balances', 'Saldo de estoque'],
    ['GET', '/customers  ·  POST /customers', 'Clientes'],
    ['GET', '/orders  ·  GET /orders/{id}', 'Pedidos'],
    ['POST', '/orders', 'Criar pedido (loja virtual, por exemplo)'],
    ['POST', '/orders/{id}/status', 'Mudar a situação: CONFIRMED, PREPARING, OUT_FOR_DELIVERY'],
    ['GET', '/sales  ·  GET /sales/{id}', 'Vendas concluídas'],
  ];
  return (
    <Card title="Como usar (para quem vai programar a integração)">
      <div className="space-y-3 text-sm">
        <CopyField label="Endereço da API" value={API_BASE} />
        <p>Envie a chave no cabeçalho <code className="rounded bg-surface-2 px-1">Authorization: Bearer dfk_…</code>. Respostas em JSON; erros trazem <code className="rounded bg-surface-2 px-1">code</code> e <code className="rounded bg-surface-2 px-1">message</code>. Limite: 300 requisições por minuto.</p>
        <pre className="overflow-auto rounded bg-surface-2 p-3 text-xs">{`curl -H "Authorization: Bearer SUA_CHAVE" ${API_BASE}/products?pageSize=10`}</pre>
        <DataTable rowKey="1" rows={rows} columns={[{ key: '0', label: 'Método', render: (r: any) => <code>{r[0]}</code> }, { key: '1', label: 'Caminho', render: (r: any) => <code className="text-xs">{r[1]}</code> }, { key: '2', label: 'Para quê' }]} />
        <pre className="overflow-auto rounded bg-surface-2 p-3 text-xs">{`POST ${API_BASE}/orders
{
  "channel": "ONLINE_LINK", "externalRef": "PEDIDO-1234", "idempotencyKey": "loja-1234",
  "customerName": "Maria Souza", "customerPhone": "11999990000",
  "deliveryType": "DELIVERY", "address": { "street": "Rua A", "addressNumber": "10", "district": "Centro", "city": "São Paulo", "state": "SP" },
  "items": [{ "productId": "…", "unitCode": "UN", "quantity": "6" }],
  "paymentMethod": "PIX"
}`}</pre>
        <p className="font-medium">Webhooks</p>
        <p>Cada aviso é um POST em JSON: <code className="rounded bg-surface-2 px-1">{'{ id, type, createdAt, data: { object, id, … } }'}</code>. Ele traz o tipo e o id; os detalhes você busca pela API. Responda com HTTP 2xx em até 10 segundos. O mesmo aviso pode chegar mais de uma vez: use o <code className="rounded bg-surface-2 px-1">id</code> (também no cabeçalho <code className="rounded bg-surface-2 px-1">X-DistribuiFlow-Delivery</code>) para não processar em dobro.</p>
        <p>A assinatura vem no cabeçalho <code className="rounded bg-surface-2 px-1">X-DistribuiFlow-Signature: t=…,v1=…</code> (HMAC-SHA256 de <code className="rounded bg-surface-2 px-1">t + "." + corpo</code> com a chave secreta do webhook).</p>
        <pre className="overflow-auto rounded bg-surface-2 p-3 text-xs">{verifySnippet}</pre>
      </div>
    </Card>
  );
}

/** Configurações › API e webhooks. */
export function OpenApiSettings() {
  return (
    <div className="space-y-4">
      <ApiKeys />
      <Webhooks />
      <Guide />
    </div>
  );
}
