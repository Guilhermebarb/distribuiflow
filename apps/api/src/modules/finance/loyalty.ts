import { Body, Controller, Get, Injectable, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { Dec, money, sum, ZERO } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Fidelidade (cashback).
 *  - Ganha: % do valor da venda (sem a taxa de entrega e já descontado o cashback usado), em toda venda com cliente identificado.
 *  - Usa: no PDV, como desconto da venda, limitado ao saldo e a um % máximo da compra.
 *  - Vence: o saldo inteiro vence se o cliente ficar `expiryDays` sem ganhar cashback (sem comprar).
 *  - Cancelamento estorna o que ganhou e devolve o que usou; devolução faz o mesmo na proporção devolvida.
 *  - Extrato: tabela de lançamentos (o saldo é a soma).
 */
export interface LoyaltySettings { enabled: boolean; percent: number; maxRedeemPercent: number; expiryDays: number | null }
export const loyaltySettings = (raw: unknown): LoyaltySettings => {
  const r = (raw ?? {}) as Partial<LoyaltySettings>;
  return { enabled: !!r.enabled, percent: Number(r.percent ?? 2), maxRedeemPercent: Number(r.maxRedeemPercent ?? 50), expiryDays: r.expiryDays ?? 90 };
};

type Tx = Prisma.TransactionClient;
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

@Injectable()
export class LoyaltyService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async config(tenantId: string, tx: Tx | PrismaService = this.prisma) {
    const s = await tx.companySettings.findUnique({ where: { tenantId }, select: { loyalty: true } });
    return loyaltySettings(s?.loyalty);
  }

  async save(ctx: Ctx, body: LoyaltySettings) {
    await this.prisma.companySettings.update({ where: { tenantId: ctx.tenantId }, data: { loyalty: body as any } });
    await this.audit.log(ctx as any, 'loyalty.settings', 'company_settings', ctx.tenantId, body);
    return this.config(ctx.tenantId);
  }

  /** Saldo atual; aplica o vencimento por inatividade (grava o lançamento EXPIRE). */
  async balance(tx: Tx, tenantId: string, customerId: string, cfg?: LoyaltySettings): Promise<Dec> {
    const c = cfg ?? (await this.config(tenantId, tx));
    const agg = await tx.loyaltyEntry.aggregate({ where: { tenantId, customerId }, _sum: { amount: true } });
    const bal = money(agg._sum.amount ?? ZERO);
    if (bal.lte(0) || !c.expiryDays) return bal.lt(0) ? ZERO : bal;
    const last = await tx.loyaltyEntry.findFirst({ where: { tenantId, customerId, type: 'EARN' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    if (last && Date.now() - last.createdAt.getTime() > c.expiryDays * 86400_000) {
      await tx.loyaltyEntry.create({ data: { tenantId, customerId, type: 'EXPIRE', amount: bal.negated(), note: `Venceu: ${c.expiryDays} dias sem comprar` } });
      return ZERO;
    }
    return bal;
  }

  /** Trava o cliente (evita usar o mesmo saldo em duas vendas ao mesmo tempo) e valida o uso. */
  async validateRedeem(tx: Tx, tenantId: string, customerId: string | undefined, amount: Dec, purchase: Dec) {
    if (amount.lte(0)) return;
    if (!customerId) throw new BusinessError('CUSTOMER_REQUIRED', 'Identifique o cliente para usar cashback');
    const cfg = await this.config(tenantId, tx);
    if (!cfg.enabled) throw new BusinessError('LOYALTY_DISABLED', 'Cashback não está ativo');
    await tx.$queryRaw`SELECT "id" FROM customers WHERE "id" = ${customerId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const bal = await this.balance(tx, tenantId, customerId, cfg);
    if (amount.gt(bal)) throw new BusinessError('LOYALTY_BALANCE', `Saldo de cashback insuficiente (saldo R$ ${bal.toFixed(2)})`);
    const max = money(purchase.times(cfg.maxRedeemPercent).dividedBy(100));
    if (amount.gt(max)) throw new BusinessError('LOYALTY_MAX', `O cashback pode pagar no máximo ${cfg.maxRedeemPercent}% da compra (R$ ${max.toFixed(2)})`);
  }

  /** Lançamentos da venda: uso (REDEEM) e ganho (EARN). Retorna o ganho. */
  async onSale(tx: Tx, tenantId: string, sale: { id: string; number: number; customerId: string | null; total: Dec; deliveryFee: Dec }, redeemed: Dec, skipEarn = false) {
    if (!sale.customerId) return ZERO;
    if (redeemed.gt(0)) await tx.loyaltyEntry.create({ data: { tenantId, customerId: sale.customerId, type: 'REDEEM', amount: redeemed.negated(), saleId: sale.id, note: `Usado na venda #${sale.number}` } });
    const cfg = await this.config(tenantId, tx);
    if (!cfg.enabled || skipEarn || cfg.percent <= 0) return ZERO;
    const base = sale.total.minus(sale.deliveryFee);
    const earn = money(base.times(cfg.percent).dividedBy(100));
    if (earn.lte(0)) return ZERO;
    await tx.loyaltyEntry.create({ data: { tenantId, customerId: sale.customerId, type: 'EARN', amount: earn, saleId: sale.id, note: `Venda #${sale.number}` } });
    return earn;
  }

  /** Estorno proporcional (1 = cancelamento inteiro). */
  async reverse(tx: Tx, tenantId: string, sale: { id: string; number: number; customerId: string | null }, ratio: Dec, label: string) {
    if (!sale.customerId || ratio.lte(0)) return;
    const entries = await tx.loyaltyEntry.findMany({ where: { tenantId, saleId: sale.id } });
    const earned = sum(entries.filter((e) => e.type === 'EARN').map((e) => e.amount));
    const used = sum(entries.filter((e) => e.type === 'REDEEM').map((e) => e.amount.abs()));
    // Já estornado em devoluções anteriores (não passa do total)
    const revEarn = sum(entries.filter((e) => e.type === 'REVERSAL' && e.amount.isNegative()).map((e) => e.amount.abs()));
    const revUsed = sum(entries.filter((e) => e.type === 'REVERSAL' && e.amount.gt(0)).map((e) => e.amount));
    const full = ratio.gte(1);
    const takeBack = full ? earned.minus(revEarn) : Prisma.Decimal.min(money(earned.times(ratio)), earned.minus(revEarn));
    const giveBack = full ? used.minus(revUsed) : Prisma.Decimal.min(money(used.times(ratio)), used.minus(revUsed));
    if (takeBack.gt(0)) await tx.loyaltyEntry.create({ data: { tenantId, customerId: sale.customerId, type: 'REVERSAL', amount: takeBack.negated(), saleId: sale.id, note: `${label} da venda #${sale.number}: cashback ganho estornado` } });
    if (giveBack.gt(0)) await tx.loyaltyEntry.create({ data: { tenantId, customerId: sale.customerId, type: 'REVERSAL', amount: giveBack, saleId: sale.id, note: `${label} da venda #${sale.number}: cashback usado devolvido` } });
  }

  async statement(tenantId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({ where: { id: customerId, tenantId }, select: { id: true, name: true } });
    if (!customer) throw new NotFound('Cliente');
    return this.prisma.tx(async (tx) => {
      const cfg = await this.config(tenantId, tx);
      const balance = await this.balance(tx, tenantId, customerId, cfg);
      const entries = await tx.loyaltyEntry.findMany({ where: { tenantId, customerId }, orderBy: { createdAt: 'desc' }, take: 100 });
      return { enabled: cfg.enabled, maxRedeemPercent: cfg.maxRedeemPercent, balance, entries };
    });
  }

  async adjust(ctx: Ctx, customerId: string, input: { amount: string; note: string }) {
    if (!(await this.prisma.customer.findFirst({ where: { id: customerId, tenantId: ctx.tenantId } }))) throw new NotFound('Cliente');
    return this.prisma.tx(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM customers WHERE "id" = ${customerId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
      const bal = await this.balance(tx, ctx.tenantId, customerId);
      const amount = money(input.amount);
      if (bal.plus(amount).lt(0)) throw new BusinessError('LOYALTY_BALANCE', 'O ajuste deixaria o saldo negativo');
      await tx.loyaltyEntry.create({ data: { tenantId: ctx.tenantId, customerId, type: 'ADJUST', amount, note: input.note, createdById: ctx.userId } });
      await this.audit.log(ctx as any, 'loyalty.adjust', 'customer', customerId, input, tx);
      return { balance: bal.plus(amount) };
    });
  }

  /** Resumo para a tela: quanto foi dado, usado e quanto está em aberto. */
  async summary(tenantId: string) {
    const rows = await this.prisma.loyaltyEntry.groupBy({ by: ['type'], where: { tenantId }, _sum: { amount: true } });
    const get = (t: string) => money(rows.find((r) => r.type === t)?._sum.amount ?? ZERO);
    return { earned: get('EARN'), redeemed: get('REDEEM').abs(), expired: get('EXPIRE').abs(), outstanding: money(sum(rows.map((r) => r._sum.amount ?? ZERO))) };
  }
}

const settingsSchema = z.object({
  enabled: z.boolean(),
  percent: z.number().min(0).max(30),
  maxRedeemPercent: z.number().min(1).max(100),
  expiryDays: z.number().int().min(7).max(730).nullable(),
});
const adjustSchema = z.object({ amount: z.string().regex(/^-?\d{1,7}(\.\d{1,2})?$/).refine((v) => Number(v) !== 0, 'Valor inválido'), note: z.string().trim().min(3).max(200) });

@ApiTags('Fidelidade')
@Controller('loyalty')
export class LoyaltyController {
  constructor(private readonly loyalty: LoyaltyService) {}

  @Get()
  @Perms('customers.view')
  async get(@Ctx() ctx: RequestContext) {
    return { ...(await this.loyalty.config(ctx.tenantId)), summary: await this.loyalty.summary(ctx.tenantId) };
  }

  @Put()
  @Perms('settings.manage')
  @ZBody(settingsSchema)
  save(@Ctx() ctx: RequestContext, @Body() body: LoyaltySettings) {
    return this.loyalty.save(ctx, body);
  }

  @Get('customers/:id')
  @Perms('customers.view')
  statement(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.loyalty.statement(ctx.tenantId, id);
  }

  @Post('customers/:id/adjust')
  @Perms('customers.credit')
  @ZBody(adjustSchema)
  adjust(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: { amount: string; note: string }) {
    return this.loyalty.adjust(ctx, id, body);
  }
}
