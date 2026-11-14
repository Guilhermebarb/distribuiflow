import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { ZBody, ZQuery, zNonNegDecimal, zPage, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { LoyaltyService } from '../finance/loyalty';
import { ContainersService } from '../returnables/containers';
import { SalesService } from './sales.service';

const METHOD_PT: Record<string, string> = { CASH: 'Dinheiro', PIX: 'Pix', DEBIT_CARD: 'Cartão de débito', CREDIT_CARD: 'Cartão de crédito', BANK_TRANSFER: 'Transferência' };

const checkoutSchema = z.object({
  idempotencyKey: z.string().min(8).max(80),
  customerId: z.string().optional(),
  // Vazio só no fechamento de comanda (os itens vêm da comanda).
  items: z.array(z.object({ productId: z.string(), unitCode: z.string(), quantity: zPositiveDecimal, discount: zNonNegDecimal.optional() })).max(500),
  saleDiscount: zNonNegDecimal.optional(),
  cashbackAmount: zNonNegDecimal.optional(),
  tabId: z.string().max(64).optional(),
  offline: z.object({
    at: z.string().datetime({ offset: true }).refine((v) => { const t = new Date(v).getTime(); return t <= Date.now() + 10 * 60_000 && t >= Date.now() - 15 * 86400_000; }, 'Data da venda offline fora do período aceito (15 dias)'),
    ref: z.string().min(3).max(60),
    unitPrices: z.array(zNonNegDecimal).max(500),
  }).optional(),
  withServiceFee: z.boolean().optional(),
  containerReturns: z.array(z.object({ containerTypeId: z.string().max(64), quantity: zNonNegDecimal })).max(20).optional(),
  discountReason: z.string().max(200).optional(),
  payments: z
    .array(
      z.object({
        method: z.enum(['CASH', 'PIX', 'DEBIT_CARD', 'CREDIT_CARD', 'BANK_TRANSFER']),
        amount: zPositiveDecimal,
        cashReceived: zPositiveDecimal.optional(),
        pixChargeId: z.string().optional(),
        cardChargeId: z.string().optional(),
        cardBrand: z.string().max(30).optional(),
        cardInstallments: z.number().int().min(1).max(24).optional(),
        authorizationCode: z.string().max(40).optional(),
      }),
    )
    .max(10),
  onAccount: z.object({ installments: z.number().int().min(1).max(24), firstDueDays: z.number().int().min(0).max(365), intervalDays: z.number().int().min(1).max(365) }).optional(),
  notes: z.string().max(500).optional(),
}).refine((b) => b.items.length > 0 || !!b.tabId, { message: 'Carrinho vazio', path: ['items'] });
const quoteSchema = z.object({
  customerId: z.string().optional(),
  items: z.array(z.object({ productId: z.string(), unitCode: z.string(), quantity: zPositiveDecimal })).max(500),
});
const cancelSchema = z.object({ reason: z.string().min(5, 'Informe o motivo').max(300) });
const returnSchema = z.object({
  idempotencyKey: z.string().max(80).optional(),
  reason: z.string().min(3).max(300),
  refundMethod: z.enum(['CASH', 'REDUCE_RECEIVABLE', 'ORIGINAL_METHOD']),
  items: z.array(z.object({ saleItemId: z.string(), baseQuantity: zPositiveDecimal })).min(1),
});
const listQuery = zPage.extend({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  status: z.string().optional(),
  paymentStatus: z.string().optional(),
  customerId: z.string().optional(),
  operatorId: z.string().optional(),
  number: z.coerce.number().int().optional(),
});

@ApiTags('Vendas / PDV')
@Controller('sales')
export class SalesController {
  constructor(private readonly sales: SalesService, private readonly prisma: PrismaService, private readonly loyalty: LoyaltyService, private readonly containers: ContainersService) {}

  /** Linhas de cashback do comprovante: quanto o cliente ganhou nesta venda e o saldo atual. */
  private async loyaltyLines(tenantId: string, s: { id: string; customerId: string | null; status: string }, brl: (v: any) => string) {
    if (!s.customerId || s.status === 'CANCELLED') return [];
    const entries = await this.prisma.loyaltyEntry.findMany({ where: { tenantId, saleId: s.id } });
    if (!entries.length && !(await this.loyalty.config(tenantId)).enabled) return [];
    const earned = entries.filter((e) => e.type === 'EARN').reduce((a, e) => a.plus(e.amount), new Prisma.Decimal(0));
    const balance = await this.prisma.tx((tx) => this.loyalty.balance(tx, tenantId, s.customerId!));
    return ['----------------------------------------', earned.gt(0) ? `Cashback ganho: ${brl(earned)}` : '', `Saldo de cashback: ${brl(balance)}`].filter(Boolean);
  }

  @Post('checkout')
  @Perms('sales.create')
  @ZBody(checkoutSchema)
  checkout(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof checkoutSchema>) {
    return this.sales.checkout(ctx, body);
  }

  @Post('quote')
  @HttpCode(200)
  @Perms('sales.create')
  @ZBody(quoteSchema)
  quote(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof quoteSchema>) {
    return this.sales.quote(ctx, body);
  }

  @Get()
  @Perms('sales.view')
  @ZQuery(listQuery)
  async list(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof listQuery>) {
    const where: Prisma.SaleWhereInput = {
      tenantId: ctx.tenantId,
      // Operador de caixa sem visão geral só enxerga as próprias vendas.
      ...(ctx.permissions.has('cash.view_all') || ctx.permissions.has('reports.view') ? {} : { operatorId: ctx.userId }),
      ...(q.from || q.to ? { completedAt: { gte: q.from, lte: q.to } } : {}),
      ...(q.status ? { status: q.status as any } : {}),
      ...(q.paymentStatus ? { paymentStatus: q.paymentStatus as any } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.operatorId ? { operatorId: q.operatorId } : {}),
      ...(q.number ? { number: q.number } : {}),
      ...(q.q ? { customer: { name: { contains: q.q, mode: 'insensitive' } } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.sale.findMany({
        where, orderBy: { completedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: { id: true, number: true, completedAt: true, total: true, paidTotal: true, creditTotal: true, returnedTotal: true, status: true, paymentStatus: true, fulfillmentStatus: true, fiscalStatus: true, operatorId: true, offlineAt: true, offlineFlags: true, customer: { select: { name: true } }, payments: { select: { methodCode: true, amount: true, status: true } } },
      }),
      this.prisma.sale.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  @Get(':id')
  @Perms('sales.view')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.sales.get(ctx, id);
  }

  /** Comprovante NÃO FISCAL (texto para impressão térmica / reimpressão). */
  @Get(':id/receipt')
  @Perms('sales.view')
  async receipt(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const s = await this.sales.get(ctx, id);
    const company = await this.prisma.company.findUnique({ where: { tenantId: ctx.tenantId } });
    const settings = await this.prisma.companySettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const brl = (v: any) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const lines = [
      company?.tradeName || company?.legalName || '',
      company?.document ? `CNPJ ${company.document}` : '',
      '----------------------------------------',
      '*** COMPROVANTE NÃO FISCAL ***',
      '*** NÃO É DOCUMENTO FISCAL ***',
      `Venda #${s.number}  ${s.completedAt.toLocaleString('pt-BR', { timeZone: company?.timezone ?? 'America/Sao_Paulo' })}`,
      s.customer ? `Cliente: ${s.customer.name}` : 'Consumidor não identificado',
      `Operador: ${s.operatorName ?? ''}`,
      '----------------------------------------',
      ...s.items.map((i) => `${i.description}\n  ${i.quantity} ${i.unitCode} x ${brl(i.unitPrice)}${i.discount.gt(0) ? ` -${brl(i.discount)}` : ''} = ${brl(i.total)}`),
      '----------------------------------------',
      `Subtotal: ${brl(s.subtotal)}`,
      s.discountTotal.gt(0) ? `Descontos: -${brl(s.discountTotal)}` : '',
      s.serviceFee.gt(0) ? `Taxa de serviço: ${brl(s.serviceFee)}` : '',
      `TOTAL: ${brl(s.total)}`,
      ...s.payments.filter((p) => p.status === 'CONFIRMED' || p.status === 'REFUNDED').map((p) => `${METHOD_PT[p.methodCode] ?? p.methodCode}: ${brl(p.amount)}${p.changeGiven?.gt(0) ? ` (troco ${brl(p.changeGiven)})` : ''}${p.status === 'REFUNDED' ? ' [ESTORNADO]' : ''}`),
      s.creditTotal.gt(0) ? `A prazo: ${brl(s.creditTotal)}` : '',
      ...s.receivables.map((r) => `  Venc. ${r.dueDate.toLocaleDateString('pt-BR')}: ${brl(r.amount)}`),
      ...(await this.loyaltyLines(ctx.tenantId, s, brl)),
      ...(s.status === 'CANCELLED' ? [] : await this.containers.receiptLines(ctx.tenantId, s)),
      s.status === 'CANCELLED' ? '*** VENDA CANCELADA ***' : '',
      settings?.receiptFooter ?? '',
    ].filter(Boolean);
    return { text: lines.join('\n'), nonFiscal: true };
  }

  @Post(':id/cancel')
  @Perms('sales.cancel')
  @ZBody(cancelSchema)
  cancel(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof cancelSchema>) {
    return this.sales.cancel(ctx, id, body.reason);
  }

  @Post(':id/returns')
  @Perms('sales.return')
  @ZBody(returnSchema)
  returnItems(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof returnSchema>) {
    return this.sales.return(ctx, id, body);
  }
}
