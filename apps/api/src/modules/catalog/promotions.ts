import { Body, Controller, Delete, Get, Injectable, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, Dec } from '../../common/money';
import { ZBody, zPositiveDecimal } from '../../common/zod';
import { PrismaService, Tx } from '../../prisma/prisma.service';

/**
 * Combos/kits: o kit não tem estoque próprio. Vender ou reservar baixa os componentes, e a disponibilidade do
 * kit é o menor "quantos kits cabem" entre os componentes.
 */
@Injectable()
export class KitsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** Expande itens: kits viram componentes (quantidade base × quantidade do componente). Itens comuns passam iguais. */
  async expand<T extends { productId: string; baseQuantity: Dec; description?: string }>(tx: Tx, tenantId: string, items: T[]) {
    const ids = [...new Set(items.map((i) => i.productId))];
    const kits = await tx.product.findMany({ where: { tenantId, id: { in: ids }, isKit: true }, select: { id: true } });
    if (!kits.length) return items.map((i) => ({ productId: i.productId, baseQuantity: i.baseQuantity, description: i.description ?? '', fromKit: null as string | null }));
    const comps = await tx.productKitItem.findMany({ where: { tenantId, kitId: { in: kits.map((k) => k.id) } } });
    const compProducts = await tx.product.findMany({ where: { tenantId, id: { in: comps.map((c) => c.componentId) } }, select: { id: true, description: true } });
    const out: { productId: string; baseQuantity: Dec; description: string; fromKit: string | null }[] = [];
    for (const i of items) {
      if (!kits.some((k) => k.id === i.productId)) { out.push({ productId: i.productId, baseQuantity: i.baseQuantity, description: i.description ?? '', fromKit: null }); continue; }
      const mine = comps.filter((c) => c.kitId === i.productId);
      if (!mine.length) throw new BusinessError('KIT_EMPTY', `O combo "${i.description ?? ''}" não tem componentes cadastrados.`);
      for (const c of mine) out.push({ productId: c.componentId, baseQuantity: D(i.baseQuantity).times(c.quantity), description: compProducts.find((p) => p.id === c.componentId)?.description ?? '', fromKit: i.productId });
    }
    return out;
  }

  /** Quantos kits (em unidade base) cabem no estoque livre de um depósito. */
  async availability(tx: Tx | PrismaService, tenantId: string, kitIds: string[], warehouseId?: string) {
    const res = new Map<string, Dec>();
    if (!kitIds.length) return res;
    const comps = await tx.productKitItem.findMany({ where: { tenantId, kitId: { in: kitIds } } });
    const balances = await tx.stockBalance.findMany({ where: { tenantId, productId: { in: comps.map((c) => c.componentId) }, ...(warehouseId ? { warehouseId } : {}) } });
    for (const k of kitIds) {
      const mine = comps.filter((c) => c.kitId === k);
      if (!mine.length) { res.set(k, D(0)); continue; }
      let min: Dec | null = null;
      for (const c of mine) {
        const free = balances.filter((b) => b.productId === c.componentId).reduce((a, b) => a.plus(b.quantity).minus(b.reserved), D(0));
        const fits = D(Math.floor(Number(free.dividedBy(c.quantity))));
        min = min === null || fits.lt(min) ? fits : min;
      }
      res.set(k, min && min.gt(0) ? min : D(0));
    }
    return res;
  }

  async get(tenantId: string, kitId: string) {
    const p = await this.prisma.product.findFirst({ where: { id: kitId, tenantId } });
    if (!p) throw new NotFound('Produto');
    const comps = await this.prisma.productKitItem.findMany({ where: { tenantId, kitId } });
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: comps.map((c) => c.componentId) } }, select: { id: true, sku: true, description: true, baseUnit: true, costPrice: true } });
    const avail = p.isKit ? (await this.availability(this.prisma, tenantId, [kitId])).get(kitId) ?? D(0) : null;
    const cost = comps.reduce((a, c) => a.plus(D(products.find((x) => x.id === c.componentId)?.costPrice ?? 0).times(c.quantity)), D(0));
    return {
      isKit: p.isKit, available: avail, estimatedCost: cost.toDecimalPlaces(2),
      components: comps.map((c) => ({ ...products.find((x) => x.id === c.componentId), productId: c.componentId, quantity: c.quantity })),
    };
  }

  async set(ctx: RequestContext, kitId: string, components: { productId: string; quantity: string }[]) {
    const p = await this.prisma.product.findFirst({ where: { id: kitId, tenantId: ctx.tenantId } });
    if (!p) throw new NotFound('Produto');
    if (new Set(components.map((c) => c.productId)).size !== components.length) throw new BusinessError('KIT_DUPLICATE', 'Componente repetido no combo.');
    if (components.some((c) => c.productId === kitId)) throw new BusinessError('KIT_SELF', 'O combo não pode conter ele mesmo.');
    const comps = await this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: components.map((c) => c.productId) } } });
    for (const c of components) {
      const cp = comps.find((x) => x.id === c.productId);
      if (!cp || !cp.active) throw new NotFound('Componente');
      if (cp.isKit) throw new BusinessError('KIT_NESTED', `"${cp.description}" já é um combo: use os produtos dele diretamente.`);
    }
    if (components.length && !p.isKit) {
      const stock = await this.prisma.stockBalance.findFirst({ where: { tenantId: ctx.tenantId, productId: kitId, NOT: { quantity: 0 } } });
      if (stock) throw new BusinessError('KIT_HAS_STOCK', 'Este produto tem estoque próprio. Zere o estoque (ajuste) antes de transformá-lo em combo.');
    }
    await this.prisma.tx(async (tx) => {
      await tx.productKitItem.deleteMany({ where: { tenantId: ctx.tenantId, kitId } });
      if (components.length) await tx.productKitItem.createMany({ data: components.map((c) => ({ tenantId: ctx.tenantId, kitId, componentId: c.productId, quantity: D(c.quantity) })) });
      await tx.product.update({ where: { id: kitId }, data: { isKit: components.length > 0, tracksLots: components.length > 0 ? false : undefined } });
    });
    await this.audit.log(ctx, 'product.kit', 'product', kitId, { components: components.length });
    return this.get(ctx.tenantId, kitId);
  }
}

