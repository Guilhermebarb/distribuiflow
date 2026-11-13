import { Body, Controller, Get, HttpCode, Injectable, Logger, OnModuleDestroy, OnModuleInit, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import JSZip from 'jszip';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, Public, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService, tenantContext } from '../../prisma/prisma.service';
import { MailService } from '../auth/mail.service';
import { decryptSecret } from '../auth/totp';
import { ReportsService } from '../reports/reports.service';
import { FocusClient, FocusEnv } from './focus';

/**
 * Arquivos do mês para o contador: um .zip com os XMLs das notas emitidas (NF-e/NFC-e autorizadas e
 * canceladas) e recebidas (NF-e de fornecedores importadas), mais uma planilha com vendas por dia, formas de
 * pagamento e a relação das notas. Download direto, envio por e-mail (link com validade) e envio automático
 * todo mês no dia escolhido.
 */
export interface AccountingSettings { email: string | null; autoDay: number | null; lastSentMonth?: string | null }
const DEFAULTS: AccountingSettings = { email: null, autoDay: null, lastSentMonth: null };
const DAY = 86400_000;
const METHOD: Record<string, string> = { CASH: 'Dinheiro', PIX: 'Pix', DEBIT_CARD: 'Cartão de débito', CREDIT_CARD: 'Cartão de crédito', BANK_TRANSFER: 'Transferência', BOLETO: 'Boleto', STORE_CREDIT: 'A prazo' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Deslocamento (min) do fuso em relação a UTC numa data (ex.: São Paulo = -180). */
function tzOffset(tz: string, d: Date) {
  const v = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = v.match(/GMT([+-]\d{1,2})(?::(\d{2}))?/);
  return m ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] ?? 0) : 0;
}
/** Início e fim (UTC) do mês local AAAA-MM. */
export function monthRange(month: string, tz: string) {
  const [y, m] = month.split('-').map(Number);
  const startUtc = new Date(Date.UTC(y, m - 1, 1));
  const endUtc = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1));
  return { from: new Date(startUtc.getTime() - tzOffset(tz, startUtc) * 60_000), to: new Date(endUtc.getTime() - tzOffset(tz, endUtc) * 60_000) };
}
export function previousMonth(tz: string, now = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).format(now).split('-').map(Number);
  const [y, m] = p[1] === 1 ? [p[0] - 1, 12] : [p[0], p[1] - 1];
  return `${y}-${String(m).padStart(2, '0')}`;
}

