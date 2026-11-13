import { Body, Controller, Get, HttpCode, Injectable, Logger, OnModuleDestroy, OnModuleInit, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Feature, Perms, RequestContext } from '../../common/context';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { D } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService, tenantContext, Tx } from '../../prisma/prisma.service';
import { MailService } from '../auth/mail.service';
import { WhatsappService } from '../integrations/whatsapp';
import { AsaasService } from '../payments/asaas.service';
import { ReportsService } from '../reports/reports.service';
import { PlanService } from '../tenancy/plan.service';

/**
 * Régua de cobrança: avisa automaticamente o cliente antes e depois do vencimento de cada título a receber,
 * por WhatsApp oficial e/ou e-mail, com o link de pagamento (fatura do Asaas com boleto e Pix).
 * A baixa continua automática pelo webhook do Asaas. Opcionalmente bloqueia venda a prazo de quem está em atraso.
 */
export interface CollectionSettings {
  enabled: boolean;
  /** Hora local a partir da qual os avisos do dia são enviados */
  hour: number;
  /** Dias em relação ao vencimento: -3 = 3 dias antes, 0 = no dia, 7 = 7 dias depois */
  steps: number[];
  whatsapp: boolean;
  email: boolean;
  /** Gera (ou reaproveita) a cobrança no Asaas e manda o link */
  attachCharge: boolean;
  /** Bloqueia venda a prazo de cliente com título vencido há mais de N dias (vazio = não bloqueia) */
  blockOverdueDays: number | null;
  /** Modelo aprovado na Meta para avisar fora da janela de 24 h: {{1}} nome, {{2}} descrição, {{3}} valor, {{4}} vencimento, {{5}} link */
  whatsappTemplate: string | null;
  templateLang: string;
}
export const COLLECTION_DEFAULTS: CollectionSettings = {
  enabled: false, hour: 9, steps: [-3, 0, 1, 7], whatsapp: true, email: true, attachCharge: true, blockOverdueDays: null, whatsappTemplate: null, templateLang: 'pt_BR',
};
export const ALLOWED_STEPS = [-7, -5, -3, -1, 0, 1, 3, 5, 7, 15, 30];

export function collectionSettings(raw: unknown): CollectionSettings {
  return { ...COLLECTION_DEFAULTS, ...((raw ?? {}) as Partial<CollectionSettings>) };
}

