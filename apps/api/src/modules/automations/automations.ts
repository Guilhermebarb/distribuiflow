import { modulesOf } from '@distribuiflow/shared';
import { Body, Controller, Get, HttpCode, Injectable, Logger, OnModuleDestroy, OnModuleInit, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Feature, Perms, RequestContext } from '../../common/context';
import { BusinessError } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../auth/mail.service';
import { ReportsService } from '../reports/reports.service';
import { PlanService } from '../tenancy/plan.service';

/* ───────────────────────── Primeiros passos ───────────────────────── */

export interface OnboardingStep { key: string; title: string; hint: string; href: string; done: boolean; optional?: boolean }

@Injectable()
export class OnboardingService {
  constructor(private readonly prisma: PrismaService) {}

  /** Passos calculados a partir do uso real (nada a marcar à mão). */
  async status(tenantId: string) {
    const t = { tenantId };
    const [company, settings, products, stockIn, cash, sales, members, asaas, focus] = await Promise.all([
      this.prisma.company.findUnique({ where: t }),
      this.prisma.companySettings.findUnique({ where: t }),
      this.prisma.product.count({ where: { ...t, NOT: { sku: { startsWith: 'EXEMPLO-' } } } }),
      this.prisma.stockMovement.count({ where: { ...t, type: { in: ['PURCHASE_IN', 'ADJUSTMENT_IN', 'INVENTORY'] }, originType: { not: 'SAMPLE_DATA' } } }),
      this.prisma.cashSession.count({ where: t }),
      this.prisma.sale.count({ where: t }),
      this.prisma.membership.count({ where: { ...t, active: true } }),
      this.prisma.tenantIntegration.count({ where: { ...t, provider: 'asaas', enabled: true } }),
      this.prisma.tenantIntegration.count({ where: { ...t, provider: 'focusnfe', enabled: true } }),
    ]);
    const docOk = (company?.document ?? '').replace(/\D/g, '').length >= 11;
    const mods = modulesOf(settings?.modules);
    const steps: OnboardingStep[] = [
      { key: 'company', title: 'Complete os dados da empresa', hint: 'CNPJ e endereço aparecem no cupom, nas notas e nas cobranças.', href: '/configuracoes?tab=empresa', done: docOk && !!company?.street && !!company?.city },
      { key: 'products', title: 'Cadastre seus produtos', hint: 'Um a um ou importando a planilha do Excel, com caixas, fardos e unidades.', href: '/produtos', done: products > 0 },
      { key: 'stock', title: 'Dê entrada no estoque', hint: 'Lance uma compra recebida, um ajuste de entrada ou faça um inventário.', href: '/estoque', done: stockIn > 0 },
      ...(mods.counter ? [
        { key: 'cash', title: 'Abra o caixa', hint: 'O caixa controla dinheiro, sangrias e o fechamento do dia.', href: '/caixa', done: cash > 0 },
        { key: 'sale', title: 'Faça a primeira venda', hint: 'No PDV (frente de caixa), com leitor de código de barras ou câmera.', href: '/pdv', done: sales > 0 },
      ] : [
        { key: 'sale', title: 'Lance o primeiro pedido', hint: 'Na Central de pedidos: o pedido reserva o estoque e vira venda na entrega.', href: '/pedidos', done: sales > 0 },
      ]),
      { key: 'team', title: 'Convide sua equipe', hint: 'Cada pessoa com o próprio acesso e só as permissões que precisa.', href: '/usuarios', done: members > 1, optional: true },
      { key: 'pix', title: 'Receba Pix com baixa automática', hint: 'Conecte sua conta Asaas em Configurações › Integrações.', href: '/configuracoes?tab=integracoes', done: asaas > 0, optional: true },
      ...(mods.delivery ? [{ key: 'store', title: 'Ative o link de pedidos', hint: 'Seus clientes pedem pelo celular e o pedido cai na Central de pedidos.', href: '/configuracoes?tab=operacao', done: !!settings?.orderLinkEnabled, optional: true }] : []),
      ...(mods.field ? [{ key: 'field', title: 'Monte a carteira dos vendedores', hint: 'Em Equipe de vendas: cliente → vendedor e dias de visita.', href: '/equipe-vendas', done: (await this.prisma.customer.count({ where: { ...t, sellerId: { not: null } } })) > 0, optional: true }] : []),
      { key: 'fiscal', title: 'Configure a emissão de notas', hint: 'Focus NFe e parametrização do contador em Configurações › Fiscal.', href: '/configuracoes?tab=fiscal', done: focus > 0, optional: true },
    ];
    const required = steps.filter((s) => !s.optional);
    return {
      steps, dismissed: !!settings?.onboardingDismissedAt,
      requiredDone: required.filter((s) => s.done).length, requiredTotal: required.length,
      allRequiredDone: required.every((s) => s.done),
    };
  }