@Injectable()
export class AccountingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Contador');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly reports: ReportsService, private readonly mail: MailService, private readonly audit: AuditService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.ACCOUNTING_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.runDue().catch((e) => this.log.error(`Rotina falhou: ${e?.message}`)), 60 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async settings(tenantId: string) {
    const s = await this.prisma.companySettings.findUnique({ where: { tenantId }, select: { accounting: true } });
    return { ...DEFAULTS, ...((s?.accounting ?? {}) as Partial<AccountingSettings>) };
  }

  async saveSettings(ctx: RequestContext, input: { email: string | null; autoDay: number | null }) {
    if (input.autoDay && !input.email) throw new BusinessError('ACCOUNTANT_EMAIL', 'Informe o e-mail do contador para o envio automático.');
    const cur = await this.settings(ctx.tenantId);
    await this.prisma.companySettings.update({ where: { tenantId: ctx.tenantId }, data: { accounting: { ...cur, ...input } as any } });
    await this.audit.log(ctx, 'accounting.settings', 'company_settings', ctx.tenantId, input);
    return this.settings(ctx.tenantId);
  }

  /** XML da nota emitida: o guardado ou baixado agora da Focus (e guardado). */
  private async issuedXml(doc: { id: string; tenantId: string; xmlContent: string | null; xmlUrl: string | null }) {
    if (doc.xmlContent) return doc.xmlContent;
    if (!doc.xmlUrl) return null;
    const i = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: doc.tenantId, provider: 'focusnfe' } } });
    try {
      const headers: Record<string, string> = {};
      if (i) headers.Authorization = `Basic ${Buffer.from(`${decryptSecret(i.apiKeyEnc)}:`).toString('base64')}`;
      const res = await FocusClient.fetchImpl(doc.xmlUrl, { headers, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) return null;
      const xml = await res.text();
      if (!xml.includes('<')) return null;
      await this.prisma.fiscalDocument.update({ where: { id: doc.id }, data: { xmlContent: xml } });
      return xml;
    } catch {
      return null;
    }
  }

  /** Monta o .zip do mês. */
  async build(tenantId: string, month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BusinessError('INVALID_MONTH', 'Mês inválido (use AAAA-MM).');
    const tz = await this.reports.tzOf(tenantId);
    const { from, to } = monthRange(month, tz);
    const company = await this.prisma.company.findUnique({ where: { tenantId } });
    const zip = new JSZip();
    const pending: string[] = [];

    // Notas emitidas (produção; homologação não tem valor fiscal)
    const docs = await this.prisma.fiscalDocument.findMany({ where: { tenantId, isTest: false, status: { in: ['AUTHORIZED', 'CANCELLED'] }, createdAt: { gte: from, lt: to } }, orderBy: { createdAt: 'asc' } });
    const sales = await this.prisma.sale.findMany({ where: { tenantId, id: { in: docs.map((d) => d.saleId).filter(Boolean) as string[] } }, select: { id: true, number: true, total: true } });
    const issuedRows = [];
    for (const d of docs) {
      const xml = await this.issuedXml(d);
      const name = `${d.type === 'NFE' ? 'NFe' : 'NFCe'}${d.accessKey ?? `${d.series ?? 0}-${d.number ?? d.id}`}.xml`;
      if (xml) zip.file(`notas-emitidas/${d.type === 'NFE' ? 'nfe' : 'nfce'}/${d.status === 'CANCELLED' ? 'canceladas/' : ''}${name}`, xml);
      else pending.push(`${d.type} nº ${d.number ?? '?'} (chave ${d.accessKey ?? '—'}): XML indisponível — baixe no painel da Focus NFe`);
      const s = sales.find((x) => x.id === d.saleId);
      issuedRows.push({ tipo: d.type === 'NFE' ? 'NF-e' : 'NFC-e', numero: d.number, serie: d.series, chave: d.accessKey, data: d.createdAt, valor: s ? Number(s.total) : null, venda: s?.number ?? null, situacao: d.status === 'CANCELLED' ? 'Cancelada' : 'Autorizada' });
    }

    // Notas recebidas (NF-e de fornecedores importadas), pela data de emissão
    const imports = await this.prisma.supplierInvoiceImport.findMany({ where: { tenantId } });
    const received = imports.filter((i) => {
      const at = Date.parse((i.parsed as any)?.issuedAt ?? '') || i.createdAt.getTime();
      return at >= from.getTime() && at < to.getTime();
    });
    const receivedRows = [];
    for (const i of received) {
      const p = i.parsed as any;
      if (i.xml) zip.file(`notas-recebidas/NFe${i.accessKey}.xml`, i.xml);
      else pending.push(`NF-e de fornecedor ${p?.number ?? ''} (chave ${i.accessKey}): importada antes do arquivamento do XML — reimporte o arquivo`);
      receivedRows.push({ fornecedor: p?.supplier?.name ?? p?.emitter?.name ?? '', cnpj: p?.supplier?.document ?? p?.emitter?.document ?? '', numero: p?.number ?? '', serie: p?.series ?? '', chave: i.accessKey, data: p?.issuedAt ? new Date(p.issuedAt) : i.createdAt, valor: p?.total != null ? Number(p.total) : null });
    }

    // Planilha
    const wb = new ExcelJS.Workbook();
    wb.creator = 'DistribuiFlow';
    const byDay = await this.reports.salesByDay(tenantId, from, new Date(to.getTime() - 1));
    const sheet = (title: string, cols: { header: string; key: string; width: number; fmt?: string }[], rows: any[]) => {
      const ws = wb.addWorksheet(title);
      ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.fmt ? { numFmt: c.fmt } : {} }));
      ws.getRow(1).font = { bold: true };
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      for (const r of rows) ws.addRow(r);
    };
    const brlFmt = '"R$" #,##0.00';
    sheet('Vendas por dia', [
      { header: 'Dia', key: 'key', width: 12 }, { header: 'Vendas', key: 'count', width: 8 }, { header: 'Bruto', key: 'gross', width: 14, fmt: brlFmt },
      { header: 'Descontos', key: 'discounts', width: 14, fmt: brlFmt }, { header: 'Devoluções', key: 'returns', width: 14, fmt: brlFmt }, { header: 'Líquido', key: 'net', width: 14, fmt: brlFmt },
    ], (byDay.rows as any[]).map((r) => ({ ...r, gross: Number(r.gross), discounts: Number(r.discounts), returns: Number(r.returns), net: Number(r.net) })));
    const completed = await this.reports.completedSales(tenantId, from, new Date(to.getTime() - 1));
    const byMethod = new Map<string, any>();
    for (const s of completed) {
      for (const p of s.payments.filter((x) => x.status === 'CONFIRMED' || x.status === 'REFUNDED')) byMethod.set(p.methodCode, D(byMethod.get(p.methodCode) ?? 0).plus(p.amount));
      if (D(s.creditTotal).gt(0)) byMethod.set('STORE_CREDIT', D(byMethod.get('STORE_CREDIT') ?? 0).plus(s.creditTotal));
    }
    sheet('Formas de pagamento', [{ header: 'Forma', key: 'm', width: 24 }, { header: 'Total', key: 'v', width: 16, fmt: brlFmt }], [...byMethod].map(([m, v]) => ({ m: METHOD[m] ?? m, v: Number(money(v)) })));
    sheet('Notas emitidas', [
      { header: 'Tipo', key: 'tipo', width: 8 }, { header: 'Número', key: 'numero', width: 10 }, { header: 'Série', key: 'serie', width: 6 }, { header: 'Chave de acesso', key: 'chave', width: 48 },
      { header: 'Data', key: 'data', width: 18, fmt: 'dd/mm/yyyy hh:mm' }, { header: 'Valor', key: 'valor', width: 14, fmt: brlFmt }, { header: 'Venda', key: 'venda', width: 8 }, { header: 'Situação', key: 'situacao', width: 12 },
    ], issuedRows);
    sheet('Notas recebidas', [
      { header: 'Fornecedor', key: 'fornecedor', width: 34 }, { header: 'CNPJ', key: 'cnpj', width: 18 }, { header: 'Número', key: 'numero', width: 10 }, { header: 'Série', key: 'serie', width: 6 },
      { header: 'Chave de acesso', key: 'chave', width: 48 }, { header: 'Emissão', key: 'data', width: 18, fmt: 'dd/mm/yyyy' }, { header: 'Valor', key: 'valor', width: 14, fmt: brlFmt },
    ], receivedRows);
    zip.file(`relatorio-${month}.xlsx`, Buffer.from(await wb.xlsx.writeBuffer()));

    const total = money(sum(completed.map((s) => D(s.total).minus(s.returnedTotal))));
    const label = month.split('-').reverse().join('/');
    zip.file('LEIA-ME.txt', [
      `Arquivos de ${label} — ${company?.legalName ?? ''}${company?.document ? ` (CNPJ ${company.document})` : ''}`,
      `Gerado pelo DistribuiFlow em ${new Date().toLocaleString('pt-BR', { timeZone: tz })}.`,
      '',
      `Vendas no mês: ${completed.length} · total líquido R$ ${total.toFixed(2).replace('.', ',')}`,
      `Notas emitidas: ${issuedRows.filter((r) => r.situacao === 'Autorizada').length} autorizada(s), ${issuedRows.filter((r) => r.situacao === 'Cancelada').length} cancelada(s)`,
      `Notas recebidas: ${receivedRows.length}`,
      '',
      'Pastas: notas-emitidas (nfe, nfce, canceladas) · notas-recebidas · relatório em planilha.',
      ...(pending.length ? ['', 'PENDÊNCIAS (XML não incluído):', ...pending.map((p) => `- ${p}`)] : []),
    ].join('\r\n'));
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return { buffer, filename: `contador-${(company?.tradeName || company?.legalName || 'empresa').normalize('NFD').replace(/[^\w]+/g, '-').toLowerCase()}-${month}.zip`, summary: { sales: completed.length, total, issued: issuedRows.length, received: receivedRows.length, pending: pending.length } };
  }

  /** Envia ao contador um link de download válido por 30 dias. */
  async send(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>, month: string, email?: string | null) {
    const cfg = await this.settings(ctx.tenantId);
    const to = (email || cfg.email || '').trim().toLowerCase();
    if (!to) throw new BusinessError('ACCOUNTANT_EMAIL', 'Informe o e-mail do contador.');
    const { summary } = await this.build(ctx.tenantId, month); // valida e já arquiva os XMLs
    const token = randomBytes(24).toString('base64url');
    await this.prisma.accountingExport.create({ data: { tenantId: ctx.tenantId, month, tokenHash: sha(token), sentTo: to, expiresAt: new Date(Date.now() + 30 * DAY), createdById: ctx.userId || null } });
    const company = await this.prisma.company.findUnique({ where: { tenantId: ctx.tenantId } });
    const name = company?.tradeName || company?.legalName || 'sua cliente';
    const url = `${(process.env.APP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/accounting/download/${token}`;
    const label = month.split('-').reverse().join('/');
    await this.mail.sendOrThrow(to, `Arquivos de ${label} — ${name}`, [
      'Olá!',
      '',
      `Seguem os arquivos fiscais de ${label} de ${company?.legalName ?? name}${company?.document ? ` (CNPJ ${company.document})` : ''}:`,
      `• ${summary.issued} nota(s) emitida(s) e ${summary.received} nota(s) recebida(s) em XML`,
      '• Planilha com vendas por dia, formas de pagamento e relação das notas',
      '',
      `Baixar (link válido por 30 dias): ${url}`,
      ...(summary.pending ? ['', `Atenção: ${summary.pending} XML(s) não puderam ser incluídos — a lista está no arquivo LEIA-ME.txt.`] : []),
      '',
      `Enviado pelo DistribuiFlow a pedido de ${name}.`,
    ].join('\n'), undefined, { replyTo: company?.email ?? null });
    await this.audit.log(ctx as any, 'accounting.send', 'accounting_export', month, { to, ...summary, total: summary.total.toString() });
    return { sentTo: to, ...summary };
  }

  async download(token: string) {
    const e = await this.prisma.accountingExport.findUnique({ where: { tokenHash: sha(token) } });
    if (!e || e.expiresAt < new Date()) throw new NotFound('Link (expirado ou inválido)');
    await this.prisma.accountingExport.update({ where: { id: e.id }, data: { downloads: { increment: 1 } } });
    return tenantContext.run({ tenantId: e.tenantId }, async () => await this.build(e.tenantId, e.month));
  }

  async history(tenantId: string) {
    return this.prisma.accountingExport.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 24, select: { id: true, month: true, sentTo: true, createdAt: true, expiresAt: true, downloads: true } });
  }

  /** Envio automático: no dia escolhido, manda o mês anterior (uma vez). */
  async runDue(now = new Date()) {
    const all = await this.prisma.companySettings.findMany({ select: { tenantId: true, accounting: true } });
    let sent = 0;
    for (const s of all) {
      const cfg = { ...DEFAULTS, ...((s.accounting ?? {}) as Partial<AccountingSettings>) };
      if (!cfg.autoDay || !cfg.email) continue;
      const tenant = await this.prisma.tenant.findUnique({ where: { id: s.tenantId }, select: { status: true } });
      if (tenant?.status !== 'ACTIVE') continue;
      const tz = await this.reports.tzOf(s.tenantId);
      const day = Number(new Intl.DateTimeFormat('en-CA', { timeZone: tz, day: '2-digit' }).format(now));
      const month = previousMonth(tz, now);
      if (day < cfg.autoDay || cfg.lastSentMonth === month) continue;
      try {
        await tenantContext.run({ tenantId: s.tenantId }, async () => {
          await this.send({ tenantId: s.tenantId, userId: '', ip: 'rotina' }, month, cfg.email);
          await this.prisma.companySettings.update({ where: { tenantId: s.tenantId }, data: { accounting: { ...cfg, lastSentMonth: month } as any } });
        });
        sent++;
      } catch (e: any) {
        this.log.error(`Envio ao contador (empresa ${s.tenantId}): ${e?.response?.message ?? e?.message}`);
      }
    }
    return { sent };
  }
}

