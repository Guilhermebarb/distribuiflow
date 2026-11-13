import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { OrderChannel, OrderStatus, Prisma } from '@prisma/client';
import { toBaseQuantity } from '@distribuiflow/shared';
import { AuditService, SequenceService } from '../../common/audit.service';
import { onlyDigits } from '../../common/br';
import { RequestContext } from '../../common/context';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { assertNotOverdue } from '../finance/collection';
import { PricingService } from '../catalog/pricing.service';
import { SalesService } from '../sales/sales.service';
import { StockService } from '../stock/stock.service';
import { KitsService } from '../catalog/promotions';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

export const CHANNEL_LABELS: Record<OrderChannel, string> = {
  WHATSAPP: 'WhatsApp', PHONE: 'Telefone', COUNTER: 'Balcão', ONLINE_LINK: 'Link de pedidos', IFOOD: 'iFood',
  ZE_DELIVERY: 'Zé Delivery', RAPPI: 'Rappi', AIQFOME: 'Aiqfome', FIELD_SALES: 'Vendedor externo', OTHER: 'Outro',
};
/** Canais cujo pagamento é feito no próprio app: a venda gera um valor a receber do intermediário. */
const APP_CHANNELS: OrderChannel[] = ['IFOOD', 'ZE_DELIVERY', 'RAPPI', 'AIQFOME'];

export interface OrderInput {
  channel: OrderChannel;
  externalRef?: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  deliveryType: 'DELIVERY' | 'PICKUP';
  address?: { street?: string; addressNumber?: string; complement?: string; district?: string; city?: string; state?: string; zipCode?: string; reference?: string };
  /** unitPrice só é aceito em integrações (opts.trustedPrices): o preço cobrado no app de delivery. */
  items: { productId: string; unitCode: string; quantity: string; unitPrice?: string }[];
  deliveryFee?: string;
  discount?: string;
  paymentMethod: 'CASH' | 'PIX' | 'DEBIT_CARD' | 'CREDIT_CARD' | 'BANK_TRANSFER' | 'ON_ACCOUNT' | 'PAID_IN_APP';
  changeFor?: string;
  notes?: string;
  idempotencyKey?: string;
  /** Vendedor externo que tirou o pedido (definido pelo servidor, nunca pelo cliente). */
  sellerId?: string;
}

/** Transições permitidas (a entrega e o cancelamento têm endpoints próprios). */
const NEXT: Partial<Record<OrderStatus, OrderStatus[]>> = {
  NEW: ['CONFIRMED'],
  CONFIRMED: ['PREPARING', 'OUT_FOR_DELIVERY'],
  PREPARING: ['OUT_FOR_DELIVERY'],
};

