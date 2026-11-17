'use client';
import { AlertCircle, CheckCircle2, Loader2, X } from 'lucide-react';
import { artFor, Illustration, type ArtName } from './illustrations';
import { LiveBadge } from './alive';
import { createContext, forwardRef, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { cn, STATUS_LABELS } from '@/lib/format';

/* ─────────── Botões e campos ─────────── */
type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
const btn: Record<BtnVariant, string> = {
  primary: 'bg-brand text-white hover:bg-brand-dark',
  secondary: 'bg-surface border border-base hover:bg-surface-2',
  ghost: 'hover:bg-surface-2',
  danger: 'bg-danger text-white hover:opacity-90',
  success: 'bg-success text-white hover:opacity-90',
};

export const Button = forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; loading?: boolean; size?: 'sm' | 'md' | 'lg' }>(
  ({ className, variant = 'primary', loading, size = 'md', children, disabled, ...p }, ref) => (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-8 px-3 text-sm' : size === 'lg' ? 'h-12 px-5 text-base' : 'h-10 px-4 text-sm',
        btn[variant],
        className,
      )}
      {...p}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  ),
);
Button.displayName = 'Button';

const fieldCls = 'h-10 w-full rounded-lg border border-base bg-surface px-3 text-sm placeholder:text-muted disabled:opacity-60';
export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => <input ref={ref} className={cn(fieldCls, className)} {...p} />);
Input.displayName = 'Input';
export const Select = forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...p }, ref) => <select ref={ref} className={cn(fieldCls, className)} {...p} />);
Select.displayName = 'Select';
export const Textarea = forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => <textarea ref={ref} className={cn(fieldCls, 'h-auto min-h-20 py-2', className)} {...p} />);
Textarea.displayName = 'Textarea';

export function Field({ label, error, hint, children, className }: { label: string; error?: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn('flex flex-col gap-1 text-sm', className)}>
      <span className="font-medium">{label}</span>
      {children}
      {hint && !error && <span className="text-xs text-muted">{hint}</span>}
      {error && <span className="text-xs text-danger">{error}</span>}
    </label>
  );
}

