import { Injectable } from '@nestjs/common';
import { Prisma, StockMovementType } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, Dec, DecValue, unitCost as roundCost, ZERO } from '../../common/money';
import { Tx } from '../../prisma/prisma.service';

export interface MoveInput {
  productId: string;
  warehouseId?: string;
  type: StockMovementType;
  /** Quantidade ASSINADA na unidade base (+ entrada, − saída). */
  quantity: DecValue;
  unitCost?: DecValue;
  originType: string;
  originId?: string;
  reference?: string;
  reason?: string;
  idempotencyKey?: string;
  reversalOfId?: string;
  /** Entrada de produto com lote: código e validade (cria o lote se não existir). */
  lot?: { code: string; expiresAt?: Date | null };
  /** Saída de um lote específico (senão: lote que vence primeiro, sem vencidos). */
  lotId?: string;
  /** Entrada nos mesmos lotes de uma saída (transferência). */
  lotCredits?: { lotId: string; quantity: DecValue }[];
  /** Venda feita sem internet sendo registrada: a mercadoria já saiu, então não bloqueia por saldo/reserva (fica na auditoria). */
  forceNegative?: boolean;
}

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'permissions' | 'ip'>;

@Injectable()
export class StockService {
  constructor(private readonly audit: AuditService) {}

  async defaultWarehouse(tx: Tx, tenantId: string, warehouseId?: string) {
    const w = warehouseId
      ? await tx.warehouse.findFirst({ where: { id: warehouseId, tenantId, active: true } })
      : await tx.warehouse.findFirst({ where: { tenantId, isDefault: true, active: true } });
    if (!w) throw new NotFound('Depósito');
    return w;
  }

  /**
   * Garante que os saldos existam e os bloqueia (SELECT … FOR UPDATE) em ordem determinística,
   * evitando deadlocks e baixas conflitantes em operações simultâneas.
   */
  async lockBalances(tx: Tx, tenantId: string, warehouseId: string, productIds: string[]) {
    const ids = [...new Set(productIds)].sort();
    for (const productId of ids) {
      await tx.$executeRaw`
        INSERT INTO stock_balances ("id","tenantId","warehouseId","productId","quantity","reserved","avgCost","updatedAt")
        VALUES (${randomUUID()}, ${tenantId}, ${warehouseId}, ${productId}, 0, 0, 0, now())
        ON CONFLICT ("warehouseId","productId") DO NOTHING`;
    }
    if (!ids.length) return;
    await tx.$queryRaw`
      SELECT "id" FROM stock_balances
      WHERE "tenantId" = ${tenantId} AND "warehouseId" = ${warehouseId} AND "productId" IN (${Prisma.join(ids)})
      ORDER BY "productId" FOR UPDATE`;
  }

