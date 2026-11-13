import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { toBaseQuantity } from '@distribuiflow/shared';
import { z } from 'zod';
import { AuditService, SequenceService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { PricingService } from '../catalog/pricing.service';

/**
 * Comandas e mesas.
 *  - Abrir por mesa/número/nome (não há duas abertas com o mesmo nome — índice único parcial no banco).
 *  - Lançar itens com o preço do momento (regra do PDV: tabela do cliente, promoção, embalagem).
 *  - Cancelar item lançado exige motivo e permissão própria (anti-desvio).
 *  - Transferir itens e juntar comandas.
 *  - Fechamento no PDV (checkout com tabId): o estoque só baixa ali.
 */
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;
export const tabSettings = (raw: unknown) => {
  const r = (raw ?? {}) as { serviceFeePercent?: number; tables?: number };
  return { serviceFeePercent: Number(r.serviceFeePercent ?? 10), tables: Number(r.tables ?? 0) };
};

@Injectable()
export class TabsService {
  constructor(private readonly prisma: PrismaService, private readonly pricing: PricingService, private readonly seq: SequenceService, private readonly audit: AuditService) {}

  async config(tenantId: string) {
    return tabSettings((await this.prisma.companySettings.findUnique({ where: { tenantId }, select: { tabs: true } }))?.tabs);
  }

  async saveConfig(ctx: Ctx, body: { serviceFeePercent: number; tables: number }) {
    await this.prisma.companySettings.update({ where: { tenantId: ctx.tenantId }, data: { tabs: body as any } });
    await this.audit.log(ctx as any, 'tabs.settings', 'company_settings', ctx.tenantId, body);
    return this.config(ctx.tenantId);
  }

  private summarize(tab: any, pct: number) {
    const active = (tab.items ?? []).filter((i: any) => !i.cancelledAt);
    const subtotal = money(sum(active.map((i: any) => i.total)));
    const serviceFee = money(subtotal.times(pct).dividedBy(100));
    return { ...tab, subtotal, serviceFee, totalWithService: subtotal.plus(serviceFee), itemCount: active.length };
  }

  async list(tenantId: string, status: 'OPEN' | 'CLOSED' = 'OPEN') {
    const cfg = await this.config(tenantId);
    const tabs = await this.prisma.tab.findMany({
      where: { tenantId, status, ...(status === 'CLOSED' ? { closedAt: { gte: new Date(Date.now() - 86400_000) } } : {}) },
      include: { items: { select: { total: true, cancelledAt: true } } }, orderBy: status === 'OPEN' ? { openedAt: 'asc' } : { closedAt: 'desc' }, take: 200,
    });
    return { config: cfg, tabs: tabs.map((t) => { const s = this.summarize(t, cfg.serviceFeePercent); delete s.items; return s; }) };
  }

  async get(tenantId: string, id: string) {
    const t = await this.prisma.tab.findFirst({ where: { id, tenantId }, include: { items: { orderBy: { createdAt: 'asc' } } } });
    if (!t) throw new NotFound('Comanda');
    const cfg = await this.config(tenantId);
    const [customer, users] = await Promise.all([
      t.customerId ? this.prisma.customer.findFirst({ where: { id: t.customerId, tenantId }, select: { id: true, name: true, priceListId: true } }) : null,
      this.prisma.user.findMany({ where: { id: { in: [...new Set([t.openedById, ...t.items.map((i) => i.addedById)])] } }, select: { id: true, name: true } }),
    ]);
    const name = (id: string) => users.find((u) => u.id === id)?.name;
    return { ...this.summarize(t, cfg.serviceFeePercent), customer, serviceFeePercent: cfg.serviceFeePercent, openedByName: name(t.openedById), items: t.items.map((i) => ({ ...i, addedByName: name(i.addedById) })) };
  }

  async open(ctx: Ctx, input: { label: string; customerId?: string | null; people?: number; notes?: string | null }) {
    const label = input.label.trim();
    if (input.customerId && !(await this.prisma.customer.findFirst({ where: { id: input.customerId, tenantId: ctx.tenantId } }))) throw new NotFound('Cliente');
    try {
      return await this.prisma.tx(async (tx) => {
        const number = await this.seq.next(tx, ctx.tenantId, 'tab');
        const t = await tx.tab.create({ data: { tenantId: ctx.tenantId, number, label, customerId: input.customerId || null, people: input.people ?? 1, notes: input.notes || null, openedById: ctx.userId } });
        await this.audit.log(ctx as any, 'tab.open', 'tab', t.id, { label }, tx);
        return t;
      });
    } catch (e: any) {
      if (e?.code === 'P2002' || String(e?.message).includes('tabs_open_label')) throw new BusinessError('TAB_LABEL_IN_USE', `Já existe uma comanda aberta como "${label}"`);
      throw e;
    }
  }

  async update(ctx: Ctx, id: string, input: { label?: string; customerId?: string | null; people?: number; notes?: string | null }) {
    const t = await this.lockOpen(this.prisma as any, ctx.tenantId, id);
    if (input.customerId && !(await this.prisma.customer.findFirst({ where: { id: input.customerId, tenantId: ctx.tenantId } }))) throw new NotFound('Cliente');
    try {
      await this.prisma.tab.update({ where: { id: t.id }, data: { ...(input.label ? { label: input.label.trim() } : {}), ...(input.customerId !== undefined ? { customerId: input.customerId } : {}), ...(input.people ? { people: input.people } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}) } });
    } catch (e: any) {
      if (e?.code === 'P2002' || String(e?.message).includes('tabs_open_label')) throw new BusinessError('TAB_LABEL_IN_USE', `Já existe uma comanda aberta como "${input.label}"`);
      throw e;
    }
    return this.get(ctx.tenantId, id);
  }

  private async lockOpen(tx: Tx, tenantId: string, id: string) {
    const r = await tx.$queryRaw<{ id: string; status: string; customerId: string | null; label: string }[]>`SELECT "id", "status", "customerId", "label" FROM tabs WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
    if (!r.length) throw new NotFound('Comanda');
    if (r[0].status !== 'OPEN') throw new BusinessError('TAB_CLOSED', 'Esta comanda já foi fechada');
    return r[0];
  }

  async addItems(ctx: Ctx, id: string, items: { productId: string; unitCode: string; quantity: string; notes?: string | null }[]) {
    await this.prisma.tx(async (tx) => {
      const t = await this.lockOpen(tx, ctx.tenantId, id);
      const customer = t.customerId ? await tx.customer.findFirst({ where: { id: t.customerId, tenantId: ctx.tenantId } }) : null;
      for (const it of items) {
        const product = await tx.product.findFirst({ where: { id: it.productId, tenantId: ctx.tenantId, active: true } });
        if (!product) throw new NotFound('Produto');
        const unit = await tx.productUnit.findFirst({ where: { tenantId: ctx.tenantId, productId: product.id, code: it.unitCode.toUpperCase(), active: true, forSale: true } });
        if (!unit) throw new BusinessError('INVALID_UNIT', `Embalagem ${it.unitCode} indisponível para "${product.description}"`);
        let base: string;
        try { base = toBaseQuantity(it.quantity, unit.factor.toString()); } catch (e: any) { throw new BusinessError('CONVERSION', e.message); }
        if (D(base).lte(0)) throw new BusinessError('INVALID_QTY', 'Quantidade deve ser maior que zero');
        const { unitPrice } = await this.pricing.resolve(tx, ctx.tenantId, product, unit, D(base), customer?.priceListId);
        await tx.tabItem.create({
          data: {
            tenantId: ctx.tenantId, tabId: id, productId: product.id, description: product.description, unitCode: unit.code,
            quantity: D(it.quantity), unitPrice, total: money(unitPrice.times(it.quantity)), notes: it.notes || null, addedById: ctx.userId,
          },
        });
      }
    });
    return this.get(ctx.tenantId, id);
  }

  async cancelItem(ctx: Ctx, id: string, itemId: string, reason: string) {
    await this.prisma.tx(async (tx) => {
      await this.lockOpen(tx, ctx.tenantId, id);
      const it = await tx.tabItem.findFirst({ where: { id: itemId, tabId: id, tenantId: ctx.tenantId } });
      if (!it) throw new NotFound('Item');
      if (it.cancelledAt) throw new BusinessError('ALREADY_CANCELLED', 'Item já cancelado');
      await tx.tabItem.update({ where: { id: itemId }, data: { cancelledAt: new Date(), cancelledById: ctx.userId, cancelReason: reason } });
      await this.audit.log(ctx as any, 'tab.item_cancel', 'tab', id, { itemId, description: it.description, total: it.total.toString(), reason }, tx);
    });
    return this.get(ctx.tenantId, id);
  }

  /** Transfere itens (ou todos, ao juntar) para outra comanda aberta. Juntar fecha a de origem como cancelada. */
  async transfer(ctx: Ctx, id: string, input: { targetId: string; itemIds?: string[] }) {
    if (id === input.targetId) throw new BusinessError('SAME_TAB', 'Escolha outra comanda');
    await this.prisma.tx(async (tx) => {
      // Ordem fixa de trava (evita impasse quando duas pessoas transferem entre as mesmas comandas).
      for (const x of [id, input.targetId].sort()) await this.lockOpen(tx, ctx.tenantId, x);
      const where = { tabId: id, tenantId: ctx.tenantId, cancelledAt: null, ...(input.itemIds?.length ? { id: { in: input.itemIds } } : {}) };
      const moved = await tx.tabItem.updateMany({ where, data: { tabId: input.targetId } });
      if (!moved.count) throw new BusinessError('NOTHING_TO_MOVE', 'Nenhum item para transferir');
      const left = await tx.tabItem.count({ where: { tabId: id, tenantId: ctx.tenantId, cancelledAt: null } });
      if (!input.itemIds?.length || !left) await tx.tab.update({ where: { id }, data: { status: 'CANCELLED', closedAt: new Date(), notes: `Juntada à comanda de destino` } });
      await this.audit.log(ctx as any, 'tab.transfer', 'tab', id, { targetId: input.targetId, items: moved.count }, tx);
    });
    return this.get(ctx.tenantId, input.targetId);
  }

  /** Cancela comanda sem consumo (aberta por engano). Com itens, cancele os itens antes. */
  async cancel(ctx: Ctx, id: string) {
    await this.prisma.tx(async (tx) => {
      await this.lockOpen(tx, ctx.tenantId, id);
      if (await tx.tabItem.count({ where: { tabId: id, tenantId: ctx.tenantId, cancelledAt: null } })) throw new BusinessError('TAB_HAS_ITEMS', 'A comanda tem itens: feche no PDV ou cancele os itens antes');
      await tx.tab.update({ where: { id }, data: { status: 'CANCELLED', closedAt: new Date() } });
      await this.audit.log(ctx as any, 'tab.cancel', 'tab', id, {}, tx);
    });
    return { ok: true };
  }

  /** Conta para conferência (texto para a impressora térmica). */
  async bill(tenantId: string, id: string) {
    const t = await this.get(tenantId, id);
    const company = await this.prisma.company.findUnique({ where: { tenantId }, select: { tradeName: true, legalName: true, timezone: true } });
    const brl = (v: any) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' ');
    const active = t.items.filter((i: any) => !i.cancelledAt);
    const grouped = new Map<string, { description: string; unitCode: string; qty: number; unitPrice: string; total: number }>();
    for (const i of active) {
      const k = `${i.productId}|${i.unitCode}|${i.unitPrice}`;
      const g = grouped.get(k) ?? { description: i.description, unitCode: i.unitCode, qty: 0, unitPrice: i.unitPrice.toString(), total: 0 };
      g.qty += Number(i.quantity); g.total += Number(i.total);
      grouped.set(k, g);
    }
    const per = t.people > 1 ? `Por pessoa (${t.people}): ${brl(Number(t.totalWithService) / t.people)}` : '';
    const lines = [
      company?.tradeName || company?.legalName || '',
      '*** CONFERÊNCIA DE CONTA ***',
      '*** NÃO É DOCUMENTO FISCAL ***',
      `${t.label} (comanda #${t.number})`,
      `Aberta: ${t.openedAt.toLocaleString('pt-BR', { timeZone: company?.timezone ?? 'America/Sao_Paulo' })}`,
      '----------------------------------------',
      ...[...grouped.values()].map((g) => `${g.description}\n  ${g.qty.toLocaleString('pt-BR')} ${g.unitCode} x ${brl(g.unitPrice)} = ${brl(g.total)}`),
      '----------------------------------------',
      `Consumo: ${brl(t.subtotal)}`,
      `Serviço (${t.serviceFeePercent}%, opcional): ${brl(t.serviceFee)}`,
      `TOTAL: ${brl(t.totalWithService)}`,
      per,
    ].filter(Boolean);
    return { text: lines.join('\n') };
  }
}

