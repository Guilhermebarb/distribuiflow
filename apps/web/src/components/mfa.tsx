'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, KeyRound, ShieldCheck, ShieldOff, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { Badge, Button, Card, ErrorBox, Field, Input, Modal, Spinner, useToast } from './ui';

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const toast = useToast();
  const [saved, setSaved] = useState(false);
  const text = `DistribuiFlow — códigos de recuperação da verificação em duas etapas\nGerados em ${new Date().toLocaleString('pt-BR')}\nCada código funciona UMA vez. Guarde em local seguro.\n\n${codes.join('\n')}\n`;
  function downloadTxt() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    Object.assign(document.createElement('a'), { href: url, download: 'distribuiflow-codigos-recuperacao.txt' }).click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="space-y-3">
      <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        <b>Guarde estes códigos agora.</b> Eles permitem entrar se você perder o celular. Cada um funciona uma única vez e <b>não serão mostrados de novo</b>.
      </p>
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-surface-2 p-4 font-mono text-sm">
        {codes.map((c) => <span key={c}>{c}</span>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => { navigator.clipboard?.writeText(codes.join('\n')); toast.success('Códigos copiados'); }}><Copy className="h-4 w-4" /> Copiar</Button>
        <Button variant="secondary" onClick={downloadTxt}><Download className="h-4 w-4" /> Baixar .txt</Button>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> Guardei os códigos em local seguro</label>
      <Button disabled={!saved} onClick={onDone}>Concluir</Button>
    </div>
  );
}

/** Gestão da verificação em duas etapas da conta do usuário logado. */
export function MfaManager({ onEnabled }: { onEnabled?: () => void }) {
  const qc = useQueryClient();
  const { data: status, isLoading, refetch } = useQuery({ queryKey: ['mfa'], queryFn: () => api('/auth/mfa') });
  const [setup, setSetup] = useState<any>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState<null | 'disable' | 'regenerate'>(null);
  const [password, setPassword] = useState('');
  const [confirmCode, setConfirmCode] = useState('');

  const start = useAction(() => api('/auth/mfa/setup', { body: {} }), { onSuccess: (r) => { setSetup(r); setCode(''); } });
  const enable = useAction(() => api('/auth/mfa/enable', { body: { code } }), {
    success: 'Verificação em duas etapas ativada',
    onSuccess: (r: any) => { setSetup(null); setCodes(r.recoveryCodes); refetch(); qc.invalidateQueries({ queryKey: ['me'] }); },
  });
  const disable = useAction(() => api('/auth/mfa/disable', { body: { password, code: confirmCode } }), {
    success: 'Verificação em duas etapas desativada',
    onSuccess: () => { setConfirm(null); setPassword(''); setConfirmCode(''); refetch(); },
  });
  const regenerate = useAction(() => api('/auth/mfa/recovery-codes', { body: { password, code: confirmCode } }), {
    success: 'Novos códigos gerados — os anteriores deixaram de valer',
    onSuccess: (r: any) => { setConfirm(null); setPassword(''); setConfirmCode(''); setCodes(r.recoveryCodes); refetch(); },
  });

  if (isLoading || !status) return <Spinner />;
  if (codes) return <Card title="Códigos de recuperação"><RecoveryCodes codes={codes} onDone={() => { setCodes(null); onEnabled?.(); }} /></Card>;

  return (
    <Card title={<span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4" /> Verificação em duas etapas (2FA)</span>}
      actions={status.enabled ? <Badge tone="green">Ativa</Badge> : <Badge tone={status.requiredByPolicy ? 'red' : 'yellow'}>{status.requiredByPolicy ? 'Obrigatória — inativa' : 'Inativa'}</Badge>}>
      {status.enabled ? (
        <div className="space-y-3 text-sm">
          <p>Ativa desde {date(status.enabledAt, true)}. No login, além da senha, é pedido o código de 6 dígitos do aplicativo autenticador.</p>
          <p className={status.recoveryCodesLeft <= 3 ? 'text-danger' : 'text-muted'}>Códigos de recuperação restantes: <b>{status.recoveryCodesLeft}</b>{status.recoveryCodesLeft <= 3 ? ' — gere novos códigos.' : ''}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setConfirm('regenerate')}><KeyRound className="h-4 w-4" /> Gerar novos códigos de recuperação</Button>
            <Button variant="ghost" onClick={() => setConfirm('disable')} disabled={status.requiredByPolicy} title={status.requiredByPolicy ? 'Seu perfil exige 2FA' : undefined}><ShieldOff className="h-4 w-4" /> Desativar</Button>
          </div>
          {status.requiredByPolicy && <p className="text-xs text-muted">Seu perfil exige 2FA, por isso não é possível desativar. Ao trocar de celular, configure o novo aparelho usando um código de recuperação ou peça a redefinição a um administrador.</p>}
        </div>
      ) : setup ? (
        <div className="grid gap-4 md:grid-cols-[240px_1fr]">
          <div className="flex flex-col items-center gap-2">
            <img src={setup.qrCode} alt="QR Code para o aplicativo autenticador" className="h-56 w-56 rounded-lg bg-white p-2" />
            <p className="text-center text-xs text-muted">Não consegue ler? Digite a chave:</p>
            <code className="break-all text-center text-xs">{setup.secret}</code>
          </div>
          <div className="space-y-3 text-sm">
            <ol className="list-decimal space-y-1 pl-5">
              <li>Instale um aplicativo autenticador: Google Authenticator, Microsoft Authenticator, Authy ou 1Password.</li>
              <li>No aplicativo, toque em <b>adicionar conta</b> e leia o QR Code.</li>
              <li>Digite abaixo o código de 6 dígitos que aparece.</li>
            </ol>
            <Field label="Código do aplicativo">
              <Input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="000000" value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                onKeyDown={(e) => { if (e.key === 'Enter' && code.length === 6) enable.mutate(undefined); }} className="max-w-40 text-center font-mono text-lg tracking-widest" />
            </Field>
            <ErrorBox error={enable.error} />
            <div className="flex gap-2">
              <Button loading={enable.isPending} disabled={code.length !== 6} onClick={() => enable.mutate(undefined)}>Ativar</Button>
              <Button variant="ghost" onClick={() => setSetup(null)}>Cancelar</Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          <p>Proteja sua conta: além da senha, o login pede um código que muda a cada 30 segundos no seu celular. Mesmo que alguém descubra sua senha, não consegue entrar.</p>
          {status.requiredByPolicy && <p className="font-medium text-danger">Seu perfil exige a verificação em duas etapas para acessar o sistema.</p>}
          <Button loading={start.isPending} onClick={() => start.mutate(undefined)}><Smartphone className="h-4 w-4" /> Configurar agora</Button>
        </div>
      )}
      <Modal open={!!confirm} onClose={() => setConfirm(null)} title={confirm === 'disable' ? 'Desativar verificação em duas etapas' : 'Gerar novos códigos de recuperação'}
        footer={<Button variant={confirm === 'disable' ? 'danger' : 'primary'} loading={disable.isPending || regenerate.isPending} disabled={!password || confirmCode.length < 6}
          onClick={() => (confirm === 'disable' ? disable.mutate(undefined) : regenerate.mutate(undefined))}>Confirmar</Button>}>
        <div className="space-y-3">
          <Field label="Senha atual"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="Código do aplicativo (ou um código de recuperação)"><Input autoComplete="one-time-code" value={confirmCode} onChange={(e) => setConfirmCode(e.target.value.trim())} /></Field>
          <ErrorBox error={disable.error || regenerate.error} />
        </div>
      </Modal>
    </Card>
  );
}
