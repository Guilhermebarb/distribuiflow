import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { PermissionKey } from '@distribuiflow/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { sendCsv, toCsv } from '../../common/csv';
import { sendXlsx, toXlsx } from '../../common/xlsx';
import { Forbidden, NotFound } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { ZQuery } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { period, ReportResult, ReportsService } from './reports.service';
import { PlanService } from '../tenancy/plan.service';

const q = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  format: z.enum(['json', 'csv', 'xlsx']).default('json'),
  operatorId: z.string().optional(),
  customerId: z.string().optional(),
  categoryId: z.string().optional(),
  type: z.string().optional(),
});
type Q = z.infer<typeof q>;

type Def = { label: string; perm: PermissionKey; group: string; advanced?: boolean; run: (s: ReportsService, t: string, q: Q) => Promise<ReportResult> };

export const REPORTS: Record<string, Def> = {
  'sales-by-day': { label: 'Vendas por dia', perm: 'reports.view', group: 'Vendas', run: (s, t, q) => s.salesByDay(t, q.from, q.to, q) },
  'sales-by-period': { label: 'Vendas por período (filtros)', perm: 'reports.view', group: 'Vendas', run: (s, t, q) => s.salesByDay(t, q.from, q.to, q) },
  'sales-by-operator': { label: 'Vendas por operador', perm: 'reports.view', group: 'Vendas', advanced: true, run: (s, t, q) => s.salesByOperator(t, q.from, q.to) },
  'sales-by-customer': { label: 'Vendas por cliente', perm: 'reports.view', group: 'Vendas', advanced: true, run: (s, t, q) => s.salesByCustomer(t, q.from, q.to) },
  'sales-by-product': { label: 'Vendas por produto', perm: 'reports.view', group: 'Vendas', run: (s, t, q) => s.salesByProduct(t, q.from, q.to, undefined, q.categoryId) },
  'top-products': { label: 'Produtos mais vendidos', perm: 'reports.view', group: 'Vendas', run: (s, t, q) => s.salesByProduct(t, q.from, q.to, 20, q.categoryId) },
  'orders-by-channel': { label: 'Pedidos por canal', perm: 'reports.view', group: 'Vendas', advanced: true, run: (s, t, q) => s.ordersByChannel(t, q.from, q.to) },
  'stock-current': { label: 'Estoque atual', perm: 'reports.view', group: 'Estoque', run: (s, t) => s.stockCurrent(t) },
  'stock-below-min': { label: 'Produtos abaixo do mínimo', perm: 'reports.view', group: 'Estoque', run: (s, t) => s.stockCurrent(t, true) },
  'lots-expiring': { label: 'Lotes vencendo (30 dias)', perm: 'reports.view', group: 'Estoque', run: (s, t) => s.lotsExpiring(t, 30) },
  'stock-movements': { label: 'Histórico de movimentações', perm: 'reports.view', group: 'Estoque', run: (s, t, q) => s.stockMovements(t, q.from, q.to, q.type) },
  'goods-receipts': { label: 'Entradas de mercadorias', perm: 'reports.view', group: 'Compras', run: (s, t, q) => s.stockMovements(t, q.from, q.to, 'PURCHASE_IN') },
  'purchases-by-supplier': { label: 'Compras por fornecedor', perm: 'reports.view', group: 'Compras', advanced: true, run: (s, t, q) => s.purchasesBySupplier(t, q.from, q.to) },
  payables: { label: 'Contas a pagar', perm: 'reports.financial', group: 'Financeiro', run: (s, t, q) => s.titles(t, 'payable', q.from, q.to) },
  receivables: { label: 'Contas a receber', perm: 'reports.financial', group: 'Financeiro', run: (s, t, q) => s.titles(t, 'receivable', q.from, q.to) },
  delinquency: { label: 'Inadimplência', perm: 'reports.financial', group: 'Financeiro', advanced: true, run: (s, t) => s.titles(t, 'receivable', undefined, undefined, true) },
  'cash-flow': {
    label: 'Fluxo de caixa', perm: 'reports.financial', group: 'Financeiro',
    run: async (s, t, q) => {
      const cf = await s.cashFlow(t, q.from, q.to);
      return { title: 'Fluxo de caixa realizado', columns: [{ key: 'day', label: 'Dia', type: 'date' }, { key: 'inflow', label: 'Entradas', type: 'money' }, { key: 'outflow', label: 'Saídas', type: 'money' }, { key: 'net', label: 'Saldo do dia', type: 'money' }], rows: cf.realized, notes: cf.notes };
    },
  },
  'cash-closings': { label: 'Fechamentos de caixa', perm: 'cash.view_all', group: 'Caixa', run: (s, t, q) => s.cashClosings(t, q.from, q.to) },
  'cash-differences': { label: 'Diferenças de caixa', perm: 'cash.view_all', group: 'Caixa', run: (s, t, q) => s.cashClosings(t, q.from, q.to, true) },
  'gross-margin': { label: 'Margem bruta estimada', perm: 'reports.financial', group: 'Financeiro', advanced: true, run: (s, t, q) => s.grossMargin(t, q.from, q.to) },
  'expenses-by-category': { label: 'Despesas por categoria', perm: 'reports.financial', group: 'Financeiro', advanced: true, run: (s, t, q) => s.expensesByCategory(t, q.from, q.to) },
  audit: { label: 'Histórico de auditoria', perm: 'audit.view', group: 'Administração', run: (s, t, q) => s.auditLog(t, q.from, q.to) },
};

