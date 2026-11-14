import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { AllowSuspended, Ctx, Perms, PlatformAdmin, Public, RequestContext } from '../../common/context';
import { BusinessError } from '../../common/errors';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { BillingService, FOUNDER_CHARGES, FOUNDER_PCT, YEARLY_MONTHS } from './billing.service';

/** Distribuidora › Configurações › Assinatura. Liberado com a empresa suspensa, para regularizar. */
@ApiTags('Assinatura')
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  @Perms('settings.manage')
  summary(@Ctx() ctx: RequestContext) {
    return this.billing.summary(ctx.tenantId);
  }

  @Get('plans')
  @Perms('settings.manage')
  plans(@Ctx() ctx: RequestContext) {
    return this.billing.plans(ctx.tenantId);
  }

  @Post('plan')
  @Perms('settings.manage')
  @AllowSuspended()
  @HttpCode(200)
  @ZBody(z.object({ planCode: z.string().min(1).max(40) }))
  changePlan(@Ctx() ctx: RequestContext, @Body() body: { planCode: string }) {
    return this.billing.changePlan(ctx, body.planCode);
  }

  /** Mensal ou anual (anual: paga 10 mensalidades e usa 12 meses). */
  @Post('cycle')
  @Perms('settings.manage')
  @AllowSuspended()
  @HttpCode(200)
  @ZBody(z.object({ cycle: z.enum(['MONTHLY', 'YEARLY']) }))
  setCycle(@Ctx() ctx: RequestContext, @Body() body: { cycle: 'MONTHLY' | 'YEARLY' }) {
    return this.billing.setCycle(ctx, body.cycle);
  }

  /** Começa a assinatura agora (antes do fim da avaliação ou para regularizar). */
  @Post('subscribe')
  @Perms('settings.manage')
  @AllowSuspended()
  @HttpCode(200)
  subscribe(@Ctx() ctx: RequestContext) {
    return this.billing.startSubscription(ctx.tenantId, ctx);
  }

  /** Atualiza as faturas consultando o Asaas (ex.: logo após pagar). */
  @Post('sync')
  @Perms('settings.manage')
  @AllowSuspended()
  @HttpCode(200)
  async sync(@Ctx() ctx: RequestContext) {
    await this.billing.syncInvoices(ctx.tenantId);
    return this.billing.summary(ctx.tenantId);
  }
}

const settingsSchema = z.object({ environment: z.enum(['SANDBOX', 'PRODUCTION']), apiKey: z.string().min(20).max(300) });

@ApiTags('Plataforma')
@PlatformAdmin()
@Controller('platform')
export class PlatformBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('settings/asaas')
  status() {
    return this.billing.status();
  }

  @Put('settings/asaas')
  @ZBody(settingsSchema)
  save(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof settingsSchema>) {
    return this.billing.saveSettings(ctx, body.environment, body.apiKey);
  }

  @Delete('settings/asaas')
  remove(@Ctx() ctx: RequestContext) {
    return this.billing.removeSettings(ctx);
  }

  /** Executa agora a rotina diária (fim de avaliação, avisos e suspensões). */
  @Post('billing/run')
  @HttpCode(200)
  run() {
    return this.billing.runDaily();
  }

  @Patch('tenants/:id/billing-exempt')
  @ZBody(z.object({ exempt: z.boolean() }))
  exempt(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: { exempt: boolean }) {
    return this.billing.setExempt(ctx, id, body.exempt);
  }

  @Patch('tenants/:id/founder')
  @ZBody(z.object({ enabled: z.boolean() }))
  founder(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: { enabled: boolean }) {
    return this.billing.setFounder(ctx, id, body.enabled);
  }

  @Post('tenants/:id/subscribe')
  @HttpCode(200)
  subscribe(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.billing.startSubscription(id, ctx);
  }
}

@ApiTags('Webhooks')
@Controller('webhooks')
export class PlatformBillingWebhookController {
  constructor(private readonly billing: BillingService) {}

  @Public()
  @SkipThrottle()
  @Post('asaas-platform/:webhookId')
  @HttpCode(200)
  webhook(@Param('webhookId') webhookId: string, @Req() req: Request & { rawBody?: Buffer }, @Headers('asaas-access-token') token?: string) {
    if (!req.rawBody) throw new BusinessError('RAW_BODY', 'Corpo bruto indisponível');
    return this.billing.handleWebhook(webhookId, token, req.rawBody);
  }
}

/** Site público (distribuiflow.tech): planos ativos com preço e recursos — nada além do que está na vitrine. */
@ApiTags('Assinatura')
@Controller('public')
export class PublicPlansController {
  constructor(private readonly prisma: PrismaService, private readonly billing: BillingService) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('plans')
  async plans() {
    const plans = await this.prisma.plan.findMany({ where: { active: true }, include: { features: { where: { enabled: true } } }, orderBy: { priceMonthly: 'asc' } });
    return {
      trialDays: 14, yearlyMonths: YEARLY_MONTHS,
      founder: { slotsLeft: await this.billing.foundersLeft(), pct: FOUNDER_PCT, charges: FOUNDER_CHARGES },
      plans: plans.map((p) => ({ code: p.code, name: p.name, priceMonthly: p.priceMonthly.toString(), maxUsers: p.maxUsers, features: p.features.map((f) => f.featureKey) })),
    };
  }
}
