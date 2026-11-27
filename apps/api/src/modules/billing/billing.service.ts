import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { AuditService } from '../../common/audit.service';
import { BusinessError, NotFound } from '../../common/errors';
import { D } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../auth/mail.service';
import { decryptSecret, encryptSecret } from '../auth/totp';
import { AsaasClient, AsaasEnv, AsaasPayment, keyMatchesEnv } from '../payments/asaas.client';
import { todayBR } from '../payments/asaas.service';
import { ReferralsService } from './referrals';

/**
 * Cobrança das mensalidades do DistribuiFlow pelo Asaas da PLATAFORMA (conta própria, separada
 * das contas Asaas das distribuidoras).
 *
 * Regras (decididas com o dono do produto):
 *  - Fim da avaliação: cria a assinatura mensal no Asaas; o cliente escolhe Pix, boleto ou cartão na fatura.
 *  - 1º dia de atraso: aviso por e-mail e faixa no sistema.
 *  - 10 dias de atraso: suspensão automática (somente leitura, dados preservados); reativa sozinha ao pagar.
 *  - Empresas de demonstração e isentas nunca são cobradas.
 */
export const ASAAS_PLATFORM_KEY = 'asaas';
export const PLATFORM_PROVIDER = 'asaas-platform';
export const SUSPEND_AFTER_DAYS = 10;
/** Plano anual: paga 10 mensalidades e usa 12 meses. */
export const YEARLY_MONTHS = 10;
/** Oferta "cliente fundador": vagas, desconto e quantas mensalidades pagas recebem o desconto. */
export const FOUNDER_SLOTS = 5;
export const FOUNDER_PCT = 50;
export const FOUNDER_CHARGES = 3;
const MONTHLY_REF = 'Mensalidade';
const ONE_OFF_PREFIX = 'df-sub:';
const DAY = 86400_000;

export interface PlatformAsaasSettings {
  environment: AsaasEnv;
  apiKeyEnc: string;
  webhookId: string;
  webhookTokenEnc: string;
  updatedAt: string;
}

type Actor = { tenantId?: string; userId?: string | null; ip?: string };
const dateOnly = (s: string) => new Date(`${s}T12:00:00-03:00`);
const addMonth = (d: Date) => { const x = new Date(d); x.setMonth(x.getMonth() + 1); return x; };
const addYear = (d: Date) => { const x = new Date(d); x.setFullYear(x.getFullYear() + 1); return x; };

type Chargeable = { billingCycle: string; priceMonthly: { toString(): string }; founderChargesLeft: number; founderDiscountPct: number };
/** Valor de cada cobrança da assinatura: anual = 10 mensalidades; fundador = desconto enquanto restarem mensalidades. */
export function chargeValue(s: Chargeable) {
  const m = D(s.priceMonthly.toString());
  if (s.billingCycle === 'YEARLY') return Number(m.mul(YEARLY_MONTHS).toFixed(2));
  if (s.founderChargesLeft > 0 && s.founderDiscountPct > 0) return Number(m.mul(100 - s.founderDiscountPct).div(100).toFixed(2));
  return Number(m.toFixed(2));
}
const cycleLabel = (c: string) => (c === 'YEARLY' ? 'anual' : 'mensal');