@ApiTags('Relatórios')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService, private readonly audit: AuditService, private readonly plans: PlanService) {}

  @Get()
  async list(@Ctx() ctx: RequestContext) {
    const extra = await this.plans.hasFeature(ctx.tenantId, 'extra_reports');
    return Object.entries(REPORTS)
      .filter(([, d]) => ctx.permissions.has(d.perm))
      .map(([key, d]) => ({ key, label: d.label, group: d.group, advanced: !!d.advanced, locked: !!d.advanced && !extra }));
  }

  @Get(':key')
  @ZQuery(q)
  async run(@Ctx() ctx: RequestContext, @Param('key') key: string, @Query() query: Q, @Res({ passthrough: true }) res: Response) {
    const def = REPORTS[key];
    if (!def) throw new NotFound('Relatório');
    if (!ctx.permissions.has(def.perm)) throw new Forbidden(`Permissão necessária: ${def.perm}`);
    if (def.advanced && !(await this.plans.hasFeature(ctx.tenantId, 'extra_reports'))) {
      throw new Forbidden('Relatório avançado: disponível nos planos Pro e Business. Veja em Configurações › Assinatura.', 'PLAN_FEATURE');
    }
    const result = await def.run(this.reports, ctx.tenantId, query);
    if (query.format === 'xlsx') {
      await this.audit.log(ctx, 'report.export', 'report', key, { from: query.from, to: query.to, rows: result.rows.length, format: 'xlsx' });
      const p = period(query.from, query.to);
      const title = `${result.title} — ${p.gte.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} a ${p.lte.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`;
      const cols = result.columns.map((c: any) => ({ key: c.key, label: c.label, type: (['money', 'number', 'percent', 'date', 'datetime'].includes(c.type) ? c.type : 'text') as any }));
      sendXlsx(res, `${key}.xlsx`, await toXlsx(def.label, result.rows, cols, { title }));
      return;
    }
    if (query.format === 'csv') {
      await this.audit.log(ctx, 'report.export', 'report', key, { from: query.from, to: query.to, rows: result.rows.length });
      sendCsv(res, `${key}.csv`, toCsv(result.rows, result.columns));
      return;
    }
    return { key, ...result, period: period(query.from, query.to) };
  }
}

