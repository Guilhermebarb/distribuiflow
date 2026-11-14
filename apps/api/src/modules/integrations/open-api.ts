import { Body, Controller, Delete, Get, HttpCode, Injectable, Logger, OnModuleDestroy, OnModuleInit, Param, Patch, Post, Query } from '@nestjs/common';
import { MailService } from '../auth/mail.service';
import { ApiTags } from '@nestjs/swagger';
import { API_KEY_SCOPES, WEBHOOK_EVENTS } from '@distribuiflow/shared';
import { createHmac, randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Feature, Perms, PlatformAdmin, RequestContext } from '../../common/context';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { ZBody } from '../../common/zod';
import { PrismaService, tenantContext } from '../../prisma/prisma.service';
import { sha256 } from '../auth/auth.service';
import { decryptSecret, encryptSecret } from '../auth/totp';
import { PlanService } from '../tenancy/plan.service';
import { invalidateWebhookCache } from './webhook-outbox';

const EVENT_KEYS = Object.keys(WEBHOOK_EVENTS) as [string, ...string[]];
/** Novas tentativas: 1 min, 5 min, 30 min, 2 h, 6 h, 12 h, 24 h (8 tentativas no total, cerca de 2 dias). */
const RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000, 12 * 3600_000, 24 * 3600_000];
const MAX_ATTEMPTS = RETRY_MS.length + 1;
const DISABLE_AFTER = 50; // falhas seguidas → o endereço é desligado
const KEEP_DAYS = 30;

// ---------------------------------------------------------------- proteção de rede
/** Faixas que nunca recebem webhook (rede interna, loopback, metadados de nuvem…). */
const BLOCKED = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) BLOCKED.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) BLOCKED.addSubnet(net, bits, 'ipv6');

export function isBlockedAddress(address: string) {
  const v = isIP(address);
  if (!v) return true;
  if (v === 6 && address.toLowerCase().startsWith('::ffff:')) return isBlockedAddress(address.slice(7));
  return BLOCKED.check(address, v === 4 ? 'ipv4' : 'ipv6');
}

/** Resolve o nome e recusa endereços internos NA HORA DA CONEXÃO (vale também contra troca de DNS). */
function safeLookup(hostname: string, options: any, cb: (...a: any[]) => void) {
  dnsLookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => isBlockedAddress(a.address))) return cb(Object.assign(new Error('Endereço bloqueado (rede interna)'), { code: 'BLOCKED_ADDRESS' }));
    if (options?.all) return cb(null, addrs);
    return cb(null, addrs[0].address, addrs[0].family);
  });
}

type SendResult = { status: number; error?: string };
async function defaultSend(url: string, body: string, headers: Record<string, string>): Promise<SendResult> {
  return new Promise((resolve) => {
    const req = httpsRequest(url, { method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }, lookup: safeLookup as any, timeout: 10_000 }, (res) => {
      res.resume(); // não lê nem guarda a resposta
      resolve({ status: res.statusCode ?? 0 });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('Sem resposta em 10 s'), { code: 'TIMEOUT' })));
    req.on('error', (e: any) => resolve({ status: 0, error: e?.code === 'BLOCKED_ADDRESS' || e?.code === 'TIMEOUT' ? e.message : `Falha de conexão (${e?.code ?? 'erro'})` }));
    req.end(body);
  });
}

export function checkWebhookUrl(raw: string) {
  let u: URL;
  try { u = new URL(raw); } catch { throw new BusinessError('WEBHOOK_URL', 'Endereço inválido'); }
  if (u.protocol !== 'https:') throw new BusinessError('WEBHOOK_URL', 'Use um endereço https://');
  if (u.username || u.password) throw new BusinessError('WEBHOOK_URL', 'Não coloque usuário e senha no endereço');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || !host.includes('.') && !isIP(host)) throw new BusinessError('WEBHOOK_URL', 'Use um endereço público na internet');
  if (isIP(host) && isBlockedAddress(host)) throw new BusinessError('WEBHOOK_URL', 'Use um endereço público na internet');
  return u.toString();
}

export function signWebhook(secret: string, timestamp: number, body: string) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

// ---------------------------------------------------------------- liberação por empresa
export type ApiAccess = 'NONE' | 'REQUESTED' | 'ENABLED' | 'BLOCKED';

