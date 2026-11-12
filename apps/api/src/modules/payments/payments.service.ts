import { Inject, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { FinanceService } from '../finance/finance.service';
import { PixProvider } from './pix.provider';
import { AsaasService, NormalizedEvent, normalizeAsaasEvent } from './asaas.service';
import { PlanService } from '../tenancy/plan.service';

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
    readonly asaas: AsaasService,
    private readonly plans: PlanService,
  ) {}

  /** Usa a conta Asaas da empresa quando conectada; senão, o provedor configurado na plataforma (sandbox). */
  async createPixCharge(ctx: Ctx, amount: string, customerId?: string | null) {
    const value = money(amount);
    if (value.lte(0)) throw new BusinessError('INVALID_AMOUNT', 'Valor deve ser maior que zero');
    if (await this.asaas.clientFor(ctx.tenantId)) {
      await this.plans.assertFeature(ctx.tenantId, 'integrations');
      return this.asaas.createPix(ctx, value.toFixed(2), customerId);
    }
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
    return this.applyEvent(provider, event, event);
  }

  /** Webhook do Asaas de uma empresa: token conferido, cobrança precisa ser DESSA empresa. */
  async handleAsaasWebhook(webhookId: string, token: string | undefined, rawBody: Buffer) {
    const integration = await this.asaas.authenticateWebhook(webhookId, token);
    let body: any;
    try { body = JSON.parse(rawBody.toString('utf8')); } catch { throw new BusinessError('INVALID_PAYLOAD', 'Payload inválido'); }
    const event = normalizeAsaasEvent(body);
    if (!event) return { status: 'IGNORED' as const };
    return this.applyEvent('asaas', event, body, integration.tenantId);
  }

  /**
   * Aplica um evento já autenticado. Idempotente por (provedor, id do evento) e pela transição de status.
   * Cobrança de título a receber (boleto) -> baixa do título; cobrança do PDV -> entrada na conta do Pix.
   */
  async applyEvent(provider: string, event: NormalizedEvent | PixWebhookEvent, payload: unknown, tenantId?: string) {
    return this.prisma.tx(async (tx) => {
      const existing = await tx.paymentProviderEvent.findUnique({ where: { provider_eventId: { provider, eventId: event.eventId } } });
      if (existing) return { status: 'DUPLICATE' as const };

      const found = await tx.paymentTransaction.findUnique({ where: { providerChargeId: event.chargeId } });
      // Uma empresa nunca afeta cobrança de outra, mesmo com webhook autêntico.
      const charge = found && found.provider === provider && (!tenantId || found.tenantId === tenantId) ? found : null;
      const net = 'netAmount' in event && event.netAmount ? event.netAmount : undefined;
      const record = (status: string, message?: string) =>
        tx.paymentProviderEvent.create({
          data: { provider, eventId: event.eventId, type: event.type, payload: payload as any, signatureValid: true, status, message, tenantId: charge?.tenantId ?? tenantId },
        });

      if (!charge) {
        await record('IGNORED', 'Cobrança não encontrada');
        return { status: 'IGNORED' as const };
      }
      const ctx = { tenantId: charge.tenantId, userId: charge.createdById ?? '', permissions: new Set<string>() };

      if (event.type === 'charge.paid' && charge.receivableId) {
        const upd = await tx.paymentTransaction.updateMany({
          where: { id: charge.id, status: { in: ['PENDING', 'EXPIRED'] } },
          data: { status: 'CONFIRMED', confirmationSource: 'PROVIDER', confirmedAt: new Date(), ...(net ? { netAmount: net, feeAmount: D(event.amount).minus(net) } : {}) },
        });
        if (!upd.count) {
          await record('IGNORED', `Cobrança já em status ${charge.status}`);
          return { status: 'IGNORED' as const };
        }
        const title = await tx.accountReceivable.findUniqueOrThrow({ where: { id: charge.receivableId } });
        const remaining = D(title.amount).minus(title.receivedAmount);
        const paid = D(event.amount);
        const principal = paid.gt(remaining) ? remaining : paid;
        const accountId = await this.providerAccount(tx, charge.tenantId);
        if (principal.gt(0) && title.status !== 'PAID' && title.status !== 'CANCELLED') {
          await this.finance.settle(tx, ctx, 'receivable', {
            titleId: title.id, accountId, principal, interest: paid.minus(principal), methodCode: charge.methodCode, idempotencyKey: `${provider}:${charge.providerChargeId}`,
          });
        } else {
          await this.finance.accountMove(tx, ctx, accountId, paid, 'ADJUSTMENT', { paymentTransactionId: charge.id, description: `Recebimento sem título em aberto (${charge.providerChargeId})` });
        }
        await this.feeMove(tx, ctx, accountId, charge.id, event.amount, net);
        await record('PROCESSED');
        await this.audit.log(ctx, 'boleto.paid', 'account_receivable', title.id, { eventId: event.eventId, amount: paid.toString() }, tx);
        return { status: 'PROCESSED' as const };
      }
      if (event.type === 'charge.paid') {
        if (!D(event.amount).equals(charge.amount)) {
          await record('REJECTED', `Valor divergente: esperado ${charge.amount}, recebido ${event.amount}`);
          await this.audit.log(ctx, 'pix.amount_mismatch', 'payment_transaction', charge.id, { expected: charge.amount.toString(), received: event.amount }, tx);
          return { status: 'REJECTED' as const };
        }
        const upd = await tx.paymentTransaction.updateMany({
          where: { id: charge.id, status: { in: ['PENDING', 'EXPIRED'] } },
          data: { status: 'CONFIRMED', confirmationSource: 'PROVIDER', confirmedAt: new Date(), providerTransactionId: event.endToEndId, ...(net ? { netAmount: net, feeAmount: D(charge.amount).minus(net) } : {}) },
        });
        if (!upd.count) {
          await record('IGNORED', `Cobrança já em status ${charge.status}`);
          return { status: 'IGNORED' as const };
        }
        const accountId = await this.providerAccount(tx, charge.tenantId);
        await this.finance.accountMove(tx, ctx, accountId, charge.amount, 'SALE_RECEIPT', { paymentTransactionId: charge.id, description: `Pix ${event.endToEndId ?? charge.providerChargeId}` });
        await this.feeMove(tx, ctx, accountId, charge.id, event.amount, net);
        await record('PROCESSED');
        await this.audit.log(ctx, 'pix.confirmed', 'payment_transaction', charge.id, { eventId: event.eventId }, tx);
        return { status: 'PROCESSED' as const };
      }
      if (event.type === 'charge.expired') {
        // Boleto vencido ainda pode ser pago: só cobranças Pix do PDV expiram.
        if (!charge.receivableId) await tx.paymentTransaction.updateMany({ where: { id: charge.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
        await record('PROCESSED');
        return { status: 'PROCESSED' as const };
      }
      if (event.type === 'charge.cancelled') {
        await tx.paymentTransaction.updateMany({ where: { id: charge.id, status: { in: ['PENDING', 'EXPIRED'] } }, data: { status: 'CANCELLED' } });
        await record('PROCESSED');
        return { status: 'PROCESSED' as const };
      }
      if (event.type === 'charge.refunded' && charge.receivableId) {
        // Devolução de cobrança de título: o estorno da baixa fica com o financeiro (decisão humana).
        await tx.paymentTransaction.updateMany({ where: { id: charge.id, status: 'CONFIRMED' }, data: { status: 'REFUNDED', refundedAt: new Date() } });
        await record('PROCESSED', 'Devolução registrada; estorne a baixa do título no financeiro');
        await this.audit.log(ctx, 'boleto.refunded', 'account_receivable', charge.receivableId, { eventId: event.eventId }, tx);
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

  /** Conta financeira que representa o saldo no provedor (a conta vinculada ao Pix). */
  private async providerAccount(tx: any, tenantId: string): Promise<string> {
    const method = await tx.paymentMethod.findUnique({ where: { tenantId_code: { tenantId, code: 'PIX' } } });
    return method?.financialAccountId ?? (await this.finance.accountByType(tx, tenantId, 'BANK')).id;
  }

  /** Tarifa do provedor (bruto - líquido) como saída na mesma conta. */
  private async feeMove(tx: any, ctx: any, accountId: string, chargeId: string, gross: string, net?: string) {
    if (!net) return;
    const fee = D(gross).minus(net);
    if (fee.gt(0)) await this.finance.accountMove(tx, ctx, accountId, fee.negated(), 'ADJUSTMENT', { paymentTransactionId: chargeId, description: 'Tarifa do provedor de pagamento' });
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
