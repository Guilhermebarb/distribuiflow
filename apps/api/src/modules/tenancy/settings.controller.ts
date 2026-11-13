import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { AllowSuspended, Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError } from '../../common/errors';
import { ZBody, zNonNegDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { BUSINESS_MODULES, modulesOf } from '@distribuiflow/shared';

const modulesSchema = z.object({ counter: z.boolean(), delivery: z.boolean(), wholesale: z.boolean(), field: z.boolean() })
  .refine((m) => m.counter || m.delivery || m.wholesale || m.field, 'Escolha pelo menos um jeito de vender');

const companySchema = z.object({
  legalName: z.string().min(2).max(150),
  tradeName: z.string().max(150).nullish(),
  document: z.string().max(20).nullish(),
  stateRegistration: z.string().max(30).nullish(),
  email: z.string().email().nullish(),
  phone: z.string().max(20).nullish(),
  street: z.string().max(150).nullish(),
  number: z.string().max(20).nullish(),
  district: z.string().max(80).nullish(),
  city: z.string().max(80).nullish(),
  state: z.string().length(2).nullish(),
  zipCode: z.string().max(10).nullish(),
  segment: z.string().max(60).nullish(),
  timezone: z.string().max(60).optional(),
});
const settingsSchema = z.object({
  maxDiscountPercent: zNonNegDecimal.optional(),
  allowNegativeStock: z.boolean().optional(),
  pixManualAllowed: z.boolean().optional(),
  requireMfaForAdmins: z.boolean().optional(),
  orderLinkEnabled: z.boolean().optional(),
  orderLinkDeliveryFee: zNonNegDecimal.optional(),
  orderLinkMinValue: zNonNegDecimal.optional(),
  orderLinkWhatsapp: z.string().max(20).nullish(),
  orderLinkMessage: z.string().max(300).nullish(),
  receiptFooter: z.string().max(300).nullish(),
  pdvShortcuts: z.record(z.string(), z.string()).optional(),
});

@ApiTags('Configurações')
@Controller('settings')
export class SettingsController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get()
  async get(@Ctx() ctx: RequestContext) {
    const [company, settings, warehouses, registers, accounts, methods, categories] = await Promise.all([
      this.prisma.company.findUnique({ where: { tenantId: ctx.tenantId } }),
      this.prisma.companySettings.findUnique({ where: { tenantId: ctx.tenantId } }),
      this.prisma.warehouse.findMany({ where: { tenantId: ctx.tenantId, active: true } }),
      this.prisma.cashRegister.findMany({ where: { tenantId: ctx.tenantId, active: true } }),
      this.prisma.financialAccount.findMany({ where: { tenantId: ctx.tenantId, active: true }, select: { id: true, name: true, type: true } }),
      this.prisma.paymentMethod.findMany({ where: { tenantId: ctx.tenantId, active: true } }),
      this.prisma.financialCategory.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { name: 'asc' } }),
    ]);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: ctx.tenantId }, select: { slug: true } });
    return { storeSlug: tenant?.slug, company, settings, warehouses, registers, accounts, paymentMethods: methods, financialCategories: categories };
  }

  /** Módulos do negócio: o que a empresa usa (adapta menu e atalhos; desligar só esconde). */
  @Get('modules')
  async modules(@Ctx() ctx: RequestContext) {
    const s = await this.prisma.companySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { modules: true } });
    return { modules: modulesOf(s?.modules), catalog: BUSINESS_MODULES, chosen: !!s?.modules };
  }

  @Put('modules')
  @Perms('settings.manage')
  @ZBody(modulesSchema)
  async saveModules(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof modulesSchema>) {
    await this.prisma.companySettings.update({ where: { tenantId: ctx.tenantId }, data: { modules: body as any } });
    await this.audit.log(ctx, 'settings.modules', 'company_settings', ctx.tenantId, body);
    return this.modules(ctx);
  }

  @Put('company')
  @Perms('settings.manage')
  @AllowSuspended() // empresa suspensa por falta de CNPJ precisa conseguir informá-lo
  @ZBody(companySchema)
  async company(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof companySchema>) {
    const r = await this.prisma.company.update({ where: { tenantId: ctx.tenantId }, data: body });
    await this.audit.log(ctx, 'company.update', 'company', r.id, body);
    return r;
  }

  @Put()
  @Perms('settings.manage')
  @ZBody(settingsSchema)
  async settings(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) {
    if (body.allowNegativeStock !== undefined && !ctx.permissions.has('stock.negative')) {
      body.allowNegativeStock = undefined;
    }
    if (body.requireMfaForAdmins === true) {
      // Evita que o próprio administrador fique preso fora: só ativa quem já usa 2FA.
      const me = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { mfaEnabled: true } });
      if (!me.mfaEnabled) throw new BusinessError('MFA_SELF_FIRST', 'Ative a verificação em duas etapas na sua conta antes de exigi-la dos administradores');
    }
    const r = await this.prisma.companySettings.update({ where: { tenantId: ctx.tenantId }, data: body });
    await this.audit.log(ctx, 'settings.update', 'company_settings', r.id, body);
    return r;
  }

  @Get('audit')
  @Perms('audit.view')
  async auditLog(@Ctx() ctx: RequestContext, @Query('page') page = '1', @Query('entity') entity?: string) {
    const take = 50;
    const skip = (Math.max(1, Number(page) || 1) - 1) * take;
    const where = { tenantId: ctx.tenantId, ...(entity ? { entity } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip }),
      this.prisma.auditLog.count({ where }),
    ]);
    const userIds = [...new Set(items.map((i) => i.userId).filter(Boolean))] as string[];
    const users = await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
    const names = new Map(users.map((u) => [u.id, u.name]));
    return { items: items.map((i) => ({ ...i, userName: i.userId ? names.get(i.userId) : null })), total, page: Number(page), pageSize: take };
  }
}