/** Criar chaves e cadastrar avisos: só com a empresa liberada e só pelo proprietário. */
async function assertCanConfigure(prisma: PrismaService, ctx: RequestContext) {
  if (ctx.apiKeyId) throw new Forbidden('Chaves de API não configuram integrações', 'API_KEY_ROUTE');
  const t = await prisma.tenant.findUnique({ where: { id: ctx.tenantId }, select: { apiAccess: true } });
  if (t?.apiAccess !== 'ENABLED') throw new BusinessError('API_ACCESS_DISABLED', 'A integração ainda não foi liberada para esta empresa. Solicite a liberação.');
  if (ctx.roleKey !== 'owner') throw new Forbidden('Só o proprietário da empresa pode criar chaves e cadastrar avisos', 'OWNER_ONLY');
}

// ---------------------------------------------------------------- chaves de API
const keySchema = z.object({ name: z.string().trim().min(2).max(60), scopes: z.array(z.string()).min(1).max(API_KEY_SCOPES.length) });

@Injectable()
export class ApiKeysService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService) {}

  async access(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { apiAccess: true, apiAccessRequestedAt: true } });
    return { status: t.apiAccess as ApiAccess, requestedAt: t.apiAccessRequestedAt };
  }

  /** O proprietário pede a liberação; a administração da plataforma recebe um e-mail. */
  async requestAccess(ctx: RequestContext, message?: string) {
    if (ctx.roleKey !== 'owner') throw new Forbidden('Só o proprietário da empresa pode solicitar a liberação', 'OWNER_ONLY');
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, include: { company: { select: { legalName: true, tradeName: true } } } });
    if (t.apiAccess === 'ENABLED') throw new BusinessError('API_ACCESS_ALREADY', 'A integração já está liberada');
    if (t.apiAccess === 'BLOCKED') throw new BusinessError('API_ACCESS_BLOCKED', 'A integração desta empresa está bloqueada. Fale com o suporte.');
    const note = message?.trim().slice(0, 500) || null;
    await this.prisma.tenant.update({ where: { id: ctx.tenantId }, data: { apiAccess: 'REQUESTED', apiAccessRequestedAt: new Date(), apiAccessNote: note } });
    await this.audit.log(ctx, 'api_access.request', 'tenant', ctx.tenantId, { note });
    const company = t.company?.tradeName || t.company?.legalName || t.name;
    const admins = await this.prisma.user.findMany({ where: { isPlatformAdmin: true, active: true }, select: { email: true } });
    for (const a of admins) {
      await this.mail.send(a.email, `Pedido de liberação da integração — ${company}`,
        `A empresa ${company} pediu a liberação da integração com outros sistemas (API).\n\nPedido feito por: ${ctx.userName}\n${note ? `Mensagem: ${note}\n` : ''}\nPara liberar ou recusar: painel da plataforma › Integrações › Liberação da integração.`).catch(() => undefined);
    }
    return this.access(ctx.tenantId);
  }

  async list(tenantId: string) {
    const rows = await this.prisma.apiKey.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 100 });
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } });
    return rows.map(({ tokenHash, ...r }) => ({ ...r, createdByName: users.find((u) => u.id === r.createdById)?.name ?? null }));
  }

  async create(ctx: RequestContext, body: z.infer<typeof keySchema>) {
    await assertCanConfigure(this.prisma, ctx);
    const scopes = [...new Set(body.scopes)];
    const bad = scopes.filter((s) => !(API_KEY_SCOPES as string[]).includes(s));
    if (bad.length) throw new BusinessError('API_KEY_SCOPE', `Permissão não disponível para chaves de API: ${bad.join(', ')}`);
    const notMine = scopes.filter((s) => !ctx.permissions.has(s));
    if (notMine.length) throw new BusinessError('API_KEY_SCOPE', `Você não tem estas permissões para repassar à chave: ${notMine.join(', ')}`);
    const active = await this.prisma.apiKey.count({ where: { tenantId: ctx.tenantId, revokedAt: null } });
    if (active >= 20) throw new BusinessError('API_KEY_LIMIT', 'Limite de 20 chaves ativas. Revogue as que não usa mais.');
    const token = `dfk_${randomBytes(24).toString('base64url')}`;
    const key = await this.prisma.apiKey.create({ data: { tenantId: ctx.tenantId, name: body.name, prefix: token.slice(0, 12), tokenHash: sha256(token), scopes, createdById: ctx.userId } });
    await this.audit.log(ctx, 'api_key.create', 'api_key', key.id, { name: key.name, scopes });
    return { id: key.id, name: key.name, prefix: key.prefix, scopes, token };
  }

  async revoke(ctx: RequestContext, id: string) {
    const key = await this.prisma.apiKey.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!key) throw new NotFound('Chave de API');
    if (!key.revokedAt) await this.prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    await this.audit.log(ctx, 'api_key.revoke', 'api_key', id, { name: key.name });
    return { ok: true };
  }
}