@Injectable()
export class PromotionsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(tenantId: string, q: { productId?: string; status?: string }) {
    const now = new Date();
    const rows = await this.prisma.promotion.findMany({ where: { tenantId, ...(q.productId ? { productId: q.productId } : {}) }, orderBy: [{ active: 'desc' }, { createdAt: 'desc' }], take: 500 });
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: rows.map((r) => r.productId) } }, select: { id: true, sku: true, description: true, baseUnit: true, salePrice: true } });
    const out = rows.map((r) => {
      const status = !r.active ? 'INACTIVE' : r.startsAt && r.startsAt > now ? 'SCHEDULED' : r.endsAt && r.endsAt < now ? 'ENDED' : 'ACTIVE';
      return { ...r, status, product: products.find((p) => p.id === r.productId) ?? null };
    });
    return q.status ? out.filter((r) => r.status === q.status) : out;
  }

  private validate(input: { kind: string; price: string; minBaseQty?: string | null; startsAt?: string | null; endsAt?: string | null }) {
    if (input.kind === 'QTY' && (!input.minBaseQty || D(input.minBaseQty).lte(1))) throw new BusinessError('PROMO_QTY', 'Informe a partir de quantas unidades vale o preço (mais de 1).');
    if (input.startsAt && input.endsAt && new Date(input.endsAt) < new Date(input.startsAt)) throw new BusinessError('PROMO_PERIOD', 'A data final é anterior à inicial.');
  }

  async create(ctx: RequestContext, input: { name: string; productId: string; kind: 'PRICE' | 'QTY'; price: string; minBaseQty?: string | null; startsAt?: string | null; endsAt?: string | null }) {
    this.validate(input);
    const p = await this.prisma.product.findFirst({ where: { id: input.productId, tenantId: ctx.tenantId } });
    if (!p) throw new NotFound('Produto');
    const r = await this.prisma.promotion.create({
      data: {
        tenantId: ctx.tenantId, name: input.name.trim(), productId: p.id, kind: input.kind, price: D(input.price),
        minBaseQty: input.kind === 'QTY' ? D(input.minBaseQty!) : D(1), startsAt: input.startsAt ? new Date(input.startsAt) : null, endsAt: input.endsAt ? new Date(input.endsAt) : null,
      },
    });
    await this.audit.log(ctx, 'promotion.create', 'promotion', r.id, { product: p.sku, kind: input.kind, price: input.price, minBaseQty: input.minBaseQty });
    return r;
  }

  async update(ctx: RequestContext, id: string, input: Partial<{ name: string; price: string; minBaseQty: string | null; startsAt: string | null; endsAt: string | null; active: boolean }>) {
    const cur = await this.prisma.promotion.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!cur) throw new NotFound('Promoção');
    this.validate({ kind: cur.kind, price: input.price ?? cur.price.toString(), minBaseQty: input.minBaseQty !== undefined ? input.minBaseQty : cur.minBaseQty.toString(), startsAt: input.startsAt !== undefined ? input.startsAt : cur.startsAt?.toISOString(), endsAt: input.endsAt !== undefined ? input.endsAt : cur.endsAt?.toISOString() });
    const data: Prisma.PromotionUpdateInput = {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}), ...(input.price !== undefined ? { price: D(input.price) } : {}),
      ...(input.minBaseQty !== undefined && cur.kind === 'QTY' ? { minBaseQty: D(input.minBaseQty ?? 1) } : {}),
      ...(input.startsAt !== undefined ? { startsAt: input.startsAt ? new Date(input.startsAt) : null } : {}), ...(input.endsAt !== undefined ? { endsAt: input.endsAt ? new Date(input.endsAt) : null } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
    };
    const r = await this.prisma.promotion.update({ where: { id }, data });
    await this.audit.log(ctx, 'promotion.update', 'promotion', id, input);
    return r;
  }

  async remove(ctx: RequestContext, id: string) {
    const r = await this.prisma.promotion.deleteMany({ where: { id, tenantId: ctx.tenantId } });
    if (!r.count) throw new NotFound('Promoção');
    await this.audit.log(ctx, 'promotion.delete', 'promotion', id, {});
    return { ok: true };
  }
}

