import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, Public, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money } from '../../common/money';
import { ZBody, zNonNegDecimal } from '../../common/zod';
import { PrismaService, tenantContext } from '../../prisma/prisma.service';
import { CHANNEL_LABELS } from './orders.service';

/**
 * Taxa de entrega por bairro e acompanhamento público do pedido.
 *  - Tabela de bairros (taxa, pedido mínimo, prazo). Bairro fora da tabela: taxa padrão do link ou recusa.
 *  - A taxa do link de pedidos é SEMPRE calculada no servidor; na Central ela só é sugerida (o operador pode mudar).
 *  - Cada pedido tem um token de acompanhamento; a página pública mostra situação, itens e total —
 *    nunca endereço, telefone ou dados de outros pedidos.
 */
export interface DeliveryZone { district: string; fee: string; minOrder?: string | null; etaMinutes?: number | null }
export interface DeliveryZonesConfig { zones: DeliveryZone[]; outside: 'DEFAULT' | 'REFUSE' }
const EMPTY: DeliveryZonesConfig = { zones: [], outside: 'DEFAULT' };

export const normDistrict = (s?: string | null) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const newTrackingToken = () => randomBytes(12).toString('base64url');

const STATUS_LABEL: Record<string, string> = { NEW: 'Pedido recebido', CONFIRMED: 'Confirmado', PREPARING: 'Em separação', OUT_FOR_DELIVERY: 'Saiu para entrega', DELIVERED: 'Entregue', CANCELLED: 'Cancelado' };
const PAYMENT_LABEL: Record<string, string> = { CASH: 'Dinheiro na entrega', PIX: 'Pix', DEBIT_CARD: 'Cartão de débito', CREDIT_CARD: 'Cartão de crédito', BANK_TRANSFER: 'Transferência', ON_ACCOUNT: 'A prazo', PAID_IN_APP: 'Pago no aplicativo' };

export function trackingUrl(token: string) {
  return `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/acompanhar/${token}`;
}

