import { Body, Controller, Delete, Get, Headers, HttpCode, HttpException, Injectable, Logger, OnModuleDestroy, OnModuleInit, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response as ExpressResponse } from 'express';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Feature, Perms, PlatformAdmin, Public, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { money } from '../../common/money';
import { ZBody, zPositiveDecimal } from '../../common/zod';
import { PrismaService, tenantContext } from '../../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../auth/totp';

/**
 * Maquininha integrada ao PDV: Mercado Pago Point (API de Orders).
 *  - O PDV cria uma "order" do tipo point para o terminal da empresa; o valor aparece na maquininha.
 *  - Status vem pela consulta GET /v1/orders/{id} (fonte da verdade) e o webhook só antecipa a consulta.
 *  - O terminal precisa estar no modo PDV (PATCH /terminals/v1/setup), feito ao escolher o terminal.
 *  - Nenhum dado de cartão passa pelo DistribuiFlow: só valor, bandeira, parcelas e situação.
 */
export const MP = 'mercadopago';
/** Dispositivo virtual padrão do Mercado Pago para testes sem maquininha física (não aparece na lista de terminais). */
export const MP_VIRTUAL_TERMINAL = 'NEWLAND_N950__SBX0000001';
const MP_BASE = 'https://api.mercadopago.com';
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

export interface MpConfig {
  terminalId?: string | null;
  webhookSecretEnc?: string | null;
  terminals?: { id: string; mode?: string }[];
  /** Conectado pelo botão "Conectar com Mercado Pago" (OAuth): o acesso é renovado sozinho. */
  oauth?: boolean;
  refreshTokenEnc?: string | null;
  expiresAt?: string | null;
  mpUserId?: string | null;
}
const MP_PLATFORM_KEY = 'mercadopago_platform';
interface MpPlatformSettings { clientId: string; clientSecretEnc: string; updatedAt: string; updatedBy?: string | null }
/** Resposta de POST /oauth/token. */
export interface MpTokenResponse { access_token: string; refresh_token?: string; expires_in?: number; user_id?: number | string; live_mode?: boolean; scope?: string }
export interface MpOrder {
  id: string;
  status: string;
  status_detail?: string;
  external_reference?: string;
  transactions?: { payments?: { id?: string; amount?: string; status?: string; status_detail?: string; reference_id?: string; payment_method?: { id?: string; type?: string; installments?: number } }[] };
}

export class MercadoPagoClient {
  static fetchImpl: typeof fetch = (...a) => fetch(...a);
  constructor(private readonly token: string) {}

  async request<T = any>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    let res: Response;
    try {
      res = await MercadoPagoClient.fetchImpl(`${MP_BASE}${path}`, {
        method, headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new BusinessError('MP_UNAVAILABLE', 'Não foi possível falar com o Mercado Pago agora. Tente novamente em instantes.');
    }
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* corpo não-JSON */ }
    if (res.ok) return data as T;
    if (res.status === 401) throw new BusinessError('MP_UNAUTHORIZED', 'Access token do Mercado Pago inválido ou revogado.');
    const msg = data?.errors?.map((e: any) => e.message ?? e.details?.join?.(' ')).filter(Boolean).join(' ') || data?.message || `erro ${res.status}`;
    throw new BusinessError('MP_ERROR', `Mercado Pago: ${msg}`);
  }

