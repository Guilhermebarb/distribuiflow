'use client';
import { useQuery } from '@tanstack/react-query';
import { Mail, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { useMe } from './providers';
import { Badge, Button, Card, ErrorBox, Field, Input } from './ui';

/** Painel da plataforma › E-mail do sistema (SMTP). A senha nunca volta para a tela. */
export function EmailSettingsCard() {
  const { data: me } = useMe();
  const { data, refetch } = useQuery({ queryKey: ['p-email'], queryFn: () => api('/platform/settings/email') });
  const [f, setF] = useState<any>(null);
  const [password, setPassword] = useState('');
  const [to, setTo] = useState('');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (data && !f) {
      setF({
        enabled: data.configured ? data.enabled : true,
        host: data.host, port: String(data.port), secure: data.secure,
        user: data.user || 'suporte@distribuiflow.tech',
        fromAddress: data.fromAddress || 'nao-responda@distribuiflow.tech',
        fromName: data.fromName || 'DistribuiFlow',
        replyTo: data.replyTo || 'suporte@distribuiflow.tech',
      });
    }
  }, [data, f]);
  useEffect(() => { if (me && !to) setTo(me.user.email); }, [me, to]);

  const save = useAction(() => api('/platform/settings/email', { method: 'PUT', body: { ...f, port: Number(f.port), ...(password ? { password } : {}) } }), {
    success: 'Configuração de e-mail salva',
    onSuccess: () => { setPassword(''); setResult(null); refetch(); },
  });
  const test = useAction(() => api('/platform/settings/email/test', { body: { to } }), { onSuccess: (r: any) => setResult(r) });

  if (!f) return null;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Card title={<span className="flex items-center gap-2"><Mail className="h-4 w-4" /> E-mail do sistema</span>}
      actions={data?.configured && data.enabled ? <Badge tone="green">Envio real ativo</Badge> : <Badge tone="yellow">Sem envio real</Badge>}>
      <p className="mb-3 text-sm text-muted">Usado para recuperação de senha e avisos automáticos. Dados do servidor de e-mail da Hostinger já preenchidos; informe a senha da caixa <b>{f.user}</b>.</p>
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Servidor SMTP"><Input value={f.host} onChange={set('host')} /></Field>
        <Field label="Porta" hint="465 com SSL (recomendado) ou 587 com STARTTLS"><Input inputMode="numeric" value={f.port} onChange={set('port')} /></Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={f.secure} onChange={set('secure')} /> Conexão SSL/TLS (porta 465)</label>
        <Field label="Usuário (a caixa de e-mail)"><Input type="email" autoComplete="off" value={f.user} onChange={set('user')} /></Field>
        <Field label="Senha da caixa" hint={data?.hasPassword ? 'Já salva (cifrada). Deixe em branco para manter.' : 'Fica cifrada no banco; nunca é exibida.'}>
          <Input type="password" autoComplete="new-password" value={password} placeholder={data?.hasPassword ? '•••••••• (mantida)' : ''} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <div />
        <Field label="Remetente (endereço)" hint="A caixa ou um alias dela"><Input type="email" value={f.fromAddress} onChange={set('fromAddress')} /></Field>
        <Field label="Remetente (nome)"><Input value={f.fromName} onChange={set('fromName')} /></Field>
        <Field label="Responder para"><Input type="email" value={f.replyTo} onChange={set('replyTo')} /></Field>
        <label className="flex items-center gap-2 text-sm md:col-span-3"><input type="checkbox" checked={f.enabled} onChange={set('enabled')} /> Ativar envio real de e-mails</label>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>
      </div>
      <ErrorBox error={save.error} />
      <div className="mt-5 border-t border-base pt-4">
        <p className="mb-2 text-sm font-medium">Testar envio</p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Enviar para"><Input type="email" value={to} onChange={(e) => setTo(e.target.value)} className="w-72" /></Field>
          <Button variant="secondary" loading={test.isPending} disabled={!to} onClick={() => { setResult(null); test.mutate(undefined); }}><Send className="h-4 w-4" /> Enviar e-mail de teste</Button>
        </div>
        {result && <p className={`mt-2 text-sm ${result.ok ? 'text-success' : 'text-danger'}`}>{result.message}</p>}
        {data?.updatedAt && <p className="mt-2 text-xs text-muted">Última alteração: {date(data.updatedAt, true)}. Salve antes de testar.</p>}
      </div>
    </Card>
  );
}
