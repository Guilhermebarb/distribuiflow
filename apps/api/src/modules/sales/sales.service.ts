import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toBaseQuantity } from '@distribuiflow/shared';
import { AuditService, SequenceService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { D, Dec, money, sum, unitCost as roundCost, ZERO } from '../../common/money';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { assertNotOverdue } from '../finance/collection';
import { KitsService } from '../catalog/promotions';
import { LoyaltyService } from '../finance/loyalty';
import { ContainerReturn, ContainersService } from '../returnables/containers';
import { PricingService } from '../catalog/pricing.service';
import { CashService } from '../cash/cash.service';
import { FinanceService } from '../finance/finance.service';
import { StockService } from '../stock/stock.service';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

export interface CheckoutInput {
  idempotencyKey: string;
  customerId?: string;
  items: { productId: string; unitCode: string; quantity: string; discount?: string }[];
  saleDiscount?: string;
  /** Cashback do cliente usado como desconto da venda. */
  cashbackAmount?: string;
  /** Vasilhames vazios entregues pelo cliente (ausente = troca completa). */
  /** Venda feita no PDV sem internet, registrada depois (preços mostrados ao cliente, hora real da venda). */
  offline?: { at: string; ref: string; unitPrices: string[] };
  /** Fechamento de comanda: os itens vêm da comanda (os do pedido são ignorados). */
  tabId?: string;
  /** Cobrar a taxa de serviço da comanda (o cliente pode recusar). */
  withServiceFee?: boolean;
  containerReturns?: ContainerReturn[];
  discountReason?: string;
  payments: {
    method: 'CASH' | 'PIX' | 'DEBIT_CARD' | 'CREDIT_CARD' | 'BANK_TRANSFER';
    amount: string;
    cashReceived?: string;
    pixChargeId?: string;
    /** Cobrança já aprovada na maquininha integrada (Mercado Pago Point). */
    cardChargeId?: string;
    cardBrand?: string;
    cardInstallments?: number;
    authorizationCode?: string;
  }[];
  onAccount?: { installments: number; firstDueDays: number; intervalDays: number };
  notes?: string;
  deliveryFee?: string;
}

/** Opções internas (não expostas na API pública do PDV) usadas pela central de pedidos. */
export interface CheckoutOptions {
  orderId?: string;
  /** Saldo a receber de um intermediário (ex.: repasse do iFood) — dispensa cliente e limite de crédito. */
  intermediaryCredit?: string;
  /** Preços unitários já combinados (por índice do item) — honra o preço do pedido. */
  unitPrices?: string[];
  /** Desconto já validado/autorizado na criação do pedido. */
  discountPreAuthorized?: boolean;
}

export interface ReturnInput {
  idempotencyKey?: string;
  reason: string;
  refundMethod: 'CASH' | 'REDUCE_RECEIVABLE' | 'ORIGINAL_METHOD';
  items: { saleItemId: string; baseQuantity: string }[];
}

/**
 * Máquina de estados da venda — dimensões independentes:
 *  status (COMPLETED/CANCELLED) · paymentStatus (PENDING/PARTIAL/PAID/REFUNDED)
 *  fulfillmentStatus (DELIVERED/PARTIALLY_RETURNED/RETURNED) · fiscalStatus (NOT_REQUESTED/…/AUTHORIZED)
 * Registros finalizados nunca são excluídos: cancelamento e devolução geram lançamentos inversos.
 */
@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
    private readonly cash: CashService,
    private readonly finance: FinanceService,
    private readonly pricing: PricingService,
    private readonly audit: AuditService,
    private readonly seq: SequenceService,
    private readonly kits: KitsService,
    private readonly loyalty: LoyaltyService,
    private readonly containers: ContainersService,
  ) {}

  private paymentStatus(total: Dec, paid: Dec) {
    return paid.gte(total) ? 'PAID' : paid.gt(0) ? 'PARTIAL' : 'PENDING';
  }

  /** Cotação sem persistir: preços resolvidos no servidor (tabela do cliente, atacado, embalagem). */
  async quote(ctx: Ctx, input: { customerId?: string; items: { productId: string; unitCode: string; quantity: string }[] }) {
    const tenantId = ctx.tenantId;
    const customer = input.customerId ? await this.prisma.customer.findFirst({ where: { id: input.customerId, tenantId } }) : null;
    const lines = [];
    for (const it of input.items) {
      const product = await this.prisma.product.findFirst({ where: { id: it.productId, tenantId, active: true } });
      if (!product) throw new NotFound('Produto');
      const unit = await this.prisma.productUnit.findFirst({ where: { tenantId, productId: product.id, code: it.unitCode.toUpperCase(), active: true, forSale: true } });
      if (!unit) throw new BusinessError('INVALID_UNIT', `Embalagem ${it.unitCode} indisponível`);
      let base: string;
      try { base = toBaseQuantity(it.quantity, unit.factor.toString()); } catch (e: any) { throw new BusinessError('CONVERSION', e.message); }
      const { unitPrice, source } = await this.pricing.resolve(this.prisma as unknown as Tx, tenantId, product, unit, D(base), customer?.priceListId);
      lines.push({ productId: product.id, unitCode: unit.code, baseQuantity: base, unitPrice: unitPrice.toString(), gross: money(unitPrice.times(it.quantity)).toString(), priceSource: source });
    }
    const settings = await this.prisma.companySettings.findUnique({ where: { tenantId } });
    return { lines, subtotal: sum(lines.map((l) => l.gross)).toString(), maxDiscountPercent: settings?.maxDiscountPercent.toString() ?? '0', canOverrideDiscount: ctx.permissions.has('sales.discount.override') };
  }

  async checkout(ctx: Ctx, input: CheckoutInput) {
    const existing = await this.prisma.sale.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: input.idempotencyKey } } });
    if (existing) return this.get(ctx, existing.id);
    try {
      const saleId = await this.prisma.tx((tx) => this.checkoutInTx(tx, ctx, input));
      return this.get(ctx, saleId);
    } catch (e: any) {
      // Mesma chave enviada ao mesmo tempo: a outra requisição criou a venda. Com RLS ligado o PostgreSQL
      // não informa quais campos duplicaram (target vem vazio), então conferimos pela própria chave.
      const target = String(e?.meta?.target ?? '');
      if (e?.code === 'P2002' && (!target || target.includes('idempotencyKey'))) {
        const s = await this.prisma.sale.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: input.idempotencyKey } } });
        if (s) return this.get(ctx, s.id);
      }
      throw e;
    }
  }

  /** Conclui a venda dentro de uma transação existente (usado pelo PDV e pela central de pedidos). */
  async checkoutInTx(tx: Tx, ctx: Ctx, input: CheckoutInput, opts: CheckoutOptions = {}): Promise<string> {
    const tenantId = ctx.tenantId;
    // Comanda: itens e preços lançados nela (travada até o fim da transação).
    let tab: { id: string; number: number; label: string; customerId: string | null } | null = null;
    if (input.tabId) {
      const locked = await tx.$queryRaw<{ id: string; number: number; label: string; customerId: string | null; status: string }[]>`
        SELECT "id", "number", "label", "customerId", "status" FROM tabs WHERE "id" = ${input.tabId} AND "tenantId" = ${tenantId} FOR UPDATE`;
      if (!locked.length) throw new NotFound('Comanda');
      if (locked[0].status !== 'OPEN') throw new BusinessError('TAB_CLOSED', 'Esta comanda já foi fechada');
      tab = locked[0];
      const tabItems = await tx.tabItem.findMany({ where: { tenantId, tabId: tab.id, cancelledAt: null }, orderBy: { createdAt: 'asc' } });
      if (!tabItems.length) throw new BusinessError('EMPTY_CART', 'Comanda sem itens');
      input = { ...input, customerId: input.customerId ?? tab.customerId ?? undefined, items: tabItems.map((t) => ({ productId: t.productId, unitCode: t.unitCode, quantity: t.quantity.toString() })) };
      opts = { ...opts, unitPrices: tabItems.map((t) => t.unitPrice.toString()) };
    } else if (input.withServiceFee) throw new BusinessError('SERVICE_FEE_TAB_ONLY', 'Taxa de serviço só no fechamento de comanda');
    // Venda sem internet: o cliente já pagou e levou. Honra os preços mostrados e o desconto dado; o que
    // divergir da regra do sistema fica marcado para o gerente conferir (offlineFlags), em vez de recusar.
    const offlineFlags: { kind: string; description: string; offline?: string; system?: string }[] = [];
    if (input.offline) {
      if (input.tabId || input.onAccount || input.cashbackAmount || input.payments.some((p) => p.pixChargeId || p.cardChargeId)) {
        throw new BusinessError('OFFLINE_NOT_ALLOWED', 'Venda sem internet aceita só dinheiro, cartão/Pix conferidos na hora, sem comanda, crediário ou cashback');
      }
      if (input.offline.unitPrices.length !== input.items.length) throw new BusinessError('OFFLINE_PRICES', 'Preços da venda offline incompletos');
      opts = { ...opts, unitPrices: input.offline.unitPrices, discountPreAuthorized: true };
    }
    if (!input.items.length) throw new BusinessError('EMPTY_CART', 'Carrinho vazio');

    // 1. Caixa aberto do operador (bloqueado até o fim da transação).
    const session = await this.cash.current(ctx, tx);
    if (!session) throw new BusinessError('CASH_NOT_OPEN', 'Abra o caixa antes de registrar vendas');
    await this.cash.lockOpenSession(tx, ctx, session.id);

    // 2. Cliente
    const customer = input.customerId ? await tx.customer.findFirst({ where: { id: input.customerId, tenantId } }) : null;
    if (input.customerId && !customer) throw new NotFound('Cliente');
    if (customer && customer.status === 'INACTIVE') throw new BusinessError('CUSTOMER_INACTIVE', 'Cliente inativo');

    const settings = await tx.companySettings.findUniqueOrThrow({ where: { tenantId } });
    const register = await tx.cashRegister.findUnique({ where: { id: session.cashRegisterId }, select: { warehouseId: true } });
    const warehouse = await this.stock.defaultWarehouse(tx, tenantId, opts.orderId ? undefined : register?.warehouseId ?? undefined);

    // 3. Itens: conversão de embalagem, preço resolvido no servidor, desconto por item.
    const lines: {
      product: Prisma.ProductGetPayload<{}>; unitCode: string; factor: Dec; quantity: Dec; base: Dec; unitPrice: Dec; gross: Dec; discount: Dec;
    }[] = [];
    for (const [itemIdx, it] of input.items.entries()) {
      const product = await tx.product.findFirst({ where: { id: it.productId, tenantId, active: true } });
      if (!product) throw new NotFound('Produto');
      const unit = await tx.productUnit.findFirst({ where: { tenantId, productId: product.id, code: it.unitCode.toUpperCase(), active: true, forSale: true } });
      if (!unit) throw new BusinessError('INVALID_UNIT', `Embalagem ${it.unitCode} indisponível para venda de "${product.description}"`);
      let base: string;
      try { base = toBaseQuantity(it.quantity, unit.factor.toString()); } catch (e: any) { throw new BusinessError('CONVERSION', e.message); }
      if (D(base).lte(0)) throw new BusinessError('INVALID_QTY', 'Quantidade deve ser maior que zero');
      const agreed = opts.unitPrices?.[itemIdx];
      if (input.offline && agreed !== undefined) {
        const sys = await this.pricing.resolve(tx, tenantId, product, unit, D(base), customer?.priceListId);
        if (!sys.unitPrice.equals(money(agreed))) offlineFlags.push({ kind: 'PRICE', description: product.description, offline: money(agreed).toString(), system: sys.unitPrice.toString() });
      }
      const { unitPrice } = agreed !== undefined ? { unitPrice: money(agreed) } : await this.pricing.resolve(tx, tenantId, product, unit, D(base), customer?.priceListId);
      const gross = money(unitPrice.times(it.quantity));
      const discount = money(it.discount ?? 0);
      if (discount.isNegative() || discount.gt(gross)) throw new BusinessError('INVALID_DISCOUNT', 'Desconto inválido no item');
      lines.push({ product, unitCode: unit.code, factor: unit.factor, quantity: D(it.quantity), base: D(base), unitPrice, gross, discount });
    }
    const subtotal = sum(lines.map((l) => l.gross));
    const itemDiscounts = sum(lines.map((l) => l.discount));
    const saleDiscount = money(input.saleDiscount ?? 0);
    if (saleDiscount.isNegative() || saleDiscount.gt(subtotal.minus(itemDiscounts))) throw new BusinessError('INVALID_DISCOUNT', 'Desconto geral inválido');
    // Cashback usado: entra como desconto da venda (não conta no limite de desconto do operador).
    const cashback = money(input.cashbackAmount ?? 0);
    if (cashback.isNegative()) throw new BusinessError('INVALID_DISCOUNT', 'Cashback inválido');
    if (cashback.gt(0)) await this.loyalty.validateRedeem(tx, tenantId, customer?.id, cashback, subtotal.minus(itemDiscounts).minus(saleDiscount));
    const allSaleDiscount = saleDiscount.plus(cashback);
    const discountTotal = itemDiscounts.plus(allSaleDiscount);
    const deliveryFee = money(input.deliveryFee ?? 0);
    if (deliveryFee.isNegative()) throw new BusinessError('INVALID_FEE', 'Taxa de entrega inválida');
    // Taxa de serviço: % sobre o consumo (já com descontos), só em comanda e se o cliente aceitou.
    const tabCfg = (tab && input.withServiceFee ? ((await tx.companySettings.findUnique({ where: { tenantId }, select: { tabs: true } }))?.tabs as any) : null) ?? {};
    const serviceFee = tab && input.withServiceFee ? money(subtotal.minus(discountTotal).times(Number(tabCfg.serviceFeePercent ?? 10)).dividedBy(100)) : ZERO;
    const total = subtotal.minus(discountTotal).plus(deliveryFee).plus(serviceFee);
    if (subtotal.gt(0)) {
      const pct = discountTotal.minus(cashback).dividedBy(subtotal).times(100);
      if (input.offline && pct.gt(settings.maxDiscountPercent) && !ctx.permissions.has('sales.discount.override')) {
        offlineFlags.push({ kind: 'DISCOUNT', description: `Desconto de ${pct.toFixed(2)}% acima do limite de ${settings.maxDiscountPercent}%` });
      }
      if (pct.gt(settings.maxDiscountPercent) && !ctx.permissions.has('sales.discount.override') && !opts.discountPreAuthorized) {
        throw new Forbidden(`Desconto de ${pct.toFixed(2)}% excede o limite de ${settings.maxDiscountPercent}% — requer autorização`, 'DISCOUNT_NOT_AUTHORIZED');
      }
    }
    // Rateio do desconto geral nos itens (mantém devoluções proporcionais e exatas).
    let remainingSaleDiscount = allSaleDiscount;
    const netBeforeSale = subtotal.minus(itemDiscounts);
    lines.forEach((l, idx) => {
      if (allSaleDiscount.isZero()) return;
      const lineNet = l.gross.minus(l.discount);
      const share = idx === lines.length - 1 ? remainingSaleDiscount : money(allSaleDiscount.times(lineNet).dividedBy(netBeforeSale));
      remainingSaleDiscount = remainingSaleDiscount.minus(share);
      l.discount = l.discount.plus(share);
    });

    // 4. Pagamentos
    let confirmedTotal = ZERO;
    const paymentRows: Prisma.PaymentTransactionUncheckedCreateInput[] = [];
    const pixChargeIds: string[] = [];
    const cardCharges: { id: string; fee: Prisma.Decimal; settlementDays: number }[] = [];
    const methods = await tx.paymentMethod.findMany({ where: { tenantId, active: true } });
    const methodOf = (code: string) => {
      const m = methods.find((x) => x.code === code);
      if (!m) throw new BusinessError('METHOD_DISABLED', `Forma de pagamento ${code} indisponível`);
      return m;
    };
    for (const p of input.payments) {
      const amount = money(p.amount);
      if (amount.lte(0)) throw new BusinessError('INVALID_AMOUNT', 'Valor de pagamento deve ser maior que zero');
      const method = methodOf(p.method);
      if (p.method === 'CASH') {
        const received = money(p.cashReceived ?? p.amount);
        if (received.lt(amount)) throw new BusinessError('CASH_RECEIVED_LOW', 'Valor recebido em dinheiro menor que o valor aplicado');
        paymentRows.push({ tenantId, methodCode: 'CASH', amount, netAmount: amount, status: 'CONFIRMED', confirmationSource: 'CASH', cashReceived: received, changeGiven: received.minus(amount), confirmedAt: new Date(), createdById: ctx.userId });
      } else if (p.method === 'PIX' && p.pixChargeId) {
        const charge = await tx.paymentTransaction.findFirst({ where: { id: p.pixChargeId, tenantId, methodCode: 'PIX' } });
        if (!charge) throw new NotFound('Cobrança Pix');
        if (charge.status !== 'CONFIRMED') throw new BusinessError('PIX_NOT_CONFIRMED', 'Pix ainda não confirmado pelo provedor');
        if (charge.saleId) throw new BusinessError('PIX_ALREADY_USED', 'Cobrança Pix já vinculada a outra venda');
        if (!charge.amount.equals(amount)) throw new BusinessError('PIX_AMOUNT', 'Valor do Pix difere da cobrança confirmada');
        pixChargeIds.push(charge.id);
      } else if (p.method === 'PIX') {
        if (!settings.pixManualAllowed) throw new BusinessError('PIX_MANUAL_DISABLED', 'Pix manual desabilitado: utilize cobrança integrada');
        paymentRows.push({ tenantId, methodCode: 'PIX', amount, netAmount: amount, status: 'CONFIRMED', confirmationSource: 'MANUAL', confirmedAt: new Date(), createdById: ctx.userId });
      } else if ((p.method === 'DEBIT_CARD' || p.method === 'CREDIT_CARD') && p.cardChargeId) {
        const charge = await tx.paymentTransaction.findFirst({ where: { id: p.cardChargeId, tenantId, methodCode: p.method } });
        if (!charge) throw new NotFound('Cobrança na maquininha');
        if (charge.status !== 'CONFIRMED') throw new BusinessError('CARD_NOT_CONFIRMED', 'Pagamento ainda não aprovado na maquininha');
        if (charge.saleId || cardCharges.some((c) => c.id === charge.id)) throw new BusinessError('CARD_ALREADY_USED', 'Pagamento da maquininha já vinculado a outra venda');
        if (!charge.amount.equals(amount)) throw new BusinessError('CARD_AMOUNT', 'Valor difere do aprovado na maquininha');
        cardCharges.push({ id: charge.id, fee: money(amount.times(method.feePercent).dividedBy(100)), settlementDays: method.settlementDays });
      } else if (p.method === 'DEBIT_CARD' || p.method === 'CREDIT_CARD') {
        const fee = money(amount.times(method.feePercent).dividedBy(100));
        paymentRows.push({
          tenantId, methodCode: p.method, amount, feeAmount: fee, netAmount: amount.minus(fee), status: 'CONFIRMED', confirmationSource: 'MANUAL',
          cardBrand: p.cardBrand, cardMode: p.method === 'DEBIT_CARD' ? 'DEBIT' : (p.cardInstallments ?? 1) > 1 ? 'CREDIT_INSTALLMENTS' : 'CREDIT_1X',
          cardInstallments: p.cardInstallments ?? 1, authorizationCode: p.authorizationCode,
          expectedSettlementDate: new Date(Date.now() + method.settlementDays * 86400_000), confirmedAt: new Date(), createdById: ctx.userId,
        });
      } else {
        paymentRows.push({ tenantId, methodCode: p.method, amount, netAmount: amount, status: 'CONFIRMED', confirmationSource: 'MANUAL', confirmedAt: new Date(), createdById: ctx.userId });
      }
      confirmedTotal = confirmedTotal.plus(amount);
    }
    if (confirmedTotal.gt(total)) throw new BusinessError('OVERPAYMENT', 'Pagamentos excedem o total da venda (troco só em dinheiro)');
    const remainder = total.minus(confirmedTotal);
    if (remainder.gt(0)) {
      if (!input.onAccount) throw new BusinessError('PAYMENT_INCOMPLETE', `Faltam ${remainder.toFixed(2)} para concluir o pagamento`);
    }
    if (remainder.gt(0) && !opts.intermediaryCredit) {
      if (!customer) throw new BusinessError('CUSTOMER_REQUIRED', 'Venda a prazo exige cliente identificado');
      if (customer.status === 'BLOCKED') throw new BusinessError('CUSTOMER_BLOCKED', 'Cliente bloqueado para vendas a prazo');
      await assertNotOverdue(tx, tenantId, customer.id, ctx.permissions);
      const open = await tx.accountReceivable.findMany({ where: { tenantId, customerId: customer.id, status: { in: ['OPEN', 'PARTIAL'] } } });
      const exposure = sum(open.map((r) => r.amount.minus(r.receivedAmount))).plus(remainder);
      if (exposure.gt(customer.creditLimit) && !ctx.permissions.has('sales.credit.override')) {
        throw new Forbidden(`Limite de crédito excedido (limite ${customer.creditLimit.toFixed(2)}, exposição ${exposure.toFixed(2)})`, 'CREDIT_LIMIT');
      }
    }

    // 5. Estoque: bloqueio ordenado e baixa por item.
    // Combos: o estoque é dos componentes.
    const expanded = await this.kits.expand(tx, tenantId, lines.map((l) => ({ productId: l.product.id, baseQuantity: l.base, description: l.product.description })));
    await this.stock.lockBalances(tx, tenantId, warehouse.id, [...new Set(expanded.map((e) => e.productId))]);
    const number = await this.seq.next(tx, tenantId, 'sale');
    const sale = await tx.sale.create({
      data: {
        tenantId, number, customerId: customer?.id, operatorId: ctx.userId, cashSessionId: session.id, subtotal, discountTotal, total,
        paidTotal: confirmedTotal, creditTotal: remainder, paymentStatus: this.paymentStatus(total, confirmedTotal), notes: input.notes, idempotencyKey: input.idempotencyKey,
        deliveryFee, serviceFee, tabId: tab?.id, orderId: opts.orderId,
        ...(input.offline ? { completedAt: new Date(input.offline.at), offlineAt: new Date(input.offline.at), offlineRef: input.offline.ref, offlineFlags: offlineFlags.length ? (offlineFlags as any) : undefined } : {}),
      },
    });
    let costTotal = ZERO;
    for (const [idx, l] of lines.entries()) {
      // Combo: custo = soma dos componentes; a baixa é feita em cada componente.
      const parts = l.product.isKit ? await tx.productKitItem.findMany({ where: { tenantId, kitId: l.product.id } }) : [];
      let cost: Dec;
      let lineCost: Dec;
      if (l.product.isKit) {
        lineCost = ZERO;
        for (const [pi, p] of parts.entries()) {
          const comp = await tx.product.findUniqueOrThrow({ where: { id: p.componentId } });
          const cb = await tx.stockBalance.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId: warehouse.id, productId: p.componentId } } });
          const cc = cb.avgCost.gt(0) ? cb.avgCost : roundCost(comp.costPrice);
          const share = l.base.times(p.quantity); // quantidade do componente nesta linha
          lineCost = lineCost.plus(money(cc.times(share)));
          await this.stock.move(tx, ctx, {
            productId: p.componentId, warehouseId: warehouse.id, type: 'SALE_OUT', quantity: share.negated(), unitCost: cc,
            originType: 'SALE', originId: sale.id, reference: `Venda #${number} (combo ${l.product.description})`, idempotencyKey: `sale:${sale.id}:${idx}:${pi}`, forceNegative: !!input.offline,
          });
        }
        cost = l.base.gt(0) ? roundCost(lineCost.dividedBy(l.base)) : ZERO;
      } else {
        const bal = await tx.stockBalance.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId: warehouse.id, productId: l.product.id } } });
        cost = bal.avgCost.gt(0) ? bal.avgCost : roundCost(l.product.costPrice);
        lineCost = money(cost.times(l.base));
      }
      costTotal = costTotal.plus(lineCost);
      const item = await tx.saleItem.create({
        data: {
          tenantId, saleId: sale.id, productId: l.product.id, description: l.product.description, unitCode: l.unitCode, factor: l.factor, quantity: l.quantity,
          baseQuantity: l.base, unitPrice: l.unitPrice, discount: l.discount, total: l.gross.minus(l.discount), unitCost: cost, costTotal: lineCost,
        },
      });
      if (D(input.items[idx].discount ?? 0).gt(0)) {
        await tx.saleDiscount.create({ data: { tenantId, saleId: sale.id, saleItemId: item.id, scope: 'ITEM', amount: money(input.items[idx].discount!), reason: input.discountReason, authorizedById: ctx.userId } });
      }
      if (!l.product.isKit) {
        await this.stock.move(tx, ctx, {
          productId: l.product.id, warehouseId: warehouse.id, type: 'SALE_OUT', quantity: l.base.negated(), unitCost: cost,
          originType: 'SALE', originId: sale.id, reference: `Venda #${number}`, idempotencyKey: `sale:${sale.id}:${idx}`, forceNegative: !!input.offline,
        });
      }
    }
    if (saleDiscount.gt(0)) await tx.saleDiscount.create({ data: { tenantId, saleId: sale.id, scope: 'SALE', amount: saleDiscount, reason: input.discountReason, authorizedById: ctx.userId } });
    if (cashback.gt(0)) await tx.saleDiscount.create({ data: { tenantId, saleId: sale.id, scope: 'SALE', amount: cashback, reason: 'Cashback do cliente', authorizedById: ctx.userId } });
    // Fidelidade: uso e ganho de cashback (pedidos de marketplace não geram).
    await this.loyalty.onSale(tx, tenantId, { id: sale.id, number, customerId: customer?.id ?? null, total, deliveryFee: deliveryFee.plus(serviceFee) }, cashback, !!opts.intermediaryCredit);
    if (tab) {
      const closed = await tx.tab.updateMany({ where: { id: tab.id, tenantId, status: 'OPEN' }, data: { status: 'CLOSED', closedAt: new Date(), saleId: sale.id } });
      if (!closed.count) throw new BusinessError('TAB_CLOSED', 'Esta comanda já foi fechada');
    }
    // Vasilhames: cascos levados x vazios devolvidos.
    await this.containers.onSale(tx, ctx, { id: sale.id, number, customerId: customer?.id ?? null }, await this.containers.needed(tx, tenantId, lines), input.containerReturns);
    await tx.sale.update({ where: { id: sale.id }, data: { costTotal } });

    // 6. Registros financeiros dos pagamentos.
    for (const row of paymentRows) {
      const pt = await tx.paymentTransaction.create({ data: { ...row, saleId: sale.id } });
      await tx.paymentAllocation.create({ data: { tenantId, paymentTransactionId: pt.id, saleId: sale.id, amount: pt.amount } });
      const method = methodOf(pt.methodCode);
      if (pt.methodCode === 'CASH') await this.cash.recordSaleCash(tx, ctx, session.id, pt.amount, sale.id, pt.id);
      const accountId = method.financialAccountId ?? (await this.finance.accountByType(tx, tenantId, 'BANK')).id;
      await this.finance.accountMove(tx, ctx, accountId, pt.netAmount, 'SALE_RECEIPT', { paymentTransactionId: pt.id, description: `Venda #${number} — ${method.name}` });
    }
    for (const c of cardCharges) {
      // Aprovado na maquininha: vincula à venda e lança o recebimento (líquido da taxa) na conta da forma de pagamento.
      const pt0 = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: c.id } });
      const upd = await tx.paymentTransaction.updateMany({
        where: { id: c.id, saleId: null, status: 'CONFIRMED' },
        data: { saleId: sale.id, feeAmount: c.fee, netAmount: pt0.amount.minus(c.fee), expectedSettlementDate: new Date(Date.now() + c.settlementDays * 86400_000) },
      });
      if (!upd.count) throw new BusinessError('CARD_ALREADY_USED', 'Pagamento da maquininha já vinculado a outra venda');
      const pt = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: c.id } });
      await tx.paymentAllocation.create({ data: { tenantId, paymentTransactionId: pt.id, saleId: sale.id, amount: pt.amount } });
      const method = methodOf(pt.methodCode);
      const accountId = method.financialAccountId ?? (await this.finance.accountByType(tx, tenantId, 'BANK')).id;
      await this.finance.accountMove(tx, ctx, accountId, pt.netAmount, 'SALE_RECEIPT', { paymentTransactionId: pt.id, description: `Venda #${number} — ${method.name} (maquininha)` });
    }
    for (const id of pixChargeIds) {
      // Liquidação já lançada no webhook; aqui apenas vincula a cobrança à venda.
      const upd = await tx.paymentTransaction.updateMany({ where: { id, saleId: null, status: 'CONFIRMED' }, data: { saleId: sale.id } });
      if (!upd.count) throw new BusinessError('PIX_ALREADY_USED', 'Cobrança Pix já vinculada a outra venda');
      const pt = await tx.paymentTransaction.findUniqueOrThrow({ where: { id } });
      await tx.paymentAllocation.create({ data: { tenantId, paymentTransactionId: id, saleId: sale.id, amount: pt.amount } });
    }

    // 7. Saldo a prazo → contas a receber (não altera saldo bancário).
    if (remainder.gt(0) && input.onAccount) {
      const category = await tx.financialCategory.findFirst({ where: { tenantId, kind: 'REVENUE', name: 'Vendas de mercadorias' } });
      await this.finance.createReceivables(
        tx, ctx,
        { customerId: customer?.id ?? null, saleId: sale.id, description: opts.intermediaryCredit ? `${opts.intermediaryCredit} — venda #${number}` : `Venda #${number}`, categoryId: category?.id },
        { total: remainder, installments: input.onAccount.installments, firstDueDate: new Date(Date.now() + input.onAccount.firstDueDays * 86400_000), intervalDays: input.onAccount.intervalDays },
      );
    }
    await this.audit.log(ctx, 'sale.complete', 'sale', sale.id, { number, total: total.toString(), paid: confirmedTotal.toString(), onAccount: remainder.toString() }, tx);
    return sale.id;
  }

  async get(ctx: Pick<RequestContext, 'tenantId'>, id: string) {
    const s = await this.prisma.sale.findFirst({
      where: { id, tenantId: ctx.tenantId },
      include: { items: true, discounts: true, payments: { orderBy: { createdAt: 'asc' } }, returns: { include: { items: true } }, customer: { select: { id: true, name: true, document: true } } },
    });
    if (!s) throw new NotFound('Venda');
    const receivables = await this.prisma.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, saleId: id }, orderBy: { dueDate: 'asc' } });
    const operator = await this.prisma.user.findUnique({ where: { id: s.operatorId }, select: { name: true } });
    const fiscal = await this.prisma.fiscalDocument.findMany({ where: { tenantId: ctx.tenantId, saleId: id } });
    return { ...s, operatorName: operator?.name, receivables, fiscalDocuments: fiscal };
  }

  async cancel(ctx: Ctx, saleId: string, reason: string) {
    return this.prisma.tx(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM sales WHERE "id" = ${saleId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
      if (!locked.length) throw new NotFound('Venda');
      const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { items: true, payments: true, returns: true } });
      if (sale.status === 'CANCELLED') throw new BusinessError('ALREADY_CANCELLED', 'Venda já cancelada');
      if (sale.fiscalStatus === 'AUTHORIZED') throw new BusinessError('FISCAL_AUTHORIZED', 'Documento fiscal autorizado: cancele o documento fiscal antes (dentro do prazo legal)');
      if (sale.returns.length) throw new BusinessError('HAS_RETURNS', 'Venda com devoluções não pode ser cancelada; registre devolução dos itens restantes');
      const receivables = await tx.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, saleId } });
      if (receivables.some((r) => r.receivedAmount.gt(0))) throw new BusinessError('RECEIVABLE_SETTLED', 'Há recebimentos do crediário desta venda. Estorne as baixas antes de cancelar.');

      // Estoque: estorno de cada saída.
      const movements = await tx.stockMovement.findMany({ where: { tenantId: ctx.tenantId, originType: 'SALE', originId: saleId, type: 'SALE_OUT' } });
      for (const m of movements) await this.stock.reverse(tx, ctx, m.id, `Cancelamento venda #${sale.number}: ${reason}`);

      // Pagamentos: devolução pelo mesmo meio.
      const session = await this.cash.current(ctx, tx);
      const methods = await tx.paymentMethod.findMany({ where: { tenantId: ctx.tenantId } });
      for (const p of sale.payments.filter((x) => x.status === 'CONFIRMED')) {
        if (p.methodCode === 'CASH') {
          if (!session) throw new BusinessError('CASH_NOT_OPEN', 'Abra o caixa para devolver o valor em dinheiro');
          await this.cash.lockOpenSession(tx, ctx, session.id);
          const bal = await this.cash.drawerBalance(tx, session.id);
          if (bal.lt(p.amount)) throw new BusinessError('INSUFFICIENT_CASH', 'Dinheiro insuficiente no caixa para a devolução');
          await tx.cashMovement.create({ data: { tenantId: ctx.tenantId, cashSessionId: session.id, type: 'REFUND', amount: p.amount.negated(), saleId, paymentTransactionId: p.id, userId: ctx.userId, reason } });
        }
        const accountId = methods.find((m) => m.code === p.methodCode)?.financialAccountId ?? (await this.finance.accountByType(tx, ctx.tenantId, 'BANK')).id;
        await this.finance.accountMove(tx, ctx, accountId, p.netAmount.negated(), 'REFUND', { paymentTransactionId: p.id, description: `Cancelamento venda #${sale.number}` });
        await tx.paymentTransaction.update({ where: { id: p.id }, data: { status: 'REFUNDED', refundedAt: new Date() } });
      }
      await tx.accountReceivable.updateMany({ where: { tenantId: ctx.tenantId, saleId, status: { in: ['OPEN'] } }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
      await tx.sale.update({
        where: { id: saleId },
        data: { status: 'CANCELLED', paymentStatus: 'REFUNDED', fulfillmentStatus: 'RETURNED', cancelledAt: new Date(), cancelledById: ctx.userId, cancelReason: reason },
      });
      await this.loyalty.reverse(tx, ctx.tenantId, sale, D(1), 'Cancelamento');
      await this.containers.reverseSale(tx, ctx, sale);
      await this.audit.log(ctx, 'sale.cancel', 'sale', saleId, { number: sale.number, reason }, tx);
      return { ok: true };
    });
  }

  async return(ctx: Ctx, saleId: string, input: ReturnInput) {
    return this.prisma.tx(async (tx) => {
      if (input.idempotencyKey) {
        const ex = await tx.salesReturn.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: input.idempotencyKey } } });
        if (ex) return ex;
      }
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM sales WHERE "id" = ${saleId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
      if (!locked.length) throw new NotFound('Venda');
      const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { items: true, payments: true } });
      if (sale.status === 'CANCELLED') throw new BusinessError('SALE_CANCELLED', 'Venda cancelada');

      const lines = input.items.map((r) => {
        const item = sale.items.find((i) => i.id === r.saleItemId);
        if (!item) throw new BusinessError('ITEM_NOT_IN_SALE', 'Item não pertence à venda');
        const qty = D(r.baseQuantity);
        if (qty.lte(0)) throw new BusinessError('INVALID_QTY', 'Quantidade inválida');
        if (qty.gt(item.baseQuantity.minus(item.returnedBaseQuantity))) throw new BusinessError('RETURN_EXCEEDS', `Devolução excede o vendido de "${item.description}"`);
        const amount = money(item.total.times(qty).dividedBy(item.baseQuantity));
        const costAmount = money(item.unitCost.times(qty));
        return { item, qty, amount, costAmount };
      });
      const total = sum(lines.map((l) => l.amount));

      // Validação e execução do reembolso
      if (input.refundMethod === 'REDUCE_RECEIVABLE') {
        const open = await tx.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, saleId, status: { in: ['OPEN', 'PARTIAL'] } }, orderBy: { dueDate: 'desc' } });
        const reducible = sum(open.map((r) => r.amount.minus(r.receivedAmount)));
        if (reducible.lt(total)) throw new BusinessError('RECEIVABLE_LOW', `Saldo a receber (${reducible.toFixed(2)}) menor que o valor da devolução`);
        let left = total;
        for (const r of open) {
          if (left.lte(0)) break;
          const cut = Prisma.Decimal.min(left, r.amount.minus(r.receivedAmount));
          const newAmount = r.amount.minus(cut);
          await tx.accountReceivable.update({ where: { id: r.id }, data: { amount: newAmount, status: newAmount.lte(r.receivedAmount) ? (newAmount.isZero() ? 'CANCELLED' : 'PAID') : r.status } });
          left = left.minus(cut);
        }
      } else if (input.refundMethod === 'CASH') {
        const session = await this.cash.current(ctx, tx);
        if (!session) throw new BusinessError('CASH_NOT_OPEN', 'Abra o caixa para devolver em dinheiro');
        await this.cash.lockOpenSession(tx, ctx, session.id);
        const bal = await this.cash.drawerBalance(tx, session.id);
        if (bal.lt(total)) throw new BusinessError('INSUFFICIENT_CASH', 'Dinheiro insuficiente no caixa');
        await tx.cashMovement.create({ data: { tenantId: ctx.tenantId, cashSessionId: session.id, type: 'REFUND', amount: total.negated(), saleId, userId: ctx.userId, reason: input.reason } });
        const cashAcc = await this.finance.accountByType(tx, ctx.tenantId, 'CASH');
        await this.finance.accountMove(tx, ctx, cashAcc.id, total.negated(), 'REFUND', { description: `Devolução venda #${sale.number}` });
      } else {
        const electronic = sale.payments.find((p) => p.status === 'CONFIRMED' && p.methodCode !== 'CASH');
        if (!electronic) throw new BusinessError('NO_ELECTRONIC_PAYMENT', 'Venda sem pagamento eletrônico para estorno');
        const method = await tx.paymentMethod.findUnique({ where: { tenantId_code: { tenantId: ctx.tenantId, code: electronic.methodCode } } });
        const accountId = method?.financialAccountId ?? (await this.finance.accountByType(tx, ctx.tenantId, 'BANK')).id;
        await this.finance.accountMove(tx, ctx, accountId, total.negated(), 'REFUND', { paymentTransactionId: electronic.id, description: `Devolução venda #${sale.number}` });
      }

      const number = await this.seq.next(tx, ctx.tenantId, 'sales_return');
      const ret = await tx.salesReturn.create({
        data: {
          tenantId: ctx.tenantId, number, saleId, reason: input.reason, refundMethod: input.refundMethod, total, userId: ctx.userId, idempotencyKey: input.idempotencyKey,
          items: { create: lines.map((l) => ({ tenantId: ctx.tenantId, saleItemId: l.item.id, productId: l.item.productId, baseQuantity: l.qty, amount: l.amount, costAmount: l.costAmount })) },
        },
      });
      for (const l of lines) {
        await tx.saleItem.update({ where: { id: l.item.id }, data: { returnedBaseQuantity: l.item.returnedBaseQuantity.plus(l.qty) } });
        // Combo: devolve cada componente na proporção vendida.
        const kitParts = await tx.productKitItem.findMany({ where: { tenantId: ctx.tenantId, kitId: l.item.productId } });
        const kitProduct = kitParts.length ? await tx.product.findUnique({ where: { id: l.item.productId }, select: { isKit: true } }) : null;
        const targets = kitProduct?.isKit ? kitParts.map((k) => ({ productId: k.componentId, qty: D(l.qty).times(k.quantity) })) : [{ productId: l.item.productId, qty: D(l.qty) }];
        for (const tgt of targets) {
        // Volta para o depósito e os lotes de onde a venda saiu.
        const out = await tx.stockMovement.findFirst({ where: { tenantId: ctx.tenantId, originType: 'SALE', originId: saleId, type: 'SALE_OUT', productId: tgt.productId } });
        const outLots = out ? await tx.stockMovementLot.findMany({ where: { movementId: out.id } }) : [];
        let left = D(tgt.qty);
        const lotCredits: { lotId: string; quantity: Dec }[] = [];
        for (const ol of outLots) {
          if (left.lte(0)) break;
          const take = ol.quantity.abs().lt(left) ? ol.quantity.abs() : left;
          lotCredits.push({ lotId: ol.lotId, quantity: take });
          left = left.minus(take);
        }
        await this.stock.move(tx, ctx, {
          productId: tgt.productId, warehouseId: out?.warehouseId, type: 'CUSTOMER_RETURN', quantity: tgt.qty, unitCost: kitProduct?.isKit ? (out?.unitCost ?? l.item.unitCost) : l.item.unitCost,
          originType: 'SALES_RETURN', originId: ret.id, reference: `Devolução #${number} da venda #${sale.number}`, reason: input.reason, lotCredits,
        });
        }
      }
      const items = await tx.saleItem.findMany({ where: { saleId } });
      const fullyReturned = items.every((i) => i.returnedBaseQuantity.gte(i.baseQuantity));
      const returnedTotal = sale.returnedTotal.plus(total);
      const creditTotal = input.refundMethod === 'REDUCE_RECEIVABLE' ? sale.creditTotal.minus(total) : sale.creditTotal;
      const paidTotal = input.refundMethod === 'REDUCE_RECEIVABLE' ? sale.paidTotal : sale.paidTotal.minus(total);
      const net = sale.total.minus(returnedTotal);
      await tx.sale.update({
        where: { id: saleId },
        data: {
          returnedTotal, creditTotal, paidTotal,
          fulfillmentStatus: fullyReturned ? 'RETURNED' : 'PARTIALLY_RETURNED',
          paymentStatus: fullyReturned ? 'REFUNDED' : this.paymentStatus(net, paidTotal.plus(sum([]))),
        },
      });
      // Fidelidade: estorna o cashback na proporção devolvida (sobre o valor dos itens).
      const itemsTotal = sum(sale.items.map((i) => i.total));
      // Vasilhames: o produto cheio volta com o casco.
      const retProducts = await tx.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: lines.map((l) => l.item.productId) } }, select: { id: true, containerTypeId: true, containerQty: true } });
      await this.containers.onProductReturn(tx, ctx, sale, await this.containers.needed(tx, ctx.tenantId, lines.map((l) => ({ product: retProducts.find((p) => p.id === l.item.productId)!, base: l.qty }))));
      if (itemsTotal.gt(0)) await this.loyalty.reverse(tx, ctx.tenantId, sale, fullyReturned ? D(1) : total.dividedBy(itemsTotal), 'Devolução');
      await this.audit.log(ctx, 'sale.return', 'sales_return', ret.id, { sale: sale.number, total: total.toString(), method: input.refundMethod }, tx);
      return ret;
    });
  }
}
