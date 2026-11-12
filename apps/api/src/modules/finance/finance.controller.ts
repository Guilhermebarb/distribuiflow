import { BadRequestException, Body, Controller, Get, Param, PipeTransform, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money } from '../../common/money';
import { ZBody, ZQuery, zNonNegDecimal, zPage, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { CashService } from '../cash/cash.service';
import { FinanceService } from './finance.service';
import { ReportsService } from '../reports/reports.service';

const titleCreate = z.object({
  partnerId: z.string().optional(),
  description: z.string().min(2).max(200),
  categoryId: z.string().optional(),
  documentNumber: z.string().max(60).optional(),
  costCenter: z.string().max(60).optional(),
  issueDate: z.coerce.date().optional(),
  amount: zPositiveDecimal,
  installments: z.number().int().min(1).max(60).default(1),
  firstDueDate: z.coerce.date(),
  intervalDays: z.number().int().min(1).max(365).default(30),
});
const settleSchema = z.object({
  accountId: z.string().optional(),
  principal: zPositiveDecimal,
  interest: zNonNegDecimal.optional(),
  discount: zNonNegDecimal.optional(),
  settledAt: z.coerce.date().optional(),
  methodCode: z.string().max(30).optional(),
  /** Recebimento em dinheiro no caixa aberto do operador. */
  inCashSession: z.boolean().optional(),
  idempotencyKey: z.string().max(80).optional(),
});
const reverseSchema = z.object({ reason: z.string().min(3).max(300) });
const transferSchema = z.object({ fromAccountId: z.string(), toAccountId: z.string(), amount: zPositiveDecimal, description: z.string().max(200).optional(), occurredAt: z.coerce.date().optional() });
const accountSchema = z.object({ name: z.string().min(2).max(60), type: z.enum(['CASH', 'BANK', 'SETTLEMENT', 'OTHER']) });
const categorySchema = z.object({ name: z.string().min(2).max(60), kind: z.enum(['REVENUE', 'EXPENSE']) });
const titleQuery = zPage.extend({ status: z.string().optional(), overdue: z.enum(['true', 'false']).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional(), partnerId: z.string().optional() });
const periodQuery = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() });
class KindPipe implements PipeTransform {
  transform(v: string) {
    if (v !== 'payables' && v !== 'receivables') throw new BadRequestException('Tipo de título inválido');
    return v;
  }
}
const noteSchema = z.object({ note: z.string().min(2).max(500) });

