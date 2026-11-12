import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { FinanceService } from '../finance/finance.service';
import { OfxParseError, parseOfx } from './ofx';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

/** Janela (dias) para associar automaticamente lançamento do banco com movimento do sistema. */
const AUTO_MATCH_DAYS = 3;
const SUGGEST_DAYS = 10;
const DAY = 86400_000;

/**
 * Conciliação bancária por extrato OFX.
 *  - O extrato NUNCA altera saldos por si só: ele é comparado ao livro (bank_movements).
 *  - Associação automática apenas quando há UM candidato inequívoco (mesmo valor, data próxima).
 *  - Lançamento do banco sem correspondência pode ser registrado como despesa/receita (gera título baixado)
 *    ou ignorado com justificativa. Tudo auditado.
 */
@Injectable()
export class ReconciliationService {
  constructor(private readonly prisma: PrismaService, private readonly finance: FinanceService, private readonly audit: AuditService) {}

  private async account(db: Tx | PrismaService, tenantId: string, id: string) {
    const acc = await db.financialAccount.findFirst({ where: { id, tenantId } });
    if (!acc) throw new NotFound('Conta financeira');
    return acc;
  }

  async import(ctx: Ctx, input: { accountId: string; fileName: string; content: string }) {
    let parsed;
    try {
      parsed = parseOfx(input.content);
    } catch (e) {
      if (e instanceof OfxParseError) throw new BusinessError('OFX_INVALID', e.message);
      throw e;
    }
    if (!parsed.transactions.length) throw new BusinessError('OFX_EMPTY', 'O extrato não contém lançamentos');
    if (parsed.currency && parsed.currency.toUpperCase() !== 'BRL') throw new BusinessError('OFX_CURRENCY', `Moeda ${parsed.currency} não suportada`);

    return this.prisma.tx(async (tx) => {
      const acc = await this.account(tx, ctx.tenantId, input.accountId);
      if (acc.type === 'CASH') throw new BusinessError('OFX_CASH_ACCOUNT', 'Extrato bancário não se aplica à conta Caixa físico');
      const existing = await tx.bankStatementLine.findMany({ where: { financialAccountId: acc.id, fitId: { in: parsed.transactions.map((t) => t.fitId) } }, select: { fitId: true } });
      const dup = new Set(existing.map((e) => e.fitId));
      const fresh = parsed.transactions.filter((t) => !dup.has(t.fitId));
      const imp = await tx.bankStatementImport.create({
        data: {
          tenantId: ctx.tenantId, financialAccountId: acc.id, fileName: input.fileName.slice(0, 200), bankId: parsed.bankId,
          accountRef: parsed.accountId ? `***${parsed.accountId.replace(/\W/g, '').slice(-4)}` : null,
          periodStart: parsed.periodStart, periodEnd: parsed.periodEnd, ledgerBalance: parsed.ledgerBalance, ledgerBalanceAt: parsed.ledgerBalanceAt,
          linesTotal: parsed.transactions.length, linesImported: fresh.length, linesDuplicated: dup.size, createdById: ctx.userId,
        },
      });
      if (fresh.length) {
        await tx.bankStatementLine.createMany({
          data: fresh.map((t) => ({ tenantId: ctx.tenantId, importId: imp.id, financialAccountId: acc.id, fitId: t.fitId, postedAt: t.postedAt, amount: t.amount, description: t.description, trnType: t.trnType })),
        });
      }
      const autoMatched = await this.autoMatch(tx, ctx, acc.id, imp.id);
      await tx.bankStatementImport.update({ where: { id: imp.id }, data: { linesAutoMatched: autoMatched } });
      await this.audit.log(ctx, 'reconciliation.import', 'bank_statement_import', imp.id, { account: acc.name, total: parsed.transactions.length, imported: fresh.length, duplicated: dup.size, autoMatched }, tx);
      return { ...imp, linesAutoMatched: autoMatched };
    });
  }

