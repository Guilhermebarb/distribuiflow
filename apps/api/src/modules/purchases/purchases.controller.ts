import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { toBaseQuantity } from '@distribuiflow/shared';
import { XMLParser } from 'fast-xml-parser';
import { z } from 'zod';
import { AuditService, SequenceService } from '../../common/audit.service';
import { onlyDigits } from '../../common/br';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money, sum, unitCost, ZERO } from '../../common/money';
import { ZBody, ZQuery, zNonNegDecimal, zPage, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { FinanceService } from '../finance/finance.service';
import { StockService } from '../stock/stock.service';

const createSchema = z.object({
  supplierId: z.string(),
  expectedDate: z.coerce.date().optional(),
  installments: z.number().int().min(1).max(24).default(1),
  firstDueDays: z.number().int().min(0).max(365).default(30),
  intervalDays: z.number().int().min(1).max(365).default(30),
  notes: z.string().max(1000).optional(),
  items: z.array(z.object({ productId: z.string(), unitCode: z.string(), quantity: zPositiveDecimal, unitPrice: zNonNegDecimal })).min(1),
});
const receiptSchema = z.object({
  invoiceNumber: z.string().max(60).optional(),
  additionalCosts: zNonNegDecimal.default('0'),
  updateCost: z.boolean().default(true),
  notes: z.string().max(1000).optional(),
  idempotencyKey: z.string().max(80).optional(),
  /** Depósito que recebe (vazio = padrão) */
  warehouseId: z.string().optional(),
  items: z.array(z.object({
    purchaseOrderItemId: z.string(), quantity: zPositiveDecimal, divergenceNote: z.string().max(300).optional(),
    lotCode: z.string().trim().min(1).max(40).optional(), expiresAt: z.coerce.date().optional(),
  })).min(1),
});
const cancelSchema = z.object({ reason: z.string().min(3).max(300) });
const supplierReturnSchema = z.object({
  supplierId: z.string(),
  goodsReceiptId: z.string().optional(),
  reason: z.string().min(3).max(300),
  items: z.array(z.object({ productId: z.string(), baseQuantity: zPositiveDecimal, unitCost: zNonNegDecimal })).min(1),
});
const nfeSchema = z.object({ xml: z.string().min(50).max(5_000_000) });
const listQuery = zPage.extend({ status: z.string().optional(), supplierId: z.string().optional() });

@ApiTags('Compras')
@Controller('purchases')
export class PurchasesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
    private readonly finance: FinanceService,
    private readonly audit: AuditService,
    private readonly seq: SequenceService,
  ) {}

  @Get()
  @Perms('purchases.view')
  @ZQuery(listQuery)
  async list(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof listQuery>) {
    const where: Prisma.PurchaseOrderWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.status ? { status: q.status as any } : {}),
      ...(q.supplierId ? { supplierId: q.supplierId } : {}),
      ...(q.q ? { supplier: { name: { contains: q.q, mode: 'insensitive' } } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.purchaseOrder.findMany({ where, include: { supplier: { select: { name: true } }, _count: { select: { items: true, receipts: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.purchaseOrder.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  @Get(':id')
  @Perms('purchases.view')
  async get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { supplier: true, items: true, receipts: { include: { items: true } } } });
    if (!po) throw new NotFound('Pedido de compra');
    const products = await this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: po.items.map((i) => i.productId) } }, select: { id: true, sku: true, description: true, baseUnit: true, tracksLots: true } });
    const pm = new Map(products.map((p) => [p.id, p]));
    const payables = await this.prisma.accountPayable.findMany({ where: { tenantId: ctx.tenantId, goodsReceiptId: { in: po.receipts.map((r) => r.id) } }, orderBy: { dueDate: 'asc' } });
    return { ...po, items: po.items.map((i) => ({ ...i, product: pm.get(i.productId), pendingBaseQuantity: i.baseQuantity.minus(i.receivedBaseQuantity).toString() })), payables };
  }

  @Post()
  @Perms('purchases.manage')
  @ZBody(createSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof createSchema>) {
    return this.prisma.tx(async (tx) => {
      const supplier = await tx.supplier.findFirst({ where: { id: body.supplierId, tenantId: ctx.tenantId, active: true } });
      if (!supplier) throw new NotFound('Fornecedor');
      const items = [];
      for (const it of body.items) {
        const unit = await tx.productUnit.findFirst({ where: { tenantId: ctx.tenantId, productId: it.productId, code: it.unitCode.toUpperCase(), active: true, forPurchase: true } });
        if (!unit) throw new BusinessError('INVALID_UNIT', `Embalagem ${it.unitCode} inválida para compra do produto`);
        let baseQuantity: string;
        try { baseQuantity = toBaseQuantity(it.quantity, unit.factor.toString()); } catch (e: any) { throw new BusinessError('CONVERSION', e.message); }
        items.push({
          tenantId: ctx.tenantId, productId: it.productId, unitCode: unit.code, factor: unit.factor, quantity: it.quantity, baseQuantity,
          unitPrice: unitCost(it.unitPrice), total: money(D(it.quantity).times(it.unitPrice)),
        });
      }
      const number = await this.seq.next(tx, ctx.tenantId, 'purchase_order');
      const po = await tx.purchaseOrder.create({
        data: {
          tenantId: ctx.tenantId, number, supplierId: supplier.id, expectedDate: body.expectedDate, installments: body.installments,
          firstDueDays: body.firstDueDays, intervalDays: body.intervalDays, notes: body.notes, createdById: ctx.userId,
          itemsTotal: sum(items.map((i) => i.total)), items: { create: items },
        },
        include: { items: true },
      });
      await this.audit.log(ctx, 'purchase.create', 'purchase_order', po.id, { number, total: po.itemsTotal.toString() }, tx);
      return po;
    });
  }

  @Post(':id/approve')
  @Perms('purchases.manage')
  async approve(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const r = await this.prisma.purchaseOrder.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'DRAFT' }, data: { status: 'APPROVED', approvedAt: new Date(), approvedById: ctx.userId } });
    if (!r.count) throw new BusinessError('INVALID_STATE', 'Somente pedidos em rascunho podem ser aprovados');
    await this.audit.log(ctx, 'purchase.approve', 'purchase_order', id);
    return { ok: true };
  }

  @Post(':id/cancel')
  @Perms('purchases.manage')
  @ZBody(cancelSchema)
  async cancel(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof cancelSchema>) {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { _count: { select: { receipts: true } } } });
    if (!po) throw new NotFound('Pedido de compra');
    if (po._count.receipts > 0) throw new BusinessError('HAS_RECEIPTS', 'Pedido com recebimentos não pode ser cancelado. Utilize devolução ao fornecedor.');
    if (!['DRAFT', 'APPROVED'].includes(po.status)) throw new BusinessError('INVALID_STATE', 'Pedido não pode ser cancelado');
    await this.prisma.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: body.reason } });
    await this.audit.log(ctx, 'purchase.cancel', 'purchase_order', id, body);
    return { ok: true };
  }

  /**
   * Recebimento (total ou parcial): Pedido → Recebimento → Conferência → Estoque → Contas a pagar.
   * O pedido é bloqueado (FOR UPDATE) e a quantidade recebida nunca excede o pedido.
   */
  @Post(':id/receipts')
  @Perms('purchases.receive')
  @ZBody(receiptSchema)
  receive(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof receiptSchema>) {
    return this.prisma.tx(async (tx) => {
      if (body.idempotencyKey) {
        const ex = await tx.goodsReceipt.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: body.idempotencyKey } }, include: { items: true } });
        if (ex) return ex;
      }
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM purchase_orders WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
      if (!locked.length) throw new NotFound('Pedido de compra');
      const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: { items: true } });
      if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status)) throw new BusinessError('INVALID_STATE', 'Pedido precisa estar aprovado para recebimento');

      const lines = body.items.map((it) => {
        const item = po.items.find((i) => i.id === it.purchaseOrderItemId);
        if (!item) throw new BusinessError('ITEM_NOT_IN_ORDER', 'Item não pertence ao pedido');
        let base: string;
        try { base = toBaseQuantity(it.quantity, item.factor.toString()); } catch (e: any) { throw new BusinessError('CONVERSION', e.message); }
        const pending = item.baseQuantity.minus(item.receivedBaseQuantity);
        if (D(base).gt(pending)) throw new BusinessError('OVER_RECEIPT', `Quantidade recebida excede o pendente do item (${pending.toString()} na unidade base)`);
        const value = money(D(it.quantity).times(item.unitPrice));
        return { item, base: D(base), value, divergenceNote: it.divergenceNote, lotCode: it.lotCode, expiresAt: it.expiresAt };
      });
      const itemsValue = sum(lines.map((l) => l.value));
      const additional = money(body.additionalCosts);
      const number = await this.seq.next(tx, ctx.tenantId, 'goods_receipt');
      const receipt = await tx.goodsReceipt.create({
        data: { tenantId: ctx.tenantId, number, purchaseOrderId: po.id, warehouseId: body.warehouseId ?? null, invoiceNumber: body.invoiceNumber, additionalCosts: additional, total: itemsValue.plus(additional), notes: body.notes, receivedById: ctx.userId, idempotencyKey: body.idempotencyKey },
      });

      const warehouse = await this.stock.defaultWarehouse(tx, ctx.tenantId, body.warehouseId);
      await this.stock.lockBalances(tx, ctx.tenantId, warehouse.id, lines.map((l) => l.item.productId));
      for (const l of lines) {
        // Rateio dos custos adicionais proporcional ao valor do item.
        const share = itemsValue.isZero() ? ZERO : additional.times(l.value).dividedBy(itemsValue);
        const cost = unitCost(l.value.plus(share).dividedBy(l.base));
        await tx.goodsReceiptItem.create({ data: { tenantId: ctx.tenantId, goodsReceiptId: receipt.id, purchaseOrderItemId: l.item.id, productId: l.item.productId, baseQuantity: l.base, unitCost: cost, divergenceNote: l.divergenceNote } });
        await this.stock.move(tx, ctx, {
          productId: l.item.productId, warehouseId: warehouse.id, type: 'PURCHASE_IN', quantity: l.base, unitCost: cost, originType: 'PURCHASE_RECEIPT', originId: receipt.id,
          ...(l.lotCode ? { lot: { code: l.lotCode, expiresAt: l.expiresAt ?? null } } : {}),
          reference: `Pedido #${po.number} / Receb. #${number}${body.invoiceNumber ? ` / NF ${body.invoiceNumber}` : ''}`, idempotencyKey: `gr:${receipt.id}:${l.item.id}`,
        });
        await tx.purchaseOrderItem.update({ where: { id: l.item.id }, data: { receivedBaseQuantity: l.item.receivedBaseQuantity.plus(l.base) } });
        if (body.updateCost) {
          const product = await tx.product.findUniqueOrThrow({ where: { id: l.item.productId } });
          if (!product.costPrice.equals(cost)) {
            await tx.priceHistory.create({ data: { tenantId: ctx.tenantId, productId: product.id, field: 'COST', oldValue: product.costPrice, newValue: cost, reason: `Recebimento #${number}`, userId: ctx.userId } });
            await tx.product.update({ where: { id: product.id }, data: { costPrice: cost } });
          }
        }
      }
      const refreshed = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId: po.id } });
      const complete = refreshed.every((i) => i.receivedBaseQuantity.gte(i.baseQuantity));
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED' } });

      const category = await tx.financialCategory.findFirst({ where: { tenantId: ctx.tenantId, kind: 'EXPENSE', name: 'Compra de mercadorias' } });
      await this.finance.createPayables(
        tx, ctx,
        { supplierId: po.supplierId, description: `Compra #${po.number} — receb. #${number}`, categoryId: category?.id, documentNumber: body.invoiceNumber, goodsReceiptId: receipt.id },
        { total: receipt.total, installments: po.installments, firstDueDate: new Date(Date.now() + po.firstDueDays * 86400_000), intervalDays: po.intervalDays },
      );
      await this.audit.log(ctx, 'purchase.receive', 'goods_receipt', receipt.id, { purchaseOrder: po.number, total: receipt.total.toString(), complete }, tx);
      return tx.goodsReceipt.findUniqueOrThrow({ where: { id: receipt.id }, include: { items: true } });
    });
  }

  /** Devolução ao fornecedor: saída de estoque. O crédito financeiro com o fornecedor deve ser lançado no financeiro. */
  @Post('supplier-returns')
  @Perms('purchases.receive')
  @ZBody(supplierReturnSchema)
  supplierReturn(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof supplierReturnSchema>) {
    return this.prisma.tx(async (tx) => {
      const supplier = await tx.supplier.findFirst({ where: { id: body.supplierId, tenantId: ctx.tenantId } });
      if (!supplier) throw new NotFound('Fornecedor');
      const total = money(sum(body.items.map((i) => D(i.baseQuantity).times(i.unitCost))));
      const ret = await tx.supplierReturn.create({
        data: { tenantId: ctx.tenantId, supplierId: supplier.id, goodsReceiptId: body.goodsReceiptId, reason: body.reason, total, userId: ctx.userId, items: { create: body.items.map((i) => ({ tenantId: ctx.tenantId, ...i })) } },
      });
      for (const i of body.items) {
        await this.stock.move(tx, ctx, { productId: i.productId, type: 'SUPPLIER_RETURN', quantity: D(i.baseQuantity).negated(), originType: 'SUPPLIER_RETURN', originId: ret.id, reason: body.reason, unitCost: i.unitCost });
      }
      await this.audit.log(ctx, 'purchase.supplier_return', 'supplier_return', ret.id, { total: total.toString() }, tx);
      return ret;
    });
  }

  /**
   * Pré-importação de XML de NF-e de fornecedor: valida estrutura, destinatário e associa itens.
   * NÃO substitui validação fiscal (assinatura digital / consulta à SEFAZ — pendência documentada).
   */
  @Post('nfe-import')
  @Perms('purchases.manage')
  @ZBody(nfeSchema)
  async nfeImport(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof nfeSchema>) {
    // parseTagValue=false: CNPJ, EAN e chaves preservam zeros à esquerda (são códigos, não números).
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', processEntities: false, parseTagValue: false, parseAttributeValue: false });
    let doc: any;
    try { doc = parser.parse(body.xml); } catch { throw new BusinessError('XML_INVALID', 'XML malformado'); }
    const inf = doc?.nfeProc?.NFe?.infNFe ?? doc?.NFe?.infNFe;
    if (!inf) throw new BusinessError('XML_NOT_NFE', 'Estrutura de NF-e não encontrada (infNFe)');
    const accessKey = String(inf['@Id'] ?? '').replace(/^NFe/, '');
    if (!/^\d{44}$/.test(accessKey)) throw new BusinessError('XML_ACCESS_KEY', 'Chave de acesso inválida');
    const company = await this.prisma.company.findUnique({ where: { tenantId: ctx.tenantId } });
    const destDoc = onlyDigits(String(inf.dest?.CNPJ ?? inf.dest?.CPF ?? ''));
    if (!company?.document || onlyDigits(company.document) !== destDoc) {
      throw new BusinessError('XML_WRONG_RECIPIENT', 'O destinatário da NF-e não corresponde ao CNPJ da empresa');
    }
    const emitDoc = onlyDigits(String(inf.emit?.CNPJ ?? ''));
    const supplier = emitDoc ? await this.prisma.supplier.findUnique({ where: { tenantId_document: { tenantId: ctx.tenantId, document: emitDoc } } }) : null;
    const dets = Array.isArray(inf.det) ? inf.det : inf.det ? [inf.det] : [];
    if (!dets.length) throw new BusinessError('XML_NO_ITEMS', 'NF-e sem itens');
    const items = [];
    for (const d of dets) {
      const p = d.prod ?? {};
      const ean = String(p.cEAN ?? '').trim();
      let match = null as null | { productId: string; description: string; by: string };
      if (ean && ean !== 'SEM GTIN') {
        const bc = await this.prisma.productBarcode.findUnique({ where: { tenantId_code: { tenantId: ctx.tenantId, code: ean } }, include: { product: true } });
        if (bc) match = { productId: bc.productId, description: bc.product.description, by: 'EAN' };
      }
      if (!match && p.cProd) {
        const bySku = await this.prisma.product.findUnique({ where: { tenantId_sku: { tenantId: ctx.tenantId, sku: String(p.cProd) } } });
        if (bySku) match = { productId: bySku.id, description: bySku.description, by: 'SKU' };
      }
      items.push({ code: String(p.cProd ?? ''), ean, description: String(p.xProd ?? ''), ncm: String(p.NCM ?? ''), unit: String(p.uCom ?? ''), quantity: String(p.qCom ?? ''), unitPrice: String(p.vUnCom ?? ''), total: String(p.vProd ?? ''), match });
    }
    const parsed = {
      accessKey, number: String(inf.ide?.nNF ?? ''), series: String(inf.ide?.serie ?? ''), issuedAt: String(inf.ide?.dhEmi ?? ''),
      emitter: { document: emitDoc, name: String(inf.emit?.xNome ?? '') }, total: String(inf.total?.ICMSTot?.vNF ?? ''), items,
      warning: 'Pré-conferência estrutural. A validade fiscal (assinatura e situação na SEFAZ) não foi verificada.',
    };
    try {
      await this.prisma.supplierInvoiceImport.create({ data: { tenantId: ctx.tenantId, accessKey, supplierId: supplier?.id, parsed: parsed as any, xml: body.xml } });
    } catch (e: any) {
      if (e?.code === 'P2002') {
        // Importada antes do arquivamento do XML: guarda o arquivo agora (para o contador) e avisa a duplicidade.
        await this.prisma.supplierInvoiceImport.updateMany({ where: { tenantId: ctx.tenantId, accessKey, xml: null }, data: { xml: body.xml } });
        throw new BusinessError('XML_DUPLICATE', 'Esta NF-e já foi importada');
      }
      throw e;
    }
    await this.audit.log(ctx, 'purchase.nfe_import', 'supplier_invoice_import', accessKey, { items: items.length });
    return { ...parsed, supplierId: supplier?.id ?? null, unmatched: items.filter((i) => !i.match).length };
  }
}
