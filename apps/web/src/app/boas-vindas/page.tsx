'use client';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Bike, Building2, LayoutDashboard, LogOut, Package, ScanBarcode, ShieldCheck, ShoppingBag } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Conveyor } from '@/components/auth-showcase';
import { Logo } from '@/components/logo';
import { useMe } from '@/components/providers';
import { InstallAppButton } from '@/components/app-install';
import { Spinner } from '@/components/ui';
import { api } from '@/lib/api';

/** Saudação pela hora local. */
function greeting(h: number) {
  return h < 5 ? 'Boa noite' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}

function useNow() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Atalhos reais conforme as permissões do perfil. */
type Mods = { counter: boolean; delivery: boolean; wholesale: boolean; field: boolean };
const SHORTCUTS: { perm: string; href: string; label: string; hint: string; icon: any; onlyWithout?: string; mod?: (m: Mods) => boolean }[] = [
  { perm: 'field.sell', onlyWithout: 'orders.view', href: '/vendedor', label: 'Minha carteira', hint: 'Visitas e pedidos na rua', icon: ShoppingBag },
  { perm: 'deliveries.driver', onlyWithout: 'orders.view', href: '/entregador', label: 'Minhas entregas', hint: 'Rota do dia no celular', icon: Bike },
  { perm: 'sales.create', href: '/pdv', label: 'Frente de caixa', hint: 'Vender no balcão', icon: ScanBarcode, mod: (m) => m.counter },
  { perm: 'orders.view', href: '/pedidos', label: 'Central de pedidos', hint: 'WhatsApp, iFood e vendedores', icon: ShoppingBag, mod: (m) => m.delivery || m.wholesale || m.field },
  { perm: 'deliveries.manage', href: '/entregas', label: 'Entregas e rotas', hint: 'Romaneio e acerto', icon: Bike, mod: (m) => m.delivery || m.wholesale },
  { perm: 'dashboard.view', href: '/dashboard', label: 'Painel', hint: 'Vendas e caixa do dia', icon: LayoutDashboard },
  { perm: 'products.view', href: '/produtos', label: 'Produtos e estoque', hint: 'Caixas, fardos e unidades', icon: Package },
];

export default function WelcomePage() {
  const { data: me, isLoading } = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const now = useNow();

  useEffect(() => {
    if (me && !me.activeTenant && me.user.isPlatformAdmin) router.replace('/plataforma');
  }, [me, router]);

  if (isLoading || !me) return <div className="df-showcase flex min-h-screen items-center justify-center"><Spinner /></div>;
  const t = me.activeTenant;
  const perms = new Set(t?.permissions ?? []);
  const home = perms.has('dashboard.view') ? '/dashboard' : perms.has('sales.create') ? '/pdv' : perms.has('field.sell') && !perms.has('orders.view') ? '/vendedor' : perms.has('deliveries.driver') ? '/entregador' : '/produtos';
  const mods: Mods = me?.activeTenant?.modules ?? { counter: true, delivery: true, wholesale: true, field: true };
  const shortcuts = SHORTCUTS.filter((s) => perms.has(s.perm) && !(s.onlyWithout && perms.has(s.onlyWithout)) && (!s.mod || s.mod(mods))).slice(0, 3);
  const firstName = me.user.name.split(' ')[0];
  const company = t ? t.company?.tradeName || t.company?.legalName || t.name : null;

  async function switchTo(id: string) {
    await api('/auth/switch-tenant', { body: { tenantId: id } });
    await qc.invalidateQueries();
  }
  async function logout() {
    await api('/auth/logout', { body: {} });
    qc.clear();
    router.push('/login');
  }

  return (
    <main className="df-showcase df-welcome flex min-h-screen">
      <header className="flex items-center justify-between gap-4">
        <Logo className="text-white [&_span_span]:text-[#8DB4FF]" />
        <div className="flex items-center gap-4">
          {now && (
            <span className="hidden sm:block"><span className="df-live">
              <span className="df-live-dot" />
              {now.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })} · {now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
            </span></span>
          )}
          <button onClick={logout} className="df-ghost"><LogOut className="h-4 w-4" /> Sair</button>
        </div>
      </header>

      <section className="df-welcome-body">
        <div>
          <h1 className="df-headline">{now ? greeting(now.getHours()) : 'Olá'},<br />{firstName}.</h1>
          <p className="df-sub">{t ? 'Tudo pronto para começar o dia.' : 'Você ainda não tem uma empresa ativa.'}</p>
        </div>

        <div className="df-welcome-panel">
          {t && (
            <div className="df-company">
              <Building2 className="h-6 w-6 shrink-0 text-[#F4B740]" />
              <div className="min-w-0 flex-1">
                <p className="df-company-name">{company}</p>
                <p className="df-company-meta">{t.role.name}{t.plan ? ` · Plano ${t.plan.name}` : ' · Sem plano'}</p>
              </div>
              {t.status === 'SUSPENDED' ? <span className="df-chip df-chip--warn">Só consulta</span> : <span className="df-chip">Ativa</span>}
            </div>
          )}

          {me.tenants.length > 1 && (
            <div className="df-tenants">
              <p className="df-label">Trocar de empresa</p>
              {me.tenants.map((x) => (
                <button key={x.id} onClick={() => switchTo(x.id)} className={`df-tenant ${x.id === t?.id ? 'is-active' : ''}`}>
                  <span className="truncate">{x.name}</span><span className="df-company-meta">{x.role}</span>
                </button>
              ))}
            </div>
          )}

          {t?.status === 'SUSPENDED' && <p className="df-notice">Empresa suspensa: acesso somente para consulta e exportação de dados.</p>}

          {shortcuts.length > 0 && (
            <div className="df-shortcuts">
              {shortcuts.map((s) => (
                <Link key={s.href} href={s.href} className="df-shortcut">
                  <s.icon className="h-5 w-5 text-[#8DB4FF]" />
                  <span className="df-shortcut-label">{s.label}</span>
                  <span className="df-company-meta">{s.hint}</span>
                </Link>
              ))}
            </div>
          )}

          {t && (
            <button onClick={() => router.push(home)} className="df-cta">
              Acessar sistema <ArrowRight className="h-5 w-5" />
            </button>
          )}
          <InstallAppButton dark className="w-full justify-center" />
          {me.user.isPlatformAdmin && (
            <Link href="/plataforma" className="df-ghost justify-center"><ShieldCheck className="h-4 w-4" /> Painel da plataforma</Link>
          )}
        </div>
      </section>

      <Conveyor />
    </main>
  );
}