const zQty = z.string().regex(/^\d{1,6}(\.\d{1,3})?$/, 'Quantidade inválida').refine((v) => Number(v) > 0, 'Quantidade inválida');
const openSchema = z.object({ label: z.string().trim().min(1).max(40), customerId: z.string().max(64).nullable().optional(), people: z.number().int().min(1).max(50).optional(), notes: z.string().trim().max(200).nullable().optional() });
const updateSchema = openSchema.partial();
const itemsSchema = z.object({ items: z.array(z.object({ productId: z.string().max(64), unitCode: z.string().max(10), quantity: zQty, notes: z.string().trim().max(120).nullable().optional() })).min(1).max(50) });
const cancelSchema = z.object({ reason: z.string().trim().min(3, 'Informe o motivo').max(200) });
const transferSchema = z.object({ targetId: z.string().max(64), itemIds: z.array(z.string().max(64)).max(200).optional() });
const configSchema = z.object({ serviceFeePercent: z.number().min(0).max(20), tables: z.number().int().min(0).max(300) });

@ApiTags('Comandas')
@Controller('tabs')
export class TabsController {
  constructor(private readonly tabs: TabsService) {}

  @Get()
  @Perms('tabs.operate')
  list(@Ctx() ctx: RequestContext, @Query('status') status?: string) { return this.tabs.list(ctx.tenantId, status === 'CLOSED' ? 'CLOSED' : 'OPEN'); }

