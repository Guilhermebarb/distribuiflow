import { Injectable, Logger } from '@nestjs/common';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../auth/totp';
import { AsaasClient, AsaasEnv, AsaasPayment, keyMatchesEnv } from './asaas.client';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;
export const ASAAS = 'asaas';

/** Data de hoje (AAAA-MM-DD) no fuso de São Paulo — o Asaas trabalha com datas locais. */
export function todayBR(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
}

export interface NormalizedEvent {
  eventId: string;
  type: 'charge.paid' | 'charge.expired' | 'charge.refunded' | 'charge.cancelled' | 'ignored';
  chargeId: string;
  amount: string;
  netAmount?: string;
  endToEndId?: string;
}

/** Converte o evento do Asaas no formato interno. */
export function normalizeAsaasEvent(body: any): NormalizedEvent | null {
  const p: AsaasPayment | undefined = body?.payment;
  if (!body?.id || !body?.event || !p?.id) return null;
  const map: Record<string, NormalizedEvent['type']> = {
    PAYMENT_RECEIVED: 'charge.paid',
    PAYMENT_CONFIRMED: 'charge.paid',
    PAYMENT_REFUNDED: 'charge.refunded',
    PAYMENT_DELETED: 'charge.cancelled',
    PAYMENT_OVERDUE: 'charge.expired',
  };
  return {
    eventId: String(body.id), type: map[body.event] ?? 'ignored', chargeId: p.id,
    amount: D(p.value ?? 0).toFixed(2), netAmount: p.netValue != null ? D(p.netValue).toFixed(2) : undefined,
  };
}

/**
 * Conta Asaas de cada EMPRESA: Pix no PDV e boleto/Pix em contas a receber, com baixa automática
 * pelo webhook. A chave fica cifrada (AES-256-GCM) e nunca volta para a tela.
 */
@Injectable()
export class AsaasService {
  private readonly log = new Logger('Asaas');
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  webhookUrl(webhookId: string) {
    return `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/webhooks/asaas/${webhookId}`;
  }

