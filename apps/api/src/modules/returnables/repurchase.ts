import { Body, Controller, Get, HttpCode, Injectable, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { NotFound } from '../../common/errors';
import { ZBody, ZQuery } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * "Chamar hoje" (gás, água e outros retornáveis): de quanto em quanto tempo cada cliente compra cada tipo de
 * vasilhame (mediana dos intervalos entre compras) e quem está para acabar ou já passou do ponto.
 *  - Cliente com 1 compra só: usa o intervalo típico daquele vasilhame entre os outros clientes (marcado "estimado").
 *  - Some da lista: quem tem pedido em aberto feito depois da última compra, ou quem a loja já chamou nos últimos dias.
 *  - Quem passou muito do ponto (mais de 60 dias de atraso) não entra: provavelmente mudou de fornecedor.
 */
const DAY = 86_400_000;
const BRT = 3 * 3600_000;
const LOOKBACK_DAYS = 365;
const MAX_LATE_DAYS = 60;
const SNOOZE_DAYS = 3;
/** Dia no fuso de Brasília (número de dias desde 1970). */
const dayOf = (d: Date) => Math.floor((d.getTime() - BRT) / DAY);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const reportQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const repurchaseQuery = z.object({ aheadDays: z.coerce.number().int().min(0).max(30).default(2) });
const contactSchema = z.object({ customerId: z.string().max(64), containerTypeId: z.string().max(64), outcome: z.enum(['CALLED', 'WHATSAPP', 'NOT_NOW']) });

export type RepurchaseRow = {
  customer: { id: string; name: string; phone: string | null; whatsapp: string | null };
  containerType: { id: string; name: string };
  purchases: number; lastPurchaseAt: Date; intervalDays: number; estimated: boolean;
  nextAt: Date; daysUntil: number; usualQuantity: number;
};

@Injectable()
export class RepurchaseService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(tenantId: string, aheadDays: number, now = new Date(), opt: { minLate?: number; maxLate?: number; keepBusy?: boolean } = {}) {
    const maxLate = opt.maxLate ?? MAX_LATE_DAYS;
    const minLate = opt.minLate ?? -Infinity;
    const products = await this.prisma.product.findMany({ where: { tenantId, containerTypeId: { not: null } }, select: { id: true, containerTypeId: true, containerQty: true } });
    if (!products.length) return { rows: [] as RepurchaseRow[], hidden: 0 };
    const typeOf = new Map(products.map((p) => [p.id, { type: p.containerTypeId!, qty: Number(p.containerQty) || 1 }]));
    const items = await this.prisma.saleItem.findMany({
      where: { tenantId, productId: { in: products.map((p) => p.id) }, sale: { status: 'COMPLETED', customerId: { not: null }, completedAt: { gte: new Date(now.getTime() - LOOKBACK_DAYS * DAY) } } },
      select: { productId: true, baseQuantity: true, sale: { select: { customerId: true, completedAt: true } } },
    });
    // (cliente, vasilhame) → dia → quantidade de vasilhames
    const groups = new Map<string, Map<number, number>>();
    for (const it of items) {
      const t = typeOf.get(it.productId)!;
      const k = `${it.sale.customerId}|${t.type}`;
      const days = groups.get(k) ?? new Map<number, number>();
      const d = dayOf(it.sale.completedAt);
      days.set(d, (days.get(d) ?? 0) + Number(it.baseQuantity) * t.qty);
      groups.set(k, days);
    }
    const stats = [...groups.entries()].map(([k, days]) => {
      const [customerId, typeId] = k.split('|');
      const sorted = [...days.keys()].sort((a, b) => a - b);
      const gaps = sorted.slice(1).map((d, i) => d - sorted[i]).filter((g) => g >= 3);
      return { customerId, typeId, days: sorted, last: sorted[sorted.length - 1], interval: median(gaps), usual: median([...days.values()]) };
    });
    // Intervalo típico por vasilhame, para quem comprou uma vez só.
    const typical = new Map<string, number>();
    for (const typeId of new Set(stats.map((s) => s.typeId))) {
      const xs = stats.filter((s) => s.typeId === typeId && s.interval > 0).map((s) => s.interval);
      if (xs.length) typical.set(typeId, median(xs));
    }
    const today = dayOf(now);
    const due = stats.map((s) => {
      const interval = s.interval || typical.get(s.typeId) || 0;
      return { ...s, intervalUsed: Math.round(interval), estimated: !s.interval, daysUntil: interval ? Math.round(s.last + interval) - today : Infinity };
    }).filter((s) => s.intervalUsed > 0 && s.daysUntil <= aheadDays && s.daysUntil >= -maxLate && -s.daysUntil >= minLate);
    if (!due.length) return { rows: [] as RepurchaseRow[], hidden: 0 };

    const customerIds = [...new Set(due.map((s) => s.customerId))];
    const [customers, types, openOrders, contacts] = await Promise.all([
      this.prisma.customer.findMany({ where: { tenantId, id: { in: customerIds }, status: 'ACTIVE' }, select: { id: true, name: true, phone: true, whatsapp: true } }),
      this.prisma.containerType.findMany({ where: { tenantId, active: true }, select: { id: true, name: true } }),
      this.prisma.order.findMany({ where: { tenantId, customerId: { in: customerIds }, status: { notIn: ['DELIVERED', 'CANCELLED'] } }, select: { customerId: true, createdAt: true } }),
      this.prisma.repurchaseContact.findMany({ where: { tenantId, customerId: { in: customerIds }, createdAt: { gte: new Date(now.getTime() - SNOOZE_DAYS * DAY) } }, select: { customerId: true, containerTypeId: true, createdAt: true } }),
    ]);
    let hidden = 0;
    const rows: RepurchaseRow[] = [];
    for (const s of due) {
      const c = customers.find((x) => x.id === s.customerId);
      const t = types.find((x) => x.id === s.typeId);
      if (!c || !t) continue;
      const busy = openOrders.some((o) => o.customerId === s.customerId && dayOf(o.createdAt) >= s.last)
        || contacts.some((x) => x.customerId === s.customerId && x.containerTypeId === s.typeId && dayOf(x.createdAt) >= s.last);
      if (busy && !opt.keepBusy) { hidden++; continue; }
      rows.push({
        customer: c, containerType: t, purchases: s.days.length,
        lastPurchaseAt: new Date(s.last * DAY + BRT), intervalDays: s.intervalUsed, estimated: s.estimated,
        nextAt: new Date((s.last + s.intervalUsed) * DAY + BRT), daysUntil: s.daysUntil, usualQuantity: s.usual,
      });
    }
    rows.sort((a, b) => a.daysUntil - b.daysUntil || a.customer.name.localeCompare(b.customer.name));
    return { rows, hidden };
  }

  /**
   * Relatório de gás, água e retornáveis no período (datas de Brasília):
   *  - por dia e vasilhame: cheios vendidos, completos (vasilhame vendido junto), vazios recebidos;
   *  - por vasilhame: faturamento, custo e margem dos produtos cheios (margem por unidade);
   *  - clientes que pararam de comprar (passaram bem do ponto de recompra, até 1 ano).
   */
  async report(tenantId: string, from: string, to: string, now = new Date()) {
    const start = new Date(`${from}T03:00:00.000Z`);
    const end = new Date(new Date(`${to}T03:00:00.000Z`).getTime() + DAY);
    const [types, products] = await Promise.all([
      this.prisma.containerType.findMany({ where: { tenantId }, select: { id: true, name: true } }),
      this.prisma.product.findMany({ where: { tenantId, OR: [{ containerTypeId: { not: null } }, { containerSaleTypeId: { not: null } }] }, select: { id: true, containerTypeId: true, containerQty: true, containerSaleTypeId: true } }),
    ]);
    if (!products.length) return { days: [], totals: [], stopped: [] };
    const [items, emptyMoves] = await Promise.all([
      this.prisma.saleItem.findMany({
        where: { tenantId, productId: { in: products.map((p) => p.id) }, sale: { status: 'COMPLETED', completedAt: { gte: start, lt: end } } },
        select: { productId: true, baseQuantity: true, total: true, costTotal: true, sale: { select: { completedAt: true } } },
      }),
      this.prisma.containerStockMovement.findMany({ where: { tenantId, kind: { in: ['SALE', 'SALE_REVERSAL'] }, createdAt: { gte: start, lt: end } }, select: { containerTypeId: true, quantity: true, createdAt: true } }),
    ]);
    const name = (id: string) => types.find((t) => t.id === id)?.name ?? 'Vasilhame';
    const dayKey = (d: Date) => new Date(d.getTime() - BRT).toISOString().slice(0, 10);
    const days = new Map<string, { day: string; containerTypeId: string; name: string; full: number; complete: number; empties: number }>();
    const row = (day: string, t: string) => {
      const k = `${day}|${t}`;
      if (!days.has(k)) days.set(k, { day, containerTypeId: t, name: name(t), full: 0, complete: 0, empties: 0 });
      return days.get(k)!;
    };
    const totals = new Map<string, { containerTypeId: string; name: string; full: number; complete: number; empties: number; revenue: number; cost: number }>();
    const tot = (t: string) => {
      if (!totals.has(t)) totals.set(t, { containerTypeId: t, name: name(t), full: 0, complete: 0, empties: 0, revenue: 0, cost: 0 });
      return totals.get(t)!;
    };
    for (const it of items) {
      const p = products.find((x) => x.id === it.productId)!;
      const d = dayKey(it.sale.completedAt);
      if (p.containerTypeId) {
        const q = Number(it.baseQuantity) * (Number(p.containerQty) || 1);
        row(d, p.containerTypeId).full += q;
        const t = tot(p.containerTypeId);
        t.full += q; t.revenue += Number(it.total); t.cost += Number(it.costTotal);
      }
      if (p.containerSaleTypeId) {
        row(d, p.containerSaleTypeId).complete += Number(it.baseQuantity);
        tot(p.containerSaleTypeId).complete += Number(it.baseQuantity);
      }
    }
    for (const m of emptyMoves) {
      row(dayKey(m.createdAt), m.containerTypeId).empties += Number(m.quantity);
      tot(m.containerTypeId).empties += Number(m.quantity);
    }
    const r2 = (n: number) => Math.round(n * 100) / 100;
    return {
      days: [...days.values()].sort((a, b) => b.day.localeCompare(a.day) || a.name.localeCompare(b.name)),
      totals: [...totals.values()].map((t) => ({
        ...t, revenue: r2(t.revenue), cost: r2(t.cost), margin: r2(t.revenue - t.cost),
        marginPerUnit: t.full ? r2((t.revenue - t.cost) / t.full) : 0, marginPercent: t.revenue ? r2(((t.revenue - t.cost) / t.revenue) * 100) : 0,
      })),
      stopped: await this.stopped(tenantId, now),
    };
  }

  /** Clientes que passaram bem do ponto de recompra (mais de 60 dias de atraso, até 1 ano): provavelmente foram para outro fornecedor. */
  async stopped(tenantId: string, now = new Date()) {
    const { rows } = await this.list(tenantId, 0, now, { minLate: MAX_LATE_DAYS + 1, maxLate: LOOKBACK_DAYS, keepBusy: true });
    return rows.map((r) => ({ customer: r.customer, containerType: r.containerType, lastPurchaseAt: r.lastPurchaseAt, intervalDays: r.intervalDays, daysLate: -r.daysUntil, purchases: r.purchases }));
  }

  async contact(ctx: RequestContext, input: z.infer<typeof contactSchema>) {
    const c = await this.prisma.customer.findFirst({ where: { id: input.customerId, tenantId: ctx.tenantId }, select: { id: true } });
    if (!c) throw new NotFound('Cliente');
    if (!(await this.prisma.containerType.findFirst({ where: { id: input.containerTypeId, tenantId: ctx.tenantId }, select: { id: true } }))) throw new NotFound('Vasilhame');
    const r = await this.prisma.repurchaseContact.create({ data: { tenantId: ctx.tenantId, ...input, userId: ctx.userId } });
    await this.audit.log(ctx, 'repurchase.contact', 'customer', input.customerId, input);
    return r;
  }
}

@ApiTags('Vasilhames')
@Controller('repurchase')
export class RepurchaseController {
  constructor(private readonly svc: RepurchaseService) {}

  @Get()
  @Perms('customers.view')
  @ZQuery(repurchaseQuery)
  list(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof repurchaseQuery>) { return this.svc.list(ctx.tenantId, q.aheadDays); }

  @Get('report')
  @Perms('reports.view')
  @ZQuery(reportQuery)
  report(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof reportQuery>) { return this.svc.report(ctx.tenantId, q.from, q.to); }

  @Post('contacts')
  @Perms('customers.view')
  @HttpCode(200)
  @ZBody(contactSchema)
  contact(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof contactSchema>) { return this.svc.contact(ctx, body); }
}