  /** Registra UMA movimentação no livro e atualiza o saldo. Deve rodar dentro de transação. */
  async move(tx: Tx, ctx: Ctx, input: MoveInput) {
    const tenantId = ctx.tenantId;
    if (input.idempotencyKey) {
      const existing = await tx.stockMovement.findUnique({ where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: input.idempotencyKey } } });
      if (existing) return existing;
    }
    const qty = D(input.quantity);
    if (qty.isZero()) throw new BusinessError('ZERO_QUANTITY', 'Quantidade não pode ser zero');
    if (qty.decimalPlaces() > 3) throw new BusinessError('QTY_PRECISION', 'Quantidade com mais de 3 casas decimais');

    const product = await tx.product.findFirst({ where: { id: input.productId, tenantId }, select: { id: true, description: true, tracksLots: true, isKit: true } });
    if (!product) throw new NotFound('Produto');
    if (product.isKit) throw new BusinessError('KIT_NO_STOCK', `"${product.description}" é um combo: ele não tem estoque próprio (o estoque é dos componentes).`);
    const warehouse = await this.defaultWarehouse(tx, tenantId, input.warehouseId);
    await this.lockBalances(tx, tenantId, warehouse.id, [product.id]);

    const balance = await tx.stockBalance.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId: warehouse.id, productId: product.id } } });
    const newQty = balance.quantity.plus(qty);

    // Venda no balcão não pode consumir o que está reservado para pedidos confirmados.
    if ((input.type === 'SALE_OUT' || input.type === 'TRANSFER_OUT') && newQty.lt(balance.reserved) && !newQty.isNegative() && !input.forceNegative) {
      throw new BusinessError(
        'STOCK_RESERVED',
        `Estoque de "${product.description}" reservado para pedidos: disponível ${balance.quantity.minus(balance.reserved).toString()}, solicitado ${qty.abs().toString()}`,
        { productId: product.id, available: balance.quantity.minus(balance.reserved).toString() },
      );
    }
    if (newQty.isNegative()) {
      const settings = await tx.companySettings.findUnique({ where: { tenantId } });
      const allowed = input.forceNegative || (settings?.allowNegativeStock && ctx.permissions.has('stock.negative'));
      if (!allowed) {
        throw new BusinessError(
          'INSUFFICIENT_STOCK',
          `Estoque insuficiente para "${product.description}": disponível ${balance.quantity.toString()}, solicitado ${qty.abs().toString()}`,
          { productId: product.id, available: balance.quantity.toString(), requested: qty.abs().toString() },
        );
      }
      await this.audit.log(ctx, 'stock.negative_allowed', 'product', product.id, { balanceAfter: newQty.toString(), origin: input.originType, offline: !!input.forceNegative }, tx);
    }

    let avgCost: Dec = balance.avgCost;
    if (qty.isPositive() && input.unitCost !== undefined && (input.type === 'PURCHASE_IN' || input.type === 'TRANSFER_IN')) {
      const cost = D(input.unitCost);
      avgCost = balance.quantity.lte(0) ? cost : roundCost(balance.quantity.times(balance.avgCost).plus(qty.times(cost)).dividedBy(newQty));
    }

    await tx.stockBalance.update({ where: { id: balance.id }, data: { quantity: newQty, avgCost } });
    const movement = await tx.stockMovement.create({
      data: {
        tenantId,
        warehouseId: warehouse.id,
        productId: product.id,
        type: input.type,
        quantity: qty,
        balanceAfter: newQty,
        unitCost: input.unitCost !== undefined ? D(input.unitCost) : balance.avgCost,
        originType: input.originType,
        originId: input.originId,
        reference: input.reference,
        reason: input.reason,
        userId: ctx.userId,
        idempotencyKey: input.idempotencyKey,
        reversalOfId: input.reversalOfId,
      },
    });
    if (product.tracksLots || input.lotCredits?.length || input.reversalOfId) await this.applyLots(tx, tenantId, warehouse.id, product, movement.id, qty, input);
    return movement;
  }

  /**
   * Lotes da movimentação:
   *  - estorno: espelha os lotes do movimento original;
   *  - entrada: lote informado (obrigatório para produto com lote, exceto devoluções e créditos de transferência);
   *  - saída: lote informado ou o que vence primeiro (FEFO), ignorando vencidos. O que faltar fica "sem lote".
   */
  private async applyLots(tx: Tx, tenantId: string, warehouseId: string, product: { id: string; description: string; tracksLots: boolean }, movementId: string, qty: Dec, input: MoveInput) {
    const alloc: { lotId: string; quantity: Dec }[] = [];
    if (input.reversalOfId) {
      const orig = await tx.stockMovementLot.findMany({ where: { movementId: input.reversalOfId } });
      for (const o of orig) alloc.push({ lotId: o.lotId, quantity: o.quantity.negated() });
    } else if (qty.isPositive()) {
      if (input.lotCredits?.length) {
        for (const c of input.lotCredits) alloc.push({ lotId: c.lotId, quantity: D(c.quantity) });
      } else if (input.lot?.code) {
        const code = input.lot.code.trim().toUpperCase();
        const lot = await tx.stockLot.upsert({
          where: { tenantId_productId_code: { tenantId, productId: product.id, code } },
          update: input.lot.expiresAt ? { expiresAt: input.lot.expiresAt } : {},
          create: { tenantId, productId: product.id, code, expiresAt: input.lot.expiresAt ?? null },
        });
        alloc.push({ lotId: lot.id, quantity: qty });
      } else if (product.tracksLots && ['PURCHASE_IN', 'ADJUSTMENT_IN'].includes(input.type)) {
        throw new BusinessError('LOT_REQUIRED', `Informe o lote e a validade de "${product.description}"`);
      }
    } else {
      let need = qty.abs();
      const lots = input.lotId
        ? await tx.stockLotBalance.findMany({ where: { tenantId, warehouseId, lotId: input.lotId }, include: { lot: true } })
        : await tx.stockLotBalance.findMany({
            where: { tenantId, warehouseId, quantity: { gt: 0 }, lot: { productId: product.id, OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }] } },
            include: { lot: true }, orderBy: [{ lot: { expiresAt: { sort: 'asc', nulls: 'last' } } }, { lot: { createdAt: 'asc' } }],
          });
      if (input.lotId && (!lots.length || lots[0].lot.productId !== product.id)) throw new BusinessError('LOT_NOT_FOUND', 'Lote não encontrado neste depósito');
      if (input.lotId && lots[0].quantity.lt(need)) throw new BusinessError('LOT_INSUFFICIENT', `Lote ${lots[0].lot.code} tem apenas ${lots[0].quantity.toString()} disponível`);
      for (const b of lots) {
        if (need.lte(0)) break;
        const take = b.quantity.lt(need) ? b.quantity : need;
        if (take.gt(0)) { alloc.push({ lotId: b.lotId, quantity: take.negated() }); need = need.minus(take); }
      }
    }
    for (const a of alloc) {
      if (a.quantity.isZero()) continue;
      await tx.$executeRaw`
        INSERT INTO stock_lot_balances ("id","tenantId","lotId","warehouseId","quantity","updatedAt")
        VALUES (${randomUUID()}, ${tenantId}, ${a.lotId}, ${warehouseId}, ${a.quantity}, now())
        ON CONFLICT ("lotId","warehouseId") DO UPDATE SET "quantity" = stock_lot_balances."quantity" + EXCLUDED."quantity", "updatedAt" = now()`;
      await tx.stockMovementLot.create({ data: { tenantId, movementId, lotId: a.lotId, quantity: a.quantity } });
    }
  }

  /** Estorna uma movimentação (nunca apaga). Um movimento só pode ser estornado uma vez. */
  async reverse(tx: Tx, ctx: Ctx, movementId: string, reason: string) {
    const m = await tx.stockMovement.findFirst({ where: { id: movementId, tenantId: ctx.tenantId } });
    if (!m) throw new NotFound('Movimentação');
    if (m.type === 'REVERSAL') throw new BusinessError('CANNOT_REVERSE_REVERSAL', 'Não é possível estornar um estorno');
    const already = await tx.stockMovement.findUnique({ where: { reversalOfId: m.id } });
    if (already) throw new BusinessError('ALREADY_REVERSED', 'Movimentação já estornada');
    return this.move(tx, ctx, {
      productId: m.productId,
      warehouseId: m.warehouseId,
      type: 'REVERSAL',
      quantity: m.quantity.negated(),
      originType: m.originType,
      originId: m.originId ?? undefined,
      reference: `Estorno de ${m.id}`,
      reason,
      reversalOfId: m.id,
    });
  }

  async balanceOf(tx: Tx, tenantId: string, productId: string, warehouseId?: string) {
    const w = await this.defaultWarehouse(tx, tenantId, warehouseId);
    const b = await tx.stockBalance.findUnique({ where: { warehouseId_productId: { warehouseId: w.id, productId } } });
    return b?.quantity ?? ZERO;
  }
}