const promoSchema = z.object({
  name: z.string().trim().min(2).max(80),
  productId: z.string().max(64),
  kind: z.enum(['PRICE', 'QTY']),
  price: zPositiveDecimal,
  minBaseQty: zPositiveDecimal.nullish(),
  startsAt: z.string().datetime({ offset: true }).nullish(),
  endsAt: z.string().datetime({ offset: true }).nullish(),
});
const promoUpdate = promoSchema.omit({ productId: true, kind: true }).partial().extend({ active: z.boolean().optional() });
const kitSchema = z.object({ components: z.array(z.object({ productId: z.string().max(64), quantity: zPositiveDecimal })).max(30) });

@ApiTags('Promoções e combos')
@Controller()
export class PromotionsController {
  constructor(private readonly promos: PromotionsService, private readonly kits: KitsService) {}

  @Get('promotions')
  @Perms('products.view')
  list(@Ctx() ctx: RequestContext, @Query('productId') productId?: string, @Query('status') status?: string) {
    return this.promos.list(ctx.tenantId, { productId, status });
  }

  @Post('promotions')
  @Perms('products.price')
  @ZBody(promoSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof promoSchema>) {
    return this.promos.create(ctx, body);
  }

  @Patch('promotions/:id')
  @Perms('products.price')
  @ZBody(promoUpdate)
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof promoUpdate>) {
    return this.promos.update(ctx, id, body);
  }

  @Delete('promotions/:id')
  @Perms('products.price')
  remove(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.promos.remove(ctx, id);
  }

  @Get('products/:id/kit')
  @Perms('products.view')
  kit(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.kits.get(ctx.tenantId, id);
  }

  @Put('products/:id/kit')
  @Perms('products.manage')
  @ZBody(kitSchema)
  setKit(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof kitSchema>) {
    return this.kits.set(ctx, id, body.components);
  }
}
