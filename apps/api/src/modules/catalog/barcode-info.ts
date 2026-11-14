import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError } from '../../common/errors';
import { decryptSecret, encryptSecret } from '../auth/totp';
import { suggestNcm } from '@distribuiflow/shared';
import { PrismaService, Tx } from '../../prisma/prisma.service';

export interface BarcodeInfo {
  gtin: string;
  description: string;
  brand: string | null;
  ncm: string | null;
  cest: string | null;
  imageUrl: string | null;
  /** Outras embalagens do mesmo produto (ex.: fardo com 12), quando a base informa. */
  packages: { gtin: string; type: string; quantity: number }[];
  source: 'Cosmos' | 'Open Food Facts' | 'NF-e de fornecedor';
  /** Quando nenhuma base informa o NCM: sugestão pelo tipo de bebida (confirmar com o contador). */
  ncmSuggestion?: { ncm: string; label: string } | null;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
const COSMOS_KEY = 'cosmos';
const FOUND_TTL = 90 * 86400_000;
const MISS_TTL = 7 * 86400_000;
/** Únicos endereços de onde o servidor baixa fotos de produto (evita usar o servidor para acessar outros endereços). */
const IMAGE_HOSTS = new Set(['cdn-cosmos.bluesoft.com.br', 'images.openfoodfacts.org', 'static.openfoodfacts.org']);
const MAX_IMAGE = 2 * 1024 * 1024;

/** Dígito verificador GTIN-8/12/13/14. */
export function isValidGtin(code: string) {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const d = code.split('').map(Number);
  const check = d.pop()!;
  const sum = d.reverse().reduce((a, n, i) => a + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

const str = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

/**
 * Aprende com as notas de fornecedor: cada item traz código de barras, descrição, NCM e CEST informados pelo
 * fornecedor. Guarda só isso (sem fornecedor, preço ou empresa) na memória da plataforma:
 *  - código ainda desconhecido (ou "não encontrado") → passa a ser conhecido com os dados da nota;
 *  - já conhecido sem NCM (ex.: veio da Open Food Facts) → completa o NCM/CEST, mantendo nome e foto.
 */
export async function learnFromNfe(db: PrismaService | Tx, items: { ean: string; description: string; ncm: string; cest?: string }[]) {
  for (const it of items) {
    const gtin = String(it.ean ?? '').replace(/\D/g, '');
    const ncm = String(it.ncm ?? '').replace(/\D/g, '');
    if (!isValidGtin(gtin) || ncm.length !== 8) continue;
    const cest = String(it.cest ?? '').replace(/\D/g, '').slice(0, 10) || null;
    const cur = await db.barcodeCatalog.findUnique({ where: { gtin } });
    if (cur?.found) {
      const data = cur.data as unknown as BarcodeInfo;
      if (data?.ncm) continue;
      await db.barcodeCatalog.update({ where: { gtin }, data: { data: { ...data, ncm, cest: data.cest ?? cest } as any } });
      continue;
    }
    const description = String(it.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (description.length < 2) continue;
    const info: BarcodeInfo = { gtin, description, brand: null, ncm, cest, imageUrl: null, packages: [], source: 'NF-e de fornecedor' };
    const row = { found: true, data: info as any, source: info.source, fetchedAt: new Date() };
    await db.barcodeCatalog.upsert({ where: { gtin }, update: row, create: { gtin, ...row } });
  }
}

/**
 * Cadastro pelo código de barras: descrição, marca, NCM, CEST, foto e embalagens a partir do EAN.
 *  - 1º a memória da plataforma (tabela barcode_catalog: cada código é consultado fora uma vez só);
 *  - 2º a Cosmos (Bluesoft), se a plataforma tiver o token configurado (base brasileira, traz NCM/CEST);
 *  - 3º a Open Food Facts (gratuita, aberta; sem NCM).
 * Falha das bases externas nunca impede o cadastro manual. LOOKUP_PROVIDER=off desliga as consultas externas.
 */
@Injectable()
export class BarcodeInfoService {
  private readonly log = new Logger('BarcodeInfo');
  /** Substituível nos testes. */
  static fetchImpl: Fetcher = (url, init) => fetch(url, init);

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private enabled() {
    return (process.env.LOOKUP_PROVIDER ?? 'public') !== 'off';
  }

  private async get(url: string, headers: Record<string, string>, timeoutMs = 6000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await BarcodeInfoService.fetchImpl(url, { signal: ctrl.signal, headers, redirect: 'manual' });
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------- token da Cosmos (painel da plataforma) ----------
  private async cosmosToken() {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: COSMOS_KEY } });
    const v = row?.value as { tokenEnc?: string } | undefined;
    return v?.tokenEnc ? decryptSecret(v.tokenEnc) : null;
  }

  async platformStatus() {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: COSMOS_KEY } });
    const v = row?.value as { tokenEnc?: string; updatedAt?: string } | undefined;
    const [known, cosmos] = await Promise.all([
      this.prisma.barcodeCatalog.count({ where: { found: true } }),
      this.prisma.barcodeCatalog.count({ where: { found: true, source: 'Cosmos' } }),
    ]);
    return { configured: !!v?.tokenEnc, updatedAt: v?.updatedAt ?? null, knownProducts: known, fromCosmos: cosmos };
  }

  async savePlatformToken(ctx: Pick<RequestContext, 'userId' | 'ip'>, token: string) {
    // Valida com um produto conhecido: 200 ou 404 = token aceito; 401/403 = recusado.
    let status: number;
    let reason = '';
    try {
      const res = await this.cosmosRequest(token, '7891910000197');
      status = res.status;
      // Mensagem da própria Cosmos (ex.: "Token Inválido", limite do plano) ajuda a saber o que corrigir.
      if (status >= 400) reason = String((await res.json().catch(() => null))?.message ?? '').slice(0, 120);
    } catch {
      throw new BusinessError('COSMOS_UNAVAILABLE', 'Não foi possível falar com a Cosmos agora. Tente de novo em instantes.');
    }
    if (status === 401 || status === 403) {
      throw new BusinessError('COSMOS_UNAUTHORIZED', `A Cosmos não aceitou este token${reason ? ` (resposta da Cosmos: "${reason}")` : ''}. Confira se copiou o token mais recente e se aceitou os Termos de Uso da API.`);
    }
    if (status === 429) throw new BusinessError('COSMOS_LIMIT', 'Token aceito, mas o limite de consultas do plano da Cosmos foi atingido. Tente amanhã ou mude de plano.');
    const value = { tokenEnc: encryptSecret(token), updatedAt: new Date().toISOString(), updatedBy: ctx.userId };
    await this.prisma.platformSetting.upsert({ where: { key: COSMOS_KEY }, update: { value }, create: { key: COSMOS_KEY, value } });
    await this.audit.log({ tenantId: '', userId: ctx.userId, ip: ctx.ip }, 'platform.cosmos_token', 'platform_setting', COSMOS_KEY, {});
    return this.platformStatus();
  }

  async removePlatformToken(ctx: Pick<RequestContext, 'userId' | 'ip'>) {
    await this.prisma.platformSetting.deleteMany({ where: { key: COSMOS_KEY } });
    await this.audit.log({ tenantId: '', userId: ctx.userId, ip: ctx.ip }, 'platform.cosmos_token_removed', 'platform_setting', COSMOS_KEY, {});
    return this.platformStatus();
  }

  // ---------- consulta ----------
  private cosmosRequest(token: string, gtin: string) {
    return this.get(`https://api.cosmos.bluesoft.com.br/gtins/${gtin}`, {
      'X-Cosmos-Token': token, 'User-Agent': 'Cosmos-API-Request', 'Content-Type': 'application/json', Accept: 'application/json',
    });
  }

  private async fromCosmos(token: string, gtin: string): Promise<BarcodeInfo | null | 'error'> {
    try {
      const res = await this.cosmosRequest(token, gtin);
      if (res.status === 404) return null;
      if (res.status !== 200) {
        this.log.warn(`Cosmos respondeu ${res.status}`);
        return 'error';
      }
      const b: any = await res.json();
      const description = str(b?.description);
      if (!description) return null;
      const packages = Array.isArray(b.gtins)
        ? b.gtins
          .map((g: any) => ({ gtin: String(g?.gtin ?? ''), type: str(g?.commercial_unit?.type_packaging) ?? 'Embalagem', quantity: Number(g?.commercial_unit?.quantity_packaging ?? 0) }))
          .filter((g: any) => g.gtin && g.gtin !== gtin && g.quantity > 1)
        : [];
      const ncm = str(b?.ncm?.code)?.replace(/\D/g, '') ?? null;
      return {
        gtin, description: description.slice(0, 200), brand: str(b?.brand?.name)?.slice(0, 80) ?? null,
        ncm: ncm && ncm.length === 8 ? ncm : null, cest: str(b?.cest?.code)?.replace(/\D/g, '').slice(0, 10) ?? null,
        imageUrl: str(b?.thumbnail), packages, source: 'Cosmos',
      };
    } catch (e: any) {
      this.log.warn(`Falha na Cosmos: ${e?.name ?? e}`);
      return 'error';
    }
  }

  private async fromOpenFoodFacts(gtin: string): Promise<BarcodeInfo | null | 'error'> {
    try {
      const res = await this.get(
        `https://world.openfoodfacts.org/api/v2/product/${gtin}.json?fields=product_name_pt,product_name,brands,quantity,image_front_url,image_url`,
        { Accept: 'application/json', 'User-Agent': 'DistribuiFlow/1.0 (suporte@distribuiflow.tech)' },
      );
      if (res.status === 404) return null;
      if (res.status !== 200) return 'error';
      const b: any = await res.json();
      const p = b?.product;
      const name = str(p?.product_name_pt) ?? str(p?.product_name);
      if (b?.status !== 1 || !name) return null;
      const quantity = str(p?.quantity);
      const squash = (v: string) => v.toLowerCase().replace(/\s+/g, '');
      const description = quantity && !squash(name).includes(squash(quantity)) ? `${name} ${quantity}` : name;
      return {
        gtin, description: description.slice(0, 200), brand: str(String(p?.brands ?? '').split(',')[0])?.slice(0, 80) ?? null,
        ncm: null, cest: null, imageUrl: str(p?.image_front_url) ?? str(p?.image_url), packages: [], source: 'Open Food Facts',
      };
    } catch (e: any) {
      this.log.warn(`Falha na Open Food Facts: ${e?.name ?? e}`);
      return 'error';
    }
  }

  /** Dados do produto pelo código de barras, ou null se nenhuma base conhece. */
  async lookup(raw: string): Promise<BarcodeInfo | null> {
    const info = await this.lookupBase(raw);
    return info ? { ...info, ncmSuggestion: info.ncm ? null : suggestNcm(info.description) } : null;
  }

  private async lookupBase(raw: string): Promise<BarcodeInfo | null> {
    const gtin = String(raw ?? '').replace(/\D/g, '');
    if (!isValidGtin(gtin)) throw new BusinessError('INVALID_GTIN', 'Código de barras inválido (confira os números)');
    const token = await this.cosmosToken();
    const cached = await this.prisma.barcodeCatalog.findUnique({ where: { gtin } });
    if (cached) {
      const age = Date.now() - cached.fetchedAt.getTime();
      // Achado: vale por 90 dias. Não achado: 7 dias, ou até a Cosmos ser configurada (e ainda não ter sido tentada).
      if (cached.found && age < FOUND_TTL) return cached.data as unknown as BarcodeInfo;
      if (!cached.found && age < MISS_TTL && (cached.triedCosmos || !token)) return null;
    }
    if (!this.enabled()) return null;

    let info: BarcodeInfo | null = null;
    let failed = false;
    if (token) {
      const c = await this.fromCosmos(token, gtin);
      if (c === 'error') failed = true; else info = c;
    }
    if (!info) {
      const o = await this.fromOpenFoodFacts(gtin);
      if (o === 'error') failed = true; else info = o;
    }
    // O que já se sabia (ex.: NCM aprendido de nota de fornecedor) não se perde na renovação.
    const known = cached?.found ? (cached.data as unknown as BarcodeInfo) : null;
    if (known) {
      if (!info) info = known;
      else if (!info.ncm && known.ncm) info = { ...info, ncm: known.ncm, cest: info.cest ?? known.cest };
    }
    // Erro de rede/limite não vira "não encontrado" na memória (tenta de novo na próxima).
    if (info || !failed) {
      const data = { found: !!info, data: (info ?? undefined) as any, source: info?.source ?? null, triedCosmos: !!token, fetchedAt: new Date() };
      await this.prisma.barcodeCatalog.upsert({ where: { gtin }, update: data, create: { gtin, ...data } });
    }
    if (!info && failed) throw new BusinessError('LOOKUP_UNAVAILABLE', 'A consulta do código de barras está indisponível no momento. Preencha manualmente.');
    return info;
  }

  /** Baixa a foto sugerida (só das bases conhecidas) e devolve em base64 para o envio normal de foto. */
  async image(url: string | null): Promise<string | null> {
    let current = url;
    try {
      for (let hop = 0; current && hop < 3; hop++) {
        const u = new URL(current);
        if (u.protocol !== 'https:' || !IMAGE_HOSTS.has(u.hostname)) return null;
        const res = await this.get(u.toString(), { Accept: 'image/*', 'User-Agent': 'DistribuiFlow/1.0 (suporte@distribuiflow.tech)' }, 8000);
        if (res.status >= 300 && res.status < 400) { current = res.headers.get('location') ? new URL(res.headers.get('location')!, u).toString() : null; continue; }
        if (res.status !== 200) return null;
        const type = res.headers.get('content-type') ?? '';
        if (!/^image\/(jpeg|png|webp)/.test(type)) return null;
        if (Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length || buf.length > MAX_IMAGE) return null;
        return `data:${type.split(';')[0]};base64,${buf.toString('base64')}`;
      }
    } catch (e: any) {
      this.log.warn(`Falha ao baixar foto sugerida: ${e?.name ?? e}`);
    }
    return null;
  }
}
