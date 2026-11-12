import { Injectable } from '@nestjs/common';
import { BankMovementKind } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, DecValue, money, splitInstallments } from '../../common/money';
import { Tx } from '../../prisma/prisma.service';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

export interface InstallmentPlan {
  total: DecValue;
  installments: number;
  firstDueDate: Date;
  intervalDays: number;
}

function addDays(d: Date, days: number) {
  return new Date(d.getTime() + days * 86400_000);
}

/**
 * Núcleo financeiro. Regras:
 *  - Saldo de conta só muda por BankMovement (livro), dentro de transação, com a conta bloqueada.
 *  - Transferência entre contas próprias gera 2 movimentos e NUNCA receita.
 *  - Título a pagar/receber não altera saldo; só a baixa (settlement) altera.
 */
@Injectable()
export class FinanceService {
  constructor(private readonly audit: AuditService) {}

  async accountMove(
    tx: Tx,
    ctx: Ctx,
    accountId: string,
    amount: DecValue,
    kind: BankMovementKind,
    refs: { description?: string; settlementId?: string; transferId?: string; paymentTransactionId?: string; cashMovementId?: string; occurredAt?: Date } = {},
  ) {
    const value = money(amount);
    if (value.isZero()) return null;
    const rows = await tx.$queryRaw<{ id: string; balance: string }[]>`
      SELECT "id", "balance"::text FROM financial_accounts WHERE "id" = ${accountId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    if (!rows.length) throw new NotFound('Conta financeira');
    const balanceAfter = D(rows[0].balance).plus(value);
    await tx.financialAccount.update({ where: { id: accountId }, data: { balance: balanceAfter } });
    return tx.bankMovement.create({
      data: { tenantId: ctx.tenantId, financialAccountId: accountId, kind, amount: value, balanceAfter, userId: ctx.userId, ...refs },
    });
  }

  async accountByType(tx: Tx, tenantId: string, type: 'CASH' | 'BANK' | 'SETTLEMENT') {
    const a = await tx.financialAccount.findFirst({ where: { tenantId, type, active: true }, orderBy: { createdAt: 'asc' } });
    if (!a) throw new NotFound('Conta financeira');
    return a;
  }

  async createPayables(
    tx: Tx,
    ctx: Ctx,
    data: { supplierId?: string | null; description: string; categoryId?: string | null; documentNumber?: string | null; costCenter?: string | null; issueDate?: Date; goodsReceiptId?: string },
    plan: InstallmentPlan,
  ) {
    if (data.supplierId && !(await tx.supplier.findFirst({ where: { id: data.supplierId, tenantId: ctx.tenantId } }))) throw new NotFound('Fornecedor');
    if (data.categoryId && !(await tx.financialCategory.findFirst({ where: { id: data.categoryId, tenantId: ctx.tenantId, kind: 'EXPENSE' } }))) throw new NotFound('Categoria de despesa');
    const parts = splitInstallments(plan.total, plan.installments);
    const groupId = randomUUID();
    const created = [];
    for (const [i, amount] of parts.entries()) {
      created.push(
        await tx.accountPayable.create({
          data: {
            tenantId: ctx.tenantId, supplierId: data.supplierId, description: plan.installments > 1 ? `${data.description} (${i + 1}/${plan.installments})` : data.description,
            categoryId: data.categoryId, documentNumber: data.documentNumber, costCenter: data.costCenter, issueDate: data.issueDate ?? new Date(),
            dueDate: addDays(plan.firstDueDate, i * plan.intervalDays), groupId, installmentNumber: i + 1, installmentCount: plan.installments,
            amount, goodsReceiptId: data.goodsReceiptId, createdById: ctx.userId,
          },
        }),
      );
    }
    await this.audit.log(ctx, 'payable.create', 'account_payable', groupId, { total: String(plan.total), installments: plan.installments }, tx);
    return created;
  }

  async createReceivables(
    tx: Tx,
    ctx: Ctx,
    data: { customerId?: string | null; saleId?: string; description: string; categoryId?: string | null; issueDate?: Date },
    plan: InstallmentPlan,
  ) {
    if (data.customerId && !(await tx.customer.findFirst({ where: { id: data.customerId, tenantId: ctx.tenantId } }))) throw new NotFound('Cliente');
    const parts = splitInstallments(plan.total, plan.installments);
    const groupId = randomUUID();
    const created = [];
    for (const [i, amount] of parts.entries()) {
      created.push(
        await tx.accountReceivable.create({
          data: {
            tenantId: ctx.tenantId, customerId: data.customerId, saleId: data.saleId,
            description: plan.installments > 1 ? `${data.description} (${i + 1}/${plan.installments})` : data.description,
            categoryId: data.categoryId, issueDate: data.issueDate ?? new Date(), dueDate: addDays(plan.firstDueDate, i * plan.intervalDays),
            groupId, installmentNumber: i + 1, installmentCount: plan.installments, amount, createdById: ctx.userId,
          },
        }),
      );
    }
    await this.audit.log(ctx, 'receivable.create', 'account_receivable', groupId, { total: String(plan.total), installments: plan.installments, saleId: data.saleId }, tx);
    return created;
  }

  private titleStatus(amount: DecValue, paid: DecValue) {
    const p = D(paid);
    return p.isZero() ? 'OPEN' : p.gte(amount) ? 'PAID' : 'PARTIAL';
  }

  async settle(
    tx: Tx,
    ctx: Ctx,
    kind: 'payable' | 'receivable',
    input: { titleId: string; accountId: string; principal: DecValue; interest?: DecValue; discount?: DecValue; settledAt?: Date; methodCode?: string; idempotencyKey?: string },
  ) {
    if (input.idempotencyKey) {
      const ex = await tx.financialSettlement.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: input.idempotencyKey } } });
      if (ex) return ex;
    }
    const table = kind === 'payable' ? 'accounts_payable' : 'accounts_receivable';
    const locked = await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT "id" FROM ${table} WHERE "id" = $1 AND "tenantId" = $2 FOR UPDATE`, input.titleId, ctx.tenantId);
    if (!locked.length) throw new NotFound(kind === 'payable' ? 'Conta a pagar' : 'Conta a receber');
    const title: any =
      kind === 'payable'
        ? await tx.accountPayable.findUniqueOrThrow({ where: { id: input.titleId } })
        : await tx.accountReceivable.findUniqueOrThrow({ where: { id: input.titleId } });
    if (title.status === 'CANCELLED' || title.status === 'PAID') throw new BusinessError('TITLE_CLOSED', 'Título já quitado ou cancelado');
    const paidField = kind === 'payable' ? 'paidAmount' : 'receivedAmount';
    const remaining = D(title.amount).minus(title[paidField]);
    const principal = money(input.principal);
    if (principal.lte(0)) throw new BusinessError('INVALID_AMOUNT', 'Valor deve ser maior que zero');
    if (principal.gt(remaining)) throw new BusinessError('AMOUNT_EXCEEDS_BALANCE', `Valor excede o saldo em aberto (${remaining.toFixed(2)})`);
    const interest = money(input.interest ?? 0);
    const discount = money(input.discount ?? 0);
    const total = principal.plus(interest).minus(discount);
    if (total.isNegative()) throw new BusinessError('INVALID_AMOUNT', 'Desconto maior que o valor pago');

