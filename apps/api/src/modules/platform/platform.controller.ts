import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, PlatformAdmin, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { ZBody, zNonNegDecimal, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { EMAIL_SETTINGS_KEY, EmailSettings, MailService } from '../auth/mail.service';
import { encryptSecret } from '../auth/totp';
import { FocusCompaniesService } from '../fiscal/focus-companies';
import { BarcodeInfoService } from '../catalog/barcode-info';
import { BillingService } from '../billing/billing.service';
import { MonitorService } from './monitor.service';
import { OnboardingService } from '../automations/automations';
import { RequestMetricsService } from './request-metrics.service';
import { SiteMetricsService } from './site-metrics.service';
import { NpsService } from './nps';

const statusSchema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'CANCELLED']), reason: z.string().min(5).max(300) });
const planChange = z.object({ planCode: z.string(), reason: z.string().min(3).max(300) });
const planSchema = z.object({ name: z.string().min(2).max(60), priceMonthly: zNonNegDecimal, maxUsers: z.number().int().min(1).nullable(), maxUnits: z.number().int().min(1).nullable(), active: z.boolean(), features: z.array(z.string().max(40)) });
const emailSchema = z.object({
  enabled: z.boolean(),
  host: z.string().min(3).max(120),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
  user: z.string().email(),
  password: z.string().min(1).max(200).optional(),
  fromAddress: z.string().email(),
  fromName: z.string().max(60).default('DistribuiFlow'),
  replyTo: z.string().email().or(z.literal('')).optional(),
});
const invoiceSchema = z.object({ amount: zPositiveDecimal.optional(), dueDate: z.coerce.date(), reference: z.string().max(60).optional() });

/**
 * Painel da administração da plataforma. Exibe somente dados cadastrais e comerciais das
 * empresas — NUNCA dados operacionais (vendas, clientes, estoque). A única exceção é o
 * indicador de uso (`tenants/activity`): só CONTAGENS e datas (nenhum valor, cliente ou produto),
 * para a plataforma saber quem está travado no começo. Toda ação é auditada.
 */
