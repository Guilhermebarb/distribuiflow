'use client';
import { useQuery } from '@tanstack/react-query';
import { Check, CheckCheck, CreditCard, ExternalLink, MessageCircle, RefreshCw, Send, ShoppingBag, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { brl, cn, date, maskPhone } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { Badge, Button, Card, ConfirmDialog, ErrorBox, Field, Input, Modal, Select, Spinner, StatusBadge, Textarea, useToast } from './ui';
import { CopyField } from './integrations';
import { ProductPicker } from './product-picker';

function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="list-decimal space-y-1 pl-5 text-sm">{children}</ol>;
}

// ---------------------------------------------------------------- WhatsApp

/** Configurações › Integrações › WhatsApp oficial (Cloud API da Meta). */
export function WhatsappCard() {
  const { data, refetch } = useQuery({ queryKey: ['wa-integration'], queryFn: () => api('/integrations/whatsapp') });
  const [form, setForm] = useState({ phoneNumberId: '', wabaId: '', accessToken: '', appSecret: '' });
  const [editing, setEditing] = useState(false);
  const [tpl, setTpl] = useState<{ templateName: string; templateLang: string } | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const connect = useAction(() => api('/integrations/whatsapp', { method: 'PUT', body: form }), {
    success: 'WhatsApp conectado', onSuccess: () => { setForm({ phoneNumberId: '', wabaId: '', accessToken: '', appSecret: '' }); setEditing(false); refetch(); },
  });
  const save = useAction((body: any) => api('/integrations/whatsapp', { method: 'PATCH', body }), { success: 'Configuração salva', onSuccess: () => { setTpl(null); refetch(); } });
  const remove = useAction(() => api('/integrations/whatsapp', { method: 'DELETE' }), { success: 'Integração removida', onSuccess: () => { setConfirmOff(false); refetch(); } });
  if (!data) return null;
  const showForm = !data.connected || editing;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <Card title={<span className="flex items-center gap-2"><MessageCircle className="h-4 w-4 text-green-600" /> WhatsApp oficial (Meta)</span>}
      actions={data.connected ? (data.enabled ? <Badge tone="green">{data.displayPhone ?? 'Conectado'}</Badge> : <Badge>Desativado</Badge>) : <Badge>Não conectado</Badge>}>
      <p className="mb-3 text-sm text-muted">
        Receba as mensagens dos clientes na Central de pedidos, responda por lá e avise automaticamente quando o pedido for confirmado, sair para entrega ou for entregue. Usa o <b>número da sua empresa</b> na plataforma oficial da Meta (sem risco de bloqueio por automação não oficial). As conversas são cobradas pela Meta, direto na sua conta.
      </p>
      {showForm && (
        <div className="space-y-3">
          <Steps>
            <li>Em <a className="text-brand" href="https://business.facebook.com" target="_blank" rel="noreferrer">business.facebook.com <ExternalLink className="inline h-3 w-3" /></a>, crie (ou use) o portfólio da empresa e verifique a empresa.</li>
            <li>Em <a className="text-brand" href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">developers.facebook.com <ExternalLink className="inline h-3 w-3" /></a>, crie um app do tipo <b>Empresa</b> e adicione o produto <b>WhatsApp</b>. Cadastre o número da empresa.</li>
            <li>Copie o <b>ID do número de telefone</b> (WhatsApp › Configuração da API) e a <b>chave secreta do app</b> (Configurações do app › Básico).</li>
            <li>Em Configurações do negócio › Usuários do sistema, crie um usuário do sistema, dê acesso ao app e gere um <b>token permanente</b> com as permissões <code>whatsapp_business_messaging</code> e <code>whatsapp_business_management</code>.</li>
            <li>Cole os dados abaixo. O token e a chave ficam cifrados e não são exibidos novamente.</li>
          </Steps>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="ID do número de telefone"><Input inputMode="numeric" value={form.phoneNumberId} onChange={set('phoneNumberId')} placeholder={data.phoneNumberId ?? ''} /></Field>
            <Field label="ID da conta do WhatsApp Business (opcional)"><Input inputMode="numeric" value={form.wabaId} onChange={set('wabaId')} placeholder={data.wabaId ?? ''} /></Field>
            <Field label="Token permanente" hint={data.connected ? 'Deixe em branco para manter o atual' : undefined}><Input type="password" autoComplete="off" spellCheck={false} value={form.accessToken} onChange={set('accessToken')} /></Field>
            <Field label="Chave secreta do app" hint={data.connected ? 'Deixe em branco para manter a atual' : 'Usada para conferir que as mensagens vieram da Meta'}><Input type="password" autoComplete="off" spellCheck={false} value={form.appSecret} onChange={set('appSecret')} /></Field>
          </div>
          <div className="flex gap-2">
            <Button loading={connect.isPending} disabled={!form.phoneNumberId || (!data.connected && (form.accessToken.length < 20 || form.appSecret.length < 16))} onClick={() => connect.mutate(undefined)}>Validar e conectar</Button>
            {editing && <Button variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>}
          </div>
          <ErrorBox error={connect.error} />
        </div>
      )}
      {data.connected && !editing && (
        <div className="space-y-4">
          <p className="text-sm">Número: <b>{data.displayPhone}</b>{data.verifiedName && <> · nome exibido: <b>{data.verifiedName}</b></>}</p>
          <div className="rounded-lg border border-base p-3 text-sm">
            <p className="mb-2 font-medium">Webhook (para receber as mensagens)</p>
            <p className="mb-3 text-muted">No app da Meta, abra <b>WhatsApp › Configuração › Webhook › Editar</b>, cole os dados abaixo, clique em <b>Verificar e salvar</b> e assine o campo <b>messages</b>.</p>
            <div className="grid gap-3 md:grid-cols-2">
              <CopyField label="URL de retorno de chamada" value={data.webhookUrl} />
              <CopyField label="Token de verificação" value={data.verifyToken ?? ''} hint="Exclusivo da sua empresa" />
            </div>
          </div>
          <div className="rounded-lg border border-base p-3 text-sm">
            <p className="mb-1 font-medium">Aviso de status do pedido</p>
            <p className="mb-3 text-muted">
              Até 24 h depois da última mensagem do cliente, o aviso vai como texto normal. Fora desse prazo, o WhatsApp só permite <b>modelo aprovado</b>. Crie na Meta (Gerenciador do WhatsApp › Modelos de mensagem) um modelo da categoria <b>Utilidade</b> com 3 variáveis, por exemplo:
              <br /><i>“Olá, {'{{1}}'}! Seu pedido #{'{{2}}'} está {'{{3}}'}. Obrigado pela preferência!”</i> ({'{{1}}'} nome, {'{{2}}'} número, {'{{3}}'} situação).
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Nome do modelo aprovado"><Input className="w-56" value={tpl?.templateName ?? data.templateName ?? ''} onChange={(e) => setTpl({ templateName: e.target.value, templateLang: tpl?.templateLang ?? data.templateLang })} placeholder="status_pedido" /></Field>
              <Field label="Idioma"><Input className="w-24" value={tpl?.templateLang ?? data.templateLang ?? 'pt_BR'} onChange={(e) => setTpl({ templateName: tpl?.templateName ?? data.templateName ?? '', templateLang: e.target.value })} /></Field>
              {tpl && <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate(tpl)}>Salvar modelo</Button>}
            </div>
            <label className="mt-3 flex items-center gap-2"><input type="checkbox" checked={data.notifyStatus} onChange={(e) => save.mutate({ notifyStatus: e.target.checked })} /> Avisar o cliente automaticamente a cada mudança de status do pedido</label>
            <ErrorBox error={save.error} />
          </div>
          {data.lastCheckAt && <p className="text-xs text-muted">Conexão validada em {date(data.lastCheckAt, true)}.</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setEditing(true)}>Trocar número / token</Button>
            <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate({ enabled: !data.enabled })}>{data.enabled ? 'Desativar' : 'Reativar'}</Button>
            <Button variant="ghost" onClick={() => setConfirmOff(true)}>Remover integração</Button>
          </div>
        </div>
      )}
      <ConfirmDialog open={confirmOff} danger title="Remover WhatsApp oficial" confirmLabel="Remover" loading={remove.isPending} onClose={() => setConfirmOff(false)} onConfirm={() => remove.mutate(undefined)}
        message="O token é apagado do DistribuiFlow e as mensagens deixam de chegar. O histórico das conversas continua guardado." />
    </Card>
  );
}

