import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Feature, Perms, RequestContext } from '../../common/context';
import { PlanService } from '../tenancy/plan.service';
import { BusinessError, NotFound } from '../../common/errors';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../auth/totp';
import { FocusCompaniesService, ManagedConfig } from './focus-companies';
import { buildFocusPayload, FiscalRules, FocusClient, FocusEnv, focusMessage, FocusResult, mapFocusStatus, missingRules } from './focus';

/**
 * Contrato do provedor fiscal especializado (emissão NF-e/NFC-e). Regras tributárias NÃO são
 * calculadas aqui: devem vir de componente validado/provedor homologado, configurado com o contador.
 */
export interface FiscalProvider {
  readonly name: string;
  readonly isTest: boolean;
  issue(doc: { type: 'NFE' | 'NFCE'; saleId: string; environment: string; items: { ncm: string | null }[] }): Promise<{ status: 'AUTHORIZED' | 'REJECTED' | 'PENDING'; message: string; protocol?: string; accessKey?: string }>;
  cancel(doc: { accessKey: string | null; reason: string }): Promise<{ status: 'CANCELLED' | 'REJECTED'; message: string }>;
}

/** Adaptador de TESTE: simula respostas. Nunca utilizável em produção. */
export class TestFiscalProvider implements FiscalProvider {
  readonly name = 'test';
  readonly isTest = true;
  async issue(doc: { items: { ncm: string | null }[] }) {
    if (doc.items.some((i) => !i.ncm)) return { status: 'REJECTED' as const, message: '[SIMULAÇÃO] Rejeição: item sem NCM informado' };
    return { status: 'AUTHORIZED' as const, message: '[SIMULAÇÃO] Documento de teste — SEM VALOR FISCAL', protocol: `TESTE-${Date.now()}`, accessKey: null as any };
  }
  async cancel() {
    return { status: 'CANCELLED' as const, message: '[SIMULAÇÃO] Cancelamento de teste' };
  }
}

const FOCUS = 'focusnfe';
const code = (re: RegExp, msg: string) => z.string().trim().regex(re, msg).optional().or(z.literal('').transform(() => undefined));
const rulesSchema = z.object({
  naturezaOperacao: z.string().trim().min(3).max(60).optional().or(z.literal('').transform(() => undefined)),
  cfopNfce: code(/^\d{4}$/, 'CFOP tem 4 dígitos'),
  cfopNfe: code(/^\d{4}$/, 'CFOP tem 4 dígitos'),
  icmsOrigem: code(/^[0-8]$/, 'Origem: 0 a 8'),
  icmsSituacaoTributaria: code(/^\d{2,3}$/, 'CST (2 dígitos) ou CSOSN (3 dígitos)'),
  pisSituacaoTributaria: code(/^\d{2}$/, 'CST do PIS tem 2 dígitos'),
  cofinsSituacaoTributaria: code(/^\d{2}$/, 'CST da COFINS tem 2 dígitos'),
});
const settingsSchema = z.object({
  environment: z.enum(['HOMOLOGACAO', 'PRODUCAO']).optional(),
  taxRegime: z.enum(['SIMPLES', 'PRESUMIDO', 'REAL']).nullish(),
  nfeSeries: z.number().int().min(1).max(999).optional(),
  nfceSeries: z.number().int().min(1).max(999).optional(),
  rules: rulesSchema.optional(),
});
const focusSchema = z.object({ environment: z.enum(['SANDBOX', 'PRODUCTION']), token: z.string().trim().min(10).max(200) });
const companySchema = z.object({
  stateRegistration: z.string().trim().max(20).optional(),
  municipalRegistration: z.string().trim().max(20).optional(),
  regimeTributario: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  habilitaNfe: z.boolean(),
  habilitaNfce: z.boolean(),
  cscHomologacao: z.string().trim().max(60).optional(),
  idTokenHomologacao: z.string().trim().regex(/^\d{1,6}$/, 'ID do token: até 6 dígitos').optional().or(z.literal('').transform(() => undefined)),
  cscProducao: z.string().trim().max(60).optional(),
  idTokenProducao: z.string().trim().regex(/^\d{1,6}$/, 'ID do token: até 6 dígitos').optional().or(z.literal('').transform(() => undefined)),
  /** Arquivo .pfx/.p12 em base64 — repassado à Focus, nunca gravado. */
  certificateBase64: z.string().max(4_000_000).regex(/^[A-Za-z0-9+/=\s]+$/, 'Arquivo inválido').optional(),
  certificatePassword: z.string().max(200).optional(),
  environment: z.enum(['SANDBOX', 'PRODUCTION']),
});
const envSchema = z.object({ environment: z.enum(['SANDBOX', 'PRODUCTION']) });
const issueSchema = z.object({ saleId: z.string(), type: z.enum(['NFE', 'NFCE']) });
const cancelSchema = z.object({ reason: z.string().min(15, 'Justificativa deve ter ao menos 15 caracteres').max(255) });

