import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { D } from '../../common/money';
import { ZQuery } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Sugestão de compra: quanto comprar de cada produto para cobrir os próximos dias.
 *   venda média por dia = vendas (saídas de venda − devoluções de clientes) dos últimos N dias ÷ N
 *   alvo = maior entre o estoque mínimo e (venda média × dias de cobertura), limitado ao estoque máximo se houver
 *   sugerido = alvo − (estoque disponível + pedidos de compra ainda não recebidos)
 * Arredonda para a maior embalagem de compra (ex.: caixa com 12) e agrupa pelo fornecedor principal.
 */
export const suggestionQuery = z.object({
  coverDays: z.coerce.number().int().min(1).max(120).default(15),
  historyDays: z.coerce.number().int().min(7).max(180).default(30),
  supplierId: z.string().max(64).optional(),
});

export type SuggestionItem = {
  productId: string; sku: string; description: string; baseUnit: string;
  stock: string; pending: string; minStock: string; dailySales: string; daysLeft: number | null;
  unitCode: string; factor: string; quantity: number; baseQuantity: string; unitPrice: string; total: string;
  reason: 'below_min' | 'running_out';
};

export function roundUp(baseNeeded: number, factor: number) {
  if (baseNeeded <= 0 || factor <= 0) return 0;
  return Math.ceil(Number((baseNeeded / factor).toFixed(6)));
}

@ApiTags('Compras')
@Controller('purchase-suggestions')
export class PurchaseSuggestionsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Perms('purchases.view')
  @ZQuery(suggestionQuery)
  async suggest(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof suggestionQuery>) {
    const tenantId = ctx.tenantId;
    const since = new Date(Date.now() - q.historyDays * 86400_000);
    const [products, balances, sales, pendingItems, suppliers] = await Promise.all([
      this.prisma.product.findMany({
        where: { tenantId, active: true, isKit: false, ...(q.supplierId ? { mainSupplierId: q.supplierId } : {}) },
        select: { id: true, sku: true, description: true, baseUnit: true, minStock: true, maxStock: true, costPrice: true, mainSupplierId: true, units: { where: { active: true, forPurchase: true }, select: { code: true, factor: true } } },
      }),
      this.prisma.stockBalance.groupBy({ by: ['productId'], where: { tenantId }, _sum: { quantity: true, reserved: true } }),
      this.prisma.stockMovement.groupBy({ by: ['productId', 'type'], where: { tenantId, createdAt: { gte: since }, type: { in: ['SALE_OUT', 'CUSTOMER_RETURN'] } }, _sum: { quantity: true } }),
      this.prisma.purchaseOrderItem.findMany({
        where: { tenantId, purchaseOrder: { status: { in: ['DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED'] } } },
        select: { productId: true, baseQuantity: true, receivedBaseQuantity: true },
      }),
      this.prisma.supplier.findMany({ where: { tenantId }, select: { id: true, name: true } }),
    ]);

    const stock = new Map(balances.map((b) => [b.productId, D(b._sum.quantity ?? 0).minus(b._sum.reserved ?? 0)]));
    const sold = new Map<string, ReturnType<typeof D>>();
    for (const s of sales) {
      // SALE_OUT é negativo; devolução de cliente (positiva) desconta da venda
      const v = D(s._sum.quantity ?? 0).negated();
      sold.set(s.productId, (sold.get(s.productId) ?? D(0)).plus(v));
    }
    const pending = new Map<string, ReturnType<typeof D>>();
    for (const it of pendingItems) {
      const left = D(it.baseQuantity).minus(it.receivedBaseQuantity);
      if (left.gt(0)) pending.set(it.productId, (pending.get(it.productId) ?? D(0)).plus(left));
    }
    const supplierName = new Map(suppliers.map((s) => [s.id, s.name]));

    const groups = new Map<string, { supplierId: string | null; supplierName: string; items: SuggestionItem[]; total: number }>();
    for (const p of products) {
      const st = stock.get(p.id) ?? D(0);
      const pe = pending.get(p.id) ?? D(0);
      const daily = Math.max(0, Number((sold.get(p.id) ?? D(0)).div(q.historyDays)));
      const min = Number(p.minStock);
      let target = Math.max(min, daily * q.coverDays);
      if (p.maxStock && Number(p.maxStock) > 0) target = Math.min(target, Number(p.maxStock));
      const need = target - Number(st) - Number(pe);
      if (need <= 0.0005) continue;
      const unit = [...p.units].sort((a, b) => Number(b.factor) - Number(a.factor))[0] ?? { code: p.baseUnit, factor: D(1) };
      const factor = Number(unit.factor);
      const qty = roundUp(need, factor);
      if (qty <= 0) continue;
      const unitPrice = D(p.costPrice).times(factor);
      const item: SuggestionItem = {
        productId: p.id, sku: p.sku, description: p.description, baseUnit: p.baseUnit,
        stock: st.toFixed(3), pending: pe.toFixed(3), minStock: D(p.minStock).toFixed(3), dailySales: daily.toFixed(3),
        daysLeft: daily > 0 ? Math.floor(Number(st.plus(pe)) / daily) : null,
        unitCode: unit.code, factor: D(unit.factor).toString(), quantity: qty, baseQuantity: D(qty).times(factor).toFixed(3),
        unitPrice: unitPrice.toFixed(4), total: unitPrice.times(qty).toFixed(2),
        reason: Number(st.plus(pe)) < min ? 'below_min' : 'running_out',
      };
      const key = p.mainSupplierId ?? '';
      const g = groups.get(key) ?? { supplierId: p.mainSupplierId, supplierName: p.mainSupplierId ? supplierName.get(p.mainSupplierId) ?? 'Fornecedor' : 'Sem fornecedor principal', items: [], total: 0 };
      g.items.push(item);
      g.total += Number(item.total);
      groups.set(key, g);
    }
    const list = [...groups.values()]
      .map((g) => ({ ...g, total: g.total.toFixed(2), items: g.items.sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999)) }))
      .sort((a, b) => (a.supplierId ? 0 : 1) - (b.supplierId ? 0 : 1) || a.supplierName.localeCompare(b.supplierName));
    return { coverDays: q.coverDays, historyDays: q.historyDays, groups: list, products: list.reduce((n, g) => n + g.items.length, 0) };
  }
}
