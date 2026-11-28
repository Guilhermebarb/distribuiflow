import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { parseCsv, sendCsv, toCsv } from '../../common/csv';
import { rowsFromUpload, sendXlsx, toXlsx, XlsxColumn } from '../../common/xlsx';
import { FilesService } from '../files/files';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { D, money, unitCost } from '../../common/money';
import { ZBody, ZQuery, zDecimal, zNonNegDecimal, zPage, zPositiveDecimal } from '../../common/zod';
import { activePromotionsWhere } from './pricing.service';
import { KitsService } from './promotions';
import { BarcodeInfoService } from './barcode-info';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { PlanService } from '../tenancy/plan.service';

const unitSchema = z.object({
  code: z.string().min(1).max(10).transform((s) => s.toUpperCase()),
  name: z.string().min(1).max(60),
  factor: zPositiveDecimal,
  forSale: z.boolean().default(true),
  forPurchase: z.boolean().default(true),
  salePrice: zNonNegDecimal.nullish(),
  barcode: z.string().max(30).optional(),
});
/**
 * Dados fiscais do produto (sobrepõem a parametrização geral só neste item, definidos com o contador):
 *  - CFOP e CST/CSOSN próprios (ex.: gás de cozinha com ICMS monofásico);
 *  - grupo de combustível da ANP (gás GLP: código 210203001, percentuais e valor de partida; unidade tributável em kg).
 */
export const productFiscalSchema = z.object({
  cfopNfce: z.string().regex(/^\d{4}$/, 'CFOP com 4 dígitos').nullish(),
  cfopNfe: z.string().regex(/^\d{4}$/, 'CFOP com 4 dígitos').nullish(),
  icmsSituacaoTributaria: z.string().regex(/^\d{2,3}$/, 'CST/CSOSN com 2 ou 3 dígitos').nullish(),
  anp: z.object({
    codigo: z.string().regex(/^\d{9}$/, 'Código ANP com 9 dígitos'),
    descricao: z.string().trim().min(2).max(95),
    percentualGlp: zNonNegDecimal.nullish(),
    percentualGasNaturalNacional: zNonNegDecimal.nullish(),
    percentualGasNaturalImportado: zNonNegDecimal.nullish(),
    valorPartida: zNonNegDecimal.nullish(),
    /** Quilos por unidade vendida (botijão P13 = 13): a nota usa kg como unidade tributável. */
    kgPorUnidade: zNonNegDecimal.nullish(),
  }).nullish(),
}).nullish().transform((v) => (v === null ? Prisma.DbNull : v));

