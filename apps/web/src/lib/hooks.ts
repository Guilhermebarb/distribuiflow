'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useToast } from '@/components/ui';
import { api } from './api';

export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Lista paginada com busca. */
export function useList<T = any>(path: string, filters: Record<string, any> = {}, pageSize = 25) {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const key = JSON.stringify(filters);
  useEffect(() => setPage(1), [dq, key]);
  const query = useQuery<{ items: T[]; total: number; page: number; pageSize: number; totals?: any }>({
    queryKey: [path, page, dq, key],
    queryFn: () => api(path, { query: { page, pageSize, q: dq, ...filters } }),
    placeholderData: (prev) => prev,
  });
  return { ...query, page, setPage, q, setQ, pageSize };
}

/** Mutação com toast de sucesso/erro e invalidação de cache. */
export function useAction<V = any, R = any>(fn: (v: V) => Promise<R>, opts: { success?: string; invalidate?: string[]; onSuccess?: (r: R) => void } = {}) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      if (opts.success) toast.success(opts.success);
      for (const k of opts.invalidate ?? []) qc.invalidateQueries({ queryKey: [k] });
      qc.invalidateQueries({ queryKey: ['notif-low'] });
      opts.onSuccess?.(r);
    },
    onError: (e) => toast.error(e),
  });
}
