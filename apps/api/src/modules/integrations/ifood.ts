import { Body, Controller, Delete, Get, Headers, HttpCode, HttpException, Injectable, Logger, OnModuleDestroy, OnModuleInit, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { onlyDigits } from '../../common/br';
import { Ctx, Feature, PlatformAdmin, Perms, Public, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService, tenantContext } from '../../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../auth/totp';
import { OrderInput, OrdersService } from '../orders/orders.service';

/**
 * Pedidos do iFood direto na Central de pedidos (Merchant API, aplicativo CENTRALIZADO da plataforma).
 *  - Uma credencial (clientId/clientSecret) do DistribuiFlow atende todas as lojas; cada empresa informa o
 *    ID da sua loja (merchantId) e autoriza o aplicativo no Portal do Parceiro.
 *  - Polling a cada 30 s em GET /events/v1.0/events:polling com x-polling-merchants (lotes de 100);
 *    cada evento é GRAVADO antes do ACK (POST /events/v1.0/events/acknowledgment) e processado depois.
 *  - PLC (novo pedido): busca os detalhes, casa os itens pelo código PDV (externalCode = SKU) ou EAN,
 *    cria o pedido com os preços do iFood e, se configurado, confirma no iFood (prazo de 8 min).
 *  - CAN cancela o pedido local; CFM confirma o local se ainda estiver novo.
 *  - Ações feitas na central (confirmar, saiu para entrega, cancelar) são enviadas ao iFood.
 */
export const IFOOD = 'ifood';
const IFOOD_PLATFORM_KEY = 'ifood_platform';
const BASE = 'https://merchant-api.ifood.com.br';
const MAX_ATTEMPTS = 5;

interface IfoodPlatformSettings { clientId: string; clientSecretEnc: string; updatedAt: string; updatedBy?: string | null }
export interface IfoodTenantConfig { merchantId: string; autoConfirm: boolean }

export class IfoodClient {
  static fetchImpl: typeof fetch = (...a) => fetch(...a);
  private static cache = new Map<string, { token: string; until: number }>();
  static clearCache() { IfoodClient.cache.clear(); }

  constructor(private readonly clientId: string, private readonly clientSecret: string) {}

  async token(force = false) {
    const hit = IfoodClient.cache.get(this.clientId);
    if (!force && hit && hit.until > Date.now()) return hit.token;
    let res: Response;
    try {
      res = await IfoodClient.fetchImpl(`${BASE}/authentication/v1.0/oauth/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grantType: 'client_credentials', clientId: this.clientId, clientSecret: this.clientSecret }).toString(),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new BusinessError('IFOOD_UNAVAILABLE', 'Não foi possível falar com o iFood agora.');
    }
    const data: any = await res.json().catch(() => null);
    if (!res.ok || !data?.accessToken) throw new BusinessError('IFOOD_UNAUTHORIZED', 'O iFood não aceitou o clientId/clientSecret do aplicativo.');
    const ttl = Math.max(60, Number(data.expiresIn ?? 3600) - 120) * 1000;
    IfoodClient.cache.set(this.clientId, { token: data.accessToken, until: Date.now() + ttl });
    return data.accessToken as string;
  }

  async request(method: 'GET' | 'POST', path: string, body?: unknown, headers: Record<string, string> = {}, retry = true): Promise<{ status: number; data: any }> {
    const token = await this.token();
    let res: Response;
    try {
      res = await IfoodClient.fetchImpl(`${BASE}${path}`, {
        method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new BusinessError('IFOOD_UNAVAILABLE', 'Não foi possível falar com o iFood agora.');
    }
    if (res.status === 401 && retry) {
      IfoodClient.cache.delete(this.clientId);
      return this.request(method, path, body, headers, false);
    }
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* corpo não-JSON */ }
    return { status: res.status, data };
  }

  private async ok(method: 'GET' | 'POST', path: string, body?: unknown) {
    const r = await this.request(method, path, body);
    if (r.status >= 400) throw new BusinessError('IFOOD_ERROR', String(r.data?.error?.message ?? r.data?.message ?? `erro ${r.status}`));
    return r.data;
  }

  polling(merchantIds: string[]) {
    return this.request('GET', '/events/v1.0/events:polling?categories=ALL', undefined, { 'x-polling-merchants': merchantIds.join(',') });
  }
  ack(ids: string[]) {
    return this.ok('POST', '/events/v1.0/events/acknowledgment', ids.map((id) => ({ id })));
  }
  order(id: string) { return this.ok('GET', `/order/v1.0/orders/${encodeURIComponent(id)}`); }
  confirm(id: string) { return this.ok('POST', `/order/v1.0/orders/${encodeURIComponent(id)}/confirm`); }
  readyToPickup(id: string) { return this.ok('POST', `/order/v1.0/orders/${encodeURIComponent(id)}/readyToPickup`); }
  dispatch(id: string) { return this.ok('POST', `/order/v1.0/orders/${encodeURIComponent(id)}/dispatch`, { deliveredBy: 'MERCHANT' }); }
  cancellationReasons(id: string) { return this.ok('GET', `/order/v1.0/orders/${encodeURIComponent(id)}/cancellationReasons`); }
  requestCancellation(id: string, code: string, reason: string) { return this.ok('POST', `/order/v1.0/orders/${encodeURIComponent(id)}/requestCancellation`, { reason, cancellationCode: code }); }
}

/** Chave do vínculo (de-para): nome do item em minúsculas, sem acentos e sem espaços repetidos. */
export function itemKey(name: string) {
  return String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 300);
}

const OFFLINE_METHOD: Record<string, OrderInput['paymentMethod']> = { CASH: 'CASH', CREDIT: 'CREDIT_CARD', DEBIT: 'DEBIT_CARD', PIX: 'PIX' };

/** Converte os detalhes do pedido do iFood no pedido da central (sem os produtos, que são casados à parte). */
export function mapIfoodOrder(d: any) {
  const total = d.total ?? {};
  const pending = Number(d.payments?.pending ?? 0);
  const offline = (d.payments?.methods ?? []).find((m: any) => m.type === 'OFFLINE');
  const paymentMethod: OrderInput['paymentMethod'] = pending > 0 && offline ? OFFLINE_METHOD[offline.method] ?? 'PAID_IN_APP' : 'PAID_IN_APP';
  const addr = d.delivery?.deliveryAddress ?? {};
  const delivery = d.orderType === 'DELIVERY';
  const phone = onlyDigits(String(d.customer?.phone?.number ?? ''));
  const notes = [
    `iFood #${d.displayId ?? ''}`.trim(),
    d.customer?.phone?.localizer ? `Telefone iFood: ${d.customer.phone.number ?? ''} localizador ${d.customer.phone.localizer}` : null,
    d.delivery?.deliveredBy === 'IFOOD' ? 'Entrega pelo iFood' : d.delivery?.deliveredBy === 'MERCHANT' ? 'Entrega própria' : null,
    d.delivery?.observations ? `Obs.: ${d.delivery.observations}` : null,
    ...(d.items ?? []).filter((i: any) => i.observations).map((i: any) => `${i.name}: ${i.observations}`),
    d.orderTiming === 'SCHEDULED' && d.schedule?.deliveryDateTimeStart ? `Agendado para ${new Date(d.schedule.deliveryDateTimeStart).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : null,
  ].filter(Boolean).join(' · ');
  return {
    customerName: String(d.customer?.name ?? 'Cliente iFood').slice(0, 120),
    customerPhone: phone && !phone.startsWith('0800') && phone.length >= 10 ? phone : undefined,
    deliveryType: (delivery ? 'DELIVERY' : 'PICKUP') as 'DELIVERY' | 'PICKUP',
    address: delivery ? {
      street: addr.streetName || addr.formattedAddress || 'Endereço no iFood', addressNumber: addr.streetNumber ?? undefined, complement: addr.complement ?? undefined,
      district: addr.neighborhood ?? undefined, city: addr.city ?? undefined, state: addr.state ?? undefined,
      zipCode: addr.postalCode && onlyDigits(String(addr.postalCode)).replace(/^0+$/, '') ? onlyDigits(String(addr.postalCode)) : undefined, reference: addr.reference ?? undefined,
    } : undefined,
    deliveryFee: delivery ? money(D(total.deliveryFee ?? 0).plus(total.additionalFees ?? 0)).toFixed(2) : '0',
    discount: money(total.benefits ?? 0).toFixed(2),
    paymentMethod,
    changeFor: paymentMethod === 'CASH' && offline?.cash?.changeFor ? money(offline.cash.changeFor).toFixed(2) : undefined,
    notes: notes.slice(0, 1000),
    orderAmount: money(total.orderAmount ?? 0).toFixed(2),
  };
}

@Injectable()
export class IfoodService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('iFood');
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly orders: OrdersService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.IFOOD_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error(`Polling falhou: ${e?.message}`)), 30_000);
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      // Evento preso em processamento (queda no meio) volta para a fila.
      await this.prisma.ifoodEvent.updateMany({ where: { status: 'PROCESSING', receivedAt: { lt: new Date(Date.now() - 5 * 60_000) } }, data: { status: 'PENDING' } });
      await this.pollOnce();
      await this.processPending();
    } finally {
      this.running = false;
    }
  }

  /** Dispara o processamento sem esperar (usado pelo webhook, que precisa responder em até 5 s). */
  private kick() {
    setImmediate(() => this.processPending().catch((e) => this.log.error(`Processamento falhou: ${e?.message}`)));
  }

  // ---------- Plataforma ----------

  private async platform(): Promise<IfoodPlatformSettings | null> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: IFOOD_PLATFORM_KEY } });
    const v = row?.value as unknown as IfoodPlatformSettings | undefined;
    return v?.clientId && v.clientSecretEnc ? v : null;
  }

  async client() {
    const p = await this.platform();
    return p ? new IfoodClient(p.clientId, decryptSecret(p.clientSecretEnc)) : null;
  }

  async platformStatus() {
    const p = await this.platform();
    const stores = await this.prisma.tenantIntegration.count({ where: { provider: IFOOD } });
    const errors = await this.prisma.ifoodEvent.count({ where: { status: 'ERROR' } });
    return { configured: !!p, clientId: p?.clientId ?? null, updatedAt: p?.updatedAt ?? null, stores, errors, webhookUrl: this.webhookUrl() };
  }

  async savePlatform(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>, input: { clientId: string; clientSecret: string }) {
    IfoodClient.clearCache();
    await new IfoodClient(input.clientId, input.clientSecret).token(true);
    const value: IfoodPlatformSettings = { clientId: input.clientId, clientSecretEnc: encryptSecret(input.clientSecret), updatedAt: new Date().toISOString(), updatedBy: ctx.userId };
    await this.prisma.platformSetting.upsert({ where: { key: IFOOD_PLATFORM_KEY }, update: { value: value as any }, create: { key: IFOOD_PLATFORM_KEY, value: value as any } });
    await this.audit.log(ctx, 'platform.ifood_credentials', 'platform_setting', IFOOD_PLATFORM_KEY, { clientId: input.clientId });
    return this.platformStatus();
  }

  async removePlatform(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>) {
    await this.prisma.platformSetting.deleteMany({ where: { key: IFOOD_PLATFORM_KEY } });
    IfoodClient.clearCache();
    await this.audit.log(ctx, 'platform.ifood_credentials_removed', 'platform_setting', IFOOD_PLATFORM_KEY, {});
    return this.platformStatus();
  }

  // ---------- Empresa ----------

  private find(tenantId: string) {
    return this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: IFOOD } } });
  }

  async status(ctx: Pick<RequestContext, 'tenantId'>) {
    const [i, p] = await Promise.all([this.find(ctx.tenantId), this.platform()]);
    const available = !!p;
    if (!i) return { connected: false, available };
    const c = i.config as unknown as IfoodTenantConfig;
    const [pending, errors] = await Promise.all([
      this.prisma.ifoodEvent.count({ where: { tenantId: ctx.tenantId, status: 'PENDING' } }),
      this.prisma.ifoodEvent.findMany({ where: { tenantId: ctx.tenantId, status: 'ERROR' }, orderBy: { eventAt: 'desc' }, take: 20 }),
    ]);
    return {
      connected: true, available, enabled: i.enabled, merchantId: c.merchantId, autoConfirm: c.autoConfirm, lastCheckAt: i.lastCheckAt, lastError: i.lastError,
      pending, errors: errors.map((e) => ({ id: e.id, code: e.code, ifoodOrderId: e.ifoodOrderId, error: e.error, eventAt: e.eventAt, missing: ((e.details as any)?.missing ?? []) as { key: string; name: string; code: string | null }[] })),
      links: await this.links(ctx.tenantId),
    };
  }

  async connect(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>, input: { merchantId: string; autoConfirm: boolean }) {
    if (!(await this.platform())) throw new BusinessError('IFOOD_PLATFORM_NOT_CONFIGURED', 'A integração com o iFood ainda não foi liberada pela plataforma. Fale com o suporte.');
    const merchantId = input.merchantId.trim().toLowerCase();
    // A mesma loja não pode estar em duas empresas (consulta sem o filtro por empresa de propósito).
    // (PrismaPromise é preguiçosa: precisa ser aguardada DENTRO do contexto sem empresa.)
    const taken = await tenantContext.run({}, async () => await this.prisma.tenantIntegration.findFirst({ where: { provider: IFOOD, tenantId: { not: ctx.tenantId }, config: { path: ['merchantId'], equals: merchantId } } }));
    if (taken) throw new BusinessError('IFOOD_MERCHANT_TAKEN', 'Esta loja do iFood já está conectada a outra empresa.');
    const existing = await this.find(ctx.tenantId);
    const config: IfoodTenantConfig = { merchantId, autoConfirm: input.autoConfirm };
    if (existing) await this.prisma.tenantIntegration.update({ where: { id: existing.id }, data: { config: config as any, enabled: true, lastError: null } });
    else await this.prisma.tenantIntegration.create({ data: { tenantId: ctx.tenantId, provider: IFOOD, environment: 'PRODUCTION', apiKeyEnc: encryptSecret('-'), webhookId: randomBytes(16).toString('hex'), config: config as any, createdById: ctx.userId } });
    await this.audit.log(ctx, 'integration.connect', 'tenant_integration', IFOOD, { provider: IFOOD, merchantId });
    return this.status(ctx);
  }

  async settings(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>, input: { autoConfirm?: boolean; enabled?: boolean }) {
    const i = await this.find(ctx.tenantId);
    if (!i) throw new NotFound('Integração iFood');
    const c = i.config as unknown as IfoodTenantConfig;
    await this.prisma.tenantIntegration.update({ where: { id: i.id }, data: { config: { ...c, ...(input.autoConfirm !== undefined ? { autoConfirm: input.autoConfirm } : {}) } as any, ...(input.enabled !== undefined ? { enabled: input.enabled } : {}) } });
    await this.audit.log(ctx, 'integration.settings', 'tenant_integration', IFOOD, { provider: IFOOD, ...input });
    return this.status(ctx);
  }

  async disconnect(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>) {
    await this.prisma.tenantIntegration.deleteMany({ where: { tenantId: ctx.tenantId, provider: IFOOD } });
    await this.audit.log(ctx, 'integration.disconnect', 'tenant_integration', IFOOD, { provider: IFOOD });
    return { connected: false };
  }

  async links(tenantId: string) {
    const rows = await this.prisma.ifoodItemLink.findMany({ where: { tenantId }, orderBy: { itemName: 'asc' } });
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: rows.map((r) => r.productId) } }, select: { id: true, sku: true, description: true } });
    const byId = new Map(products.map((p) => [p.id, p]));
    return rows.map((r) => ({ id: r.id, itemName: r.itemName, product: byId.get(r.productId) ?? null }));
  }

  /** Vincula um item do iFood a um produto e reprocessa os pedidos que estavam parados por falta de vínculo. */
  async link(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>, input: { itemName: string; productId: string }) {
    const product = await this.prisma.product.findFirst({ where: { id: input.productId, tenantId: ctx.tenantId, active: true } });
    if (!product) throw new NotFound('Produto');
    const key = itemKey(input.itemName);
    if (!key) throw new BusinessError('IFOOD_ITEM', 'Informe o nome do item do iFood.');
    await this.prisma.ifoodItemLink.upsert({
      where: { tenantId_itemKey: { tenantId: ctx.tenantId, itemKey: key } },
      update: { productId: product.id, itemName: input.itemName.trim().slice(0, 300) },
      create: { tenantId: ctx.tenantId, itemKey: key, itemName: input.itemName.trim().slice(0, 300), productId: product.id },
    });
    await this.audit.log(ctx, 'ifood.item_link', 'ifood_item_link', key, { itemName: input.itemName, productId: product.id, sku: product.sku });
    // Reprocessa só os pedidos que ficaram com TODOS os itens agora vinculados.
    const stuck = await this.prisma.ifoodEvent.findMany({ where: { tenantId: ctx.tenantId, status: 'ERROR', code: 'PLC' } });
    const linked = new Set((await this.prisma.ifoodItemLink.findMany({ where: { tenantId: ctx.tenantId }, select: { itemKey: true } })).map((l) => l.itemKey));
    const ready = stuck.filter((e) => { const m = ((e.details as any)?.missing ?? []) as { key: string }[]; return m.length > 0 && m.every((x) => linked.has(x.key)); });
    if (ready.length) {
      await this.prisma.ifoodEvent.updateMany({ where: { id: { in: ready.map((e) => e.id) } }, data: { status: 'PENDING', attempts: 0, error: null } });
      await this.processPending(ctx.tenantId);
    }
    return this.status(ctx);
  }

  async unlink(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>, id: string) {
    const r = await this.prisma.ifoodItemLink.deleteMany({ where: { id, tenantId: ctx.tenantId } });
    if (!r.count) throw new NotFound('Vínculo');
    await this.audit.log(ctx, 'ifood.item_unlink', 'ifood_item_link', id, {});
    return this.status(ctx);
  }

  async reprocess(ctx: Pick<RequestContext, 'tenantId'>, eventId: string) {
    const r = await this.prisma.ifoodEvent.updateMany({ where: { id: eventId, tenantId: ctx.tenantId, status: 'ERROR' }, data: { status: 'PENDING', attempts: 0, error: null } });
    if (!r.count) throw new NotFound('Evento do iFood');
    await this.processPending(ctx.tenantId);
    return this.status(ctx);
  }

  // ---------- Polling ----------

  /** Uma rodada de polling: grava os eventos das lojas conectadas e confirma a leitura (ACK). */
  async pollOnce() {
    const client = await this.client();
    if (!client) return { skipped: true, stored: 0 };
    const stores = await this.prisma.tenantIntegration.findMany({ where: { provider: IFOOD, enabled: true } });
    const byMerchant = new Map(stores.map((s) => [(s.config as unknown as IfoodTenantConfig).merchantId, s]));
    const ids = [...byMerchant.keys()];
    let stored = 0;
    for (let k = 0; k < ids.length; k += 100) {
      const batch = ids.slice(k, k + 100);
      const r = await client.polling(batch);
      if (r.status === 204) continue;
      if (r.status === 403 && Array.isArray(r.data?.unauthorizedMerchants)) {
        for (const m of r.data.unauthorizedMerchants) {
          const s = byMerchant.get(String(m).toLowerCase());
          if (s) await this.prisma.tenantIntegration.update({ where: { id: s.id }, data: { lastError: 'A loja não autorizou o aplicativo DistribuiFlow no Portal do Parceiro do iFood.' } });
        }
        continue;
      }
      if (r.status >= 400) { this.log.warn(`Polling iFood respondeu ${r.status}`); continue; }
      const events: any[] = Array.isArray(r.data) ? r.data : r.data?.events ?? [];
      stored += await this.store(events, byMerchant);
      // ACK de TODOS os eventos devolvidos (inclusive os que não usamos), depois de gravados.
      const all = events.map((e) => String(e.id)).filter(Boolean);
      for (let j = 0; j < all.length; j += 1000) await client.ack(all.slice(j, j + 1000));
    }
    const now = new Date();
    if (stores.length) await this.prisma.tenantIntegration.updateMany({ where: { provider: IFOOD, enabled: true, lastError: null }, data: { lastCheckAt: now } });
    return { skipped: false, stored };
  }

  /** Grava os eventos das lojas conectadas (id do evento é a chave: reenvios são ignorados). */
  private async store(events: any[], byMerchant?: Map<string, { tenantId: string }>) {
    if (!byMerchant) {
      const stores = await this.prisma.tenantIntegration.findMany({ where: { provider: IFOOD, enabled: true } });
      byMerchant = new Map(stores.map((s) => [(s.config as unknown as IfoodTenantConfig).merchantId, s]));
    }
    const map = byMerchant;
    const known = events.filter((e) => e?.id && map.has(String(e.merchantId ?? '').toLowerCase()));
    if (!known.length) return 0;
    const res = await this.prisma.ifoodEvent.createMany({
      data: known.map((e) => ({
        id: String(e.id), tenantId: map.get(String(e.merchantId).toLowerCase())!.tenantId, merchantId: String(e.merchantId).toLowerCase(),
        ifoodOrderId: String(e.orderId ?? ''), code: String(e.code ?? e.fullCode ?? ''), eventAt: e.createdAt ? new Date(e.createdAt) : new Date(),
        status: e.orderId && ['PLC', 'CAN', 'CFM'].includes(String(e.code)) ? 'PENDING' : 'IGNORED',
      })),
      skipDuplicates: true,
    });
    return res.count;
  }

  /**
   * Webhook do iFood (aplicativo centralizado): confere X-IFood-Signature = HMAC-SHA256 (hex) do corpo bruto
   * com o clientSecret, grava os eventos e responde na hora; o processamento segue em paralelo.
   * O polling continua como reserva (o iFood descarta o evento após 15 min de falhas no webhook).
   */
  async handleWebhook(raw: Buffer, signature?: string) {
    const p = await this.platform();
    if (!p) throw new HttpException({ code: 'NOT_CONFIGURED', message: 'iFood não configurado' }, 404);
    const expected = Buffer.from(createHmac('sha256', decryptSecret(p.clientSecretEnc)).update(raw).digest('hex'));
    const got = Buffer.from(String(signature ?? '').trim().toLowerCase());
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) {
      this.log.warn('Webhook iFood rejeitado (assinatura)');
      throw new HttpException({ code: 'INVALID_SIGNATURE', message: 'Assinatura inválida' }, 401);
    }
    let body: any;
    try { body = JSON.parse(raw.toString('utf8')); } catch { throw new BusinessError('INVALID_PAYLOAD', 'Payload inválido'); }
    const events: any[] = Array.isArray(body) ? body : Array.isArray(body?.events) ? body.events : body?.id ? [body] : [];
    const stored = await this.store(events);
    if (stored) this.kick();
    return { ok: true, stored };
  }

  webhookUrl() {
    return `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/webhooks/ifood`;
  }

  /** Processa eventos pendentes na ordem em que aconteceram. */
  async processPending(tenantId?: string) {
    const client = await this.client();
    if (!client) return { processed: 0 };
    const events = await this.prisma.ifoodEvent.findMany({ where: { status: 'PENDING', ...(tenantId ? { tenantId } : {}) }, orderBy: { eventAt: 'asc' }, take: 100 });
    let processed = 0;
    for (const e of events) {
      // Reserva o evento: webhook e rotina podem rodar ao mesmo tempo.
      const claimed = await this.prisma.ifoodEvent.updateMany({ where: { id: e.id, status: 'PENDING' }, data: { status: 'PROCESSING' } });
      if (!claimed.count) continue;
      await tenantContext.run({ tenantId: e.tenantId }, async () => {
        try {
          const r = await this.processEvent(client, e);
          await this.prisma.ifoodEvent.update({ where: { id: e.id }, data: { status: r.status, error: r.error ?? null, details: r.details ?? undefined, localOrderId: r.localOrderId ?? undefined, processedAt: new Date(), attempts: { increment: 1 } } });
        } catch (err: any) {
          const msg = String(err?.response?.message ?? err?.message ?? 'falha').slice(0, 500);
          const final = e.attempts + 1 >= MAX_ATTEMPTS;
          await this.prisma.ifoodEvent.update({ where: { id: e.id }, data: { status: final ? 'ERROR' : 'PENDING', error: msg, attempts: { increment: 1 } } });
        }
      });
      processed++;
    }
    return { processed };
  }

  private sysCtx(tenantId: string) {
    return { tenantId, userId: null as any, ip: 'ifood', permissions: new Set(['sales.discount.override']) };
  }

  private async localOrder(tenantId: string, ifoodOrderId: string) {
    return this.prisma.order.findUnique({ where: { tenantId_channel_externalRef: { tenantId, channel: 'IFOOD', externalRef: ifoodOrderId } } });
  }

  private async processEvent(client: IfoodClient, e: { id: string; tenantId: string; ifoodOrderId: string; code: string }): Promise<{ status: string; error?: string; localOrderId?: string; details?: any }> {
    const ctx = this.sysCtx(e.tenantId);
    const local = await this.localOrder(e.tenantId, e.ifoodOrderId);
    if (e.code === 'CAN') {
      await this.prisma.ifoodEvent.updateMany({ where: { tenantId: e.tenantId, ifoodOrderId: e.ifoodOrderId, code: 'PLC', status: { in: ['PENDING', 'ERROR'] } }, data: { status: 'IGNORED', error: 'Pedido cancelado no iFood' } });
      if (!local) return { status: 'IGNORED', error: 'Pedido não estava na central' };
      if (local.status !== 'CANCELLED' && local.status !== 'DELIVERED') await this.orders.cancel(ctx as any, local.id, 'Cancelado no iFood');
      return { status: 'DONE', localOrderId: local.id };
    }
    if (e.code === 'CFM') {
      if (local?.status === 'NEW') await this.orders.advance(ctx as any, local.id, 'CONFIRMED', 'Confirmado no iFood').catch(() => undefined);
      return { status: local ? 'DONE' : 'IGNORED', localOrderId: local?.id };
    }
    if (e.code !== 'PLC') return { status: 'IGNORED' };
    if (local) return { status: 'DONE', localOrderId: local.id };

    const integration = await this.find(e.tenantId);
    if (!integration?.enabled) return { status: 'IGNORED', error: 'Integração desativada' };
    const cfg = integration.config as unknown as IfoodTenantConfig;
    const d = await client.order(e.ifoodOrderId);
    const mapped = mapIfoodOrder(d);
    const items: OrderInput['items'] = [];
    const missing: string[] = [];
    const missingItems: { key: string; name: string; code: string | null }[] = [];
    for (const it of d.items ?? []) {
      const product = await this.matchProduct(e.tenantId, it);
      const qty = D(it.quantity ?? 1);
      if (!product || qty.lte(0)) {
        missing.push(`${it.name ?? 'item'}${it.externalCode ? ` (código ${it.externalCode})` : ''}`);
        if (!missingItems.some((m) => m.key === itemKey(it.name))) missingItems.push({ key: itemKey(it.name), name: String(it.name ?? 'item').slice(0, 300), code: it.externalCode ? String(it.externalCode) : null });
        continue;
      }
      const lineTotal = D(it.totalPrice ?? D(it.unitPrice ?? 0).times(qty));
      items.push({ productId: product.productId, unitCode: product.unitCode, quantity: qty.toString(), unitPrice: money(lineTotal.dividedBy(qty)).toFixed(2) });
    }
    if (missing.length) {
      return { status: 'ERROR', details: { missing: missingItems }, error: `Itens sem vínculo com produtos: ${missing.join('; ')}. Vincule cada item a um produto abaixo, ou cadastre no iFood o "código PDV" igual ao SKU (ou o EAN).`.slice(0, 500) };
    }
    const created = await this.orders.create(ctx as any, {
      channel: 'IFOOD', externalRef: e.ifoodOrderId, customerName: mapped.customerName, customerPhone: mapped.customerPhone, deliveryType: mapped.deliveryType,
      address: mapped.address, items, deliveryFee: mapped.deliveryFee, discount: D(mapped.discount).gt(0) ? mapped.discount : undefined,
      paymentMethod: mapped.paymentMethod, changeFor: mapped.changeFor, notes: mapped.notes,
    }, { trustedPrices: true });
    if (cfg.autoConfirm) {
      try {
        await client.confirm(e.ifoodOrderId);
      } catch (err: any) {
        await this.note(e.tenantId, created.id, `iFood: não foi possível confirmar automaticamente (${err?.response?.message ?? err?.message}). Confirme pelo Portal do Parceiro.`);
      }
      await this.orders.advance(ctx as any, created.id, 'CONFIRMED', 'Confirmado automaticamente (iFood)').catch((err: any) =>
        this.note(e.tenantId, created.id, `Estoque não reservado: ${err?.response?.message ?? err?.message}`));
    }
    return { status: 'DONE', localOrderId: created.id };
  }

  /** Produto pelo código PDV do iFood (= SKU) ou pelo código de barras (código PDV ou EAN do item). */
  private async matchProduct(tenantId: string, it: any): Promise<{ productId: string; unitCode: string } | null> {
    const codes = [it.externalCode, it.ean].map((c) => (c == null ? '' : String(c).trim())).filter(Boolean);
    for (const code of codes) {
      const bySku = await this.prisma.product.findFirst({ where: { tenantId, active: true, sku: { equals: code, mode: 'insensitive' } }, select: { id: true, baseUnit: true } });
      if (bySku) return { productId: bySku.id, unitCode: bySku.baseUnit };
      const bc = await this.prisma.productBarcode.findUnique({ where: { tenantId_code: { tenantId, code } }, include: { unit: true, product: { select: { id: true, baseUnit: true, active: true } } } });
      if (bc?.product.active) return { productId: bc.product.id, unitCode: bc.unit?.code ?? bc.product.baseUnit };
    }
    // Vínculo feito pela empresa na tela (de-para pelo nome do item).
    const link = it.name ? await this.prisma.ifoodItemLink.findUnique({ where: { tenantId_itemKey: { tenantId, itemKey: itemKey(it.name) } } }) : null;
    if (link) {
      const p = await this.prisma.product.findFirst({ where: { id: link.productId, tenantId, active: true }, select: { id: true, baseUnit: true } });
      if (p) return { productId: p.id, unitCode: p.baseUnit };
    }
    return null;
  }

  private note(tenantId: string, orderId: string, note: string) {
    return this.prisma.orderEvent.create({ data: { tenantId, orderId, status: 'NOTE', note: note.slice(0, 500) } });
  }

  /**
   * Ação feita na central em pedido do iFood → avisa o iFood. Nunca desfaz a ação local:
   * se o iFood recusar, registra no histórico do pedido.
   */
  /** Motivos de cancelamento que o iFood aceita para este pedido (lista muda por pedido e por momento). */
  async cancelReasons(tenantId: string, orderId: string) {
    const o = await this.prisma.order.findFirst({ where: { id: orderId, tenantId } });
    if (!o) throw new NotFound('Pedido');
    if (o.channel !== 'IFOOD' || !o.externalRef) return { ifood: false, reasons: [] };
    const client = await this.client();
    if (!client || !(await this.find(tenantId))?.enabled) return { ifood: true, available: false, reasons: [], message: 'Integração com o iFood desativada: cancele também no Portal do Parceiro.' };
    try {
      const r = await client.cancellationReasons(o.externalRef);
      const list: any[] = Array.isArray(r) ? r : r?.reasons ?? [];
      const reasons = list.map((x) => ({ code: String(x.cancelCodeId ?? x.code ?? ''), description: String(x.description ?? '') })).filter((x) => x.code);
      return { ifood: true, available: reasons.length > 0, reasons, message: reasons.length ? undefined : 'O iFood não aceita mais cancelamento deste pedido pela integração (prazo encerrado). Cancele pelo Portal do Parceiro ou pelo suporte do iFood.' };
    } catch (err: any) {
      return { ifood: true, available: false, reasons: [], message: `Não foi possível consultar os motivos no iFood: ${err?.response?.message ?? err?.message}` };
    }
  }

  async onLocalStatus(tenantId: string, orderId: string, status: 'CONFIRMED' | 'OUT_FOR_DELIVERY' | 'CANCELLED', opts: { reasonCode?: string } = {}) {
    try {
      const o = await this.prisma.order.findFirst({ where: { id: orderId, tenantId } });
      if (!o || o.channel !== 'IFOOD' || !o.externalRef) return;
      if (!(await this.find(tenantId))?.enabled) return;
      const client = await this.client();
      if (!client) return;
      if (status === 'CONFIRMED') await client.confirm(o.externalRef);
      if (status === 'OUT_FOR_DELIVERY') {
        await client.readyToPickup(o.externalRef);
        await client.dispatch(o.externalRef).catch(() => undefined); // entrega pelo iFood: o despacho é deles
      }
      if (status === 'CANCELLED' && o.cancelReason !== 'Cancelado no iFood') {
        const r = await client.cancellationReasons(o.externalRef);
        const list: any[] = Array.isArray(r) ? r : r?.reasons ?? [];
        // Motivo escolhido pelo operador; sem escolha, o primeiro da lista do iFood.
        const first = (opts.reasonCode && list.find((x) => String(x.cancelCodeId ?? x.code) === opts.reasonCode)) || list[0];
        const code = first?.cancelCodeId ?? first?.code;
        if (!code) throw new BusinessError('IFOOD_CANCEL', 'o iFood não ofereceu motivo de cancelamento (prazo encerrado?)');
        await client.requestCancellation(o.externalRef, String(code), String(o.cancelReason || first?.description || 'Cancelado pela loja').slice(0, 250));
        await this.note(tenantId, orderId, `iFood: cancelamento solicitado (motivo ${code}${first?.description ? ` — ${first.description}` : ''})`);
      }
    } catch (err: any) {
      await this.note(tenantId, orderId, `iFood: ${err?.response?.message ?? err?.message ?? 'falha ao avisar'}`).catch(() => undefined);
    }
  }
}

const connectSchema = z.object({ merchantId: z.string().trim().regex(/^[0-9a-fA-F-]{36}$/, 'ID da loja: código de 36 caracteres do Portal do Parceiro'), autoConfirm: z.boolean().default(true) });
const settingsSchema = z.object({ autoConfirm: z.boolean().optional(), enabled: z.boolean().optional() });
const linkSchema = z.object({ itemName: z.string().trim().min(1).max(300), productId: z.string().min(5).max(64) });
const platformSchema = z.object({ clientId: z.string().trim().min(8).max(100), clientSecret: z.string().trim().min(8).max(300) });

@ApiTags('Integrações')
@Controller('integrations/ifood')
export class IfoodIntegrationController {
  constructor(private readonly ifood: IfoodService) {}

  @Get()
  @Perms('settings.manage')
  status(@Ctx() ctx: RequestContext) {
    return this.ifood.status(ctx);
  }

  @Put()
  @Perms('settings.manage')
  @Feature('integrations')
  @ZBody(connectSchema)
  connect(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof connectSchema>) {
    return this.ifood.connect(ctx, body);
  }

  @Patch()
  @Perms('settings.manage')
  @ZBody(settingsSchema)
  settings(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) {
    return this.ifood.settings(ctx, body);
  }

  @Delete()
  @Perms('settings.manage')
  disconnect(@Ctx() ctx: RequestContext) {
    return this.ifood.disconnect(ctx);
  }

  @Post('links')
  @HttpCode(200)
  @Perms('settings.manage')
  @ZBody(linkSchema)
  link(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof linkSchema>) {
    return this.ifood.link(ctx, body);
  }

  @Delete('links/:id')
  @Perms('settings.manage')
  unlink(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.ifood.unlink(ctx, id);
  }

  @Post('events/:id/reprocess')
  @HttpCode(200)
  @Perms('settings.manage')
  reprocess(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.ifood.reprocess(ctx, id);
  }
}

@ApiTags('Webhooks')
@Controller('webhooks/ifood')
export class IfoodWebhookController {
  constructor(private readonly ifood: IfoodService) {}

  @Public()
  @SkipThrottle()
  @Post()
  @HttpCode(202)
  receive(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-ifood-signature') signature?: string) {
    if (!req.rawBody) throw new BusinessError('RAW_BODY', 'Corpo bruto indisponível');
    return this.ifood.handleWebhook(req.rawBody, signature);
  }
}

@ApiTags('Plataforma (SaaS)')
@PlatformAdmin()
@Controller('platform/settings/ifood')
export class IfoodPlatformController {
  constructor(private readonly ifood: IfoodService) {}

  @Get()
  status() {
    return this.ifood.platformStatus();
  }

  @Put()
  @ZBody(platformSchema)
  save(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof platformSchema>) {
    return this.ifood.savePlatform(ctx, body);
  }

  @Delete()
  remove(@Ctx() ctx: RequestContext) {
    return this.ifood.removePlatform(ctx);
  }
}
