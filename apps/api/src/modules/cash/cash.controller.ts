import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { Forbidden } from '../../common/errors';
import { ZBody, zDecimal, zNonNegDecimal, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { CashService } from './cash.service';

const openSchema = z.object({ cashRegisterId: z.string(), openingAmount: zNonNegDecimal, notes: z.string().max(300).optional() });
const movementSchema = z.object({ type: z.enum(['WITHDRAWAL', 'SUPPLY']), amount: zPositiveDecimal, reason: z.string().min(3).max(300), accountId: z.string().optional(), idempotencyKey: z.string().max(80).optional() });
const closeSchema = z.object({ countedCash: zNonNegDecimal, notes: z.string().max(500).optional() });
const correctionSchema = z.object({ amount: zDecimal.refine((v) => Number(v) !== 0), reason: z.string().min(5).max(300) });

@ApiTags('Frente de caixa')
@Controller('cash')
export class CashController {
  constructor(private readonly cash: CashService, private readonly prisma: PrismaService) {}

  @Get('registers')
  @Perms('cash.operate')
  registers(@Ctx() ctx: RequestContext) {
    return this.prisma.cashRegister.findMany({
      where: { tenantId: ctx.tenantId, active: true },
      include: { sessions: { where: { status: 'OPEN' }, select: { id: true, openedById: true, openedAt: true } } },
    });
  }

  @Get('current')
  @Perms('cash.operate')
  async current(@Ctx() ctx: RequestContext) {
    const s = await this.cash.current(ctx);
    return s ? { session: s, summary: await this.cash.summary(this.prisma, ctx.tenantId, s.id) } : { session: null };
  }

  @Post('sessions')
  @Perms('cash.operate')
  @ZBody(openSchema)
  open(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof openSchema>) {
    return this.cash.open(ctx, body);
  }

  @Get('sessions')
  @Perms('cash.operate')
  async sessions(@Ctx() ctx: RequestContext, @Query('status') status?: string) {
    const rows = await this.prisma.cashSession.findMany({
      where: { tenantId: ctx.tenantId, ...(ctx.permissions.has('cash.view_all') ? {} : { openedById: ctx.userId }), ...(status ? { status: status as any } : {}) },
      include: { register: { select: { name: true } }, closing: true },
      orderBy: { openedAt: 'desc' },
      take: 100,
    });
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.openedById, r.closedById]).filter(Boolean))] as string[] } }, select: { id: true, name: true } });
    const um = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((r) => ({ ...r, openedByName: um.get(r.openedById), closedByName: r.closedById ? um.get(r.closedById) : null }));
  }

  @Get('sessions/:id')
  @Perms('cash.operate')
  async session(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const sm = await this.cash.summary(this.prisma, ctx.tenantId, id);
    if (sm.session.openedById !== ctx.userId && !ctx.permissions.has('cash.view_all')) throw new Forbidden('Sessão de outro operador');
    return sm;
  }

  @Post('sessions/:id/movements')
  @Perms('cash.manage')
  @ZBody(movementSchema)
  movement(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof movementSchema>) {
    return this.cash.movement(ctx, id, body);
  }

  @Post('sessions/:id/close')
  @Perms('cash.operate')
  @ZBody(closeSchema)
  close(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof closeSchema>) {
    return this.cash.close(ctx, id, body);
  }

  @Post('sessions/:id/review')
  @Perms('cash.review')
  review(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.cash.review(ctx, id);
  }

  @Post('sessions/:id/correction')
  @Perms('cash.review')
  @ZBody(correctionSchema)
  correction(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof correctionSchema>) {
    return this.cash.correction(ctx, id, body);
  }
}