@ApiTags('Fiscal')
@Controller('fiscal')
export class FiscalController {
  /** Fallback quando a empresa não conectou um provedor real (somente homologação/desenvolvimento). */
  private readonly provider: FiscalProvider;
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly companies: FocusCompaniesService, private readonly plans: PlanService) {
    const name = process.env.FISCAL_PROVIDER ?? 'test';
    if (name !== 'test') throw new Error(`Provedor fiscal "${name}" não implementado (ver docs/integracoes.md)`);
    this.provider = new TestFiscalProvider();
  }

  private async focusFor(tenantId: string) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId, provider: FOCUS } } });
    if (!i || !i.enabled) return null;
    return { integration: i, client: new FocusClient(i.environment as FocusEnv, decryptSecret(i.apiKeyEnc)) };
  }

  private assertTestUsable(environment: string) {
    if (environment === 'PRODUCAO' || process.env.NODE_ENV === 'production') {
      throw new BusinessError('FISCAL_TEST_PROVIDER', 'Conecte a Focus NFe da empresa (Configurações › Fiscal) para emitir documentos. O adaptador de teste não emite em produção.');
    }
  }

  @Get('settings')
  @Perms('fiscal.manage')
  async settings(@Ctx() ctx: RequestContext) {
    const s = await this.prisma.fiscalSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const focus = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: ctx.tenantId, provider: FOCUS } } });
    const rules = (s?.rules ?? {}) as FiscalRules;
    const cfg = focus?.config as ManagedConfig | null;
    const company = await this.prisma.company.findUnique({ where: { tenantId: ctx.tenantId }, select: { stateRegistration: true } });
    return {
      ...s, rules,
      provider: focus?.enabled ? FOCUS : this.provider.name,
      providerIsTest: !focus?.enabled,
      focus: focus ? {
        connected: focus.enabled, enabled: focus.enabled, environment: focus.environment, lastCheckAt: focus.lastCheckAt, lastError: focus.lastError,
        managed: !!cfg?.managed, companyId: cfg?.companyId ?? null, certificadoValidoAte: cfg?.certificadoValidoAte ?? null,
        habilitaNfe: cfg?.habilitaNfe ?? null, habilitaNfce: cfg?.habilitaNfce ?? null,
        tokens: cfg?.managed ? { homologacao: !!cfg.tokenHomologacaoEnc, producao: !!cfg.tokenProducaoEnc } : null,
      } : { connected: false },
      autoRegistration: (await this.companies.platformStatus()).configured,
      companyStateRegistration: company?.stateRegistration ?? null,
      missing: { NFCE: missingRules(rules, 'NFCE'), NFE: missingRules(rules, 'NFE') },
      requirements: ['CNPJ e inscrição estadual da empresa', 'Certificado digital A1 cadastrado na Focus NFe', 'CSC/ID Token da NFC-e cadastrados na Focus (por ambiente)', 'Parametrização tributária (CFOP, origem, CST/CSOSN) definida pelo contador', 'Testes em homologação antes de ativar a produção'],
    };
  }

  @Put('settings')
  @Perms('fiscal.manage')
  @ZBody(settingsSchema)
  async update(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) {
    const { rules, ...rest } = body;
    const r = await this.prisma.fiscalSettings.update({ where: { tenantId: ctx.tenantId }, data: { ...rest, ...(rules ? { rules: rules as any } : {}) } });
    await this.audit.log(ctx, 'fiscal.settings', 'fiscal_settings', r.id, body);
    return r;
  }

  /** Conecta o token da EMPRESA na Focus NFe (um por ambiente; fica cifrado). */
  @Put('focus')
  @Perms('fiscal.manage')
  @Feature('integrations')
  @ZBody(focusSchema)
  async connectFocus(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof focusSchema>) {
    await new FocusClient(body.environment, body.token).check();
    const data = { environment: body.environment, apiKeyEnc: encryptSecret(body.token), enabled: true, lastCheckAt: new Date(), lastError: null };
    await this.prisma.tenantIntegration.upsert({
      where: { tenantId_provider: { tenantId: ctx.tenantId, provider: FOCUS } },
      update: data,
      create: { ...data, tenantId: ctx.tenantId, provider: FOCUS, webhookId: randomBytes(16).toString('hex'), createdById: ctx.userId },
    });
    await this.prisma.fiscalSettings.update({ where: { tenantId: ctx.tenantId }, data: { provider: FOCUS, environment: body.environment === 'PRODUCTION' ? 'PRODUCAO' : 'HOMOLOGACAO' } });
    await this.audit.log(ctx, 'integration.connect', 'tenant_integration', FOCUS, { provider: FOCUS, environment: body.environment });
    return this.settings(ctx);
  }

  /** Cadastro automático da empresa na Focus (conta da plataforma), com envio do certificado A1. */
  @Post('focus/company')
  @Perms('fiscal.manage')
  @Feature('integrations')
  @HttpCode(200)
  @ZBody(companySchema)
  async provisionCompany(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof companySchema>) {
    const r = await this.companies.provision(ctx, body as any);
    return { ...r, settings: await this.settings(ctx) };
  }

  /** Simulação: a Focus valida o cadastro (dados e certificado) sem gravar nada. */
  @Post('focus/company/simulate')
  @Perms('fiscal.manage')
  @Feature('integrations')
  @HttpCode(200)
  @ZBody(companySchema)
  simulateCompany(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof companySchema>) {
    return this.companies.simulate(ctx, body as any);
  }

  @Patch('focus/environment')
  @Perms('fiscal.manage')
  @Feature('integrations')
  @ZBody(envSchema)
  async switchEnvironment(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof envSchema>) {
    await this.companies.switchEnvironment(ctx, body.environment);
    return this.settings(ctx);
  }

  @Delete('focus')
  @Perms('fiscal.manage')
  async disconnectFocus(@Ctx() ctx: RequestContext) {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: ctx.tenantId, provider: FOCUS } } });
    // Empresa cadastrada pela plataforma: só desativa (a empresa continua na Focus; religar não duplica o cadastro).
    if ((i?.config as ManagedConfig | null)?.managed) await this.prisma.tenantIntegration.update({ where: { id: i!.id }, data: { enabled: false } });
    else await this.prisma.tenantIntegration.deleteMany({ where: { tenantId: ctx.tenantId, provider: FOCUS } });
    await this.prisma.fiscalSettings.update({ where: { tenantId: ctx.tenantId }, data: { provider: 'test', environment: 'HOMOLOGACAO' } });
    await this.audit.log(ctx, 'integration.disconnect', 'tenant_integration', FOCUS, { provider: FOCUS });
    return this.settings(ctx);
  }

  @Get('documents')
  @Perms('fiscal.manage')
  documents(@Ctx() ctx: RequestContext, @Query('saleId') saleId?: string) {
    return this.prisma.fiscalDocument.findMany({ where: { tenantId: ctx.tenantId, ...(saleId ? { saleId } : {}) }, include: { events: { orderBy: { createdAt: 'asc' } } }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  @Post('documents')
  @Perms('fiscal.manage')
  @ZBody(issueSchema)
  async issue(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof issueSchema>) {
    const settings = await this.prisma.fiscalSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
    const sale = await this.prisma.sale.findFirst({ where: { id: body.saleId, tenantId: ctx.tenantId }, include: { items: true, payments: true, customer: true } });
    if (!sale) throw new NotFound('Venda');
    if (sale.status !== 'COMPLETED') throw new BusinessError('SALE_NOT_COMPLETED', 'Venda não concluída');
    const products = await this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: sale.items.map((i) => i.productId) } }, select: { id: true, ncm: true, cest: true, sku: true, fiscalData: true } });
    const focus = await this.focusFor(ctx.tenantId);
    if (!focus) return this.issueTest(ctx, settings.environment, sale.id, body.type, products);
    await this.plans.assertFeature(ctx.tenantId, 'integrations');

    const environment = focus.integration.environment === 'PRODUCTION' ? 'PRODUCAO' : 'HOMOLOGACAO';
    const isTest = environment !== 'PRODUCAO'; // homologação não tem valor fiscal
    const company = await this.prisma.company.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
    const payload = buildFocusPayload({
      type: body.type, rules: (settings.rules ?? {}) as FiscalRules, company, sale, customer: sale.customer,
      products: new Map(products.map((p) => [p.id, p])),
    });
    const existing = await this.prisma.fiscalDocument.findFirst({ where: { tenantId: ctx.tenantId, saleId: sale.id, type: body.type, environment, provider: FOCUS, status: { in: ['AUTHORIZED', 'PENDING'] } } });
    if (existing?.status === 'AUTHORIZED') throw new BusinessError('FISCAL_ALREADY_AUTHORIZED', 'Esta venda já tem documento autorizado neste ambiente');
    // Reenvio usa a MESMA referência: a Focus não duplica a nota.
    const doc = existing ?? await this.prisma.fiscalDocument.create({ data: { tenantId: ctx.tenantId, saleId: sale.id, type: body.type, environment, isTest, provider: FOCUS, status: 'PENDING' } });
    const ref = doc.providerRef ?? doc.id;
    let res: { status: number; data: FocusResult };
    try {
      res = await focus.client.issue(body.type, ref, payload);
    } catch (e: any) {
      if (e instanceof BusinessError) throw e;
      await this.event(ctx.tenantId, doc.id, 'ISSUE', 'COMMUNICATION_ERROR', 'Sem resposta da Focus NFe');
      await this.prisma.fiscalDocument.update({ where: { id: doc.id }, data: { providerRef: ref } });
      throw new BusinessError('FISCAL_COMMUNICATION', 'Falha de comunicação com a Focus NFe. O documento permanece pendente; tente novamente ou consulte o status.');
    }
    const updated = await this.applyFocusResult(ctx, doc.id, ref, focus.client, res.data, 'ISSUE');
    await this.audit.log(ctx, 'fiscal.issue', 'fiscal_document', doc.id, { saleId: sale.id, type: body.type, status: updated.status, environment });
    return updated;
  }

  private async issueTest(ctx: RequestContext, environment: string, saleId: string, type: 'NFE' | 'NFCE', products: { ncm: string | null }[]) {
    this.assertTestUsable(environment);
    const doc = await this.prisma.fiscalDocument.create({ data: { tenantId: ctx.tenantId, saleId, type, environment, isTest: true, provider: this.provider.name, status: 'PENDING' } });
    let result;
    try {
      result = await this.provider.issue({ type, saleId, environment, items: products });
    } catch (e: any) {
      await this.event(ctx.tenantId, doc.id, 'ISSUE', 'COMMUNICATION_ERROR', String(e?.message ?? e));
      throw new BusinessError('FISCAL_COMMUNICATION', 'Falha de comunicação com o provedor fiscal. O documento permanece pendente para nova tentativa.');
    }
    await this.event(ctx.tenantId, doc.id, 'ISSUE', result.status, result.message);
    const updated = await this.prisma.fiscalDocument.update({ where: { id: doc.id }, data: { status: result.status, protocol: result.protocol, accessKey: result.accessKey, lastMessage: result.message } });
    // Documento de teste NUNCA marca a venda como fiscalmente autorizada.
    await this.audit.log(ctx, 'fiscal.issue', 'fiscal_document', doc.id, { saleId, status: result.status, test: true });
    return updated;
  }

  private event(tenantId: string, fiscalDocumentId: string, type: string, status: string, message: string, payload?: unknown) {
    return this.prisma.fiscalDocumentEvent.create({ data: { tenantId, fiscalDocumentId, type, status, message: message.slice(0, 2000), payload: payload as any } });
  }

  private async applyFocusResult(ctx: RequestContext, docId: string, ref: string, client: FocusClient, r: FocusResult, eventType: string) {
    const status = mapFocusStatus(r);
    const message = focusMessage(r);
    await this.event(ctx.tenantId, docId, eventType, status, message, r);
    const doc = await this.prisma.fiscalDocument.update({
      where: { id: docId },
      data: {
        status, providerRef: ref, lastMessage: message,
        ...(r.chave_nfe ? { accessKey: r.chave_nfe.replace(/^NF[Ce]e?/i, '') } : {}),
        ...(r.numero ? { number: Number(r.numero) } : {}),
        ...(r.serie ? { series: Number(r.serie) } : {}),
        ...(r.protocolo ? { protocol: String(r.protocolo) } : {}),
        ...(r.caminho_xml_nota_fiscal ? { xmlUrl: client.fileUrl(r.caminho_xml_nota_fiscal) } : {}),
        ...(r.caminho_danfe ? { danfeUrl: client.fileUrl(r.caminho_danfe) } : {}),
      },
    });
    // Só documento de PRODUÇÃO muda a situação fiscal da venda.
    if (!doc.isTest && doc.saleId && status !== 'PENDING') await this.prisma.sale.update({ where: { id: doc.saleId }, data: { fiscalStatus: status } });
    return doc;
  }

  /** Consulta a situação na Focus (NF-e é assíncrona; também útil após falha de comunicação). */
  @Post('documents/:id/refresh')
  @Perms('fiscal.manage')
  @HttpCode(200)
  async refresh(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const doc = await this.prisma.fiscalDocument.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!doc) throw new NotFound('Documento fiscal');
    if (doc.provider !== FOCUS) return doc;
    const focus = await this.focusFor(ctx.tenantId);
    if (!focus) throw new BusinessError('FOCUS_NOT_CONNECTED', 'Conecte a Focus NFe para consultar o documento');
    const res = await focus.client.get(doc.type as 'NFE' | 'NFCE', doc.providerRef ?? doc.id).catch((e) => { if (e instanceof BusinessError) throw e; throw new BusinessError('FISCAL_COMMUNICATION', 'Falha de comunicação com a Focus NFe'); });
    if (res.status === 404) return doc; // nunca chegou à Focus: pode reenviar
    return this.applyFocusResult(ctx, doc.id, doc.providerRef ?? doc.id, focus.client, res.data, 'QUERY');
  }

  @Post('documents/:id/cancel')
  @Perms('fiscal.manage')
  @ZBody(cancelSchema)
  async cancel(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof cancelSchema>) {
    const doc = await this.prisma.fiscalDocument.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!doc) throw new NotFound('Documento fiscal');
    if (doc.status !== 'AUTHORIZED') throw new BusinessError('INVALID_STATE', 'Somente documentos autorizados podem ser cancelados');
    let r: { status: 'CANCELLED' | 'REJECTED'; message: string };
    if (doc.provider === FOCUS) {
      const focus = await this.focusFor(ctx.tenantId);
      if (!focus) throw new BusinessError('FOCUS_NOT_CONNECTED', 'Conecte a Focus NFe para cancelar o documento');
      const res = await focus.client.cancel(doc.type as 'NFE' | 'NFCE', doc.providerRef ?? doc.id, body.reason).catch((e) => { if (e instanceof BusinessError) throw e; throw new BusinessError('FISCAL_COMMUNICATION', 'Falha de comunicação com a Focus NFe'); });
      r = { status: res.data?.status === 'cancelado' ? 'CANCELLED' : 'REJECTED', message: focusMessage(res.data ?? {} as FocusResult) };
    } else {
      r = await this.provider.cancel({ accessKey: doc.accessKey, reason: body.reason });
    }
    await this.event(ctx.tenantId, id, 'CANCEL', r.status, r.message);
    if (r.status === 'CANCELLED') {
      await this.prisma.fiscalDocument.update({ where: { id }, data: { status: 'CANCELLED', lastMessage: r.message } });
      if (!doc.isTest && doc.saleId) await this.prisma.sale.update({ where: { id: doc.saleId }, data: { fiscalStatus: 'CANCELLED' } });
    }
    await this.audit.log(ctx, 'fiscal.cancel', 'fiscal_document', id, body);
    return r;
  }
}
