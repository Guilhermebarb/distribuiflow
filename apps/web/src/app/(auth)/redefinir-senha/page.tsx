'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Button, ErrorBox, Field, Input } from '@/components/ui';
import { api } from '@/lib/api';

function ResetForm() {
  const token = useSearchParams().get('token') ?? '';
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setError(new Error('As senhas não conferem'));
    setLoading(true);
    setError(undefined);
    try {
      await api('/auth/reset-password', { body: { token, password } });
      router.push('/login');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  if (!token) return <ErrorBox error={new Error('Link inválido. Solicite uma nova recuperação de senha.')} />;
  return (
    <form onSubmit={submit} className="space-y-5">
      <h1 className="text-2xl font-semibold">Definir nova senha</h1>
      <ErrorBox error={error} />
      <Field label="Nova senha" hint="Mínimo de 8 caracteres, com letras e números."><Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <Field label="Confirmar senha"><Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      <Button type="submit" className="w-full" loading={loading}>Salvar nova senha</Button>
      <p className="text-xs text-muted">Por segurança, todas as sessões abertas serão encerradas.</p>
      <Link href="/login" className="block text-center text-sm text-brand hover:underline">Voltar ao login</Link>
    </form>
  );
}

export default function ResetPage() {
  return <Suspense><ResetForm /></Suspense>;
}
