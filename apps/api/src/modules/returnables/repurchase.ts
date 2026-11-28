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

  async list(tenantId: string, aheadDays: number, now = new Date()) {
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
    }).filter((s) => s.intervalUsed > 0 && s.daysUntil <= aheadDays && s.daysUntil >= -MAX_LATE_DAYS);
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
      if (busy) { hidden++; continue; }
      rows.push({
        customer: c, containerType: t, purchases: s.days.length,
        lastPurchaseAt: new Date(s.last * DAY + BRT), intervalDays: s.intervalUsed, estimated: s.estimated,
        nextAt: new Date((s.last + s.intervalUsed) * DAY + BRT), daysUntil: s.daysUntil, usualQuantity: s.usual,
      });
    }
    rows.sort((a, b) => a.daysUntil - b.daysUntil || a.customer.name.localeCompare(b.customer.name));
    return { rows, hidden };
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

  @Post('contacts')
  @Perms('customers.view')
  @HttpCode(200)
  @ZBody(contactSchema)
  contact(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof contactSchema>) { return this.svc.contact(ctx, body); }
}
