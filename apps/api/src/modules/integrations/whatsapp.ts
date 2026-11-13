import { Body, Controller, Delete, Get, Headers, HttpCode, HttpException, Injectable, Logger, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response as ExpressResponse } from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { onlyDigits } from '../../common/br';
import { Ctx, Feature, Perms, Public, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../auth/totp';

/**
 * WhatsApp oficial (WhatsApp Business Platform / Cloud API da Meta).
 *  - Cada empresa usa o PRÓPRIO número e app da Meta: token de usuário do sistema, ID do número e segredo do app.
 *  - Envio: POST https://graph.facebook.com/v27.0/{phone_number_id}/messages (Bearer).
 *  - Texto livre só até 24 h depois da última mensagem do cliente; fora disso, apenas modelo (template) aprovado.
 *  - Recebimento: webhook com verificação (hub.challenge) e assinatura X-Hub-Signature-256 (HMAC-SHA256 do corpo
 *    com o segredo do app). A URL tem um identificador próprio da empresa e o número de destino é conferido.
 */
export const WA = 'whatsapp';
export const GRAPH_BASE = 'https://graph.facebook.com/v27.0';
const WINDOW_MS = 24 * 3600_000;

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;
export interface WhatsappConfig {
  phoneNumberId: string;
  wabaId?: string | null;
  appSecretEnc: string;
  displayPhone?: string | null;
  verifiedName?: string | null;
  templateName?: string | null;
  templateLang?: string | null;
  notifyStatus?: boolean;
}

export class WhatsappClient {
  /** Substituível em testes. */
  static fetchImpl: typeof fetch = (...a) => fetch(...a);
  constructor(private readonly token: string, readonly phoneNumberId: string) {}

  async request<T = any>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await WhatsappClient.fetchImpl(`${GRAPH_BASE}${path}`, {
        method, headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new BusinessError('WHATSAPP_UNAVAILABLE', 'Não foi possível falar com o WhatsApp agora. Tente novamente em instantes.');
    }
    const r = res;
    const text = await r.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* corpo não-JSON */ }
    if (r.ok) return data as T;
    const err = data?.error ?? {};
    if (err.code === 190 || r.status === 401) throw new BusinessError('WHATSAPP_UNAUTHORIZED', 'Token do WhatsApp inválido ou expirado. Gere um token permanente de usuário do sistema na Meta.');
    if (err.code === 131047) throw new BusinessError('WHATSAPP_WINDOW_CLOSED', 'Passaram mais de 24 h da última mensagem do cliente: só é possível enviar um modelo aprovado.');
    if (err.code === 100 && /phone/i.test(err.message ?? '')) throw new BusinessError('WHATSAPP_PHONE_ID', 'ID do número de telefone não encontrado nesta conta da Meta.');
    throw new BusinessError('WHATSAPP_ERROR', `WhatsApp: ${err.error_user_msg || err.message || `erro ${r.status}`}`);
  }

  phoneInfo() {
    return this.request<{ id: string; display_phone_number?: string; verified_name?: string }>('GET', `/${this.phoneNumberId}?fields=display_phone_number,verified_name`);
  }

  sendText(to: string, body: string) {
    return this.request<{ messages?: { id: string }[] }>('POST', `/${this.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: `+${to}`, type: 'text', text: { body, preview_url: false },
    });
  }

  sendTemplate(to: string, name: string, lang: string, params: string[]) {
    return this.request<{ messages?: { id: string }[] }>('POST', `/${this.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: `+${to}`, type: 'template',
      template: { name, language: { code: lang }, components: params.length ? [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] : [] },
    });
  }
}

