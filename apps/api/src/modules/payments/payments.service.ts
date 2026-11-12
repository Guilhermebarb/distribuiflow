import { Inject, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { FinanceService } from '../finance/finance.service';
import { PixProvider } from './pix.provider';

export const PIX_PROVIDER = Symbol('PIX_PROVIDER');

export interface PixWebhookEvent {
  eventId: string;
  type: 'charge.paid' | 'charge.expired' | 'charge.refunded';
  chargeId: string;
  amount: string;
  endToEndId?: string;
}

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

@Injectable()
export class PaymentsService {
  private readonly log = new Logger('Pix');
  constructor(
    private readonly prisma: PrismaService,
    private readonly finance: FinanceService,
    private readonly audit: AuditService,
    @Inject(PIX_PROVIDER) readonly pix: PixProvider,
  ) {}

  async createPixCharge(ctx: Ctx, amount: string) {
    const value = money(amount);
    if (value.lte(0)) throw new BusinessError('INVALID_AMOUNT', 'Valor deve ser maior que zero');
    const charge = await this.pix.createCharge(value.toFixed(2), ctx.tenantId);
    const tx = await this.prisma.paymentTransaction.create({
      data: {
        tenantId: ctx.tenantId, methodCode: 'PIX', amount: value, netAmount: value, status: 'PENDING', provider: this.pix.name,
        providerChargeId: charge.chargeId, pixPayload: charge.payload, expiresAt: charge.expiresAt, createdById: ctx.userId,
      },
    });
    await this.audit.log(ctx, 'pix.charge_create', 'payment_transaction', tx.id, { amount: value.toString(), provider: this.pix.name });
    return { id: tx.id, chargeId: charge.chargeId, payload: charge.payload, expiresAt: charge.expiresAt, status: tx.status, amount: value.toString(), sandbox: this.pix.isSandbox };
  }

  async getCharge(ctx: Ctx, id: string) {
    const t = await this.prisma.paymentTransaction.findFirst({ where: { id, tenantId: ctx.tenantId, methodCode: 'PIX', provider: { not: null } } });
    if (!t) throw new NotFound('Cobrança Pix');
    if (t.status === 'PENDING' && t.expiresAt && t.expiresAt < new Date()) {
      await this.prisma.paymentTransaction.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      return { ...t, status: 'EXPIRED' as const };
    }
    return t;
  }

  /**
   * Processa webhook do PSP. Garantias:
   *  - assinatura verificada antes de qualquer efeito;
   *  - evento idempotente (provider + eventId único);
   *  - valor e identificador conferidos com a cobrança;
   *  - liquidação lançada uma única vez (transição PENDING → CONFIRMED condicional).
   */
  async handleWebhook(provider: string, rawBody: Buffer, signature: string | undefined) {
    if (provider !== this.pix.name) throw new BusinessError('UNKNOWN_PROVIDER', 'Provedor desconhecido');
    const valid = this.pix.verifySignature(rawBody, signature);
    let event: PixWebhookEvent;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BusinessError('INVALID_PAYLOAD', 'Payload inválido');
    }
    if (!valid) {
      this.log.warn(`Webhook com assinatura inválida rejeitado (provider=${provider})`);
      throw new BusinessError('INVALID_SIGNATURE', 'Assinatura inválida');
    }
    if (!event?.eventId || !event.chargeId || !event.type) throw new BusinessError('INVALID_PAYLOAD', 'Campos obrigatórios ausentes');

    return this.prisma.tx(async (tx) => {
      const existing = await tx.paymentProviderEvent.findUnique({ where: { provider_eventId: { provider, eventId: event.eventId } } });
      if (existing) return { status: 'DUPLICATE' as const };

      const charge = await tx.paymentTransaction.findUnique({ where: { providerChargeId: event.chargeId } });
      const record = (status: string, message?: string) =>
        tx.paymentProviderEvent.create({
          data: { provider, eventId: event.eventId, type: event.type, payload: event as any, signatureValid: true, status, message, tenantId: charge?.tenantId },
        });

      if (!charge) {
        await record('IGNORED', 'Cobrança não encontrada');
        return { status: 'IGNORED' as const };
      }
      const ctx = { tenantId: charge.tenantId, userId: charge.createdById ?? '', permissions: new Set<string>() };

      if (event.type === 'charge.paid') {
        if (!D(event.amount).equals(charge.amount)) {
          await record('REJECTED', `Valor divergente: esperado ${charge.amount}, recebido ${event.amount}`);
          await this.audit.log(ctx, 'pix.amount_mismatch', 'payment_transaction', charge.id, { expected: charge.amount.toString(), received: event.amount }, tx);
          return { status: 'REJECTED' as const };
        }
        const upd = await tx.paymentTransaction.updateMany({
          where: { id: charge.id, status: { in: ['PENDING', 'EXPIRED'] } },
          data: { status: 'CONFIRMED', confirmationSource: 'PROVIDER', confirmedAt: new Date(), providerTransactionId: event.endToEndId },
        });
        if (!upd.count) {
          await record('IGNORED', `Cobrança já em status ${charge.status}`);
          return { status: 'IGNORED' as const };
        }
        const method = await tx.paymentMethod.findUnique({ where: { tenantId_code: { tenantId: charge.tenantId, code: 'PIX' } } });
        const accountId = method?.financialAccountId ?? (await this.finance.accountByType(tx, charge.tenantId, 'BANK')).id;
        await this.finance.accountMove(tx, ctx, accountId, charge.amount, 'SALE_RECEIPT', { paymentTransactionId: charge.id, description: `Pix ${event.endToEndId ?? charge.providerChargeId}` });
        await record('PROCESSED');
        await this.audit.log(ctx, 'pix.confirmed', 'payment_transaction', charge.id, { eventId: event.eventId }, tx);
        return { status: 'PROCESSED' as const };
      }
      if (event.type === 'charge.expired') {
        await tx.paymentTransaction.updateMany({ where: { id: charge.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
        await record('PROCESSED');
        return { status: 'PROCESSED' as const };
      }
      if (event.type === 'charge.refunded') {
        const upd = await tx.paymentTransaction.updateMany({ where: { id: charge.id, status: 'CONFIRMED' }, data: { status: 'REFUNDED', refundedAt: new Date() } });
        if (upd.count) {
          const method = await tx.paymentMethod.findUnique({ where: { tenantId_code: { tenantId: charge.tenantId, code: 'PIX' } } });
          const accountId = method?.financialAccountId ?? (await this.finance.accountByType(tx, charge.tenantId, 'BANK')).id;
          await this.finance.accountMove(tx, ctx, accountId, charge.amount.negated(), 'REFUND', { paymentTransactionId: charge.id, description: 'Devolução Pix' });
        }
        await record(upd.count ? 'PROCESSED' : 'IGNORED');
        return { status: upd.count ? ('PROCESSED' as const) : ('IGNORED' as const) };
      }
      await record('IGNORED', 'Tipo de evento não tratado');
      return { status: 'IGNORED' as const };
    });
  }

  /** Conciliação: cobranças pagas não vinculadas a venda e pendências vencidas. */
  async reconciliation(ctx: Ctx) {
    const [orphans, pending, events] = await Promise.all([
      this.prisma.paymentTransaction.findMany({ where: { tenantId: ctx.tenantId, methodCode: 'PIX', provider: { not: null }, status: 'CONFIRMED', saleId: null } }),
      this.prisma.paymentTransaction.findMany({ where: { tenantId: ctx.tenantId, methodCode: 'PIX', provider: { not: null }, status: 'PENDING' } }),
      this.prisma.paymentProviderEvent.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { receivedAt: 'desc' }, take: 50 }),
    ]);
    return { confirmedWithoutSale: orphans, pending, recentEvents: events };
  }
}
