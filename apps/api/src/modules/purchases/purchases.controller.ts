import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { toBaseQuantity } from '@distribuiflow/shared';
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
import { analyzeNfe, matchNfeItems, NfeItem, ParsedNfe, parseNfeXml, storeNfeImport } from './nfe';
import { ReceivedInvoicesService } from './received-invoices';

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
const nfeEntrySchema = z.object({
  items: z.array(z.object({ index: z.number().int().min(0), productId: z.string().max(64), unitCode: z.string().min(1).max(10), quantity: zPositiveDecimal.optional(), unitPrice: zNonNegDecimal.optional() })).min(1).max(990),
  warehouseId: z.string().max(64).optional(),
  updateCost: z.boolean().optional(),
});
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
    private readonly inbox: ReceivedInvoicesService,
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
    const { parsed, supplier, items } = await analyzeNfe(this.prisma, ctx.tenantId, body.xml);
    const stored = await storeNfeImport(this.prisma, ctx.tenantId, body.xml, parsed, supplier?.id ?? null);
    if (stored.duplicate) throw new BusinessError('XML_DUPLICATE', 'Esta NF-e já foi importada');
    await this.audit.log(ctx, 'purchase.nfe_import', 'supplier_invoice_import', parsed.accessKey, { items: items.length });
    return this.nfeView(parsed, supplier, items, null);
  }

  private nfeView(parsed: ParsedNfe, supplier: { id: string; name: string } | null, items: NfeItem[], purchaseOrder: { id: string; number: number } | null) {
    return {
      ...parsed, items, supplierId: supplier?.id ?? null, supplierName: supplier?.name ?? null,
      unmatched: items.filter((i) => !i.match).length, purchaseOrder,
      warning: 'Pré-conferência estrutural. A validade fiscal (assinatura e situação na SEFAZ) não foi verificada.',
    };
  }

  /** Nota de fornecedor já importada (manual ou SEFAZ), com os itens associados de novo (vínculos atuais). */
  @Get('nfe-imports/:accessKey')
  @Perms('purchases.view')
  async nfeImportGet(@Ctx() ctx: RequestContext, @Param('accessKey') accessKey: string) {
    const imp = await this.prisma.supplierInvoiceImport.findUnique({ where: { tenantId_accessKey: { tenantId: ctx.tenantId, accessKey } } });
    if (!imp?.xml) throw new NotFound('Nota importada');
    const parsed = parseNfeXml(imp.xml);
    const supplier = parsed.emitter.document ? await this.prisma.supplier.findUnique({ where: { tenantId_document: { tenantId: ctx.tenantId, document: parsed.emitter.document } } }) : null;
    const items = await matchNfeItems(this.prisma, ctx.tenantId, parsed, supplier?.id ?? null);
    const po = imp.purchaseOrderId ? await this.prisma.purchaseOrder.findFirst({ where: { id: imp.purchaseOrderId, tenantId: ctx.tenantId }, select: { id: true, number: true } }) : null;
    return this.nfeView(parsed, supplier, items, po);
  }

  /**
   * Entrada da nota em um clique: fornecedor (cria se não existir) → vínculos aprendidos → pedido com as
   * parcelas das duplicatas → aprovação → recebimento (estoque, custo e contas a pagar). Se o recebimento
   * falhar, o pedido criado é cancelado (nada fica pela metade).
   */
  @Post('nfe-imports/:accessKey/entry')
  @Perms('purchases.receive')
  @ZBody(nfeEntrySchema)
  async nfeEntry(@Ctx() ctx: RequestContext, @Param('accessKey') accessKey: string, @Body() body: z.infer<typeof nfeEntrySchema>) {
    if (!ctx.permissions.has('purchases.manage')) throw new BusinessError('FORBIDDEN', 'Dar entrada na nota também cria o pedido: requer a permissão de gerenciar compras');
    const imp = await this.prisma.supplierInvoiceImport.findUnique({ where: { tenantId_accessKey: { tenantId: ctx.tenantId, accessKey } } });
    if (!imp?.xml) throw new NotFound('Nota importada');
    if (imp.purchaseOrderId) throw new BusinessError('NFE_ALREADY_ENTERED', 'Esta nota já teve entrada');
    const parsed = parseNfeXml(imp.xml);
    const company = await this.prisma.company.findUnique({ where: { tenantId: ctx.tenantId } });
    if (!company?.document || onlyDigits(company.document) !== parsed.recipientDocument) throw new BusinessError('XML_WRONG_RECIPIENT', 'O destinatário da NF-e não corresponde ao CNPJ da empresa');

    // Fornecedor: o cadastrado com o CNPJ do emitente, ou um novo com os dados da nota.
    let supplier = parsed.emitter.document ? await this.prisma.supplier.findUnique({ where: { tenantId_document: { tenantId: ctx.tenantId, document: parsed.emitter.document } } }) : null;
    if (!supplier) {
      if (!parsed.emitter.document) throw new BusinessError('NFE_NO_EMITTER', 'A nota não traz o CNPJ do fornecedor');
      supplier = await this.prisma.supplier.create({ data: { tenantId: ctx.tenantId, name: parsed.emitter.name.slice(0, 120), document: parsed.emitter.document } });
      await this.audit.log(ctx, 'supplier.create_from_nfe', 'supplier', supplier.id, { document: parsed.emitter.document });
    } else if (!supplier.active) throw new BusinessError('SUPPLIER_INACTIVE', 'O fornecedor desta nota está inativo');

    // Itens: todos precisam de produto e embalagem.
    const chosen = parsed.items.map((it) => {
      const sel = body.items.find((b) => b.index === it.index);
      if (!sel) throw new BusinessError('NFE_ITEM_UNMAPPED', `Escolha o produto para "${it.description}"`);
      return { it, sel };
    });
    for (const { it, sel } of chosen) {
      await this.prisma.supplierProductLink.upsert({
        where: { tenantId_supplierId_supplierCode: { tenantId: ctx.tenantId, supplierId: supplier.id, supplierCode: it.code } },
        update: { productId: sel.productId, unitCode: sel.unitCode.toUpperCase() },
        create: { tenantId: ctx.tenantId, supplierId: supplier.id, supplierCode: it.code, productId: sel.productId, unitCode: sel.unitCode.toUpperCase() },
      });
    }

    // Parcelas: pelas duplicatas da nota (senão, 1x em 30 dias).
    const today = new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`).getTime();
    const dues = parsed.installments.map((d) => new Date(`${d.dueDate}T12:00:00Z`).getTime()).filter((t) => !Number.isNaN(t)).sort((a, b) => a - b);
    const installments = Math.min(24, Math.max(1, dues.length));
    const firstDueDays = dues.length ? Math.max(0, Math.round((dues[0] - today) / 86400_000)) : 30;
    const intervalDays = dues.length >= 2 ? Math.max(1, Math.round((dues[1] - dues[0]) / 86400_000)) : 30;

    const po = await this.create(ctx, {
      supplierId: supplier.id, installments, firstDueDays, intervalDays,
      notes: `NF ${parsed.number}/${parsed.series} — chave ${parsed.accessKey}`,
      items: chosen.map(({ it, sel }) => ({ productId: sel.productId, unitCode: sel.unitCode, quantity: sel.quantity ?? it.quantity, unitPrice: sel.unitPrice ?? it.unitPrice })),
    } as any);
    try {
      await this.approve(ctx, po.id);
      await this.receive(ctx, po.id, {
        idempotencyKey: `nfe:${parsed.accessKey}`, invoiceNumber: parsed.number || undefined, warehouseId: body.warehouseId, updateCost: body.updateCost ?? true,
        additionalCosts: '0',
        items: po.items.map((pi) => ({ purchaseOrderItemId: pi.id, quantity: pi.quantity.toString() })),
      } as any);
    } catch (e) {
      await this.prisma.purchaseOrder.updateMany({ where: { id: po.id, tenantId: ctx.tenantId, status: { in: ['DRAFT', 'APPROVED'] } }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: 'Entrada da NF-e não concluída' } });
      throw e;
    }
    await this.prisma.supplierInvoiceImport.update({ where: { id: imp.id }, data: { purchaseOrderId: po.id, supplierId: supplier.id, status: 'LINKED' } });
    await this.inbox.onEntered(ctx, parsed.accessKey);
    await this.audit.log(ctx, 'purchase.nfe_entry', 'purchase_order', po.id, { accessKey: parsed.accessKey, number: po.number });
    return { purchaseOrderId: po.id, number: po.number };
  }
}