const tick = (s: string) => s === 'READ' ? <CheckCheck className="inline h-3.5 w-3.5 text-sky-500" /> : s === 'DELIVERED' ? <CheckCheck className="inline h-3.5 w-3.5" /> : s === 'FAILED' ? <X className="inline h-3.5 w-3.5 text-danger" /> : <Check className="inline h-3.5 w-3.5" />;

/** Central de pedidos › caixa de conversas do WhatsApp oficial. */
export function WhatsappInbox({ open, onClose, onNewOrder, canManage }: { open: boolean; onClose: () => void; onNewOrder: (c: { phone: string; name: string }) => void; canManage: boolean }) {
  const list = useQuery({ queryKey: ['wa-conversations'], queryFn: () => api('/whatsapp/conversations'), enabled: open, refetchInterval: open ? 8000 : false });
  const [current, setCurrent] = useState<string | null>(null);
  const conv = useQuery({ queryKey: ['wa-conv', current], queryFn: () => api(`/whatsapp/conversations/${current}`), enabled: open && !!current, refetchInterval: open && current ? 5000 : false });
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const send = useAction(() => api(`/whatsapp/conversations/${current}/send`, { body: { text } }), { invalidate: ['wa-conversations'], onSuccess: () => { setText(''); conv.refetch(); } });
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [conv.data?.messages?.length]);
  useEffect(() => { if (open && !current && list.data?.length) setCurrent(list.data[0].waId); }, [open, list.data]); // eslint-disable-line
  const c = conv.data;
  const local = (waId: string) => (waId.startsWith('55') ? waId.slice(2) : waId);
  return (
    <Modal open={open} onClose={onClose} title="WhatsApp — conversas" size="xl">
      {list.isLoading ? <Spinner /> : !list.data?.length ? (
        <p className="p-6 text-center text-sm text-muted">Nenhuma mensagem ainda. Quando um cliente escrever para o número da empresa, a conversa aparece aqui.</p>
      ) : (
        <div className="grid h-[65vh] gap-3 md:grid-cols-[260px_1fr]">
          <div className="overflow-y-auto rounded-lg border border-base">
            {list.data.map((x: any) => (
              <button key={x.waId} onClick={() => setCurrent(x.waId)} className={cn('block w-full border-b border-base px-3 py-2 text-left text-sm hover:bg-surface-2', current === x.waId && 'bg-surface-2')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{x.customerName ?? x.contactName ?? maskPhone(local(x.waId))}</span>
                  {x.unread > 0 && <span className="rounded-full bg-green-600 px-1.5 text-[10px] font-semibold text-white">{x.unread}</span>}
                </div>
                <p className="truncate text-xs text-muted">{x.lastDirection === 'OUT' ? 'Você: ' : ''}{x.lastMessage}</p>
                <p className="text-[10px] text-muted">{date(x.lastAt, true)}</p>
              </button>
            ))}
          </div>
          <div className="flex min-h-0 flex-col rounded-lg border border-base">
            {!c ? <Spinner /> : <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-base px-3 py-2 text-sm">
                <div>
                  <p className="font-semibold">{c.customer?.name ?? c.contactName ?? 'Cliente'}</p>
                  <p className="text-xs text-muted">{maskPhone(local(c.waId))}{c.customer ? ' · cliente cadastrado' : ''}</p>
                </div>
                {canManage && <Button size="sm" variant="secondary" onClick={() => onNewOrder({ phone: local(c.waId), name: c.customer?.name ?? c.contactName ?? '' })}><ShoppingBag className="h-4 w-4" /> Lançar pedido</Button>}
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto bg-surface-2 p-3">
                {c.messages.map((m: any) => (
                  <div key={m.id} className={cn('flex', m.direction === 'OUT' ? 'justify-end' : 'justify-start')}>
                    <div className={cn('max-w-[80%] whitespace-pre-wrap rounded-lg px-3 py-1.5 text-sm shadow-sm', m.direction === 'OUT' ? 'bg-green-100 text-green-950 dark:bg-green-900/40 dark:text-green-50' : 'bg-surface')}>
                      {m.body}
                      <div className="mt-0.5 text-right text-[10px] text-muted">{date(m.createdAt, true)} {m.direction === 'OUT' && tick(m.status)}</div>
                      {m.status === 'FAILED' && m.error && <p className="text-[10px] text-danger">{m.error}</p>}
                    </div>
                  </div>
                ))}
                <div ref={end} />
              </div>
              {canManage && (c.windowOpen ? (
                <div className="flex gap-2 border-t border-base p-2">
                  <Textarea className="min-h-10 flex-1" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Escreva a resposta…"
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && text.trim()) { e.preventDefault(); send.mutate(undefined); } }} />
                  <Button loading={send.isPending} disabled={!text.trim()} onClick={() => send.mutate(undefined)} aria-label="Enviar"><Send className="h-4 w-4" /></Button>
                </div>
              ) : (
                <p className="border-t border-base p-3 text-xs text-muted">Mais de 24 h sem mensagem do cliente: pela regra do WhatsApp, só dá para enviar o modelo aprovado (aviso de status do pedido). Quando o cliente responder, a conversa reabre.</p>
              ))}
            </>}
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- Maquininha

/** Configurações › Integrações › Maquininha (Mercado Pago Point). */
export function MercadoPagoCard() {
  const { data, refetch } = useQuery({ queryKey: ['mp-integration'], queryFn: () => api('/integrations/mercadopago') });
  const [token, setToken] = useState('');
  const [secret, setSecret] = useState('');
  const [mpEnv, setMpEnv] = useState<'SANDBOX' | 'PRODUCTION'>('SANDBOX');
  const [editing, setEditing] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const connect = useAction(() => api('/integrations/mercadopago', { method: 'PUT', body: { accessToken: token, environment: mpEnv, ...(secret ? { webhookSecret: secret } : {}) } }), {
    success: 'Mercado Pago conectado', onSuccess: () => { setToken(''); setSecret(''); setEditing(false); refetch(); },
  });
  const save = useAction((body: any) => api('/integrations/mercadopago', { method: 'PATCH', body }), { success: 'Configuração salva', onSuccess: () => { setSecret(''); refetch(); } });
  const refreshTerminals = useAction(() => api('/integrations/mercadopago/terminals/refresh', { body: {} }), {
    onSuccess: (r: any) => { refetch(); toast[r.terminals?.length ? 'success' : 'error'](r.terminals?.length ? `${r.terminals.length} maquininha(s) encontrada(s)` : 'Ainda nenhuma maquininha vinculada a esta conta'); },
  });
  const remove = useAction(() => api('/integrations/mercadopago', { method: 'DELETE' }), { success: 'Integração removida', onSuccess: () => { setConfirmOff(false); refetch(); } });
  const toast = useToast();
  const [advanced, setAdvanced] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  // Volta do Mercado Pago: mostra o resultado e limpa a URL.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const mp = q.get('mp');
    if (!mp) return;
    if (mp === 'ok') toast.success('Conta Mercado Pago conectada. Agora escolha a maquininha.');
    else toast.error(q.get('msg') || 'Não foi possível conectar o Mercado Pago.');
    q.delete('mp'); q.delete('msg');
    window.history.replaceState(null, '', `${window.location.pathname}?${q.toString()}`);
    refetch();
  }, []); // eslint-disable-line
  async function oauth() {
    setRedirecting(true);
    try { const r = await api('/integrations/mercadopago/oauth/start'); window.location.href = r.url; } catch (e) { toast.error(e); setRedirecting(false); }
  }
  if (!data) return null;
  const showForm = !data.connected || editing;
  const easy = data.platformAvailable && !advanced;
  return (
    <Card title={<span className="flex items-center gap-2"><CreditCard className="h-4 w-4" /> Maquininha integrada — Mercado Pago Point</span>}
      actions={data.connected ? (data.ready ? <Badge tone={data.environment === 'PRODUCTION' ? 'green' : 'yellow'}>{data.environment === 'PRODUCTION' ? 'Pronta' : 'Pronta (testes)'}</Badge> : <Badge tone="yellow">Escolha o terminal</Badge>) : <Badge>Não conectada</Badge>}>
      <p className="mb-3 text-sm text-muted">
        No PDV, o valor vai direto para a maquininha: o operador não digita nada e a venda só fecha quando o pagamento é aprovado. Débito e crédito (com parcelas), com bandeira registrada automaticamente. O dinheiro cai na sua conta Mercado Pago; as taxas são as do seu contrato.
      </p>
      {showForm && easy && (
        <div className="space-y-3">
          <Steps>
            <li>Tenha uma maquininha <b>Point Smart</b> vinculada à conta Mercado Pago da empresa.</li>
            <li>Clique no botão abaixo, entre na sua conta do Mercado Pago e clique em <b>Autorizar</b>.</li>
            <li>De volta aqui, escolha a maquininha. Pronto!</li>
          </Steps>
          <div className="flex flex-wrap items-center gap-3">
            <Button loading={redirecting} onClick={oauth} className="bg-[#009ee3] text-white hover:bg-[#0089c6]"><CreditCard className="h-4 w-4" /> Conectar com Mercado Pago</Button>
            {editing && <Button variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>}
          </div>
          <p className="text-xs text-muted">O DistribuiFlow só recebe permissão para cobrar nas suas maquininhas; o dinheiro cai direto na sua conta. Você pode revogar quando quiser no Mercado Pago.</p>
          <button type="button" className="text-xs text-muted underline" onClick={() => setAdvanced(true)}>Avançado: conectar com Access Token</button>
        </div>
      )}
      {showForm && !easy && (
        <div className="space-y-3">
          {data.platformAvailable && <button type="button" className="text-xs text-brand underline" onClick={() => setAdvanced(false)}>← Voltar para Conectar com Mercado Pago</button>}
          <Steps>
            <li>Tenha uma maquininha <b>Point Smart</b> vinculada à conta Mercado Pago da empresa.</li>
            <li>Em <a className="text-brand" href="https://www.mercadopago.com.br/developers/panel/app" target="_blank" rel="noreferrer">Mercado Pago Developers › Suas integrações <ExternalLink className="inline h-3 w-3" /></a>, crie uma aplicação (produto: pagamentos presenciais / Point).</li>
            <li>No quadro <b>Credenciais</b> da aplicação, escolha a aba <b>Teste</b> (para simular, sem dinheiro real) ou <b>Produtivas</b>, copie o <b>Access Token</b> e cole abaixo.</li>
          </Steps>
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Credencial"><Select value={mpEnv} onChange={(e) => setMpEnv(e.target.value as any)}><option value="SANDBOX">Teste (simulação)</option><option value="PRODUCTION">Produtiva (dinheiro real)</option></Select></Field>
            <Field label="Access Token"><Input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} /></Field>
            <Field label="Chave secreta do webhook (opcional)" hint="Webhooks › Configurar notificação"><Input type="password" autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)} /></Field>
          </div>
          <div className="flex gap-2">
            <Button loading={connect.isPending} disabled={token.trim().length < 20} onClick={() => connect.mutate(undefined)}>Validar e conectar</Button>
            {editing && <Button variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>}
          </div>
          <ErrorBox error={connect.error} />
        </div>
      )}
      {data.connected && !editing && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Terminal usado no PDV">
              <Select className="w-72" value={data.terminalId ?? ''} onChange={(e) => e.target.value && save.mutate({ terminalId: e.target.value })}>
                <option value="">Selecione…</option>
                {data.terminals.map((t: any) => <option key={t.id} value={t.id}>{t.id}{t.id.includes('__SBX') ? ' — terminal virtual de teste' : t.mode ? ` (${t.mode === 'PDV' ? 'modo PDV' : t.mode})` : ''}</option>)}
              </Select>
            </Field>
            <Button variant="secondary" loading={refreshTerminals.isPending} onClick={() => refreshTerminals.mutate(undefined)}>Atualizar lista</Button>
            {!data.terminals.length && <p className="text-sm text-warning">Nenhuma maquininha encontrada nesta conta. Vincule a Point à conta pelo app do Mercado Pago (Seu negócio › Maquininhas) e clique em “Atualizar lista”.</p>}
          </div>
          <p className="text-xs text-muted">Ao escolher, o terminal é colocado no <b>modo PDV</b> (passa a receber as cobranças do sistema). Para voltar ao uso avulso, altere o modo no app do Mercado Pago.</p>
          {data.oauth ? (
            <p className="text-xs text-muted">A confirmação do pagamento é automática: o PDV acompanha a maquininha a cada 2 segundos.</p>
          ) : (
          <div className="rounded-lg border border-base p-3 text-sm">
            <p className="mb-2 font-medium">Webhook (opcional, deixa a confirmação mais rápida)</p>
            <p className="mb-3 text-muted">Em Suas integrações › Webhooks › Configurar notificação, cole a URL abaixo, marque o evento <b>Order (Mercado Pago)</b>, salve e copie a chave secreta gerada para cá. Sem o webhook, o PDV consulta o pagamento a cada 2 segundos.</p>
            <CopyField label="URL de notificação" value={data.webhookUrl} />
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <Field label={data.webhookSecretSet ? 'Chave secreta (cadastrada — informe para trocar)' : 'Chave secreta do webhook'}><Input type="password" className="w-72" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} /></Field>
              <Button variant="secondary" disabled={!secret} loading={save.isPending} onClick={() => save.mutate({ webhookSecret: secret })}>Salvar chave</Button>
            </div>
          </div>
          )}
          <ErrorBox error={save.error} />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setEditing(true)}>{data.oauth ? 'Reconectar / trocar conta' : 'Trocar token'}</Button>
            <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate({ enabled: !data.enabled })}>{data.enabled ? 'Desativar' : 'Reativar'}</Button>
            <Button variant="ghost" onClick={() => setConfirmOff(true)}>Remover integração</Button>
          </div>
        </div>
      )}
      <ConfirmDialog open={confirmOff} danger title="Remover maquininha integrada" confirmLabel="Remover" loading={remove.isPending} onClose={() => setConfirmOff(false)} onConfirm={() => remove.mutate(undefined)}
        message="O token é apagado do DistribuiFlow. No PDV, o cartão volta a ser registrado manualmente." />
    </Card>
  );
}

