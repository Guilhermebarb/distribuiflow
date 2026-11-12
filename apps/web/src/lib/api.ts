export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body?: any) {
    super(message);
  }
}

function csrfToken() {
  if (typeof document === 'undefined') return '';
  const m = document.cookie.match(/(?:^|;\s*)df_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

type Query = Record<string, string | number | boolean | undefined | null>;

export function qs(q?: Query) {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; query?: Query } = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET');
  const res = await fetch(`/api${path}${qs(opts.query)}`, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(method !== 'GET' ? { 'x-csrf-token': csrfToken() } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    let message = typeof data === 'object' ? data.message : String(data);
    if (Array.isArray(message)) message = message.join(', ');
    if (data?.issues?.length) message = `${message}: ${data.issues.map((i: any) => `${i.path} — ${i.message}`).join('; ')}`;
    if (res.status === 401 && typeof window !== 'undefined' && !location.pathname.startsWith('/login') && path !== '/auth/login') {
      location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    }
    // 2FA obrigatório e ainda não configurado: leva para a configuração (uma vez só).
    if (res.status === 403 && data?.code === 'MFA_REQUIRED' && typeof window !== 'undefined' && !location.pathname.startsWith('/seguranca/2fa')) {
      location.href = `/seguranca/2fa?required=1&next=${encodeURIComponent(location.pathname)}`;
    }
    throw new ApiError(res.status, data?.code ?? 'ERROR', message || 'Erro inesperado', data);
  }
  return data as T;
}

/** Baixa um arquivo (CSV) respeitando a sessão. */
export async function download(path: string, query?: Query, filename = 'export.csv') {
  const res = await fetch(`/api${path}${qs(query)}`, { credentials: 'same-origin' });
  if (!res.ok) throw new ApiError(res.status, 'DOWNLOAD', 'Falha ao exportar');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  URL.revokeObjectURL(url);
}

export const newKey = () => `${Date.now().toString(36)}-${crypto.getRandomValues(new Uint32Array(2)).join('')}`;
