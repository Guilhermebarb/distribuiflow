import { Body, Controller, Get, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';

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

const settingsSchema = z.object({
  environment: z.enum(['HOMOLOGACAO', 'PRODUCAO']).optional(),
  taxRegime: z.enum(['SIMPLES', 'PRESUMIDO', 'REAL']).nullish(),
  nfeSeries: z.number().int().min(1).max(999).optional(),
  nfceSeries: z.number().int().min(1).max(999).optional(),
});
const issueSchema = z.object({ saleId: z.string(), type: z.enum(['NFE', 'NFCE']) });
const cancelSchema = z.object({ reason: z.string().min(15, 'Justificativa deve ter ao menos 15 caracteres').max(255) });

@ApiTags('Fiscal')
@Controller('fiscal')
export class FiscalController {
  private readonly provider: FiscalProvider;
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {
    const name = process.env.FISCAL_PROVIDER ?? 'test';
    if (name !== 'test') throw new Error(`Provedor fiscal "${name}" não implementado (ver docs/integracoes.md)`);
    this.provider = new TestFiscalProvider();
  }

  private assertUsable(environment: string) {
    if (this.provider.isTest && (environment === 'PRODUCAO' || process.env.NODE_ENV === 'production')) {
      throw new BusinessError('FISCAL_TEST_PROVIDER', 'O adaptador fiscal de teste não emite documentos em produção. Contrate e configure um provedor fiscal homologado.');
    }
  }

  @Get('settings')
  @Perms('fiscal.manage')
  async settings(@Ctx() ctx: RequestContext) {
    const s = await this.prisma.fiscalSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    return { ...s, provider: this.provider.name, providerIsTest: this.provider.isTest, requirements: ['Certificado digital A1 da empresa', 'Credenciamento na SEFAZ do estado', 'Contrato com provedor fiscal homologado', 'Parametrização tributária (CFOP, CST/CSOSN, alíquotas) validada pelo contador', 'Homologação dos cenários antes da produção'] };
  }

  @Put('settings')
  @Perms('fiscal.manage')
  @ZBody(settingsSchema)
  async update(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) {
    if (body.environment === 'PRODUCAO') this.assertUsable('PRODUCAO');
    const r = await this.prisma.fiscalSettings.update({ where: { tenantId: ctx.tenantId }, data: body });
    await this.audit.log(ctx, 'fiscal.settings', 'fiscal_settings', r.id, body);
    return r;
  }

  @Get('documents')
  @Perms('fiscal.manage')
  documents(@Ctx() ctx: RequestContext) {
    return this.prisma.fiscalDocument.findMany({ where: { tenantId: ctx.tenantId }, include: { events: true }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  @Post('documents')
  @Perms('fiscal.manage')
  @ZBody(issueSchema)
  async issue(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof issueSchema>) {
    const settings = await this.prisma.fiscalSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
    this.assertUsable(settings.environment);
    const sale = await this.prisma.sale.findFirst({ where: { id: body.saleId, tenantId: ctx.tenantId }, include: { items: true } });
    if (!sale) throw new NotFound('Venda');
    if (sale.status !== 'COMPLETED') throw new BusinessError('SALE_NOT_COMPLETED', 'Venda não concluída');
    const products = await this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: sale.items.map((i) => i.productId) } }, select: { ncm: true } });
    const doc = await this.prisma.fiscalDocument.create({ data: { tenantId: ctx.tenantId, saleId: sale.id, type: body.type, environment: settings.environment, isTest: this.provider.isTest, provider: this.provider.name, status: 'PENDING' } });
    let result;
    try {
      result = await this.provider.issue({ type: body.type, saleId: sale.id, environment: settings.environment, items: products });
    } catch (e: any) {
      await this.prisma.fiscalDocumentEvent.create({ data: { tenantId: ctx.tenantId, fiscalDocumentId: doc.id, type: 'ISSUE', status: 'COMMUNICATION_ERROR', message: String(e?.message ?? e) } });
      throw new BusinessError('FISCAL_COMMUNICATION', 'Falha de comunicação com o provedor fiscal. O documento permanece pendente para nova tentativa.');
    }
    await this.prisma.fiscalDocumentEvent.create({ data: { tenantId: ctx.tenantId, fiscalDocumentId: doc.id, type: 'ISSUE', status: result.status, message: result.message } });
    const updated = await this.prisma.fiscalDocument.update({ where: { id: doc.id }, data: { status: result.status, protocol: result.protocol, accessKey: result.accessKey } });
    // Documento de teste NUNCA marca a venda como fiscalmente autorizada.
    if (!this.provider.isTest) await this.prisma.sale.update({ where: { id: sale.id }, data: { fiscalStatus: result.status } });
    await this.audit.log(ctx, 'fiscal.issue', 'fiscal_document', doc.id, { saleId: sale.id, status: result.status, test: this.provider.isTest });
    return updated;
  }

  @Post('documents/:id/cancel')
  @Perms('fiscal.manage')
  @ZBody(cancelSchema)
  async cancel(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof cancelSchema>) {
    const doc = await this.prisma.fiscalDocument.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!doc) throw new NotFound('Documento fiscal');
    if (doc.status !== 'AUTHORIZED') throw new BusinessError('INVALID_STATE', 'Somente documentos autorizados podem ser cancelados');
    const r = await this.provider.cancel({ accessKey: doc.accessKey, reason: body.reason });
    await this.prisma.fiscalDocumentEvent.create({ data: { tenantId: ctx.tenantId, fiscalDocumentId: id, type: 'CANCEL', status: r.status, message: r.message } });
    if (r.status === 'CANCELLED') {
      await this.prisma.fiscalDocument.update({ where: { id }, data: { status: 'CANCELLED' } });
      if (!doc.isTest && doc.saleId) await this.prisma.sale.update({ where: { id: doc.saleId }, data: { fiscalStatus: 'CANCELLED' } });
    }
    await this.audit.log(ctx, 'fiscal.cancel', 'fiscal_document', id, body);
    return r;
  }
}