@ApiTags('Financeiro')
@Controller('finance')
export class FinanceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly finance: FinanceService,
    private readonly cash: CashService,
    private readonly audit: AuditService,
    private readonly reports: ReportsService,
  ) {}

  @Get('accounts')
  @Perms('finance.view')
  accounts(@Ctx() ctx: RequestContext) {
    return this.prisma.financialAccount.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: 'asc' } });
  }

  @Post('accounts')
  @Perms('finance.manage')
  @ZBody(accountSchema)
  async createAccount(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof accountSchema>) {
    const a = await this.prisma.financialAccount.create({ data: { tenantId: ctx.tenantId, ...body } });
    await this.audit.log(ctx, 'finance.account_create', 'financial_account', a.id, body);
    return a;
  }

  @Get('accounts/:id/movements')
  @Perms('finance.view')
  async movements(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query('page') page = '1') {
    const acc = await this.prisma.financialAccount.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!acc) throw new NotFound('Conta financeira');
    const take = 50;
    const where = { tenantId: ctx.tenantId, financialAccountId: id };
    const [items, total] = await Promise.all([
      this.prisma.bankMovement.findMany({ where, orderBy: { occurredAt: 'desc' }, take, skip: (Math.max(1, Number(page) || 1) - 1) * take }),
      this.prisma.bankMovement.count({ where }),
    ]);
    return { account: acc, items, total };
  }

  @Post('transfers')
  @Perms('finance.transfer')
  @ZBody(transferSchema)
  transfer(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof transferSchema>) {
    return this.prisma.tx((tx) => this.finance.transfer(tx, ctx, body));
  }

  @Get('categories')
  @Perms('finance.view')
  categories(@Ctx() ctx: RequestContext) {
    return this.prisma.financialCategory.findMany({ where: { tenantId: ctx.tenantId }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
  }

  @Post('categories')
  @Perms('finance.manage')
  @ZBody(categorySchema)
  createCategory(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof categorySchema>) {
    return this.prisma.financialCategory.create({ data: { tenantId: ctx.tenantId, ...body } });
  }

  // ── Títulos ──
  private titleWhere(ctx: RequestContext, q: z.infer<typeof titleQuery>, partnerKey: 'supplierId' | 'customerId') {
    return {
      tenantId: ctx.tenantId,
      ...(q.status ? { status: { in: q.status.split(',') as any } } : {}),
      ...(q.overdue === 'true' ? { status: { in: ['OPEN', 'PARTIAL'] as any }, dueDate: { lt: new Date() } } : {}),
      ...(q.from || q.to ? { dueDate: { gte: q.from, lte: q.to } } : {}),
      ...(q.partnerId ? { [partnerKey]: q.partnerId } : {}),
      ...(q.q ? { description: { contains: q.q, mode: 'insensitive' as const } } : {}),
    };
  }

  @Get('payables')
  @Perms('finance.view')
  @ZQuery(titleQuery)
  async payables(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof titleQuery>) {
    const where = this.titleWhere(ctx, q, 'supplierId') as Prisma.AccountPayableWhereInput;
    const [items, total, agg] = await Promise.all([
      this.prisma.accountPayable.findMany({ where, include: { supplier: { select: { name: true } } }, orderBy: { dueDate: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.accountPayable.count({ where }),
      this.prisma.accountPayable.aggregate({ where, _sum: { amount: true, paidAmount: true } }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize, totals: { amount: agg._sum.amount ?? 0, paid: agg._sum.paidAmount ?? 0 } };
  }

  @Get('receivables')
  @Perms('finance.view')
  @ZQuery(titleQuery)
  async receivables(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof titleQuery>) {
    const where = this.titleWhere(ctx, q, 'customerId') as Prisma.AccountReceivableWhereInput;
    const [items, total, agg] = await Promise.all([
      this.prisma.accountReceivable.findMany({ where, include: { customer: { select: { name: true } } }, orderBy: { dueDate: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.accountReceivable.count({ where }),
      this.prisma.accountReceivable.aggregate({ where, _sum: { amount: true, receivedAmount: true } }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize, totals: { amount: agg._sum.amount ?? 0, received: agg._sum.receivedAmount ?? 0 } };
  }

  @Get('titles/:kind/:id')
  @Perms('finance.view')
  async title(@Ctx() ctx: RequestContext, @Param('kind', KindPipe) kind: string, @Param('id') id: string) {
    const t: any =
      kind === 'payables'
        ? await this.prisma.accountPayable.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { supplier: { select: { name: true } } } })
        : await this.prisma.accountReceivable.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { customer: { select: { name: true } } } });
    if (!t) throw new NotFound('Título');
    const settlements = await this.prisma.financialSettlement.findMany({ where: { tenantId: ctx.tenantId, ...(kind === 'payables' ? { payableId: id } : { receivableId: id }) }, orderBy: { createdAt: 'asc' } });
    return { ...t, settlements };
  }

  @Post('payables')
  @Perms('finance.manage')
  @ZBody(titleCreate)
  createPayable(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof titleCreate>) {
    return this.prisma.tx((tx) =>
      this.finance.createPayables(tx, ctx, { supplierId: body.partnerId, description: body.description, categoryId: body.categoryId, documentNumber: body.documentNumber, costCenter: body.costCenter, issueDate: body.issueDate },
        { total: body.amount, installments: body.installments, firstDueDate: body.firstDueDate, intervalDays: body.intervalDays }),
    );
  }

  @Post('receivables')
  @Perms('finance.manage')
  @ZBody(titleCreate)
  createReceivable(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof titleCreate>) {
    return this.prisma.tx((tx) =>
      this.finance.createReceivables(tx, ctx, { customerId: body.partnerId, description: body.description, categoryId: body.categoryId, issueDate: body.issueDate },
        { total: body.amount, installments: body.installments, firstDueDate: body.firstDueDate, intervalDays: body.intervalDays }),
    );
  }

  @Post('titles/:kind/:id/settle')
  @Perms('finance.manage')
  @ZBody(settleSchema)
  settle(@Ctx() ctx: RequestContext, @Param('kind', KindPipe) kind: string, @Param('id') id: string, @Body() body: z.infer<typeof settleSchema>) {
    return this.prisma.tx(async (tx) => {
      let accountId = body.accountId;
      let sessionId: string | undefined;
      if (body.inCashSession) {
        if (kind !== 'receivables') throw new BusinessError('CASH_ONLY_RECEIVABLE', 'Pagamento de contas pelo caixa: use sangria');
        const session = await this.cash.current(ctx, tx);
        if (!session) throw new BusinessError('CASH_NOT_OPEN', 'Abra o caixa para receber em dinheiro');
        await this.cash.lockOpenSession(tx, ctx, session.id);
        sessionId = session.id;
        accountId = (await this.finance.accountByType(tx, ctx.tenantId, 'CASH')).id;
      }
      if (!accountId) throw new BusinessError('ACCOUNT_REQUIRED', 'Informe a conta financeira');
      if (!(await tx.financialAccount.findFirst({ where: { id: accountId, tenantId: ctx.tenantId, active: true } }))) throw new NotFound('Conta financeira');
      const s = await this.finance.settle(tx, ctx, kind === 'payables' ? 'payable' : 'receivable', {
        titleId: id, accountId, principal: body.principal, interest: body.interest, discount: body.discount, settledAt: body.settledAt,
        methodCode: body.inCashSession ? 'CASH' : body.methodCode, idempotencyKey: body.idempotencyKey,
      });
      if (sessionId) {
        await tx.cashMovement.create({ data: { tenantId: ctx.tenantId, cashSessionId: sessionId, type: 'RECEIVABLE_CASH', amount: s.total, userId: ctx.userId, reason: `Recebimento de título` } });
      }
      return s;
    });
  }

  @Post('titles/:kind/:id/cancel')
  @Perms('finance.manage')
  @ZBody(reverseSchema)
  async cancelTitle(@Ctx() ctx: RequestContext, @Param('kind', KindPipe) kind: string, @Param('id') id: string, @Body() body: z.infer<typeof reverseSchema>) {
    const data = { status: 'CANCELLED' as const, cancelledAt: new Date() };
    const r =
      kind === 'payables'
        ? await this.prisma.accountPayable.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'OPEN', paidAmount: 0 }, data })
        : await this.prisma.accountReceivable.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'OPEN', receivedAmount: 0, saleId: null }, data });
    if (!r.count) throw new BusinessError('CANNOT_CANCEL', 'Somente títulos em aberto, sem baixas e não originados de venda podem ser cancelados');
    await this.audit.log(ctx, `${kind}.cancel`, kind, id, body);
    return { ok: true };
  }

  @Post('receivables/:id/collection-notes')
  @Perms('finance.manage')
  @ZBody(noteSchema)
  async collectionNote(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof noteSchema>) {
    const r = await this.prisma.accountReceivable.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!r) throw new NotFound('Conta a receber');
    const notes = Array.isArray(r.collectionNotes) ? (r.collectionNotes as any[]) : [];
    notes.push({ at: new Date().toISOString(), userId: ctx.userId, userName: ctx.userName, note: body.note });
    await this.prisma.accountReceivable.update({ where: { id }, data: { collectionNotes: notes } });
    return { ok: true };
  }

  @Post('settlements/:id/reverse')
  @Perms('finance.manage')
  @ZBody(reverseSchema)
  reverse(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof reverseSchema>) {
    return this.prisma.tx((tx) => this.finance.reverseSettlement(tx, ctx, id, body.reason));
  }

  @Get('cash-flow')
  @Perms('reports.financial')
  @ZQuery(periodQuery)
  cashFlow(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof periodQuery>) {
    return this.reports.cashFlow(ctx.tenantId, q.from, q.to);
  }

  @Get('management-result')
  @Perms('reports.financial')
  @ZQuery(periodQuery)
  dre(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof periodQuery>) {
    return this.reports.managementResult(ctx.tenantId, q.from, q.to);
  }

  @Get('summary')
  @Perms('finance.view')
  async summary(@Ctx() ctx: RequestContext) {
    const now = new Date();
    const [accounts, payOpen, recOpen, payOver, recOver] = await Promise.all([
      this.prisma.financialAccount.findMany({ where: { tenantId: ctx.tenantId, active: true } }),
      this.prisma.accountPayable.findMany({ where: { tenantId: ctx.tenantId, status: { in: ['OPEN', 'PARTIAL'] } }, select: { amount: true, paidAmount: true } }),
      this.prisma.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, status: { in: ['OPEN', 'PARTIAL'] } }, select: { amount: true, receivedAmount: true } }),
      this.prisma.accountPayable.findMany({ where: { tenantId: ctx.tenantId, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lt: now } }, select: { amount: true, paidAmount: true } }),
      this.prisma.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lt: now } }, select: { amount: true, receivedAmount: true } }),
    ]);
    const s = (rows: { amount: any; paidAmount?: any; receivedAmount?: any }[]) => money(rows.reduce((a, r) => a.plus(D(r.amount).minus(r.paidAmount ?? r.receivedAmount ?? 0)), D(0))).toString();
    return { accounts, payableOpen: s(payOpen), receivableOpen: s(recOpen), payableOverdue: s(payOver), receivableOverdue: s(recOver) };
  }
}
