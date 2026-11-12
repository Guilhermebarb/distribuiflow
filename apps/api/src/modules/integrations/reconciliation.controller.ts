import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, Feature, Perms, RequestContext } from '../../common/context';
import { ZBody } from '../../common/zod';
import { ReconciliationService } from './reconciliation.service';

const importSchema = z.object({ accountId: z.string(), fileName: z.string().min(1).max(200), content: z.string().min(20).max(5_000_000) });
const matchSchema = z.object({ bankMovementId: z.string() });
const ignoreSchema = z.object({ reason: z.string().min(3).max(300) });
const registerSchema = z.object({ categoryId: z.string(), description: z.string().max(200).optional(), partnerId: z.string().optional() });

@ApiTags('Integrações — conciliação bancária (OFX)')
@Controller('finance/reconciliation')
export class ReconciliationController {
  constructor(private readonly rec: ReconciliationService) {}

  @Post('import')
  @Feature('integrations')
  @Perms('finance.manage')
  @ZBody(importSchema)
  import(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof importSchema>) {
    return this.rec.import(ctx, body);
  }

  @Get('summary')
  @Perms('finance.view')
  summary(@Ctx() ctx: RequestContext, @Query('accountId') accountId: string) {
    return this.rec.summary(ctx, accountId);
  }

  @Get('lines')
  @Perms('finance.view')
  lines(@Ctx() ctx: RequestContext, @Query('accountId') accountId: string, @Query('status') status?: string) {
    return this.rec.lines(ctx, accountId, status);
  }

  @Get('lines/:id/suggestions')
  @Perms('finance.view')
  suggestions(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.rec.suggestions(ctx, id);
  }

  @Post('lines/:id/match')
  @Feature('integrations')
  @HttpCode(200)
  @Perms('finance.manage')
  @ZBody(matchSchema)
  match(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof matchSchema>) {
    return this.rec.match(ctx, id, body.bankMovementId);
  }

  @Post('lines/:id/unmatch')
  @Feature('integrations')
  @HttpCode(200)
  @Perms('finance.manage')
  unmatch(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.rec.unmatch(ctx, id);
  }

  @Post('lines/:id/ignore')
  @Feature('integrations')
  @HttpCode(200)
  @Perms('finance.manage')
  @ZBody(ignoreSchema)
  ignore(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof ignoreSchema>) {
    return this.rec.ignore(ctx, id, body.reason);
  }

  @Post('lines/:id/register')
  @Feature('integrations')
  @HttpCode(200)
  @Perms('finance.manage')
  @ZBody(registerSchema)
  register(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof registerSchema>) {
    return this.rec.register(ctx, id, body);
  }
}