@Injectable()
export class DeliveryZonesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async config(tenantId: string): Promise<DeliveryZonesConfig & { defaultFee: string; minValue: string }> {
    const s = await this.prisma.companySettings.findUnique({ where: { tenantId }, select: { deliveryZones: true, orderLinkDeliveryFee: true, orderLinkMinValue: true } });
    return { ...EMPTY, ...((s?.deliveryZones ?? {}) as Partial<DeliveryZonesConfig>), defaultFee: (s?.orderLinkDeliveryFee ?? D(0)).toString(), minValue: (s?.orderLinkMinValue ?? D(0)).toString() };
  }

  async save(ctx: RequestContext, input: DeliveryZonesConfig) {
    const seen = new Set<string>();
    for (const z of input.zones) {
      const k = normDistrict(z.district);
      if (!k) throw new BusinessError('ZONE_DISTRICT', 'Informe o nome do bairro.');
      if (seen.has(k)) throw new BusinessError('ZONE_DUPLICATE', `Bairro repetido: ${z.district}`);
      seen.add(k);
    }
    const clean: DeliveryZonesConfig = {
      outside: input.outside,
      zones: input.zones.map((z) => ({ district: z.district.trim(), fee: money(z.fee).toFixed(2), minOrder: z.minOrder ? money(z.minOrder).toFixed(2) : null, etaMinutes: z.etaMinutes ?? null }))
        .sort((a, b) => a.district.localeCompare(b.district, 'pt-BR')),
    };
    await this.prisma.companySettings.update({ where: { tenantId: ctx.tenantId }, data: { deliveryZones: clean as any } });
    await this.audit.log(ctx, 'settings.delivery_zones', 'company_settings', ctx.tenantId, { zones: clean.zones.length, outside: clean.outside });
    return this.config(ctx.tenantId);
  }

  /** Taxa para um bairro. allowed=false quando a loja não entrega fora da tabela. */
  async quote(tenantId: string, district?: string | null) {
    const cfg = await this.config(tenantId);
    if (!cfg.zones.length) return { allowed: true, fee: money(cfg.defaultFee).toFixed(2), minOrder: money(cfg.minValue).toFixed(2), etaMinutes: null, zone: null as string | null };
    const k = normDistrict(district);
    const z = k ? cfg.zones.find((x) => normDistrict(x.district) === k) : undefined;
    if (z) return { allowed: true, fee: money(z.fee).toFixed(2), minOrder: money(z.minOrder ?? cfg.minValue).toFixed(2), etaMinutes: z.etaMinutes ?? null, zone: z.district };
    if (cfg.outside === 'REFUSE') return { allowed: false, fee: null as string | null, minOrder: null as string | null, etaMinutes: null, zone: null };
    return { allowed: true, fee: money(cfg.defaultFee).toFixed(2), minOrder: money(cfg.minValue).toFixed(2), etaMinutes: null, zone: null };
  }

  /** Garante o token de acompanhamento (pedidos antigos não tinham). */
  async ensureToken(tenantId: string, orderId: string) {
    const o = await this.prisma.order.findFirst({ where: { id: orderId, tenantId }, select: { id: true, trackingToken: true } });
    if (!o) throw new NotFound('Pedido');
    if (o.trackingToken) return { token: o.trackingToken, url: trackingUrl(o.trackingToken) };
    const token = newTrackingToken();
    await this.prisma.order.update({ where: { id: o.id }, data: { trackingToken: token } });
    return { token, url: trackingUrl(token) };
  }

  /** Página pública: só o que o cliente precisa ver do próprio pedido. */
  async track(token: string) {
    if (!/^[\w-]{12,40}$/.test(token)) throw new NotFound('Pedido');
    // Sem empresa marcada de propósito: o token identifica o pedido; os dados vêm filtrados por ele.
    return tenantContext.run({}, async () => {
      const o = await this.prisma.order.findUnique({ where: { trackingToken: token }, include: { items: true, events: { orderBy: { createdAt: 'asc' } } } });
      if (!o) throw new NotFound('Pedido');
      const [company, settings, zones] = await Promise.all([
        this.prisma.company.findUnique({ where: { tenantId: o.tenantId }, select: { tradeName: true, legalName: true, phone: true } }),
        this.prisma.companySettings.findUnique({ where: { tenantId: o.tenantId }, select: { orderLinkWhatsapp: true } }),
        this.config(o.tenantId),
      ]);
      const eta = o.deliveryType === 'DELIVERY' ? zones.zones.find((z) => normDistrict(z.district) === normDistrict(o.district))?.etaMinutes ?? null : null;
      const steps = o.deliveryType === 'DELIVERY' ? ['NEW', 'CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] : ['NEW', 'CONFIRMED', 'PREPARING', 'DELIVERED'];
      const at = (st: string) => o.events.find((e) => e.status === st)?.createdAt ?? null;
      return {
        store: { name: company?.tradeName || company?.legalName || 'Loja', whatsapp: settings?.orderLinkWhatsapp ?? null, phone: company?.phone ?? null },
        number: o.number, channel: CHANNEL_LABELS[o.channel], status: o.status, statusLabel: STATUS_LABEL[o.status] ?? o.status,
        cancelled: o.status === 'CANCELLED', createdAt: o.createdAt, deliveryType: o.deliveryType,
        customerFirstName: o.customerName.split(' ')[0],
        etaMinutes: eta, etaAt: eta && o.confirmedAt ? new Date(o.confirmedAt.getTime() + eta * 60_000) : null,
        steps: steps.map((s) => ({ status: s, label: STATUS_LABEL[s], at: s === 'NEW' ? o.createdAt : at(s) })),
        items: o.items.map((i) => ({ description: i.description, quantity: i.quantity.toString(), unitCode: i.unitCode, total: i.total.toString() })),
        itemsTotal: o.itemsTotal.toString(), deliveryFee: o.deliveryFee.toString(), discount: o.discount.toString(), total: o.total.toString(),
        payment: PAYMENT_LABEL[o.paymentMethod] ?? o.paymentMethod, changeFor: o.changeFor?.toString() ?? null,
      };
    });
  }
}

const zonesSchema = z.object({
  outside: z.enum(['DEFAULT', 'REFUSE']),
  zones: z.array(z.object({ district: z.string().trim().min(2).max(80), fee: zNonNegDecimal, minOrder: zNonNegDecimal.nullish(), etaMinutes: z.number().int().min(5).max(600).nullish() })).max(300),
});

@ApiTags('Entregas')
@Controller()
export class DeliveryZonesController {
  constructor(private readonly zones: DeliveryZonesService) {}

  @Get('settings/delivery-zones')
  config(@Ctx() ctx: RequestContext) {
    return this.zones.config(ctx.tenantId);
  }

  @Put('settings/delivery-zones')
  @Perms('settings.manage')
  @ZBody(zonesSchema)
  save(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof zonesSchema>) {
    return this.zones.save(ctx, body as DeliveryZonesConfig);
  }

  /** Central de pedidos: sugere a taxa pelo bairro. */
  @Get('orders-delivery-fee')
  @Perms('orders.view')
  quote(@Ctx() ctx: RequestContext, @Query('district') district?: string) {
    return this.zones.quote(ctx.tenantId, district);
  }

  @Post('orders/:id/tracking')
  @HttpCode(200)
  @Perms('orders.view')
  tracking(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.zones.ensureToken(ctx.tenantId, id);
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('public/track/:token')
  track(@Param('token') token: string) {
    return this.zones.track(token);
  }
}