/** Confere a assinatura X-Hub-Signature-256 ("sha256=<hex>") do corpo bruto. */
export function validWhatsappSignature(appSecret: string, raw: Buffer, header?: string) {
  if (!header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(createHmac('sha256', appSecret).update(raw).digest('hex'));
  const got = Buffer.from(header.slice(7).toLowerCase());
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** Telefone brasileiro para o formato do WhatsApp (55 + DDD + número). */
export function toWaId(phone: string) {
  const d = onlyDigits(phone);
  if (d.length === 10 || d.length === 11) return `55${d}`;
  return d;
}

/** Texto legível de uma mensagem recebida. */
export function incomingText(m: any): { type: string; body: string } {
  const type = String(m?.type ?? 'unknown');
  switch (type) {
    case 'text': return { type, body: m.text?.body ?? '' };
    case 'button': return { type, body: m.button?.text ?? '' };
    case 'interactive': return { type, body: m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '[resposta]' };
    case 'image': return { type, body: `[imagem]${m.image?.caption ? ` ${m.image.caption}` : ''}` };
    case 'video': return { type, body: `[vídeo]${m.video?.caption ? ` ${m.video.caption}` : ''}` };
    case 'document': return { type, body: `[documento] ${m.document?.filename ?? ''}`.trim() };
    case 'audio': return { type, body: '[áudio]' };
    case 'sticker': return { type, body: '[figurinha]' };
    case 'location': return { type, body: `[localização] ${[m.location?.name, m.location?.address].filter(Boolean).join(' — ') || `${m.location?.latitude}, ${m.location?.longitude}`}` };
    case 'contacts': return { type, body: '[contato]' };
    case 'reaction': return { type, body: `[reação ${m.reaction?.emoji ?? ''}]` };
    default: return { type, body: `[${type}]` };
  }
}

const STATUS_RANK: Record<string, number> = { SENT: 1, DELIVERED: 2, READ: 3, FAILED: 4 };
export const ORDER_STATUS_TEXT: Record<string, string> = {
  NEW: 'recebido', CONFIRMED: 'confirmado', PREPARING: 'em separação', OUT_FOR_DELIVERY: 'saiu para entrega', DELIVERED: 'entregue', CANCELLED: 'cancelado',
};

@Injectable()
export class WhatsappService {
  private readonly log = new Logger('WhatsApp');
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  webhookUrl(webhookId: string) {
    return `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/webhooks/whatsapp/${webhookId}`;
  }

  private find(tenantId: string) {
    return this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: WA } } });
  }

  async status(ctx: Pick<Ctx, 'tenantId'>) {
    const i = await this.find(ctx.tenantId);
    if (!i) return { connected: false };
    const c = i.config as unknown as WhatsappConfig;
    return {
      connected: true, enabled: i.enabled, phoneNumberId: c.phoneNumberId, wabaId: c.wabaId ?? null, displayPhone: c.displayPhone ?? null, verifiedName: c.verifiedName ?? null,
      templateName: c.templateName ?? null, templateLang: c.templateLang ?? 'pt_BR', notifyStatus: !!c.notifyStatus,
      webhookUrl: this.webhookUrl(i.webhookId), verifyToken: i.webhookTokenEnc ? decryptSecret(i.webhookTokenEnc) : null,
      lastCheckAt: i.lastCheckAt, lastError: i.lastError, updatedAt: i.updatedAt,
    };
  }

  async connect(ctx: Ctx, input: { phoneNumberId: string; wabaId?: string | null; accessToken?: string; appSecret?: string }) {
    const existing = await this.find(ctx.tenantId);
    const old = existing?.config as unknown as WhatsappConfig | undefined;
    const token = input.accessToken?.trim() || (existing ? decryptSecret(existing.apiKeyEnc) : '');
    const secret = input.appSecret?.trim() || (old?.appSecretEnc ? decryptSecret(old.appSecretEnc) : '');
    if (!token) throw new BusinessError('WHATSAPP_TOKEN_REQUIRED', 'Informe o token de acesso.');
    if (!secret) throw new BusinessError('WHATSAPP_SECRET_REQUIRED', 'Informe a chave secreta do app (necessária para conferir as mensagens recebidas).');
    const info = await new WhatsappClient(token, input.phoneNumberId.trim()).phoneInfo();
    const config: WhatsappConfig = {
      ...(old ?? {}), phoneNumberId: input.phoneNumberId.trim(), wabaId: input.wabaId?.trim() || null, appSecretEnc: encryptSecret(secret),
      displayPhone: info.display_phone_number ?? null, verifiedName: info.verified_name ?? null, templateLang: old?.templateLang ?? 'pt_BR',
    };
    const data = { environment: 'PRODUCTION', apiKeyEnc: encryptSecret(token), config: config as any, enabled: true, lastCheckAt: new Date(), lastError: null };
    if (existing) await this.prisma.tenantIntegration.update({ where: { id: existing.id }, data });
    else {
      await this.prisma.tenantIntegration.create({
        data: { ...data, tenantId: ctx.tenantId, provider: WA, webhookId: randomBytes(16).toString('hex'), webhookTokenEnc: encryptSecret(randomBytes(18).toString('base64url')), createdById: ctx.userId },
      });
    }
    await this.audit.log(ctx, 'integration.connect', 'tenant_integration', WA, { provider: WA, phone: config.displayPhone });
    return this.status(ctx);
  }

  async settings(ctx: Ctx, input: { templateName?: string | null; templateLang?: string | null; notifyStatus?: boolean; enabled?: boolean }) {
    const i = await this.find(ctx.tenantId);
    if (!i) throw new NotFound('Integração WhatsApp');
    const c = i.config as unknown as WhatsappConfig;
    const config: WhatsappConfig = {
      ...c,
      ...(input.templateName !== undefined ? { templateName: input.templateName?.trim() || null } : {}),
      ...(input.templateLang !== undefined ? { templateLang: input.templateLang?.trim() || 'pt_BR' } : {}),
      ...(input.notifyStatus !== undefined ? { notifyStatus: input.notifyStatus } : {}),
    };
    if (config.notifyStatus && !config.templateName) throw new BusinessError('WHATSAPP_TEMPLATE_REQUIRED', 'Para avisar o status automaticamente, informe o nome do modelo aprovado na Meta.');
    await this.prisma.tenantIntegration.update({ where: { id: i.id }, data: { config: config as any, ...(input.enabled !== undefined ? { enabled: input.enabled } : {}) } });
    await this.audit.log(ctx, 'integration.settings', 'tenant_integration', WA, { provider: WA, ...input });
    return this.status(ctx);
  }

  async disconnect(ctx: Ctx) {
    await this.prisma.tenantIntegration.deleteMany({ where: { tenantId: ctx.tenantId, provider: WA } });
    await this.audit.log(ctx, 'integration.disconnect', 'tenant_integration', WA, { provider: WA });
    return { connected: false };
  }

  private async client(tenantId: string) {
    const i = await this.find(tenantId);
    if (!i || !i.enabled) throw new BusinessError('WHATSAPP_NOT_CONNECTED', 'Conecte o WhatsApp oficial em Configurações › Integrações.');
    const c = i.config as unknown as WhatsappConfig;
    return { integration: i, config: c, client: new WhatsappClient(decryptSecret(i.apiKeyEnc), c.phoneNumberId) };
  }

  // ---------- Webhook ----------

  /** GET de verificação da Meta: devolve o hub.challenge quando o token confere. */
  async verify(webhookId: string, mode?: string, token?: string, challenge?: string) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { webhookId } });
    const expected = i?.provider === WA && i.webhookTokenEnc ? Buffer.from(decryptSecret(i.webhookTokenEnc)) : Buffer.alloc(0);
    const got = Buffer.from(token ?? '');
    if (mode !== 'subscribe' || !expected.length || expected.length !== got.length || !timingSafeEqual(expected, got)) {
      throw new HttpException({ code: 'INVALID_VERIFY_TOKEN', message: 'Token de verificação inválido' }, 403);
    }
    return challenge ?? '';
  }

  async handleWebhook(webhookId: string, raw: Buffer, signature?: string) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { webhookId } });
    const c = i?.provider === WA ? (i.config as unknown as WhatsappConfig) : null;
    if (!i || !c || !validWhatsappSignature(decryptSecret(c.appSecretEnc), raw, signature)) {
      this.log.warn(`Webhook WhatsApp rejeitado (assinatura) webhookId=${webhookId.slice(0, 6)}…`);
      throw new HttpException({ code: 'INVALID_SIGNATURE', message: 'Assinatura inválida' }, 401);
    }
    let body: any;
    try { body = JSON.parse(raw.toString('utf8')); } catch { throw new BusinessError('INVALID_PAYLOAD', 'Payload inválido'); }
    if (body?.object !== 'whatsapp_business_account') return { ok: true, ignored: true };
    let received = 0;
    let updated = 0;
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const v = change.value ?? {};
        // Só aceita eventos do número conectado por esta empresa.
        if (v.metadata?.phone_number_id && v.metadata.phone_number_id !== c.phoneNumberId) continue;
        const names = new Map<string, string>((v.contacts ?? []).map((ct: any) => [String(ct.wa_id), ct.profile?.name]));
        for (const m of v.messages ?? []) {
          if (!m?.id || !m?.from) continue;
          const waId = onlyDigits(String(m.from));
          const { type, body: text } = incomingText(m);
          const customerId = await this.customerFor(i.tenantId, waId);
          try {
            await this.prisma.whatsappMessage.create({
              data: { tenantId: i.tenantId, direction: 'IN', waId, contactName: names.get(String(m.from)) ?? null, customerId, type, body: text.slice(0, 4000), wamid: String(m.id), status: 'RECEIVED', createdAt: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date() },
            });
            received++;
          } catch (e: any) {
            if (e?.code !== 'P2002') throw e; // reentrega da Meta: já gravada
          }
        }
        for (const s of v.statuses ?? []) {
          const status = String(s.status ?? '').toUpperCase();
          if (!s?.id || !STATUS_RANK[status]) continue;
          const msg = await this.prisma.whatsappMessage.findUnique({ where: { tenantId_wamid: { tenantId: i.tenantId, wamid: String(s.id) } } });
          if (!msg || (STATUS_RANK[msg.status] ?? 0) >= STATUS_RANK[status]) continue;
          const err = s.errors?.[0];
          await this.prisma.whatsappMessage.update({ where: { id: msg.id }, data: { status, error: err ? `${err.code ?? ''} ${err.title ?? err.message ?? ''}`.trim().slice(0, 300) : undefined } });
          updated++;
        }
      }
    }
    return { ok: true, received, updated };
  }

  /** Cliente cadastrado com o mesmo celular (compara os 8 últimos dígitos e confere o final completo). */
  private async customerFor(tenantId: string, waId: string) {
    const tail = waId.slice(-8);
    if (tail.length < 8) return null;
    const list = await this.prisma.customer.findMany({ where: { tenantId, OR: [{ whatsapp: { contains: tail.slice(-4) } }, { phone: { contains: tail.slice(-4) } }] }, select: { id: true, whatsapp: true, phone: true }, take: 50 });
    return list.find((x) => [x.whatsapp, x.phone].some((p) => p && onlyDigits(p).endsWith(tail)))?.id ?? null;
  }

  // ---------- Conversas ----------

  async conversations(tenantId: string) {
    const rows = await this.prisma.whatsappMessage.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 1000 });
    const map = new Map<string, any>();
    for (const r of rows) {
      let c = map.get(r.waId);
      if (!c) {
        c = { waId: r.waId, contactName: null, customerId: null, lastMessage: r.body, lastDirection: r.direction, lastAt: r.createdAt, unread: 0, lastInAt: null as Date | null };
        map.set(r.waId, c);
      }
      if (!c.contactName && r.contactName) c.contactName = r.contactName;
      if (!c.customerId && r.customerId) c.customerId = r.customerId;
      if (r.direction === 'IN') {
        if (!r.readAt) c.unread++;
        if (!c.lastInAt) c.lastInAt = r.createdAt;
      }
    }
    const list = [...map.values()];
    const customers = await this.prisma.customer.findMany({ where: { tenantId, id: { in: list.map((c) => c.customerId).filter(Boolean) } }, select: { id: true, name: true } });
    const names = new Map(customers.map((c) => [c.id, c.name]));
    return list.map((c) => ({ ...c, customerName: c.customerId ? names.get(c.customerId) ?? null : null, windowOpen: !!c.lastInAt && Date.now() - c.lastInAt.getTime() < WINDOW_MS }));
  }

  async messages(tenantId: string, waId: string) {
    const id = onlyDigits(waId);
    const rows = await this.prisma.whatsappMessage.findMany({ where: { tenantId, waId: id }, orderBy: { createdAt: 'desc' }, take: 200 });
    await this.prisma.whatsappMessage.updateMany({ where: { tenantId, waId: id, direction: 'IN', readAt: null }, data: { readAt: new Date() } });
    const lastIn = rows.find((r) => r.direction === 'IN');
    const customerId = rows.find((r) => r.customerId)?.customerId ?? null;
    const customer = customerId ? await this.prisma.customer.findFirst({ where: { tenantId, id: customerId }, select: { id: true, name: true } }) : null;
    return {
      waId: id, contactName: rows.find((r) => r.contactName)?.contactName ?? null, customer,
      windowOpen: !!lastIn && Date.now() - lastIn.createdAt.getTime() < WINDOW_MS, windowEndsAt: lastIn ? new Date(lastIn.createdAt.getTime() + WINDOW_MS) : null,
      messages: rows.reverse().map((r) => ({ id: r.id, direction: r.direction, type: r.type, body: r.body, status: r.status, error: r.error, createdAt: r.createdAt, orderId: r.orderId })),
    };
  }

  /** Para a Central de pedidos: se o WhatsApp oficial está ligado e quantas mensagens não lidas há. */
  async unreadCount(tenantId: string) {
    const [i, unread] = await Promise.all([this.find(tenantId), this.prisma.whatsappMessage.count({ where: { tenantId, direction: 'IN', readAt: null } })]);
    return { connected: !!i?.enabled, unread };
  }

  private async lastInbound(tenantId: string, waId: string) {
    return this.prisma.whatsappMessage.findFirst({ where: { tenantId, waId, direction: 'IN' }, orderBy: { createdAt: 'desc' } });
  }

  /**
   * Aviso para o cliente (cobrança etc.): texto livre se ele escreveu nas últimas 24 h; senão o modelo aprovado.
   */
  async sendNotice(ctx: Pick<Ctx, 'tenantId' | 'userId'>, phone: string, text: string, template: { name: string; lang: string; params: string[] } | null, customerId?: string | null) {
    const waId = toWaId(phone);
    const { client } = await this.client(ctx.tenantId);
    const last = await this.lastInbound(ctx.tenantId, waId);
    if (last && Date.now() - last.createdAt.getTime() < WINDOW_MS) return this.deliver(ctx, waId, 'text', text, () => client.sendText(waId, text), null, customerId ?? last.customerId);
    if (!template?.name) throw new BusinessError('WHATSAPP_TEMPLATE_REQUIRED', 'Cliente sem conversa nas últimas 24 h: cadastre o modelo aprovado de cobrança na régua.');
    return this.deliver(ctx, waId, 'template', `[modelo ${template.name}] ${text}`, () => client.sendTemplate(waId, template.name, template.lang, template.params), null, customerId);
  }

  /** Texto livre (dentro da janela de 24 h). */
  async sendText(ctx: Ctx, waIdRaw: string, text: string, orderId?: string | null) {
    const waId = toWaId(waIdRaw);
    const { client } = await this.client(ctx.tenantId);
    const last = await this.lastInbound(ctx.tenantId, waId);
    if (!last || Date.now() - last.createdAt.getTime() >= WINDOW_MS) {
      throw new BusinessError('WHATSAPP_WINDOW_CLOSED', 'O cliente não mandou mensagem nas últimas 24 h: pela regra do WhatsApp, só é possível enviar o modelo aprovado.');
    }
    return this.deliver(ctx, waId, 'text', text, () => client.sendText(waId, text), orderId, last.customerId);
  }

  private async deliver(ctx: Pick<Ctx, 'tenantId' | 'userId'>, waId: string, type: string, body: string, send: () => Promise<{ messages?: { id: string }[] }>, orderId?: string | null, customerId?: string | null) {
    const msg = await this.prisma.whatsappMessage.create({
      data: { tenantId: ctx.tenantId, direction: 'OUT', waId, type, body: body.slice(0, 4000), status: 'SENT', sentById: ctx.userId || null, orderId: orderId ?? null, customerId: customerId ?? (await this.customerFor(ctx.tenantId, waId)) },
    });
    try {
      const r = await send();
      const wamid = r?.messages?.[0]?.id ?? null;
      return await this.prisma.whatsappMessage.update({ where: { id: msg.id }, data: { wamid } });
    } catch (e: any) {
      await this.prisma.whatsappMessage.update({ where: { id: msg.id }, data: { status: 'FAILED', error: String(e?.response?.message ?? e?.message ?? 'falha').slice(0, 300) } });
      throw e;
    }
  }

  /**
   * Avisa o cliente sobre o status do pedido. Dentro da janela: texto livre. Fora: modelo aprovado com
   * 3 variáveis no corpo — {{1}} nome do cliente, {{2}} número do pedido, {{3}} situação.
   */
  async notifyOrder(ctx: Pick<Ctx, 'tenantId' | 'userId'>, orderId: string, opts: { auto?: boolean } = {}) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId: ctx.tenantId } });
    if (!order) throw new NotFound('Pedido');
    if (!order.customerPhone) throw new BusinessError('ORDER_NO_PHONE', 'O pedido não tem telefone do cliente.');
    const { client, config } = await this.client(ctx.tenantId);
    if (opts.auto && !config.notifyStatus) return { skipped: true };
    const waId = toWaId(order.customerPhone);
    const situation = ORDER_STATUS_TEXT[order.status] ?? order.status;
    const firstName = order.customerName.split(' ')[0] || 'cliente';
    const last = await this.lastInbound(ctx.tenantId, waId);
    const inWindow = !!last && Date.now() - last.createdAt.getTime() < WINDOW_MS;
    if (inWindow) {
      let token = order.trackingToken;
      if (!token) {
        token = randomBytes(12).toString('base64url');
        await this.prisma.order.update({ where: { id: order.id }, data: { trackingToken: token } });
      }
      const link = `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/acompanhar/${token}`;
      const text = `Olá, ${firstName}! Seu pedido #${order.number} está ${situation}.\nAcompanhe: ${link}`;
      return this.deliver(ctx, waId, 'text', text, () => client.sendText(waId, text), order.id, order.customerId);
    }
    if (!config.templateName) throw new BusinessError('WHATSAPP_TEMPLATE_REQUIRED', 'O cliente não conversou nas últimas 24 h. Cadastre um modelo aprovado em Configurações › Integrações › WhatsApp.');
    const params = [firstName, String(order.number), situation];
    return this.deliver(ctx, waId, 'template', `[modelo ${config.templateName}] ${params.join(' · ')}`, () => client.sendTemplate(waId, config.templateName!, config.templateLang || 'pt_BR', params), order.id, order.customerId);
  }

  /** Chamado depois de mudanças de status: envia só se o aviso automático estiver ligado. Nunca falha a operação. */
  async autoNotify(ctx: Pick<Ctx, 'tenantId' | 'userId'>, orderId: string) {
    try {
      const i = await this.find(ctx.tenantId);
      if (!i?.enabled || !(i.config as unknown as WhatsappConfig)?.notifyStatus) return;
      await this.notifyOrder(ctx, orderId, { auto: true });
    } catch (e: any) {
      this.log.warn(`Aviso automático de pedido falhou: ${e?.response?.message ?? e?.message}`);
    }
  }
}

