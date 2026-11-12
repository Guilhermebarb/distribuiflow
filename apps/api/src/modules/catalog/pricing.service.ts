import { Injectable } from '@nestjs/common';
import { Product, ProductUnit } from '@prisma/client';
import { D, Dec, money } from '../../common/money';
import { Tx } from '../../prisma/prisma.service';

/**
 * Resolve o preço de venda por embalagem. Prioridade:
 *  1. Tabela de preços do cliente (preço por unidade base × fator)
 *  2. Preço específico da embalagem (ProductUnit.salePrice)
 *  3. Preço de atacado, se a quantidade base atingir o mínimo
 *  4. Preço de venda padrão × fator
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
  ): Promise<{ unitPrice: Dec; source: string }> {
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