@ApiTags('Dashboard')
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly reports: ReportsService, private readonly prisma: PrismaService) {}

  /** Indicadores calculados exclusivamente a partir dos registros do banco. */
  @Get()
  @Perms('dashboard.view')
  @ZQuery(q)
  async get(@Ctx() ctx: RequestContext, @Query() query: Q) {
    const t = ctx.tenantId;
    const tz = await this.reports.tzOf(t);
    const { start: todayStart } = this.reports.todayRange(tz);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 3));
    const from = query.from ?? new Date(now.getTime() - 30 * 86400_000);
    const to = query.to ?? now;
    const fin = ctx.permissions.has('reports.financial') || ctx.permissions.has('finance.view');

    const [today, month, periodSales, receiptsAgg, products, lowStock, overduePay, overdueRec, openRec, accounts, diffs] = await Promise.all([
      this.reports.completedSales(t, todayStart, now),
      this.reports.completedSales(t, monthStart, now),
      this.reports.salesByDay(t, from, to, { operatorId: query.operatorId, customerId: query.customerId }),
      this.prisma.goodsReceipt.aggregate({ where: { tenantId: t, receivedAt: { gte: from, lte: to } }, _sum: { total: true } }),
      this.prisma.product.count({ where: { tenantId: t, active: true } }),
      this.reports.stockCurrent(t, true),
      this.prisma.accountPayable.findMany({ where: { tenantId: t, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lt: now } }, select: { amount: true, paidAmount: true } }),
      this.prisma.accountReceivable.findMany({ where: { tenantId: t, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lt: now } }, select: { amount: true, receivedAmount: true } }),
      this.prisma.accountReceivable.findMany({ where: { tenantId: t, status: { in: ['OPEN', 'PARTIAL'] } }, select: { amount: true, receivedAmount: true, dueDate: true } }),
      fin ? this.prisma.financialAccount.findMany({ where: { tenantId: t, active: true }, select: { id: true, name: true, type: true, balance: true } }) : Promise.resolve([]),
      this.prisma.cashClosing.aggregate({ where: { tenantId: t, createdAt: { gte: from, lte: to }, NOT: { difference: 0 } }, _sum: { difference: true }, _count: true }),
    ]);
    const net = (rows: typeof today) => money(sum(rows.map((s) => s.total.minus(s.returnedTotal)))).toString();
    const dre = fin ? await this.reports.managementResult(t, from, to) : null;
    const openPay = await this.prisma.accountPayable.findMany({ where: { tenantId: t, status: { in: ['OPEN', 'PARTIAL'] } }, select: { amount: true, paidAmount: true, dueDate: true } });
    const buckets = (rows: { amount: any; dueDate: Date; paidAmount?: any; receivedAmount?: any }[]) => {
      const b = { overdue: D(0), d7: D(0), d30: D(0), later: D(0) };
      for (const r of rows) {
        const open = D(r.amount).minus(r.paidAmount ?? r.receivedAmount ?? 0);
        const days = (r.dueDate.getTime() - now.getTime()) / 86400_000;
        if (days < 0) b.overdue = b.overdue.plus(open);
        else if (days <= 7) b.d7 = b.d7.plus(open);
        else if (days <= 30) b.d30 = b.d30.plus(open);
        else b.later = b.later.plus(open);
      }
      return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, money(v).toString()]));
    };
    return {
      generatedAt: now,
      period: { from, to },
      kpis: {
        salesToday: net(today),
        salesTodayCount: today.length,
        salesMonth: net(month),
        receivedInPeriod: dre?.receivedInPeriod ?? null,
        pendingReceivable: money(sum(openRec.map((r) => r.amount.minus(r.receivedAmount)))).toString(),
        purchasesInPeriod: money(receiptsAgg._sum.total ?? 0).toString(),
        expensesInPeriod: dre?.operatingExpenses ?? null,
        overduePayable: money(sum(overduePay.map((r) => r.amount.minus(r.paidAmount)))).toString(),
        overdueReceivable: money(sum(overdueRec.map((r) => r.amount.minus(r.receivedAmount)))).toString(),
        overdueCount: overduePay.length + overdueRec.length,
        lowStockCount: lowStock.rows.length,
        productsCount: products,
        grossMarginPercent: dre?.grossMarginPercent ?? null,
        cashDifferences: money(diffs._sum.difference ?? 0).toString(),
        cashDifferencesCount: diffs._count,
      },
      accounts: accounts.map((a) => ({ ...a, balance: a.balance.toString() })),
      charts: {
        dailySales: periodSales.rows,
        monthlyRevenue: await this.reports.monthlyRevenue(t, 12),
        salesByCategory: await this.reports.salesByCategory(t, from, to),
        paymentMix: await this.reports.paymentMix(t, from, to),
        topProducts: (await this.reports.salesByProduct(t, from, to, 10, query.categoryId)).rows,
        expensesByCategory: dre?.expensesByCategory ?? [],
        dueBuckets: fin ? { payable: buckets(openPay), receivable: buckets(openRec) } : null,
      },
      lowStock: lowStock.rows.slice(0, 10),
    };
  }
}