const settingsSchema = z.object({ email: z.string().trim().toLowerCase().email('E-mail inválido').nullable(), autoDay: z.number().int().min(1).max(28).nullable() });
const sendSchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), email: z.string().trim().email().nullish() });

@ApiTags('Contador')
@Controller('accounting')
export class AccountingController {
  constructor(private readonly accounting: AccountingService) {}

  @Get('settings')
  @Perms('finance.view')
  async get(@Ctx() ctx: RequestContext) {
    return { ...(await this.accounting.settings(ctx.tenantId)), history: await this.accounting.history(ctx.tenantId) };
  }

  @Put('settings')
  @Perms('settings.manage')
  @ZBody(settingsSchema)
  save(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) {
    return this.accounting.saveSettings(ctx, body);
  }

  /** Download direto do .zip do mês. */
  @Get('export')
  @Perms('finance.view')
  async export(@Ctx() ctx: RequestContext, @Query('month') month: string, @Res() res: Response) {
    const { buffer, filename } = await this.accounting.build(ctx.tenantId, month);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }

  @Post('send')
  @HttpCode(200)
  @Perms('finance.view')
  @ZBody(sendSchema)
  send(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof sendSchema>) {
    return this.accounting.send(ctx, body.month, body.email);
  }

  /** Link enviado ao contador (público, com token de 30 dias). */
  @Public()
  @SkipThrottle({ default: false })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('download/:token')
  async download(@Param('token') token: string, @Res() res: Response) {
    const { buffer, filename } = await this.accounting.download(token);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }
}