  /** Associa linhas pendentes da importação quando há exatamente um movimento compatível. */
  private async autoMatch(tx: Tx, ctx: Ctx, accountId: string, importId: string) {
    const lines = await tx.bankStatementLine.findMany({ where: { importId, status: 'UNMATCHED' }, orderBy: { postedAt: 'asc' } });
    if (!lines.length) return 0;
    const min = new Date(Math.min(...lines.map((l) => l.postedAt.getTime())) - AUTO_MATCH_DAYS * DAY);
    const max = new Date(Math.max(...lines.map((l) => l.postedAt.getTime())) + AUTO_MATCH_DAYS * DAY);
    const used = new Set((await tx.bankStatementLine.findMany({ where: { financialAccountId: accountId, bankMovementId: { not: null } }, select: { bankMovementId: true } })).map((x) => x.bankMovementId!));
    const movements = (await tx.bankMovement.findMany({ where: { tenantId: ctx.tenantId, financialAccountId: accountId, occurredAt: { gte: min, lte: max } } })).filter((m) => !used.has(m.id));
    let matched = 0;
    for (const line of lines) {
      const candidates = movements.filter((m) => !used.has(m.id) && m.amount.equals(line.amount) && Math.abs(m.occurredAt.getTime() - line.postedAt.getTime()) <= AUTO_MATCH_DAYS * DAY);
      // Mais de um candidato com o mesmo valor = ambíguo: fica para decisão manual.
      if (candidates.length !== 1) continue;
      used.add(candidates[0].id);
      await tx.bankStatementLine.update({ where: { id: line.id }, data: { status: 'MATCHED', bankMovementId: candidates[0].id, matchMode: 'AUTO', matchedAt: new Date() } });
      matched++;
    }
    return matched;
  }

  async lines(ctx: Ctx, accountId: string, status?: string) {
    await this.account(this.prisma, ctx.tenantId, accountId);
    const lines = await this.prisma.bankStatementLine.findMany({
      where: { tenantId: ctx.tenantId, financialAccountId: accountId, ...(status ? { status: status as any } : {}) },
      orderBy: { postedAt: 'desc' },
      take: 500,
    });
    const movIds = lines.map((l) => l.bankMovementId).filter(Boolean) as string[];
    const movs = await this.prisma.bankMovement.findMany({ where: { tenantId: ctx.tenantId, id: { in: movIds } } });
    const mm = new Map(movs.map((m) => [m.id, m]));
    return lines.map((l) => ({ ...l, movement: l.bankMovementId ? mm.get(l.bankMovementId) ?? null : null }));
  }

  /** Movimentos do sistema ainda não conciliados que podem corresponder à linha. */
  async suggestions(ctx: Ctx, lineId: string) {
    const line = await this.prisma.bankStatementLine.findFirst({ where: { id: lineId, tenantId: ctx.tenantId } });
    if (!line) throw new NotFound('Lançamento do extrato');
    const used = (await this.prisma.bankStatementLine.findMany({ where: { financialAccountId: line.financialAccountId, bankMovementId: { not: null } }, select: { bankMovementId: true } })).map((x) => x.bankMovementId!);
    const movs = await this.prisma.bankMovement.findMany({
      where: {
        tenantId: ctx.tenantId, financialAccountId: line.financialAccountId, id: { notIn: used },
        occurredAt: { gte: new Date(line.postedAt.getTime() - SUGGEST_DAYS * DAY), lte: new Date(line.postedAt.getTime() + SUGGEST_DAYS * DAY) },
        amount: line.amount.isNegative() ? { lt: 0 } : { gt: 0 },
      },
      orderBy: { occurredAt: 'asc' },
      take: 50,
    });
    return movs
      .map((m) => ({ ...m, sameAmount: m.amount.equals(line.amount), daysApart: Math.round(Math.abs(m.occurredAt.getTime() - line.postedAt.getTime()) / DAY) }))
      .sort((a, b) => Number(b.sameAmount) - Number(a.sameAmount) || a.daysApart - b.daysApart);
  }