@ApiTags('API aberta — chaves')
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @Get()
  @Perms('settings.manage')
  list(@Ctx() ctx: RequestContext) {
    return this.keys.list(ctx.tenantId);
  }

  @Get('access')
  @Perms('settings.manage')
  access(@Ctx() ctx: RequestContext) {
    return this.keys.access(ctx.tenantId);
  }

  @Post('access/request')
  @HttpCode(200)
  @Perms('settings.manage')
  @Feature('integrations')
  @ZBody(z.object({ message: z.string().max(500).optional() }))
  requestAccess(@Ctx() ctx: RequestContext, @Body() body: { message?: string }) {
    return this.keys.requestAccess(ctx, body.message);
  }

  @Post()
  @Perms('settings.manage')
  @Feature('integrations')
  @ZBody(keySchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof keySchema>) {
    return this.keys.create(ctx, body);
  }

  @Delete(':id')
  @Perms('settings.manage')
  revoke(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.keys.revoke(ctx, id);
  }
}

// ---------------------------------------------------------------- webhooks
const endpointSchema = z.object({
  url: z.string().trim().min(10).max(500),
  description: z.string().trim().max(100).optional(),
  events: z.array(z.enum(EVENT_KEYS)).min(1).max(EVENT_KEYS.length),
});
const endpointPatch = endpointSchema.partial().extend({ active: z.boolean().optional() });

