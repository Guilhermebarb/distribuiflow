import { Body, Controller, Get, Injectable, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, Dec, money, sum } from '../../common/money';
import { toXlsx } from '../../common/xlsx';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { FinanceService } from './finance.service';

/**
 * Comissão de vendedores.
 *  - Quem recebe: o vendedor do pedido (vendedor externo) e, se marcado, o operador nas vendas de balcão (sem pedido).
 *  - Base: valor dos itens vendidos (já com descontos), proporcional ao que não foi devolvido; vendas canceladas
 *    não entram; taxa de entrega não entra.
 *  - Percentual: o da categoria do produto, se houver; senão, o do vendedor.
 *  - Pagamento: registra o período e gera conta a pagar; o mesmo período não é pago duas vezes.
 */
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

@Injectable()
export class CommissionsService {
  constructor(private readonly prisma: PrismaService, private readonly finance: FinanceService, private readonly audit: AuditService) {}

  /** Pessoas que podem ter comissão: vendedores externos e quem vende no PDV. */
  private async people(tenantId: string) {
    const m = await this.prisma.membership.findMany({
      where: { tenantId, active: true, role: { permissions: { some: { permissionKey: { in: ['field.sell', 'sales.create'] } } } } },
      include: { user: { select: { id: true, name: true } }, role: { select: { name: true, key: true } } },
    });
    return m.map((x) => ({ id: x.user.id, name: x.user.name, role: x.role.name }));
  }