  async status(ctx: Ctx, reveal = false) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: ctx.tenantId, provider: ASAAS } } });
    if (!i) return { connected: false };
    return {
      connected: true, enabled: i.enabled, environment: i.environment, accountName: i.accountName,
      lastCheckAt: i.lastCheckAt, lastError: i.lastError, updatedAt: i.updatedAt,
      webhookUrl: this.webhookUrl(i.webhookId),
      // O token do webhook é da própria empresa e precisa ser colado no painel do Asaas.
      ...(reveal && i.webhookTokenEnc ? { webhookToken: decryptSecret(i.webhookTokenEnc) } : {}),
    };
  }

  async connect(ctx: Ctx, input: { environment: AsaasEnv; apiKey: string }) {
    const apiKey = input.apiKey.trim();
    if (!keyMatchesEnv(apiKey, input.environment)) {
      throw new BusinessError('ASAAS_KEY_ENV', input.environment === 'SANDBOX'
        ? 'Chaves do ambiente de testes começam com $aact_hmlg_.'
        : 'Chaves de produção começam com $aact_prod_.');
    }
    await new AsaasClient(input.environment, apiKey).check();
    const existing = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: ctx.tenantId, provider: ASAAS } } });
    const data = { environment: input.environment, apiKeyEnc: encryptSecret(apiKey), enabled: true, lastCheckAt: new Date(), lastError: null };
    if (existing) {
      await this.prisma.tenantIntegration.update({ where: { id: existing.id }, data });
    } else {
      await this.prisma.tenantIntegration.create({
        data: { ...data, tenantId: ctx.tenantId, provider: ASAAS, webhookId: randomBytes(16).toString('hex'), webhookTokenEnc: encryptSecret(randomBytes(24).toString('base64url')), createdById: ctx.userId },
      });
    }
    await this.audit.log(ctx, 'integration.connect', 'tenant_integration', ASAAS, { provider: ASAAS, environment: input.environment });
    return this.status(ctx, true);
  }

  async setEnabled(ctx: Ctx, enabled: boolean) {
    const r = await this.prisma.tenantIntegration.updateMany({ where: { tenantId: ctx.tenantId, provider: ASAAS }, data: { enabled } });
    if (!r.count) throw new NotFound('Integração Asaas');
    await this.audit.log(ctx, enabled ? 'integration.enable' : 'integration.disable', 'tenant_integration', ASAAS, { provider: ASAAS });
    return this.status(ctx);
  }

  async disconnect(ctx: Ctx) {
    await this.prisma.tenantIntegration.deleteMany({ where: { tenantId: ctx.tenantId, provider: ASAAS } });
    await this.audit.log(ctx, 'integration.disconnect', 'tenant_integration', ASAAS, { provider: ASAAS });
    return { connected: false };
  }

  /** Cliente da empresa, ou null se ela não conectou/desativou o Asaas. */
  async clientFor(tenantId: string) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: ASAAS } } });
    if (!i || !i.enabled) return null;
    return { integration: i, client: new AsaasClient(i.environment as AsaasEnv, decryptSecret(i.apiKeyEnc)) };
  }

  private async requireClient(tenantId: string) {
    const c = await this.clientFor(tenantId);
    if (!c) throw new BusinessError('ASAAS_NOT_CONNECTED', 'Conecte a conta Asaas da empresa em Configurações › Integrações.');
    return c;
  }

  /** Pagador no Asaas: cliente com CPF/CNPJ ou, no balcão, "Consumidor final" com o CNPJ da própria empresa. */
  private async payer(client: AsaasClient, tenantId: string, customerId?: string | null) {
    if (customerId) {
      const c = await this.prisma.customer.findFirst({ where: { id: customerId, tenantId } });
      if (!c) throw new NotFound('Cliente');
      const doc = c.document?.replace(/\D/g, '');
      if (doc && (doc.length === 11 || doc.length === 14)) {
        return client.ensureCustomer({ externalReference: `customer:${c.id}`, name: c.name, cpfCnpj: doc, email: c.email, mobilePhone: c.phone?.replace(/\D/g, '') });
      }
    }
    const company = await this.prisma.company.findUnique({ where: { tenantId } });
    const doc = company?.document?.replace(/\D/g, '');
    if (!doc) throw new BusinessError('PAYER_DOCUMENT', 'O Asaas exige CPF/CNPJ do pagador. Informe um cliente com CPF/CNPJ ou cadastre o CNPJ da empresa em Configurações.');
    return client.ensureCustomer({ externalReference: `consumidor-final:${tenantId}`, name: 'Consumidor final', cpfCnpj: doc });
  }

  /** Cobrança Pix imediata (PDV). Devolve os dados para a tela mostrar o QR Code. */
  async createPix(ctx: Ctx, amount: string, customerId?: string | null) {
    const { client, integration } = await this.requireClient(ctx.tenantId);
    const value = money(amount);
    const payer = await this.payer(client, ctx.tenantId, customerId);
    const tx = await this.prisma.paymentTransaction.create({
      data: { tenantId: ctx.tenantId, methodCode: 'PIX', amount: value, netAmount: value, status: 'PENDING', provider: ASAAS, createdById: ctx.userId },
    });
    try {
      const p = await client.createPayment({ customer: payer!, billingType: 'PIX', value: value.toFixed(2), dueDate: todayBR(), description: 'Venda DistribuiFlow', externalReference: tx.id });
      const qr = await client.pixQrCode(p.id);
      const expiresAt = qr.expirationDate ? new Date(qr.expirationDate.replace(' ', 'T') + '-03:00') : new Date(Date.now() + 24 * 3600_000);
      const saved = await this.prisma.paymentTransaction.update({
        where: { id: tx.id },
        data: { providerChargeId: p.id, pixPayload: qr.payload, pixQrImage: qr.encodedImage, invoiceUrl: p.invoiceUrl, expiresAt },
      });
      await this.audit.log(ctx, 'pix.charge_create', 'payment_transaction', tx.id, { amount: value.toString(), provider: ASAAS, environment: integration.environment });
      return {
        id: saved.id, chargeId: p.id, payload: qr.payload, qrCodeImage: qr.encodedImage, expiresAt, status: saved.status,
        amount: value.toString(), sandbox: integration.environment === 'SANDBOX', provider: ASAAS,
      };
    } catch (e) {
      await this.prisma.paymentTransaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
      throw e;
    }
  }

  /** Boleto (com Pix no mesmo documento) para um título a receber. Reaproveita a cobrança pendente. */
  async createBoleto(ctx: Ctx, receivableId: string) {
    const { client, integration } = await this.requireClient(ctx.tenantId);
    const title = await this.prisma.accountReceivable.findFirst({ where: { id: receivableId, tenantId: ctx.tenantId }, include: { customer: true } });
    if (!title) throw new NotFound('Conta a receber');
    if (title.status === 'PAID' || title.status === 'CANCELLED') throw new BusinessError('TITLE_CLOSED', 'Título já quitado ou cancelado');
    const pending = await this.prisma.paymentTransaction.findFirst({ where: { tenantId: ctx.tenantId, receivableId, provider: ASAAS, status: 'PENDING' } });
    if (pending) return this.boletoView(pending);
    if (!title.customerId) throw new BusinessError('PAYER_REQUIRED', 'Vincule um cliente com CPF/CNPJ ao título para emitir boleto.');
    const doc = title.customer?.document?.replace(/\D/g, '');
    if (!doc || (doc.length !== 11 && doc.length !== 14)) throw new BusinessError('PAYER_DOCUMENT', 'O cliente do título precisa ter CPF ou CNPJ cadastrado para emitir boleto.');
    const payer = await this.payer(client, ctx.tenantId, title.customerId);
    const value = money(D(title.amount).minus(title.receivedAmount));
    const today = todayBR();
    const due = title.dueDate.toISOString().slice(0, 10);
    const tx = await this.prisma.paymentTransaction.create({
      data: { tenantId: ctx.tenantId, methodCode: 'BOLETO', amount: value, netAmount: value, status: 'PENDING', provider: ASAAS, receivableId, createdById: ctx.userId },
    });
    try {
      const p = await client.createPayment({ customer: payer!, billingType: 'BOLETO', value: value.toFixed(2), dueDate: due < today ? today : due, description: title.description, externalReference: tx.id });
      const [line, qr] = await Promise.all([client.identificationField(p.id).catch(() => null), client.pixQrCode(p.id).catch(() => null)]);
      const saved = await this.prisma.paymentTransaction.update({
        where: { id: tx.id },
        data: { providerChargeId: p.id, invoiceUrl: p.invoiceUrl, boletoUrl: p.bankSlipUrl ?? undefined, boletoLine: line?.identificationField, pixPayload: qr?.payload, pixQrImage: qr?.encodedImage, dueDate: new Date(`${p.dueDate}T12:00:00-03:00`) },
      });
      await this.audit.log(ctx, 'boleto.create', 'account_receivable', receivableId, { amount: value.toString(), provider: ASAAS, environment: integration.environment });
      return this.boletoView(saved);
    } catch (e) {
      await this.prisma.paymentTransaction.update({ where: { id: tx.id }, data: { status: 'FAILED' } });
      throw e;
    }
  }

  boletoView(t: { id: string; providerChargeId: string | null; amount: any; status: string; dueDate: Date | null; invoiceUrl: string | null; boletoUrl: string | null; boletoLine: string | null; pixPayload: string | null }) {
    return { id: t.id, chargeId: t.providerChargeId, amount: String(t.amount), status: t.status, dueDate: t.dueDate, invoiceUrl: t.invoiceUrl, boletoUrl: t.boletoUrl, boletoLine: t.boletoLine, pixPayload: t.pixPayload };
  }

  async listForReceivable(ctx: Ctx, receivableId: string) {
    const [rows, i] = await Promise.all([
      this.prisma.paymentTransaction.findMany({ where: { tenantId: ctx.tenantId, receivableId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: ctx.tenantId, provider: ASAAS } } }),
    ]);
    return { connected: !!i?.enabled, sandbox: i?.environment === 'SANDBOX', charges: rows.map((r) => this.boletoView(r)) };
  }

  /** Cancela uma cobrança ainda pendente no Asaas. */
  async cancelCharge(ctx: Ctx, transactionId: string) {
    const t = await this.prisma.paymentTransaction.findFirst({ where: { id: transactionId, tenantId: ctx.tenantId, provider: ASAAS } });
    if (!t) throw new NotFound('Cobrança');
    if (t.status !== 'PENDING') throw new BusinessError('CHARGE_NOT_PENDING', 'Só é possível cancelar cobranças pendentes');
    const { client } = await this.requireClient(ctx.tenantId);
    if (t.providerChargeId) await client.cancel(t.providerChargeId);
    await this.prisma.paymentTransaction.updateMany({ where: { id: t.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    await this.audit.log(ctx, 'charge.cancel', 'payment_transaction', t.id, { provider: ASAAS });
    return { ok: true };
  }

  /** Ambiente de testes do Asaas: confirma o pagamento lá; a baixa chega pelo webhook, como em produção. */
  async sandboxConfirm(ctx: Ctx, transactionId: string) {
    const t = await this.prisma.paymentTransaction.findFirst({ where: { id: transactionId, tenantId: ctx.tenantId, provider: ASAAS } });
    if (!t?.providerChargeId) throw new NotFound('Cobrança');
    const { client } = await this.requireClient(ctx.tenantId);
    await client.sandboxConfirm(t.providerChargeId);
    return { ok: true, message: 'Pagamento confirmado no sandbox do Asaas. A baixa acontece quando o webhook chegar.' };
  }

  /** Autentica o webhook (token no cabeçalho asaas-access-token) e devolve a empresa dona. */
  async authenticateWebhook(webhookId: string, token: string | undefined) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { webhookId } });
    const expected = i?.webhookTokenEnc ? Buffer.from(decryptSecret(i.webhookTokenEnc)) : Buffer.alloc(0);
    const got = Buffer.from(token ?? '');
    const ok = !!i && i.provider === ASAAS && expected.length > 0 && expected.length === got.length && timingSafeEqual(expected, got);
    if (!ok) {
      this.log.warn(`Webhook Asaas rejeitado (token inválido) webhookId=${webhookId.slice(0, 6)}…`);
      throw new BusinessError('INVALID_SIGNATURE', 'Token do webhook inválido');
    }
    return i!;
  }
}