@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Webhooks');
  private timer?: NodeJS.Timeout;
  private running = false;
  /** Substituível nos testes. */
  static send: (url: string, body: string, headers: Record<string, string>) => Promise<SendResult> = defaultSend;

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly plans: PlanService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.WEBHOOK_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.runDue().catch((e) => this.log.error(`Rotina falhou: ${e?.message}`)), 15_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private view(e: { secretEnc: string } & Record<string, unknown>) {
    const { secretEnc, ...rest } = e;
    return rest;
  }

  async list(tenantId: string) {
    const rows = await this.prisma.webhookEndpoint.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
    const since = new Date(Date.now() - 7 * 86400_000);
    const stats = await this.prisma.webhookDelivery.groupBy({ by: ['endpointId', 'status'], where: { tenantId, createdAt: { gte: since } }, _count: true });
    return rows.map((r) => ({
      ...this.view(r),
      last7d: Object.fromEntries(stats.filter((s) => s.endpointId === r.id).map((s) => [s.status, s._count])),
    }));
  }

  async create(ctx: RequestContext, body: z.infer<typeof endpointSchema>) {
    await assertCanConfigure(this.prisma, ctx);
    const url = checkWebhookUrl(body.url);
    if ((await this.prisma.webhookEndpoint.count({ where: { tenantId: ctx.tenantId } })) >= 10) throw new BusinessError('WEBHOOK_LIMIT', 'Limite de 10 endereços de webhook');
    const secret = `whsec_${randomBytes(24).toString('hex')}`;
    const e = await this.prisma.webhookEndpoint.create({ data: { tenantId: ctx.tenantId, url, description: body.description || null, events: [...new Set(body.events)], secretEnc: encryptSecret(secret) } });
    invalidateWebhookCache(ctx.tenantId);
    await this.audit.log(ctx, 'webhook.create', 'webhook_endpoint', e.id, { url, events: e.events });
    return { ...this.view(e), secret };
  }

  private async get(tenantId: string, id: string) {
    const e = await this.prisma.webhookEndpoint.findFirst({ where: { id, tenantId } });
    if (!e) throw new NotFound('Webhook');
    return e;
  }

  async update(ctx: RequestContext, id: string, body: z.infer<typeof endpointPatch>) {
    await this.get(ctx.tenantId, id);
    // Desligar pode qualquer administrador; o resto, só o proprietário com a empresa liberada.
    if (!(Object.keys(body).length === 1 && body.active === false)) await assertCanConfigure(this.prisma, ctx);
    const data: Record<string, unknown> = {};
    if (body.url !== undefined) data.url = checkWebhookUrl(body.url);
    if (body.description !== undefined) data.description = body.description || null;
    if (body.events !== undefined) data.events = [...new Set(body.events)];
    if (body.active !== undefined) Object.assign(data, { active: body.active }, body.active ? { consecutiveFailures: 0, disabledReason: null } : {});
    const e = await this.prisma.webhookEndpoint.update({ where: { id }, data });
    invalidateWebhookCache(ctx.tenantId);
    await this.audit.log(ctx, 'webhook.update', 'webhook_endpoint', id, body);
    return this.view(e);
  }

  async rotate(ctx: RequestContext, id: string) {
    await this.get(ctx.tenantId, id);
    await assertCanConfigure(this.prisma, ctx);
    const secret = `whsec_${randomBytes(24).toString('hex')}`;
    await this.prisma.webhookEndpoint.update({ where: { id }, data: { secretEnc: encryptSecret(secret) } });
    await this.audit.log(ctx, 'webhook.rotate_secret', 'webhook_endpoint', id, {});
    return { secret };
  }

  async remove(ctx: RequestContext, id: string) {
    await this.get(ctx.tenantId, id);
    await this.prisma.webhookDelivery.deleteMany({ where: { tenantId: ctx.tenantId, endpointId: id } });
    await this.prisma.webhookEndpoint.delete({ where: { id } });
    invalidateWebhookCache(ctx.tenantId);
    await this.audit.log(ctx, 'webhook.delete', 'webhook_endpoint', id, {});
    return { ok: true };
  }

  async deliveries(tenantId: string, endpointId: string, status?: string) {
    await this.get(tenantId, endpointId);
    return this.prisma.webhookDelivery.findMany({
      where: { tenantId, endpointId, ...(status ? { status } : {}) }, orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, eventId: true, event: true, status: true, attempts: true, nextAttemptAt: true, lastStatusCode: true, lastError: true, deliveredAt: true, createdAt: true, payload: true },
    });
  }

  async resend(ctx: RequestContext, deliveryId: string) {
    const d = await this.prisma.webhookDelivery.findFirst({ where: { id: deliveryId, tenantId: ctx.tenantId } });
    if (!d) throw new NotFound('Envio');
    await assertCanConfigure(this.prisma, ctx);
    await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    await this.audit.log(ctx, 'webhook.resend', 'webhook_delivery', d.id, { event: d.event });
    const e = await this.get(ctx.tenantId, d.endpointId);
    return this.deliver(await this.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } }), e);
  }

  /** Evento de teste enviado na hora (mostra o resultado na tela). */
  async test(ctx: RequestContext, id: string) {
    const e = await this.get(ctx.tenantId, id);
    await assertCanConfigure(this.prisma, ctx);
    const eventId = `evt_${randomBytes(12).toString('hex')}`;
    const d = await this.prisma.webhookDelivery.create({
      data: { tenantId: ctx.tenantId, endpointId: e.id, eventId, event: 'webhook.test', payload: { id: eventId, type: 'webhook.test', createdAt: new Date().toISOString(), data: { message: 'Teste do DistribuiFlow' } } },
    });
    return this.deliver(d, e, true);
  }

  /** Um envio: assina, manda e agenda a próxima tentativa se falhar. */
  private async deliver(d: { id: string; eventId: string; event: string; payload: unknown; attempts: number }, e: { id: string; tenantId: string; url: string; secretEnc: string; active: boolean; consecutiveFailures: number }, isTest = false) {
    if (!e.active && !isTest) {
      await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'FAILED', lastError: 'Endereço desativado' } });
      return { status: 'FAILED', statusCode: null, error: 'Endereço desativado' };
    }
    const body = JSON.stringify(d.payload);
    const t = Math.floor(Date.now() / 1000);
    const headers = {
      'Content-Type': 'application/json', 'User-Agent': 'DistribuiFlow-Webhooks/1.0',
      'X-DistribuiFlow-Event': d.event, 'X-DistribuiFlow-Delivery': d.eventId,
      'X-DistribuiFlow-Signature': `t=${t},v1=${signWebhook(decryptSecret(e.secretEnc), t, body)}`,
    };
    let r: SendResult;
    try {
      r = await WebhooksService.send(e.url, body, headers);
    } catch (err: any) {
      r = { status: 0, error: err?.message ?? 'Falha no envio' };
    }
    const attempts = d.attempts + 1;
    if (r.status >= 200 && r.status < 300) {
      await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'DELIVERED', attempts, lastStatusCode: r.status, lastError: null, deliveredAt: new Date() } });
      if (e.consecutiveFailures) await this.prisma.webhookEndpoint.update({ where: { id: e.id }, data: { consecutiveFailures: 0 } });
      return { status: 'DELIVERED', statusCode: r.status, error: null };
    }
    const error = (r.error ?? `O endereço respondeu ${r.status}`).slice(0, 300);
    const final = isTest || attempts >= MAX_ATTEMPTS;
    await this.prisma.webhookDelivery.update({
      where: { id: d.id },
      data: { status: final ? 'FAILED' : 'PENDING', attempts, lastStatusCode: r.status || null, lastError: error, nextAttemptAt: final ? undefined : new Date(Date.now() + RETRY_MS[attempts - 1]) },
    });
    if (!isTest) {
      const failures = e.consecutiveFailures + 1;
      const disable = failures >= DISABLE_AFTER;
      await this.prisma.webhookEndpoint.update({ where: { id: e.id }, data: { consecutiveFailures: failures, ...(disable ? { active: false, disabledReason: `Desligado após ${DISABLE_AFTER} falhas seguidas. Último erro: ${error}` } : {}) } });
      if (disable) {
        invalidateWebhookCache(e.tenantId);
        await this.audit.log({ tenantId: e.tenantId, userId: null as any, ip: undefined }, 'webhook.auto_disabled', 'webhook_endpoint', e.id, { error });
      }
      e.consecutiveFailures = failures;
      if (disable) e.active = false;
    }
    return { status: final ? 'FAILED' : 'PENDING', statusCode: r.status || null, error };
  }

  /** Rotina: envia o que está na fila (até 100 por rodada) e limpa envios antigos. */
  async runDue() {
    if (this.running) return { sent: 0 };
    this.running = true;
    try {
      const due = await this.prisma.webhookDelivery.findMany({ where: { status: 'PENDING', nextAttemptAt: { lte: new Date() } }, orderBy: { nextAttemptAt: 'asc' }, take: 100 });
      if (!due.length) return { sent: 0 };
      const endpoints = await this.prisma.webhookEndpoint.findMany({ where: { id: { in: [...new Set(due.map((d) => d.endpointId))] } } });
      const allowed = new Map<string, boolean>();
      for (const t of new Set(due.map((d) => d.tenantId))) {
        const tenant = await this.prisma.tenant.findUnique({ where: { id: t }, select: { status: true, apiAccess: true } });
        allowed.set(t, tenant?.status !== 'CANCELLED' && tenant?.apiAccess === 'ENABLED' && (await this.plans.hasFeature(t, 'integrations')));
      }
      // Um endereço por vez (mantém a ordem dos eventos); endereços diferentes em paralelo.
      const groups = new Map<string, typeof due>();
      for (const d of due) groups.set(d.endpointId, [...(groups.get(d.endpointId) ?? []), d]);
      let sent = 0;
      await Promise.all([...groups.entries()].map(async ([endpointId, list]) => {
        const e = endpoints.find((x) => x.id === endpointId);
        for (const d of list) {
          if (!e) { await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'FAILED', lastError: 'Endereço removido' } }); continue; }
          if (!allowed.get(d.tenantId)) { await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'FAILED', lastError: 'Integração não liberada ou plano sem integrações' } }); continue; }
          const r = await tenantContext.run({ tenantId: d.tenantId }, () => this.deliver(d, e));
          if (r.status === 'DELIVERED') sent++;
          else if (!e.active) break;
        }
      }));
      await this.prisma.webhookDelivery.deleteMany({ where: { status: { in: ['DELIVERED', 'FAILED'] }, createdAt: { lt: new Date(Date.now() - KEEP_DAYS * 86400_000) } } });
      return { sent };
    } finally {
      this.running = false;
    }
  }
}

