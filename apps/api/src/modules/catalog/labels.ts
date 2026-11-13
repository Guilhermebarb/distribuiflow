import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { NotFound } from '../../common/errors';
import { D } from '../../common/money';
import { ZBody, ZQuery } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { activePromotionsWhere, PricingService } from './pricing.service';

/**
 * Etiquetas de gôndola e de produto. O servidor devolve os dados (preço calculado pela mesma regra do PDV,
 * promoção ativa, preço por embalagem, código de barras); a montagem e a impressão ficam no navegador.
 */
@Injectable()
export class LabelsService {
  constructor(private readonly prisma: PrismaService, private readonly pricing: PricingService) {}

  async data(tenantId: string, productIds: string[]) {
    const ids = [...new Set(productIds)];
    const [products, promos, company] = await Promise.all([
      this.prisma.product.findMany({ where: { tenantId, id: { in: ids } }, include: { units: { where: { active: true } }, barcodes: true } }),
      this.prisma.promotion.findMany({ where: activePromotionsWhere(tenantId, ids) }),
      this.prisma.company.findUnique({ where: { tenantId }, select: { tradeName: true, legalName: true } }),
    ]);
    const out: Record<string, any>[] = [];
    for (const p of products) {
      const baseUnit = p.units.find((u) => u.code === p.baseUnit) ?? { factor: D(1), salePrice: null };
      const regular = await this.pricing.resolve(this.prisma as any, tenantId, p, baseUnit, D(1), null, []);
      const mine = promos.filter((x) => x.productId === p.id);
      const withPromo = await this.pricing.resolve(this.prisma as any, tenantId, p, baseUnit, D(1), null, mine);
      const qty = mine.filter((x) => D(x.minBaseQty).gt(1)).sort((a, b) => Number(a.price) - Number(b.price))[0];
      const promo = withPromo.source === 'PROMOTION' ? mine.find((x) => x.name === withPromo.promotion) : undefined;
      const units = [];
      for (const u of p.units.filter((x) => x.forSale && D(x.factor).gt(1)).sort((a, b) => Number(a.factor) - Number(b.factor))) {
        const r = await this.pricing.resolve(this.prisma as any, tenantId, p, u, D(u.factor), null, []);
        units.push({ code: u.code, name: u.name, factor: u.factor, price: r.unitPrice });
      }
      const barcode = p.barcodes.find((b) => !b.productUnitId)?.code ?? p.barcodes[0]?.code ?? null;
      out.push({
        id: p.id, sku: p.sku, description: p.description, baseUnit: p.baseUnit, barcode,
        price: regular.unitPrice,
        promo: promo ? { price: withPromo.unitPrice, name: promo.name, endsAt: promo.endsAt } : null,
        qtyPromo: qty && (!promo || qty.id !== promo.id) ? { minQty: qty.minBaseQty, price: D(qty.price) } : null,
        wholesale: p.wholesalePrice && p.wholesaleMinQty ? { minQty: p.wholesaleMinQty, price: p.wholesalePrice } : null,
        units,
      });
    }
    // Mantém a ordem pedida
    return { company: company?.tradeName || company?.legalName || '', items: ids.map((id) => out.find((x) => x.id === id)).filter(Boolean) };
  }

  /** Produtos que precisam de etiqueta nova: preço mudou ou promoção começou/terminou/foi alterada desde `since`. */
  async changed(tenantId: string, since: Date) {
    const now = new Date();
    const [hist, promos] = await Promise.all([
      this.prisma.priceHistory.findMany({ where: { tenantId, field: { in: ['SALE', 'WHOLESALE'] }, createdAt: { gte: since } }, select: { productId: true, createdAt: true } }),
      this.prisma.promotion.findMany({
        where: { tenantId, OR: [{ updatedAt: { gte: since } }, { startsAt: { gte: since, lte: now } }, { endsAt: { gte: since, lte: now } }] },
        select: { productId: true, name: true },
      }),
    ]);
    const reasons = new Map<string, Set<string>>();
    const add = (id: string, r: string) => reasons.set(id, (reasons.get(id) ?? new Set()).add(r));
    hist.forEach((h) => add(h.productId, 'Preço alterado'));
    promos.forEach((p) => add(p.productId, `Promoção: ${p.name}`));
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: [...reasons.keys()] }, active: true }, select: { id: true, sku: true, description: true }, orderBy: { description: 'asc' } });
    return products.map((p) => ({ ...p, reasons: [...reasons.get(p.id)!] }));
  }

  async receipts(tenantId: string) {
    const r = await this.prisma.goodsReceipt.findMany({ where: { tenantId }, orderBy: { receivedAt: 'desc' }, take: 30, include: { purchaseOrder: { select: { number: true, supplierId: true } }, _count: { select: { items: true } } } });
    const sup = await this.prisma.supplier.findMany({ where: { tenantId, id: { in: r.map((x) => x.purchaseOrder.supplierId) } }, select: { id: true, name: true } });
    return r.map((x) => ({ id: x.id, number: x.number, receivedAt: x.receivedAt, invoiceNumber: x.invoiceNumber, purchaseNumber: x.purchaseOrder.number, supplier: sup.find((s) => s.id === x.purchaseOrder.supplierId)?.name, items: x._count.items }));
  }

  async receiptItems(tenantId: string, id: string) {
    const r = await this.prisma.goodsReceipt.findFirst({ where: { id, tenantId }, include: { items: true } });
    if (!r) throw new NotFound('Recebimento');
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: r.items.map((i) => i.productId) } }, select: { id: true, sku: true, description: true } });
    const qty = new Map<string, number>();
    for (const i of r.items) qty.set(i.productId, (qty.get(i.productId) ?? 0) + Number(i.baseQuantity));
    return products.map((p) => ({ ...p, quantity: Math.ceil(qty.get(p.id) ?? 1) }));
  }
}

const dataSchema = z.object({ productIds: z.array(z.string().max(64)).min(1).max(500) });
const sinceSchema = z.object({ since: z.string().datetime({ offset: true }) });

@ApiTags('Etiquetas')
@Controller('labels')
export class LabelsController {
  constructor(private readonly labels: LabelsService) {}

  @Post('data')
  @HttpCode(200)
  @Perms('products.view')
  @ZBody(dataSchema)
  data(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof dataSchema>) { return this.labels.data(ctx.tenantId, body.productIds); }

  @Get('changed')
  @Perms('products.view')
  @ZQuery(sinceSchema)
  changed(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof sinceSchema>) { return this.labels.changed(ctx.tenantId, new Date(q.since)); }

  @Get('receipts')
  @Perms('products.view')
  receipts(@Ctx() ctx: RequestContext) { return this.labels.receipts(ctx.tenantId); }

  @Get('receipts/:id')
  @Perms('products.view')
  receiptItems(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.labels.receiptItems(ctx.tenantId, id); }
}