const DAY = 86400_000;
const brl = (v: any) => `R$ ${Number(D(v).toFixed(2)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Data (AAAA-MM-DD) no fuso informado. */
function localDate(d: Date, tz: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
}
function daysBetween(fromYmd: string, toYmd: string) {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / DAY);
}
const br = (ymd: string) => ymd.split('-').reverse().join('/');

/**
 * Bloqueio de venda a prazo para cliente em atraso (quando a régua tem o limite ligado).
 * Quem tem a permissão de liberar crédito passa por cima, como no limite de crédito.
 */
export async function assertNotOverdue(tx: Tx | PrismaService, tenantId: string, customerId: string, permissions: Set<string>) {
  const s = await tx.companySettings.findUnique({ where: { tenantId }, select: { collection: true } });
  const cfg = collectionSettings(s?.collection);
  if (!cfg.blockOverdueDays || permissions.has('sales.credit.override')) return;
  const limit = new Date(Date.now() - cfg.blockOverdueDays * DAY);
  const late = await tx.accountReceivable.findFirst({ where: { tenantId, customerId, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lt: limit } }, orderBy: { dueDate: 'asc' } });
  if (late) {
    throw new Forbidden(`Cliente com título vencido há mais de ${cfg.blockOverdueDays} dia(s) (${late.description}, venc. ${late.dueDate.toLocaleDateString('pt-BR', { timeZone: 'UTC' })}). Venda a prazo bloqueada até regularizar — requer autorização.`, 'CUSTOMER_OVERDUE');
  }
}

type Rec = { id: string; tenantId: string; description: string; dueDate: Date; amount: any; receivedAmount: any; customerId: string | null; customer: { id: string; name: string; email: string | null; whatsapp: string | null; phone: string | null } | null };

@Injectable()
export class CollectionService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Cobrança');
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly whatsapp: WhatsappService,
    private readonly asaas: AsaasService,
    private readonly reports: ReportsService,
    private readonly plans: PlanService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.COLLECTION_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.runScheduled().catch((e) => this.log.error(`Rotina falhou: ${e?.message}`)), 15 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async runScheduled() {
    const [{ locked }] = await this.prisma.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(424245) AS locked`;
    if (!locked) return;
    try { await this.runDue(); } finally { await this.prisma.$queryRaw`SELECT pg_advisory_unlock(424245)`; }
  }

  // ---------- Configuração ----------

  async get(tenantId: string) {
    const s = await this.prisma.companySettings.findUnique({ where: { tenantId }, select: { collection: true, collectionState: true } });
    const [available, asaas, wa] = await Promise.all([
      this.plans.hasFeature(tenantId, 'integrations'),
      this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: 'asaas' } }, select: { enabled: true } }),
      this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: 'whatsapp' } }, select: { enabled: true } }),
    ]);
    return {
      ...collectionSettings(s?.collection), available, asaasConnected: !!asaas?.enabled, whatsappConnected: !!wa?.enabled,
      lastRunOn: (s?.collectionState as any)?.lastRunOn ?? null, allowedSteps: ALLOWED_STEPS,
    };
  }

  async save(ctx: RequestContext, body: CollectionSettings) {
    if (body.enabled && !(await this.plans.hasFeature(ctx.tenantId, 'integrations'))) {
      throw new BusinessError('PLAN_FEATURE', 'A régua de cobrança faz parte dos planos Pro e Business. Veja em Configurações › Assinatura.');
    }
    if (body.enabled && !body.whatsapp && !body.email) throw new BusinessError('COLLECTION_CHANNEL', 'Escolha pelo menos um canal: WhatsApp ou e-mail.');
    const steps = [...new Set(body.steps)].sort((a, b) => a - b);
    await this.prisma.companySettings.update({ where: { tenantId: ctx.tenantId }, data: { collection: { ...body, steps } as any } });
    await this.audit.log(ctx, 'collection.update', 'company_settings', ctx.tenantId, { ...body, steps });
    return this.get(ctx.tenantId);
  }

  async notices(tenantId: string) {
    const rows = await this.prisma.collectionNotice.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 100 });
    const recs = await this.prisma.accountReceivable.findMany({ where: { tenantId, id: { in: [...new Set(rows.map((r) => r.receivableId))] } }, select: { id: true, description: true, dueDate: true, customer: { select: { name: true } } } });
    const byId = new Map(recs.map((r) => [r.id, r]));
    return rows.map((r) => ({
      id: r.id, createdAt: r.createdAt, step: r.step, channel: r.channel, status: r.status, destination: r.destination, error: r.error,
      receivable: byId.get(r.receivableId) ? { id: r.receivableId, description: byId.get(r.receivableId)!.description, dueDate: byId.get(r.receivableId)!.dueDate, customer: byId.get(r.receivableId)!.customer?.name ?? null } : null,
    }));
  }

  // ---------- Mensagens ----------

  private async company(tenantId: string) {
    const c = await this.prisma.company.findUnique({ where: { tenantId } });
    return { name: c?.tradeName || c?.legalName || 'sua distribuidora', email: c?.email ?? null, phone: c?.phone ?? null };
  }

  /** Texto do aviso conforme a distância do vencimento. */
  message(r: Rec, company: { name: string; phone: string | null }, daysFromDue: number, dueYmd: string, link?: { url?: string | null; line?: string | null; pix?: string | null } | null) {
    const open = D(r.amount).minus(r.receivedAmount);
    const first = (r.customer?.name ?? 'cliente').split(' ')[0];
    const when = daysFromDue < 0 ? `vence em ${-daysFromDue} dia(s), em ${br(dueYmd)}` : daysFromDue === 0 ? `vence hoje (${br(dueYmd)})` : `está em aberto desde ${br(dueYmd)} (${daysFromDue} dia(s) de atraso)`;
    const lines = [
      `Olá, ${first}! Aqui é da ${company.name}.`,
      `${daysFromDue > 0 ? 'Identificamos que' : 'Lembrete:'} "${r.description}", no valor de ${brl(open)}, ${when}.`,
    ];
    if (link?.url) lines.push(`Pague por Pix ou boleto: ${link.url}`);
    lines.push(daysFromDue > 0 ? 'Se já pagou, por favor desconsidere esta mensagem.' : 'Qualquer dúvida, é só responder.');
    if (company.phone) lines.push(`Contato: ${company.phone}`);
    return {
      text: lines.join('\n'),
      subject: daysFromDue > 0 ? `Pagamento em aberto — ${company.name}` : `Lembrete de vencimento — ${company.name}`,
      emailBody: [...lines.slice(0, 2), ...(link?.url ? [`Fatura (Pix e boleto): ${link.url}`] : []), ...(link?.line ? [`Linha digitável: ${link.line}`] : []), ...(link?.pix ? ['', 'Pix copia e cola:', link.pix] : []), '', ...lines.slice(link?.url ? 3 : 2)].join('\n'),
      params: [first, r.description.slice(0, 120), brl(open), br(dueYmd), link?.url ?? 'combine com a loja'],
    };
  }

  /** Link de pagamento do título: reaproveita a cobrança pendente do Asaas ou cria uma. Falha não impede o aviso. */
  private async chargeLink(tenantId: string, receivableId: string, userId: string | null) {
    try {
      const ctx = { tenantId, userId, ip: 'cobranca', permissions: new Set<string>() } as any;
      const b = await this.asaas.createBoleto(ctx, receivableId);
      return { url: b.invoiceUrl ?? b.boletoUrl ?? null, line: b.boletoLine ?? null, pix: b.pixPayload ?? null };
    } catch (e: any) {
      this.log.warn(`Cobrança sem link (título ${receivableId.slice(0, 6)}…): ${e?.response?.message ?? e?.message}`);
      return null;
    }
  }

  private async sendChannel(tenantId: string, r: Rec, channel: 'whatsapp' | 'email', cfg: CollectionSettings, msg: ReturnType<CollectionService['message']>, replyTo: string | null, userId: string | null) {
    if (channel === 'whatsapp') {
      const phone = r.customer?.whatsapp || r.customer?.phone;
      if (!phone) return { status: 'SKIPPED', destination: null, error: 'Cliente sem celular/WhatsApp cadastrado' };
      try {
        await this.whatsapp.sendNotice({ tenantId, userId: userId ?? '' }, phone, msg.text, cfg.whatsappTemplate ? { name: cfg.whatsappTemplate, lang: cfg.templateLang || 'pt_BR', params: msg.params } : null, r.customerId);
        return { status: 'SENT', destination: phone, error: null };
      } catch (e: any) {
        return { status: 'FAILED', destination: phone, error: String(e?.response?.message ?? e?.message ?? 'falha').slice(0, 300) };
      }
    }
    const email = r.customer?.email;
    if (!email) return { status: 'SKIPPED', destination: null, error: 'Cliente sem e-mail cadastrado' };
    try {
      await this.mail.sendOrThrow(email, msg.subject, msg.emailBody, undefined, { replyTo });
      return { status: 'SENT', destination: email, error: null };
    } catch (e: any) {
      return { status: 'FAILED', destination: email, error: String(e?.message ?? 'falha').slice(0, 300) };
    }
  }

  /** Canais em uso: ligados na régua e disponíveis (WhatsApp precisa estar conectado). */
  private async channels(tenantId: string, cfg: CollectionSettings) {
    const out: ('whatsapp' | 'email')[] = [];
    if (cfg.whatsapp && (await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: 'whatsapp' } } }))?.enabled) out.push('whatsapp');
    if (cfg.email) out.push('email');
    return out;
  }

  /** Grava o aviso; o índice único (título, passo, canal) impede repetir o mesmo aviso. */
  private async record(tenantId: string, r: Rec, step: number | null, channel: string, res: { status: string; destination: string | null; error: string | null }, userId: string | null) {
    try {
      await this.prisma.collectionNotice.create({ data: { tenantId, receivableId: r.id, customerId: r.customerId, step, channel, status: res.status, destination: res.destination, error: res.error, createdById: userId } });
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e;
    }
  }

  // ---------- Rotina ----------

  /** Passo da régua que vale hoje para um título (com tolerância até o próximo passo, se a rotina ficou um dia sem rodar). */
  stepFor(steps: number[], daysFromDue: number) {
    const sorted = [...steps].sort((a, b) => a - b);
    for (let i = sorted.length - 1; i >= 0; i--) {
      const s = sorted[i];
      const next = sorted[i + 1] ?? s + 3;
      if (daysFromDue >= s && daysFromDue < Math.min(next, s + 3)) return s;
    }
    return null;
  }

  /** Avisos de uma empresa para hoje. */
  async runTenant(tenantId: string, cfg: CollectionSettings, now = new Date()) {
    const tz = await this.reports.tzOf(tenantId);
    const today = localDate(now, tz);
    const channels = await this.channels(tenantId, cfg);
    if (!channels.length || !cfg.steps.length) return { sent: 0 };
    const minStep = Math.min(...cfg.steps);
    const maxStep = Math.max(...cfg.steps);
    const recs: Rec[] = await this.prisma.accountReceivable.findMany({
      where: { tenantId, status: { in: ['OPEN', 'PARTIAL'] }, customerId: { not: null }, dueDate: { gte: new Date(now.getTime() - (maxStep + 4) * DAY), lte: new Date(now.getTime() + (-minStep + 2) * DAY) } },
      include: { customer: { select: { id: true, name: true, email: true, whatsapp: true, phone: true } } },
      orderBy: { dueDate: 'asc' },
      take: 2000,
    });
    const company = await this.company(tenantId);
    let sent = 0;
    for (const r of recs) {
      if (D(r.amount).minus(r.receivedAmount).lte(0)) continue;
      const dueYmd = localDate(r.dueDate, tz);
      const days = daysBetween(dueYmd, today);
      const step = this.stepFor(cfg.steps, days);
      if (step === null) continue;
      const done = await this.prisma.collectionNotice.findMany({ where: { receivableId: r.id, step }, select: { channel: true } });
      const pending = channels.filter((c) => !done.some((d) => d.channel === c));
      if (!pending.length) continue;
      const link = cfg.attachCharge ? await this.chargeLink(tenantId, r.id, null) : null;
      const msg = this.message(r, company, days, dueYmd, link);
      for (const ch of pending) {
        const res = await this.sendChannel(tenantId, r, ch, cfg, msg, company.email, null);
        await this.record(tenantId, r, step, ch, res, null);
        if (res.status === 'SENT') sent++;
      }
    }
    return { sent };
  }

  /** Empresas cuja hora chegou e que ainda não rodaram hoje. */
  async runDue(now = new Date()) {
    const all = await this.prisma.companySettings.findMany({ select: { tenantId: true, collection: true, collectionState: true } });
    let sent = 0;
    for (const s of all) {
      const cfg = collectionSettings(s.collection);
      if (!cfg.enabled) continue;
      const tenant = await this.prisma.tenant.findUnique({ where: { id: s.tenantId }, select: { status: true } });
      if (tenant?.status !== 'ACTIVE' || !(await this.plans.hasFeature(s.tenantId, 'integrations'))) continue;
      const tz = await this.reports.tzOf(s.tenantId);
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]));
      const today = localDate(now, tz);
      if (Number(parts.hour) < cfg.hour || (s.collectionState as any)?.lastRunOn === today) continue;
      try {
        const r = await tenantContext.run({ tenantId: s.tenantId }, async () => await this.runTenant(s.tenantId, cfg, now));
        sent += r.sent;
        await this.prisma.companySettings.update({ where: { tenantId: s.tenantId }, data: { collectionState: { ...((s.collectionState as any) ?? {}), lastRunOn: today, lastSent: r.sent } } });
      } catch (e: any) {
        this.log.error(`Régua da empresa ${s.tenantId}: ${e?.message}`);
      }
    }
    return { sent };
  }

  /** Envio manual a partir do título (mesmos canais da régua). */
  async sendNow(ctx: RequestContext, receivableId: string) {
    const cfg = collectionSettings((await this.prisma.companySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { collection: true } }))?.collection);
    const r: Rec | null = await this.prisma.accountReceivable.findFirst({ where: { id: receivableId, tenantId: ctx.tenantId }, include: { customer: { select: { id: true, name: true, email: true, whatsapp: true, phone: true } } } });
    if (!r) throw new NotFound('Conta a receber');
    if (!['OPEN', 'PARTIAL'].includes((r as any).status)) throw new BusinessError('TITLE_CLOSED', 'Título já quitado ou cancelado');
    if (!r.customer) throw new BusinessError('CUSTOMER_REQUIRED', 'Vincule um cliente ao título para enviar a cobrança.');
    const channels = await this.channels(ctx.tenantId, { ...cfg, whatsapp: cfg.whatsapp, email: cfg.email || !cfg.whatsapp });
    const tz = await this.reports.tzOf(ctx.tenantId);
    const dueYmd = localDate(r.dueDate, tz);
    const days = daysBetween(dueYmd, localDate(new Date(), tz));
    const company = await this.company(ctx.tenantId);
    const link = cfg.attachCharge ? await this.chargeLink(ctx.tenantId, r.id, ctx.userId) : null;
    const msg = this.message(r, company, days, dueYmd, link);
    const results = [];
    for (const ch of channels) {
      const res = await this.sendChannel(ctx.tenantId, r, ch, cfg, msg, company.email, ctx.userId);
      await this.record(ctx.tenantId, r, null, ch, res, ctx.userId);
      results.push({ channel: ch, ...res });
    }
    await this.audit.log(ctx, 'collection.send', 'account_receivable', r.id, { channels: results.map((x) => `${x.channel}:${x.status}`) });
    return { results, preview: msg.text };
  }

  /** Prévia da mensagem com um título real em aberto (ou um exemplo). */
  async preview(tenantId: string) {
    const tz = await this.reports.tzOf(tenantId);
    const r: Rec | null = await this.prisma.accountReceivable.findFirst({ where: { tenantId, status: { in: ['OPEN', 'PARTIAL'] }, customerId: { not: null } }, include: { customer: { select: { id: true, name: true, email: true, whatsapp: true, phone: true } } }, orderBy: { dueDate: 'asc' } });
    const sample: Rec = r ?? { id: 'exemplo', tenantId, description: 'Venda #123 — parcela 1/1', dueDate: new Date(Date.now() + 3 * DAY), amount: '250.00', receivedAmount: '0', customerId: null, customer: { id: 'x', name: 'Bar do João', email: null, whatsapp: null, phone: null } };
    const company = await this.company(tenantId);
    // Datas coerentes com o exemplo: vence daqui a 3 dias / venceu há 3 dias.
    const ahead = localDate(new Date(Date.now() + 3 * DAY), tz);
    const behind = localDate(new Date(Date.now() - 3 * DAY), tz);
    return {
      before: this.message(sample, company, -3, ahead, { url: 'https://www.asaas.com/i/exemplo' }).text,
      after: this.message(sample, company, 3, behind, { url: 'https://www.asaas.com/i/exemplo' }).text,
    };
  }
}

