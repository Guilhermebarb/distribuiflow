import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService, SequenceService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D } from '../../common/money';
import { ZBody, ZQuery, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { StockService } from './stock.service';

const warehouseSchema = z.object({ name: z.string().trim().min(2).max(60) });
const warehouseUpdate = z.object({ name: z.string().trim().min(2).max(60).optional(), active: z.boolean().optional(), isDefault: z.literal(true).optional() });
const transferSchema = z.object({
  fromWarehouseId: z.string(),
  toWarehouseId: z.string(),
  notes: z.string().max(300).optional(),
  idempotencyKey: z.string().max(80).optional(),
  items: z.array(z.object({ productId: z.string(), quantity: zPositiveDecimal, lotId: z.string().optional() })).min(1).max(200),
});
const lotsQuery = z.object({ productId: z.string().optional(), warehouseId: z.string().optional(), expiringDays: z.coerce.number().int().min(0).max(3650).optional(), includeEmpty: z.enum(['true', 'false']).optional() });

/**
 * Depósitos (lojas/filiais), transferências entre eles e consulta de lotes.
 * O limite de depósitos ativos segue o plano (campo "unidades").
 */
@ApiTags('Estoque')
@Controller('stock')
export class WarehousesController {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService, private readonly audit: AuditService, private readonly seq: SequenceService) {}

  @Get('warehouses')
  @Perms('stock.view')
  async warehouses(@Ctx() ctx: RequestContext) {
    const [list, sub] = await Promise.all([
      this.prisma.warehouse.findMany({ where: { tenantId: ctx.tenantId }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] }),
      this.prisma.subscription.findUnique({ where: { tenantId: ctx.tenantId }, include: { plan: true } }),
    ]);
    const totals = await this.prisma.stockBalance.groupBy({ by: ['warehouseId'], where: { tenantId: ctx.tenantId }, _sum: { quantity: true }, _count: true });
    const tm = new Map(totals.map((t) => [t.warehouseId, t]));
    return {
      maxActive: sub?.plan?.maxUnits ?? null,
      items: list.map((w) => ({ ...w, products: tm.get(w.id)?._count ?? 0, quantity: (tm.get(w.id)?._sum.quantity ?? D(0)).toString() })),
    };
  }

  private async assertLimit(tenantId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId }, include: { plan: true } });
    const max = sub?.plan?.maxUnits;
    const active = await this.prisma.warehouse.count({ where: { tenantId, active: true } });
    if (max != null && active >= max) throw new BusinessError('PLAN_UNIT_LIMIT', `Seu plano permite ${max} depósito(s) ativo(s). Veja os planos em Configurações › Assinatura.`);
  }

  @Post('warehouses')
  @Perms('settings.manage')
  @ZBody(warehouseSchema)
  async create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof warehouseSchema>) {
    await this.assertLimit(ctx.tenantId);
    const w = await this.prisma.warehouse.create({ data: { tenantId: ctx.tenantId, name: body.name } });
    await this.audit.log(ctx, 'warehouse.create', 'warehouse', w.id, body);
    return w;
  }

  @Patch('warehouses/:id')
  @Perms('settings.manage')
  @ZBody(warehouseUpdate)
  async update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof warehouseUpdate>) {
    const w = await this.prisma.warehouse.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!w) throw new NotFound('Depósito');
    if (body.active === false) {
      if (w.isDefault) throw new BusinessError('DEFAULT_WAREHOUSE', 'Escolha outro depósito como padrão antes de desativar este');
      const left = await this.prisma.stockBalance.count({ where: { tenantId: ctx.tenantId, warehouseId: id, OR: [{ quantity: { not: 0 } }, { reserved: { not: 0 } }] } });
      if (left) throw new BusinessError('WAREHOUSE_NOT_EMPTY', 'O depósito ainda tem estoque: transfira ou ajuste antes de desativar');
      await this.prisma.cashRegister.updateMany({ where: { tenantId: ctx.tenantId, warehouseId: id }, data: { warehouseId: null } });
    }
    if (body.active === true && !w.active) await this.assertLimit(ctx.tenantId);
    await this.prisma.$transaction([
      ...(body.isDefault ? [this.prisma.warehouse.updateMany({ where: { tenantId: ctx.tenantId }, data: { isDefault: false } })] : []),
      this.prisma.warehouse.update({ where: { id }, data: { ...(body.name ? { name: body.name } : {}), ...(body.active !== undefined ? { active: body.active } : {}), ...(body.isDefault ? { isDefault: true, active: true } : {}) } }),
    ]);
    await this.audit.log(ctx, 'warehouse.update', 'warehouse', id, body);
    return this.prisma.warehouse.findUniqueOrThrow({ where: { id } });
  }

  /** Caixa (PDV) ligado a um depósito: as vendas desse caixa baixam o estoque de lá. */
  @Patch('registers/:id')
  @Perms('settings.manage')
  @ZBody(z.object({ warehouseId: z.string().nullable() }))
  async setRegister(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: { warehouseId: string | null }) {
    const r = await this.prisma.cashRegister.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!r) throw new NotFound('Caixa');
    if (body.warehouseId && !(await this.prisma.warehouse.findFirst({ where: { id: body.warehouseId, tenantId: ctx.tenantId, active: true } }))) throw new NotFound('Depósito');
    await this.audit.log(ctx, 'cash_register.warehouse', 'cash_register', id, body);
    return this.prisma.cashRegister.update({ where: { id }, data: { warehouseId: body.warehouseId } });
  }

  /** Transferência imediata: sai da origem (lote que vence primeiro, ou o informado) e entra no destino com o mesmo custo e lotes. */
  @Post('transfers')
  @Perms('stock.adjust')
  @ZBody(transferSchema)
  transfer(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof transferSchema>) {
    if (body.fromWarehouseId === body.toWarehouseId) throw new BusinessError('SAME_WAREHOUSE', 'Escolha depósitos diferentes');
    return this.prisma.tx(async (tx) => {
      if (body.idempotencyKey) {
        const ex = await tx.stockTransfer.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: body.idempotencyKey } }, include: { items: true } });
        if (ex) return ex;
      }
      const from = await this.stock.defaultWarehouse(tx, ctx.tenantId, body.fromWarehouseId);
      const to = await this.stock.defaultWarehouse(tx, ctx.tenantId, body.toWarehouseId);
      // Bloqueia os saldos das duas pontas sempre na mesma ordem (evita impasse entre transferências simultâneas).
      const ids = body.items.map((i) => i.productId);
      for (const w of [from, to].sort((a, b) => a.id.localeCompare(b.id))) await this.stock.lockBalances(tx, ctx.tenantId, w.id, ids);
      const number = await this.seq.next(tx, ctx.tenantId, 'stock_transfer');
      const t = await tx.stockTransfer.create({ data: { tenantId: ctx.tenantId, number, fromWarehouseId: from.id, toWarehouseId: to.id, notes: body.notes, userId: ctx.userId, idempotencyKey: body.idempotencyKey } });
      for (const it of body.items) {
        const bal = await tx.stockBalance.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId: from.id, productId: it.productId } } });
        const ref = `Transferência #${number}: ${from.name} → ${to.name}`;
        const out = await this.stock.move(tx, ctx, { productId: it.productId, warehouseId: from.id, type: 'TRANSFER_OUT', quantity: D(it.quantity).negated(), originType: 'TRANSFER', originId: t.id, reference: ref, lotId: it.lotId });
        const lots = await tx.stockMovementLot.findMany({ where: { movementId: out.id } });
        await this.stock.move(tx, ctx, {
          productId: it.productId, warehouseId: to.id, type: 'TRANSFER_IN', quantity: D(it.quantity), unitCost: bal.avgCost, originType: 'TRANSFER', originId: t.id, reference: ref,
          lotCredits: lots.map((l) => ({ lotId: l.lotId, quantity: l.quantity.negated() })),
        });
        await tx.stockTransferItem.create({ data: { tenantId: ctx.tenantId, transferId: t.id, productId: it.productId, quantity: D(it.quantity), unitCost: bal.avgCost } });
      }
      await this.audit.log(ctx, 'stock.transfer', 'stock_transfer', t.id, { number, from: from.name, to: to.name, items: body.items.length }, tx);
      return tx.stockTransfer.findUniqueOrThrow({ where: { id: t.id }, include: { items: true } });
    });
  }

  @Get('transfers')
  @Perms('stock.view')
  async transfers(@Ctx() ctx: RequestContext) {
    const list = await this.prisma.stockTransfer.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: 'desc' }, take: 50, include: { items: true } });
    const [whs, products] = await Promise.all([
      this.prisma.warehouse.findMany({ where: { tenantId: ctx.tenantId }, select: { id: true, name: true } }),
      this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...new Set(list.flatMap((t) => t.items.map((i) => i.productId)))] } }, select: { id: true, description: true, baseUnit: true } }),
    ]);
    const wm = new Map(whs.map((w) => [w.id, w.name]));
    const pm = new Map(products.map((p) => [p.id, p]));
    return list.map((t) => ({ ...t, from: wm.get(t.fromWarehouseId), to: wm.get(t.toWarehouseId), items: t.items.map((i) => ({ ...i, product: pm.get(i.productId) })) }));
  }

  /** Lotes com saldo (por depósito), com dias para vencer. */
  @Get('lots')
  @Perms('stock.view')
  @ZQuery(lotsQuery)
  async lots(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof lotsQuery>) {
    const limit = q.expiringDays !== undefined ? new Date(Date.now() + q.expiringDays * 86400_000) : undefined;
    const rows = await this.prisma.stockLotBalance.findMany({
      where: {
        tenantId: ctx.tenantId, ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}), ...(q.includeEmpty === 'true' ? {} : { quantity: { gt: 0 } }),
        lot: { ...(q.productId ? { productId: q.productId } : {}), ...(limit ? { expiresAt: { lte: limit } } : {}) },
      },
      include: { lot: true }, orderBy: [{ lot: { expiresAt: { sort: 'asc', nulls: 'last' } } }], take: 500,
    });
    const [products, whs] = await Promise.all([
      this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...new Set(rows.map((r) => r.lot.productId))] } }, select: { id: true, sku: true, description: true, baseUnit: true } }),
      this.prisma.warehouse.findMany({ where: { tenantId: ctx.tenantId }, select: { id: true, name: true } }),
    ]);
    const pm = new Map(products.map((p) => [p.id, p]));
    const wm = new Map(whs.map((w) => [w.id, w.name]));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return rows.map((r) => ({
      lotId: r.lotId, code: r.lot.code, expiresAt: r.lot.expiresAt, warehouseId: r.warehouseId, warehouse: wm.get(r.warehouseId), quantity: r.quantity.toString(),
      product: pm.get(r.lot.productId),
      daysToExpire: r.lot.expiresAt ? Math.floor((r.lot.expiresAt.getTime() - today.getTime()) / 86400_000) : null,
    }));
  }

  @Post('lots/:id/expiry')
  @Perms('stock.adjust')
  @HttpCode(200)
  @ZBody(z.object({ expiresAt: z.coerce.date().nullable() }))
  async setExpiry(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: { expiresAt: Date | null }) {
    const lot = await this.prisma.stockLot.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!lot) throw new NotFound('Lote');
    await this.audit.log(ctx, 'stock.lot_expiry', 'stock_lot', id, { from: lot.expiresAt, to: body.expiresAt });
    return this.prisma.stockLot.update({ where: { id }, data: { expiresAt: body.expiresAt } });
  }
}
