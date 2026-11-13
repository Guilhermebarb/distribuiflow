import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Feature, Perms, RequestContext } from '../../common/context';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { ZBody, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { PricingService } from '../catalog/pricing.service';
import { assertNotOverdue } from '../finance/collection';
import { ReportsService } from '../reports/reports.service';
import { StockService } from '../stock/stock.service';
import { OrdersService } from './orders.service';
import { KitsService } from '../catalog/promotions';

/**
 * Vendedor externo (pré-venda): o vendedor visita a carteira dele, vê a situação do cliente (atraso, limite,
 * últimos pedidos), monta o pedido com o preço da tabela do cliente e o estoque disponível, e o pedido cai na
 * Central (canal "Vendedor externo"). Visitas sem pedido também são registradas (com motivo e localização).
 * O gestor define carteiras (cliente → vendedor, dias de visita), metas mensais e acompanha visitas e vendas.
 */
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;
const DAY = 86400_000;

@Injectable()
export class FieldSalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly pricing: PricingService,
    private readonly stock: StockService,
    private readonly reports: ReportsService,
    private readonly audit: AuditService,
    private readonly kits: KitsService,
  ) {}

  private async tz(tenantId: string) { return this.reports.tzOf(tenantId); }
  private localParts(tz: string, d = new Date()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(d).map((x) => [x.type, x.value]));
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
    return { ymd: `${p.year}-${p.month}-${p.day}`, month: `${p.year}-${p.month}`, weekday };
  }
  /** Início do dia e do mês locais (em UTC). */
  private async ranges(tenantId: string) {
    const tz = await this.tz(tenantId);
    const { ymd, month, weekday } = this.localParts(tz);
    const dayStart = this.reports.todayRange(tz).start;
    const monthStart = new Date(dayStart.getTime() - (Number(ymd.slice(8, 10)) - 1) * DAY);
    return { tz, ymd, month, weekday, dayStart, monthStart };
  }

  /** O cliente precisa ser da carteira do vendedor (o gestor vê todos). */
  private async customerFor(ctx: Ctx, customerId: string) {
    const c = await this.prisma.customer.findFirst({ where: { id: customerId, tenantId: ctx.tenantId } });
    if (!c) throw new NotFound('Cliente');
    if (c.sellerId !== ctx.userId && !ctx.permissions.has('field.manage')) throw new Forbidden('Cliente fora da sua carteira.');
    return c;
  }

  // ---------- Vendedor ----------

  /** Carteira: clientes do vendedor, com os de hoje primeiro e a situação de cada um. */
  async portfolio(ctx: Ctx, q: { q?: string; sellerId?: string }) {
    const sellerId = q.sellerId && ctx.permissions.has('field.manage') ? q.sellerId : ctx.userId;
    const { weekday, dayStart } = await this.ranges(ctx.tenantId);
    const where: any = { tenantId: ctx.tenantId, sellerId, status: { not: 'INACTIVE' } };
    if (q.q) where.OR = [{ name: { contains: q.q, mode: 'insensitive' } }, { tradeName: { contains: q.q, mode: 'insensitive' } }, { district: { contains: q.q, mode: 'insensitive' } }];
    const customers = await this.prisma.customer.findMany({ where, orderBy: { name: 'asc' }, take: 500 });
    const ids = customers.map((c) => c.id);
    const [visits, overdue, lastOrders] = await Promise.all([
      this.prisma.fieldVisit.findMany({ where: { tenantId: ctx.tenantId, customerId: { in: ids }, createdAt: { gte: dayStart } }, select: { customerId: true, outcome: true } }),
      this.prisma.accountReceivable.groupBy({ by: ['customerId'], where: { tenantId: ctx.tenantId, customerId: { in: ids }, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lt: dayStart } }, _count: true }),
      this.prisma.order.groupBy({ by: ['customerId'], where: { tenantId: ctx.tenantId, customerId: { in: ids }, status: { not: 'CANCELLED' } }, _max: { createdAt: true } }),
    ]);
    const rows = customers.map((c) => {
      const last = lastOrders.find((o) => o.customerId === c.id)?._max.createdAt ?? null;
      return {
        id: c.id, name: c.tradeName || c.name, legalName: c.name, district: c.district, street: c.street, number: c.number, city: c.city, phone: c.whatsapp || c.phone,
        status: c.status, visitWeekdays: c.visitWeekdays, today: c.visitWeekdays.includes(weekday),
        visitedToday: visits.find((v) => v.customerId === c.id)?.outcome ?? null,
        overdue: (overdue.find((o) => o.customerId === c.id)?._count ?? 0) > 0,
        lastOrderAt: last, daysWithoutOrder: last ? Math.floor((Date.now() - last.getTime()) / DAY) : null,
      };
    });
    return rows.sort((a, b) => Number(b.today) - Number(a.today) || a.name.localeCompare(b.name));
  }

  /** Ficha do cliente na visita: crédito, atraso, últimos pedidos (para repetir). */
  async customer(ctx: Ctx, customerId: string) {
    const c = await this.customerFor(ctx, customerId);
    const { dayStart } = await this.ranges(ctx.tenantId);
    const [open, orders] = await Promise.all([
      this.prisma.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, customerId, status: { in: ['OPEN', 'PARTIAL'] } }, orderBy: { dueDate: 'asc' } }),
      this.prisma.order.findMany({ where: { tenantId: ctx.tenantId, customerId, status: { not: 'CANCELLED' } }, include: { items: true }, orderBy: { createdAt: 'desc' }, take: 3 }),
    ]);
    const openAmount = money(sum(open.map((r) => r.amount.minus(r.receivedAmount))));
    const overdue = open.filter((r) => r.dueDate < dayStart);
    return {
      id: c.id, name: c.tradeName || c.name, legalName: c.name, document: c.document, contactName: c.contactName, phone: c.whatsapp || c.phone,
      address: { street: c.street, number: c.number, district: c.district, city: c.city, state: c.state, zipCode: c.zipCode }, status: c.status,
      creditLimit: c.creditLimit, openAmount, creditAvailable: money(D(c.creditLimit).minus(openAmount)), paymentTermsDays: c.paymentTermsDays,
      overdue: overdue.map((r) => ({ description: r.description, dueDate: r.dueDate, amount: money(r.amount.minus(r.receivedAmount)) })),
      lastOrders: orders.map((o) => ({ id: o.id, number: o.number, createdAt: o.createdAt, total: o.total, status: o.status, items: o.items.map((i) => ({ productId: i.productId, description: i.description, unitCode: i.unitCode, quantity: i.quantity, unitPrice: i.unitPrice })) })),
    };
  }

  /** Catálogo com o preço da tabela do cliente e o estoque livre (depósito padrão). */
  async catalog(ctx: Ctx, q: { q?: string; customerId?: string }) {
    const c = q.customerId ? await this.customerFor(ctx, q.customerId) : null;
    const where: any = { tenantId: ctx.tenantId, active: true };
    if (q.q) where.OR = [{ description: { contains: q.q, mode: 'insensitive' } }, { sku: { equals: q.q, mode: 'insensitive' } }, { brand: { contains: q.q, mode: 'insensitive' } }, { barcodes: { some: { code: q.q } } }];
    return this.prisma.tx(async (tx) => {
      const w = await this.stock.defaultWarehouse(tx, ctx.tenantId);
      const products = await tx.product.findMany({ where, include: { units: { where: { active: true, forSale: true } } }, orderBy: { description: 'asc' }, take: 40 });
      const balances = await tx.stockBalance.findMany({ where: { tenantId: ctx.tenantId, warehouseId: w.id, productId: { in: products.map((p) => p.id) } } });
      const kitAvail = await this.kits.availability(tx, ctx.tenantId, products.filter((p) => p.isKit).map((p) => p.id), w.id);
      const out = [];
      for (const p of products) {
        const b = balances.find((x) => x.productId === p.id);
        const available = p.isKit ? (kitAvail.get(p.id) ?? D(0)) : b ? b.quantity.minus(b.reserved) : D(0);
        const units = [];
        for (const u of p.units) {
          const { unitPrice } = await this.pricing.resolve(tx, ctx.tenantId, p, u, D(u.factor), c?.priceListId);
          units.push({ code: u.code, name: u.name, factor: u.factor, price: unitPrice, available: Math.floor(Number(available.dividedBy(u.factor))) });
        }
        out.push({ id: p.id, sku: p.sku, description: p.description, brand: p.brand, imageUrl: p.imageUrl, baseUnit: p.baseUnit, available, units });
      }
      return out;
    });
  }

  /**
   * Pedido tirado na visita: vai para a Central (canal Vendedor externo), com o endereço do cliente.
   * Venda a prazo respeita bloqueio por atraso e limite de crédito (o vendedor não libera).
   * clientRef (gerado no celular) torna o envio idempotente: reenviar sem sinal não duplica.
   */
  async createOrder(ctx: Ctx, input: { customerId: string; items: { productId: string; unitCode: string; quantity: string }[]; paymentMethod: 'CASH' | 'PIX' | 'DEBIT_CARD' | 'CREDIT_CARD' | 'BANK_TRANSFER' | 'ON_ACCOUNT'; notes?: string; clientRef: string; latitude?: number | null; longitude?: number | null; pickup?: boolean }) {
    const c = await this.customerFor(ctx, input.customerId);
    const existing = await this.prisma.order.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: `field:${input.clientRef}` } } });
    if (existing) return this.orders.get(ctx.tenantId, existing.id);
    if (c.status !== 'ACTIVE') throw new BusinessError('CUSTOMER_BLOCKED', 'Cliente bloqueado ou inativo: fale com o escritório.');
    if (input.paymentMethod === 'ON_ACCOUNT') {
      await assertNotOverdue(this.prisma, ctx.tenantId, c.id, ctx.permissions);
      // Limite de crédito (o mesmo cálculo do PDV), conferido ANTES de lançar: o vendedor não pode liberar.
      if (!ctx.permissions.has('sales.credit.override')) {
        const estimate = await this.estimate(ctx.tenantId, input.items, c.priceListId);
        const open = await this.prisma.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, customerId: c.id, status: { in: ['OPEN', 'PARTIAL'] } } });
        const exposure = sum(open.map((r) => r.amount.minus(r.receivedAmount))).plus(estimate);
        if (exposure.gt(c.creditLimit)) {
          throw new Forbidden(`Limite de crédito excedido (limite ${D(c.creditLimit).toFixed(2)}, ficaria ${exposure.toFixed(2)}). Combine outra forma de pagamento ou peça liberação ao escritório.`, 'CREDIT_LIMIT');
        }
      }
    }
    const hasAddress = !!c.street;
    const order = await this.orders.create(ctx, {
      channel: 'FIELD_SALES', customerId: c.id, customerName: c.tradeName || c.name, deliveryType: input.pickup || !hasAddress ? 'PICKUP' : 'DELIVERY',
      address: hasAddress ? { street: c.street ?? undefined, addressNumber: c.number ?? undefined, district: c.district ?? undefined, city: c.city ?? undefined, state: c.state ?? undefined, zipCode: c.zipCode ?? undefined } : undefined,
      items: input.items, paymentMethod: input.paymentMethod, notes: input.notes, idempotencyKey: `field:${input.clientRef}`, sellerId: ctx.userId,
    });
    await this.prisma.fieldVisit.create({
      data: { tenantId: ctx.tenantId, sellerId: ctx.userId, customerId: c.id, outcome: 'ORDER', orderId: order.id, latitude: input.latitude ?? null, longitude: input.longitude ?? null, clientRef: `order:${input.clientRef}` },
    }).catch((e: any) => { if (e?.code !== 'P2002') throw e; });
    return order;
  }

  /** Total estimado com o preço da tabela do cliente (mesma regra da Central). */
  private async estimate(tenantId: string, items: { productId: string; unitCode: string; quantity: string }[], priceListId?: string | null) {
    return this.prisma.tx(async (tx) => {
      let total = D(0);
      for (const it of items) {
        const p = await tx.product.findFirst({ where: { id: it.productId, tenantId, active: true } });
        const u = p ? await tx.productUnit.findFirst({ where: { tenantId, productId: p.id, code: it.unitCode.toUpperCase(), active: true, forSale: true } }) : null;
        if (!p || !u) continue; // a validação completa acontece ao lançar
        const { unitPrice } = await this.pricing.resolve(tx, tenantId, p, u, D(u.factor).times(it.quantity), priceListId);
        total = total.plus(money(unitPrice.times(it.quantity)));
      }
      return total;
    });
  }

  /** Visita sem pedido (motivo e localização). */
  async visit(ctx: Ctx, input: { customerId: string; reason: string; notes?: string | null; clientRef: string; latitude?: number | null; longitude?: number | null }) {
    await this.customerFor(ctx, input.customerId);
    try {
      return await this.prisma.fieldVisit.create({ data: { tenantId: ctx.tenantId, sellerId: ctx.userId, customerId: input.customerId, outcome: 'NO_ORDER', reason: input.reason, notes: input.notes ?? null, latitude: input.latitude ?? null, longitude: input.longitude ?? null, clientRef: input.clientRef } });
    } catch (e: any) {
      if (e?.code === 'P2002') return this.prisma.fieldVisit.findFirst({ where: { tenantId: ctx.tenantId, clientRef: input.clientRef } });
      throw e;
    }
  }

  /** Resumo do vendedor: mês (vendas x meta), visitas de hoje. */
  async summary(ctx: Ctx, sellerId = ctx.userId) {
    const { month, dayStart, monthStart } = await this.ranges(ctx.tenantId);
    const [orders, goal, visitsToday, visitsMonth] = await Promise.all([
      this.prisma.order.findMany({ where: { tenantId: ctx.tenantId, sellerId, createdAt: { gte: monthStart }, status: { not: 'CANCELLED' } }, select: { total: true, createdAt: true, customerId: true } }),
      this.prisma.sellerGoal.findUnique({ where: { tenantId_sellerId_month: { tenantId: ctx.tenantId, sellerId, month } } }),
      this.prisma.fieldVisit.findMany({ where: { tenantId: ctx.tenantId, sellerId, createdAt: { gte: dayStart } }, select: { outcome: true } }),
      this.prisma.fieldVisit.count({ where: { tenantId: ctx.tenantId, sellerId, createdAt: { gte: monthStart } } }),
    ]);
    const sold = money(sum(orders.map((o) => o.total)));
    const today = orders.filter((o) => o.createdAt >= dayStart);
    return {
      month, sold, orders: orders.length, goal: goal?.amount ?? null, goalPercent: goal && D(goal.amount).gt(0) ? Number(sold.dividedBy(goal.amount).times(100).toFixed(1)) : null,
      today: { orders: today.length, sold: money(sum(today.map((o) => o.total))), visits: visitsToday.length, withOrder: visitsToday.filter((v) => v.outcome === 'ORDER').length },
      visitsMonth, activeCustomers: new Set(orders.map((o) => o.customerId)).size,
    };
  }

  // ---------- Gestor ----------

  async sellers(tenantId: string, ctx: Ctx) {
    const m = await this.prisma.membership.findMany({
      where: { tenantId, active: true, user: { active: true }, role: { permissions: { some: { permissionKey: 'field.sell' } } } },
      include: { user: { select: { id: true, name: true, email: true } }, role: { select: { key: true, name: true } } },
    });
    const out = [];
    for (const x of m) {
      const [s, customers] = await Promise.all([this.summary(ctx, x.user.id), this.prisma.customer.count({ where: { tenantId, sellerId: x.user.id } })]);
      out.push({ id: x.user.id, name: x.user.name, email: x.user.email, role: x.role.name, isSeller: x.role.key === 'seller', customers, ...s });
    }
    return out.sort((a, b) => Number(b.isSeller) - Number(a.isSeller) || Number(D(b.sold).minus(a.sold)));
  }

  private async assertSeller(tenantId: string, sellerId: string) {
    const ok = await this.prisma.membership.findFirst({ where: { tenantId, userId: sellerId, active: true, role: { permissions: { some: { permissionKey: 'field.sell' } } } } });
    if (!ok) throw new BusinessError('SELLER_INVALID', 'Escolha um vendedor da empresa (perfil Vendedor externo).');
  }

  async setGoal(ctx: Ctx, input: { sellerId: string; month: string; amount: string }) {
    await this.assertSeller(ctx.tenantId, input.sellerId);
    await this.prisma.sellerGoal.upsert({
      where: { tenantId_sellerId_month: { tenantId: ctx.tenantId, sellerId: input.sellerId, month: input.month } },
      update: { amount: money(input.amount) }, create: { tenantId: ctx.tenantId, sellerId: input.sellerId, month: input.month, amount: money(input.amount) },
    });
    await this.audit.log(ctx as any, 'field.goal', 'seller_goal', input.sellerId, input);
    return this.summary(ctx, input.sellerId);
  }

  /** Carteira em lote: clientes → vendedor (ou sem vendedor), com dias de visita opcionais. */
  async assign(ctx: Ctx, input: { sellerId: string | null; customerIds: string[]; visitWeekdays?: number[] }) {
    if (input.sellerId) await this.assertSeller(ctx.tenantId, input.sellerId);
    const r = await this.prisma.customer.updateMany({
      where: { tenantId: ctx.tenantId, id: { in: input.customerIds } },
      data: { sellerId: input.sellerId, ...(input.visitWeekdays ? { visitWeekdays: input.visitWeekdays } : {}) },
    });
    await this.audit.log(ctx as any, 'field.assign', 'customer', input.sellerId ?? 'none', { count: r.count, visitWeekdays: input.visitWeekdays });
    return { updated: r.count };
  }

  /** Clientes para montar carteiras (filtro por bairro/cidade/sem vendedor). */
  async customersForAssign(tenantId: string, q: { q?: string; sellerId?: string; unassigned?: boolean }) {
    const where: any = { tenantId, status: { not: 'INACTIVE' } };
    if (q.unassigned) where.sellerId = null;
    else if (q.sellerId) where.sellerId = q.sellerId;
    if (q.q) where.OR = [{ name: { contains: q.q, mode: 'insensitive' } }, { tradeName: { contains: q.q, mode: 'insensitive' } }, { district: { contains: q.q, mode: 'insensitive' } }, { city: { contains: q.q, mode: 'insensitive' } }];
    const rows = await this.prisma.customer.findMany({ where, orderBy: [{ district: 'asc' }, { name: 'asc' }], take: 300, select: { id: true, name: true, tradeName: true, district: true, city: true, sellerId: true, visitWeekdays: true } });
    return rows;
  }

  /** Visitas do dia (ou período) com localização, para o gestor. */
  async visits(ctx: Ctx, q: { sellerId?: string; from?: string; to?: string }) {
    const { dayStart } = await this.ranges(ctx.tenantId);
    const from = q.from ? new Date(q.from) : dayStart;
    const to = q.to ? new Date(q.to) : new Date(dayStart.getTime() + DAY);
    const rows = await this.prisma.fieldVisit.findMany({ where: { tenantId: ctx.tenantId, ...(q.sellerId ? { sellerId: q.sellerId } : {}), createdAt: { gte: from, lt: to } }, orderBy: { createdAt: 'desc' }, take: 500 });
    const [customers, users, orders] = await Promise.all([
      this.prisma.customer.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...new Set(rows.map((r) => r.customerId))] } }, select: { id: true, name: true, tradeName: true, district: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.sellerId))] } }, select: { id: true, name: true } }),
      this.prisma.order.findMany({ where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.orderId).filter(Boolean) as string[] } }, select: { id: true, number: true, total: true } }),
    ]);
    return rows.map((r) => ({
      id: r.id, createdAt: r.createdAt, outcome: r.outcome, reason: r.reason, notes: r.notes, latitude: r.latitude, longitude: r.longitude,
      seller: users.find((u) => u.id === r.sellerId)?.name ?? '—', customer: (() => { const c = customers.find((x) => x.id === r.customerId); return c ? { name: c.tradeName || c.name, district: c.district } : null; })(),
      order: orders.find((o) => o.id === r.orderId) ?? null,
    }));
  }
}