  async dismiss(tenantId: string, dismissed: boolean) {
    await this.prisma.companySettings.update({ where: { tenantId }, data: { onboardingDismissedAt: dismissed ? new Date() : null } });
    return this.status(tenantId);
  }
}

@ApiTags('Primeiros passos')
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Get()
  status(@Ctx() ctx: RequestContext) {
    return this.onboarding.status(ctx.tenantId);
  }

  @Post('dismiss')
  @Perms('settings.manage')
  @HttpCode(200)
  @ZBody(z.object({ dismissed: z.boolean().default(true) }))
  dismiss(@Ctx() ctx: RequestContext, @Body() body: { dismissed: boolean }) {
    return this.onboarding.dismiss(ctx.tenantId, body.dismissed);
  }
}

/* ───────────────────────── Automações ───────────────────────── */

export interface AutomationSettings {
  dailySummary: { enabled: boolean; hour: number };
  lowStock: { enabled: boolean };
  extraEmails: string[];
}
const DEFAULTS: AutomationSettings = { dailySummary: { enabled: false, hour: 7 }, lowStock: { enabled: false }, extraEmails: [] };
const settingsSchema = z.object({
  dailySummary: z.object({ enabled: z.boolean(), hour: z.number().int().min(0).max(23) }),
  lowStock: z.object({ enabled: z.boolean() }),
  extraEmails: z.array(z.string().trim().toLowerCase().email('E-mail inválido')).max(5).default([]),
});

