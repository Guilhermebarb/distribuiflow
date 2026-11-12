'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Button, ErrorBox, Field, Input } from '@/components/ui';
import { api } from '@/lib/api';

export default function ForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(undefined);
    try {
      await api('/auth/forgot-password', { body: { email } });
      setSent(true);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Recuperar senha</h1>
        <p className="text-sm text-muted">Enviaremos um link temporário (válido por 30 minutos).</p>
      </div>
      <ErrorBox error={error} />
      {sent ? (
        <p className="rounded-lg bg-green-50 p-3 text-sm text-green-800 dark:bg-green-950/40 dark:text-green-300">Se o e-mail estiver cadastrado, você receberá as instruções em instantes.</p>
      ) : (
        <>
          <Field label="E-mail"><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
          <Button type="submit" className="w-full" loading={loading}>Enviar link</Button>
        </>
      )}
      <Link href="/login" className="block text-center text-sm text-brand hover:underline">Voltar ao login</Link>
    </form>
  );
}
