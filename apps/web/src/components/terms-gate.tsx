'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { LEGAL } from '@/lib/legal';
import { useMe } from './providers';
import { Button, ErrorBox } from './ui';

/**
 * Pede o (novo) aceite dos termos a quem ainda não aceitou a versão vigente — por exemplo, usuários
 * criados pelo proprietário ou após uma atualização dos textos. Só atua com os textos publicados (LEGAL.ready).
 */
export function TermsGate() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  if (!LEGAL.ready || !me || me.user.termsVersion === LEGAL.version) return null;
  const updated = !!me.user.termsVersion;
  const accept = async () => {
    setBusy(true); setError(undefined);
    try { await api('/auth/accept-terms', { body: { version: LEGAL.version } }); await qc.invalidateQueries({ queryKey: ['me'] }); }
    catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="terms-title">
      <div className="w-full max-w-lg space-y-4 rounded-xl bg-surface p-6 shadow-xl">
        <h2 id="terms-title" className="text-lg font-semibold">{updated ? 'Nossos termos foram atualizados' : 'Termos de uso e privacidade'}</h2>
        <p className="text-sm text-muted">Para continuar usando o DistribuiFlow, leia e aceite os documentos abaixo (versão {LEGAL.version}).</p>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li><Link href="/termos" target="_blank" className="text-brand hover:underline">Termos de Uso</Link></li>
          <li><Link href="/privacidade" target="_blank" className="text-brand hover:underline">Política de Privacidade</Link></li>
          <li><Link href="/tratamento-de-dados" target="_blank" className="text-brand hover:underline">Acordo de Tratamento de Dados (LGPD)</Link></li>
        </ul>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> Li e aceito os documentos acima.</label>
        <ErrorBox error={error} />
        <Button className="w-full" disabled={!checked} loading={busy} onClick={accept}>Aceitar e continuar</Button>
      </div>
    </div>
  );
}