const productBase = {
  sku: z.string().min(1).max(40),
  description: z.string().min(2).max(200),
  categoryId: z.string().nullish(),
  brand: z.string().max(80).nullish(),
  mainSupplierId: z.string().nullish(),
  baseUnit: z.string().min(1).max(10).transform((s) => s.toUpperCase()),
  costPrice: zNonNegDecimal,
  salePrice: zNonNegDecimal,
  wholesalePrice: zNonNegDecimal.nullish(),
  wholesaleMinQty: zNonNegDecimal.nullish(),
  minStock: zNonNegDecimal.default('0'),
  maxStock: zNonNegDecimal.nullish(),
  location: z.string().max(60).nullish(),
  ncm: z.string().regex(/^\d{8}$/, 'NCM deve ter 8 dígitos').nullish(),
  cest: z.string().max(10).nullish(),
  fiscalOrigin: z.string().max(2).nullish(),
  fiscalData: productFiscalSchema,
  tracksLots: z.boolean().optional(),
  // Link externo (https) ou foto enviada pelo sistema (/api/files/...)
  imageUrl: z.string().max(500).refine((v) => /^https?:\/\//.test(v) || v.startsWith('/api/files/'), 'Endereço de imagem inválido').nullish(),
};
const createSchema = z.object({ ...productBase, barcodes: z.array(z.string().min(3).max(30)).default([]), units: z.array(unitSchema).default([]) });
const updateSchema = z.object(productBase).partial().extend({ active: z.boolean().optional(), priceChangeReason: z.string().max(200).optional() });
const listQuery = zPage.extend({ categoryId: z.string().optional(), active: z.enum(['true', 'false', 'all']).default('true') });
const bulkSchema = z.object({
  ids: z.array(z.string()).min(1).max(500),
  categoryId: z.string().nullish(),
  active: z.boolean().optional(),
  salePriceAdjustPercent: zDecimal.optional(),
  reason: z.string().min(3).max(200),
});
const importSchema = z.object({
  mapping: z.record(z.string().max(60), z.string().max(120)).nullish(),
  csv: z.string().min(10).max(2_000_000).optional(),
  /** Arquivo .xlsx ou .csv em base64 (até 5 MB). */
  file: z.string().max(7_000_000).optional(),
  fileName: z.string().max(200).optional(),
}).refine((v) => v.csv || v.file, 'Envie um arquivo .xlsx ou .csv');
const formatQuery = z.object({ format: z.enum(['csv', 'xlsx']).default('csv') });
/** Colunas da planilha de produtos (mesmas da exportação, para editar e reimportar). */
const PRODUCT_COLUMNS: XlsxColumn[] = [
  { key: 'sku', label: 'sku' }, { key: 'description', label: 'descricao', width: 40 }, { key: 'categoria', label: 'categoria' },
  { key: 'brand', label: 'marca' }, { key: 'baseUnit', label: 'unidade' }, { key: 'costPrice', label: 'custo', type: 'money' },
  { key: 'salePrice', label: 'preco', type: 'money' }, { key: 'wholesalePrice', label: 'preco_atacado', type: 'money' }, { key: 'minStock', label: 'estoque_minimo', type: 'number' },
  { key: 'stock', label: 'estoque_atual', type: 'number' }, { key: 'ncm', label: 'ncm' }, { key: 'codigo_barras', label: 'codigo_barras', width: 18 },
  { key: 'active', label: 'ativo' },
];
/** Número vindo de planilha ou CSV: "1.234,56" (Brasil) ou "1234.56". */
export function parseNumber(v?: string) {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
  return s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
}
const categorySchema = z.object({ name: z.string().min(2).max(60) });
const priceListSchema = z.object({ name: z.string().min(2).max(60), active: z.boolean().default(true) });
const priceListItems = z.object({ items: z.array(z.object({ productId: z.string(), price: zNonNegDecimal })).min(1) });

@ApiTags('Produtos')
@Controller('products')
export class ProductsController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly files: FilesService, private readonly kits: KitsService, private readonly barcodeInfo: BarcodeInfoService) {}

  /** Combos não têm estoque próprio: mostra quantos cabem no estoque livre dos componentes. */
  private async withKits<T extends { id: string; isKit?: boolean; stock: string }>(tenantId: string, rows: T[]) {
    const ids = rows.filter((r) => r.isKit).map((r) => r.id);
    if (!ids.length) return rows;
    const av = await this.kits.availability(this.prisma, tenantId, ids);
    return rows.map((r) => (r.isKit ? { ...r, stock: (av.get(r.id) ?? D(0)).toString() } : r));
  }

  private include = {
    category: { select: { id: true, name: true } },
    units: { where: { active: true }, orderBy: { factor: 'asc' as const } },
    barcodes: true,
    balances: { select: { quantity: true } },
  };

  private shape(p: any) {
    const stock = (p.balances ?? []).reduce((a: any, b: any) => a.plus(b.quantity), D(0));
    const margin = D(p.salePrice).gt(0) ? D(p.salePrice).minus(p.costPrice).dividedBy(p.salePrice).times(100).toDecimalPlaces(2) : D(0);
    const { balances, ...rest } = p;
    return { ...rest, stock: stock.toString(), marginPercent: margin.toString() };
  }

  @Get()
  @Perms('products.view')
  @ZQuery(listQuery)
  async list(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof listQuery>) {
    const where: Prisma.ProductWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.active === 'all' ? {} : { active: q.active === 'true' }),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.q
        ? { OR: [{ description: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }, { barcodes: { some: { code: q.q } } }, { brand: { contains: q.q, mode: 'insensitive' } }] }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.product.findMany({ where, include: this.include, orderBy: { description: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.product.count({ where }),
    ]);
    return { items: await this.withKits(ctx.tenantId, items.map((p) => this.shape(p))), total, page: q.page, pageSize: q.pageSize };
  }

  /** Busca rápida do PDV: código de barras (resolve embalagem) ou SKU exato. */
  /**
   * Catálogo para o PDV funcionar sem internet: produtos ativos com embalagens, códigos de barras, preços,
   * estoque e promoções vigentes. Sem custo nem margem (fica guardado no computador do caixa).
   */
  @Get('offline-catalog')
  @Perms('sales.create')
  async offlineCatalog(@Ctx() ctx: RequestContext) {
    const [items, promotions, settings] = await Promise.all([
      this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, active: true }, include: this.include, orderBy: { description: 'asc' } }),
      this.prisma.promotion.findMany({ where: activePromotionsWhere(ctx.tenantId), select: { productId: true, price: true, minBaseQty: true, name: true, endsAt: true } }),
      this.prisma.companySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { maxDiscountPercent: true } }),
    ]);
    const products = (await this.withKits(ctx.tenantId, items.map((p) => this.shape(p)))).map(({ costPrice, marginPercent, ...p }: any) => p);
    return {
      generatedAt: new Date().toISOString(), products, promotions,
      maxDiscountPercent: settings?.maxDiscountPercent.toString() ?? '0', canOverrideDiscount: ctx.permissions.has('sales.discount.override'),
    };
  }

  /**
   * Cadastro pelo código de barras: diz se o código já está cadastrado nesta empresa e, se não,
   * traz descrição, marca, NCM, CEST e embalagens das bases de produtos.
   */
  @Get('barcode-info')
  @Perms('products.manage')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async barcodeLookup(@Ctx() ctx: RequestContext, @Query('code') code: string) {
    const clean = String(code ?? '').trim();
    if (!clean) throw new BusinessError('CODE_REQUIRED', 'Informe o código de barras');
    const bc = await this.prisma.productBarcode.findUnique({ where: { tenantId_code: { tenantId: ctx.tenantId, code: clean } }, include: { product: { select: { id: true, sku: true, description: true } } } });
    if (bc) return { existing: bc.product, info: null };
    return { existing: null, info: await this.barcodeInfo.lookup(clean) };
  }

  /** Foto sugerida para o código (baixada pelo servidor só das bases conhecidas; nunca de endereço informado pelo usuário). */
  @Get('barcode-info/image')
  @Perms('products.manage')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async barcodeImage(@Query('code') code: string) {
    const info = await this.barcodeInfo.lookup(String(code ?? '').trim());
    return { data: info ? await this.barcodeInfo.image(info.imageUrl) : null };
  }

  @Get('lookup')
  @Perms('products.view')
  async lookup(@Ctx() ctx: RequestContext, @Query('code') code: string) {
    if (!code) throw new BusinessError('CODE_REQUIRED', 'Informe o código');
    const bc = await this.prisma.productBarcode.findUnique({ where: { tenantId_code: { tenantId: ctx.tenantId, code } }, include: { product: { include: this.include }, unit: true } });
    if (bc && bc.product.active) return { product: (await this.withKits(ctx.tenantId, [this.shape(bc.product)]))[0], unitCode: bc.unit?.code ?? bc.product.baseUnit };
    const p = await this.prisma.product.findFirst({ where: { tenantId: ctx.tenantId, sku: code, active: true }, include: this.include });
    if (!p) throw new NotFound('Produto');
    return { product: (await this.withKits(ctx.tenantId, [this.shape(p)]))[0], unitCode: p.baseUnit };
  }

  @Get('export')
  @Perms('products.view')
  @ZQuery(formatQuery)
  async export(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof formatQuery>, @Res() res: Response) {
    const items = await this.prisma.product.findMany({ where: { tenantId: ctx.tenantId }, include: this.include, orderBy: { description: 'asc' } });
    const rows = items.map((p) => ({ ...this.shape(p), categoria: p.category?.name, codigo_barras: p.barcodes.map((b) => b.code).join(' ') }));
    await this.audit.log(ctx, 'products.export', 'product', null, { count: rows.length, format: q.format });
    if (q.format === 'xlsx') return sendXlsx(res, 'produtos.xlsx', await toXlsx('Produtos', rows, PRODUCT_COLUMNS));
    sendCsv(res, 'produtos.csv', toCsv(rows, PRODUCT_COLUMNS));
  }

  /** Modelo de planilha para importação (com uma linha de exemplo). */
  @Get('import-template')
  @Perms('products.manage')
  @ZQuery(formatQuery)
  async template(@Query() q: z.infer<typeof formatQuery>, @Res() res: Response) {
    const cols = PRODUCT_COLUMNS.filter((c) => !['stock', 'active', 'brand', 'wholesalePrice'].includes(c.key));
    const example = [{ sku: 'REFRI-LATA-350', description: 'Refrigerante lata 350 ml', categoria: 'Bebidas', baseUnit: 'UN', costPrice: 2.1, salePrice: 4, minStock: 48, ncm: '22021000', codigo_barras: '7890000000000' }];
    if (q.format === 'xlsx') return sendXlsx(res, 'modelo-produtos.xlsx', await toXlsx('Produtos', example, cols));
    sendCsv(res, 'modelo-produtos.csv', toCsv(example, cols));
  }

  @Get(':id')
  @Perms('products.view')
  async get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const p = await this.prisma.product.findFirst({ where: { id, tenantId: ctx.tenantId }, include: this.include });
    if (!p) throw new NotFound('Produto');
    const history = await this.prisma.priceHistory.findMany({ where: { tenantId: ctx.tenantId, productId: id }, orderBy: { createdAt: 'desc' }, take: 50 });
    return { ...this.shape(p), priceHistory: history };
  }

  private async validateRefs(tx: Tx, tenantId: string, body: { categoryId?: string | null; mainSupplierId?: string | null }) {
    if (body.categoryId && !(await tx.category.findFirst({ where: { id: body.categoryId, tenantId } }))) throw new NotFound('Categoria');
    if (body.mainSupplierId && !(await tx.supplier.findFirst({ where: { id: body.mainSupplierId, tenantId } }))) throw new NotFound('Fornecedor');
  }

  @Post()
  @Perms('products.manage')
  @ZBody(createSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof createSchema>) {
    return this.prisma.tx(async (tx) => {
      await this.validateRefs(tx, ctx.tenantId, body);
      const { barcodes, units, ...data } = body;
      const unitCodes = new Set<string>([data.baseUnit]);
      for (const u of units) {
        if (unitCodes.has(u.code)) throw new BusinessError('DUPLICATE_UNIT', `Embalagem ${u.code} duplicada`);
        unitCodes.add(u.code);
      }
      const p = await tx.product.create({
        data: {
          ...data, tenantId: ctx.tenantId, costPrice: unitCost(data.costPrice), salePrice: money(data.salePrice),
          units: {
            create: [
              { tenantId: ctx.tenantId, code: data.baseUnit, name: 'Unidade base', factor: 1 },
              ...units.map(({ barcode, ...u }) => ({ ...u, tenantId: ctx.tenantId })),
            ],
          },
        },
        include: { units: true },
      });
      for (const code of barcodes) await tx.productBarcode.create({ data: { tenantId: ctx.tenantId, productId: p.id, code } });
      for (const u of units) {
        if (!u.barcode) continue;
        const unit = p.units.find((x) => x.code === u.code)!;
        await tx.productBarcode.create({ data: { tenantId: ctx.tenantId, productId: p.id, code: u.barcode, productUnitId: unit.id } });
      }
      await this.audit.log(ctx, 'product.create', 'product', p.id, { sku: p.sku }, tx);
      return tx.product.findUniqueOrThrow({ where: { id: p.id }, include: this.include }).then((x) => this.shape(x));
    });
  }

  /** Foto do produto: imagem JPEG/PNG/WebP em base64 (a tela já reduz o tamanho antes de enviar). */
  @Post(':id/image')
  @Perms('products.manage')
  @ZBody(z.object({ data: z.string().min(20).max(3_000_000) }))
  async uploadImage(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: { data: string }) {
    const p = await this.prisma.product.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!p) throw new NotFound('Produto');
    const saved = await this.files.saveImage(ctx.tenantId, ctx.userId, body.data);
    await this.prisma.product.update({ where: { id }, data: { imageUrl: saved.url } });
    await this.files.removeByUrl(ctx.tenantId, p.imageUrl);
    await this.audit.log(ctx, 'product.image', 'product', id, { size: saved.size, mime: saved.mime });
    return { imageUrl: saved.url };
  }

  @Delete(':id/image')
  @Perms('products.manage')
  async removeImage(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const p = await this.prisma.product.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!p) throw new NotFound('Produto');
    await this.prisma.product.update({ where: { id }, data: { imageUrl: null } });
    await this.files.removeByUrl(ctx.tenantId, p.imageUrl);
    await this.audit.log(ctx, 'product.image_removed', 'product', id);
    return { imageUrl: null };
  }

  @Patch(':id')
  @Perms('products.manage')
  @ZBody(updateSchema)
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof updateSchema>) {
    return this.prisma.tx(async (tx) => {
      const p = await tx.product.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!p) throw new NotFound('Produto');
      await this.validateRefs(tx, ctx.tenantId, body);
      const { priceChangeReason, ...data } = body;
      if (data.baseUnit && data.baseUnit !== p.baseUnit) {
        const moved = await tx.stockMovement.count({ where: { tenantId: ctx.tenantId, productId: id } });
        if (moved) throw new BusinessError('BASE_UNIT_LOCKED', 'A unidade base não pode ser alterada após movimentações de estoque');
      }
      const priceFields = [
        ['costPrice', 'COST'],
        ['salePrice', 'SALE'],
        ['wholesalePrice', 'WHOLESALE'],
      ] as const;
      for (const [field, label] of priceFields) {
        const nv = data[field];
        if (nv === undefined || nv === null) continue;
        const old = p[field] ?? D(0);
        if (D(nv).equals(old)) continue;
        if (!ctx.permissions.has('products.price')) throw new Forbidden('Permissão necessária para alterar custos e preços');
        await tx.priceHistory.create({ data: { tenantId: ctx.tenantId, productId: id, field: label, oldValue: old, newValue: D(nv), reason: priceChangeReason, userId: ctx.userId } });
      }
      const updated = await tx.product.update({ where: { id }, data, include: this.include });
      await this.audit.log(ctx, 'product.update', 'product', id, body, tx);
      return this.shape(updated);
    });
  }

  @Post('bulk-update')
  @Perms('products.manage')
  @ZBody(bulkSchema)
  bulk(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof bulkSchema>) {
    if (body.salePriceAdjustPercent && !ctx.permissions.has('products.price')) throw new Forbidden('Permissão necessária para alterar preços');
    return this.prisma.tx(async (tx) => {
      if (body.categoryId) await this.validateRefs(tx, ctx.tenantId, { categoryId: body.categoryId });
      const products = await tx.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: body.ids } } });
      for (const p of products) {
        const data: Prisma.ProductUpdateInput = {};
        if (body.categoryId !== undefined) data.category = body.categoryId ? { connect: { id: body.categoryId } } : { disconnect: true };
        if (body.active !== undefined) data.active = body.active;
        if (body.salePriceAdjustPercent) {
          const nv = money(p.salePrice.times(D(1).plus(D(body.salePriceAdjustPercent).dividedBy(100))));
          if (nv.isNegative()) throw new BusinessError('NEGATIVE_PRICE', 'Ajuste resultaria em preço negativo');
          data.salePrice = nv;
          await tx.priceHistory.create({ data: { tenantId: ctx.tenantId, productId: p.id, field: 'SALE', oldValue: p.salePrice, newValue: nv, reason: body.reason, userId: ctx.userId } });
        }
        await tx.product.update({ where: { id: p.id }, data });
      }
      await this.audit.log(ctx, 'product.bulk_update', 'product', null, body, tx);
      return { updated: products.length };
    });
  }

  @Delete(':id')
  @Perms('products.manage')
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const p = await this.prisma.product.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!p) throw new NotFound('Produto');
    const [mov, sales, purchases] = await Promise.all([
      this.prisma.stockMovement.count({ where: { tenantId: ctx.tenantId, productId: id } }),
      this.prisma.saleItem.count({ where: { tenantId: ctx.tenantId, productId: id } }),
      this.prisma.purchaseOrderItem.count({ where: { tenantId: ctx.tenantId, productId: id } }),
    ]);
    if (mov || sales || purchases) {
      throw new BusinessError('PRODUCT_HAS_HISTORY', 'Produto possui movimentações e não pode ser excluído. Desative-o.');
    }
    await this.prisma.tx(async (tx) => {
      await tx.stockBalance.deleteMany({ where: { tenantId: ctx.tenantId, productId: id } });
      await tx.productPrice.deleteMany({ where: { tenantId: ctx.tenantId, productId: id } });
      await tx.product.delete({ where: { id } });
    });
    await this.audit.log(ctx, 'product.delete', 'product', id, { sku: p.sku });
    return { ok: true };
  }

  @Post(':id/units')
  @Perms('products.manage')
  @ZBody(unitSchema)
  async addUnit(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof unitSchema>) {
    const p = await this.prisma.product.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!p) throw new NotFound('Produto');
    const { barcode, ...u } = body;
    const unit = await this.prisma.productUnit.create({ data: { ...u, tenantId: ctx.tenantId, productId: id } });
    if (barcode) await this.prisma.productBarcode.create({ data: { tenantId: ctx.tenantId, productId: id, code: barcode, productUnitId: unit.id } });
    await this.audit.log(ctx, 'product.unit_add', 'product', id, body);
    return unit;
  }

  @Delete(':id/units/:unitId')
  @Perms('products.manage')
  async removeUnit(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('unitId') unitId: string) {
    const u = await this.prisma.productUnit.findFirst({ where: { id: unitId, productId: id, tenantId: ctx.tenantId }, include: { product: true } });
    if (!u) throw new NotFound('Embalagem');
    if (u.code === u.product.baseUnit) throw new BusinessError('BASE_UNIT', 'A unidade base não pode ser removida');
    await this.prisma.productUnit.update({ where: { id: unitId }, data: { active: false } });
    return { ok: true };
  }

  /** Importação de planilha (.xlsx ou .csv): colunas sku, descricao, categoria, unidade, custo, preco, estoque_minimo, codigo_barras, ncm. */
  @Post('import')
  @Perms('products.manage')
  @ZBody(importSchema)
  async import(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof importSchema>) {
    const rows = await rowsFromUpload(body, parseCsv);
    const results: { line: number; sku?: string; status: 'created' | 'updated' | 'error'; message?: string }[] = [];
    const canPrice = ctx.permissions.has('products.price');
    for (const [i, r] of rows.entries()) {
      const line = i + 2;
      try {
        const sku = r.sku?.trim();
        const description = r.descricao?.trim();
        if (!sku || !description) throw new Error('sku e descricao são obrigatórios');
        const num = parseNumber;
        const cost = num(r.custo);
        const price = num(r.preco);
        for (const v of [cost, price, num(r.estoque_minimo)]) if (v !== undefined && !/^\d+(\.\d+)?$/.test(v)) throw new Error(`valor numérico inválido: ${v}`);
        if (r.ncm && !/^\d{8}$/.test(r.ncm)) throw new Error('NCM inválido');
        await this.prisma.tx(async (tx) => {
          let categoryId: string | undefined;
          if (r.categoria) {
            const c = await tx.category.upsert({ where: { tenantId_name: { tenantId: ctx.tenantId, name: r.categoria } }, update: {}, create: { tenantId: ctx.tenantId, name: r.categoria } });
            categoryId = c.id;
          }
          const existing = await tx.product.findUnique({ where: { tenantId_sku: { tenantId: ctx.tenantId, sku } } });
          if (existing) {
            const data: Prisma.ProductUncheckedUpdateInput = { description, categoryId, ncm: r.ncm || undefined, minStock: num(r.estoque_minimo) };
            if (canPrice) {
              if (cost && !D(cost).equals(existing.costPrice)) {
                data.costPrice = cost;
                await tx.priceHistory.create({ data: { tenantId: ctx.tenantId, productId: existing.id, field: 'COST', oldValue: existing.costPrice, newValue: cost, reason: 'Importação de planilha', userId: ctx.userId } });
              }
              if (price && !D(price).equals(existing.salePrice)) {
                data.salePrice = price;
                await tx.priceHistory.create({ data: { tenantId: ctx.tenantId, productId: existing.id, field: 'SALE', oldValue: existing.salePrice, newValue: price, reason: 'Importação de planilha', userId: ctx.userId } });
              }
            }
            await tx.product.update({ where: { id: existing.id }, data });
            results.push({ line, sku, status: 'updated' });
          } else {
            const baseUnit = (r.unidade || 'UN').toUpperCase();
            const p = await tx.product.create({
              data: {
                tenantId: ctx.tenantId, sku, description, categoryId, baseUnit, costPrice: cost ?? 0, salePrice: price ?? 0,
                minStock: num(r.estoque_minimo) ?? 0, ncm: r.ncm || null,
                units: { create: { tenantId: ctx.tenantId, code: baseUnit, name: 'Unidade base', factor: 1 } },
              },
            });
            if (r.codigo_barras) await tx.productBarcode.create({ data: { tenantId: ctx.tenantId, productId: p.id, code: r.codigo_barras } });
            results.push({ line, sku, status: 'created' });
          }
        });
      } catch (e: any) {
        results.push({ line, sku: r.sku, status: 'error', message: e?.code === 'P2002' ? 'código de barras já cadastrado' : e.message });
      }
    }
    await this.audit.log(ctx, 'products.import', 'product', null, { rows: rows.length, errors: results.filter((r) => r.status === 'error').length });
    return { total: rows.length, results };
  }
}