/** PDV: cobra o valor na maquininha e só libera quando aprovado. */
/** Painel da plataforma › aplicação do DistribuiFlow no Mercado Pago (botão Conectar dos clientes). */
export function MercadoPagoPlatformCard() {
  const { data, refetch } = useQuery({ queryKey: ['p-mp'], queryFn: () => api('/platform/settings/mercadopago') });
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const save = useAction(() => api('/platform/settings/mercadopago', { method: 'PUT', body: { clientId, clientSecret } }), { success: 'Aplicação do Mercado Pago salva', onSuccess: () => { setClientId(''); setClientSecret(''); refetch(); } });
  const remove = useAction(() => api('/platform/settings/mercadopago', { method: 'DELETE' }), { success: 'Credenciais removidas', onSuccess: () => refetch() });
  if (!data) return null;
  return (
    <Card title="Mercado Pago — aplicação da plataforma" actions={data.configured ? <Badge tone="green">Botão Conectar ativo</Badge> : <Badge tone="yellow">Não configurado</Badge>}>
      <p className="mb-3 text-sm text-muted">
        Com a aplicação do DistribuiFlow configurada, cada empresa conecta a própria conta Mercado Pago com o botão <b>Conectar com Mercado Pago</b> (login e autorização no próprio Mercado Pago), sem criar aplicação nem copiar token. O acesso é renovado automaticamente.
        {data.configured && <> Empresas conectadas pelo botão: <b>{data.connected}</b>.</>}
      </p>
      <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm">
        <li>No Mercado Pago Developers, abra a aplicação <b>DistribuiFlow PDV</b> › <b>Configurações da aplicação</b> e, em <b>URLs de redirecionamento</b>, cadastre exatamente a URL abaixo.</li>
        <li>Em <b>Credenciais de produção</b>, copie o <b>Client ID</b> e o <b>Client Secret</b> e cole aqui.</li>
      </ol>
      <CopyField label="URL de redirecionamento" value={data.redirectUri} />
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Field label="Client ID"><Input className="w-56" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={data.clientId ?? ''} /></Field>
        <Field label="Client Secret"><Input type="password" className="w-64" autoComplete="off" spellCheck={false} value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} /></Field>
        <Button loading={save.isPending} disabled={clientId.trim().length < 5 || clientSecret.trim().length < 10} onClick={() => save.mutate(undefined)}>Validar e salvar</Button>
        {data.configured && <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>Remover</Button>}
      </div>
      <ErrorBox error={save.error} />
      {data.updatedAt && <p className="mt-2 text-xs text-muted">Atualizado em {date(data.updatedAt, true)}. O segredo fica cifrado e não é exibido.</p>}
    </Card>
  );
}

