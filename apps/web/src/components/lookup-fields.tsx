'use client';
import { Loader2, Search } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { cn, maskCpfCnpj } from '@/lib/format';
import { Badge, Input, useToast } from './ui';

export interface CnpjResult {
  cnpj: string;
  legalName: string;
  tradeName: string | null;
  status: string | null;
  active: boolean;
  mainActivity: string | null;
  simplesNacional: boolean | null;
  phone: string | null;
  email: string | null;
  address: { zipCode: string | null; street: string | null; number: string | null; complement: string | null; district: string | null; city: string | null; state: string | null };
  source: string;
}
export interface CepResult { zipCode: string; street: string | null; district: string | null; city: string | null; state: string | null; source: string }

const maskCep = (v: string) => v.replace(/\D/g, '').slice(0, 8).replace(/(\d{5})(\d)/, '$1-$2');

/**
 * Campo de CNPJ/CPF com consulta à base pública da Receita.
 * - Botão "Buscar" (ou Enter): sobrescreve os campos com os dados oficiais.
 * - Ao completar 14 dígitos: consulta automática que só preenche campos vazios.
 * Se o serviço estiver fora do ar, o cadastro continua manual.
 */
export function CnpjInput({ value, onChange, onData, disabled, allowCpf = true }: {
  value: string; onChange: (v: string) => void; onData: (d: CnpjResult, overwrite: boolean) => void; disabled?: boolean; allowCpf?: boolean;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [info, setInfo] = useState<CnpjResult | null>(null);
  const last = useRef('');
  const digits = value.replace(/\D/g, '');

  async function lookup(overwrite: boolean) {
    if (digits.length !== 14) {
      if (overwrite) toast.error(new Error('A consulta automática é feita apenas para CNPJ (14 dígitos)'));
      return;
    }
    if (!overwrite && last.current === digits) return;
    last.current = digits;
    setLoading(true);
    try {
      const d = await api<CnpjResult>(`/lookup/cnpj/${digits}`);
      setInfo(d);
      onData(d, overwrite);
      if (!d.active) toast.error(new Error(`Atenção: situação cadastral ${d.status ?? 'irregular'} na Receita Federal`));
      else if (overwrite) toast.success('Dados preenchidos a partir da Receita Federal');
    } catch (e) {
      setInfo(null);
      if (overwrite) toast.error(e);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <div className="flex gap-1">
        <Input
          inputMode="numeric" disabled={disabled} value={maskCpfCnpj(value)}
          placeholder={allowCpf ? 'CNPJ ou CPF' : '00.000.000/0000-00'}
          onChange={(e) => {
            const v = e.target.value;
            onChange(v);
            if (v.replace(/\D/g, '').length === 14) void lookupAuto(v);
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); lookup(true); } }}
        />
        <button type="button" disabled={disabled || loading || digits.length !== 14} onClick={() => lookup(true)} title="Buscar dados na Receita Federal"
          className="flex h-10 shrink-0 items-center gap-1 rounded-lg border border-base px-3 text-sm hover:bg-surface-2 disabled:opacity-40">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Buscar
        </button>
      </div>
      {info && (
        <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted">
          <Badge tone={info.active ? 'green' : 'red'}>{info.status ?? '—'}</Badge>
          {info.simplesNacional && <Badge tone="blue">Simples Nacional</Badge>}
          <span className="truncate">{info.mainActivity}</span>
        </p>
      )}
    </div>
  );

  async function lookupAuto(v: string) {
    const d = v.replace(/\D/g, '');
    if (d.length !== 14 || d === last.current) return;
    last.current = d;
    setLoading(true);
    try {
      const r = await api<CnpjResult>(`/lookup/cnpj/${d}`);
      setInfo(r);
      onData(r, false);
      if (!r.active) toast.error(new Error(`Atenção: situação cadastral ${r.status ?? 'irregular'} na Receita Federal`));
    } catch {
      setInfo(null); // consulta automática falha em silêncio; botão Buscar mostra o erro
    } finally {
      setLoading(false);
    }
  }
}

/** Campo de CEP: ao completar 8 dígitos busca o endereço (ViaCEP / BrasilAPI). */
export function CepInput({ value, onChange, onData, disabled, className }: { value: string; onChange: (v: string) => void; onData: (d: CepResult) => void; disabled?: boolean; className?: string }) {
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [msg, setMsg] = useState('');
  async function lookup(v: string) {
    const d = v.replace(/\D/g, '');
    if (d.length !== 8) return;
    setState('loading');
    try {
      onData(await api<CepResult>(`/lookup/cep/${d}`));
      setState('idle');
      setMsg('');
    } catch (e) {
      setState('error');
      setMsg((e as Error).message);
    }
  }
  return (
    <div className={className}>
      <div className="relative">
        <Input inputMode="numeric" disabled={disabled} value={maskCep(value)} placeholder="00000-000"
          onChange={(e) => { onChange(e.target.value.replace(/\D/g, '').slice(0, 8)); if (e.target.value.replace(/\D/g, '').length === 8) lookup(e.target.value); }} />
        {state === 'loading' && <Loader2 className="absolute right-2 top-3 h-4 w-4 animate-spin text-muted" />}
      </div>
      {state === 'error' && <p className={cn('mt-1 text-xs text-danger')}>{msg}</p>}
    </div>
  );
}

/** Aplica o resultado do CNPJ a um objeto de formulário: sobrescreve ou só preenche vazios. */
export function applyCnpj<T extends Record<string, any>>(form: T, d: CnpjResult, overwrite: boolean, map: Partial<Record<keyof T, (d: CnpjResult) => string | null | undefined>>): T {
  const next: Record<string, any> = { ...form };
  for (const [k, fn] of Object.entries(map)) {
    const v = (fn as (d: CnpjResult) => string | null | undefined)(d);
    if (v === null || v === undefined || v === '') continue;
    if (overwrite || !next[k]) next[k] = v;
  }
  return next as T;
}