@ApiTags('Produtos')
@Controller('categories')
export class CategoriesController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get()
  list(@Ctx() ctx: RequestContext) {
    return this.prisma.category.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { name: 'asc' }, include: { _count: { select: { products: true } } } });
  }

  @Post()
  @Perms('products.manage')
  @ZBody(categorySchema)
  async create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof categorySchema>) {
    const c = await this.prisma.category.create({ data: { tenantId: ctx.tenantId, name: body.name } });
    await this.audit.log(ctx, 'category.create', 'category', c.id, body);
    return c;
  }

  @Patch(':id')
  @Perms('products.manage')
  @ZBody(categorySchema)
  async rename(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof categorySchema>) {
    const r = await this.prisma.category.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { name: body.name } });
    if (!r.count) throw new NotFound('Categoria');
    return { ok: true };
  }

  @Delete(':id')
  @Perms('products.manage')
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const inUse = await this.prisma.product.count({ where: { tenantId: ctx.tenantId, categoryId: id } });
    if (inUse) throw new BusinessError('CATEGORY_IN_USE', 'Categoria possui produtos vinculados');
    const r = await this.prisma.category.deleteMany({ where: { id, tenantId: ctx.tenantId } });
    if (!r.count) throw new NotFound('Categoria');
    return { ok: true };
  }
}

