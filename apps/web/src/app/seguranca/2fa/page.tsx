'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { Logo } from '@/components/logo';
import { MfaManager } from '@/components/mfa';
import { useMe } from '@/components/providers';
import { Button, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

/** Página isolada (fora do layout administrativo) para quando o 2FA é obrigatório e ainda não foi ativado. */
function Inner() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const { data: me, isLoading } = useMe();
  const next = params.get('next') || '/boas-vindas';
  if (isLoading || !me) return <Spinner />;
  return (
    <main className="mx-auto max-w-3xl p-6">
      <div className="mb-6 flex items-center justify-between">
        <Logo />
        <Button variant="ghost" onClick={async () => { await api('/auth/logout', { body: {} }).catch(() => {}); qc.clear(); router.push('/login'); }}>Sair</Button>
      </div>
      <h1 className="text-xl font-semibold">Verificação em duas etapas</h1>
      <p className="mb-4 text-sm text-muted">
        {params.get('required') ? 'Por segurança, o seu perfil exige verificação em duas etapas. Configure-a para continuar.' : 'Configure o aplicativo autenticador da sua conta.'}
      </p>
      <MfaManager onEnabled={() => { qc.invalidateQueries(); router.push(next); }} />
      {me.user.mfaEnabled && <Button className="mt-4" onClick={() => router.push(next)}>Continuar</Button>}
    </main>
  );
}

export default function MfaPage() {
  return <Suspense><Inner /></Suspense>;
}