export function CardTerminalCharge({ amount, method, installments, onConfirmed }: { amount: number; method: 'CREDIT_CARD' | 'DEBIT_CARD'; installments: number; onConfirmed: (c: any) => void }) {
  const toast = useToast();
  const [charge, setCharge] = useState<any>();
  const [loading, setLoading] = useState(false);
  const status = useQuery({ queryKey: ['card-charge', charge?.id], queryFn: () => api(`/payments/card/charges/${charge.id}`), enabled: !!charge && charge.status === 'PENDING', refetchInterval: (q) => ((q.state.data as any)?.status && (q.state.data as any).status !== 'PENDING' ? false : 2000) });
  const cur = status.data ?? charge;
  useEffect(() => { if (cur?.status === 'CONFIRMED' && charge) onConfirmed(cur); }, [cur?.status]); // eslint-disable-line
  async function create() {
    setLoading(true);
    try { setCharge(await api('/payments/card/charges', { body: { amount: amount.toFixed(2), method, installments } })); } catch (e) { toast.error(e); } finally { setLoading(false); }
  }
  async function act(path: string, body: any = {}) {
    try { const r = await api(`/payments/card/charges/${charge.id}/${path}`, { body }); setCharge(r); status.refetch(); } catch (e) { toast.error(e); }
  }
  if (!charge || ['CANCELLED', 'FAILED', 'EXPIRED'].includes(cur?.status)) {
    return (
      <div className="space-y-1">
        {cur && <p className="text-xs text-danger">Pagamento {cur.status === 'FAILED' ? 'recusado' : cur.status === 'EXPIRED' ? 'expirado' : 'cancelado'} na maquininha. Tente de novo ou use outra forma.</p>}
        <Button variant="secondary" size="sm" loading={loading} onClick={() => { setCharge(undefined); create(); }}><CreditCard className="h-4 w-4" /> Cobrar {brl(amount)} na maquininha</Button>
      </div>
    );
  }
  return (
    <div className="space-y-2 rounded-lg border border-base p-3 text-sm">
      <div className="flex items-center justify-between"><span>{method === 'DEBIT_CARD' ? 'Débito' : `Crédito${installments > 1 ? ` ${installments}x` : ''}`} · {brl(cur.amount)}</span><StatusBadge status={cur.status} /></div>
      {cur.status === 'PENDING' && <p className="flex items-center gap-2 text-xs text-muted"><RefreshCw className="h-3.5 w-3.5 animate-spin" /> Valor enviado para a maquininha. Peça para o cliente aproximar, inserir ou passar o cartão…</p>}
      {cur.status === 'CONFIRMED' && <p className="text-xs text-success">Aprovado{cur.cardBrand ? ` · ${cur.cardBrand}` : ''}.</p>}
      {cur.sandbox && <p className="text-xs text-warning">Credenciais de TESTE do Mercado Pago — nenhum valor real é cobrado.</p>}
      {cur.status === 'PENDING' && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => act('cancel')}>Cancelar cobrança</Button>
          {cur.sandbox && <Button size="sm" variant="ghost" onClick={() => act('simulate', { status: 'processed' })}>Simular aprovação</Button>}
          {cur.sandbox && <Button size="sm" variant="ghost" onClick={() => act('simulate', { status: 'failed' })}>Simular recusa</Button>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- iFood

/** Configurações › Integrações › iFood (empresa informa a loja). */
export function IfoodCard() {
  const { data, refetch } = useQuery({ queryKey: ['ifood-integration'], queryFn: () => api('/integrations/ifood'), refetchInterval: 30_000 });
  const [merchantId, setMerchantId] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);
  const connect = useAction(() => api('/integrations/ifood', { method: 'PUT', body: { merchantId, autoConfirm: true } }), { success: 'Loja do iFood conectada', onSuccess: () => { setMerchantId(''); refetch(); } });
  const save = useAction((body: any) => api('/integrations/ifood', { method: 'PATCH', body }), { success: 'Configuração salva', onSuccess: () => refetch() });
  const reprocess = useAction((id: string) => api(`/integrations/ifood/events/${id}/reprocess`, { body: {} }), { success: 'Reprocessado', invalidate: ['orders'], onSuccess: () => refetch() });
  const link = useAction((v: { itemName: string; productId: string }) => api('/integrations/ifood/links', { body: v }), { success: 'Item vinculado', invalidate: ['orders'], onSuccess: () => refetch() });
  const unlink = useAction((id: string) => api(`/integrations/ifood/links/${id}`, { method: 'DELETE' }), { success: 'Vínculo removido', onSuccess: () => refetch() });
  const remove = useAction(() => api('/integrations/ifood', { method: 'DELETE' }), { success: 'Integração removida', onSuccess: () => { setConfirmOff(false); refetch(); } });
  if (!data) return null;
  return (
    <Card title={<span className="flex items-center gap-2"><ShoppingBag className="h-4 w-4 text-red-600" /> iFood — pedidos automáticos</span>}
      actions={data.connected ? (data.enabled ? (data.lastError ? <Badge tone="yellow">Atenção</Badge> : <Badge tone="green">Recebendo pedidos</Badge>) : <Badge>Desativado</Badge>) : <Badge>{data.available ? 'Não conectado' : 'Em breve'}</Badge>}>
      <p className="mb-3 text-sm text-muted">
        Os pedidos do iFood entram sozinhos na Central de pedidos, com itens, endereço e pagamento. São confirmados no iFood automaticamente (o iFood cancela pedidos não confirmados em 8 minutos) e, quando você marca “saiu para entrega” ou cancela na central, o iFood é avisado.
      </p>
      {!data.available && <p className="text-sm text-warning">A integração com o iFood está em homologação junto ao iFood e será liberada em breve.</p>}
      {data.available && !data.connected && (
        <div className="space-y-3">
          <Steps>
            <li>No <a className="text-brand" href="https://portal.ifood.com.br" target="_blank" rel="noreferrer">Portal do Parceiro <ExternalLink className="inline h-3 w-3" /></a>, abra <b>Apps</b> e autorize o aplicativo <b>DistribuiFlow</b> para a sua loja.</li>
            <li>Copie o <b>ID da loja</b> (Perfil › Loja; código de 36 caracteres) e cole abaixo.</li>
            <li>Os itens são reconhecidos pelo <b>código PDV</b> do cardápio (igual ao SKU) ou pelo código de barras. Item não reconhecido aparece aqui para você <b>vincular a um produto</b> uma única vez.</li>
          </Steps>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="ID da loja no iFood"><Input className="w-96 font-mono text-xs" value={merchantId} onChange={(e) => setMerchantId(e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></Field>
            <Button loading={connect.isPending} disabled={merchantId.trim().length !== 36} onClick={() => connect.mutate(undefined)}>Conectar loja</Button>
          </div>
          <ErrorBox error={connect.error} />
        </div>
      )}
      {data.connected && (
        <div className="space-y-3 text-sm">
          <p>Loja: <code className="text-xs">{data.merchantId}</code>{data.lastCheckAt && <span className="text-muted"> · última leitura {date(data.lastCheckAt, true)}</span>}{data.pending > 0 && <span className="text-muted"> · {data.pending} evento(s) na fila</span>}</p>
          {data.lastError && <p className="rounded bg-amber-50 p-2 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{data.lastError}</p>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={data.autoConfirm} onChange={(e) => save.mutate({ autoConfirm: e.target.checked })} /> Confirmar automaticamente no iFood (recomendado; senão confirme pela central em até 8 minutos)</label>
          {data.errors?.length > 0 && (
            <div className="rounded-lg border border-danger/40 p-3">
              <p className="mb-2 font-medium text-danger">Pedidos que não entraram na central</p>
              <ul className="space-y-2">
                {data.errors.map((e: any) => (
                  <li key={e.id} className="space-y-2 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="flex-1">{date(e.eventAt, true)} · {e.missing?.length ? 'Itens sem produto vinculado:' : e.error}</span>
                      <Button size="sm" variant="secondary" loading={reprocess.isPending} onClick={() => reprocess.mutate(e.id)}>Reprocessar</Button>
                    </div>
                    {e.missing?.map((m: any) => (
                      <div key={m.key} className="grid items-center gap-2 rounded bg-surface-2 p-2 md:grid-cols-2">
                        <span><b>{m.name}</b>{m.code && <span className="text-muted"> · código {m.code}</span>}</span>
                        <ProductPicker placeholder="Vincular a qual produto?" onPick={(p) => link.mutate({ itemName: m.name, productId: p.id })} />
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.links?.length > 0 && (
            <div className="rounded-lg border border-base p-3">
              <p className="mb-2 font-medium">Itens do iFood vinculados a produtos</p>
              <p className="mb-2 text-xs text-muted">O item é reconhecido pelo nome. Antes do vínculo, vale o código PDV do cardápio (igual ao SKU) ou o código de barras.</p>
              <ul className="space-y-1 text-xs">
                {data.links.map((l: any) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{l.itemName} → <b>{l.product ? `${l.product.sku} · ${l.product.description}` : 'produto removido'}</b></span>
                    <Button size="sm" variant="ghost" loading={unlink.isPending} onClick={() => unlink.mutate(l.id)}>Remover</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate({ enabled: !data.enabled })}>{data.enabled ? 'Pausar recebimento' : 'Retomar recebimento'}</Button>
            <Button variant="ghost" onClick={() => setConfirmOff(true)}>Desconectar loja</Button>
          </div>
        </div>
      )}
      <ConfirmDialog open={confirmOff} danger title="Desconectar loja do iFood" confirmLabel="Desconectar" loading={remove.isPending} onClose={() => setConfirmOff(false)} onConfirm={() => remove.mutate(undefined)}
        message="Novos pedidos do iFood deixam de entrar na central. Pedidos já lançados continuam lá." />
    </Card>
  );
}

/** Painel da plataforma › credenciais do aplicativo centralizado do iFood. */
export function IfoodPlatformCard() {
  const { data, refetch } = useQuery({ queryKey: ['p-ifood'], queryFn: () => api('/platform/settings/ifood') });
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const save = useAction(() => api('/platform/settings/ifood', { method: 'PUT', body: { clientId, clientSecret } }), { success: 'Credenciais do iFood salvas', onSuccess: () => { setClientId(''); setClientSecret(''); refetch(); } });
  const remove = useAction(() => api('/platform/settings/ifood', { method: 'DELETE' }), { success: 'Credenciais removidas', onSuccess: () => refetch() });
  if (!data) return null;
  return (
    <Card title="iFood — aplicativo da plataforma" actions={data.configured ? <Badge tone="green">Ativo</Badge> : <Badge tone="yellow">Não configurado</Badge>}>
      <p className="mb-3 text-sm text-muted">
        Aplicativo <b>centralizado</b> do DistribuiFlow no iFood Developer (uma credencial atende todas as lojas). Com ele configurado, as empresas conectam a loja em Configurações › Integrações e os pedidos passam a ser lidos a cada 30 segundos.
        {data.configured && <> Lojas conectadas: <b>{data.stores}</b>{data.errors > 0 && <> · eventos com erro: <b>{data.errors}</b></>}.</>}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="clientId"><Input className="w-64" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={data.clientId ?? ''} /></Field>
        <Field label="clientSecret"><Input type="password" className="w-64" autoComplete="off" spellCheck={false} value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} /></Field>
        <Button loading={save.isPending} disabled={clientId.trim().length < 8 || clientSecret.trim().length < 8} onClick={() => save.mutate(undefined)}>Validar e salvar</Button>
        {data.configured && <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>Remover</Button>}
      </div>
      <ErrorBox error={save.error} />
      {data.configured && (
        <div className="mt-4 rounded-lg border border-base p-3 text-sm">
          <p className="mb-1 font-medium">Webhook (pedidos na hora)</p>
          <p className="mb-3 text-muted">No iFood Developer, abra <b>Meus aplicativos</b> › o aplicativo › <b>Webhook</b>, ative, cole a URL abaixo e use <b>Testar conexão</b>. Os pedidos passam a chegar em segundos; a consulta a cada 30 s continua como reserva.</p>
          <CopyField label="URL do webhook" value={data.webhookUrl} />
        </div>
      )}
      {data.updatedAt && <p className="mt-2 text-xs text-muted">Atualizado em {date(data.updatedAt, true)}. O segredo fica cifrado e não é exibido.</p>}
    </Card>
  );
}