const brl = (v: any) => `R$ ${Number(D(v).toFixed(2)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const METHOD: Record<string, string> = { CASH: 'Dinheiro', PIX: 'Pix', DEBIT_CARD: 'Débito', CREDIT_CARD: 'Crédito', BANK_TRANSFER: 'Transferência', BOLETO: 'Boleto' };

@Injectable()
export class AutomationsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Automações');
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly reports: ReportsService,
    private readonly plans: PlanService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.AUTOMATIONS_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.runScheduled().catch((e) => this.log.error(`Rotina falhou: ${e?.message}`)), 15 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async runScheduled() {
    const [{ locked }] = await this.prisma.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(424244) AS locked`;
    if (!locked) return;
    try { await this.runDue(); } finally { await this.prisma.$queryRaw`SELECT pg_advisory_unlock(424244)`; }
  }

  async get(tenantId: string) {
    const s = await this.prisma.companySettings.findUnique({ where: { tenantId } });
    const cfg = { ...DEFAULTS, ...((s?.automations ?? {}) as Partial<AutomationSettings>) };
    const recipients = await this.recipients(tenantId, cfg);
    return { ...cfg, available: await this.plans.hasFeature(tenantId, 'automations'), recipients, lastSentOn: (s?.automationsState as any)?.lastSentOn ?? null };
  }

  async save(ctx: RequestContext, body: AutomationSettings) {
    await this.prisma.companySettings.update({ where: { tenantId: ctx.tenantId }, data: { automations: body as any } });
    await this.audit.log(ctx, 'automations.update', 'company_settings', ctx.tenantId, body);
    return this.get(ctx.tenantId);
  }

  /** Proprietários e administradores ativos + e-mails extras. */
  private async recipients(tenantId: string, cfg: AutomationSettings) {
    const m = await this.prisma.membership.findMany({ where: { tenantId, active: true, role: { key: { in: ['owner', 'admin'] } }, user: { active: true } }, include: { user: { select: { email: true } } } });
    return [...new Set([...m.map((x) => x.user.email.toLowerCase()), ...(cfg.extraEmails ?? [])])];
  }

  /** Data local (AAAA-MM-DD) e hora atual no fuso da empresa. */
  private localNow(tz: string, now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
  }

  /** Monta o e-mail do dia (vendas de ontem, caixa, contas, estoque mínimo). */
  async buildSummary(tenantId: string, cfg: AutomationSettings, now = new Date()) {
    const tz = await this.reports.tzOf(tenantId);
    const todayStart = this.reports.todayRange(tz).start;
    const from = new Date(todayStart.getTime() - 86400_000);
    const to = new Date(todayStart.getTime() - 1);
    const company = await this.prisma.company.findUnique({ where: { tenantId } });
    const name = company?.tradeName || company?.legalName || 'sua empresa';
    const dayLabel = from.toLocaleDateString('pt-BR', { timeZone: tz, weekday: 'long', day: '2-digit', month: '2-digit' });
    const lines: string[] = [];
    let hasContent = false;

    if (cfg.dailySummary.enabled) {
      hasContent = true;
      const sales = await this.reports.completedSales(tenantId, from, to);
      const total = money(sum(sales.map((s) => s.total.minus(s.returnedTotal))));
      lines.push(`VENDAS DE ONTEM (${dayLabel})`);
      if (!sales.length) lines.push('  Nenhuma venda registrada.');
      else {
        lines.push(`  ${sales.length} venda(s) · total ${brl(total)} · ticket médio ${brl(total.dividedBy(sales.length))}`);
        const byMethod = new Map<string, any>();
        for (const s of sales) {
          for (const p of s.payments.filter((x) => x.status === 'CONFIRMED')) byMethod.set(p.methodCode, D(byMethod.get(p.methodCode) ?? 0).plus(p.amount));
          if (D(s.creditTotal).gt(0)) byMethod.set('A_PRAZO', D(byMethod.get('A_PRAZO') ?? 0).plus(s.creditTotal));
        }
        for (const [k, v] of byMethod) lines.push(`  • ${k === 'A_PRAZO' ? 'A prazo (crediário)' : METHOD[k] ?? k}: ${brl(v)}`);
      }
      const [orders, closings, overdueRec, payToday] = await Promise.all([
        this.prisma.order.groupBy({ by: ['status'], where: { tenantId, createdAt: { gte: from, lte: to } }, _count: true }),
        this.prisma.cashClosing.findMany({ where: { tenantId, createdAt: { gte: from, lte: to }, NOT: { difference: 0 } }, select: { difference: true } }),
        this.prisma.accountReceivable.findMany({ where: { tenantId, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lt: todayStart } }, select: { amount: true, receivedAmount: true } }),
        this.prisma.accountPayable.findMany({ where: { tenantId, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { gte: todayStart, lt: new Date(todayStart.getTime() + 86400_000) } }, select: { amount: true, paidAmount: true } }),
      ]);
      const ordersTotal = orders.reduce((a, o) => a + o._count, 0);
      if (ordersTotal) lines.push(`  Pedidos recebidos: ${ordersTotal}${orders.find((o) => o.status === 'CANCELLED') ? ` (${orders.find((o) => o.status === 'CANCELLED')!._count} cancelado(s))` : ''}`);
      lines.push('');
      lines.push('CAIXA E FINANCEIRO');
      lines.push(closings.length ? `  Fechamentos com diferença: ${closings.length} (soma ${brl(sum(closings.map((c) => c.difference)))})` : '  Nenhum fechamento de caixa com diferença.');
      const overdue = money(sum(overdueRec.map((r) => r.amount.minus(r.receivedAmount))));
      lines.push(overdue.gt(0) ? `  A receber vencido: ${brl(overdue)} (${overdueRec.length} título(s))` : '  Nenhuma conta a receber vencida.');
      const pay = money(sum(payToday.map((r) => r.amount.minus(r.paidAmount))));
      if (pay.gt(0)) lines.push(`  A pagar hoje: ${brl(pay)} (${payToday.length} conta(s))`);
      lines.push('');
    }

    if (cfg.lowStock.enabled) {
      const low = (await this.reports.stockCurrent(tenantId, true)).rows as any[];
      if (low.length) {
        hasContent = true;
        lines.push(`ESTOQUE ABAIXO DO MÍNIMO (${low.length})`);
        for (const r of low.slice(0, 15)) lines.push(`  • ${r.description}: ${Number(r.quantity).toLocaleString('pt-BR')} ${r.unit} (mínimo ${Number(r.minStock).toLocaleString('pt-BR')})`);
        if (low.length > 15) lines.push(`  … e mais ${low.length - 15}. Veja em Relatórios › Produtos abaixo do mínimo.`);
        lines.push('');
      } else if (cfg.dailySummary.enabled) {
        lines.push('ESTOQUE: nenhum produto abaixo do mínimo.', '');
      }
      const lots = (await this.reports.lotsExpiring(tenantId, 15)).rows as any[];
      if (lots.length) {
        hasContent = true;
        lines.push(`LOTES VENCIDOS OU VENCENDO EM 15 DIAS (${lots.length})`);
        for (const r of lots.slice(0, 15)) lines.push(`  • ${r.description} — lote ${r.lot}: ${Number(r.quantity).toLocaleString('pt-BR')} ${r.unit}, ${r.days < 0 ? `vencido há ${-r.days} dia(s)` : r.days === 0 ? 'vence hoje' : `vence em ${r.days} dia(s)`} (${r.warehouse})`);
        lines.push('');
      }
    }
    const url = (process.env.APP_PUBLIC_URL ?? '').replace(/\/$/, '');
    const body = [`Bom dia! Este é o resumo automático de ${name}.`, '', ...lines, `Abrir o DistribuiFlow: ${url}/dashboard`, '', 'Para mudar ou desligar este e-mail: Configurações › Automações.'].join('\n');
    const subject = cfg.dailySummary.enabled ? `Resumo de ontem — ${name}` : `Estoque abaixo do mínimo — ${name}`;
    return { hasContent, subject, body };
  }

  async sendNow(tenantId: string, cfg?: AutomationSettings) {
    const c = cfg ?? (await this.get(tenantId));
    const msg = await this.buildSummary(tenantId, { ...c, dailySummary: { ...c.dailySummary, enabled: true }, lowStock: { enabled: true } });
    const to = await this.recipients(tenantId, c);
    for (const r of to) await this.mail.send(r, `[Teste] ${msg.subject}`, msg.body);
    return { ok: true, sentTo: to.length };
  }

  /** Envia o e-mail do dia das empresas cujo horário chegou (uma vez por dia). */
  async runDue(now = new Date()) {
    const all = await this.prisma.companySettings.findMany({ select: { tenantId: true, automations: true, automationsState: true } });
    let sent = 0;
    for (const s of all) {
      const cfg = { ...DEFAULTS, ...((s.automations ?? {}) as Partial<AutomationSettings>) } as AutomationSettings;
      if (!cfg.dailySummary.enabled && !cfg.lowStock.enabled) continue;
      const tenant = await this.prisma.tenant.findUnique({ where: { id: s.tenantId }, select: { status: true } });
      if (tenant?.status !== 'ACTIVE' || !(await this.plans.hasFeature(s.tenantId, 'automations'))) continue;
      const { date, hour } = this.localNow(await this.reports.tzOf(s.tenantId), now);
      if (hour < cfg.dailySummary.hour || (s.automationsState as any)?.lastSentOn === date) continue;
      try {
        const msg = await this.buildSummary(s.tenantId, cfg, now);
        if (msg.hasContent) {
          for (const r of await this.recipients(s.tenantId, cfg)) await this.mail.send(r, msg.subject, msg.body);
          sent++;
        }
        await this.prisma.companySettings.update({ where: { tenantId: s.tenantId }, data: { automationsState: { ...((s.automationsState as any) ?? {}), lastSentOn: date } } });
      } catch (e: any) {
        this.log.error(`Resumo da empresa ${s.tenantId}: ${e?.message}`);
      }
    }
    return { sent };
  }
}

@ApiTags('Automações')
@Controller('automations')
export class AutomationsController {
  constructor(private readonly automations: AutomationsService) {}

  @Get()
  @Perms('settings.manage')
  get(@Ctx() ctx: RequestContext) {
    return this.automations.get(ctx.tenantId);
  }

  @Put()
  @Perms('settings.manage')
  @ZBody(settingsSchema)
  async save(@Ctx() ctx: RequestContext, @Body() body: AutomationSettings) {
    // Desligar é sempre permitido; ligar exige o recurso do plano.
    if ((body.dailySummary.enabled || body.lowStock.enabled) && !(await this.automations.get(ctx.tenantId)).available) {
      throw new BusinessError('PLAN_FEATURE', 'Automações fazem parte do plano Business. Veja em Configurações › Assinatura.');
    }
    return this.automations.save(ctx, body);
  }

  @Post('test')
  @Perms('settings.manage')
  @Feature('automations')
  @HttpCode(200)
  test(@Ctx() ctx: RequestContext) {
    return this.automations.sendNow(ctx.tenantId);
  }
}