  async settings(tenantId: string) {
    const [people, rates, categories, catRates] = await Promise.all([
      this.people(tenantId),
      this.prisma.commissionRate.findMany({ where: { tenantId } }),
      this.prisma.category.findMany({ where: { tenantId }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      this.prisma.commissionCategoryRate.findMany({ where: { tenantId } }),
    ]);
    return {
      people: people.map((p) => { const r = rates.find((x) => x.userId === p.id); return { ...p, percent: r?.percent ?? null, includePdv: r?.includePdv ?? false }; }),
      categories: categories.map((c) => ({ ...c, percent: catRates.find((x) => x.categoryId === c.id)?.percent ?? null })),
    };
  }

  async setRate(ctx: Ctx, input: { userId: string; percent: string | null; includePdv: boolean }) {
    if (!(await this.people(ctx.tenantId)).some((p) => p.id === input.userId)) throw new NotFound('Vendedor');
    if (input.percent === null) await this.prisma.commissionRate.deleteMany({ where: { tenantId: ctx.tenantId, userId: input.userId } });
    else await this.prisma.commissionRate.upsert({
      where: { tenantId_userId: { tenantId: ctx.tenantId, userId: input.userId } },
      update: { percent: D(input.percent), includePdv: input.includePdv }, create: { tenantId: ctx.tenantId, userId: input.userId, percent: D(input.percent), includePdv: input.includePdv },
    });
    await this.audit.log(ctx as any, 'commission.rate', 'commission_rate', input.userId, input);
    return this.settings(ctx.tenantId);
  }

  async setCategoryRate(ctx: Ctx, input: { categoryId: string; percent: string | null }) {
    if (!(await this.prisma.category.findFirst({ where: { id: input.categoryId, tenantId: ctx.tenantId } }))) throw new NotFound('Categoria');
    if (input.percent === null) await this.prisma.commissionCategoryRate.deleteMany({ where: { tenantId: ctx.tenantId, categoryId: input.categoryId } });
    else await this.prisma.commissionCategoryRate.upsert({
      where: { tenantId_categoryId: { tenantId: ctx.tenantId, categoryId: input.categoryId } },
      update: { percent: D(input.percent) }, create: { tenantId: ctx.tenantId, categoryId: input.categoryId, percent: D(input.percent) },
    });
    await this.audit.log(ctx as any, 'commission.category_rate', 'commission_category_rate', input.categoryId, input);
    return this.settings(ctx.tenantId);
  }

  /** Cálculo do período (from inclusivo, to exclusivo). */
  async compute(tenantId: string, from: Date, to: Date) {
    const [rates, catRates, people] = await Promise.all([
      this.prisma.commissionRate.findMany({ where: { tenantId } }),
      this.prisma.commissionCategoryRate.findMany({ where: { tenantId } }),
      this.people(tenantId),
    ]);
    const sales = await this.prisma.sale.findMany({ where: { tenantId, status: 'COMPLETED', completedAt: { gte: from, lt: to } }, include: { items: true }, orderBy: { completedAt: 'asc' } });
    const orders = await this.prisma.order.findMany({ where: { tenantId, id: { in: sales.map((s) => s.orderId).filter(Boolean) as string[] } }, select: { id: true, sellerId: true, number: true } });
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: [...new Set(sales.flatMap((s) => s.items.map((i) => i.productId)))] } }, select: { id: true, categoryId: true } });
    const catOf = new Map(products.map((p) => [p.id, p.categoryId]));
    const byUser = new Map<string, { base: Dec; commission: Dec; sales: any[] }>();
    for (const s of sales) {
      const order = s.orderId ? orders.find((o) => o.id === s.orderId) : null;
      let userId: string | null = null;
      if (order?.sellerId) userId = order.sellerId;
      else if (!s.orderId && rates.find((r) => r.userId === s.operatorId)?.includePdv) userId = s.operatorId;
      if (!userId) continue;
      const rate = rates.find((r) => r.userId === userId);
      let base = D(0);
      let commission = D(0);
      for (const it of s.items) {
        const kept = D(it.baseQuantity).gt(0) ? D(it.baseQuantity).minus(it.returnedBaseQuantity).dividedBy(it.baseQuantity) : D(0);
        if (kept.lte(0)) continue;
        const itemBase = money(D(it.total).times(kept));
        const cat = catOf.get(it.productId);
        const pct = catRates.find((c) => c.categoryId === cat)?.percent ?? rate?.percent ?? null;
        if (pct === null) continue;
        base = base.plus(itemBase);
        commission = commission.plus(itemBase.times(pct).dividedBy(100));
      }
      if (base.lte(0)) continue;
      const acc = byUser.get(userId) ?? { base: D(0), commission: D(0), sales: [] };
      acc.base = acc.base.plus(base);
      acc.commission = acc.commission.plus(commission);
      acc.sales.push({ saleId: s.id, number: s.number, orderNumber: order?.number ?? null, completedAt: s.completedAt, source: order?.sellerId ? 'PEDIDO' : 'BALCAO', base: money(base), commission: money(commission) });
      byUser.set(userId, acc);
    }
    const payments = await this.prisma.commissionPayment.findMany({ where: { tenantId, periodFrom: { lt: to }, periodTo: { gt: from } } });
    return [...byUser.entries()].map(([userId, v]) => ({
      userId, name: people.find((p) => p.id === userId)?.name ?? '(usuário removido)', base: money(v.base), commission: money(v.commission),
      paid: payments.filter((p) => p.userId === userId).map((p) => ({ id: p.id, from: p.periodFrom, to: p.periodTo, amount: p.amount, createdAt: p.createdAt })),
      sales: v.sales,
    })).sort((a, b) => Number(b.commission.minus(a.commission)));
  }

  async exportXlsx(tenantId: string, from: Date, to: Date) {
    const rows = (await this.compute(tenantId, from, to)).flatMap((u) => u.sales.map((s: any) => ({ vendedor: u.name, venda: s.number, pedido: s.orderNumber ?? '', origem: s.source === 'PEDIDO' ? 'Pedido' : 'Balcão', data: s.completedAt, base: Number(s.base), comissao: Number(s.commission) })));
    return toXlsx('Comissões', rows, [
      { key: 'vendedor', label: 'Vendedor', width: 26 }, { key: 'venda', label: 'Venda', type: 'number', width: 8 }, { key: 'pedido', label: 'Pedido', width: 8 }, { key: 'origem', label: 'Origem', width: 10 },
      { key: 'data', label: 'Data', type: 'datetime', width: 18 }, { key: 'base', label: 'Base', type: 'money', width: 14 }, { key: 'comissao', label: 'Comissão', type: 'money', width: 14 },
    ], { title: `Comissões de ${from.toLocaleDateString('pt-BR')} a ${new Date(to.getTime() - 1).toLocaleDateString('pt-BR')}` });
  }

  /** Paga a comissão do período: conta a pagar na categoria "Comissões"; não paga o mesmo período duas vezes. */
  async pay(ctx: Ctx, input: { userId: string; from: Date; to: Date; dueDate: Date }) {
    const overlap = await this.prisma.commissionPayment.findFirst({ where: { tenantId: ctx.tenantId, userId: input.userId, periodFrom: { lt: input.to }, periodTo: { gt: input.from } } });
    if (overlap) throw new BusinessError('COMMISSION_ALREADY_PAID', `Já existe comissão paga para este vendedor de ${overlap.periodFrom.toLocaleDateString('pt-BR')} a ${new Date(overlap.periodTo.getTime() - 1).toLocaleDateString('pt-BR')}.`);
    const row = (await this.compute(ctx.tenantId, input.from, input.to)).find((r) => r.userId === input.userId);
    if (!row || row.commission.lte(0)) throw new BusinessError('COMMISSION_ZERO', 'Não há comissão a pagar para este vendedor no período.');
    return this.prisma.tx(async (tx) => {
      let category = await tx.financialCategory.findFirst({ where: { tenantId: ctx.tenantId, kind: 'EXPENSE', name: 'Comissões' } });
      if (!category) category = await tx.financialCategory.create({ data: { tenantId: ctx.tenantId, kind: 'EXPENSE', name: 'Comissões' } });
      const label = `${input.from.toLocaleDateString('pt-BR')} a ${new Date(input.to.getTime() - 1).toLocaleDateString('pt-BR')}`;
      const [payable] = await this.finance.createPayables(tx, ctx as any, { description: `Comissão ${row.name} — ${label}`, categoryId: category.id }, { total: row.commission, installments: 1, firstDueDate: input.dueDate, intervalDays: 30 });
      const p = await tx.commissionPayment.create({ data: { tenantId: ctx.tenantId, userId: input.userId, periodFrom: input.from, periodTo: input.to, base: row.base, amount: row.commission, payableId: payable.id, createdById: ctx.userId } });
      await this.audit.log(ctx as any, 'commission.pay', 'commission_payment', p.id, { userId: input.userId, amount: row.commission.toString(), period: label }, tx);
      return { ...p, payableId: payable.id };
    });
  }
}

