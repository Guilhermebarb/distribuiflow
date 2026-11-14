import { Body, Controller, Get, HttpCode, Injectable, Logger, OnModuleDestroy, OnModuleInit, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { onlyDigits } from '../../common/br';
import { Ctx, Feature, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { money } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService, tenantContext } from '../../prisma/prisma.service';
import { decryptSecret } from '../auth/totp';
import { FocusClient, FocusEnv } from '../fiscal/focus';
import { FOCUS } from '../fiscal/focus-companies';
import { PlanService } from '../tenancy/plan.service';
import { analyzeNfe, storeNfeImport } from './nfe';

/**
 * Notas de compra automáticas (manifestação do destinatário, via Focus NFe).
 *  - De hora em hora: lista as NF-e emitidas contra o CNPJ (só as novas, pela "versão"), guarda o resumo.
 *  - Ciência automática (configurável): sem ela a SEFAZ não libera o XML completo.
 *  - XML completo disponível → baixa, associa os itens e deixa pronta para "Dar entrada".
 *  - Entrada feita → confirma a operação na SEFAZ. "Desconhecer"/"Não realizada" registram o evento e saem da lista.
 */
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;
interface InboxState { autoCiencia?: boolean; lastVersion?: string | null; lastSyncAt?: string | null; lastError?: string | null }
const PER_RUN = 20;

@Injectable()
export class ReceivedInvoicesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('NotasRecebidas');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly plans: PlanService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.INBOX_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.runDue().catch((e) => this.log.error(`Rotina falhou: ${e?.message}`)), 60 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async state(tenantId: string): Promise<InboxState> {
    const s = await this.prisma.companySettings.findUnique({ where: { tenantId }, select: { purchaseInbox: true } });
    return { autoCiencia: true, ...((s?.purchaseInbox ?? {}) as InboxState) };
  }
  private async saveState(tenantId: string, patch: InboxState) {
    const cur = await this.state(tenantId);
    await this.prisma.companySettings.update({ where: { tenantId }, data: { purchaseInbox: { ...cur, ...patch } as any } });
  }

  private async client(tenantId: string) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: FOCUS } } });
    if (!i?.enabled) return null;
    return new FocusClient(i.environment as FocusEnv, decryptSecret(i.apiKeyEnc));
  }

  async overview(tenantId: string) {
    const [st, connected, rows] = await Promise.all([
      this.state(tenantId),
      this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: FOCUS } } }).then((i) => !!i?.enabled),
      this.prisma.receivedInvoice.findMany({ where: { tenantId }, orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }], take: 200 }),
    ]);
    const imports = await this.prisma.supplierInvoiceImport.findMany({ where: { tenantId, accessKey: { in: rows.map((r) => r.accessKey) } }, select: { accessKey: true, purchaseOrderId: true } });
    return {
      connected, autoCiencia: st.autoCiencia !== false, lastSyncAt: st.lastSyncAt ?? null, lastError: st.lastError ?? null,
      invoices: rows.map((r) => ({ ...r, version: undefined, purchaseOrderId: imports.find((x) => x.accessKey === r.accessKey)?.purchaseOrderId ?? null })),
    };
  }

  async saveSettings(ctx: Ctx, input: { autoCiencia: boolean }) {
    await this.saveState(ctx.tenantId, { autoCiencia: input.autoCiencia });
    await this.audit.log(ctx as any, 'inbox.settings', 'company_settings', ctx.tenantId, input);
    return this.overview(ctx.tenantId);
  }

  /** Consulta a Focus/SEFAZ e processa (resumos, ciência, XML). Chamado pela rotina e pelo botão "Buscar agora". */
  async sync(tenantId: string) {
    const client = await this.client(tenantId);
    if (!client) return { skipped: 'Focus NFe não conectada' };
    const company = await this.prisma.company.findUnique({ where: { tenantId }, select: { document: true } });
    const cnpj = onlyDigits(company?.document ?? '');
    if (cnpj.length !== 14) return { skipped: 'Empresa sem CNPJ' };
    const st = await this.state(tenantId);
    let version = st.lastVersion ?? null;
    let found = 0;
    try {
      // 1) Resumos novos (a Focus devolve até 100 por consulta; segue pela versão).
      for (let page = 0; page < 10; page++) {
        const r = await client.getRaw(`/nfes_recebidas?cnpj=${cnpj}${version ? `&versao=${encodeURIComponent(version)}` : ''}`);
        if (r.status >= 300) throw new Error(this.focusMessage(r.text) ?? `Focus respondeu ${r.status}`);
        const list: any[] = r.text ? JSON.parse(r.text) : [];
        for (const n of list) await this.upsert(tenantId, n);
        found += list.length;
        const maxVersion = r.headers.get('x-max-version') ?? (list.length ? String(Math.max(...list.map((n) => Number(n.versao) || 0))) : null);
        if (maxVersion && maxVersion !== version) version = maxVersion;
        if (list.length < 100) break;
      }
      // 2) Ciência automática (libera o XML completo).
      if (st.autoCiencia !== false) {
        const pend = await this.prisma.receivedInvoice.findMany({ where: { tenantId, manifestacao: 'nulo', situacao: 'autorizada', status: 'NEW' }, take: PER_RUN });
        for (const n of pend) await this.sendEvent(tenantId, client, n.accessKey, 'ciencia').catch((e) => this.mark(tenantId, n.accessKey, e?.message));
      }
      // 3) XML completo → importa e associa os itens.
      const ready = await this.prisma.receivedInvoice.findMany({ where: { tenantId, complete: true, status: 'NEW', situacao: 'autorizada' }, take: PER_RUN });
      for (const n of ready) await this.importXml(tenantId, client, n.accessKey).catch((e) => this.mark(tenantId, n.accessKey, e?.response?.message ?? e?.message));
      await this.saveState(tenantId, { lastVersion: version, lastSyncAt: new Date().toISOString(), lastError: null });
      return { found };
    } catch (e: any) {
      const msg = e?.response?.message ?? e?.message ?? 'Falha ao consultar as notas recebidas';
      await this.saveState(tenantId, { lastVersion: version, lastSyncAt: new Date().toISOString(), lastError: String(msg).slice(0, 300) });
      throw new BusinessError('INBOX_SYNC', msg === 'FOCUS_UNAVAILABLE' ? 'Sem resposta da Focus NFe. Tente de novo em alguns minutos.' : msg);
    }
  }

  private focusMessage(text: string) {
    try { return JSON.parse(text)?.mensagem as string | undefined; } catch { return undefined; }
  }

  private async mark(tenantId: string, accessKey: string, error?: string) {
    await this.prisma.receivedInvoice.updateMany({ where: { tenantId, accessKey }, data: { lastError: error ? String(error).slice(0, 300) : null } });
  }

  private async upsert(tenantId: string, n: any) {
    const accessKey = String(n.chave_nfe ?? '');
    if (!/^\d{44}$/.test(accessKey)) return;
    const data = {
      emitterDocument: onlyDigits(String(n.documento_emitente ?? '')), emitterName: String(n.nome_emitente ?? '').slice(0, 200),
      total: money(n.valor_total ?? 0), issuedAt: n.data_emissao ? new Date(n.data_emissao) : null,
      situacao: String(n.situacao ?? 'autorizada'), manifestacao: String(n.manifestacao_destinatario ?? 'nulo'),
      complete: n.nfe_completa === true || n.nfe_completa === 'true', version: n.versao != null ? String(n.versao) : null,
    };
    await this.prisma.receivedInvoice.upsert({ where: { tenantId_accessKey: { tenantId, accessKey } }, update: data, create: { tenantId, accessKey, ...data } });
  }

  private async sendEvent(tenantId: string, client: FocusClient, accessKey: string, tipo: 'ciencia' | 'confirmacao' | 'desconhecimento' | 'nao_realizada', justificativa?: string) {
    const r = await client.request<any>('POST', `/nfes_recebidas/${accessKey}/manifesto`, { tipo, ...(justificativa ? { justificativa } : {}) });
    const d = r.data ?? {};
    const ok = (r.status < 300 && d.status !== 'erro') || String(d.status_sefaz) === '573'; // 573 = já registrado
    if (!ok) throw new BusinessError('MANIFEST_FAILED', d.mensagem_sefaz ?? d.mensagem ?? `Focus respondeu ${r.status}`);
    await this.prisma.receivedInvoice.updateMany({ where: { tenantId, accessKey }, data: { manifestacao: tipo, lastError: null } });
  }

  private async importXml(tenantId: string, client: FocusClient, accessKey: string) {
    const r = await client.getRaw(`/nfes_recebidas/${accessKey}.xml`);
    if (r.status >= 300) throw new Error(this.focusMessage(r.text) ?? `XML indisponível (${r.status})`);
    const { parsed, supplier } = await analyzeNfe(this.prisma, tenantId, r.text);
    await storeNfeImport(this.prisma, tenantId, r.text, parsed, supplier?.id ?? null);
    await this.prisma.receivedInvoice.updateMany({ where: { tenantId, accessKey }, data: { status: 'READY', lastError: null } });
  }

  async syncNow(ctx: Ctx) {
    const st = await this.state(ctx.tenantId);
    if (st.lastSyncAt && Date.now() - new Date(st.lastSyncAt).getTime() < 60_000) throw new BusinessError('INBOX_TOO_SOON', 'A busca acabou de ser feita. Aguarde um minuto.');
    const r = await this.sync(ctx.tenantId);
    if ('skipped' in r) throw new BusinessError('INBOX_NOT_READY', `Não foi possível buscar: ${r.skipped}. Conecte a Focus NFe em Configurações › Fiscal.`);
    await this.audit.log(ctx as any, 'inbox.sync', 'company_settings', ctx.tenantId, r);
    return this.overview(ctx.tenantId);
  }

  /** Ações da tela: ciência manual, desconhecer, operação não realizada, ignorar (só aqui). */
  async action(ctx: Ctx, accessKey: string, input: { action: 'ciencia' | 'desconhecimento' | 'nao_realizada' | 'ignorar'; justificativa?: string }) {
    const n = await this.prisma.receivedInvoice.findFirst({ where: { tenantId: ctx.tenantId, accessKey } });
    if (!n) throw new NotFound('Nota recebida');
    if (n.status === 'ENTERED') throw new BusinessError('NFE_ALREADY_ENTERED', 'Esta nota já teve entrada');
    if (input.action === 'ignorar') {
      await this.prisma.receivedInvoice.update({ where: { id: n.id }, data: { status: 'DISMISSED' } });
    } else {
      if (input.action === 'nao_realizada' && (input.justificativa?.trim().length ?? 0) < 15) throw new BusinessError('JUSTIFICATIVA', 'Explique o motivo (mínimo de 15 caracteres)');
      const client = await this.client(ctx.tenantId);
      if (!client) throw new BusinessError('FOCUS_NOT_CONNECTED', 'Conecte a Focus NFe para manifestar a nota');
      await this.sendEvent(ctx.tenantId, client, accessKey, input.action, input.justificativa?.trim());
      if (input.action !== 'ciencia') await this.prisma.receivedInvoice.update({ where: { id: n.id }, data: { status: 'DISMISSED' } });
    }
    await this.audit.log(ctx as any, 'inbox.action', 'received_invoice', accessKey, input);
    return this.overview(ctx.tenantId);
  }

  /** Entrada feita: marca e confirma a operação na SEFAZ (sem travar a entrada se a Focus estiver fora). */
  async onEntered(ctx: Ctx, accessKey: string) {
    const n = await this.prisma.receivedInvoice.findFirst({ where: { tenantId: ctx.tenantId, accessKey } });
    if (!n) return;
    await this.prisma.receivedInvoice.update({ where: { id: n.id }, data: { status: 'ENTERED' } });
    if (n.manifestacao === 'confirmacao') return;
    const client = await this.client(ctx.tenantId);
    if (client) await this.sendEvent(ctx.tenantId, client, accessKey, 'confirmacao').catch((e) => this.mark(ctx.tenantId, accessKey, `Confirmação na SEFAZ pendente: ${e?.message}`));
  }

  async runDue() {
    const integrations = await this.prisma.tenantIntegration.findMany({ where: { provider: FOCUS, enabled: true }, select: { tenantId: true } });
    let ok = 0;
    for (const { tenantId } of integrations) {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
      if (tenant?.status !== 'ACTIVE' || !(await this.plans.hasFeature(tenantId, 'integrations'))) continue;
      try {
        await tenantContext.run({ tenantId }, () => this.sync(tenantId));
        ok++;
      } catch (e: any) {
        this.log.warn(`Empresa ${tenantId}: ${e?.response?.message ?? e?.message}`);
      }
    }
    return { ok };
  }
}