/**
 * Central de pedidos multicanal.
 *  NEW → CONFIRMED (reserva estoque) → PREPARING → OUT_FOR_DELIVERY → DELIVERED (vira venda) | CANCELLED (libera reserva)
 * O pedido não movimenta estoque nem financeiro: só a venda gerada na entrega movimenta.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly stock: StockService,
    private readonly sales: SalesService,
    private readonly audit: AuditService,
    private readonly seq: SequenceService,
    private readonly kits: KitsService,
  ) {}

  private async event(tx: Tx, tenantId: string, orderId: string, status: string, userId?: string | null, note?: string) {
    await tx.orderEvent.create({ data: { tenantId, orderId, status, userId: userId ?? null, note } });
  }

  /** Monta itens com preço resolvido no servidor. Lança erro para produto/embalagem inválida. */
  private async buildItems(tx: Tx, tenantId: string, items: OrderInput['items'], priceListId?: string | null, trustedPrices = false) {
    if (!items.length) throw new BusinessError('EMPTY_ORDER', 'Pedido sem itens');
    const out = [];
    for (const it of items) {
      const product = await tx.product.findFirst({ where: { id: it.productId, tenantId, active: true } });
      if (!product) throw new NotFound('Produto');
      const unit = await tx.productUnit.findFirst({ where: { tenantId, productId: product.id, code: it.unitCode.toUpperCase(), active: true, forSale: true } });
      if (!unit) throw new BusinessError('INVALID_UNIT', `Embalagem ${it.unitCode} indisponível para "${product.description}"`);
      let base: string;
      try { base = toBaseQuantity(it.quantity, unit.factor.toString()); } catch (e: any) { throw new BusinessError('CONVERSION', e.message); }
      if (D(base).lte(0)) throw new BusinessError('INVALID_QTY', 'Quantidade deve ser maior que zero');
      const unitPrice = trustedPrices && it.unitPrice !== undefined ? money(it.unitPrice) : (await this.pricing.resolve(tx, tenantId, product, unit, D(base), priceListId)).unitPrice;
      out.push({
        tenantId, productId: product.id, description: product.description, unitCode: unit.code, factor: unit.factor,
        quantity: D(it.quantity), baseQuantity: D(base), unitPrice, total: money(unitPrice.times(it.quantity)),
      });
    }
    return out;
  }

  async create(ctx: Ctx | { tenantId: string; userId: null; ip?: string; permissions: Set<string> }, input: OrderInput, opts: { confirm?: boolean; minItemsTotal?: string; trustedPrices?: boolean } = {}) {
    const tenantId = ctx.tenantId;
    if (input.idempotencyKey) {
      const ex = await this.prisma.order.findUnique({ where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: input.idempotencyKey } } });
      if (ex) return this.get(tenantId, ex.id);
    }
    const id = await this.prisma.tx(async (tx) => {
      if (input.externalRef) {
        const dup = await tx.order.findUnique({ where: { tenantId_channel_externalRef: { tenantId, channel: input.channel, externalRef: input.externalRef } } });
        if (dup) throw new BusinessError('ORDER_DUPLICATE', `Pedido ${input.externalRef} do canal ${CHANNEL_LABELS[input.channel]} já foi lançado (#${dup.number})`);
      }
      const customer = input.customerId ? await tx.customer.findFirst({ where: { id: input.customerId, tenantId } }) : null;
      if (input.customerId && !customer) throw new NotFound('Cliente');
      if (input.paymentMethod === 'ON_ACCOUNT') {
        if (!customer) throw new BusinessError('CUSTOMER_REQUIRED', 'Pedido a prazo exige cliente cadastrado');
        if (customer.status !== 'ACTIVE') throw new BusinessError('CUSTOMER_BLOCKED', 'Cliente bloqueado ou inativo para vendas a prazo');
        await assertNotOverdue(tx, tenantId, customer.id, ctx.permissions);
      }
      if (input.paymentMethod === 'PAID_IN_APP' && !APP_CHANNELS.includes(input.channel)) {
        throw new BusinessError('PAYMENT_CHANNEL', '"Pago no aplicativo" só se aplica a pedidos de apps de delivery');
      }
      if (input.deliveryType === 'DELIVERY' && !input.address?.street) throw new BusinessError('ADDRESS_REQUIRED', 'Informe o endereço de entrega');
      const items = await this.buildItems(tx, tenantId, input.items, customer?.priceListId, !!opts.trustedPrices);
      const itemsTotal = sum(items.map((i) => i.total));
      if (opts.minItemsTotal && itemsTotal.lt(opts.minItemsTotal)) {
        throw new BusinessError('MIN_ORDER', `Pedido mínimo de R$ ${D(opts.minItemsTotal).toFixed(2).replace('.', ',')}`);
      }
      const deliveryFee = input.deliveryType === 'DELIVERY' ? money(input.deliveryFee ?? 0) : D(0);
      const discount = money(input.discount ?? 0);
      if (deliveryFee.isNegative() || discount.isNegative() || discount.gt(itemsTotal)) throw new BusinessError('INVALID_AMOUNT', 'Taxa ou desconto inválido');
      const total = itemsTotal.minus(discount).plus(deliveryFee);
      if (discount.gt(0) && itemsTotal.gt(0)) {
        const settings = await tx.companySettings.findUniqueOrThrow({ where: { tenantId } });
        const pct = discount.dividedBy(itemsTotal).times(100);
        if (pct.gt(settings.maxDiscountPercent) && !ctx.permissions.has('sales.discount.override')) {
          throw new Forbidden(`Desconto de ${pct.toFixed(2)}% excede o limite de ${settings.maxDiscountPercent}% — requer autorização`, 'DISCOUNT_NOT_AUTHORIZED');
        }
      }
      if (input.changeFor && D(input.changeFor).lt(total)) throw new BusinessError('CHANGE_FOR', 'Valor para troco menor que o total do pedido');
      const number = await this.seq.next(tx, tenantId, 'order');
      const a = input.address ?? {};
      const order = await tx.order.create({
        data: {
          tenantId, number, channel: input.channel, externalRef: input.externalRef || null, customerId: customer?.id,
          customerName: customer?.name ?? input.customerName, customerPhone: input.customerPhone ? onlyDigits(input.customerPhone) : customer?.whatsapp ? onlyDigits(customer.whatsapp) : customer?.phone ? onlyDigits(customer.phone) : null,
          deliveryType: input.deliveryType, street: a.street, addressNumber: a.addressNumber, complement: a.complement, district: a.district, city: a.city, state: a.state, zipCode: a.zipCode ? onlyDigits(a.zipCode) : null, reference: a.reference,
          itemsTotal, deliveryFee, discount, total, paymentMethod: input.paymentMethod, changeFor: input.changeFor ? money(input.changeFor) : null,
          notes: input.notes, idempotencyKey: input.idempotencyKey, createdById: ctx.userId ?? null, sellerId: input.sellerId ?? null, trackingToken: randomBytes(12).toString('base64url'), items: { create: items },
        },
      });
      await this.event(tx, tenantId, order.id, 'NEW', ctx.userId, `Pedido recebido via ${CHANNEL_LABELS[input.channel]}`);
      if (opts.confirm) await this.confirmTx(tx, ctx as Ctx, order.id);
      await this.audit.log(ctx as any, 'order.create', 'order', order.id, { number, channel: input.channel, total: total.toString() }, tx);
      return order.id;
    });
    return this.get(tenantId, id);
  }

  async get(tenantId: string, id: string) {
    const o = await this.prisma.order.findFirst({ where: { id, tenantId }, include: { items: true, events: { orderBy: { createdAt: 'asc' } } } });
    if (!o) throw new NotFound('Pedido');
    const users = await this.prisma.user.findMany({ where: { id: { in: o.events.map((e) => e.userId).filter(Boolean) as string[] } }, select: { id: true, name: true } });
    const um = new Map(users.map((u) => [u.id, u.name]));
    const balances = await this.prisma.stockBalance.findMany({ where: { tenantId, productId: { in: o.items.map((i) => i.productId) } } });
    const bm = new Map(balances.map((b) => [b.productId, b]));
    return {
      ...o,
      channelLabel: CHANNEL_LABELS[o.channel],
      events: o.events.map((e) => ({ ...e, userName: e.userId ? um.get(e.userId) ?? null : null })),
      items: o.items.map((i) => ({ ...i, stock: bm.get(i.productId)?.quantity.toString() ?? '0', reserved: bm.get(i.productId)?.reserved.toString() ?? '0' })),
    };
  }

  async list(tenantId: string, q: { status?: string; channel?: string; from?: Date; to?: Date; q?: string; board?: boolean }) {
    const startOfToday = new Date(new Date().setHours(0, 0, 0, 0));
    const where: Prisma.OrderWhereInput = {
      tenantId,
      ...(q.board ? { OR: [{ status: { in: ['NEW', 'CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY'] } }, { updatedAt: { gte: startOfToday } }] } : {}),
      ...(q.status ? { status: { in: q.status.split(',') as OrderStatus[] } } : {}),
      ...(q.channel ? { channel: q.channel as OrderChannel } : {}),
      ...(q.from || q.to ? { createdAt: { gte: q.from, lte: q.to } } : {}),
      ...(q.q ? { OR: [{ customerName: { contains: q.q, mode: 'insensitive' } }, { customerPhone: { contains: onlyDigits(q.q) || q.q } }, { externalRef: { contains: q.q } }] } : {}),
    };
    const rows = await this.prisma.order.findMany({ where, include: { items: { select: { description: true, quantity: true, unitCode: true } } }, orderBy: { createdAt: 'desc' }, take: 300 });
    return rows.map((o) => ({ ...o, channelLabel: CHANNEL_LABELS[o.channel] }));
  }

  async summary(tenantId: string) {
    const grouped = await this.prisma.order.groupBy({ by: ['status'], where: { tenantId, status: { in: ['NEW', 'CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY'] } }, _count: true });
    const last = await this.prisma.order.findFirst({ where: { tenantId, status: 'NEW' }, orderBy: { createdAt: 'desc' }, select: { id: true, number: true, createdAt: true } });
    return { counts: Object.fromEntries(grouped.map((g) => [g.status, g._count])), lastNew: last };
  }

  private async lock(tx: Tx, tenantId: string, id: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM orders WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
    if (!rows.length) throw new NotFound('Pedido');
    return tx.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
  }

  /** Reserva o estoque dos itens. Falta de estoque disponível impede a confirmação. */
  private async confirmTx(tx: Tx, ctx: Ctx, id: string) {
    const o = await this.lock(tx, ctx.tenantId, id);
    if (o.status !== 'NEW') throw new BusinessError('INVALID_TRANSITION', 'Somente pedidos novos podem ser confirmados');
    await this.reserve(tx, ctx.tenantId, o.id, o.items);
    await tx.order.update({ where: { id }, data: { status: 'CONFIRMED', confirmedAt: new Date() } });
    await this.event(tx, ctx.tenantId, id, 'CONFIRMED', ctx.userId, 'Estoque reservado');
  }

  /** Reserva o estoque disponível dos itens (bloqueando os saldos). Falta de estoque lança erro. */
  private async reserve(tx: Tx, tenantId: string, orderId: string, items: { productId: string; description: string; baseQuantity: Prisma.Decimal }[]) {
    const w = await this.stock.defaultWarehouse(tx, tenantId);
    // Combos reservam os componentes.
    items = (await this.kits.expand(tx, tenantId, items)).map((e) => ({ productId: e.productId, description: e.description, baseQuantity: e.baseQuantity as Prisma.Decimal }));
    await this.stock.lockBalances(tx, tenantId, w.id, items.map((i) => i.productId));
    const need = new Map<string, Prisma.Decimal>();
    for (const i of items) need.set(i.productId, (need.get(i.productId) ?? D(0)).plus(i.baseQuantity));
    for (const [productId, qty] of need) {
      const b = await tx.stockBalance.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId: w.id, productId } } });
      const available = b.quantity.minus(b.reserved);
      if (available.lt(qty)) {
        const name = items.find((i) => i.productId === productId)!.description;
        throw new BusinessError('INSUFFICIENT_STOCK', `Estoque disponível insuficiente para "${name}": disponível ${available.toString()}, pedido ${qty.toString()}`, { productId, available: available.toString() });
      }
      await tx.stockBalance.update({ where: { id: b.id }, data: { reserved: b.reserved.plus(qty) } });
      await tx.stockReservation.create({ data: { tenantId, warehouseId: w.id, productId, quantity: qty, originType: 'ORDER', originId: orderId } });
    }
  }

  /**
   * Edição de pedido ainda não despachado (Novo, Confirmado ou Em preparo).
   *  - Itens que permanecem mantêm o preço combinado; itens novos entram pelo preço atual.
   *  - Pedido com estoque reservado: a reserva é refeita (falta de estoque impede salvar).
   *  - Totais e limite de desconto recalculados; mudanças registradas no histórico e na auditoria.
   */
  async update(ctx: Ctx, id: string, input: { items?: OrderInput['items']; deliveryFee?: string; discount?: string; notes?: string | null; paymentMethod?: OrderInput['paymentMethod']; changeFor?: string | null; reason: string }) {
    await this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, ctx.tenantId, id);
      if (!['NEW', 'CONFIRMED', 'PREPARING'].includes(o.status)) {
        throw new BusinessError('ORDER_NOT_EDITABLE', o.status === 'OUT_FOR_DELIVERY' ? 'Pedido já saiu para entrega: não pode mais ser editado (cancele, se necessário)' : 'Pedido finalizado não pode ser editado');
      }
      const customer = o.customerId ? await tx.customer.findFirst({ where: { id: o.customerId, tenantId: ctx.tenantId } }) : null;
      let items: any[] = o.items.map(({ id: _id, orderId: _o, ...rest }) => rest);
      if (input.items) {
        const rebuilt = await this.buildItems(tx, ctx.tenantId, input.items, customer?.priceListId);
        items = rebuilt.map((n) => {
          const kept = o.items.find((x) => x.productId === n.productId && x.unitCode === n.unitCode);
          return kept ? { ...n, unitPrice: kept.unitPrice, total: money(kept.unitPrice.times(n.quantity)) } : n;
        });
      }
      const itemsTotal = sum(items.map((i) => i.total));
      const deliveryFee = o.deliveryType === 'DELIVERY' ? money(input.deliveryFee ?? o.deliveryFee) : D(0);
      const discount = money(input.discount ?? o.discount);
      if (deliveryFee.isNegative() || discount.isNegative() || discount.gt(itemsTotal)) throw new BusinessError('INVALID_AMOUNT', 'Taxa ou desconto inválido');
      if (discount.gt(0) && itemsTotal.gt(0) && !discount.equals(o.discount)) {
        const settings = await tx.companySettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
        const pct = discount.dividedBy(itemsTotal).times(100);
        if (pct.gt(settings.maxDiscountPercent) && !ctx.permissions.has('sales.discount.override')) {
          throw new Forbidden(`Desconto de ${pct.toFixed(2)}% excede o limite de ${settings.maxDiscountPercent}% — requer autorização`, 'DISCOUNT_NOT_AUTHORIZED');
        }
      }
      const total = itemsTotal.minus(discount).plus(deliveryFee);
      const paymentMethod = input.paymentMethod ?? o.paymentMethod;
      if (paymentMethod === 'ON_ACCOUNT' && !customer) throw new BusinessError('CUSTOMER_REQUIRED', 'Pedido a prazo exige cliente cadastrado');
      if (paymentMethod === 'PAID_IN_APP' && !APP_CHANNELS.includes(o.channel)) throw new BusinessError('PAYMENT_CHANNEL', 'Pago no aplicativo só se aplica a pedidos de apps de delivery');
      const changeFor = input.changeFor === undefined ? o.changeFor : input.changeFor ? money(input.changeFor) : null;
      if (changeFor && changeFor.lt(total)) throw new BusinessError('CHANGE_FOR', 'Valor para troco menor que o total do pedido');

      const reserved = o.status !== 'NEW';
      if (reserved && input.items) await this.releaseReservations(tx, ctx.tenantId, id, 'RELEASED');
      if (input.items) {
        await tx.orderItem.deleteMany({ where: { orderId: id } });
        await tx.orderItem.createMany({ data: items.map((i) => ({ ...i, orderId: id })) });
        if (reserved) await this.reserve(tx, ctx.tenantId, id, items);
      }
      await tx.order.update({ where: { id }, data: { itemsTotal, deliveryFee, discount, total, paymentMethod, changeFor, ...(input.notes !== undefined ? { notes: input.notes } : {}) } });

      const fmt = (v: any) => `R$ ${D(v).toFixed(2).replace('.', ',')}`;
      const changes: string[] = [];
      if (input.items) {
        const desc = (list: any[]) => list.map((i) => `${D(i.quantity).toString()} ${i.unitCode} ${i.description}`).join(', ');
        const before = desc(o.items);
        const after = desc(items);
        if (before !== after) changes.push(`Itens: ${before} → ${after}`);
      }
      if (!total.equals(o.total)) changes.push(`Total: ${fmt(o.total)} → ${fmt(total)}`);
      if (paymentMethod !== o.paymentMethod) changes.push(`Pagamento: ${o.paymentMethod} → ${paymentMethod}`);
      await this.event(tx, ctx.tenantId, id, 'EDITED', ctx.userId, `${input.reason}${changes.length ? ` — ${changes.join('; ')}` : ''}`.slice(0, 1000));
      await this.audit.log(ctx, 'order.edit', 'order', id, { reason: input.reason, before: { total: o.total.toString(), items: o.items.length }, after: { total: total.toString(), items: items.length } }, tx);
    });
    return this.get(ctx.tenantId, id);
  }

  private async releaseReservations(tx: Tx, tenantId: string, orderId: string, status: 'RELEASED' | 'CONSUMED') {
    const res = await tx.stockReservation.findMany({ where: { tenantId, originType: 'ORDER', originId: orderId, status: 'ACTIVE' } });
    for (const r of res) {
      await tx.$executeRaw`UPDATE stock_balances SET "reserved" = GREATEST("reserved" - ${r.quantity}, 0) WHERE "warehouseId" = ${r.warehouseId} AND "productId" = ${r.productId} AND "tenantId" = ${tenantId}`;
      await tx.stockReservation.update({ where: { id: r.id }, data: { status } });
    }
  }

  async advance(ctx: Ctx, id: string, status: OrderStatus, note?: string) {
    await this.prisma.tx(async (tx) => {
      if (status === 'CONFIRMED') return this.confirmTx(tx, ctx, id);
      const o = await this.lock(tx, ctx.tenantId, id);
      if (!NEXT[o.status]?.includes(status)) throw new BusinessError('INVALID_TRANSITION', `Não é possível mudar de ${o.status} para ${status}`);
      if (status === 'OUT_FOR_DELIVERY' && o.deliveryType === 'PICKUP') throw new BusinessError('PICKUP_ORDER', 'Pedido de retirada não sai para entrega: finalize na entrega ao cliente');
      await tx.order.update({ where: { id }, data: { status } });
      await this.event(tx, ctx.tenantId, id, status, ctx.userId, note);
    });
    await this.audit.log(ctx, `order.${status.toLowerCase()}`, 'order', id);
    return this.get(ctx.tenantId, id);
  }

  /** Entrega não realizada: o pedido volta para a fila (Confirmado), mantendo a reserva de estoque. */
  async returnToQueue(ctx: Ctx, id: string, note: string) {
    await this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, ctx.tenantId, id);
      if (o.status !== 'OUT_FOR_DELIVERY') throw new BusinessError('INVALID_TRANSITION', 'Só pedidos que saíram para entrega podem voltar para a fila');
      await tx.order.update({ where: { id }, data: { status: 'CONFIRMED' } });
      await this.event(tx, ctx.tenantId, id, 'CONFIRMED', ctx.userId, note);
    });
    await this.audit.log(ctx, 'order.requeue', 'order', id, { note });
    return this.get(ctx.tenantId, id);
  }

  async cancel(ctx: Ctx, id: string, reason: string) {
    await this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, ctx.tenantId, id);
      if (o.status === 'DELIVERED') throw new BusinessError('ORDER_DELIVERED', 'Pedido entregue já virou venda: cancele ou devolva pela tela de Vendas');
      if (o.status === 'CANCELLED') throw new BusinessError('ALREADY_CANCELLED', 'Pedido já cancelado');
      await this.releaseReservations(tx, ctx.tenantId, id, 'RELEASED');
      await tx.order.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason, cancelledAt: new Date() } });
      await this.event(tx, ctx.tenantId, id, 'CANCELLED', ctx.userId, reason);
      await this.audit.log(ctx, 'order.cancel', 'order', id, { reason }, tx);
    });
    return this.get(ctx.tenantId, id);
  }

  /**
   * Entrega: o pedido vira venda (mesmas regras do PDV: caixa aberto, preço, estoque, pagamentos).
   * A reserva é liberada e consumida pela baixa da venda na mesma transação.
   */
  async deliver(ctx: Ctx, id: string, input: { payments: any[]; onAccount?: { installments: number; firstDueDays: number; intervalDays: number }; containerReturns?: { containerTypeId: string; quantity: string }[] }) {
    if (!ctx.permissions.has('sales.create')) throw new Forbidden('Finalizar pedido gera uma venda: requer a permissão "Registrar vendas no PDV"');
    const existing = await this.prisma.order.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!existing) throw new NotFound('Pedido');
    if (existing.status === 'DELIVERED' && existing.saleId) return this.get(ctx.tenantId, id); // idempotente
    await this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, ctx.tenantId, id);
      if (!['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY'].includes(o.status)) throw new BusinessError('INVALID_TRANSITION', 'Confirme o pedido antes de finalizar');
      await this.releaseReservations(tx, ctx.tenantId, id, 'CONSUMED');
      const appPaid = o.paymentMethod === 'PAID_IN_APP';
      const saleId = await this.sales.checkoutInTx(
        tx, ctx,
        {
          idempotencyKey: `order:${o.id}`,
          customerId: o.customerId ?? undefined,
          items: o.items.map((i) => ({ productId: i.productId, unitCode: i.unitCode, quantity: i.quantity.toString() })),
          saleDiscount: o.discount.gt(0) ? o.discount.toString() : undefined,
          discountReason: o.discount.gt(0) ? `Desconto do pedido #${o.number}` : undefined,
          deliveryFee: o.deliveryFee.toString(),
          payments: appPaid ? [] : input.payments,
          onAccount: appPaid ? { installments: 1, firstDueDays: 30, intervalDays: 30 } : input.onAccount,
          containerReturns: input.containerReturns,
          notes: `Pedido #${o.number} (${CHANNEL_LABELS[o.channel]}${o.externalRef ? ` ${o.externalRef}` : ''})`,
        },
        { orderId: o.id, discountPreAuthorized: true, unitPrices: o.items.map((i) => i.unitPrice.toString()), intermediaryCredit: appPaid ? `Repasse ${CHANNEL_LABELS[o.channel]} — pedido ${o.externalRef ?? '#' + o.number}` : undefined },
      );
      // A venda honra os preços combinados no pedido; o total precisa bater (invariante).
      const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId } });
      if (!sale.total.equals(o.total)) throw new BusinessError('ORDER_TOTAL_MISMATCH', `Total da venda (${sale.total.toFixed(2)}) difere do pedido (${o.total.toFixed(2)})`);
      await tx.order.update({ where: { id }, data: { status: 'DELIVERED', deliveredAt: new Date(), saleId } });
      await this.event(tx, ctx.tenantId, id, 'DELIVERED', ctx.userId, `Venda #${sale.number} gerada`);
      await this.audit.log(ctx, 'order.deliver', 'order', id, { saleId }, tx);
    });
    return this.get(ctx.tenantId, id);
  }

  /** Cliente pelo telefone + último endereço e último pedido (para "repetir pedido"). */
  async byPhone(tenantId: string, phone: string) {
    const digits = onlyDigits(phone);
    if (digits.length < 8) throw new BusinessError('INVALID_PHONE', 'Telefone inválido');
    const tail = digits.slice(-8);
    const customers = await this.prisma.customer.findMany({
      where: { tenantId, OR: [{ phone: { contains: tail.slice(0, 4) } }, { whatsapp: { contains: tail.slice(0, 4) } }] },
      select: { id: true, name: true, phone: true, whatsapp: true, status: true, street: true, number: true, district: true, city: true, state: true, zipCode: true, priceListId: true, creditLimit: true },
      take: 50,
    });
    const customer = customers.find((c) => [c.phone, c.whatsapp].some((p) => p && onlyDigits(p).endsWith(tail))) ?? null;
    const lastOrder = await this.prisma.order.findFirst({
      where: { tenantId, OR: [{ customerPhone: { endsWith: tail } }, ...(customer ? [{ customerId: customer.id }] : [])] },
      orderBy: { createdAt: 'desc' },
      include: { items: true },
    });
    return { customer, lastOrder };
  }
}