const range = (from?: string, to?: string) => {
  const f = from ? new Date(from) : new Date(new Date().setDate(1));
  const t = to ? new Date(to) : new Date();
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || t <= f) throw new BusinessError('INVALID_PERIOD', 'Período inválido.');
  return { from: f, to: t };
};
const rateSchema = z.object({ userId: z.string().max(64), percent: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).nullable(), includePdv: z.boolean().default(false) });
const catSchema = z.object({ categoryId: z.string().max(64), percent: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).nullable() });
const paySchema = z.object({ userId: z.string().max(64), from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }), dueDate: z.string().datetime({ offset: true }) });

@ApiTags('Comissões')
@Controller('commissions')
export class CommissionsController {
  constructor(private readonly commissions: CommissionsService) {}

  @Get('settings')
  @Perms('finance.view')
  settings(@Ctx() ctx: RequestContext) {
    return this.commissions.settings(ctx.tenantId);
  }

  @Put('rates')
  @Perms('finance.manage')
  @ZBody(rateSchema)
  rate(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof rateSchema>) {
    return this.commissions.setRate(ctx, body);
  }

  @Put('category-rates')
  @Perms('finance.manage')
  @ZBody(catSchema)
  categoryRate(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof catSchema>) {
    return this.commissions.setCategoryRate(ctx, body);
  }

  /** Período: from inclusivo, to exclusivo (ISO). */
  @Get()
  @Perms('finance.view')
  compute(@Ctx() ctx: RequestContext, @Query('from') from?: string, @Query('to') to?: string) {
    const r = range(from, to);
    return this.commissions.compute(ctx.tenantId, r.from, r.to);
  }

  @Get('export')
  @Perms('finance.view')
  async export(@Ctx() ctx: RequestContext, @Res() res: Response, @Query('from') from?: string, @Query('to') to?: string) {
    const r = range(from, to);
    const buf = await this.commissions.exportXlsx(ctx.tenantId, r.from, r.to);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="comissoes.xlsx"');
    res.send(buf);
  }

  @Post('pay')
  @Perms('finance.manage')
  @ZBody(paySchema)
  pay(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof paySchema>) {
    return this.commissions.pay(ctx, { userId: body.userId, from: new Date(body.from), to: new Date(body.to), dueDate: new Date(body.dueDate) });
  }
}