const settingsSchema = z.object({ autoCiencia: z.boolean() });
const actionSchema = z.object({ action: z.enum(['ciencia', 'desconhecimento', 'nao_realizada', 'ignorar']), justificativa: z.string().trim().max(255).optional() });

@ApiTags('Compras')
@Controller('purchase-inbox')
export class ReceivedInvoicesController {
  constructor(private readonly inbox: ReceivedInvoicesService) {}

  @Get()
  @Perms('purchases.view')
  overview(@Ctx() ctx: RequestContext) { return this.inbox.overview(ctx.tenantId); }

  @Put('settings')
  @Perms('purchases.manage')
  @ZBody(settingsSchema)
  settings(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) { return this.inbox.saveSettings(ctx, body); }

  @Post('sync')
  @HttpCode(200)
  @Perms('purchases.manage')
  @Feature('integrations')
  sync(@Ctx() ctx: RequestContext) { return this.inbox.syncNow(ctx); }

  @Post(':accessKey/action')
  @HttpCode(200)
  @Perms('purchases.manage')
  @ZBody(actionSchema)
  action(@Ctx() ctx: RequestContext, @Param('accessKey') accessKey: string, @Body() body: z.infer<typeof actionSchema>) { return this.inbox.action(ctx, accessKey, body); }
}