const geo = { latitude: z.number().min(-90).max(90).nullish(), longitude: z.number().min(-180).max(180).nullish() };
const orderSchema = z.object({
  customerId: z.string().max(64),
  items: z.array(z.object({ productId: z.string().max(64), unitCode: z.string().max(10), quantity: zPositiveDecimal })).min(1).max(200),
  paymentMethod: z.enum(['CASH', 'PIX', 'DEBIT_CARD', 'CREDIT_CARD', 'BANK_TRANSFER', 'ON_ACCOUNT']),
  notes: z.string().max(300).optional(),
  clientRef: z.string().min(8).max(80),
  pickup: z.boolean().optional(),
  ...geo,
});
const visitSchema = z.object({ customerId: z.string().max(64), reason: z.string().trim().min(3).max(120), notes: z.string().trim().max(300).nullish(), clientRef: z.string().min(8).max(80), ...geo });
const goalSchema = z.object({ sellerId: z.string().max(64), month: z.string().regex(/^\d{4}-\d{2}$/), amount: z.string().regex(/^\d+(\.\d{1,2})?$/) });
const assignSchema = z.object({ sellerId: z.string().max(64).nullable(), customerIds: z.array(z.string().max(64)).min(1).max(500), visitWeekdays: z.array(z.number().int().min(0).max(6)).max(7).optional() });

