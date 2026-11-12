import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Ctx, Perms, Public, RequestContext } from '../../common/context';
import { BusinessError, Forbidden } from '../../common/errors';
import { ZBody, zPositiveDecimal } from '../../common/zod';
import { PaymentsService } from './payments.service';
import { SandboxPixProvider } from './pix.provider';

const chargeSchema = z.object({ amount: zPositiveDecimal });

@ApiTags('Pagamentos')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('pix/charges')
  @Perms('sales.create')
  @ZBody(chargeSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof chargeSchema>) {
    return this.payments.createPixCharge(ctx, body.amount);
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
    if (process.env.NODE_ENV === 'production') throw new Forbidden('Simulação indisponível em produção');
    if (!(this.payments.pix instanceof SandboxPixProvider)) throw new BusinessError('NOT_SANDBOX', 'Disponível apenas no provedor sandbox');
    const charge = await this.payments.getCharge(ctx, id);
    const raw = Buffer.from(JSON.stringify({ eventId: `evt_${randomBytes(8).toString('hex')}`, type: 'charge.paid', chargeId: charge.providerChargeId, amount: charge.amount.toString(), endToEndId: `E2E${randomBytes(6).toString('hex')}` }));
    return this.payments.handleWebhook('sandbox', raw, this.payments.pix.sign(raw));
  }

  @Get('pix/reconciliation')
  @Perms('finance.view')
  reconciliation(@Ctx() ctx: RequestContext) {
    return this.payments.reconciliation(ctx);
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
}