    const settlement = await tx.financialSettlement.create({
      data: {
        tenantId: ctx.tenantId, ...(kind === 'payable' ? { payableId: title.id } : { receivableId: title.id }),
        financialAccountId: input.accountId, methodCode: input.methodCode, principal, interest, discount, total,
        settledAt: input.settledAt ?? new Date(), userId: ctx.userId, idempotencyKey: input.idempotencyKey,
      },
    });
    await this.accountMove(tx, ctx, input.accountId, kind === 'payable' ? total.negated() : total, kind === 'payable' ? 'PAYABLE_SETTLEMENT' : 'RECEIVABLE_SETTLEMENT', {
      settlementId: settlement.id, description: title.description, occurredAt: settlement.settledAt,
    });
    const newPaid = D(title[paidField]).plus(principal);
    const data = { [paidField]: newPaid, status: this.titleStatus(title.amount, newPaid) } as any;
    if (kind === 'payable') await tx.accountPayable.update({ where: { id: title.id }, data });
    else {
      await tx.accountReceivable.update({ where: { id: title.id }, data });
      if (title.saleId) await this.applySaleReceipt(tx, title.saleId, principal);
    }
    await this.audit.log(ctx, `${kind}.settle`, kind === 'payable' ? 'account_payable' : 'account_receivable', title.id, { principal: principal.toString(), interest: interest.toString(), discount: discount.toString() }, tx);
    return settlement;
  }

  /** Atualiza o total recebido da venda a partir de baixas posteriores do crediário. */
  async applySaleReceipt(tx: Tx, saleId: string, delta: DecValue) {
    const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId } });
    const paid = money(D(sale.paidTotal).plus(delta));
    const net = D(sale.total).minus(sale.returnedTotal);
    await tx.sale.update({
      where: { id: saleId },
      data: { paidTotal: paid, paymentStatus: paid.gte(net) ? 'PAID' : paid.gt(0) ? 'PARTIAL' : 'PENDING' },
    });
  }

  /** Estorno de baixa: lançamento inverso, nunca exclusão. */
  async reverseSettlement(tx: Tx, ctx: Ctx, settlementId: string, reason: string) {
    const s = await tx.financialSettlement.findFirst({ where: { id: settlementId, tenantId: ctx.tenantId } });
    if (!s) throw new NotFound('Baixa');
    if (s.reversalOfId) throw new BusinessError('CANNOT_REVERSE_REVERSAL', 'Não é possível estornar um estorno');
    if (await tx.financialSettlement.findUnique({ where: { reversalOfId: s.id } })) throw new BusinessError('ALREADY_REVERSED', 'Baixa já estornada');
    const rev = await tx.financialSettlement.create({
      data: {
        tenantId: ctx.tenantId, payableId: s.payableId, receivableId: s.receivableId, financialAccountId: s.financialAccountId, methodCode: s.methodCode,
        principal: s.principal.negated(), interest: s.interest.negated(), discount: s.discount.negated(), total: s.total.negated(), userId: ctx.userId, reversalOfId: s.id,
      },
    });
    await this.accountMove(tx, ctx, s.financialAccountId, s.payableId ? s.total : s.total.negated(), 'REVERSAL', { settlementId: rev.id, description: `Estorno: ${reason}` });
    if (s.payableId) {
      const t = await tx.accountPayable.findUniqueOrThrow({ where: { id: s.payableId } });
      const paid = t.paidAmount.minus(s.principal);
      await tx.accountPayable.update({ where: { id: t.id }, data: { paidAmount: paid, status: this.titleStatus(t.amount, paid) as any } });
    } else if (s.receivableId) {
      const t = await tx.accountReceivable.findUniqueOrThrow({ where: { id: s.receivableId } });
      const paid = t.receivedAmount.minus(s.principal);
      await tx.accountReceivable.update({ where: { id: t.id }, data: { receivedAmount: paid, status: this.titleStatus(t.amount, paid) as any } });
      if (t.saleId) await this.applySaleReceipt(tx, t.saleId, s.principal.negated());
    }
    await this.audit.log(ctx, 'settlement.reverse', 'financial_settlement', s.id, { reason }, tx);
    return rev;
  }

  async transfer(tx: Tx, ctx: Ctx, input: { fromAccountId: string; toAccountId: string; amount: DecValue; description?: string; occurredAt?: Date }) {
    if (input.fromAccountId === input.toAccountId) throw new BusinessError('SAME_ACCOUNT', 'Contas de origem e destino devem ser diferentes');
    const amount = money(input.amount);
    if (amount.lte(0)) throw new BusinessError('INVALID_AMOUNT', 'Valor deve ser maior que zero');
    const t = await tx.financialTransfer.create({
      data: { tenantId: ctx.tenantId, fromAccountId: input.fromAccountId, toAccountId: input.toAccountId, amount, description: input.description, userId: ctx.userId, occurredAt: input.occurredAt ?? new Date() },
    });
    // Ordem determinística de bloqueio para evitar deadlock entre transferências opostas.
    const [first, second] = [input.fromAccountId, input.toAccountId].sort();
    await tx.$queryRaw`SELECT "id" FROM financial_accounts WHERE "id" IN (${first}, ${second}) AND "tenantId" = ${ctx.tenantId} ORDER BY "id" FOR UPDATE`;
    await this.accountMove(tx, ctx, input.fromAccountId, amount.negated(), 'TRANSFER_OUT', { transferId: t.id, description: input.description });
    await this.accountMove(tx, ctx, input.toAccountId, amount, 'TRANSFER_IN', { transferId: t.id, description: input.description });
    await this.audit.log(ctx, 'finance.transfer', 'financial_transfer', t.id, { amount: amount.toString() }, tx);
    return t;
  }
}
