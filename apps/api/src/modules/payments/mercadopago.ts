import { Body, Controller, Delete, Get, Headers, HttpCode, HttpException, Injectable, Logger, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Feature, Perms, Public, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { money } from '../../common/money';
import { ZBody, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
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

export interface MpConfig { terminalId?: string | null; webhookSecretEnc?: string | null; terminals?: { id: string; mode?: string }[] }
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
export class MercadoPagoService {
  private readonly log = new Logger('MercadoPago');
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  webhookUrl(webhookId: string) {
    return `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/webhooks/mercadopago/${webhookId}`;
  }

  private find(tenantId: string) {
    return this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: MP } } });
  }

  async status(ctx: Pick<Ctx, 'tenantId'>) {
    const i = await this.find(ctx.tenantId);
    if (!i) return { connected: false };
    const c = (i.config ?? {}) as MpConfig;
    return {
      connected: true, enabled: i.enabled, environment: i.environment, terminalId: c.terminalId ?? null, terminals: c.terminals ?? [],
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

  async connect(ctx: Ctx, input: { accessToken: string; webhookSecret?: string; environment?: 'SANDBOX' | 'PRODUCTION' }) {
    const token = input.accessToken.trim();
    // Credenciais antigas de teste começam com TEST-; as novas (aba "Teste" do painel) também começam com APP_USR-,
    // então o ambiente é informado na conexão.
    const environment = token.startsWith('TEST-') ? 'SANDBOX' : input.environment ?? 'PRODUCTION';
    const terminals = await new MercadoPagoClient(token).terminals();
    if (environment === 'SANDBOX' && !terminals.some((t) => t.id === MP_VIRTUAL_TERMINAL)) terminals.push({ id: MP_VIRTUAL_TERMINAL, mode: 'PDV', storeId: null, posId: null });
    const existing = await this.find(ctx.tenantId);
    const old = (existing?.config ?? {}) as MpConfig;
    const config: MpConfig = {
      ...old, terminals: terminals.map((t) => ({ id: t.id, mode: t.mode ?? undefined })),
      terminalId: old.terminalId && terminals.some((t) => t.id === old.terminalId) ? old.terminalId : terminals.length === 1 ? terminals[0].id : null,
      ...(input.webhookSecret?.trim() ? { webhookSecretEnc: encryptSecret(input.webhookSecret.trim()) } : {}),
    };
    if (config.terminalId && config.terminalId !== old.terminalId && config.terminalId !== MP_VIRTUAL_TERMINAL) await new MercadoPagoClient(token).setPdvMode(config.terminalId).catch(() => undefined);
    const data = { environment, apiKeyEnc: encryptSecret(token), config: config as any, enabled: true, lastCheckAt: new Date(), lastError: null };
    if (existing) await this.prisma.tenantIntegration.update({ where: { id: existing.id }, data });
    else await this.prisma.tenantIntegration.create({ data: { ...data, tenantId: ctx.tenantId, provider: MP, webhookId: randomBytes(16).toString('hex'), createdById: ctx.userId } });
    await this.audit.log(ctx, 'integration.connect', 'tenant_integration', MP, { provider: MP, environment, terminals: terminals.length });
    return this.status(ctx);
  }

  async settings(ctx: Ctx, input: { terminalId?: string; webhookSecret?: string | null; enabled?: boolean }) {
    const i = await this.find(ctx.tenantId);
    if (!i) throw new NotFound('Integração Mercado Pago');
    const c = (i.config ?? {}) as MpConfig;
    const client = new MercadoPagoClient(decryptSecret(i.apiKeyEnc));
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
    return { integration: i, config: c, client: new MercadoPagoClient(decryptSecret(i.apiKeyEnc)) };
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
      const order = await new MercadoPagoClient(decryptSecret(i.apiKeyEnc)).getOrder(t.providerChargeId);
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
    await client.simulate(t.providerChargeId, status, { type: t.methodCode === 'DEBIT_CARD' ? 'debit_card' : 'credit_card', installments: t.cardInstallments ?? 1 });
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
      const order = await new MercadoPagoClient(decryptSecret(i.apiKeyEnc)).getOrder(dataId);
      await this.apply(t, order);
    }
    return { ok: true };
  }
}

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
