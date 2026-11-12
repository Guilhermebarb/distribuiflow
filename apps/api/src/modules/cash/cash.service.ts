import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { D, DecValue, money, sum, ZERO } from '../../common/money';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { FinanceService } from '../finance/finance.service';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

@Injectable()
export class CashService {
  constructor(private readonly prisma: PrismaService, private readonly finance: FinanceService, private readonly audit: AuditService) {}

  /** Bloqueia a sessão e garante que está aberta. */
  async lockOpenSession(tx: Tx, ctx: Ctx, sessionId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM cash_sessions WHERE "id" = ${sessionId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    if (!rows.length) throw new NotFound('Sessão de caixa');
    const s = await tx.cashSession.findUniqueOrThrow({ where: { id: sessionId } });
    if (s.status !== 'OPEN') throw new BusinessError('CASH_CLOSED', 'Sessão de caixa fechada: alterações diretas bloqueadas');
    return s;
  }

  async open(ctx: Ctx, input: { cashRegisterId: string; openingAmount: DecValue; notes?: string }) {
    return this.prisma.tx(async (tx) => {
      const reg = await tx.cashRegister.findFirst({ where: { id: input.cashRegisterId, tenantId: ctx.tenantId, active: true } });
      if (!reg) throw new NotFound('Terminal de caixa');
      const mine = await tx.cashSession.findFirst({ where: { tenantId: ctx.tenantId, openedById: ctx.userId, status: 'OPEN' } });
      if (mine) throw new BusinessError('USER_HAS_OPEN_SESSION', 'Você já possui um caixa aberto');
      const opening = money(input.openingAmount);
      try {
        const s = await tx.cashSession.create({
          data: { tenantId: ctx.tenantId, cashRegisterId: reg.id, openedById: ctx.userId, openingAmount: opening, openingNotes: input.notes },
        });
        await tx.cashMovement.create({ data: { tenantId: ctx.tenantId, cashSessionId: s.id, type: 'OPENING', amount: opening, userId: ctx.userId, reason: 'Fundo de troco' } });
        await this.audit.log(ctx, 'cash.open', 'cash_session', s.id, { register: reg.name, opening: opening.toString() }, tx);
        return s;
      } catch (e: any) {
        if (e?.code === 'P2002') throw new BusinessError('REGISTER_IN_USE', 'Este terminal já possui um caixa aberto');
        throw e;
      }
    });
  }

  current(ctx: Ctx, db: Tx | PrismaService = this.prisma) {
    return db.cashSession.findFirst({ where: { tenantId: ctx.tenantId, openedById: ctx.userId, status: 'OPEN' }, include: { register: true } });
  }

  /** Dinheiro físico entrando na gaveta por venda (líquido de troco). */
  async recordSaleCash(tx: Tx, ctx: Ctx, sessionId: string, amount: DecValue, saleId: string, paymentTransactionId: string) {
    return tx.cashMovement.create({
      data: { tenantId: ctx.tenantId, cashSessionId: sessionId, type: 'SALE_CASH', amount: money(amount), saleId, paymentTransactionId, userId: ctx.userId },
    });
  }

  async drawerBalance(tx: Tx | PrismaService, sessionId: string) {
    const agg = await tx.cashMovement.aggregate({ where: { cashSessionId: sessionId }, _sum: { amount: true } });
    return D(agg._sum.amount ?? 0);
  }

  /** Sangria (WITHDRAWAL) ou suprimento (SUPPLY). Com conta informada, gera transferência entre contas (não é receita). */
  async movement(ctx: Ctx, sessionId: string, input: { type: 'WITHDRAWAL' | 'SUPPLY'; amount: DecValue; reason: string; accountId?: string; idempotencyKey?: string }) {
    return this.prisma.tx(async (tx) => {
      if (input.idempotencyKey) {
        const ex = await tx.cashMovement.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: input.idempotencyKey } } });
        if (ex) return ex;
      }
      const s = await this.lockOpenSession(tx, ctx, sessionId);
      if (s.openedById !== ctx.userId && !ctx.permissions.has('cash.view_all')) throw new Forbidden('Sessão de outro operador');
      const amount = money(input.amount);
      if (amount.lte(0)) throw new BusinessError('INVALID_AMOUNT', 'Valor deve ser maior que zero');
      if (input.type === 'WITHDRAWAL') {
        const bal = await this.drawerBalance(tx, sessionId);
        if (amount.gt(bal)) throw new BusinessError('INSUFFICIENT_CASH', `Valor maior que o dinheiro em caixa (${bal.toFixed(2)})`);
      }
      const m = await tx.cashMovement.create({
        data: {
          tenantId: ctx.tenantId, cashSessionId: sessionId, type: input.type, amount: input.type === 'WITHDRAWAL' ? amount.negated() : amount,
          reason: input.reason, userId: ctx.userId, authorizedById: ctx.userId, idempotencyKey: input.idempotencyKey,
        },
      });
      if (input.accountId) {
        const cash = await this.finance.accountByType(tx, ctx.tenantId, 'CASH');
        if (input.accountId !== cash.id) {
          await this.finance.transfer(tx, ctx, {
            fromAccountId: input.type === 'WITHDRAWAL' ? cash.id : input.accountId,
            toAccountId: input.type === 'WITHDRAWAL' ? input.accountId : cash.id,
            amount, description: `${input.type === 'WITHDRAWAL' ? 'Sangria' : 'Suprimento'}: ${input.reason}`,
          });
        }
      }
      await this.audit.log(ctx, input.type === 'WITHDRAWAL' ? 'cash.withdrawal' : 'cash.supply', 'cash_movement', m.id, { amount: amount.toString(), reason: input.reason }, tx);
      return m;
    });
  }

  async summary(tx: Tx | PrismaService, tenantId: string, sessionId: string) {
    const s = await tx.cashSession.findFirst({ where: { id: sessionId, tenantId }, include: { movements: true, register: true, closing: true } });
    if (!s) throw new NotFound('Sessão de caixa');
    const by = (t: string) => sum(s.movements.filter((m) => m.type === t).map((m) => m.amount));
    const cashIn = sum(s.movements.filter((m) => m.type !== 'OPENING' && m.amount.isPositive()).map((m) => m.amount));
    const cashOut = sum(s.movements.filter((m) => m.amount.isNegative()).map((m) => m.amount)).abs();
    const expected = D(s.openingAmount).plus(cashIn).minus(cashOut);

    const sales = await tx.sale.findMany({ where: { tenantId, cashSessionId: sessionId }, include: { payments: true } });
    const confirmed = sales.flatMap((x) => x.payments.filter((p) => p.status === 'CONFIRMED'));
    const total = (codes: string[]) => sum(confirmed.filter((p) => codes.includes(p.methodCode)).map((p) => p.amount));
    const completed = sales.filter((x) => x.status === 'COMPLETED');
    return {
      session: { id: s.id, status: s.status, register: s.register.name, openedById: s.openedById, openedAt: s.openedAt, closedAt: s.closedAt, closedById: s.closedById },
      openingAmount: s.openingAmount.toString(),
      salesCash: by('SALE_CASH').toString(),
      receivableCash: by('RECEIVABLE_CASH').toString(),
      supplies: by('SUPPLY').toString(),
      withdrawals: by('WITHDRAWAL').abs().toString(),
      refunds: by('REFUND').abs().toString(),
      cashIn: cashIn.toString(),
      cashOut: cashOut.toString(),
      expectedCash: expected.toString(),
      totalPix: total(['PIX']).toString(),
      totalDebit: total(['DEBIT_CARD']).toString(),
      totalCredit: total(['CREDIT_CARD']).toString(),
      totalOther: total(['BANK_TRANSFER']).toString(),
      totalOnAccount: sum(completed.map((x) => x.creditTotal)).toString(),
      salesCount: completed.length,
      cancelledCount: sales.length - completed.length,
      salesTotal: sum(completed.map((x) => x.total)).toString(),
      closing: s.closing,
      movements: s.movements.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    };
  }

  async close(ctx: Ctx, sessionId: string, input: { countedCash: DecValue; notes?: string }) {
    return this.prisma.tx(async (tx) => {
      const s = await this.lockOpenSession(tx, ctx, sessionId);
      if (s.openedById !== ctx.userId && !ctx.permissions.has('cash.view_all')) throw new Forbidden('Somente o operador ou supervisor pode fechar este caixa');
      const sm = await this.summary(tx, ctx.tenantId, sessionId);
      const counted = money(input.countedCash);
      const difference = counted.minus(sm.expectedCash);
      const closing = await tx.cashClosing.create({
        data: {
          tenantId: ctx.tenantId, cashSessionId: sessionId, openingAmount: sm.openingAmount, cashIn: sm.cashIn, cashOut: sm.cashOut,
          expectedCash: sm.expectedCash, countedCash: counted, difference, totalPix: sm.totalPix, totalDebit: sm.totalDebit,
          totalCredit: sm.totalCredit, totalOther: sm.totalOther, totalOnAccount: sm.totalOnAccount, notes: input.notes, closedById: ctx.userId,
        },
      });
      await tx.cashSession.update({ where: { id: sessionId }, data: { status: 'CLOSED', closedAt: new Date(), closedById: ctx.userId } });
      if (!difference.isZero()) {
        const cash = await this.finance.accountByType(tx, ctx.tenantId, 'CASH');
        await this.finance.accountMove(tx, ctx, cash.id, difference, 'CASH_DIFFERENCE', { description: `Diferença no fechamento do caixa ${sm.session.register}` });
      }
      await this.audit.log(ctx, 'cash.close', 'cash_session', sessionId, { expected: sm.expectedCash, counted: counted.toString(), difference: difference.toString() }, tx);
      return closing;
    });
  }

  async review(ctx: Ctx, sessionId: string) {
    const c = await this.prisma.cashClosing.findFirst({ where: { cashSessionId: sessionId, tenantId: ctx.tenantId } });
    if (!c) throw new NotFound('Fechamento');
    if (c.reviewedById) throw new BusinessError('ALREADY_REVIEWED', 'Fechamento já conferido');
    await this.prisma.cashClosing.update({ where: { id: c.id }, data: { reviewedById: ctx.userId, reviewedAt: new Date() } });
    await this.audit.log(ctx, 'cash.review', 'cash_session', sessionId);
    return { ok: true };
  }

  /** Correção auditável após fechamento: ajuste na conta Caixa físico, sem alterar o fechamento original. */
  async correction(ctx: Ctx, sessionId: string, input: { amount: DecValue; reason: string }) {
    return this.prisma.tx(async (tx) => {
      const s = await tx.cashSession.findFirst({ where: { id: sessionId, tenantId: ctx.tenantId } });
      if (!s) throw new NotFound('Sessão de caixa');
      if (s.status !== 'CLOSED') throw new BusinessError('SESSION_OPEN', 'Para sessões abertas utilize sangria/suprimento');
      const cash = await this.finance.accountByType(tx, ctx.tenantId, 'CASH');
      const mv = await this.finance.accountMove(tx, ctx, cash.id, input.amount, 'ADJUSTMENT', { description: `Correção do caixa (sessão ${s.id}): ${input.reason}` });
      await this.audit.log(ctx, 'cash.correction', 'cash_session', sessionId, { amount: String(input.amount), reason: input.reason, bankMovementId: mv?.id }, tx);
      return mv;
    });
  }

  zero() {
    return ZERO;
  }
}
