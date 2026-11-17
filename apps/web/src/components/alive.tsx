'use client';
/**
 * Toques de "sistema vivo": números que contam, saudação, blocos de carregamento, selo "ao vivo" e confete.
 * Regras: curtos, só transform/opacity, nunca no fluxo de venda do PDV,
 * e desligados para quem pede menos animação (prefers-reduced-motion).
 */
import { Moon, Sun, Sunrise, Sunset } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/format';

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return reduced;
}

/** Número que sobe contando até o valor (0,8 s, desacelerando no fim). */
export function CountUp({ value, format = (n) => String(Math.round(n)), duration = 800 }: { value: number | string | null | undefined; format?: (n: number) => string; duration?: number }) {
  const target = Number(value ?? 0) || 0;
  const [shown, setShown] = useState(target);
  const from = useRef(0);
  useEffect(() => {
    if (prefersReducedMotion() || target === 0) { setShown(target); from.current = target; return; }
    const start = performance.now(), base = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(base + (target - base) * eased);
      if (p < 1) raf = requestAnimationFrame(tick); else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return <span className="tabular-nums">{format(shown)}</span>;
}

/** "Bom dia, Carlos" com ícone do período do dia. */
export function Greeting({ name, children }: { name?: string; children?: React.ReactNode }) {
  const [h, setH] = useState<number | null>(null);
  useEffect(() => setH(new Date().getHours()), []);
  if (h === null) return null;
  const [text, Icon, color] = h < 5 ? ['Boa noite', Moon, 'text-indigo-400'] as const
    : h < 12 ? ['Bom dia', Sunrise, 'text-amber-500'] as const
    : h < 18 ? ['Boa tarde', Sun, 'text-amber-500'] as const
    : ['Boa noite', h < 19 ? Sunset : Moon, h < 19 ? 'text-orange-500' : 'text-indigo-400'] as const;
  const first = name?.trim().split(/\s+/)[0];
  return (
    <div className="df-pop mb-4 flex items-center gap-3">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface-2"><Icon className={cn('df-sway h-5 w-5', color)} /></span>
      <div className="min-w-0">
        <p className="df-title text-lg font-semibold leading-tight">{text}{first ? `, ${first}` : ''}!</p>
        {children && <p className="text-sm text-muted">{children}</p>}
      </div>
    </div>
  );
}

/** Bloco cinza com brilho passando (no lugar de "Carregando…"). */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('df-skeleton rounded-lg', className)} aria-hidden="true" />;
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-4" role="status" aria-label="Carregando">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 12 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-base bg-surface p-4"><Skeleton className="h-3 w-2/3" /><Skeleton className="mt-3 h-6 w-1/2" /></div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {[0, 1].map((i) => <div key={i} className="rounded-xl border border-base bg-surface p-4"><Skeleton className="h-4 w-40" /><Skeleton className="mt-4 h-52 w-full" /></div>)}
      </div>
    </div>
  );
}

/** Selo "ao vivo" com pontinho verde pulsando (as telas se atualizam sozinhas). */
export function LiveBadge({ label = 'ao vivo', title = 'Esta tela se atualiza sozinha' }: { label?: string; title?: string }) {
  return (
    <span title={title} className="inline-flex items-center gap-1.5 rounded-full bg-green-50 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-green-700 dark:bg-green-950/40 dark:text-green-300">
      <span className="relative flex h-2 w-2"><span className="df-ping absolute inline-flex h-full w-full rounded-full bg-green-500 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-green-500" /></span>
      {label}
    </span>
  );
}

/**
 * Lista "vista": devolve um Set com os ids que chegaram depois da primeira carga,
 * para destacar o que é novo por alguns segundos.
 */
export function useNewIds(ids: string[] | undefined, holdMs = 8000) {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const key = ids?.join('|') ?? '';
  useEffect(() => {
    if (!ids) return;
    if (!seen.current) { seen.current = new Set(ids); return; }
    const added = ids.filter((id) => !seen.current!.has(id));
    ids.forEach((id) => seen.current!.add(id));
    if (!added.length) return;
    setFresh((s) => new Set([...s, ...added]));
    const t = setTimeout(() => setFresh((s) => { const n = new Set(s); added.forEach((id) => n.delete(id)); return n; }), holdMs);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return fresh;
}

const CONFETTI = ['#2563EB', '#93C5FD', '#FACC15', '#22C55E', '#F43F5E', '#ffffff'];

/** Confete leve (≈1,8 s, 80 peças, sem biblioteca). Não faz nada para quem pede menos animação. */
export function celebrate() {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  const box = document.createElement('div');
  box.className = 'df-confetti';
  box.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 80; i++) {
    const p = document.createElement('i');
    const left = Math.random() * 100;
    p.style.left = `${left}%`;
    p.style.background = CONFETTI[i % CONFETTI.length];
    p.style.setProperty('--dx', `${(Math.random() - 0.5) * 220}px`);
    p.style.setProperty('--rot', `${Math.random() * 900 - 450}deg`);
    p.style.animationDelay = `${Math.random() * 0.35}s`;
    p.style.animationDuration = `${1.3 + Math.random() * 0.8}s`;
    if (i % 3 === 0) p.style.borderRadius = '50%';
    box.appendChild(p);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 2600);
}

/** Comemora uma única vez por chave (guardada neste navegador). */
export function celebrateOnce(key: string) {
  try {
    if (localStorage.getItem(key)) return false;
    localStorage.setItem(key, '1');
  } catch { /* navegador sem armazenamento: comemora mesmo assim */ }
  celebrate();
  return true;
}