@ApiTags('API aberta — webhooks')
@Controller('outbound-webhooks')
export class OutboundWebhooksController {
  constructor(private readonly hooks: WebhooksService) {}

  @Get()
  @Perms('settings.manage')
  list(@Ctx() ctx: RequestContext) {
    return this.hooks.list(ctx.tenantId);
  }

  @Get('events')
  @Perms('settings.manage')
  events() {
    return { events: WEBHOOK_EVENTS, scopes: API_KEY_SCOPES };
  }

  @Post()
  @Perms('settings.manage')
  @Feature('integrations')
  @ZBody(endpointSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof endpointSchema>) {
    return this.hooks.create(ctx, body);
  }

  @Patch(':id')
  @Perms('settings.manage')
  @Feature('integrations')
  @ZBody(endpointPatch)
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof endpointPatch>) {
    return this.hooks.update(ctx, id, body);
  }

  @Post(':id/rotate-secret')
  @Perms('settings.manage')
  rotate(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.hooks.rotate(ctx, id);
  }

  @Post(':id/test')
  @HttpCode(200)
  @Perms('settings.manage')
  @Feature('integrations')
  test(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.hooks.test(ctx, id);
  }

  @Delete(':id')
  @Perms('settings.manage')
  remove(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.hooks.remove(ctx, id);
  }

  @Get(':id/deliveries')
  @Perms('settings.manage')
  deliveries(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query('status') status?: string) {
    return this.hooks.deliveries(ctx.tenantId, id, status);
  }

  @Post('deliveries/:deliveryId/resend')
  @HttpCode(200)
  @Perms('settings.manage')
  @Feature('integrations')
  resend(@Ctx() ctx: RequestContext, @Param('deliveryId') deliveryId: string) {
    return this.hooks.resend(ctx, deliveryId);
  }
}

