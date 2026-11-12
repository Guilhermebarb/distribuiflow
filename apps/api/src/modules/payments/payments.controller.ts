import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Ctx, Feature, Perms, Public, RequestContext } from '../../common/context';
import { BusinessError, Forbidden } from '../../common/errors';
import { ZBody, zPositiveDecimal } from '../../common/zod';
import { PaymentsService } from './payments.service';
import { SandboxPixProvider } from './pix.provider';
import { AsaasService } from './asaas.service';

const chargeSchema = z.object({ amount: zPositiveDecimal, customerId: z.string().max(64).nullish() });
const asaasConnectSchema = z.object({ environment: z.enum(['SANDBOX', 'PRODUCTION']), apiKey: z.string().min(20).max(300) });
const enabledSchema = z.object({ enabled: z.boolean() });

@ApiTags('Pagamentos')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('pix/charges')
  @Perms('sales.create')
  @ZBody(chargeSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof chargeSchema>) {
    return this.payments.createPixCharge(ctx, body.amount, body.customerId);
  }

  @Get('pix/charges/:id')
  @Perms('sales.create')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.payments.getCharge(ctx, id);
  }

  /** Somente sandbox e fora de produção: simula o PSP enviando um webhook assinado. */
  @Post('pix/charges/:id/simulate-payment')
  @Perms('sales.create')
  @HttpCode(200)
  async simulate(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const c = await this.payments.getCharge(ctx, id);
    // Conta Asaas em SANDBOX: confirma lá e a baixa chega pelo webhook real (sem dinheiro real, inclusive no servidor).
    if (c.provider === 'asaas') return this.payments.asaas.sandboxConfirm(ctx, id);
    if (process.env.NODE_ENV === 'production') throw new Forbidden('Simulação indisponível em produção');
    if (!(this.payments.pix instanceof SandboxPixProvider)) throw new BusinessError('NOT_SANDBOX', 'Disponível apenas no provedor sandbox');
    const charge = await this.payments.getCharge(ctx, id);
    const raw = Buffer.from(JSON.stringify({ eventId: `evt_${randomBytes(8).toString('hex')}`, type: 'charge.paid', chargeId: charge.providerChargeId, amount: charge.amount.toString(), endToEndId: `E2E${randomBytes(6).toString('hex')}` }));
    return this.payments.handleWebhook('sandbox', raw, this.payments.pix.sign(raw));
  }

  /** Boleto (com Pix) para um título a receber, pela conta Asaas da empresa. */
  @Post('receivables/:id/boleto')
  @Perms('finance.manage')
  @Feature('integrations')
  boleto(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.payments.asaas.createBoleto(ctx, id);
  }

  @Get('receivables/:id/charges')
  @Perms('finance.view')
  receivableCharges(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.payments.asaas.listForReceivable(ctx, id);
  }

  @Post('charges/:id/cancel')
  @Perms('finance.manage')
  @HttpCode(200)
  cancelCharge(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.payments.asaas.cancelCharge(ctx, id);
  }

  @Post('charges/:id/sandbox-confirm')
  @Perms('finance.manage')
  @HttpCode(200)
  sandboxConfirm(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.payments.asaas.sandboxConfirm(ctx, id);
  }

  @Get('pix/reconciliation')
  @Perms('finance.view')
  reconciliation(@Ctx() ctx: RequestContext) {
    return this.payments.reconciliation(ctx);
  }
}

/** Conta Asaas da empresa (cada distribuidora usa a própria conta e recebe direto nela). */
@ApiTags('Integrações')
@Controller('integrations/asaas')
export class AsaasIntegrationController {
  constructor(private readonly asaas: AsaasService) {}

  @Get()
  @Perms('settings.manage')
  status(@Ctx() ctx: RequestContext) {
    return this.asaas.status(ctx, true);
  }

  @Put()
  @Perms('settings.manage')
  @Feature('integrations')
  @ZBody(asaasConnectSchema)
  connect(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof asaasConnectSchema>) {
    return this.asaas.connect(ctx, body);
  }

  @Patch()
  @Perms('settings.manage')
  @ZBody(enabledSchema)
  setEnabled(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof enabledSchema>) {
    return this.asaas.setEnabled(ctx, body.enabled);
  }

  @Delete()
  @Perms('settings.manage')
  disconnect(@Ctx() ctx: RequestContext) {
    return this.asaas.disconnect(ctx);
  }
}

@ApiTags('Webhooks')
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly payments: PaymentsService) {}

  @Public()
  @SkipThrottle()
  @Post('pix/:provider')
  @HttpCode(200)
  pix(@Param('provider') provider: string, @Req() req: Request & { rawBody?: Buffer }, @Headers('x-signature') signature?: string) {
    if (!req.rawBody) throw new BusinessError('RAW_BODY', 'Corpo bruto indisponível');
    return this.payments.handleWebhook(provider, req.rawBody, signature);
  }

  /** Webhook do Asaas de UMA empresa: autenticado pelo cabeçalho asaas-access-token. */
  @Public()
  @SkipThrottle()
  @Post('asaas/:webhookId')
  @HttpCode(200)
  asaas(@Param('webhookId') webhookId: string, @Req() req: Request & { rawBody?: Buffer }, @Headers('asaas-access-token') token?: string) {
    if (!req.rawBody) throw new BusinessError('RAW_BODY', 'Corpo bruto indisponível');
    return this.payments.handleAsaasWebhook(webhookId, token, req.rawBody);
  }
}
