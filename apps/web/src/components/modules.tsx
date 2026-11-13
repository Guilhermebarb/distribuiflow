'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutGrid } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { Button, Card, ErrorBox } from './ui';

/** Configurações › Módulos: o que a empresa usa. Desligar só esconde do menu; nada é apagado. */
export function ModulesCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['settings-modules'], queryFn: () => api('/settings/modules') });
  const [mods, setMods] = useState<Record<string, boolean> | null>(null);
  useEffect(() => { if (data && !mods) setMods(data.modules); }, [data]); // eslint-disable-line
  const save = useAction(() => api('/settings/modules', { method: 'PUT', body: mods }), {
    success: 'Módulos salvos: o menu foi atualizado', onSuccess: () => { qc.invalidateQueries({ queryKey: ['me'] }); qc.invalidateQueries({ queryKey: ['settings-modules'] }); qc.invalidateQueries({ queryKey: ['onboarding'] }); },
  });
  if (!data || !mods) return null;
  const none = !Object.values(mods).some(Boolean);
  const changed = JSON.stringify(mods) !== JSON.stringify(data.modules);
  return (
    <Card title={<span className="flex items-center gap-2"><LayoutGrid className="h-4 w-4" /> Como sua empresa vende</span>}>
      <p className="mb-4 text-sm text-muted">
        O menu, os atalhos e os primeiros passos mostram só o que você usa. Desligar <b>apenas esconde</b>: nenhum dado é apagado e dá para religar quando quiser. Recursos fora do seu plano continuam indicando o plano necessário.
      </p>
      <div className="space-y-2">
        {data.catalog.map((m: any) => (
          <label key={m.key} className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-3 text-sm ${mods[m.key] ? 'border-brand bg-brand/5' : 'border-base'}`}>
            <input type="checkbox" className="mt-1" checked={!!mods[m.key]} onChange={(e) => setMods({ ...mods, [m.key]: e.target.checked })} />
            <span><span className="font-medium">{m.label}</span><span className="block text-xs text-muted">{m.hint}</span></span>
          </label>
        ))}
      </div>
      {none && <p className="mt-2 text-xs text-danger">Marque pelo menos uma opção.</p>}
      <div className="mt-4 flex items-center gap-3">
        <Button disabled={none || !changed} loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>
        {!data.chosen && <span className="text-xs text-muted">Sua empresa ainda não escolheu: tudo está ligado.</span>}
      </div>
      <ErrorBox error={save.error} />
    </Card>
  );
}
