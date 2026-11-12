'use client';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Building2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Logo } from '@/components/logo';
import { useMe } from '@/components/providers';
import { Button, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

export default function WelcomePage() {
  const { data: me, isLoading } = useMe();
  const router = useRouter();
  const qc = useQueryClient();

  useEffect(() => {
    if (me && !me.activeTenant && me.user.isPlatformAdmin) router.replace('/plataforma');
  }, [me, router]);

  if (isLoading || !me) return <Spinner />;
  const t = me.activeTenant;
  const home = t?.permissions.includes('dashboard.view') ? '/dashboard' : t?.permissions.includes('sales.create') ? '/pdv' : '/produtos';

  async function switchTo(id: string) {
    await api('/auth/switch-tenant', { body: { tenantId: id } });
    await qc.invalidateQueries();
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-dark to-brand p-6">
      <div className="w-full max-w-lg rounded-2xl bg-surface p-8 text-center shadow-2xl">
        <div className="mb-6 flex justify-center"><Logo /></div>
        <h1 className="text-2xl font-semibold">Bem-vindo ao DistribuiFlow</h1>
        <p className="mt-1 text-muted">Olá, {me.user.name}.</p>
        {t && (
          <div className="mx-auto mt-6 flex items-center justify-center gap-3 rounded-xl border border-base bg-surface-2 p-4">
            <Building2 className="h-6 w-6 text-brand" />
            <div className="text-left">
              <p className="font-medium">{t.company?.tradeName || t.company?.legalName || t.name}</p>
              <p className="text-xs text-muted">Perfil: {t.role.name}{t.plan ? ` · Plano ${t.plan.name}` : ''}</p>
            </div>
          </div>
        )}
        {me.tenants.length > 1 && (
          <div className="mt-4 text-left text-sm">
            <p className="mb-2 text-xs font-semibold uppercase text-muted">Trocar empresa</p>
            <div className="space-y-1">
              {me.tenants.map((x) => (
                <button key={x.id} onClick={() => switchTo(x.id)} className={`w-full rounded-lg border border-base px-3 py-2 text-left hover:bg-surface-2 ${x.id === t?.id ? 'ring-2 ring-brand' : ''}`}>
                  {x.name} <span className="text-xs text-muted">· {x.role}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {t?.status === 'SUSPENDED' && <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Empresa suspensa: acesso somente para consulta e exportação de dados.</p>}
        <Button size="lg" className="mt-8 w-full" onClick={() => router.push(home)}>ACESSAR SISTEMA <ArrowRight className="h-4 w-4" /></Button>
        {me.user.isPlatformAdmin && <Button variant="ghost" className="mt-2 w-full" onClick={() => router.push('/plataforma')}>Painel da plataforma</Button>}
      </div>
    </main>
  );
}