  @Put('settings')
  @Perms('settings.manage')
  @ZBody(configSchema)
  saveConfig(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof configSchema>) { return this.tabs.saveConfig(ctx, body); }

  @Get(':id')
  @Perms('tabs.operate')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.tabs.get(ctx.tenantId, id); }

  @Post()
  @Perms('tabs.operate')
  @ZBody(openSchema)
  open(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof openSchema>) { return this.tabs.open(ctx, body); }

  @Put(':id')
  @Perms('tabs.operate')
  @ZBody(updateSchema)
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof updateSchema>) { return this.tabs.update(ctx, id, body); }

  @Post(':id/items')
  @Perms('tabs.operate')
  @ZBody(itemsSchema)
  addItems(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof itemsSchema>) { return this.tabs.addItems(ctx, id, body.items); }

  @Post(':id/items/:itemId/cancel')
  @HttpCode(200)
  @Perms('tabs.cancel_item')
  @ZBody(cancelSchema)
  cancelItem(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('itemId') itemId: string, @Body() body: z.infer<typeof cancelSchema>) { return this.tabs.cancelItem(ctx, id, itemId, body.reason); }

  @Post(':id/transfer')
  @HttpCode(200)
  @Perms('tabs.operate')
  @ZBody(transferSchema)
  transfer(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof transferSchema>) { return this.tabs.transfer(ctx, id, body); }

  @Post(':id/cancel')
  @HttpCode(200)
  @Perms('tabs.cancel_item')
  cancel(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.tabs.cancel(ctx, id); }

  @Get(':id/bill')
  @Perms('tabs.operate')
  bill(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.tabs.bill(ctx.tenantId, id); }
}