@ApiTags('Produtos')
@Controller('price-lists')
export class PriceListsController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly plans: PlanService) {}

  @Get()
  @Perms('products.view')
  list(@Ctx() ctx: RequestContext) {
    return this.prisma.priceList.findMany({ where: { tenantId: ctx.tenantId }, include: { _count: { select: { prices: true, customers: true } } }, orderBy: { name: 'asc' } });
  }

  @Get(':id')
  @Perms('products.view')
  async get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const pl = await this.prisma.priceList.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { prices: { include: { product: { select: { sku: true, description: true, salePrice: true, baseUnit: true } } } } } });
    if (!pl) throw new NotFound('Tabela de preços');
    return pl;
  }

  @Post()
  @Perms('products.price')
  @ZBody(priceListSchema)
  async create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof priceListSchema>) {
    await this.plans.assertFeature(ctx.tenantId, 'price_lists');
    const pl = await this.prisma.priceList.create({ data: { tenantId: ctx.tenantId, ...body } });
    await this.audit.log(ctx, 'price_list.create', 'price_list', pl.id, body);
    return pl;
  }

  @Post(':id/items')
  @Perms('products.price')
  @ZBody(priceListItems)
  async setItems(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof priceListItems>) {
    await this.plans.assertFeature(ctx.tenantId, 'price_lists');
    const pl = await this.prisma.priceList.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!pl) throw new NotFound('Tabela de preços');
    await this.prisma.tx(async (tx) => {
      for (const it of body.items) {
        const p = await tx.product.findFirst({ where: { id: it.productId, tenantId: ctx.tenantId } });
        if (!p) throw new NotFound('Produto');
        await tx.productPrice.upsert({
          where: { priceListId_productId: { priceListId: id, productId: it.productId } },
          update: { price: money(it.price) },
          create: { tenantId: ctx.tenantId, priceListId: id, productId: it.productId, price: money(it.price) },
        });
      }
    });
    await this.audit.log(ctx, 'price_list.items', 'price_list', id, body);
    return { ok: true };
  }
}
