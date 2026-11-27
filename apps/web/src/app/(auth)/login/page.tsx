'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button, ErrorBox, Field, Input, useToast } from '@/components/ui';
import { api } from '@/lib/api';

const schema = z.object({ email: z.string().email('E-mail inválido'), password: z.string().min(1, 'Informe a senha') });

function SecondStep({ mfaToken, onDone, onRestart }: { mfaToken: string; onDone: (r: any) => void; onRestart: () => void }) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<any>();
  const valid = recovery ? code.replace(/[^a-z0-9]/gi, '').length === 8 : code.length === 6;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setLoading(true);
    setError(undefined);
    try {
      onDone(await api('/auth/mfa/verify', { body: { mfaToken, code } }));
    } catch (err: any) {
      setError(err);
      setCode('');
      if (['MFA_EXPIRED', 'MFA_TOO_MANY'].includes(err?.code)) setTimeout(onRestart, 2500);
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <ShieldCheck className="mb-2 h-8 w-8 text-brand" />
        <h1 className="text-2xl font-semibold">Verificação em duas etapas</h1>
        <p className="text-sm text-muted">{recovery ? 'Digite um dos seus códigos de recuperação (cada um funciona uma vez).' : 'Abra o aplicativo autenticador e digite o código de 6 dígitos.'}</p>
      </div>
      <ErrorBox error={error} />
      {recovery ? (
        <Field label="Código de recuperação">
          <Input autoFocus autoComplete="off" placeholder="xxxx-xxxx" value={code} onChange={(e) => setCode(e.target.value.trim())} className="font-mono" />
        </Field>
      ) : (
        <Field label="Código do aplicativo">
          <Input autoFocus inputMode="numeric" autoComplete="one-time-code" placeholder="000000" maxLength={6} value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} className="text-center font-mono text-2xl tracking-[0.5em]" />
        </Field>
      )}
      <Button type="submit" className="w-full" loading={loading} disabled={!valid}>Verificar</Button>
      <div className="flex justify-between text-sm">
        <button type="button" className="text-brand hover:underline" onClick={() => { setRecovery(!recovery); setCode(''); setError(undefined); }}>
          {recovery ? 'Usar o código do aplicativo' : 'Perdi o celular: usar código de recuperação'}
        </button>
        <button type="button" className="text-muted hover:underline" onClick={onRestart}>Voltar</button>
      </div>
    </form>
  );
}

function LoginInner() {
  const router = useRouter();
  const params = useSearchParams();
  const [idleOut, setIdleOut] = useState(false);
  useEffect(() => { try { if (sessionStorage.getItem('df-idle-out')) { setIdleOut(true); sessionStorage.removeItem('df-idle-out'); } } catch {} }, []);
  const qc = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<unknown>();
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const { register, handleSubmit, formState, reset } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });

  async function finish(r?: any) {
    if (r?.remainingRecoveryCodes !== undefined) toast.error(new Error(`Você usou um código de recuperação. Restam ${r.remainingRecoveryCodes}. Gere novos em Configurações › Segurança.`));
    await qc.invalidateQueries();
    const next = params.get('next');
    router.push(next && next.startsWith('/') && !next.startsWith('//') ? next : '/boas-vindas');
  }

  const onSubmit = handleSubmit(async (v) => {
    setError(undefined);
    try {
      const r = await api('/auth/login', { body: v });
      if (r.mfaRequired) setMfaToken(r.mfaToken);
      else await finish();
    } catch (e) {
      setError(e);
    }
  });

  if (mfaToken) return <SecondStep mfaToken={mfaToken} onDone={finish} onRestart={() => { setMfaToken(null); reset({ email: '', password: '' }); }} />;

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate>
      <div>
        <h1 className="text-2xl font-semibold">Entrar</h1>
        <p className="text-sm text-muted">Acesse o ambiente da sua empresa.</p>
      </div>
      {idleOut && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">Você saiu automaticamente por falta de uso. Entre de novo para continuar.</p>}
      <ErrorBox error={error} />
      <Field label="E-mail" error={formState.errors.email?.message}>
        <Input type="email" autoComplete="username" autoFocus {...register('email')} />
      </Field>
      <Field label="Senha" error={formState.errors.password?.message}>
        <Input type="password" autoComplete="current-password" {...register('password')} />
      </Field>
      <Button type="submit" className="w-full" loading={formState.isSubmitting}>Entrar</Button>
      <div className="flex justify-between text-sm">
        <Link href="/esqueci-senha" className="text-brand hover:underline">Esqueci minha senha</Link>
        <Link href="/cadastro" className="text-brand hover:underline">Cadastrar empresa</Link>
      </div>
    </form>
  );
}

export default function LoginPage() {
  return <Suspense><LoginInner /></Suspense>;
}