@ApiTags('Vendedor externo')
@Controller('field')
export class FieldSalesController {
  constructor(private readonly field: FieldSalesService) {}

  // Vendedor
  @Get('portfolio')
  @Perms('field.sell')
  portfolio(@Ctx() ctx: RequestContext, @Query('q') q?: string) {
    return this.field.portfolio(ctx, { q });
  }

  @Get('customers/:id')
  @Perms('field.sell')
  customer(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.field.customer(ctx, id);
  }

  @Get('catalog')
  @Perms('field.sell')
  catalog(@Ctx() ctx: RequestContext, @Query('q') q?: string, @Query('customerId') customerId?: string) {
    return this.field.catalog(ctx, { q, customerId });
  }

  @Post('orders')
  @Perms('field.sell')
  @Feature('field_sales')
  @ZBody(orderSchema)
  order(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof orderSchema>) {
    return this.field.createOrder(ctx, body);
  }

  @Post('visits')
  @Perms('field.sell')
  @Feature('field_sales')
  @ZBody(visitSchema)
  visit(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof visitSchema>) {
    return this.field.visit(ctx, body);
  }

  @Get('me')
  @Perms('field.sell')
  me(@Ctx() ctx: RequestContext) {
    return this.field.summary(ctx);
  }

  // Gestor
  @Get('sellers')
  @Perms('field.manage')
  sellers(@Ctx() ctx: RequestContext) {
    return this.field.sellers(ctx.tenantId, ctx);
  }

  @Put('goals')
  @Perms('field.manage')
  @Feature('field_sales')
  @ZBody(goalSchema)
  goal(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof goalSchema>) {
    return this.field.setGoal(ctx, body);
  }

  @Post('assign')
  @HttpCode(200)
  @Perms('field.manage')
  @Feature('field_sales')
  @ZBody(assignSchema)
  assign(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof assignSchema>) {
    return this.field.assign(ctx, body);
  }

  @Get('assign/customers')
  @Perms('field.manage')
  assignable(@Ctx() ctx: RequestContext, @Query('q') q?: string, @Query('sellerId') sellerId?: string, @Query('unassigned') unassigned?: string) {
    return this.field.customersForAssign(ctx.tenantId, { q, sellerId, unassigned: unassigned === 'true' });
  }

  @Get('visits')
  @Perms('field.manage')
  visits(@Ctx() ctx: RequestContext, @Query('sellerId') sellerId?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.field.visits(ctx, { sellerId, from, to });
  }
}
