'use client';
import { useServiceWorker } from './app-install';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { ReactNode, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { ToastProvider } from './ui';

export function Providers({ children }: { children: ReactNode }) {
  useServiceWorker();
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 },
        },
      }),
  );
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <QueryClientProvider client={client}>
        <ToastProvider>{children}</ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

export interface Me {
  user: { id: string; name: string; email: string; isPlatformAdmin: boolean; mfaEnabled: boolean; termsVersion: string | null; termsAcceptedAt: string | null; termsCurrentVersion: string };
  tenants: { id: string; name: string; status: string; role: string }[];
  activeTenant: null | {
    id: string; name: string; status: string;
    company: { legalName: string; tradeName: string | null; document: string | null; timezone: string } | null;
    role: { key: string; name: string };
    permissions: string[];
    modules?: { counter: boolean; delivery: boolean; wholesale: boolean; field: boolean };
    plan: { code: string; name: string; status: string; features: string[] } | null;
    billing?: { status: string; trialEndsAt: string | null; pastDueSince: string | null; suspendAt: string | null; suspendedForBilling: boolean; exempt: boolean; noPlan?: boolean } | null;
  };
}

export function useMe() {
  return useQuery<Me>({ queryKey: ['me'], queryFn: () => api('/auth/me'), staleTime: 60_000 });
}

/** Recurso incluído no plano da empresa (ex.: 'deliveries', 'field_sales'). */
export function usePlanFeature(key: string) {
  const { data } = useMe();
  const f = data?.activeTenant?.plan?.features;
  return f ? f.includes(key) : true;
}

/** Módulos do negócio (o que a empresa usa). Sem escolha registrada, tudo ligado. */
export function useModules() {
  const { data } = useMe();
  return data?.activeTenant?.modules ?? { counter: true, delivery: true, wholesale: true, field: true };
}

export function usePerm() {
  const { data } = useMe();
  const set = new Set(data?.activeTenant?.permissions ?? []);
  return (p: string) => set.has(p);
}
