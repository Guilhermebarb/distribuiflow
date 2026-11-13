import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Ctx, Perms, Public, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money } from '../../common/money';
import { ZBody, zNonNegDecimal, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { CHANNEL_LABELS, OrdersService } from './orders.service';
import { WhatsappService } from '../integrations/whatsapp';
import { DeliveryZonesService, trackingUrl } from './delivery-zones';
import { KitsService } from '../catalog/promotions';
import { activePromotionsWhere, PricingService } from '../catalog/pricing.service';
import { IfoodService } from '../integrations/ifood';

const CHANNELS = ['WHATSAPP', 'PHONE', 'COUNTER', 'ONLINE_LINK', 'IFOOD', 'ZE_DELIVERY', 'RAPPI', 'AIQFOME', 'OTHER'] as const;
const address = z.object({
  street: z.string().max(150).optional(), addressNumber: z.string().max(20).optional(), complement: z.string().max(80).optional(),
  district: z.string().max(80).optional(), city: z.string().max(80).optional(), state: z.string().max(2).optional(),
  zipCode: z.string().max(10).optional(), reference: z.string().max(150).optional(),
});
const items = z.array(z.object({ productId: z.string(), unitCode: z.string().max(10), quantity: zPositiveDecimal })).min(1).max(80);
const createSchema = z.object({
  channel: z.enum(CHANNELS),
  externalRef: z.string().max(60).optional(),
  customerId: z.string().optional(),
  customerName: z.string().min(2).max(150),
  customerPhone: z.string().max(20).optional(),
  deliveryType: z.enum(['DELIVERY', 'PICKUP']),
  address: address.optional(),
  items,
  deliveryFee: zNonNegDecimal.optional(),
  discount: zNonNegDecimal.optional(),
  paymentMethod: z.enum(['CASH', 'PIX', 'DEBIT_CARD', 'CREDIT_CARD', 'BANK_TRANSFER', 'ON_ACCOUNT', 'PAID_IN_APP']),
  changeFor: zPositiveDecimal.optional(),
  notes: z.string().max(500).optional(),
  idempotencyKey: z.string().max(80).optional(),
  confirm: z.boolean().optional(),
});
const statusSchema = z.object({ status: z.enum(['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY']), note: z.string().max(300).optional() });
const cancelSchema = z.object({ reason: z.string().min(3).max(300), ifoodReasonCode: z.string().max(20).optional() });
const editSchema = z.object({
  items: items.optional(),
  deliveryFee: zNonNegDecimal.optional(),
  discount: zNonNegDecimal.optional(),
  notes: z.string().max(500).nullish(),
  paymentMethod: z.enum(['CASH', 'PIX', 'DEBIT_CARD', 'CREDIT_CARD', 'BANK_TRANSFER', 'ON_ACCOUNT', 'PAID_IN_APP']).optional(),
  changeFor: zNonNegDecimal.nullish(),
  reason: z.string().min(3, 'Informe o motivo da alteração').max(300),
});
const deliverSchema = z.object({
  payments: z.array(z.object({
    method: z.enum(['CASH', 'PIX', 'DEBIT_CARD', 'CREDIT_CARD', 'BANK_TRANSFER']), amount: zPositiveDecimal, cashReceived: zPositiveDecimal.optional(),
    pixChargeId: z.string().optional(), cardBrand: z.string().max(30).optional(), authorizationCode: z.string().max(40).optional(), cardInstallments: z.number().int().min(1).max(24).optional(),
  })).max(10),
  onAccount: z.object({ installments: z.number().int().min(1).max(24), firstDueDays: z.number().int().min(0).max(365), intervalDays: z.number().int().min(1).max(365) }).optional(),
  containerReturns: z.array(z.object({ containerTypeId: z.string().max(64), quantity: zNonNegDecimal })).max(20).optional(),
});
const publicOrderSchema = z.object({
  customerName: z.string().min(2).max(120),
  customerPhone: z.string().min(10).max(20),
  deliveryType: z.enum(['DELIVERY', 'PICKUP']),
  address: address.optional(),
  items,
  paymentMethod: z.enum(['CASH', 'PIX', 'DEBIT_CARD', 'CREDIT_CARD']),
  changeFor: zPositiveDecimal.optional(),
  notes: z.string().max(300).optional(),
  idempotencyKey: z.string().min(8).max(80),
  website: z.string().max(0).optional(), // honeypot anti-robô: deve vir vazio
});

@ApiTags('Central de pedidos')
@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService, private readonly whatsapp: WhatsappService, private readonly ifood: IfoodService) {}

  /** Depois de mudar o status: avisa o iFood (pedidos de lá) e o cliente pelo WhatsApp (se ligado). Nunca falha a ação. */
  private async after(ctx: RequestContext, id: string, status: string, opts: { reasonCode?: string } = {}) {
    if (status === 'CONFIRMED' || status === 'OUT_FOR_DELIVERY' || status === 'CANCELLED') await this.ifood.onLocalStatus(ctx.tenantId, id, status, opts);
    await this.whatsapp.autoNotify(ctx, id);
  }

  @Get()
  @Perms('orders.view')
  list(@Ctx() ctx: RequestContext, @Query('status') status?: string, @Query('channel') channel?: string, @Query('q') q?: string, @Query('board') board?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.orders.list(ctx.tenantId, { status, channel, q, board: board === 'true', from: from ? new Date(from) : undefined, to: to ? new Date(to) : undefined });
  }

  @Get('summary')
  @Perms('orders.view')
  summary(@Ctx() ctx: RequestContext) {
    return this.orders.summary(ctx.tenantId);
  }

  @Get('channels')
  channels() {
    return Object.entries(CHANNEL_LABELS).map(([key, label]) => ({ key, label }));
  }

  @Get('customer-by-phone')
  @Perms('orders.view')
  byPhone(@Ctx() ctx: RequestContext, @Query('phone') phone: string) {
    return this.orders.byPhone(ctx.tenantId, phone ?? '');
  }

  @Get(':id')
  @Perms('orders.view')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.orders.get(ctx.tenantId, id);
  }

  @Post()
  @Perms('orders.manage')
  @ZBody(createSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof createSchema>) {
    const { confirm, ...input } = body;
    return this.orders.create(ctx, input, { confirm });
  }

  @Post(':id/status')
  @HttpCode(200)
  @Perms('orders.manage')
  @ZBody(statusSchema)
  async status(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof statusSchema>) {
    await this.orders.advance(ctx, id, body.status, body.note);
    await this.after(ctx, id, body.status);
    return this.orders.get(ctx.tenantId, id);
  }

  /** Editar itens, taxa, desconto, pagamento ou observações de pedido ainda não despachado. */
  @Patch(':id')
  @Perms('orders.manage')
  @ZBody(editSchema)
  edit(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof editSchema>) {
    return this.orders.update(ctx, id, body as any);
  }

  /** Motivos aceitos pelo iFood para cancelar este pedido (só pedidos do iFood). */
  @Get(':id/ifood-cancel-reasons')
  @Perms('orders.manage')
  ifoodCancelReasons(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.ifood.cancelReasons(ctx.tenantId, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Perms('orders.manage')
  @ZBody(cancelSchema)
  async cancel(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof cancelSchema>) {
    await this.orders.cancel(ctx, id, body.reason);
    await this.after(ctx, id, 'CANCELLED', { reasonCode: body.ifoodReasonCode });
    return this.orders.get(ctx.tenantId, id);
  }

  @Post(':id/deliver')
  @HttpCode(200)
  @Perms('orders.manage')
  @ZBody(deliverSchema)
  async deliver(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof deliverSchema>) {
    await this.orders.deliver(ctx, id, body);
    await this.after(ctx, id, 'DELIVERED');
    return this.orders.get(ctx.tenantId, id);
  }
}

/**
 * Link público de pedidos ("loja"): o cliente monta o carrinho pelo celular e o pedido cai na central.
 * Expõe apenas catálogo e preços de venda — nunca custos, saldos exatos ou dados de outros clientes.
 */
@ApiTags('Link público de pedidos')
@Controller('public/store')
export class PublicStoreController {
  constructor(private readonly prisma: PrismaService, private readonly orders: OrdersService, private readonly zones: DeliveryZonesService, private readonly kits: KitsService, private readonly pricing: PricingService) {}

  private async store(slug: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { slug }, include: { company: true, settings: true } });
    if (!tenant || tenant.status !== 'ACTIVE' || !tenant.settings?.orderLinkEnabled) throw new NotFound('Loja');
    return tenant;
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':slug')
  async catalog(@Param('slug') slug: string) {
    const t = await this.store(slug);
    const products = await this.prisma.product.findMany({
      where: { tenantId: t.id, active: true },
      include: { category: { select: { name: true } }, units: { where: { active: true, forSale: true }, orderBy: { factor: 'asc' } }, balances: { select: { quantity: true, reserved: true } } },
      orderBy: { description: 'asc' },
    });
    const kitAvail = await this.kits.availability(this.prisma, t.id, products.filter((p) => p.isKit).map((p) => p.id));
    const promos = await this.prisma.promotion.findMany({ where: activePromotionsWhere(t.id) });
    const items = [];
    for (const p of products) {
      const available = p.isKit ? kitAvail.get(p.id) ?? D(0) : p.balances.reduce((a, b) => a.plus(b.quantity).minus(b.reserved), D(0));
      if (available.lte(0) || !p.units.length) continue;
      const units = [];
      for (const u of p.units) {
        const normal = money(u.salePrice ?? D(p.salePrice).times(u.factor));
        const r = await this.pricing.resolve(this.prisma as any, t.id, p, u, D(u.factor), null, promos);
        units.push({ code: u.code, name: u.code === p.baseUnit ? 'Unidade' : u.name, factor: u.factor.toString(), price: r.unitPrice.toString(), ...(r.unitPrice.lt(normal) ? { fromPrice: normal.toString(), promotion: r.promotion } : {}) });
      }
      const tiers = promos.filter((x) => x.productId === p.id && x.kind === 'QTY').map((x) => ({ minBaseQty: x.minBaseQty.toString(), price: money(x.price).toString(), name: x.name }));
      items.push({ id: p.id, description: p.description, category: p.category?.name ?? 'Outros', imageUrl: p.imageUrl, baseUnit: p.baseUnit, isKit: p.isKit, maxBaseQuantity: available.toNumber(), units, tiers });
    }
    const s = t.settings!;
    const zcfg = await this.zones.config(t.id);
    return {
      zones: zcfg.zones.map((z) => ({ district: z.district, fee: z.fee, minOrder: z.minOrder ?? null, etaMinutes: z.etaMinutes ?? null })),
      outsideZones: zcfg.zones.length ? zcfg.outside : null,
      name: t.company?.tradeName || t.company?.legalName || t.name,
      whatsapp: s.orderLinkWhatsapp,
      message: s.orderLinkMessage,
      deliveryFee: s.orderLinkDeliveryFee.toString(),
      minValue: s.orderLinkMinValue.toString(),
      city: t.company?.city ?? null,
      products: items,
      notice: 'Preços e disponibilidade sujeitos à confirmação da loja.',
    };
  }

  @Public()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @Post(':slug/orders')
  @ZBody(publicOrderSchema)
  async order(@Param('slug') slug: string, @Body() body: z.infer<typeof publicOrderSchema>) {
    if (body.website) throw new BusinessError('INVALID', 'Requisição inválida');
    const t = await this.store(slug);
    const s = t.settings!;
    if (body.deliveryType === 'DELIVERY' && !body.address?.street) throw new BusinessError('ADDRESS_REQUIRED', 'Informe o endereço de entrega');
    // Taxa e pedido mínimo calculados aqui, pelo bairro (nunca confiar no valor vindo do celular).
    const quote = body.deliveryType === 'DELIVERY' ? await this.zones.quote(t.id, body.address?.district) : null;
    if (quote && !quote.allowed) throw new BusinessError('DISTRICT_NOT_SERVED', `Ainda não entregamos no bairro ${body.address?.district || 'informado'}. Escolha retirar na loja ou fale com a gente pelo WhatsApp.`);
    const phone = body.customerPhone.replace(/\D/g, '');
    // Vincula a um cliente já cadastrado com o mesmo telefone (sem expor dados dele).
    const tail = phone.slice(-8);
    const candidates = await this.prisma.customer.findMany({ where: { tenantId: t.id, status: 'ACTIVE', OR: [{ phone: { contains: tail.slice(-4) } }, { whatsapp: { contains: tail.slice(-4) } }] }, select: { id: true, phone: true, whatsapp: true }, take: 50 });
    const match = candidates.find((c) => [c.phone, c.whatsapp].some((p) => p && p.replace(/\D/g, '').endsWith(tail)));
    const created = await this.orders.create(
      { tenantId: t.id, userId: null, permissions: new Set() },
      {
        channel: 'ONLINE_LINK', customerId: match?.id, customerName: body.customerName, customerPhone: phone, deliveryType: body.deliveryType,
        address: body.address, items: body.items, deliveryFee: quote?.fee ?? '0',
        paymentMethod: body.paymentMethod, changeFor: body.changeFor, notes: body.notes, idempotencyKey: `pub:${body.idempotencyKey}`,
      },
      { minItemsTotal: quote?.minOrder ?? s.orderLinkMinValue.toString() },
    );
    return {
      number: created.number, total: created.total.toString(), itemsTotal: created.itemsTotal.toString(), deliveryFee: created.deliveryFee.toString(),
      items: created.items.map((i) => ({ description: i.description, quantity: i.quantity.toString(), unitCode: i.unitCode, total: i.total.toString() })),
      whatsapp: s.orderLinkWhatsapp, storeName: t.company?.tradeName || t.company?.legalName || t.name,
      trackingUrl: created.trackingToken ? trackingUrl(created.trackingToken) : null, etaMinutes: quote?.etaMinutes ?? null,
    };
  }
}