@ApiTags('Plataforma (SaaS)')
@PlatformAdmin()
@Controller('platform')
export class PlatformController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService, private readonly focusCompanies: FocusCompaniesService, private readonly billing: BillingService, private readonly monitor: MonitorService, private readonly traffic: RequestMetricsService, private readonly site: SiteMetricsService, private readonly nps: NpsService, private readonly barcodeInfo: BarcodeInfoService, private readonly onboarding: OnboardingService) {}

  @Get('metrics')
  async metrics() {
    const subs = await this.prisma.subscription.findMany({ include: { tenant: true, plan: true } });
    const active = subs.filter((s) => s.tenant.status === 'ACTIVE' && ['ACTIVE', 'TRIALING', 'PAST_DUE'].includes(s.status));
    const paying = active.filter((s) => s.status === 'ACTIVE');
    const byPlan: Record<string, number> = {};
    for (const s of active) { const n = s.plan?.name ?? 'Sem plano'; byPlan[n] = (byPlan[n] ?? 0) + 1; }
    const overdue = await this.prisma.subscriptionInvoice.findMany({ where: { status: 'OPEN', dueDate: { lt: new Date() } } });
    return {
      tenantsTotal: subs.length,
      tenantsActive: active.length,
      tenantsTrial: active.filter((s) => s.status === 'TRIALING').length,
      tenantsSuspended: subs.filter((s) => s.tenant.status === 'SUSPENDED').length,
      mrr: money(sum(paying.map((s) => s.priceMonthly))).toString(),
      potentialMrr: money(sum(active.map((s) => s.priceMonthly))).toString(),
      byPlan,
      overdueInvoices: overdue.length,
      overdueAmount: money(sum(overdue.map((i) => i.amount))).toString(),
    };
  }

  @Get('tenants')
  async tenants() {
    const tenants = await this.prisma.tenant.findMany({
      include: { company: { select: { legalName: true, document: true, city: true, state: true, segment: true } }, subscription: { include: { plan: { select: { code: true, name: true } } } }, _count: { select: { memberships: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return tenants;
  }

  /**
   * Saúde de uso de cada empresa: último acesso, pessoas que entraram, quantidade de vendas e pedidos
   * nos últimos 7 dias e passos obrigatórios dos "Primeiros passos". Só contagens — nada de valores.
   */
  @Get('tenants/activity')
  async activity() {
    const now = Date.now();
    const since = new Date(now - 7 * 86_400_000);
    const tenants = await this.prisma.tenant.findMany({ select: { id: true, createdAt: true, isDemo: true, status: true, subscription: { select: { status: true, currentPeriodEnd: true } } } });
    const [seen, users7d, sales7d, orders7d] = await Promise.all([
      this.prisma.userSession.groupBy({ by: ['activeTenantId'], where: { activeTenantId: { not: null } }, _max: { lastSeenAt: true } }),
      this.prisma.userSession.findMany({ where: { activeTenantId: { not: null }, lastSeenAt: { gte: since } }, select: { activeTenantId: true, userId: true }, distinct: ['activeTenantId', 'userId'] }),
      this.prisma.sale.groupBy({ by: ['tenantId'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.order.groupBy({ by: ['tenantId'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    ]);
    const lastSeen = new Map(seen.map((s) => [s.activeTenantId!, s._max.lastSeenAt]));
    const users = new Map<string, number>();
    for (const u of users7d) users.set(u.activeTenantId!, (users.get(u.activeTenantId!) ?? 0) + 1);
    const sales = new Map(sales7d.map((s) => [s.tenantId, s._count._all]));
    const orders = new Map(orders7d.map((s) => [s.tenantId, s._count._all]));
    const out = [];
    for (const t of tenants) {
      const ob = await this.onboarding.status(t.id);
      const last = lastSeen.get(t.id) ?? null;
      const s = sales.get(t.id) ?? 0;
      const o = orders.get(t.id) ?? 0;
      const ageDays = Math.floor((now - t.createdAt.getTime()) / 86_400_000);
      const idleDays = last ? Math.floor((now - last.getTime()) / 86_400_000) : null;
      const trialDaysLeft = t.subscription?.status === 'TRIALING' ? Math.ceil((t.subscription.currentPeriodEnd.getTime() - now) / 86_400_000) : null;
      out.push({
        tenantId: t.id, lastSeenAt: last, idleDays, activeUsers7d: users.get(t.id) ?? 0, sales7d: s, orders7d: o,
        onboardingDone: ob.requiredDone, onboardingTotal: ob.requiredTotal, ageDays, trialDaysLeft,
        health: healthOf({ status: t.status, sales: s + o, idleDays, ageDays, onboardingComplete: ob.allRequiredDone }),
      });
    }
    return out;
  }

  @Get('tenants/:id/invoices')
  async invoices(@Param('id') id: string) {
    return this.prisma.subscriptionInvoice.findMany({ where: { tenantId: id }, orderBy: { dueDate: 'desc' } });
  }

  @Patch('tenants/:id/status')
  @ZBody(statusSchema)
  async status(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof statusSchema>) {
    const t = await this.prisma.tenant.findUnique({ where: { id } });
    if (!t) throw new NotFound('Empresa');
    // Suspensão preserva todos os registros; empresa suspensa mantém acesso de leitura/exportação.
    await this.prisma.$transaction([
      this.prisma.tenant.update({ where: { id }, data: { status: body.status } }),
      this.prisma.subscription.update({ where: { tenantId: id }, data: { status: body.status === 'ACTIVE' ? 'ACTIVE' : body.status === 'SUSPENDED' ? 'SUSPENDED' : 'CANCELLED', ...(body.status === 'ACTIVE' ? { suspendedForBilling: false, pastDueSince: null } : {}) } }),
    ]);
    if (body.status === 'CANCELLED') await this.billing.onTenantCancelled(id);
    await this.audit.log({ tenantId: id, userId: ctx.userId, ip: ctx.ip }, `platform.tenant_${body.status.toLowerCase()}`, 'tenant', id, body);
    return { ok: true };
  }

  @Patch('tenants/:id/plan')
  @ZBody(planChange)
  async plan(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof planChange>) {
    // "Sem plano": empresa fica só em consulta até ela mesma escolher um plano.
    if (body.planCode === 'none') {
      await this.billing.removePlan({ tenantId: id, userId: ctx.userId, ip: ctx.ip }, body.reason);
      return { ok: true, warning: null };
    }
    const plan = await this.prisma.plan.findUnique({ where: { code: body.planCode } });
    if (!plan || !plan.active) throw new NotFound('Plano');
    const active = await this.prisma.membership.count({ where: { tenantId: id, active: true } });
    if (plan.maxUsers != null && active > plan.maxUsers) throw new BusinessError('PLAN_DOWNGRADE', `A empresa possui ${active} usuários ativos; o plano permite ${plan.maxUsers}`);
    await this.prisma.subscription.update({ where: { tenantId: id }, data: { planId: plan.id, priceMonthly: plan.priceMonthly } });
    await this.audit.log({ tenantId: id, userId: ctx.userId, ip: ctx.ip }, 'platform.plan_change', 'subscription', id, body);
    // Assinatura no Asaas acompanha o novo valor (inclusive cobranças ainda não pagas).
    const warning = await this.billing.onPlanChanged(id).then(() => null, (e) => `Plano alterado, mas o Asaas não atualizou o valor: ${e?.message ?? e}`);
    return { ok: true, warning };
  }

  @Post('tenants/:id/invoices')
  @ZBody(invoiceSchema)
  async createInvoice(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof invoiceSchema>) {
    const sub = await this.prisma.subscription.findUnique({ where: { tenantId: id } });
    if (!sub) throw new NotFound('Assinatura');
    const inv = await this.prisma.subscriptionInvoice.create({ data: { subscriptionId: sub.id, tenantId: id, amount: body.amount ?? sub.priceMonthly, dueDate: body.dueDate, reference: body.reference } });
    await this.audit.log({ tenantId: id, userId: ctx.userId }, 'platform.invoice_create', 'subscription_invoice', inv.id, body);
    return inv;
  }

  @Post('invoices/:id/mark-paid')
  async markPaid(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const inv = await this.prisma.subscriptionInvoice.findUnique({ where: { id } });
    if (!inv) throw new NotFound('Fatura');
    if (inv.status !== 'OPEN') throw new BusinessError('INVALID_STATE', 'Fatura não está em aberto');
    await this.prisma.subscriptionInvoice.update({ where: { id }, data: { status: 'PAID', paidAt: new Date() } });
    await this.prisma.subscription.update({ where: { tenantId: inv.tenantId }, data: { status: 'ACTIVE' } });
    await this.audit.log({ tenantId: inv.tenantId, userId: ctx.userId }, 'platform.invoice_paid', 'subscription_invoice', id);
    return { ok: true };
  }

  /** Suporte: redefine o 2FA de um usuário (ex.: proprietário que perdeu o celular). Auditado na empresa dele. */
  @Post('users/:id/reset-mfa')
  @ZBody(z.object({ reason: z.string().min(10).max(300) }))
  async resetMfa(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: { reason: string }) {
    const u = await this.prisma.user.findUnique({ where: { id }, include: { memberships: { select: { tenantId: true } } } });
    if (!u) throw new NotFound('Usuário');
    if (u.id === ctx.userId) throw new BusinessError('SELF_EDIT', 'Não é possível redefinir o próprio 2FA por aqui');
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id }, data: { mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaRecoveryCodes: [], mfaLastUsedStep: null, mfaEnabledAt: null } }),
      this.prisma.userSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    for (const m of u.memberships) await this.audit.log({ tenantId: m.tenantId, userId: ctx.userId, ip: ctx.ip }, 'platform.mfa_reset', 'user', id, body);
    return { ok: true };
  }

  // ── E-mail do sistema (SMTP) ──

  @Get('settings/email')
  async getEmail() {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: EMAIL_SETTINGS_KEY } });
    const s = row?.value as unknown as EmailSettings | undefined;
    return {
      configured: !!s,
      enabled: s?.enabled ?? false,
      host: s?.host ?? 'smtp.hostinger.com',
      port: s?.port ?? 465,
      secure: s?.secure ?? true,
      user: s?.user ?? '',
      hasPassword: !!s?.passwordEnc,
      fromAddress: s?.fromAddress ?? '',
      fromName: s?.fromName ?? 'DistribuiFlow',
      replyTo: s?.replyTo ?? '',
      updatedAt: row?.updatedAt ?? null,
      envFallback: process.env.MAIL_PROVIDER ?? 'log',
    };
  }

  @Put('settings/email')
  @ZBody(emailSchema)
  async saveEmail(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof emailSchema>) {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: EMAIL_SETTINGS_KEY } });
    const prev = row?.value as unknown as EmailSettings | undefined;
    const passwordEnc = body.password ? encryptSecret(body.password) : prev?.passwordEnc ?? null;
    if (body.enabled && !passwordEnc) throw new BusinessError('EMAIL_PASSWORD', 'Informe a senha da caixa de e-mail');
    const value: EmailSettings = {
      enabled: body.enabled, host: body.host, port: body.port, secure: body.secure, user: body.user,
      passwordEnc, fromAddress: body.fromAddress, fromName: body.fromName, replyTo: body.replyTo || null,
    };
    await this.prisma.platformSetting.upsert({
      where: { key: EMAIL_SETTINGS_KEY },
      update: { value: value as any, updatedById: ctx.userId },
      create: { key: EMAIL_SETTINGS_KEY, value: value as any, updatedById: ctx.userId },
    });
    this.mail.invalidate();
    const { password, ...safe } = body;
    await this.audit.log({ tenantId: '', userId: ctx.userId, ip: ctx.ip }, 'platform.email_settings', 'platform_setting', EMAIL_SETTINGS_KEY, { ...safe, passwordChanged: !!password });
    return this.getEmail();
  }

  /** Token de revenda da conta Focus NFe da plataforma (cadastro automático das empresas). */
  @Get('settings/focus')
  focusStatus() {
    return this.focusCompanies.platformStatus();
  }

  @Put('settings/focus')
  @ZBody(z.object({ token: z.string().trim().min(10).max(200) }))
  saveFocus(@Ctx() ctx: RequestContext, @Body() body: { token: string }) {
    return this.focusCompanies.savePlatformToken(ctx, body.token);
  }

  @Post('settings/focus/simulate')
  @HttpCode(200)
  simulateFocus(@Ctx() ctx: RequestContext) {
    return this.focusCompanies.simulatePlatform(ctx);
  }

  @Delete('settings/focus')
  removeFocus(@Ctx() ctx: RequestContext) {
    return this.focusCompanies.removePlatformToken(ctx);
  }

  /** Token da Cosmos (base de produtos por código de barras), usado por todas as empresas no cadastro. */
  @Get('settings/cosmos')
  cosmosStatus() {
    return this.barcodeInfo.platformStatus();
  }

  @Put('settings/cosmos')
  @ZBody(z.object({ token: z.string().trim().min(10).max(200) }))
  saveCosmos(@Ctx() ctx: RequestContext, @Body() body: { token: string }) {
    return this.barcodeInfo.savePlatformToken(ctx, body.token);
  }

  @Delete('settings/cosmos')
  removeCosmos(@Ctx() ctx: RequestContext) {
    return this.barcodeInfo.removePlatformToken(ctx);
  }

  /** Saúde: API, banco, servidor (vigia) e erros internos agrupados. */
  @Get('health')
  health() {
    return this.monitor.summary();
  }

  /** Acessos e velocidade: 24 h hora a hora, totais, rotas mais lentas e mais usadas. */
  @Get('health/traffic')
  healthTraffic() {
    return this.traffic.summary();
  }

  /** Site e cadastros: visitas por dia, origens, páginas e funil (30 dias). */
  @Get('health/site')
  healthSite() {
    return this.site.summary();
  }

  /** Satisfação (NPS): notas e comentários dos proprietários (180 dias). */
  @Get('nps')
  npsSummary() {
    return this.nps.summary();
  }

  @Post('health/errors/:id/resolve')
  @HttpCode(200)
  resolveError(@Param('id') id: string) {
    return this.monitor.resolve(id);
  }

  @Post('health/check')
  @HttpCode(200)
  checkNow() {
    return this.monitor.checkAndAlert();
  }

  @Post('health/test-alert')
  @HttpCode(200)
  async testAlert() {
    try { return await this.monitor.sendTest(); } catch (e: any) { return { ok: false, message: `Falha ao enviar: ${e?.message ?? e}` }; }
  }

  @Post('settings/email/test')
  @HttpCode(200)
  @ZBody(z.object({ to: z.string().email() }))
  async testEmail(@Ctx() ctx: RequestContext, @Body() body: { to: string }) {
    try {
      const r = await this.mail.sendOrThrow(
        body.to,
        'DistribuiFlow — e-mail de teste',
        `Este é um e-mail de teste do DistribuiFlow.

Se você recebeu esta mensagem, o envio de e-mails do sistema (recuperação de senha e avisos) está funcionando.

Enviado em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`,
      );
      await this.audit.log({ tenantId: '', userId: ctx.userId, ip: ctx.ip }, 'platform.email_test', 'platform_setting', EMAIL_SETTINGS_KEY, { to: body.to, ok: true });
      if (r.provider === 'log') return { ok: false, message: 'Envio real desativado: ative a configuração SMTP acima para enviar de verdade.' };
      return { ok: true, message: `E-mail enviado para ${body.to}. Confira a caixa de entrada (e o spam).` };
    } catch (e: any) {
      const detail = e?.responseCode === 535 || /auth/i.test(String(e?.message)) ? 'usuário ou senha da caixa recusados pelo servidor'
        : e?.code === 'ETIMEDOUT' || e?.code === 'ECONNECTION' ? 'não foi possível conectar ao servidor SMTP (host/porta)'
        : e?.responseCode === 553 || e?.responseCode === 550 ? 'o servidor recusou o remetente — use o endereço da caixa ou um alias dela'
        : String(e?.response ?? e?.message ?? 'erro desconhecido').slice(0, 200);
      await this.audit.log({ tenantId: '', userId: ctx.userId, ip: ctx.ip }, 'platform.email_test', 'platform_setting', EMAIL_SETTINGS_KEY, { to: body.to, ok: false, detail });
      return { ok: false, message: `Falha no envio: ${detail}.` };
    }
  }

  @Get('plans')
  plans() {
    return this.prisma.plan.findMany({ include: { features: true }, orderBy: { priceMonthly: 'asc' } });
  }

  @Put('plans/:code')
  @ZBody(planSchema)
  async updatePlan(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: z.infer<typeof planSchema>) {
    const plan = await this.prisma.plan.upsert({
      where: { code },
      update: { name: body.name, priceMonthly: D(body.priceMonthly), maxUsers: body.maxUsers, maxUnits: body.maxUnits, active: body.active },
      create: { code, name: body.name, priceMonthly: D(body.priceMonthly), maxUsers: body.maxUsers, maxUnits: body.maxUnits, active: body.active },
    });
    await this.prisma.$transaction([
      this.prisma.planFeature.deleteMany({ where: { planId: plan.id } }),
      this.prisma.planFeature.createMany({ data: body.features.map((featureKey) => ({ planId: plan.id, featureKey })) }),
    ]);
    await this.audit.log({ tenantId: '', userId: ctx.userId }, 'platform.plan_update', 'plan', plan.id, body);
    return plan;
  }

  @Get('audit')
  audits() {
    return this.prisma.auditLog.findMany({ where: { action: { startsWith: 'platform.' } }, orderBy: { createdAt: 'desc' }, take: 200 });
  }
}

/**
 * Classifica o uso para a plataforma agir: ACTIVE (vendendo), IDLE (sem entrar há 7+ dias ou nunca entrou),
 * STUCK (passos obrigatórios incompletos depois de 3 dias), EXPLORING (entrando, ainda sem vender).
 */
export function healthOf(i: { status: string; sales: number; idleDays: number | null; ageDays: number; onboardingComplete: boolean }): 'ACTIVE' | 'IDLE' | 'STUCK' | 'EXPLORING' | 'INACTIVE' {
  if (i.status !== 'ACTIVE') return 'INACTIVE';
  if (i.sales > 0) return 'ACTIVE';
  if (i.idleDays === null ? i.ageDays >= 1 : i.idleDays >= 7) return 'IDLE';
  if (!i.onboardingComplete && i.ageDays >= 3) return 'STUCK';
  return 'EXPLORING';
}
