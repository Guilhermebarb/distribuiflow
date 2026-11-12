'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button, ErrorBox, Field, Input } from '@/components/ui';
import { api } from '@/lib/api';

const schema = z.object({ email: z.string().email('E-mail inválido'), password: z.string().min(1, 'Informe a senha') });

export default function LoginPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>();
  const { register, handleSubmit, formState } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });

  const onSubmit = handleSubmit(async (v) => {
    setError(undefined);
    try {
      await api('/auth/login', { body: v });
      await qc.invalidateQueries();
      router.push('/boas-vindas');
    } catch (e) {
      setError(e);
    }
  });

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate>
      <div>
        <h1 className="text-2xl font-semibold">Entrar</h1>
        <p className="text-sm text-muted">Acesse o ambiente da sua empresa.</p>
      </div>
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
