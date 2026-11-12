import { cn } from '@/lib/format';

export function Logo({ compact, className }: { compact?: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2 font-semibold', className)}>
      <svg viewBox="0 0 32 32" className="h-7 w-7 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="8" fill="#2563EB" />
        <path d="M8 10h9a6 6 0 0 1 0 12H8z" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" />
        <path d="M13 16h11" stroke="#93C5FD" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
      {!compact && <span className="text-[15px] tracking-tight">Distribui<span className="text-brand">Flow</span></span>}
    </span>
  );
}
