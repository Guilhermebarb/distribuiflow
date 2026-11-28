'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { CnpjInput } from '@/components/lookup-fields';
import { Button, ErrorBox, Field, Input, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { LEGAL } from '@/lib/legal';
import { BUSINESS_MODULES } from '@distribuiflow/shared';

const SEGMENTS = ['Bebidas', 'Gás e água', 'Alimentos', 'Produtos de limpeza', 'Embalagens e descartáveis', 'Materiais elétricos', 'Materiais hidráulicos', 'Cosméticos', 'Higiene', 'Atacado diversos', 'Outros'];

const schema = z
  .object({
    legalName: z.string().min(2, 'Informe a razão social'),
    tradeName: z.string().optional(),
    document: z.string().optional(),
    segment: z.string().optional(),
    name: z.string().min(2, 'Informe seu nome'),
    email: z.string().email('E-mail inválido'),
    password: z.string().min(8, 'Mínimo de 8 caracteres').regex(/[A-Za-z]/, 'Inclua letras').regex(/\d/, 'Inclua números'),
    confirm: z.string(),
    terms: z.boolean().refine((v) => v, 'É necessário aceitar os termos'),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'As senhas não conferem' });

export default function RegisterPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>();
  const { register, handleSubmit, formState, setValue, watch, getValues } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { terms: false } });
  const e = formState.errors;
  const [mods, setMods] = useState({ counter: true, delivery: true, wholesale: false, field: false });
  const noMod = !mods.counter && !mods.delivery && !mods.wholesale && !mods.field;
  // Indique e ganhe: código vindo do link (?indicacao=) ou guardado pelo site nesta sessão
  const [referral, setReferral] = useState('');
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      setReferral((q.get('indicacao') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12));
    } catch { /* sem parâmetros */ }
  }, []);

  const onSubmit = handleSubmit(async (v) => {
    setError(undefined);
    if (noMod) return;
    try {
      await api('/auth/register', {
        body: {
          company: { legalName: v.legalName, tradeName: v.tradeName || undefined, document: v.document?.replace(/\D/g, '') || undefined, segment: v.segment || undefined },
          owner: { name: v.name, email: v.email, password: v.password },
          termsVersion: LEGAL.version,
          modules: mods,
          // Origem do cadastro (contagem agregada): vem do site em ?origem= ou de campanhas em ?utm_source=
          referralCode: referral || undefined,
          source: (() => { try { const q = new URLSearchParams(window.location.search); return (q.get('origem') || q.get('utm_source') || '').slice(0, 40) || undefined; } catch { return undefined; } })(),
        },
      });
      await qc.invalidateQueries();
      router.push('/boas-vindas');
    } catch (err) {
      setError(err);
    }
  });

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div>
        <h1 className="text-2xl font-semibold">Cadastrar empresa</h1>
        <p className="text-sm text-muted">14 dias de avaliação no plano Essencial. Sem cartão.</p>
      </div>
      {referral && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">🎁 Você veio por indicação (código <b className="font-mono">{referral}</b>): ao assinar, você ganha <b>1 mês grátis</b>.</p>}
      <ErrorBox error={error} />
      <fieldset className="space-y-3">
        <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Empresa</legend>
        <Field label="Razão social" error={e.legalName?.message}><Input {...register('legalName')} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nome fantasia"><Input {...register('tradeName')} /></Field>
          <Field label="CNPJ" hint="Preenche a razão social automaticamente">
            <CnpjInput allowCpf={false} value={watch('document') ?? ''} onChange={(v) => setValue('document', v)} onData={(d, ow) => {
              if (ow || !getValues('legalName')) setValue('legalName', d.legalName, { shouldValidate: true });
              if (d.tradeName && (ow || !getValues('tradeName'))) setValue('tradeName', d.tradeName);
            }} />
          </Field>
        </div>
        <Field label="Segmento">
          <Select {...register('segment')}><option value="">Selecione…</option>{SEGMENTS.map((s) => <option key={s}>{s}</option>)}</Select>
        </Field>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Como sua empresa vende? (marque todos)</legend>
        {BUSINESS_MODULES.map((m) => (
          <label key={m.key} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm ${mods[m.key] ? 'border-brand bg-brand/5' : 'border-base'}`}>
            <input type="checkbox" className="mt-1" checked={mods[m.key]} onChange={(ev) => setMods({ ...mods, [m.key]: ev.target.checked })} />
            <span><span className="font-medium">{m.label}</span><span className="block text-xs text-muted">{m.hint}</span></span>
          </label>
        ))}
        {noMod ? <p className="text-xs text-danger">Marque pelo menos uma opção.</p> : <p className="text-xs text-muted">O menu mostra só o que você usa. Dá para mudar depois em Configurações › Módulos.</p>}
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Proprietário</legend>
        <Field label="Seu nome" error={e.name?.message}><Input {...register('name')} /></Field>
        <Field label="E-mail" error={e.email?.message}><Input type="email" autoComplete="email" {...register('email')} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Senha" error={e.password?.message}><Input type="password" autoComplete="new-password" {...register('password')} /></Field>
          <Field label="Confirmar senha" error={e.confirm?.message}><Input type="password" autoComplete="new-password" {...register('confirm')} /></Field>
        </div>
      </fieldset>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" {...register('terms')} />
        <span>Li e aceito os <Link href="/termos" target="_blank" className="text-brand hover:underline">Termos de Uso</Link>, a <Link href="/privacidade" target="_blank" className="text-brand hover:underline">Política de Privacidade</Link> e o <Link href="/tratamento-de-dados" target="_blank" className="text-brand hover:underline">Acordo de Tratamento de Dados (LGPD)</Link>.{e.terms && <span className="block text-xs text-danger">{e.terms.message}</span>}</span>
      </label>
      <Button type="submit" className="w-full" loading={formState.isSubmitting}>Criar conta</Button>
      <p className="text-center text-sm">Já tem conta? <Link href="/login" className="text-brand hover:underline">Entrar</Link></p>
    </form>
  );
}