// ---------------------------------------------------------------- painel da plataforma
const accessSchema = z.object({ status: z.enum(['ENABLED', 'BLOCKED', 'NONE']) });

/** Painel da plataforma › liberação da integração por empresa (só metadados; nenhum dado de cliente). */
@ApiTags('Plataforma — liberação da API')
@PlatformAdmin()
@Controller('platform/api-access')
export class PlatformApiAccessController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService) {}

  @Get()
  async list() {
    const rows = await this.prisma.tenant.findMany({
      where: { apiAccess: { not: 'NONE' } }, orderBy: [{ apiAccessRequestedAt: 'desc' }],
      select: { id: true, name: true, status: true, apiAccess: true, apiAccessRequestedAt: true, apiAccessNote: true, company: { select: { legalName: true, tradeName: true, document: true } }, subscription: { select: { plan: { select: { name: true } } } } },
    });
    const ids = rows.map((r) => r.id);
    const [keys, hooks] = await Promise.all([
      this.prisma.apiKey.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, revokedAt: null }, _count: true }),
      this.prisma.webhookEndpoint.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, active: true }, _count: true }),
    ]);
    return rows.map((r) => ({
      ...r, activeKeys: keys.find((k) => k.tenantId === r.id)?._count ?? 0, activeWebhooks: hooks.find((k) => k.tenantId === r.id)?._count ?? 0,
    }));
  }

  @Patch(':tenantId')
  @ZBody(accessSchema)
  async set(@Ctx() ctx: RequestContext, @Param('tenantId') tenantId: string, @Body() body: z.infer<typeof accessSchema>) {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, include: { company: { select: { legalName: true, tradeName: true } } } });
    if (!t) throw new NotFound('Empresa');
    await this.prisma.tenant.update({ where: { id: tenantId }, data: { apiAccess: body.status } });
    invalidateWebhookCache(tenantId);
    await this.audit.log({ tenantId, userId: ctx.userId, ip: ctx.ip }, `platform.api_access_${body.status.toLowerCase()}`, 'tenant', tenantId, { from: t.apiAccess });
    if (body.status === 'ENABLED' && t.apiAccess !== 'ENABLED') {
      const owners = await this.prisma.membership.findMany({ where: { tenantId, active: true, role: { key: 'owner' } }, select: { user: { select: { email: true, active: true } } } });
      for (const o of owners.filter((x) => x.user.active)) {
        await this.mail.send(o.user.email, 'Integração liberada — DistribuiFlow',
          'A integração com outros sistemas foi liberada para a sua empresa.\n\nAgora você já pode criar as chaves de acesso em Configurações › Conectar sistemas e entregar ao programador.').catch(() => undefined);
      }
    }
    return { ok: true, status: body.status };
  }
}