@Injectable()
export class BillingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Assinaturas');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService, private readonly referrals: ReferralsService) {}

  // ───────── rotina automática (de hora em hora; só uma instância executa por vez) ─────────
  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.BILLING_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.runScheduled().catch((e) => this.log.error(`Rotina falhou: ${e?.message}`)), 60 * 60_000);
    setTimeout(() => this.runScheduled().catch(() => undefined), 60_000).unref();
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async runScheduled() {
    const [{ locked }] = await this.prisma.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(424242) AS locked`;
    if (!locked) return;
    try { await this.runDaily(); } finally { await this.prisma.$queryRaw`SELECT pg_advisory_unlock(424242)`; }
  }

  // ───────── configuração (Painel da plataforma) ─────────
  webhookUrl(id: string) {
    return `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/webhooks/asaas-platform/${id}`;
  }

  private async settings() {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: ASAAS_PLATFORM_KEY } });
    return (row?.value ?? null) as unknown as PlatformAsaasSettings | null;
  }

  async client() {
    const s = await this.settings();
    return s ? new AsaasClient(s.environment, decryptSecret(s.apiKeyEnc)) : null;
  }

  async status() {
    const s = await this.settings();
    if (!s) return { configured: false };
    const [subscribed, pastDue, suspended] = await Promise.all([
      this.prisma.subscription.count({ where: { providerSubscriptionId: { not: null } } }),
      this.prisma.subscription.count({ where: { status: 'PAST_DUE' } }),
      this.prisma.subscription.count({ where: { suspendedForBilling: true } }),
    ]);
    return {
      configured: true, environment: s.environment, updatedAt: s.updatedAt,
      webhookUrl: this.webhookUrl(s.webhookId), webhookToken: decryptSecret(s.webhookTokenEnc),
      subscribed, pastDue, suspended, suspendAfterDays: SUSPEND_AFTER_DAYS,
    };
  }

  async saveSettings(actor: Actor, environment: AsaasEnv, apiKey: string) {
    const key = apiKey.trim();
    if (!keyMatchesEnv(key, environment)) throw new BusinessError('ASAAS_KEY_ENV', environment === 'SANDBOX' ? 'Chaves de testes começam com $aact_hmlg_.' : 'Chaves de produção começam com $aact_prod_.');
    await new AsaasClient(environment, key).check();
    const prev = await this.settings();
    const value: PlatformAsaasSettings = {
      environment, apiKeyEnc: encryptSecret(key),
      webhookId: prev?.webhookId ?? randomBytes(16).toString('hex'),
      webhookTokenEnc: prev?.webhookTokenEnc ?? encryptSecret(randomBytes(24).toString('base64url')),
      updatedAt: new Date().toISOString(),
    };
    await this.prisma.platformSetting.upsert({ where: { key: ASAAS_PLATFORM_KEY }, update: { value: value as any }, create: { key: ASAAS_PLATFORM_KEY, value: value as any } });
    await this.audit.log(actor as any, 'platform.asaas_connect', 'platform_setting', ASAAS_PLATFORM_KEY, { environment });
    return this.status();
  }

  async removeSettings(actor: Actor) {
    await this.prisma.platformSetting.deleteMany({ where: { key: ASAAS_PLATFORM_KEY } });
    await this.audit.log(actor as any, 'platform.asaas_disconnect', 'platform_setting', ASAAS_PLATFORM_KEY, {});
    return { configured: false };
  }

  // ───────── assinatura de uma empresa ─────────
  private async requireClient() {
    const c = await this.client();
    if (!c) throw new BusinessError('BILLING_NOT_CONFIGURED', 'A cobrança automática ainda não está ativa. Fale com o suporte.');
    return c;
  }

  /** Cria a assinatura mensal no Asaas (ou devolve a existente) e sincroniza as faturas. */
  async startSubscription(tenantId: string, actor: Actor = {}) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId }, include: { plan: true, tenant: { include: { company: true } } } });
    if (!sub) throw new NotFound('Assinatura');
    if (sub.tenant.isDemo || sub.billingExempt) throw new BusinessError('BILLING_EXEMPT', 'Esta empresa não é cobrada.');
    if (!sub.plan) throw new BusinessError('NO_PLAN', 'Escolha um plano antes de ativar a assinatura.');
    const plan = sub.plan;
    if (sub.providerSubscriptionId) { await this.syncInvoices(tenantId); return this.summary(tenantId); }
    const client = await this.requireClient();
    const c = sub.tenant.company;
    const doc = (c?.document ?? '').replace(/\D/g, '');
    if (doc.length !== 11 && doc.length !== 14) {
      throw new BusinessError('BILLING_DOCUMENT', 'Para emitir a cobrança, informe o CNPJ (ou CPF) da empresa em Configurações › Empresa.');
    }
    const owner = await this.prisma.membership.findFirst({ where: { tenantId, active: true, role: { key: 'owner' } }, include: { user: true } });
    const customer = sub.providerCustomerId ?? await client.ensureCustomer({
      externalReference: `tenant:${tenantId}`, name: c?.legalName ?? sub.tenant.name, cpfCnpj: doc,
      email: c?.email || owner?.user.email, mobilePhone: (c?.phone ?? '').replace(/\D/g, '') || null,
    });
    const today = todayBR();
    const trialEnd = sub.currentPeriodEnd.toISOString().slice(0, 10);
    const created = await client.request<{ id: string }>('POST', '/subscriptions', {
      customer, billingType: 'UNDEFINED', value: chargeValue(sub), nextDueDate: trialEnd > today ? trialEnd : today,
      cycle: sub.billingCycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY', description: `DistribuiFlow — Plano ${plan.name} (${cycleLabel(sub.billingCycle)})`.slice(0, 500), externalReference: tenantId,
    });
    await this.prisma.subscription.update({ where: { id: sub.id }, data: { providerCustomerId: customer, providerSubscriptionId: created.id } });
    await this.audit.log({ tenantId, userId: actor.userId ?? null, ip: actor.ip } as any, 'billing.subscription_created', 'subscription', sub.id, { plan: plan.code, value: chargeValue(sub), cycle: sub.billingCycle });
    await this.syncInvoices(tenantId);
    return this.summary(tenantId);
  }

  /** Busca no Asaas as cobranças já geradas da assinatura (garante faturas mesmo se um webhook se perder). */
  async syncInvoices(tenantId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    const client = await this.client();
    if (!sub?.providerSubscriptionId || !client) return;
    const list = await client.request<{ data: AsaasPayment[] }>('GET', `/subscriptions/${sub.providerSubscriptionId}/payments`).catch(() => null);
    for (const p of list?.data ?? []) await this.upsertInvoice(sub.id, tenantId, p);
    const oneOffs = await this.prisma.subscriptionInvoice.findMany({ where: { tenantId, reference: { not: MONTHLY_REF }, status: { in: ['OPEN', 'OVERDUE'] }, providerPaymentId: { not: null } } });
    for (const inv of oneOffs) {
      const p = await client.request<AsaasPayment>('GET', `/payments/${inv.providerPaymentId}`).catch(() => null);
      if (p) await this.upsertInvoice(sub.id, tenantId, p, undefined, inv.reference ?? undefined);
    }
    await this.refreshFounder(tenantId);
  }

  private statusFor(p: AsaasPayment): string {
    if (['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(p.status)) return 'PAID';
    if (p.status === 'OVERDUE') return 'OVERDUE';
    if (['REFUNDED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS'].includes(p.status)) return 'REFUNDED';
    return 'OPEN';
  }

  private async upsertInvoice(subscriptionId: string, tenantId: string, p: AsaasPayment, forced?: string, reference = MONTHLY_REF) {
    const status = forced ?? this.statusFor(p);
    const data = { amount: D(p.value).toFixed(2), dueDate: dateOnly(p.dueDate), invoiceUrl: p.invoiceUrl ?? null, status, ...(status === 'PAID' ? { paidAt: new Date() } : {}) };
    const existing = await this.prisma.subscriptionInvoice.findUnique({ where: { providerPaymentId: p.id } });
    if (existing) {
      // Fatura paga não volta para aberta por evento atrasado/fora de ordem.
      if (existing.status === 'PAID' && status !== 'REFUNDED') return existing;
      return this.prisma.subscriptionInvoice.update({ where: { id: existing.id }, data: { ...data, paidAt: status === 'PAID' ? existing.paidAt ?? new Date() : null } });
    }
    return this.prisma.subscriptionInvoice.create({ data: { ...data, subscriptionId, tenantId, providerPaymentId: p.id, reference } });
  }

  /** Atualiza o valor da assinatura no Asaas após troca de plano (inclusive cobranças ainda não pagas). */
  async onPlanChanged(tenantId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId }, include: { plan: true } });
    const client = await this.client();
    if (!sub?.providerSubscriptionId || !client || !sub.plan) return;
    await client.request('PUT', `/subscriptions/${sub.providerSubscriptionId}`, {
      value: chargeValue(sub), cycle: sub.billingCycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY',
      description: `DistribuiFlow — Plano ${sub.plan.name} (${cycleLabel(sub.billingCycle)})`.slice(0, 500), updatePendingPayments: true,
    });
    await this.syncInvoices(tenantId);
  }

  /** Cancelamento da empresa: remove a assinatura no Asaas (cobranças pendentes são removidas lá). */
  async onTenantCancelled(tenantId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    const client = await this.client();
    if (!sub?.providerSubscriptionId || !client) return;
    await client.request('DELETE', `/subscriptions/${sub.providerSubscriptionId}`).catch((e) => this.log.warn(`Falha ao remover assinatura no Asaas: ${e?.message}`));
    await this.prisma.subscriptionInvoice.updateMany({ where: { tenantId, status: { in: ['OPEN', 'OVERDUE'] } }, data: { status: 'CANCELLED' } });
  }

  async setExempt(actor: Actor, tenantId: string, exempt: boolean) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    if (!sub) throw new NotFound('Assinatura');
    await this.prisma.subscription.update({ where: { id: sub.id }, data: { billingExempt: exempt, ...(exempt ? { pastDueSince: null, status: sub.status === 'PAST_DUE' ? 'ACTIVE' : sub.status } : {}) } });
    if (exempt && sub.suspendedForBilling) await this.reactivate(tenantId, actor);
    await this.audit.log({ tenantId, userId: actor.userId ?? null, ip: actor.ip } as any, exempt ? 'billing.exempt' : 'billing.exempt_removed', 'subscription', sub.id, {});
    return { ok: true };
  }

  // ───────── webhook do Asaas da plataforma ─────────
  async handleWebhook(webhookId: string, token: string | undefined, rawBody: Buffer) {
    const s = await this.settings();
    const expected = s && s.webhookId === webhookId ? Buffer.from(decryptSecret(s.webhookTokenEnc)) : Buffer.alloc(0);
    const got = Buffer.from(token ?? '');
    if (!expected.length || expected.length !== got.length || !timingSafeEqual(expected, got)) {
      this.log.warn('Webhook da plataforma rejeitado (token inválido)');
      throw new BusinessError('INVALID_SIGNATURE', 'Token do webhook inválido');
    }
    let body: any;
    try { body = JSON.parse(rawBody.toString('utf8')); } catch { throw new BusinessError('INVALID_PAYLOAD', 'Payload inválido'); }
    if (!body?.id || !body?.event) return { status: 'IGNORED' };
    const dup = await this.prisma.paymentProviderEvent.findUnique({ where: { provider_eventId: { provider: PLATFORM_PROVIDER, eventId: String(body.id) } } });
    if (dup) return { status: 'DUPLICATE' };

    const p: AsaasPayment | undefined = body.payment;
    const subId = p?.subscription ?? body.subscription?.id;
    const ext = String(p?.externalReference ?? '');
    const sub = subId ? await this.prisma.subscription.findUnique({ where: { providerSubscriptionId: subId } })
      : ext.startsWith(ONE_OFF_PREFIX) ? await this.prisma.subscription.findUnique({ where: { id: ext.slice(ONE_OFF_PREFIX.length) } }) : null;
    // Cobrança avulsa (ex.: diferença de plano anual) mantém a própria descrição na fatura.
    const ref = subId ? MONTHLY_REF : (await this.prisma.subscriptionInvoice.findUnique({ where: { providerPaymentId: p?.id ?? '' } }))?.reference ?? 'Cobrança avulsa';
    const record = (status: string, message?: string) => this.prisma.paymentProviderEvent.create({
      data: { provider: PLATFORM_PROVIDER, eventId: String(body.id), type: String(body.event), payload: body, signatureValid: true, status, message, tenantId: sub?.tenantId },
    }).catch(() => undefined); // corrida com reentrega: a outra execução já registrou

    // A conta Asaas recebe outros eventos (vendas avulsas, outras integrações): só interessam os das assinaturas.
    if (!sub || !p) { await record('IGNORED', sub ? 'Evento sem cobrança' : 'Não é cobrança de assinatura da plataforma'); return { status: 'IGNORED' }; }

    const ev = String(body.event);
    if (['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'].includes(ev)) {
      await this.upsertInvoice(sub.id, sub.tenantId, p, 'PAID', ref);
      await this.onPaid(sub.tenantId, p);
      await this.refreshFounder(sub.tenantId);
    } else if (ev === 'PAYMENT_OVERDUE') {
      await this.upsertInvoice(sub.id, sub.tenantId, p, 'OVERDUE', ref);
      await this.markPastDue(sub.tenantId);
    } else if (ev === 'PAYMENT_DELETED') {
      await this.upsertInvoice(sub.id, sub.tenantId, p, 'CANCELLED', ref);
    } else if (['PAYMENT_REFUNDED', 'PAYMENT_PARTIALLY_REFUNDED'].includes(ev)) {
      await this.upsertInvoice(sub.id, sub.tenantId, p, 'REFUNDED', ref);
    } else if (['PAYMENT_CREATED', 'PAYMENT_UPDATED', 'PAYMENT_RESTORED'].includes(ev)) {
      await this.upsertInvoice(sub.id, sub.tenantId, p, undefined, ref);
    } else {
      await record('IGNORED', 'Tipo de evento não tratado');
      return { status: 'IGNORED' };
    }
    await record('PROCESSED');
    return { status: 'PROCESSED' };
  }

  private async onPaid(tenantId: string, p: AsaasPayment) {
    const open = await this.prisma.subscriptionInvoice.findFirst({ where: { tenantId, status: 'OVERDUE' }, orderBy: { dueDate: 'asc' } });
    const sub = await this.prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    const due = dateOnly(p.dueDate);
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: {
        status: open ? 'PAST_DUE' : 'ACTIVE', pastDueSince: open ? open.dueDate : null,
        // Só a mensalidade/anuidade da assinatura renova o período (cobrança avulsa não).
        ...(p.subscription && due >= sub.currentPeriodStart ? { currentPeriodStart: due, currentPeriodEnd: sub.billingCycle === 'YEARLY' ? addYear(due) : addMonth(due) } : {}),
      },
    });
    await this.audit.log({ tenantId, userId: null } as any, 'billing.invoice_paid', 'subscription', sub.id, { payment: p.id, value: String(p.value) });
    if (!open && sub.suspendedForBilling) await this.reactivate(tenantId, {});
    // Indique e ganhe: a 1ª mensalidade paga da empresa indicada dá 1 mês grátis às duas (nunca atrapalha o pagamento).
    if (p.subscription) await this.referrals.onFirstPayment(tenantId).catch((e) => this.log.warn(`Indicação: ${e?.message}`));
  }

  private async reactivate(tenantId: string, actor: Actor) {
    await this.prisma.$transaction([
      this.prisma.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE' } }),
      this.prisma.subscription.update({ where: { tenantId }, data: { suspendedForBilling: false, status: 'ACTIVE' } }),
    ]);
    await this.audit.log({ tenantId, userId: actor.userId ?? null } as any, 'billing.reactivated', 'tenant', tenantId, {});
    await this.notifyOwners(tenantId, 'DistribuiFlow — acesso reativado', 'Recebemos o pagamento da sua assinatura e o acesso completo ao DistribuiFlow foi reativado. Obrigado!');
  }

  private async markPastDue(tenantId: string) {
    const oldest = await this.prisma.subscriptionInvoice.findFirst({ where: { tenantId, OR: [{ status: 'OVERDUE' }, { status: 'OPEN', dueDate: { lt: new Date(Date.now() - DAY / 2) } }] }, orderBy: { dueDate: 'asc' } });
    if (!oldest) return;
    await this.prisma.subscription.updateMany({ where: { tenantId, status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] } }, data: { status: 'PAST_DUE', pastDueSince: oldest.dueDate } });
  }

  private async notifyOwners(tenantId: string, subject: string, text: string) {
    const owners = await this.prisma.membership.findMany({ where: { tenantId, active: true, role: { key: 'owner' } }, include: { user: true } });
    for (const o of owners) await this.mail.send(o.user.email, subject, text).catch(() => undefined);
  }

  // ───────── rotina diária ─────────
  /**
   * 1) avaliações vencidas → cria a assinatura (ou, sem CNPJ/CPF, marca em atraso para a empresa regularizar);
   * 2) faturas vencidas → atraso + e-mail de aviso (uma vez por fatura);
   * 3) atraso há 10 dias ou mais → suspensão (somente leitura).
   */
  async runDaily(now = new Date()) {
    const result = { subscriptionsCreated: 0, missingDocument: 0, reminders: 0, suspended: 0, errors: 0 };
    const configured = !!(await this.settings());
    if (!configured) return { ...result, configured: false };
    const billable = { billingExempt: false, planId: { not: null }, tenant: { isDemo: false, status: { not: 'CANCELLED' as const } } };

    const trials = await this.prisma.subscription.findMany({ where: { ...billable, status: 'TRIALING', providerSubscriptionId: null, currentPeriodEnd: { lte: now } } });
    for (const t of trials) {
      try { await this.startSubscription(t.tenantId); result.subscriptionsCreated++; }
      catch (e: any) {
        if (e?.code === 'BILLING_DOCUMENT') {
          result.missingDocument++;
          await this.prisma.subscription.update({ where: { id: t.id }, data: { status: 'PAST_DUE', pastDueSince: t.currentPeriodEnd } });
          await this.notifyOwners(t.tenantId, 'DistribuiFlow — sua avaliação terminou', 'Sua avaliação gratuita terminou. Para continuar usando o DistribuiFlow, informe o CNPJ (ou CPF) da empresa em Configurações › Empresa e escolha como pagar em Configurações › Assinatura.');
        } else { result.errors++; this.log.error(`Assinatura ${t.tenantId}: ${e?.message}`); }
      }
    }

    // Garante faturas sincronizadas (webhook perdido) para quem já tem assinatura.
    const subscribed = await this.prisma.subscription.findMany({ where: { ...billable, providerSubscriptionId: { not: null } }, select: { tenantId: true } });
    for (const s of subscribed) await this.syncInvoices(s.tenantId).catch(() => undefined);

    (result as any).freeMonthsApplied = await this.applyFreeMonths(now).catch((e) => { this.log.error(`Meses grátis: ${e?.message}`); return 0; });

    const overdue = await this.prisma.subscriptionInvoice.findMany({
      where: { status: { in: ['OPEN', 'OVERDUE'] }, dueDate: { lt: new Date(now.getTime() - DAY / 2) }, subscription: billable },
      orderBy: { dueDate: 'asc' },
    });
    for (const inv of overdue) {
      if (inv.status === 'OPEN') await this.prisma.subscriptionInvoice.update({ where: { id: inv.id }, data: { status: 'OVERDUE' } });
      await this.markPastDue(inv.tenantId);
      if (!inv.reminderSentAt) {
        const suspendOn = new Date(inv.dueDate.getTime() + SUSPEND_AFTER_DAYS * DAY).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
        await this.notifyOwners(inv.tenantId, 'DistribuiFlow — mensalidade em atraso',
          `A mensalidade do DistribuiFlow com vencimento em ${inv.dueDate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} ainda não foi paga.\n\n` +
          `${inv.invoiceUrl ? `Pague por Pix, boleto ou cartão: ${inv.invoiceUrl}\n\n` : ''}` +
          `Se o pagamento não for identificado até ${suspendOn}, o acesso ficará somente para consulta até a regularização. Seus dados não são apagados.`);
        await this.prisma.subscriptionInvoice.update({ where: { id: inv.id }, data: { reminderSentAt: now } });
        result.reminders++;
      }
    }

    const toSuspend = await this.prisma.subscription.findMany({
      where: { ...billable, status: 'PAST_DUE', suspendedForBilling: false, pastDueSince: { lte: new Date(now.getTime() - SUSPEND_AFTER_DAYS * DAY + DAY / 2) } /* datas de vencimento ficam às 12h: conta por dia corrido */, tenant: { isDemo: false, status: 'ACTIVE' } },
    });
    for (const s of toSuspend) {
      await this.prisma.$transaction([
        this.prisma.tenant.update({ where: { id: s.tenantId }, data: { status: 'SUSPENDED' } }),
        this.prisma.subscription.update({ where: { id: s.id }, data: { status: 'SUSPENDED', suspendedForBilling: true } }),
      ]);
      await this.audit.log({ tenantId: s.tenantId, userId: null } as any, 'billing.suspended', 'tenant', s.tenantId, { pastDueSince: s.pastDueSince });
      await this.notifyOwners(s.tenantId, 'DistribuiFlow — acesso suspenso por falta de pagamento',
        'O acesso ao DistribuiFlow ficou somente para consulta por falta de pagamento da mensalidade. Seus dados estão preservados. Assim que o pagamento for identificado, o acesso completo volta automaticamente. Veja a fatura em Configurações › Assinatura.');
      result.suspended++;
    }
    this.log.log(`Rotina de assinaturas: ${JSON.stringify(result)}`);
    return { ...result, configured: true };
  }

  // ───────── Indique e ganhe: aplicação dos meses grátis ─────────
  /**
   * Para cada assinatura com mês grátis a aplicar:
   *  - ainda em avaliação (sem assinatura no Asaas): a avaliação ganha +1 mês;
   *  - mensal: a próxima mensalidade em aberto é removida no Asaas (não será cobrada) e o período vai até o vencimento seguinte;
   *  - anual: fica pendente para a equipe aplicar (aparece no painel e na tela de indicações).
   */
  async applyFreeMonths(now = new Date(), onlyTenantId?: string) {
    const subs = await this.prisma.subscription.findMany({
      where: { freeMonthsPending: { gt: 0 }, billingExempt: false, ...(onlyTenantId ? { tenantId: onlyTenantId } : {}), tenant: { status: { not: 'CANCELLED' }, isDemo: false } },
    });
    let applied = 0;
    for (const s of subs) {
      try {
        if (!s.providerSubscriptionId) {
          const until = addMonth(s.currentPeriodEnd);
          const r = await this.prisma.subscription.updateMany({ where: { id: s.id, freeMonthsPending: { gt: 0 } }, data: { currentPeriodEnd: until, freeMonthsPending: { decrement: 1 }, freeMonthsUsed: { increment: 1 } } });
          if (!r.count) continue;
          await this.audit.log({ tenantId: s.tenantId, userId: null } as any, 'referral.free_month_applied', 'subscription', s.id, { mode: 'trial', until });
          await this.notifyOwners(s.tenantId, 'DistribuiFlow — mês grátis aplicado', `Seu mês grátis do Indique e ganhe foi aplicado: a avaliação gratuita agora vai até ${until.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`);
          applied++;
          continue;
        }
        if (s.billingCycle === 'YEARLY') continue;
        const client = await this.client();
        if (!client) continue;
        await this.syncInvoices(s.tenantId);
        const today = dateOnly(todayBR(now));
        const inv = await this.prisma.subscriptionInvoice.findFirst({
          where: { tenantId: s.tenantId, reference: MONTHLY_REF, status: 'OPEN', dueDate: { gte: today }, providerPaymentId: { not: null } },
          orderBy: { dueDate: 'asc' },
        });
        if (!inv) continue; // o Asaas ainda não gerou a próxima: tenta na próxima rodada
        await client.request('DELETE', `/payments/${inv.providerPaymentId}`);
        const until = addMonth(inv.dueDate);
        await this.prisma.$transaction([
          this.prisma.subscriptionInvoice.update({ where: { id: inv.id }, data: { status: 'CANCELLED' } }),
          this.prisma.subscription.update({ where: { id: s.id }, data: { freeMonthsPending: { decrement: 1 }, freeMonthsUsed: { increment: 1 }, currentPeriodEnd: until } }),
        ]);
        await this.audit.log({ tenantId: s.tenantId, userId: null } as any, 'referral.free_month_applied', 'subscription', s.id, { mode: 'invoice_removed', payment: inv.providerPaymentId, dueDate: inv.dueDate });
        await this.notifyOwners(s.tenantId, 'DistribuiFlow — mês grátis aplicado', `Seu mês grátis do Indique e ganhe foi aplicado: a mensalidade com vencimento em ${inv.dueDate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} não será cobrada.`);
        applied++;
      } catch (e: any) {
        this.log.error(`Mês grátis ${s.tenantId}: ${e?.message}`);
      }
    }
    return applied;
  }

  // ───────── escolha de plano pela própria empresa ─────────
  async plans(tenantId: string) {
    const [plans, sub, users] = await Promise.all([
      this.prisma.plan.findMany({ where: { active: true }, include: { features: { where: { enabled: true } } }, orderBy: { priceMonthly: 'asc' } }),
      this.prisma.subscription.findUnique({ where: { tenantId } }),
      this.prisma.membership.count({ where: { tenantId, active: true } }),
    ]);
    return {
      currentPlanId: sub?.planId ?? null, activeUsers: users, billingCycle: sub?.billingCycle ?? 'MONTHLY', yearlyMonths: YEARLY_MONTHS,
      plans: plans.map((p) => ({
        code: p.code, name: p.name, priceMonthly: p.priceMonthly.toString(), maxUsers: p.maxUsers, maxUnits: p.maxUnits,
        features: p.features.map((f) => f.featureKey), current: p.id === sub?.planId,
        fitsUsers: p.maxUsers == null || users <= p.maxUsers,
      })),
    };
  }

  /** A empresa troca o próprio plano. O novo valor vale também para faturas ainda não pagas (sem cobrança proporcional). */
  async changePlan(actor: Actor & { tenantId: string }, planCode: string) {
    const tenantId = actor.tenantId;
    const [plan, sub] = await Promise.all([
      this.prisma.plan.findUnique({ where: { code: planCode } }),
      this.prisma.subscription.findUnique({ where: { tenantId } }),
    ]);
    if (!plan || !plan.active) throw new NotFound('Plano');
    if (!sub) throw new NotFound('Assinatura');
    if (sub.status === 'CANCELLED') throw new BusinessError('SUBSCRIPTION_CANCELLED', 'Assinatura cancelada');
    if (sub.planId === plan.id) return this.summary(tenantId);
    const users = await this.prisma.membership.count({ where: { tenantId, active: true } });
    if (plan.maxUsers != null && users > plan.maxUsers) {
      throw new BusinessError('PLAN_DOWNGRADE', `O plano ${plan.name} permite ${plan.maxUsers} usuário(s) e a empresa tem ${users} ativo(s). Desative usuários em Usuários antes de trocar.`);
    }
    const from = sub.planId ? await this.prisma.plan.findUnique({ where: { id: sub.planId } }) : null;
    // Saindo de "sem plano": se a avaliação já acabou, a assinatura começa agora.
    const trialOver = sub.currentPeriodEnd <= new Date();
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: { planId: plan.id, priceMonthly: plan.priceMonthly, // prazo de 10 dias conta a partir da escolha, não do fim antigo da avaliação
        ...(!from && trialOver && !sub.providerSubscriptionId ? { status: 'TRIALING', currentPeriodEnd: new Date() } : {}) },
    });
    await this.audit.log(actor as any, 'billing.plan_change', 'subscription', sub.id, { from: from?.code ?? 'none', to: plan.code, value: plan.priceMonthly.toString() });
    if (from) {
      try { await this.onPlanChanged(tenantId); } catch (e: any) { this.log.warn(`Plano trocado, mas o Asaas não atualizou: ${e?.message}`); }
      if (sub.billingCycle === 'YEARLY' && D(plan.priceMonthly.toString()).gt(D(from.priceMonthly.toString()))) {
        try { await this.chargeYearlyUpgrade(tenantId, from.priceMonthly, plan.priceMonthly); } catch (e: any) { this.log.warn(`Diferença do plano anual não cobrada: ${e?.message}`); }
      }
    } else if (trialOver && !sub.billingExempt && (await this.settings())) {
      // Cria a assinatura na hora; sem CNPJ/CPF, a rotina trata como avaliação vencida (aviso e prazo).
      await this.startSubscription(tenantId, actor).catch((e) => { if (e?.code !== 'BILLING_DOCUMENT') this.log.warn(`Assinatura não criada: ${e?.message}`); });
    }
    return this.summary(tenantId);
  }

  /** Painel da plataforma: deixa a empresa sem plano (só consulta) e encerra a cobrança no Asaas. */
  async removePlan(actor: Actor & { tenantId: string }, reason: string) {
    const tenantId = actor.tenantId;
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    if (!sub) throw new NotFound('Assinatura');
    const client = await this.client();
    if (sub.providerSubscriptionId && client) {
      await client.request('DELETE', `/subscriptions/${sub.providerSubscriptionId}`).catch((e) => this.log.warn(`Falha ao remover assinatura no Asaas: ${e?.message}`));
    }
    await this.prisma.subscriptionInvoice.updateMany({ where: { tenantId, status: { in: ['OPEN', 'OVERDUE'] } }, data: { status: 'CANCELLED' } });
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: { planId: null, priceMonthly: 0, providerSubscriptionId: null, pastDueSince: null, suspendedForBilling: false, status: sub.status === 'TRIALING' ? 'TRIALING' : 'ACTIVE' },
    });
    // A trava de "sem plano" substitui a suspensão por falta de pagamento.
    if (sub.suspendedForBilling) await this.prisma.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE' } });
    await this.audit.log(actor as any, 'platform.plan_removed', 'subscription', sub.id, { reason });
    return { ok: true };
  }

  // ───────── cliente fundador ─────────
  /**
   * Recalcula quantas mensalidades com desconto ainda restam (pelas faturas pagas desde a concessão).
   * Ao acabar, o valor da assinatura no Asaas volta ao normal (inclusive cobranças já geradas e não pagas).
   */
  async refreshFounder(tenantId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    if (!sub?.founderGrantedAt || sub.founderChargesLeft <= 0) return;
    const paid = await this.prisma.subscriptionInvoice.count({ where: { tenantId, reference: MONTHLY_REF, status: 'PAID', paidAt: { gte: sub.founderGrantedAt } } });
    const left = Math.max(0, FOUNDER_CHARGES - paid);
    if (left === sub.founderChargesLeft) return;
    await this.prisma.subscription.update({ where: { id: sub.id }, data: { founderChargesLeft: left } });
    if (left === 0) {
      await this.audit.log({ tenantId, userId: null } as any, 'billing.founder_ended', 'subscription', sub.id, {});
      try { await this.onPlanChanged(tenantId); } catch (e: any) { this.log.warn(`Fim do desconto de fundador não atualizou o Asaas: ${e?.message}`); }
    }
  }

  async foundersLeft() {
    return Math.max(0, FOUNDER_SLOTS - (await this.prisma.subscription.count({ where: { founderGrantedAt: { not: null } } })));
  }

  /** Painel da plataforma: concede (ou retira) a oferta de cliente fundador. */
  async setFounder(actor: Actor, tenantId: string, enabled: boolean) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    if (!sub) throw new NotFound('Assinatura');
    if (enabled) {
      if (sub.founderGrantedAt) return this.founderView(tenantId);
      if ((await this.foundersLeft()) <= 0) throw new BusinessError('FOUNDER_SLOTS', `As ${FOUNDER_SLOTS} vagas de cliente fundador já foram usadas.`);
      if (sub.billingCycle === 'YEARLY') throw new BusinessError('FOUNDER_YEARLY', 'A oferta de fundador vale para o plano mensal (o anual já tem desconto).');
      await this.prisma.subscription.update({ where: { id: sub.id }, data: { founderGrantedAt: new Date(), founderDiscountPct: FOUNDER_PCT, founderChargesLeft: FOUNDER_CHARGES } });
    } else {
      await this.prisma.subscription.update({ where: { id: sub.id }, data: { founderGrantedAt: null, founderDiscountPct: 0, founderChargesLeft: 0 } });
    }
    await this.audit.log({ tenantId, userId: actor.userId ?? null, ip: actor.ip } as any, enabled ? 'platform.founder_granted' : 'platform.founder_removed', 'subscription', sub.id, { pct: FOUNDER_PCT, charges: FOUNDER_CHARGES });
    try { await this.onPlanChanged(tenantId); } catch (e: any) { this.log.warn(`Oferta de fundador não atualizou o Asaas: ${e?.message}`); }
    return this.founderView(tenantId);
  }

  private async founderView(tenantId: string) {
    const sub = await this.prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    return { founder: !!sub.founderGrantedAt, chargesLeft: sub.founderChargesLeft, pct: sub.founderDiscountPct, slotsLeft: await this.foundersLeft() };
  }

  // ───────── ciclo de cobrança (mensal/anual) ─────────
  /** A empresa escolhe mensal ou anual. Vale para a próxima cobrança (inclusive a já gerada e não paga). */
  async setCycle(actor: Actor & { tenantId: string }, cycle: 'MONTHLY' | 'YEARLY') {
    const tenantId = actor.tenantId;
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId } });
    if (!sub) throw new NotFound('Assinatura');
    if (sub.status === 'CANCELLED') throw new BusinessError('SUBSCRIPTION_CANCELLED', 'Assinatura cancelada');
    if (sub.billingCycle === cycle) return this.summary(tenantId);
    // Fundador que passa para o anual troca o desconto das mensalidades pelo desconto do anual.
    const endFounder = cycle === 'YEARLY' && sub.founderChargesLeft > 0;
    await this.prisma.subscription.update({ where: { id: sub.id }, data: { billingCycle: cycle, ...(endFounder ? { founderChargesLeft: 0 } : {}) } });
    await this.audit.log(actor as any, 'billing.cycle_change', 'subscription', sub.id, { from: sub.billingCycle, to: cycle, founderEnded: endFounder });
    try { await this.onPlanChanged(tenantId); } catch (e: any) { this.log.warn(`Ciclo trocado, mas o Asaas não atualizou: ${e?.message}`); }
    return this.summary(tenantId);
  }

  /** Plano anual já pago: subir de plano no meio do período gera cobrança avulsa só da diferença dos dias restantes. */
  private async chargeYearlyUpgrade(tenantId: string, oldMonthly: { toString(): string }, newMonthly: { toString(): string }) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId }, include: { plan: true } });
    const client = await this.client();
    if (!sub || !client || !sub.providerSubscriptionId || !sub.providerCustomerId || sub.billingCycle !== 'YEARLY') return null;
    const now = Date.now();
    const remainingDays = Math.floor((sub.currentPeriodEnd.getTime() - now) / DAY);
    if (remainingDays <= 0) return null;
    const diff = D(newMonthly.toString()).minus(D(oldMonthly.toString())).mul(YEARLY_MONTHS).mul(remainingDays).div(365);
    if (diff.lte(1)) return null;
    const value = Number(diff.toFixed(2));
    const reference = `Diferença de plano (anual, ${remainingDays} dias)`;
    const p = await client.request<AsaasPayment>('POST', '/payments', {
      customer: sub.providerCustomerId, billingType: 'UNDEFINED', value, dueDate: todayBR(new Date(now + 3 * DAY)),
      description: `DistribuiFlow — ${reference} para o plano ${sub.plan?.name ?? ''}`.slice(0, 500), externalReference: `${ONE_OFF_PREFIX}${sub.id}`,
    });
    await this.upsertInvoice(sub.id, tenantId, p, undefined, reference);
    return value;
  }

  // ───────── visão da empresa ─────────
  async summary(tenantId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId }, include: { plan: true, tenant: { include: { company: true } } } });
    if (!sub) throw new NotFound('Assinatura');
    const invoices = await this.prisma.subscriptionInvoice.findMany({ where: { tenantId }, orderBy: { dueDate: 'desc' }, take: 24 });
    const configured = !!(await this.settings());
    const doc = (sub.tenant.company?.document ?? '').replace(/\D/g, '');
    const pending = invoices.filter((i) => ['OPEN', 'OVERDUE'].includes(i.status)).sort((a, b) => +a.dueDate - +b.dueDate)[0] ?? null;
    return {
      plan: sub.plan ? { code: sub.plan.code, name: sub.plan.name } : null, noPlan: !sub.plan, priceMonthly: sub.priceMonthly.toString(), status: sub.status,
      billingCycle: sub.billingCycle, chargeValue: chargeValue(sub).toFixed(2), yearlyMonths: YEARLY_MONTHS,
      founder: sub.founderGrantedAt ? { pct: sub.founderDiscountPct, chargesLeft: sub.founderChargesLeft } : null,
      trialEndsAt: sub.status === 'TRIALING' ? sub.currentPeriodEnd : null,
      currentPeriodEnd: sub.currentPeriodEnd, pastDueSince: sub.pastDueSince,
      suspendAt: sub.pastDueSince && !sub.suspendedForBilling ? new Date(sub.pastDueSince.getTime() + SUSPEND_AFTER_DAYS * DAY) : null,
      suspendedForBilling: sub.suspendedForBilling, exempt: sub.billingExempt || sub.tenant.isDemo,
      automatic: configured && !sub.billingExempt && !sub.tenant.isDemo, subscribed: !!sub.providerSubscriptionId,
      missingDocument: doc.length !== 11 && doc.length !== 14,
      nextInvoice: pending && { id: pending.id, amount: pending.amount.toString(), dueDate: pending.dueDate, status: pending.status, invoiceUrl: pending.invoiceUrl },
      invoices: invoices.map((i) => ({ id: i.id, amount: i.amount.toString(), dueDate: i.dueDate, paidAt: i.paidAt, status: i.status, invoiceUrl: i.invoiceUrl })),
    };
  }
}