/* ─────────── Superfícies ─────────── */
export function Card({ className, children, title, actions }: { className?: string; children: ReactNode; title?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={cn('rounded-xl border border-base bg-surface p-4 shadow-sm', className)}>
      {(title || actions) && (
        <header className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, description, actions, live }: { title: string; description?: string; actions?: ReactNode; live?: boolean }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="df-page-title flex flex-wrap items-center gap-2 text-xl tracking-tight md:text-2xl">{title}{live && <LiveBadge />}</h1>
        {description && <p className="text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

const badgeTone: Record<string, string> = {
  green: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  red: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  yellow: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  blue: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  gray: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};
const statusTone: Record<string, string> = {
  COMPLETED: 'green', PAID: 'green', RECEIVED: 'green', ACTIVE: 'green', CONFIRMED: 'green', APPROVED: 'green', DELIVERED: 'green', AUTHORIZED: 'green', CLOSED: 'gray',
  CANCELLED: 'red', REFUNDED: 'red', BLOCKED: 'red', SUSPENDED: 'red', REJECTED: 'red', FAILED: 'red', EXPIRED: 'red',
  PENDING: 'yellow', PARTIAL: 'yellow', PARTIALLY_RECEIVED: 'yellow', PARTIALLY_RETURNED: 'yellow', PENDING_APPROVAL: 'yellow', TRIALING: 'blue', OPEN: 'blue', DRAFT: 'gray',
};
export function Badge({ children, tone = 'gray' }: { children: ReactNode; tone?: keyof typeof badgeTone }) {
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', badgeTone[tone])}>{children}</span>;
}
export function StatusBadge({ status }: { status?: string | null }) {
  if (!status) return null;
  return <Badge tone={(statusTone[status] as any) ?? 'gray'}>{STATUS_LABELS[status] ?? status}</Badge>;
}

export function Spinner({ label = 'Carregando…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted" role="status">
      <Loader2 className="h-5 w-5 animate-spin" /> {label}
    </div>
  );
}

export function Empty({ title, description, action, art }: { title: string; description?: string; action?: ReactNode; art?: ArtName }) {
  return (
    <div className="flex flex-col items-center gap-2 p-10 text-center">
      <Illustration name={art ?? artFor(`${title} ${description ?? ''}`)} className="h-24 w-36 df-pop" />
      <p className="font-medium">{title}</p>
      {description && <p className="max-w-md text-sm text-muted">{description}</p>}
      {action}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300" role="alert">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {(error as Error).message ?? String(error)}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'danger' | 'success' | 'warning' }) {
  return (
    <div className="rounded-xl border border-base bg-surface p-4 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className={cn('mt-1 text-2xl font-semibold', tone === 'danger' && 'text-danger', tone === 'success' && 'text-success', tone === 'warning' && 'text-warning')}>{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

/* ─────────── Tabela ─────────── */
export interface Column<T> {
  key: string;
  label: string;
  render?: (row: T) => ReactNode;
  align?: 'right' | 'center';
  className?: string;
}
export function DataTable<T extends Record<string, any>>({ columns, rows, onRowClick, empty, rowKey = 'id' }: { columns: Column<T>[]; rows: T[]; onRowClick?: (r: T) => void; empty?: ReactNode; rowKey?: string }) {
  if (!rows.length) return <>{empty ?? <Empty title="Nenhum registro encontrado" />}</>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-base text-left text-xs uppercase tracking-wide text-muted">
            {columns.map((c) => (
              <th key={c.key} className={cn('px-3 py-2 font-medium', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.className)}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r[rowKey] ?? i} onClick={onRowClick ? () => onRowClick(r) : undefined} className={cn('border-b border-base last:border-0', onRowClick && 'cursor-pointer hover:bg-surface-2')}>
              {columns.map((c) => (
                <td key={c.key} className={cn('px-3 py-2', c.align === 'right' && 'text-right tabular-nums', c.align === 'center' && 'text-center', c.className)}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return <p className="mt-3 text-xs text-muted">{total} registro(s)</p>;
  return (
    <div className="mt-3 flex items-center justify-between text-sm">
      <span className="text-muted">{total} registros · página {page} de {pages}</span>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Anterior</Button>
        <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>Próxima</Button>
      </div>
    </div>
  );
}

/* ─────────── Modal ─────────── */
export function Modal({ open, onClose, title, children, footer, size = 'md' }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const ref = useRef<HTMLDivElement>(null);
  // onClose costuma ser uma função nova a cada render: guardada em ref para o foco inicial rodar só ao abrir
  // (senão, a cada tecla digitada o foco voltava para o primeiro campo).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); closeRef.current(); } };
    window.addEventListener('keydown', onKey, true);
    if (!ref.current?.contains(document.activeElement)) {
      const first = ref.current?.querySelector<HTMLElement>('input,select,textarea,button:not([data-close])');
      first?.focus();
    }
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 pt-[8vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cn('w-full rounded-xl border border-base bg-surface shadow-xl', size === 'sm' && 'max-w-md', size === 'md' && 'max-w-xl', size === 'lg' && 'max-w-3xl', size === 'xl' && 'max-w-5xl')}>
        <div className="flex items-center justify-between border-b border-base px-5 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button data-close onClick={onClose} className="rounded p-1 hover:bg-surface-2" aria-label="Fechar"><X className="h-4 w-4" /></button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto p-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-base px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

/* ─────────── Notificações (toasts) ─────────── */
type Toast = { id: number; kind: 'success' | 'error'; message: string };
const ToastCtx = createContext<{ success: (m: string) => void; error: (e: unknown) => void }>({ success: () => {}, error: () => {} });
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast['kind'], message: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, kind, message }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 5000);
  }, []);
  const value = { success: (m: string) => push('success', m), error: (e: unknown) => push('error', (e as Error)?.message ?? String(e)) };
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex w-80 flex-col gap-2" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={cn('flex items-start gap-2 rounded-lg p-3 text-sm text-white shadow-lg', t.kind === 'success' ? 'bg-success' : 'bg-danger')}>
            {t.kind === 'success' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ─────────── Confirmação de operação irreversível ─────────── */
export function ConfirmDialog({ open, title, message, confirmLabel = 'Confirmar', danger, requireReason, onConfirm, onClose, loading }: {
  open: boolean; title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; requireReason?: boolean; loading?: boolean;
  onConfirm: (reason: string) => void; onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  useEffect(() => { if (open) setReason(''); }, [open]);
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm"
      footer={<>
        <Button variant="secondary" onClick={onClose}>Voltar</Button>
        <Button variant={danger ? 'danger' : 'primary'} loading={loading} disabled={requireReason && reason.trim().length < 5} onClick={() => onConfirm(reason.trim())}>{confirmLabel}</Button>
      </>}>
      <div className="space-y-3 text-sm">
        <div>{message}</div>
        {requireReason && <Field label="Motivo (obrigatório)" hint="Mínimo de 5 caracteres; fica registrado na auditoria."><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
      </div>
    </Modal>
  );
}
