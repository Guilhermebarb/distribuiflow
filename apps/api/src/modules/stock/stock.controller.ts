import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService, SequenceService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D } from '../../common/money';
import { ZBody, ZQuery, zNonNegDecimal, zPage, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { StockService } from './stock.service';

const adjustSchema = z.object({
  productId: z.string(),
  warehouseId: z.string().optional(),
  type: z.enum(['ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'LOSS']),
  quantity: zPositiveDecimal,
  reason: z.string().min(3, 'Informe a justificativa').max(300),
  idempotencyKey: z.string().max(80).optional(),
  /** Entrada de produto com lote */
  lotCode: z.string().trim().min(1).max(40).optional(),
  expiresAt: z.coerce.date().optional(),
  /** Saída de um lote específico */
  lotId: z.string().optional(),
});
const reverseSchema = z.object({ reason: z.string().min(3).max(300) });
const balancesQuery = zPage.extend({ lowStock: z.enum(['true', 'false']).optional(), categoryId: z.string().optional(), warehouseId: z.string().optional() });
const movementsQuery = zPage.extend({ productId: z.string().optional(), warehouseId: z.string().optional(), type: z.string().optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() });
const inventoryCreate = z.object({ description: z.string().max(200).optional(), warehouseId: z.string().optional(), productIds: z.array(z.string()).optional(), categoryId: z.string().optional() });
const inventoryCount = z.object({ items: z.array(z.object({ productId: z.string(), countedQty: zNonNegDecimal })).min(1) });

@ApiTags('Estoque')
@Controller('stock')
export class StockController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
    private readonly audit: AuditService,
    private readonly seq: SequenceService,
  ) {}

  @Get('balances')
  @Perms('stock.view')
  @ZQuery(balancesQuery)
  async balances(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof balancesQuery>) {
    const where: Prisma.ProductWhereInput = {
      tenantId: ctx.tenantId,
      active: true,
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.q ? { OR: [{ description: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const products = await this.prisma.product.findMany({
      where,
      select: { id: true, sku: true, description: true, baseUnit: true, minStock: true, maxStock: true, location: true, costPrice: true, tracksLots: true, category: { select: { name: true } }, balances: { where: q.warehouseId ? { warehouseId: q.warehouseId } : {}, select: { warehouseId: true, quantity: true, reserved: true, avgCost: true } } },
      orderBy: { description: 'asc' },
    });
    let rows = products.map((p) => {
      const quantity = p.balances.reduce((a, b) => a.plus(b.quantity), D(0));
      const reserved = p.balances.reduce((a, b) => a.plus(b.reserved), D(0));
      const avg = p.balances[0]?.avgCost ?? p.costPrice;
      return {
        productId: p.id, sku: p.sku, description: p.description, category: p.category?.name ?? null, baseUnit: p.baseUnit,
        quantity: quantity.toString(), reserved: reserved.toString(), available: quantity.minus(reserved).toString(),
        minStock: p.minStock.toString(), location: p.location, avgCost: avg.toString(), stockValue: quantity.times(avg).toDecimalPlaces(2).toString(),
        belowMin: quantity.lt(p.minStock), tracksLots: p.tracksLots,
        byWarehouse: p.balances.map((b) => ({ warehouseId: b.warehouseId, quantity: b.quantity.toString(), reserved: b.reserved.toString() })),
      };
    });
    if (q.lowStock === 'true') rows = rows.filter((r) => r.belowMin);
    const total = rows.length;
    return { items: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), total, page: q.page, pageSize: q.pageSize };
  }

  @Get('movements')
  @Perms('stock.view')
  @ZQuery(movementsQuery)
  async movements(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof movementsQuery>) {
    const where: Prisma.StockMovementWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.productId ? { productId: q.productId } : {}),
      ...(q.type ? { type: q.type as any } : {}),
      ...((q as any).warehouseId ? { warehouseId: (q as any).warehouseId } : {}),
      ...(q.from || q.to ? { createdAt: { gte: q.from, lte: q.to } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.stockMovement.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.stockMovement.count({ where }),
    ]);
    const products = await this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...new Set(items.map((i) => i.productId))] } }, select: { id: true, sku: true, description: true } });
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(items.map((i) => i.userId).filter(Boolean))] as string[] } }, select: { id: true, name: true } });
    const pm = new Map(products.map((p) => [p.id, p]));
    const um = new Map(users.map((u) => [u.id, u.name]));
    return { items: items.map((i) => ({ ...i, product: pm.get(i.productId), userName: i.userId ? um.get(i.userId) : null })), total, page: q.page, pageSize: q.pageSize };
  }

  @Post('adjustments')
  @Perms('stock.adjust')
  @ZBody(adjustSchema)
  adjust(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof adjustSchema>) {
    return this.prisma.tx(async (tx) => {
      const sign = body.type === 'ADJUSTMENT_IN' ? 1 : -1;
      const m = await this.stock.move(tx, ctx, {
        productId: body.productId, warehouseId: body.warehouseId, type: body.type,
        quantity: D(body.quantity).times(sign), originType: 'ADJUSTMENT', reason: body.reason, idempotencyKey: body.idempotencyKey,
        ...(sign > 0 && body.lotCode ? { lot: { code: body.lotCode, expiresAt: body.expiresAt ?? null } } : {}),
        ...(sign < 0 && body.lotId ? { lotId: body.lotId } : {}),
      });
      await this.audit.log(ctx, 'stock.adjust', 'stock_movement', m.id, body, tx);
      return m;
    });
  }

  @Post('movements/:id/reverse')
  @Perms('stock.adjust')
  @ZBody(reverseSchema)
  reverse(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof reverseSchema>) {
    return this.prisma.tx(async (tx) => {
      const m = await tx.stockMovement.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!m) throw new NotFound('Movimentação');
      if (!['ADJUSTMENT', 'INVENTORY'].includes(m.originType)) {
        throw new BusinessError('REVERSE_VIA_ORIGIN', 'Movimentos de venda/compra devem ser corrigidos pelo cancelamento ou devolução do documento de origem');
      }
      const r = await this.stock.reverse(tx, ctx, id, body.reason);
      await this.audit.log(ctx, 'stock.reverse', 'stock_movement', id, body, tx);
      return r;
    });
  }

  // ── Inventário ──

  @Get('inventories')
  @Perms('stock.view')
  inventories(@Ctx() ctx: RequestContext) {
    return this.prisma.inventory.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: 'desc' }, include: { _count: { select: { items: true } } } });
  }

  @Get('inventories/:id')
  @Perms('stock.view')
  async inventory(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const inv = await this.prisma.inventory.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { items: true } });
    if (!inv) throw new NotFound('Inventário');
    const products = await this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: inv.items.map((i) => i.productId) } }, select: { id: true, sku: true, description: true, baseUnit: true } });
    const pm = new Map(products.map((p) => [p.id, p]));
    return {
      ...inv,
      items: inv.items.map((i) => ({
        ...i,
        product: pm.get(i.productId),
        difference: i.countedQty === null ? null : i.countedQty.minus(i.systemQty).toString(),
      })),
    };
  }

  @Post('inventories')
  @Perms('stock.inventory')
  @ZBody(inventoryCreate)
  createInventory(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof inventoryCreate>) {
    return this.prisma.tx(async (tx) => {
      const w = await this.stock.defaultWarehouse(tx, ctx.tenantId, body.warehouseId);
      const products = await tx.product.findMany({
        where: { tenantId: ctx.tenantId, active: true, ...(body.productIds ? { id: { in: body.productIds } } : {}), ...(body.categoryId ? { categoryId: body.categoryId } : {}) },
        select: { id: true },
      });
      if (!products.length) throw new BusinessError('EMPTY_INVENTORY', 'Nenhum produto selecionado para o inventário');
      const balances = await tx.stockBalance.findMany({ where: { tenantId: ctx.tenantId, warehouseId: w.id, productId: { in: products.map((p) => p.id) } } });
      const bm = new Map(balances.map((b) => [b.productId, b.quantity]));
      const number = await this.seq.next(tx, ctx.tenantId, 'inventory');
      const inv = await tx.inventory.create({
        data: {
          tenantId: ctx.tenantId, number, warehouseId: w.id, description: body.description, createdById: ctx.userId,
          items: { create: products.map((p) => ({ tenantId: ctx.tenantId, productId: p.id, systemQty: bm.get(p.id) ?? 0 })) },
        },
      });
      await this.audit.log(ctx, 'inventory.create', 'inventory', inv.id, { items: products.length }, tx);
      return inv;
    });
  }

  @Put('inventories/:id/counts')
  @Perms('stock.inventory')
  @ZBody(inventoryCount)
  async count(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof inventoryCount>) {
    const inv = await this.prisma.inventory.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!inv) throw new NotFound('Inventário');
    if (inv.status !== 'OPEN') throw new BusinessError('INVENTORY_LOCKED', 'Inventário não está aberto para contagem');
    for (const item of body.items) {
      // Saldo neste momento: a aprovação preserva as vendas feitas depois da contagem.
      const balanceAtCount = await this.prisma.tx((tx) => this.stock.balanceOf(tx, ctx.tenantId, item.productId, inv.warehouseId));
      const r = await this.prisma.inventoryItem.updateMany({
        where: { inventoryId: id, productId: item.productId, tenantId: ctx.tenantId },
        data: { countedQty: item.countedQty, countedAt: new Date(), countedById: ctx.userId, balanceAtCount },
      });
      if (!r.count) throw new BusinessError('ITEM_NOT_IN_INVENTORY', 'Produto não pertence a este inventário');
    }
    return { ok: true };
  }

  @Post('inventories/:id/submit')
  @Perms('stock.inventory')
  async submit(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const inv = await this.prisma.inventory.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { items: true } });
    if (!inv) throw new NotFound('Inventário');
    if (inv.status !== 'OPEN') throw new BusinessError('INVALID_STATE', 'Inventário não está aberto');
    if (inv.items.some((i) => i.countedQty === null)) throw new BusinessError('INCOMPLETE_COUNT', 'Há itens sem contagem');
    await this.prisma.inventory.update({ where: { id }, data: { status: 'PENDING_APPROVAL', submittedAt: new Date() } });
    await this.audit.log(ctx, 'inventory.submit', 'inventory', id);
    return { ok: true };
  }

  /** Aprovação gera movimentos INVENTORY para que o saldo final seja igual ao contado. */
  @Post('inventories/:id/approve')
  @Perms('stock.inventory.approve')
  approve(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.prisma.tx(async (tx) => {
      const locked = await tx.inventory.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'PENDING_APPROVAL' }, data: { status: 'APPROVED', approvedAt: new Date(), approvedById: ctx.userId } });
      if (!locked.count) throw new BusinessError('INVALID_STATE', 'Inventário não está aguardando aprovação');
      const inv = await tx.inventory.findUniqueOrThrow({ where: { id }, include: { items: true } });
      await this.stock.lockBalances(tx, ctx.tenantId, inv.warehouseId, inv.items.map((i) => i.productId));
      const adjustments: { productId: string; quantity: string }[] = [];
      for (const item of inv.items) {
        // Ajuste = contado − saldo no momento da contagem (o que entrou/saiu depois continua valendo).
        // Contagens antigas, sem esse registro, igualam ao saldo atual.
        const current = await this.stock.balanceOf(tx, ctx.tenantId, item.productId, inv.warehouseId);
        const diff = D(item.countedQty!).minus(item.balanceAtCount ?? current);
        if (diff.isZero()) continue;
        const m = await this.stock.move(tx, { ...ctx, permissions: new Set([...ctx.permissions, 'stock.negative']) }, {
          productId: item.productId, warehouseId: inv.warehouseId, type: 'INVENTORY', quantity: diff,
          originType: 'INVENTORY', originId: inv.id, reference: `Inventário #${inv.number}`, reason: 'Ajuste aprovado de inventário',
        });
        await tx.inventoryAdjustment.create({ data: { tenantId: ctx.tenantId, inventoryId: inv.id, productId: item.productId, quantity: diff, movementId: m.id } });
        adjustments.push({ productId: item.productId, quantity: diff.toString() });
      }
      await this.audit.log(ctx, 'inventory.approve', 'inventory', id, { adjustments }, tx);
      return { ok: true, adjustments };
    });
  }

  @Post('inventories/:id/cancel')
  @Perms('stock.inventory')
  async cancel(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const r = await this.prisma.inventory.updateMany({ where: { id, tenantId: ctx.tenantId, status: { in: ['OPEN', 'PENDING_APPROVAL'] } }, data: { status: 'CANCELLED' } });
    if (!r.count) throw new BusinessError('INVALID_STATE', 'Inventário não pode ser cancelado');
    await this.audit.log(ctx, 'inventory.cancel', 'inventory', id);
    return { ok: true };
  }
}
