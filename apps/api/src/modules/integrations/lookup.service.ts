import { Injectable, Logger } from '@nestjs/common';
import { isValidCnpj, onlyDigits } from '../../common/br';
import { BusinessError } from '../../common/errors';

export interface CnpjData {
  cnpj: string;
  legalName: string;
  tradeName: string | null;
  status: string | null; // ATIVA, BAIXADA, INAPTA, SUSPENSA, NULA
  active: boolean;
  openedAt: string | null;
  mainActivity: string | null;
  simplesNacional: boolean | null;
  mei: boolean | null;
  phone: string | null;
  email: string | null;
  address: { zipCode: string | null; street: string | null; number: string | null; complement: string | null; district: string | null; city: string | null; state: string | null; ibge: string | null };
  source: string;
}

export interface CepData {
  zipCode: string;
  street: string | null;
  district: string | null;
  city: string | null;
  state: string | null;
  ibge: string | null;
  source: string;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Consulta de dados públicos de CNPJ (Receita Federal, via BrasilAPI) e CEP (ViaCEP com fallback BrasilAPI).
 *  - Somente dados da EMPRESA são repassados (quadro societário é descartado — minimização LGPD).
 *  - Timeout curto e cache em memória; falha do serviço externo nunca impede o cadastro manual.
 *  - LOOKUP_PROVIDER=off desativa as consultas externas.
 */
@Injectable()
export class LookupService {
  private readonly log = new Logger('Lookup');
  private readonly cache = new Map<string, { at: number; value: unknown }>();
  private readonly ttlMs = 24 * 3600_000;
  /** Substituível nos testes. */
  fetcher: Fetcher = (url, init) => fetch(url, init);

  private enabled() {
    return (process.env.LOOKUP_PROVIDER ?? 'public') !== 'off';
  }

  private async getJson(url: string, timeoutMs = 6000): Promise<{ status: number; body: any }> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await this.fetcher(url, { signal: ctrl.signal, headers: { Accept: 'application/json', 'User-Agent': 'DistribuiFlow-ERP' } });
      const body = await res.json().catch(() => null);
      return { status: res.status, body };
    } finally {
      clearTimeout(timer);
    }
  }

  private cached<T>(key: string): T | undefined {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value as T;
    return undefined;
  }

  private store(key: string, value: unknown) {
    if (this.cache.size > 5000) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(key, { at: Date.now(), value });
  }

  async cnpj(raw: string): Promise<CnpjData> {
    const cnpj = onlyDigits(raw);
    if (!isValidCnpj(cnpj)) throw new BusinessError('INVALID_CNPJ', 'CNPJ inválido');
    if (!this.enabled()) throw new BusinessError('LOOKUP_DISABLED', 'Consulta de CNPJ desativada neste ambiente');
    const key = `cnpj:${cnpj}`;
    const hit = this.cached<CnpjData>(key);
    if (hit) return hit;
    let r: { status: number; body: any };
    try {
      r = await this.getJson(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`);
    } catch (e: any) {
      this.log.warn(`Falha na consulta de CNPJ: ${e?.name ?? e}`);
      throw new BusinessError('LOOKUP_UNAVAILABLE', 'Serviço de consulta de CNPJ indisponível no momento. Preencha manualmente.');
    }
    if (r.status === 404 || r.status === 400) throw new BusinessError('CNPJ_NOT_FOUND', 'CNPJ não encontrado na base pública');
    if (r.status === 429) throw new BusinessError('LOOKUP_RATE_LIMIT', 'Limite de consultas atingido. Tente em instantes ou preencha manualmente.');
    if (r.status !== 200 || !r.body?.razao_social) throw new BusinessError('LOOKUP_UNAVAILABLE', 'Serviço de consulta de CNPJ indisponível no momento. Preencha manualmente.');
    const b = r.body;
    const str = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());
    const phone = str(b.ddd_telefone_1);
    const street = [str(b.descricao_tipo_de_logradouro), str(b.logradouro)].filter(Boolean).join(' ');
    const data: CnpjData = {
      cnpj,
      legalName: String(b.razao_social).trim(),
      tradeName: str(b.nome_fantasia),
      status: str(b.descricao_situacao_cadastral),
      active: String(b.descricao_situacao_cadastral ?? '').toUpperCase() === 'ATIVA',
      openedAt: str(b.data_inicio_atividade),
      mainActivity: b.cnae_fiscal ? `${b.cnae_fiscal} — ${b.cnae_fiscal_descricao ?? ''}`.trim() : null,
      simplesNacional: typeof b.opcao_pelo_simples === 'boolean' ? b.opcao_pelo_simples : null,
      mei: typeof b.opcao_pelo_mei === 'boolean' ? b.opcao_pelo_mei : null,
      phone: phone ? onlyDigits(phone) : null,
      email: str(b.email)?.toLowerCase() ?? null,
      address: {
        zipCode: str(b.cep) ? onlyDigits(String(b.cep)) : null,
        street: street || null,
        number: str(b.numero),
        complement: str(b.complemento),
        district: str(b.bairro),
        city: str(b.municipio),
        state: str(b.uf),
        ibge: str(b.codigo_municipio_ibge),
      },
      source: 'BrasilAPI (Receita Federal)',
    };
    this.store(key, data);
    return data;
  }

  async cep(raw: string): Promise<CepData> {
    const cep = onlyDigits(raw);
    if (cep.length !== 8) throw new BusinessError('INVALID_CEP', 'CEP deve ter 8 dígitos');
    if (!this.enabled()) throw new BusinessError('LOOKUP_DISABLED', 'Consulta de CEP desativada neste ambiente');
    const key = `cep:${cep}`;
    const hit = this.cached<CepData>(key);
    if (hit) return hit;
    let notFound = false;
    // 1) ViaCEP
    try {
      const r = await this.getJson(`https://viacep.com.br/ws/${cep}/json/`, 4000);
      if (r.status === 200 && r.body && !r.body.erro) {
        const data: CepData = { zipCode: cep, street: r.body.logradouro || null, district: r.body.bairro || null, city: r.body.localidade || null, state: r.body.uf || null, ibge: r.body.ibge || null, source: 'ViaCEP' };
        this.store(key, data);
        return data;
      }
      if (r.body?.erro) notFound = true;
    } catch (e: any) {
      this.log.warn(`ViaCEP indisponível: ${e?.name ?? e}`);
    }
    // 2) Fallback BrasilAPI
    try {
      const r = await this.getJson(`https://brasilapi.com.br/api/cep/v2/${cep}`, 5000);
      if (r.status === 200 && r.body?.cep) {
        const data: CepData = { zipCode: cep, street: r.body.street || null, district: r.body.neighborhood || null, city: r.body.city || null, state: r.body.state || null, ibge: r.body.ibge?.city ?? null, source: 'BrasilAPI' };
        this.store(key, data);
        return data;
      }
      if (r.status === 404) notFound = true;
    } catch (e: any) {
      this.log.warn(`BrasilAPI CEP indisponível: ${e?.name ?? e}`);
    }
    if (notFound) throw new BusinessError('CEP_NOT_FOUND', 'CEP não encontrado');
    throw new BusinessError('LOOKUP_UNAVAILABLE', 'Serviço de CEP indisponível no momento. Preencha manualmente.');
  }
}