const settingsSchema = z.object({
  enabled: z.boolean(),
  hour: z.number().int().min(6).max(20),
  steps: z.array(z.number().int().refine((v) => ALLOWED_STEPS.includes(v), 'Dia inválido')).max(8),
  whatsapp: z.boolean(),
  email: z.boolean(),
  attachCharge: z.boolean(),
  blockOverdueDays: z.number().int().min(1).max(180).nullable(),
  whatsappTemplate: z.string().trim().max(512).regex(/^[a-z0-9_]*$/, 'Nome do modelo: letras minúsculas, números e _').nullable().transform((v) => v || null),
  templateLang: z.string().trim().max(10).default('pt_BR'),
});

@ApiTags('Cobrança')
@Controller('collection')
export class CollectionController {
  constructor(private readonly collection: CollectionService) {}

  @Get()
  @Perms('finance.view')
  get(@Ctx() ctx: RequestContext) {
    return this.collection.get(ctx.tenantId);
  }

  @Put()
  @Perms('settings.manage')
  @ZBody(settingsSchema)
  save(@Ctx() ctx: RequestContext, @Body() body: CollectionSettings) {
    return this.collection.save(ctx, body);
  }

  @Get('notices')
  @Perms('finance.view')
  notices(@Ctx() ctx: RequestContext) {
    return this.collection.notices(ctx.tenantId);
  }

  @Get('preview')
  @Perms('finance.view')
  preview(@Ctx() ctx: RequestContext) {
    return this.collection.preview(ctx.tenantId);
  }

  @Post('receivables/:id/send')
  @HttpCode(200)
  @Perms('finance.manage')
  @Feature('integrations')
  send(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.collection.sendNow(ctx, id);
  }
}
