import { BusinessError } from '../../common/errors';

/**
 * Cliente HTTP mínimo da API v3 do Asaas (https://docs.asaas.com).
 *  - Autenticação: cabeçalho `access_token` com a chave da conta da EMPRESA (nunca da plataforma).
 *  - Sandbox: chaves `$aact_hmlg_…` em api-sandbox.asaas.com; produção: `$aact_prod_…` em api.asaas.com.
 *  - A chave nunca é registrada em log nem devolvida em mensagens de erro.
 */
export type AsaasEnv = 'SANDBOX' | 'PRODUCTION';

export const ASAAS_BASE: Record<AsaasEnv, string> = {
  SANDBOX: 'https://api-sandbox.asaas.com/v3',
  PRODUCTION: 'https://api.asaas.com/v3',
};

export interface AsaasPayment {
  id: string;
  customer: string;
  status: string;
  billingType: string;
  value: number;
  netValue?: number;
  dueDate: string;
  invoiceUrl?: string;
  bankSlipUrl?: string | null;
  externalReference?: string | null;
  subscription?: string | null;
}

export function keyMatchesEnv(apiKey: string, env: AsaasEnv) {
  return env === 'SANDBOX' ? apiKey.startsWith('$aact_hmlg_') : apiKey.startsWith('$aact_prod_');
}

export class AsaasClient {
  /** Substituível em testes. */
  static fetchImpl: typeof fetch = (...a) => fetch(...a);

  constructor(readonly env: AsaasEnv, private readonly apiKey: string) {}

  async request<T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await AsaasClient.fetchImpl(`${ASAAS_BASE[this.env]}${path}`, {
        method,
        headers: { access_token: this.apiKey, 'User-Agent': 'DistribuiFlow/1.0', 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new BusinessError('ASAAS_UNAVAILABLE', 'Não foi possível falar com o Asaas agora. Tente novamente em instantes.');
    }
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* corpo não-JSON */ }
    if (res.ok) return data as T;
    if (res.status === 401) {
      const code = data?.errors?.[0]?.code;
      throw new BusinessError('ASAAS_UNAUTHORIZED', code === 'invalid_environment'
        ? 'A chave do Asaas não é deste ambiente (sandbox x produção).'
        : 'Chave de API do Asaas inválida ou revogada.');
    }
    if (res.status === 429) throw new BusinessError('ASAAS_RATE_LIMIT', 'Limite de requisições do Asaas atingido. Aguarde alguns minutos.');
    const msg = (data?.errors ?? []).map((e: any) => e.description).filter(Boolean).join(' ') || `Erro ${res.status} no Asaas`;
    throw new BusinessError('ASAAS_ERROR', `Asaas: ${msg}`);
  }

  /** Valida a chave com uma consulta leve. */
  async check() {
    await this.request('GET', '/customers?limit=1');
  }

  /** Reaproveita o cliente pelo externalReference (o Asaas permite duplicados). */
  async ensureCustomer(c: { externalReference: string; name: string; cpfCnpj: string; email?: string | null; mobilePhone?: string | null }) {
    const found = await this.request<{ data: { id: string; cpfCnpj?: string }[] }>('GET', `/customers?externalReference=${encodeURIComponent(c.externalReference)}&limit=1`);
    const hit = found?.data?.[0];
    if (hit && hit.cpfCnpj === c.cpfCnpj) return hit.id;
    const created = await this.request<{ id: string }>('POST', '/customers', {
      name: c.name.slice(0, 100), cpfCnpj: c.cpfCnpj, email: c.email || undefined, mobilePhone: c.mobilePhone || undefined,
      externalReference: c.externalReference, notificationDisabled: true,
    });
    return created.id;
  }

  createPayment(p: { customer: string; billingType: 'PIX' | 'BOLETO'; value: string; dueDate: string; description?: string; externalReference: string }) {
    return this.request<AsaasPayment>('POST', '/payments', { ...p, value: Number(p.value), description: p.description?.slice(0, 500) });
  }

  pixQrCode(paymentId: string) {
    return this.request<{ encodedImage: string; payload: string; expirationDate: string }>('GET', `/payments/${paymentId}/pixQrCode`);
  }

  identificationField(paymentId: string) {
    return this.request<{ identificationField: string; nossoNumero: string; barCode: string }>('GET', `/payments/${paymentId}/identificationField`);
  }

  refund(paymentId: string, value?: string) {
    return this.request('POST', `/payments/${paymentId}/refund`, value ? { value: Number(value) } : {});
  }

  cancel(paymentId: string) {
    return this.request('DELETE', `/payments/${paymentId}`);
  }

  /** Somente sandbox: confirma o pagamento de uma cobrança (o Asaas dispara o webhook). */
  sandboxConfirm(paymentId: string) {
    if (this.env !== 'SANDBOX') throw new BusinessError('NOT_SANDBOX', 'Disponível apenas no ambiente de testes do Asaas');
    return this.request('POST', `/sandbox/payment/${paymentId}/confirm`);
  }
}