  /** POST /oauth/token (autorização, renovação ou credenciais do app). Corpo JSON, conforme a documentação. */
  static async oauthToken(body: Record<string, unknown>): Promise<MpTokenResponse> {
    let res: Response;
    try {
      res = await MercadoPagoClient.fetchImpl(`${MP_BASE}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new BusinessError('MP_UNAVAILABLE', 'Não foi possível falar com o Mercado Pago agora. Tente novamente em instantes.');
    }
    const data: any = await res.json().catch(() => null);
    if (!res.ok || !data?.access_token) {
      const code = data?.error ?? data?.message ?? `erro ${res.status}`;
      throw new BusinessError('MP_OAUTH', code === 'invalid_client' ? 'Client ID ou Client Secret do Mercado Pago inválidos.' : code === 'invalid_grant' ? 'Autorização do Mercado Pago expirada ou já usada. Tente conectar de novo.' : `Mercado Pago: ${code}`);
    }
    return data as MpTokenResponse;
  }

  async terminals() {
    const r = await this.request<any>('GET', '/terminals/v1/list?limit=50');
    const list: any[] = r?.data?.terminals ?? r?.terminals ?? [];
    return list.map((t) => ({ id: String(t.id), mode: t.operating_mode ?? null, storeId: t.store_id ?? null, posId: t.pos_id ?? null }));
  }

  setPdvMode(terminalId: string) {
    return this.request('PATCH', '/terminals/v1/setup', { terminals: [{ id: terminalId, operating_mode: 'PDV' }] });
  }

  createOrder(input: { terminalId: string; amount: string; reference: string; type: 'credit_card' | 'debit_card'; installments: number; description: string }, idempotencyKey: string) {
    return this.request<MpOrder>('POST', '/v1/orders', {
      type: 'point', external_reference: input.reference, expiration_time: 'PT15M', description: input.description.slice(0, 150),
      transactions: { payments: [{ amount: input.amount }] },
      config: {
        point: { terminal_id: input.terminalId, print_on_terminal: 'no_ticket' },
        payment_method: { default_type: input.type, ...(input.type === 'credit_card' ? { default_installments: input.installments, installments_cost: 'seller' } : {}) },
      },
    }, { 'X-Idempotency-Key': idempotencyKey });
  }

  getOrder(id: string) {
    return this.request<MpOrder>('GET', `/v1/orders/${encodeURIComponent(id)}`);
  }

  cancelOrder(id: string) {
    return this.request<MpOrder>('POST', `/v1/orders/${encodeURIComponent(id)}/cancel`, undefined, { 'X-Idempotency-Key': `cancel-${id}` });
  }

  /** Somente credenciais de teste: simula o resultado no terminal (corpo conforme a documentação do Point). */
  simulate(id: string, status: 'processed' | 'failed', p: { type: 'credit_card' | 'debit_card'; installments: number }) {
    return this.request('POST', `/v1/orders/${encodeURIComponent(id)}/events`, {
      status, payment_method_type: p.type, installments: p.installments,
      payment_method_id: p.type === 'debit_card' ? 'debmaster' : 'master',
      status_detail: status === 'processed' ? 'accredited' : 'insufficient_amount',
    });
  }
}

/** Situação da order no Mercado Pago → situação do pagamento no DistribuiFlow. */
export function mapMpStatus(s: string): 'PENDING' | 'CONFIRMED' | 'FAILED' | 'CANCELLED' | 'EXPIRED' | 'REFUNDED' {
  switch (s) {
    case 'processed': return 'CONFIRMED';
    case 'failed': return 'FAILED';
    case 'canceled': case 'cancelled': return 'CANCELLED';
    case 'expired': return 'EXPIRED';
    case 'refunded': return 'REFUNDED';
    default: return 'PENDING'; // created, at_terminal, action_required
  }
}

/**
 * Assinatura x-signature ("ts=...,v1=...") do webhook do Mercado Pago:
 * HMAC-SHA256 (hex) da string "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" com a chave secreta do webhook.
 * Partes ausentes são omitidas do texto. O webhook nunca é a fonte da verdade: sempre reconsultamos a order.
 */
export function validMpSignature(secret: string, header: string | undefined, requestId: string | undefined, dataId: string | undefined) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=').map((x) => x.trim()) as [string, string]));
  if (!parts.ts || !parts.v1) return false;
  const id = dataId && /[a-z]/i.test(dataId) ? dataId.toLowerCase() : dataId;
  const manifest = `${id ? `id:${id};` : ''}${requestId ? `request-id:${requestId};` : ''}ts:${parts.ts};`;
  const expected = Buffer.from(createHmac('sha256', secret).update(manifest).digest('hex'));
  const got = Buffer.from(parts.v1.toLowerCase());
  return expected.length === got.length && timingSafeEqual(expected, got);
}

@Injectable()
export class MercadoPagoService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('MercadoPago');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.MP_SCHEDULER === 'off') return;
    // Uma vez por dia renova os acessos OAuth que vencem nos próximos 30 dias (valem 180 dias).
    this.timer = setInterval(() => this.refreshDue().catch((e) => this.log.error(`Renovação falhou: ${e?.message}`)), 24 * 3600_000);
    setTimeout(() => this.refreshDue().catch(() => undefined), 120_000).unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private appUrl() { return (process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, ''); }
  redirectUri() { return `${this.appUrl()}/api/integrations/mercadopago/oauth/callback`; }

  // ---------- Aplicação da plataforma (Client ID / Client Secret) ----------

  private async platform(): Promise<MpPlatformSettings | null> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: MP_PLATFORM_KEY } });
    const v = row?.value as unknown as MpPlatformSettings | undefined;
    return v?.clientId && v.clientSecretEnc ? v : null;
  }

  async platformStatus() {
    const p = await this.platform();
    const connected = await this.prisma.tenantIntegration.count({ where: { provider: MP, config: { path: ['oauth'], equals: true } } });
    return { configured: !!p, clientId: p?.clientId ?? null, updatedAt: p?.updatedAt ?? null, redirectUri: this.redirectUri(), connected };
  }

  async savePlatform(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>, input: { clientId: string; clientSecret: string }) {
    // Valida o par pedindo um token do próprio app (client_credentials).
    await MercadoPagoClient.oauthToken({ client_id: input.clientId, client_secret: input.clientSecret, grant_type: 'client_credentials' });
    const value: MpPlatformSettings = { clientId: input.clientId, clientSecretEnc: encryptSecret(input.clientSecret), updatedAt: new Date().toISOString(), updatedBy: ctx.userId };
    await this.prisma.platformSetting.upsert({ where: { key: MP_PLATFORM_KEY }, update: { value: value as any }, create: { key: MP_PLATFORM_KEY, value: value as any } });
    await this.audit.log(ctx, 'platform.mercadopago_app', 'platform_setting', MP_PLATFORM_KEY, { clientId: input.clientId });
    return this.platformStatus();
  }

  async removePlatform(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>) {
    await this.prisma.platformSetting.deleteMany({ where: { key: MP_PLATFORM_KEY } });
    await this.audit.log(ctx, 'platform.mercadopago_app_removed', 'platform_setting', MP_PLATFORM_KEY, {});
    return this.platformStatus();
  }

  // ---------- Conectar com Mercado Pago (OAuth) ----------

  private stateKey(p: MpPlatformSettings) {
    return createHash('sha256').update(`mp-oauth-state:${decryptSecret(p.clientSecretEnc)}`).digest();
  }

  /** Link para o cliente autorizar: o state assinado leva empresa, usuário e validade (15 min). */
  async oauthStart(ctx: Ctx) {
    const p = await this.platform();
    if (!p) throw new BusinessError('MP_PLATFORM_NOT_CONFIGURED', 'A conexão automática com o Mercado Pago ainda não foi liberada. Use a opção avançada (token) ou fale com o suporte.');
    const payload = Buffer.from(JSON.stringify({ t: ctx.tenantId, u: ctx.userId, e: Date.now() + 15 * 60_000, n: randomBytes(8).toString('hex') })).toString('base64url');
    const state = `${payload}.${createHmac('sha256', this.stateKey(p)).update(payload).digest('base64url')}`;
    const q = new URLSearchParams({ client_id: p.clientId, response_type: 'code', platform_id: 'mp', state, redirect_uri: this.redirectUri() });
    return { url: `https://auth.mercadopago.com/authorization?${q.toString()}` };
  }

  private readState(p: MpPlatformSettings, state: string) {
    const [payload, sig] = String(state ?? '').split('.');
    if (!payload || !sig) return null;
    const expected = Buffer.from(createHmac('sha256', this.stateKey(p)).update(payload).digest('base64url'));
    const got = Buffer.from(sig);
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
    try {
      const v = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return v?.t && v.e > Date.now() ? (v as { t: string; u: string }) : null;
    } catch { return null; }
  }

  /** Retorno do Mercado Pago: troca o código pelo acesso à conta do cliente. Devolve para onde redirecionar. */
  async oauthCallback(q: { code?: string; state?: string; error?: string }) {
    const back = (ok: boolean, msg?: string) => `${this.appUrl()}/configuracoes?tab=integracoes&mp=${ok ? 'ok' : 'erro'}${msg ? `&msg=${encodeURIComponent(msg.slice(0, 200))}` : ''}`;
    const p = await this.platform();
    if (!p) return back(false, 'Conexão automática indisponível.');
    const st = this.readState(p, q.state ?? '');
    if (!st) return back(false, 'Link de autorização inválido ou expirado. Clique em Conectar de novo.');
    if (q.error || !q.code) return back(false, q.error === 'access_denied' ? 'Autorização cancelada no Mercado Pago.' : 'O Mercado Pago não autorizou a conexão.');
    try {
      const tk = await MercadoPagoClient.oauthToken({ client_id: p.clientId, client_secret: decryptSecret(p.clientSecretEnc), grant_type: 'authorization_code', code: q.code, redirect_uri: this.redirectUri() });
      const ctx = { tenantId: st.t, userId: st.u, ip: 'mercadopago-oauth', permissions: new Set<string>() } as unknown as Ctx;
      await tenantContext.run({ tenantId: st.t }, async () => {
        await this.connect(ctx, { accessToken: tk.access_token, environment: tk.live_mode === false ? 'SANDBOX' : 'PRODUCTION' }, {
          oauth: true, refreshTokenEnc: tk.refresh_token ? encryptSecret(tk.refresh_token) : null,
          expiresAt: new Date(Date.now() + (tk.expires_in ?? 15552000) * 1000).toISOString(), mpUserId: tk.user_id != null ? String(tk.user_id) : null,
        });
      });
      return back(true);
    } catch (e: any) {
      this.log.warn(`OAuth Mercado Pago falhou: ${e?.response?.message ?? e?.message}`);
      return back(false, e?.response?.message ?? 'Não foi possível concluir a conexão.');
    }
  }

  /** Access token da empresa; renova antes de vencer quando a conexão foi pelo botão (OAuth). */
  private async accessToken(i: { id: string; apiKeyEnc: string; config: unknown }, force = false) {
    const c = (i.config ?? {}) as MpConfig;
    const due = c.expiresAt ? new Date(c.expiresAt).getTime() - Date.now() < 30 * 86400_000 : false;
    if (!c.oauth || !c.refreshTokenEnc || (!due && !force)) return decryptSecret(i.apiKeyEnc);
    const p = await this.platform();
    if (!p) return decryptSecret(i.apiKeyEnc);
    try {
      const tk = await MercadoPagoClient.oauthToken({ client_id: p.clientId, client_secret: decryptSecret(p.clientSecretEnc), grant_type: 'refresh_token', refresh_token: decryptSecret(c.refreshTokenEnc) });
      // O refresh_token muda a cada renovação: guarda o novo.
      const config: MpConfig = { ...c, refreshTokenEnc: tk.refresh_token ? encryptSecret(tk.refresh_token) : c.refreshTokenEnc, expiresAt: new Date(Date.now() + (tk.expires_in ?? 15552000) * 1000).toISOString() };
      await this.prisma.tenantIntegration.update({ where: { id: i.id }, data: { apiKeyEnc: encryptSecret(tk.access_token), config: config as any, lastError: null } });
      return tk.access_token;
    } catch (e: any) {
      const msg = 'A conexão com o Mercado Pago precisa ser refeita: clique em Conectar com Mercado Pago.';
      await this.prisma.tenantIntegration.update({ where: { id: i.id }, data: { lastError: msg } }).catch(() => undefined);
      this.log.warn(`Renovação do acesso Mercado Pago falhou: ${e?.response?.message ?? e?.message}`);
      return decryptSecret(i.apiKeyEnc);
    }
  }

  /** Rotina diária: renova os acessos OAuth perto do vencimento (cada empresa no próprio contexto). */
  async refreshDue() {
    const rows = await this.prisma.tenantIntegration.findMany({ where: { provider: MP, config: { path: ['oauth'], equals: true } } });
    let renewed = 0;
    for (const i of rows) {
      const c = (i.config ?? {}) as MpConfig;
      if (!c.expiresAt || new Date(c.expiresAt).getTime() - Date.now() >= 30 * 86400_000) continue;
      await tenantContext.run({ tenantId: i.tenantId }, async () => { await this.accessToken(i); });
      renewed++;
    }
    return { renewed };
  }

  webhookUrl(webhookId: string) {
    return `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/webhooks/mercadopago/${webhookId}`;
  }

  private find(tenantId: string) {
    return this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: MP } } });
  }

  async status(ctx: Pick<Ctx, 'tenantId'>) {
    const i = await this.find(ctx.tenantId);
    const platformAvailable = !!(await this.platform());
    if (!i) return { connected: false, platformAvailable };
    const c = (i.config ?? {}) as MpConfig;
    return {
      connected: true, platformAvailable, oauth: !!c.oauth, expiresAt: c.expiresAt ?? null,
      enabled: i.enabled, environment: i.environment, terminalId: c.terminalId ?? null, terminals: c.terminals ?? [],
      webhookUrl: this.webhookUrl(i.webhookId), webhookSecretSet: !!c.webhookSecretEnc, lastCheckAt: i.lastCheckAt, lastError: i.lastError, updatedAt: i.updatedAt,
      ready: i.enabled && !!c.terminalId,
    };
  }

  /** Para o PDV: só diz se a maquininha está pronta (sem dados sensíveis). */
  async pdvStatus(tenantId: string) {
    const i = await this.find(tenantId);
    const c = (i?.config ?? {}) as MpConfig;
    return { ready: !!i?.enabled && !!c.terminalId, sandbox: i?.environment === 'SANDBOX' };
  }

  async connect(ctx: Ctx, input: { accessToken: string; webhookSecret?: string; environment?: 'SANDBOX' | 'PRODUCTION' }, extra: Partial<MpConfig> = { oauth: false, refreshTokenEnc: null, expiresAt: null }) {
    const token = input.accessToken.trim();
    // Credenciais antigas de teste começam com TEST-; as novas (aba "Teste" do painel) também começam com APP_USR-,
    // então o ambiente é informado na conexão.
    const environment = token.startsWith('TEST-') ? 'SANDBOX' : input.environment ?? 'PRODUCTION';
    const terminals = await new MercadoPagoClient(token).terminals();
    if (environment === 'SANDBOX' && !terminals.some((t) => t.id === MP_VIRTUAL_TERMINAL)) terminals.push({ id: MP_VIRTUAL_TERMINAL, mode: 'PDV', storeId: null, posId: null });
    const existing = await this.find(ctx.tenantId);
    const old = (existing?.config ?? {}) as MpConfig;
    const config: MpConfig = {
      ...old, ...extra, terminals: terminals.map((t) => ({ id: t.id, mode: t.mode ?? undefined })),
      terminalId: old.terminalId && terminals.some((t) => t.id === old.terminalId) ? old.terminalId : terminals.length === 1 ? terminals[0].id : null,
      ...(input.webhookSecret?.trim() ? { webhookSecretEnc: encryptSecret(input.webhookSecret.trim()) } : {}),
    };
    if (config.terminalId && config.terminalId !== old.terminalId && config.terminalId !== MP_VIRTUAL_TERMINAL) await new MercadoPagoClient(token).setPdvMode(config.terminalId).catch(() => undefined);
    const data = { environment, apiKeyEnc: encryptSecret(token), config: config as any, enabled: true, lastCheckAt: new Date(), lastError: null };
    if (existing) await this.prisma.tenantIntegration.update({ where: { id: existing.id }, data });
    else await this.prisma.tenantIntegration.create({ data: { ...data, tenantId: ctx.tenantId, provider: MP, webhookId: randomBytes(16).toString('hex'), createdById: ctx.userId } });
    await this.audit.log(ctx, 'integration.connect', 'tenant_integration', MP, { provider: MP, environment, terminals: terminals.length, oauth: !!extra.oauth });
    return this.status(ctx);
  }

  async settings(ctx: Ctx, input: { terminalId?: string; webhookSecret?: string | null; enabled?: boolean }) {
    const i = await this.find(ctx.tenantId);
    if (!i) throw new NotFound('Integração Mercado Pago');
    const c = (i.config ?? {}) as MpConfig;
    const client = new MercadoPagoClient(await this.accessToken(i));
    const config: MpConfig = { ...c };
    if (input.terminalId !== undefined) {
      const terminals = await client.terminals();
      const virtual = i.environment === 'SANDBOX' && input.terminalId === MP_VIRTUAL_TERMINAL;
      if (i.environment === 'SANDBOX' && !terminals.some((t) => t.id === MP_VIRTUAL_TERMINAL)) terminals.push({ id: MP_VIRTUAL_TERMINAL, mode: 'PDV', storeId: null, posId: null });
      if (!terminals.some((t) => t.id === input.terminalId)) throw new BusinessError('MP_TERMINAL', 'Terminal não encontrado nesta conta do Mercado Pago.');
      if (!virtual) await client.setPdvMode(input.terminalId);
      config.terminalId = input.terminalId;
      config.terminals = terminals.map((t) => ({ id: t.id, mode: t.id === input.terminalId ? 'PDV' : t.mode ?? undefined }));
    }
    if (input.webhookSecret !== undefined) config.webhookSecretEnc = input.webhookSecret?.trim() ? encryptSecret(input.webhookSecret.trim()) : null;
    await this.prisma.tenantIntegration.update({ where: { id: i.id }, data: { config: config as any, ...(input.enabled !== undefined ? { enabled: input.enabled } : {}) } });
    await this.audit.log(ctx, 'integration.settings', 'tenant_integration', MP, { provider: MP, terminalId: input.terminalId, enabled: input.enabled, webhookSecret: input.webhookSecret !== undefined });
    return this.status(ctx);
  }

  /** Relê as maquininhas da conta (ex.: Point vinculada depois de conectar). */
  async refreshTerminals(ctx: Ctx) {
    const i = await this.find(ctx.tenantId);
    if (!i) throw new NotFound('Integração Mercado Pago');
    const c = (i.config ?? {}) as MpConfig;
    const terminals = await new MercadoPagoClient(await this.accessToken(i)).terminals();
    if (i.environment === 'SANDBOX' && !terminals.some((t) => t.id === MP_VIRTUAL_TERMINAL)) terminals.push({ id: MP_VIRTUAL_TERMINAL, mode: 'PDV', storeId: null, posId: null });
    const config: MpConfig = {
      ...c, terminals: terminals.map((t) => ({ id: t.id, mode: t.mode ?? undefined })),
      terminalId: c.terminalId && terminals.some((t) => t.id === c.terminalId) ? c.terminalId : null,
    };
    await this.prisma.tenantIntegration.update({ where: { id: i.id }, data: { config: config as any, lastCheckAt: new Date() } });
    return this.status(ctx);
  }

  async disconnect(ctx: Ctx) {
    await this.prisma.tenantIntegration.deleteMany({ where: { tenantId: ctx.tenantId, provider: MP } });
    await this.audit.log(ctx, 'integration.disconnect', 'tenant_integration', MP, { provider: MP });
    return { connected: false };
  }

  private async client(tenantId: string) {
    const i = await this.find(tenantId);
    const c = (i?.config ?? {}) as MpConfig;
    if (!i || !i.enabled) throw new BusinessError('MP_NOT_CONNECTED', 'Conecte a maquininha (Mercado Pago Point) em Configurações › Integrações.');
    if (!c.terminalId) throw new BusinessError('MP_NO_TERMINAL', 'Escolha o terminal da maquininha em Configurações › Integrações.');
    return { integration: i, config: c, client: new MercadoPagoClient(await this.accessToken(i)) };
  }

  view(t: { id: string; providerChargeId: string | null; amount: any; status: string; methodCode: string; cardBrand: string | null; cardInstallments: number | null; saleId: string | null }, sandbox?: boolean) {
    return { id: t.id, orderId: t.providerChargeId, amount: String(t.amount), status: t.status, method: t.methodCode, cardBrand: t.cardBrand, installments: t.cardInstallments, used: !!t.saleId, sandbox: !!sandbox };
  }

  /** Envia a cobrança para a maquininha. */
  async createCharge(ctx: Ctx, input: { amount: string; method: 'CREDIT_CARD' | 'DEBIT_CARD'; installments?: number }) {
    const { client, config, integration } = await this.client(ctx.tenantId);
    const amount = money(input.amount);
    const installments = input.method === 'CREDIT_CARD' ? Math.max(1, input.installments ?? 1) : 1;
    const tx = await this.prisma.paymentTransaction.create({
      data: {
        tenantId: ctx.tenantId, methodCode: input.method, amount, netAmount: amount, status: 'PENDING', provider: MP, createdById: ctx.userId,
        cardMode: input.method === 'DEBIT_CARD' ? 'DEBIT' : installments > 1 ? 'CREDIT_INSTALLMENTS' : 'CREDIT_1X', cardInstallments: installments,
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
    });
    try {
      const order = await client.createOrder({ terminalId: config.terminalId!, amount: amount.toFixed(2), reference: tx.id, type: input.method === 'CREDIT_CARD' ? 'credit_card' : 'debit_card', installments, description: 'Venda DistribuiFlow' }, tx.id);
      const saved = await this.prisma.paymentTransaction.update({ where: { id: tx.id }, data: { providerChargeId: order.id } });
      await this.audit.log(ctx, 'card.charge_create', 'payment_transaction', tx.id, { amount: amount.toString(), provider: MP, method: input.method, installments });
      return this.view(saved, integration.environment === 'SANDBOX');
    } catch (e) {
      await this.prisma.paymentTransaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
      throw e;
    }
  }

  private async charge(tenantId: string, id: string) {
    const t = await this.prisma.paymentTransaction.findFirst({ where: { id, tenantId, provider: MP } });
    if (!t) throw new NotFound('Cobrança na maquininha');
    return t;
  }

  /** Atualiza a cobrança a partir da order no Mercado Pago (fonte da verdade). */
  private async apply(t: { id: string; status: string }, order: MpOrder) {
    const next = mapMpStatus(order.status);
    if (next === t.status || t.status !== 'PENDING') return;
    const p = order.transactions?.payments?.[0];
    await this.prisma.paymentTransaction.updateMany({
      where: { id: t.id, status: 'PENDING' },
      data: {
        status: next, confirmationSource: next === 'CONFIRMED' ? 'PROVIDER' : undefined, confirmedAt: next === 'CONFIRMED' ? new Date() : undefined,
        providerTransactionId: p?.id ?? undefined, cardBrand: p?.payment_method?.id?.toUpperCase() ?? undefined,
        cardInstallments: p?.payment_method?.installments ?? undefined, authorizationCode: p?.reference_id ?? undefined,
      },
    });
  }

  async getCharge(ctx: Pick<Ctx, 'tenantId'>, id: string) {
    let t = await this.charge(ctx.tenantId, id);
    const i = await this.find(ctx.tenantId);
    if (t.status === 'PENDING' && t.providerChargeId && i) {
      const order = await new MercadoPagoClient(await this.accessToken(i)).getOrder(t.providerChargeId);
      await this.apply(t, order);
      t = await this.charge(ctx.tenantId, id);
    }
    return this.view(t, i?.environment === 'SANDBOX');
  }

  async cancelCharge(ctx: Ctx, id: string) {
    const t = await this.charge(ctx.tenantId, id);
    if (t.status !== 'PENDING') throw new BusinessError('CHARGE_NOT_PENDING', 'Só é possível cancelar cobranças que ainda não foram pagas.');
    const { client } = await this.client(ctx.tenantId);
    if (t.providerChargeId) {
      const order = await client.cancelOrder(t.providerChargeId).catch(async (e) => {
        // Já pago no terminal enquanto cancelava? Reconsulta e respeita o resultado.
        const o = await client.getOrder(t.providerChargeId!);
        if (o.status === 'processed') return o;
        throw e;
      });
      await this.apply(t, order.status === 'processed' ? order : { ...order, status: 'canceled' });
    } else {
      await this.prisma.paymentTransaction.updateMany({ where: { id: t.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    }
    await this.audit.log(ctx, 'card.charge_cancel', 'payment_transaction', t.id, { provider: MP });
    return this.getCharge(ctx, id);
  }

  async simulate(ctx: Ctx, id: string, status: 'processed' | 'failed') {
    const t = await this.charge(ctx.tenantId, id);
    const { client, integration } = await this.client(ctx.tenantId);
    if (integration.environment !== 'SANDBOX') throw new BusinessError('NOT_SANDBOX', 'Simulação disponível apenas com credenciais de teste do Mercado Pago.');
    if (!t.providerChargeId) throw new NotFound('Cobrança');
    await client.simulate(t.providerChargeId, status, { type: t.methodCode === 'DEBIT_CARD' ? 'debit_card' : 'credit_card', installments: t.cardInstallments ?? 1 })
      .catch((e: any) => { if (!/status transition/i.test(String(e?.response?.message ?? e?.message))) throw e; }); // clique repetido: já mudou
    // O Mercado Pago avisa que a mudança pode levar até 10 s: a tela continua consultando.
    return this.getCharge(ctx, id);
  }

  /** Webhook: confere a assinatura (se a chave foi cadastrada) e reconsulta a order. */
  async handleWebhook(webhookId: string, raw: Buffer, headers: { signature?: string; requestId?: string }, queryDataId?: string) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { webhookId } });
    if (!i || i.provider !== MP) throw new HttpException({ code: 'NOT_FOUND', message: 'Webhook desconhecido' }, 404);
    let body: any = {};
    try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { throw new BusinessError('INVALID_PAYLOAD', 'Payload inválido'); }
    const dataId = String(queryDataId ?? body?.data?.id ?? '');
    const c = (i.config ?? {}) as MpConfig;
    if (c.webhookSecretEnc && !validMpSignature(decryptSecret(c.webhookSecretEnc), headers.signature, headers.requestId, dataId || undefined)) {
      this.log.warn(`Webhook Mercado Pago rejeitado (assinatura) webhookId=${webhookId.slice(0, 6)}…`);
      throw new HttpException({ code: 'INVALID_SIGNATURE', message: 'Assinatura inválida' }, 401);
    }
    if (!dataId || (body?.type && body.type !== 'order')) return { ok: true, ignored: true };
    const t = await this.prisma.paymentTransaction.findFirst({ where: { tenantId: i.tenantId, provider: MP, providerChargeId: dataId } });
    if (!t) return { ok: true, ignored: true };
    if (t.status === 'PENDING') {
      const order = await new MercadoPagoClient(await this.accessToken(i)).getOrder(dataId);
      await this.apply(t, order);
    }
    return { ok: true };
  }
}

