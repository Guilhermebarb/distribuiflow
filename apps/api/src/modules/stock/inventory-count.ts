import { Body, Controller, Get, Injectable, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, Dec } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { StockService } from './stock.service';

/**
 * Contagem de inventário pelo celular.
 *  - Cada leitura é um lançamento que SOMA na contagem do item (várias pessoas contando ao mesmo tempo).
 *  - Idempotente por `clientRef` (fila offline do celular pode reenviar sem contar em dobro).
 *  - Desfazer = lançamento negativo ligado ao original (uma vez só).
 *  - Guarda o saldo do sistema no momento da contagem (`balanceAtCount`): a aprovação ajusta pela diferença
 *    contado − saldo naquele momento, preservando as vendas feitas depois.
 *  - Contagem às cegas: a lista do celular não traz o saldo do sistema.
 */
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;
type EntryInput = { productId: string; quantity: string; unitCode?: string; unitQty?: string; clientRef: string; addIfMissing?: boolean; undoOfId?: string };

@Injectable()
export class InventoryCountService {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService, private readonly audit: AuditService) {}

  async open(tenantId: string) {
    const invs = await this.prisma.inventory.findMany({ where: { tenantId, status: 'OPEN' }, orderBy: { createdAt: 'desc' }, include: { items: { select: { countedQty: true } } } });
    const whs = await this.prisma.warehouse.findMany({ where: { tenantId, id: { in: invs.map((i) => i.warehouseId) } }, select: { id: true, name: true } });
    return invs.map((i) => ({
      id: i.id, number: i.number, description: i.description, createdAt: i.createdAt, warehouse: whs.find((w) => w.id === i.warehouseId)?.name,
      total: i.items.length, counted: i.items.filter((x) => x.countedQty !== null).length,
    }));
  }

  /** Lista para o celular (sem saldo do sistema), com embalagens e códigos de barras para leitura offline. */
  async sheet(tenantId: string, id: string) {
    const inv = await this.prisma.inventory.findFirst({ where: { id, tenantId }, include: { items: true } });
    if (!inv) throw new NotFound('Inventário');
    const products = await this.prisma.product.findMany({
      where: { tenantId, id: { in: inv.items.map((i) => i.productId) } },
      select: { id: true, sku: true, description: true, baseUnit: true, units: { where: { active: true }, select: { id: true, code: true, name: true, factor: true } }, barcodes: { select: { code: true, productUnitId: true } } },
    });
    const pm = new Map(products.map((p) => [p.id, p]));
    return {
      id: inv.id, number: inv.number, description: inv.description, status: inv.status,
      items: inv.items.map((i) => {
        const p = pm.get(i.productId)!;
        return {
          productId: i.productId, sku: p.sku, description: p.description, baseUnit: p.baseUnit, countedQty: i.countedQty,
          units: p.units.map((u) => ({ code: u.code, name: u.name, factor: u.factor })),
          barcodes: p.barcodes.map((b) => ({ code: b.code, unitCode: p.units.find((u) => u.id === b.productUnitId)?.code ?? p.baseUnit })),
        };
      }).sort((a, b) => a.description.localeCompare(b.description, 'pt-BR')),
    };
  }

  async entry(ctx: Ctx, id: string, input: EntryInput) {
    const prev = await this.prisma.inventoryCountEntry.findUnique({ where: { tenantId_clientRef: { tenantId: ctx.tenantId, clientRef: input.clientRef } } });
    if (prev) return this.itemState(ctx.tenantId, id, prev.productId, prev.id, true);
    try {
      return await this.prisma.tx(async (tx) => {
        const locked = await tx.$queryRaw<{ status: string; warehouseId: string }[]>`SELECT "status", "warehouseId" FROM inventories WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR SHARE`;
        if (!locked.length) throw new NotFound('Inventário');
        if (locked[0].status !== 'OPEN') throw new BusinessError('INVENTORY_LOCKED', 'Este inventário não está mais aberto para contagem');
        const wh = locked[0].warehouseId;
        let qty = D(input.quantity);
        let undo: Prisma.InventoryCountEntryGetPayload<{}> | null = null;
        if (input.undoOfId) {
          undo = await tx.inventoryCountEntry.findFirst({ where: { id: input.undoOfId, tenantId: ctx.tenantId, inventoryId: id } });
          if (!undo || undo.undoOfId || undo.quantity.lte(0)) throw new NotFound('Contagem');
          qty = undo.quantity.negated();
          input.productId = undo.productId;
        } else if (qty.lte(0)) throw new BusinessError('INVALID_QTY', 'Quantidade deve ser maior que zero');

        let item = await tx.inventoryItem.findFirst({ where: { inventoryId: id, productId: input.productId, tenantId: ctx.tenantId } });
        if (!item) {
          if (!input.addIfMissing) throw new BusinessError('ITEM_NOT_IN_INVENTORY', 'Produto fora deste inventário');
          const p = await tx.product.findFirst({ where: { id: input.productId, tenantId: ctx.tenantId, active: true } });
          if (!p) throw new NotFound('Produto');
          item = await tx.inventoryItem.create({ data: { tenantId: ctx.tenantId, inventoryId: id, productId: p.id, systemQty: await this.stock.balanceOf(tx, ctx.tenantId, p.id, wh) } });
        }
        // Soma atômica (vários celulares ao mesmo tempo)
        const balance = await this.stock.balanceOf(tx, ctx.tenantId, input.productId, wh);
        const upd = await tx.$queryRaw<{ countedQty: Dec }[]>`
          UPDATE inventory_items SET "countedQty" = COALESCE("countedQty", 0) + ${qty}, "countedAt" = now(), "countedById" = ${ctx.userId}, "balanceAtCount" = ${balance}
          WHERE "id" = ${item.id} RETURNING "countedQty"`;
        if (D(upd[0].countedQty).isNegative()) throw new BusinessError('INVALID_QTY', 'A contagem ficaria negativa');
        const e = await tx.inventoryCountEntry.create({
          data: {
            tenantId: ctx.tenantId, inventoryId: id, productId: input.productId, quantity: qty, clientRef: input.clientRef, userId: ctx.userId, undoOfId: undo?.id,
            unitCode: undo ? undo.unitCode : input.unitCode, unitQty: undo ? undo.unitQty?.negated() : input.unitQty ? D(input.unitQty) : null,
          },
        });
        return { entryId: e.id, productId: input.productId, quantity: qty, countedQty: D(upd[0].countedQty), duplicate: false };
      });
    } catch (e: any) {
      // Mesmo clientRef enviado em paralelo (fila + nova tentativa): devolve o lançamento que ficou.
      if (e?.code === 'P2002') {
        const again = await this.prisma.inventoryCountEntry.findUnique({ where: { tenantId_clientRef: { tenantId: ctx.tenantId, clientRef: input.clientRef } } });
        if (again) return this.itemState(ctx.tenantId, id, again.productId, again.id, true);
        throw new BusinessError('ALREADY_UNDONE', 'Esta contagem já foi desfeita');
      }
      throw e;
    }
  }

  private async itemState(tenantId: string, inventoryId: string, productId: string, entryId: string, duplicate: boolean) {
    const [item, e] = await Promise.all([
      this.prisma.inventoryItem.findFirst({ where: { inventoryId, productId, tenantId } }),
      this.prisma.inventoryCountEntry.findUniqueOrThrow({ where: { id: entryId } }),
    ]);
    return { entryId, productId, quantity: e.quantity, countedQty: item?.countedQty ?? null, duplicate };
  }

  /** Últimos lançamentos (para conferir e desfazer). */
  async entries(tenantId: string, id: string, userId?: string) {
    const rows = await this.prisma.inventoryCountEntry.findMany({ where: { tenantId, inventoryId: id, ...(userId ? { userId } : {}) }, orderBy: { createdAt: 'desc' }, take: 50 });
    const [products, users, undone] = await Promise.all([
      this.prisma.product.findMany({ where: { tenantId, id: { in: rows.map((r) => r.productId) } }, select: { id: true, description: true, baseUnit: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } }),
      this.prisma.inventoryCountEntry.findMany({ where: { tenantId, undoOfId: { in: rows.map((r) => r.id) } }, select: { undoOfId: true } }),
    ]);
    const undoneIds = new Set(undone.map((u) => u.undoOfId));
    return rows.map((r) => ({
      ...r, product: products.find((p) => p.id === r.productId), userName: users.find((u) => u.id === r.userId)?.name, undone: undoneIds.has(r.id),
    }));
  }
}

const zQty = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/, 'Quantidade inválida');
const entrySchema = z.object({
  productId: z.string().max(64), quantity: zQty, unitCode: z.string().max(10).optional(), unitQty: zQty.optional(),
  clientRef: z.string().min(6).max(80), addIfMissing: z.boolean().optional(), undoOfId: z.string().max(64).optional(),
});

@ApiTags('Estoque')
@Controller('stock/count')
export class InventoryCountController {
  constructor(private readonly count: InventoryCountService) {}

  @Get('open')
  @Perms('stock.inventory')
  open(@Ctx() ctx: RequestContext) { return this.count.open(ctx.tenantId); }

  @Get(':id')
  @Perms('stock.inventory')
  sheet(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.count.sheet(ctx.tenantId, id); }

  @Post(':id/entries')
  @Perms('stock.inventory')
  @ZBody(entrySchema)
  entry(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof entrySchema>) { return this.count.entry(ctx, id, body); }

  @Get(':id/entries')
  @Perms('stock.inventory')
  entries(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.count.entries(ctx.tenantId, id); }
}
