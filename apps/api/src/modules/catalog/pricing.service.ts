import { Injectable } from '@nestjs/common';
import { Product, ProductUnit, Promotion } from '@prisma/client';
import { D, Dec, money } from '../../common/money';
import { Tx } from '../../prisma/prisma.service';

/** Promoções vigentes (ativas e dentro do período). */
export function activePromotionsWhere(tenantId: string, productIds?: string[], now = new Date()) {
  return {
    tenantId, active: true, ...(productIds ? { productId: { in: productIds } } : {}),
    AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gte: now } }] }],
  };
}

/**
 * Resolve o preço de venda por embalagem. Base:
 *  1. Tabela de preços do cliente (preço por unidade base × fator)
 *  2. Preço específico da embalagem (ProductUnit.salePrice)
 *  3. Preço de atacado, se a quantidade base atingir o mínimo
 *  4. Preço de venda padrão × fator
 * Depois, promoções vigentes (por período e/ou a partir de uma quantidade): vale o MENOR preço.
 */
@Injectable()
export class PricingService {
  async resolve(
    tx: Tx,
    tenantId: string,
    product: Product,
    unit: Pick<ProductUnit, 'factor' | 'salePrice'>,
    baseQuantity: Dec,
    customerPriceListId?: string | null,
    /** Promoções já carregadas (catálogos grandes); sem isso, consulta as do produto. */
    preloaded?: Promotion[],
  ): Promise<{ unitPrice: Dec; source: string; promotion?: string }> {
    const base = await this.basePrice(tx, tenantId, product, unit, baseQuantity, customerPriceListId);
    const promos = preloaded
      ? preloaded.filter((p) => p.productId === product.id)
      : await tx.promotion.findMany({ where: { ...activePromotionsWhere(tenantId, [product.id]) } });
    const eligible = promos.filter((p) => D(p.minBaseQty).lte(baseQuantity));
    if (!eligible.length) return base;
    const best = eligible.reduce((a, b) => (D(b.price).lt(a.price) ? b : a));
    const promoPrice = money(D(best.price).times(unit.factor));
    return promoPrice.lt(base.unitPrice) ? { unitPrice: promoPrice, source: 'PROMOTION', promotion: best.name } : base;
  }

  private async basePrice(tx: Tx, tenantId: string, product: Product, unit: Pick<ProductUnit, 'factor' | 'salePrice'>, baseQuantity: Dec, customerPriceListId?: string | null) {
    if (customerPriceListId) {
      const p = await tx.productPrice.findFirst({ where: { tenantId, priceListId: customerPriceListId, productId: product.id, priceList: { active: true } } });
      if (p) return { unitPrice: money(p.price.times(unit.factor)), source: 'PRICE_LIST' };
    }
    if (unit.salePrice) return { unitPrice: money(unit.salePrice), source: 'UNIT' };
    if (product.wholesalePrice && product.wholesaleMinQty && baseQuantity.gte(product.wholesaleMinQty)) {
      return { unitPrice: money(product.wholesalePrice.times(unit.factor)), source: 'WHOLESALE' };
    }
    return { unitPrice: money(D(product.salePrice).times(unit.factor)), source: 'DEFAULT' };
  }
}