const connectSchema = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{6,30}$/, 'ID do número: só dígitos'),
  wabaId: z.string().trim().regex(/^\d{6,30}$/).nullish().or(z.literal('')),
  accessToken: z.string().trim().min(20).max(1000).optional().or(z.literal('')),
  appSecret: z.string().trim().min(16).max(200).optional().or(z.literal('')),
});
const settingsSchema = z.object({
  templateName: z.string().trim().max(512).regex(/^[a-z0-9_]*$/, 'Nome do modelo: letras minúsculas, números e _').nullish(),
  templateLang: z.string().trim().max(10).nullish(),
  notifyStatus: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
const sendSchema = z.object({ text: z.string().trim().min(1).max(4000) });

@ApiTags('Integrações')
@Controller('integrations/whatsapp')
export class WhatsappIntegrationController {
  constructor(private readonly wa: WhatsappService) {}

  @Get()
  @Perms('settings.manage')
  status(@Ctx() ctx: RequestContext) {
    return this.wa.status(ctx);
  }

  @Put()
  @Perms('settings.manage')
  @Feature('integrations')
  @ZBody(connectSchema)
  connect(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof connectSchema>) {
    return this.wa.connect(ctx, { phoneNumberId: body.phoneNumberId, wabaId: body.wabaId || null, accessToken: body.accessToken || undefined, appSecret: body.appSecret || undefined });
  }

  @Patch()
  @Perms('settings.manage')
  @ZBody(settingsSchema)
  settings(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) {
    return this.wa.settings(ctx, body);
  }

  @Delete()
  @Perms('settings.manage')
  disconnect(@Ctx() ctx: RequestContext) {
    return this.wa.disconnect(ctx);
  }
}

@ApiTags('WhatsApp')
@Controller('whatsapp')
export class WhatsappController {
  constructor(private readonly wa: WhatsappService) {}

  @Get('conversations')
  @Perms('orders.view')
  conversations(@Ctx() ctx: RequestContext) {
    return this.wa.conversations(ctx.tenantId);
  }

  @Get('unread')
  @Perms('orders.view')
  unread(@Ctx() ctx: RequestContext) {
    return this.wa.unreadCount(ctx.tenantId);
  }

  @Get('conversations/:waId')
  @Perms('orders.view')
  messages(@Ctx() ctx: RequestContext, @Param('waId') waId: string) {
    return this.wa.messages(ctx.tenantId, waId);
  }

  @Post('conversations/:waId/send')
  @Perms('orders.manage')
  @Feature('integrations')
  @ZBody(sendSchema)
  send(@Ctx() ctx: RequestContext, @Param('waId') waId: string, @Body() body: z.infer<typeof sendSchema>) {
    return this.wa.sendText(ctx, waId, body.text);
  }

  @Post('orders/:orderId/notify')
  @HttpCode(200)
  @Perms('orders.manage')
  @Feature('integrations')
  notify(@Ctx() ctx: RequestContext, @Param('orderId') orderId: string) {
    return this.wa.notifyOrder(ctx, orderId);
  }
}

@ApiTags('Webhooks')
@Controller('webhooks/whatsapp')
export class WhatsappWebhookController {
  constructor(private readonly wa: WhatsappService) {}

  @Public()
  @SkipThrottle()
  @Get(':webhookId')
  async verify(@Param('webhookId') webhookId: string, @Query() q: Record<string, any>, @Res() res: ExpressResponse) {
    const challenge = await this.wa.verify(webhookId, q['hub.mode'] ?? q.hub?.mode, q['hub.verify_token'] ?? q.hub?.verify_token, q['hub.challenge'] ?? q.hub?.challenge);
    res.type('text/plain').status(200).send(String(challenge));
  }

  @Public()
  @SkipThrottle()
  @Post(':webhookId')
  @HttpCode(200)
  receive(@Param('webhookId') webhookId: string, @Req() req: Request & { rawBody?: Buffer }, @Headers('x-hub-signature-256') signature?: string) {
    if (!req.rawBody) throw new BusinessError('RAW_BODY', 'Corpo bruto indisponível');
    return this.wa.handleWebhook(webhookId, req.rawBody, signature);
  }
}