  private async lockLine(tx: Tx, ctx: Ctx, lineId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM bank_statement_lines WHERE "id" = ${lineId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    if (!rows.length) throw new NotFound('Lançamento do extrato');
    return tx.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
  }

  async match(ctx: Ctx, lineId: string, bankMovementId: string) {
    return this.prisma.tx(async (tx) => {
      const line = await this.lockLine(tx, ctx, lineId);
      if (line.status !== 'UNMATCHED') throw new BusinessError('LINE_NOT_PENDING', 'Lançamento já conciliado ou ignorado');
      const mov = await tx.bankMovement.findFirst({ where: { id: bankMovementId, tenantId: ctx.tenantId, financialAccountId: line.financialAccountId } });
      if (!mov) throw new NotFound('Movimento da conta');
      if (!mov.amount.equals(line.amount)) {
        throw new BusinessError('AMOUNT_MISMATCH', `Valores diferentes (banco ${line.amount.toFixed(2)}, sistema ${mov.amount.toFixed(2)}). Registre a diferença como lançamento separado.`);
      }
      const taken = await tx.bankStatementLine.findUnique({ where: { bankMovementId } });
      if (taken) throw new BusinessError('MOVEMENT_ALREADY_MATCHED', 'Este movimento já está conciliado com outro lançamento do extrato');
      const r = await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: 'MATCHED', bankMovementId, matchMode: 'MANUAL', matchedById: ctx.userId, matchedAt: new Date() } });
      await this.audit.log(ctx, 'reconciliation.match', 'bank_statement_line', lineId, { bankMovementId }, tx);
      return r;
    });
  }

  async unmatch(ctx: Ctx, lineId: string) {
    return this.prisma.tx(async (tx) => {
      const line = await this.lockLine(tx, ctx, lineId);
      if (line.status === 'UNMATCHED') throw new BusinessError('LINE_NOT_MATCHED', 'Lançamento não está conciliado');
      if (line.matchMode === 'CREATED') {
        throw new BusinessError('LINE_CREATED_ENTRY', 'Este lançamento gerou um título no financeiro. Estorne a baixa do título para desfazer.');
      }
      const r = await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: 'UNMATCHED', bankMovementId: null, matchMode: null, ignoreReason: null, matchedById: null, matchedAt: null } });
      await this.audit.log(ctx, 'reconciliation.unmatch', 'bank_statement_line', lineId, { previous: line.bankMovementId ?? line.ignoreReason }, tx);
      return r;
    });
  }

  async ignore(ctx: Ctx, lineId: string, reason: string) {
    return this.prisma.tx(async (tx) => {
      const line = await this.lockLine(tx, ctx, lineId);
      if (line.status !== 'UNMATCHED') throw new BusinessError('LINE_NOT_PENDING', 'Lançamento já conciliado ou ignorado');
      const r = await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: 'IGNORED', ignoreReason: reason, matchedById: ctx.userId, matchedAt: new Date() } });
      await this.audit.log(ctx, 'reconciliation.ignore', 'bank_statement_line', lineId, { reason }, tx);
      return r;
    });
  }

  /**
   * Lançamento presente no banco e ausente no sistema (tarifa, juros, pagamento feito fora):
   * cria o título já baixado na data do extrato — entra no DRE e no saldo — e concilia.
   */
  async register(ctx: Ctx, lineId: string, input: { categoryId: string; description?: string; partnerId?: string }) {
    return this.prisma.tx(async (tx) => {
      const line = await this.lockLine(tx, ctx, lineId);
      if (line.status !== 'UNMATCHED') throw new BusinessError('LINE_NOT_PENDING', 'Lançamento já conciliado ou ignorado');
      const out = line.amount.isNegative();
      const category = await tx.financialCategory.findFirst({ where: { id: input.categoryId, tenantId: ctx.tenantId, kind: out ? 'EXPENSE' : 'REVENUE' } });
      if (!category) throw new BusinessError('CATEGORY_KIND', out ? 'Selecione uma categoria de despesa' : 'Selecione uma categoria de receita');
      const amount = line.amount.abs();
      const description = (input.description?.trim() || line.description).slice(0, 200);
      const plan = { total: amount, installments: 1, firstDueDate: line.postedAt, intervalDays: 30 };
      const [title] = out
        ? await this.finance.createPayables(tx, ctx, { supplierId: input.partnerId, description, categoryId: category.id, issueDate: line.postedAt, documentNumber: `EXTRATO ${line.fitId}`.slice(0, 60) }, plan)
        : await this.finance.createReceivables(tx, ctx, { customerId: input.partnerId, description, categoryId: category.id, issueDate: line.postedAt }, plan);
      const settlement = await this.finance.settle(tx, ctx, out ? 'payable' : 'receivable', { titleId: title.id, accountId: line.financialAccountId, principal: amount, settledAt: line.postedAt, methodCode: 'BANK' });
      const mov = await tx.bankMovement.findFirstOrThrow({ where: { tenantId: ctx.tenantId, settlementId: settlement.id } });
      const r = await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: 'MATCHED', bankMovementId: mov.id, matchMode: 'CREATED', matchedById: ctx.userId, matchedAt: new Date() } });
      await this.audit.log(ctx, 'reconciliation.register', 'bank_statement_line', lineId, { titleId: title.id, category: category.name, amount: line.amount.toString() }, tx);
      return r;
    });
  }

  /** Resumo: pendências e comparação do saldo informado pelo banco com o saldo do sistema na mesma data. */
  async summary(ctx: Ctx, accountId: string) {
    const acc = await this.account(this.prisma, ctx.tenantId, accountId);
    const grouped = await this.prisma.bankStatementLine.groupBy({ by: ['status'], where: { tenantId: ctx.tenantId, financialAccountId: accountId }, _count: true, _sum: { amount: true } });
    const imports = await this.prisma.bankStatementImport.findMany({ where: { tenantId: ctx.tenantId, financialAccountId: accountId }, orderBy: { createdAt: 'desc' }, take: 20 });
    const lastWithBalance = imports.find((i) => i.ledgerBalance !== null && i.ledgerBalanceAt);
    let balanceCheck = null as null | { bankBalance: string; systemBalance: string; difference: string; at: Date };
    if (lastWithBalance) {
      const after = await this.prisma.bankMovement.findMany({ where: { tenantId: ctx.tenantId, financialAccountId: accountId, occurredAt: { gt: lastWithBalance.ledgerBalanceAt! } }, select: { amount: true } });
      const systemAt = money(D(acc.balance).minus(sum(after.map((m) => m.amount))));
      balanceCheck = { bankBalance: lastWithBalance.ledgerBalance!.toString(), systemBalance: systemAt.toString(), difference: money(D(lastWithBalance.ledgerBalance!).minus(systemAt)).toString(), at: lastWithBalance.ledgerBalanceAt! };
    }
    const count = (s: string) => grouped.find((g) => g.status === s)?._count ?? 0;
    const unmatchedLines = await this.prisma.bankStatementLine.findMany({ where: { tenantId: ctx.tenantId, financialAccountId: accountId, status: 'UNMATCHED' }, select: { postedAt: true } });
    const firstPending = unmatchedLines.length ? new Date(Math.min(...unmatchedLines.map((l) => l.postedAt.getTime()))) : null;
    const used = (await this.prisma.bankStatementLine.findMany({ where: { financialAccountId: accountId, bankMovementId: { not: null } }, select: { bankMovementId: true } })).map((x) => x.bankMovementId!);
    const periodStart = imports.length ? new Date(Math.min(...imports.filter((i) => i.periodStart).map((i) => i.periodStart!.getTime()), Date.now())) : null;
    const systemOnly = periodStart
      ? await this.prisma.bankMovement.count({ where: { tenantId: ctx.tenantId, financialAccountId: accountId, id: { notIn: used }, occurredAt: { gte: periodStart } } })
      : 0;
    return {
      account: { id: acc.id, name: acc.name, balance: acc.balance.toString() },
      unmatched: count('UNMATCHED'), matched: count('MATCHED'), ignored: count('IGNORED'),
      firstPendingDate: firstPending, systemMovementsNotInStatement: systemOnly, balanceCheck, imports,
    };
  }
}