const platformSchema = z.object({ clientId: z.string().trim().min(5).max(100), clientSecret: z.string().trim().min(10).max(300) });
const connectSchema = z.object({ accessToken: z.string().trim().min(20).max(300), webhookSecret: z.string().trim().max(200).optional(), environment: z.enum(['SANDBOX', 'PRODUCTION']).optional() });
const settingsSchema = z.object({ terminalId: z.string().trim().min(3).max(100).optional(), webhookSecret: z.string().trim().max(200).nullish(), enabled: z.boolean().optional() });
const chargeSchema = z.object({ amount: zPositiveDecimal, method: z.enum(['CREDIT_CARD', 'DEBIT_CARD']), installments: z.number().int().min(1).max(12).optional() });
const simulateSchema = z.object({ status: z.enum(['processed', 'failed']).default('processed') });

@ApiTags('Integrações')
@Controller('integrations/mercadopago')
export class MercadoPagoIntegrationController {
  constructor(private readonly mp: MercadoPagoService) {}

  @Get()
  @Perms('settings.manage')
  status(@Ctx() ctx: RequestContext) {
    return this.mp.status(ctx);
  }

  @Put()
  @Perms('settings.manage')
  @Feature('integrations')
  @ZBody(connectSchema)
  connect(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof connectSchema>) {
    return this.mp.connect(ctx, body);
  }

