'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Bell, HelpCircle, Inbox, ShieldCheck, Boxes, ChevronsLeft, ChevronsRight, ClipboardList, KeyRound, LayoutDashboard, Landmark, LogOut, Menu, Moon, Package, Receipt, Search, Settings, ShoppingCart, Sun, Truck, UserCog, Users, Wallet, X, Bike, Target, BadgePercent, HandCoins, Recycle, Tag, ScanBarcode, PhoneCall } from 'lucide-react';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { brl, cn } from '@/lib/format';
import { Logo } from './logo';
import { useMe, useModules, usePerm } from './providers';
import { InstallAppButton } from './app-install';
import { BillingBanner } from './billing';
import { TermsGate } from './terms-gate';
import { IdleLogout } from './idle-logout';
import { Modal, Spinner } from './ui';

type Mods = { counter: boolean; delivery: boolean; wholesale: boolean; field: boolean };
type NavItem = { href: string; label: string; icon: any; perm?: string; platformAdmin?: boolean; mod?: (m: Mods) => boolean };
const NAV: { group: string; items: NavItem[] }[] = [
  { group: 'Visão geral', items: [{ href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard.view' }] },
  {
    group: 'Operação',
    items: [
      { href: '/pedidos', label: 'Central de pedidos', icon: Inbox, perm: 'orders.view', mod: (m) => m.delivery || m.wholesale || m.field },
      { href: '/chamar-hoje', label: 'Chamar hoje', icon: PhoneCall, perm: 'customers.view', mod: (m) => m.delivery },
      { href: '/entregas', label: 'Entregas e rotas', icon: Bike, perm: 'deliveries.manage', mod: (m) => m.delivery || m.wholesale },
      { href: '/equipe-vendas', label: 'Equipe de vendas', icon: Target, perm: 'field.manage', mod: (m) => m.field },
      { href: '/pdv', label: 'PDV — Tela de vendas', icon: ShoppingCart, perm: 'sales.create', mod: (m) => m.counter },
      { href: '/comandas', label: 'Comandas e mesas', icon: ClipboardList, perm: 'tabs.operate', mod: (m) => m.counter },
      { href: '/caixa', label: 'Caixa (abertura/fechamento)', icon: Wallet, perm: 'cash.operate' },
      { href: '/vendas', label: 'Vendas', icon: Receipt, perm: 'sales.view' },
    ],
  },
  {
    group: 'Cadastros e estoque',
    items: [
      { href: '/produtos', label: 'Produtos', icon: Package, perm: 'products.view' },
      { href: '/promocoes', label: 'Promoções e combos', icon: BadgePercent, perm: 'products.view' },
      { href: '/etiquetas', label: 'Etiquetas', icon: Tag, perm: 'products.view' },
      { href: '/estoque', label: 'Estoque', icon: Boxes, perm: 'stock.view' },
      { href: '/inventario', label: 'Inventário pelo celular', icon: ScanBarcode, perm: 'stock.inventory' },
      { href: '/compras', label: 'Compras', icon: ClipboardList, perm: 'purchases.view' },
      { href: '/clientes', label: 'Clientes', icon: Users, perm: 'customers.view' },
      { href: '/vasilhames', label: 'Vasilhames e comodato', icon: Recycle, perm: 'customers.view' },
      { href: '/fornecedores', label: 'Fornecedores', icon: Truck, perm: 'suppliers.view' },
    ],
  },
  {
    group: 'Gestão',
    items: [
      { href: '/financeiro', label: 'Financeiro', icon: Landmark, perm: 'finance.view' },
      { href: '/comissoes', label: 'Comissões', icon: HandCoins, perm: 'finance.view' },
      { href: '/relatorios', label: 'Relatórios', icon: BarChart3, perm: 'reports.view' },
      { href: '/usuarios', label: 'Usuários', icon: UserCog, perm: 'users.manage' },
      { href: '/configuracoes', label: 'Configurações', icon: Settings },
      { href: '/ajuda', label: 'Ajuda', icon: HelpCircle },
    ],
  },
  // Sempre a última opção; só aparece para administradores da plataforma (a API também exige).
  { group: 'Plataforma', items: [{ href: '/plataforma', label: 'Painel da plataforma', icon: ShieldCheck, platformAdmin: true }] },
];

function Sidebar({ collapsed, onToggle, mobileOpen, onClose }: { collapsed: boolean; onToggle: () => void; mobileOpen: boolean; onClose: () => void }) {
  const can = usePerm();
  const mods = useModules();
  const { data: me } = useMe();
  const path = usePathname();
  const orders = useQuery({ queryKey: ['orders-summary'], queryFn: () => api('/orders/summary'), enabled: can('orders.view'), refetchInterval: 15_000 });
  const newOrders = orders.data?.counts?.NEW ?? 0;
  return (
    <>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={onClose} />}
      <aside
        className={cn(
          'no-print fixed inset-y-0 left-0 z-40 flex flex-col border-r border-base bg-surface transition-all lg:static lg:translate-x-0',
          collapsed ? 'w-16' : 'w-60',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-14 items-center justify-between border-b border-base px-3">
          <Link href="/boas-vindas"><Logo compact={collapsed} /></Link>
          <button className="rounded p-1 hover:bg-surface-2 lg:hidden" onClick={onClose} aria-label="Fechar menu"><X className="h-4 w-4" /></button>
        </div>
        <nav className="flex-1 overflow-y-auto p-2">
          {NAV.map((g) => {
            const items = g.items.filter((i) => (i.platformAdmin ? !!me?.user.isPlatformAdmin : (!i.perm || can(i.perm)) && (!i.mod || i.mod(mods))));
            if (!items.length) return null;
            return (
              <div key={g.group} className="mb-3">
                {!collapsed && <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{g.group}</p>}
                {items.map((i) => {
                  const active = path === i.href || path.startsWith(i.href + '/');
                  return (
                    <Link key={i.href} href={i.href} onClick={onClose} title={collapsed ? i.label : undefined}
                      className={cn('flex items-center gap-3 rounded-lg px-2 py-2 text-sm', active ? 'bg-brand/10 font-medium text-brand' : 'hover:bg-surface-2')}>
                      <span className="relative">
                        <i.icon className="h-4 w-4 shrink-0" />
                        {collapsed && i.href === '/pedidos' && newOrders > 0 && <span className="absolute -right-1.5 -top-1.5 h-2.5 w-2.5 rounded-full bg-danger" />}
                      </span>
                      {!collapsed && i.label}
                      {!collapsed && i.href === '/pedidos' && newOrders > 0 && <span className="ml-auto rounded-full bg-danger px-1.5 text-[10px] font-semibold text-white">{newOrders}</span>}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <button onClick={onToggle} className="hidden items-center gap-2 border-t border-base p-3 text-xs text-muted hover:bg-surface-2 lg:flex" aria-label="Recolher menu">
          {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" /> Recolher menu</>}
        </button>
      </aside>
    </>
  );
}

function GlobalSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const can = usePerm();
  const router = useRouter();
  const enabled = open && q.trim().length >= 2;
  const products = useQuery({ queryKey: ['gs-p', q], queryFn: () => api('/products', { query: { q, pageSize: 6 } }), enabled: enabled && can('products.view') });
  const customers = useQuery({ queryKey: ['gs-c', q], queryFn: () => api('/customers', { query: { q, pageSize: 6 } }), enabled: enabled && can('customers.view') });
  const go = (href: string) => { onClose(); setQ(''); router.push(href); };
  return (
    <Modal open={open} onClose={onClose} title="Pesquisa global">
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Produto, SKU, código de barras ou cliente…" className="h-11 w-full rounded-lg border border-base bg-surface px-3" />
      {enabled && (products.isLoading || customers.isLoading) && <Spinner />}
      <div className="mt-3 space-y-3 text-sm">
        {!!products.data?.items?.length && (
          <div>
            <p className="mb-1 text-xs font-semibold uppercase text-muted">Produtos</p>
            {products.data.items.map((p: any) => (
              <button key={p.id} onClick={() => go(`/produtos?id=${p.id}`)} className="flex w-full justify-between rounded px-2 py-1.5 text-left hover:bg-surface-2">
                <span>{p.description} <span className="text-muted">· {p.sku}</span></span><span className="text-muted">{brl(p.salePrice)}</span>
              </button>
            ))}
          </div>
        )}
        {!!customers.data?.items?.length && (
          <div>
            <p className="mb-1 text-xs font-semibold uppercase text-muted">Clientes</p>
            {customers.data.items.map((c: any) => (
              <button key={c.id} onClick={() => go(`/clientes?id=${c.id}`)} className="block w-full rounded px-2 py-1.5 text-left hover:bg-surface-2">{c.name}</button>
            ))}
          </div>
        )}
        {enabled && !products.isLoading && !customers.isLoading && !products.data?.items?.length && !customers.data?.items?.length && <p className="text-muted">Nada encontrado.</p>}
      </div>
    </Modal>
  );
}

function Notifications() {
  const can = usePerm();
  const [open, setOpen] = useState(false);
  const low = useQuery({ queryKey: ['notif-low'], queryFn: () => api('/stock/balances', { query: { lowStock: 'true', pageSize: 5 } }), enabled: can('stock.view'), staleTime: 120_000 });
  const fin = useQuery({ queryKey: ['notif-fin'], queryFn: () => api('/finance/summary'), enabled: can('finance.view'), staleTime: 120_000 });
  const items = useMemo(() => {
    const out: { text: string; href: string }[] = [];
    if (low.data?.total) out.push({ text: `${low.data.total} produto(s) abaixo do estoque mínimo`, href: '/estoque?lowStock=true' });
    if (fin.data && Number(fin.data.payableOverdue) > 0) out.push({ text: `Contas a pagar vencidas: ${brl(fin.data.payableOverdue)}`, href: '/financeiro?tab=payables&overdue=true' });
    if (fin.data && Number(fin.data.receivableOverdue) > 0) out.push({ text: `Contas a receber vencidas: ${brl(fin.data.receivableOverdue)}`, href: '/financeiro?tab=receivables&overdue=true' });
    return out;
  }, [low.data, fin.data]);
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className="relative rounded-lg p-2 hover:bg-surface-2" aria-label="Notificações">
        <Bell className="h-5 w-5" />
        {!!items.length && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-danger" />}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-80 rounded-xl border border-base bg-surface p-2 shadow-xl" onMouseLeave={() => setOpen(false)}>
          <p className="px-2 py-1 text-xs font-semibold uppercase text-muted">Notificações</p>
          {items.length ? items.map((i) => (
            <Link key={i.text} href={i.href} onClick={() => setOpen(false)} className="block rounded px-2 py-2 text-sm hover:bg-surface-2">{i.text}</Link>
          )) : <p className="px-2 py-3 text-sm text-muted">Nenhum alerta no momento.</p>}
        </div>
      )}
    </div>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <button onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')} className="rounded-lg p-2 hover:bg-surface-2" aria-label="Alternar tema">
      {mounted && resolvedTheme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
    </button>
  );
}

function ProfileMenu() {
  const { data: me } = useMe();
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const qc = useQueryClient();
  async function logout() {
    await api('/auth/logout', { body: {} }).catch(() => {});
    qc.clear();
    router.push('/login');
  }
  const initials = me?.user.name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 rounded-lg p-1 pr-2 hover:bg-surface-2" aria-label="Menu do perfil">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand text-xs font-semibold text-white">{initials}</span>
        <span className="hidden text-left text-sm leading-tight md:block">
          <span className="block font-medium">{me?.user.name}</span>
          <span className="block text-xs text-muted">{me?.activeTenant?.role.name}</span>
        </span>
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-56 rounded-xl border border-base bg-surface p-1 shadow-xl" onMouseLeave={() => setOpen(false)}>
          <p className="truncate px-3 py-2 text-xs text-muted">{me?.user.email}</p>
          <Link href="/configuracoes?tab=seguranca" onClick={() => setOpen(false)} className="flex items-center gap-2 rounded px-3 py-2 text-sm hover:bg-surface-2"><KeyRound className="h-4 w-4" /> Senha e sessões</Link>
          {me?.user.isPlatformAdmin && <Link href="/plataforma" className="flex items-center gap-2 rounded px-3 py-2 text-sm hover:bg-surface-2"><Settings className="h-4 w-4" /> Painel da plataforma</Link>}
          <InstallAppButton compact className="w-full justify-start" />
          <button onClick={logout} className="flex w-full items-center gap-2 rounded px-3 py-2 text-sm text-danger hover:bg-surface-2"><LogOut className="h-4 w-4" /> Sair</button>
        </div>
      )}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { data: me, isLoading, error } = useMe();
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [search, setSearch] = useState(false);
  const router = useRouter();

  useEffect(() => {
    try { setCollapsed(localStorage.getItem('df:sidebar') === '1'); } catch {}
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearch(true); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (me && !me.activeTenant) router.replace(me.user.isPlatformAdmin ? '/plataforma' : '/login');
  }, [me, router]);

  if (isLoading) return <Spinner label="Carregando ambiente…" />;
  if (error || !me?.activeTenant) return <Spinner label="Redirecionando…" />;
  const t = me.activeTenant;

  return (
    <div className="flex h-screen overflow-hidden">
      <Sidebar collapsed={collapsed} onToggle={() => { setCollapsed((c) => { try { localStorage.setItem('df:sidebar', c ? '0' : '1'); } catch {} return !c; }); }} mobileOpen={mobile} onClose={() => setMobile(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print flex h-14 shrink-0 items-center gap-3 border-b border-base bg-surface px-3 lg:px-5">
          <button className="rounded p-2 hover:bg-surface-2 lg:hidden" onClick={() => setMobile(true)} aria-label="Abrir menu"><Menu className="h-5 w-5" /></button>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{t.company?.tradeName || t.company?.legalName || t.name}</p>
            <p className="truncate text-xs text-muted">{t.plan ? `Plano ${t.plan.name}` : ''}{t.status === 'SUSPENDED' ? ' · SUSPENSA (somente leitura)' : ''}</p>
          </div>
          <button onClick={() => setSearch(true)} className="ml-auto hidden h-9 w-72 items-center gap-2 rounded-lg border border-base bg-surface-2 px-3 text-sm text-muted md:flex">
            <Search className="h-4 w-4" /> Pesquisar… <kbd className="ml-auto rounded border border-base px-1 text-[10px]">Ctrl K</kbd>
          </button>
          <button onClick={() => setSearch(true)} className="ml-auto rounded-lg p-2 hover:bg-surface-2 md:hidden" aria-label="Pesquisar"><Search className="h-5 w-5" /></button>
          <Notifications />
          <ThemeToggle />
          <ProfileMenu />
        </header>
        <BillingBanner />
        <main className="flex-1 overflow-y-auto p-4 lg:p-6">{children}</main>
      </div>
      <GlobalSearch open={search} onClose={() => setSearch(false)} />
      <TermsGate />
      <IdleLogout />
    </div>
  );
}