  @Patch()
  @Perms('settings.manage')
  @ZBody(settingsSchema)
  settings(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) {
    return this.mp.settings(ctx, body);
  }

  @Post('terminals/refresh')
  @HttpCode(200)
  @Perms('settings.manage')
  refreshTerminals(@Ctx() ctx: RequestContext) {
    return this.mp.refreshTerminals(ctx);
  }

  /** Botão "Conectar com Mercado Pago": devolve o link de autorização. */
  @Get('oauth/start')
  @Perms('settings.manage')
  @Feature('integrations')
  oauthStart(@Ctx() ctx: RequestContext) {
    return this.mp.oauthStart(ctx);
  }

  @Delete()
  @Perms('settings.manage')
  disconnect(@Ctx() ctx: RequestContext) {
    return this.mp.disconnect(ctx);
  }
}

@ApiTags('Pagamentos')
@Controller('payments/card')
export class CardTerminalController {
  constructor(private readonly mp: MercadoPagoService) {}

  @Get('terminal')
  @Perms('sales.create')
  terminal(@Ctx() ctx: RequestContext) {
    return this.mp.pdvStatus(ctx.tenantId);
  }

  @Post('charges')
  @Perms('sales.create')
  @Feature('integrations')
  @ZBody(chargeSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof chargeSchema>) {
    return this.mp.createCharge(ctx, body);
  }

  @Get('charges/:id')
  @Perms('sales.create')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.mp.getCharge(ctx, id);
  }

  @Post('charges/:id/cancel')
  @HttpCode(200)
  @Perms('sales.create')
  cancel(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.mp.cancelCharge(ctx, id);
  }

  @Post('charges/:id/simulate')
  @HttpCode(200)
  @Perms('sales.create')
  @ZBody(simulateSchema)
  simulate(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof simulateSchema>) {
    return this.mp.simulate(ctx, id, body.status);
  }
}

/** Retorno do Mercado Pago depois que o cliente autoriza (navegador redirecionado; autenticado pelo state assinado). */
@ApiTags('Integrações')
@Controller('integrations/mercadopago/oauth')
export class MercadoPagoOAuthController {
  constructor(private readonly mp: MercadoPagoService) {}

  @Public()
  @Get('callback')
  async callback(@Query() q: Record<string, any>, @Res() res: ExpressResponse) {
    res.redirect(302, await this.mp.oauthCallback({ code: q.code, state: q.state, error: q.error }));
  }
}

@ApiTags('Plataforma (SaaS)')
@PlatformAdmin()
@Controller('platform/settings/mercadopago')
export class MercadoPagoPlatformController {
  constructor(private readonly mp: MercadoPagoService) {}

  @Get()
  status() {
    return this.mp.platformStatus();
  }

  @Put()
  @ZBody(platformSchema)
  save(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof platformSchema>) {
    return this.mp.savePlatform(ctx, body);
  }

  @Delete()
  remove(@Ctx() ctx: RequestContext) {
    return this.mp.removePlatform(ctx);
  }
}

@ApiTags('Webhooks')
@Controller('webhooks/mercadopago')
export class MercadoPagoWebhookController {
  constructor(private readonly mp: MercadoPagoService) {}

  @Public()
  @SkipThrottle()
  @Post(':webhookId')
  @HttpCode(200)
  receive(@Param('webhookId') webhookId: string, @Req() req: Request & { rawBody?: Buffer }, @Query() q: Record<string, any>, @Headers('x-signature') signature?: string, @Headers('x-request-id') requestId?: string) {
    return this.mp.handleWebhook(webhookId, req.rawBody ?? Buffer.alloc(0), { signature, requestId }, q['data.id'] ?? q.data?.id ?? q.id);
  }
}
