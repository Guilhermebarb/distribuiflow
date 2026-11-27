import { Body, Controller, Get, HttpCode, Injectable, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, RequestContext } from '../../common/context';
import { BusinessError } from '../../common/errors';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../auth/mail.service';

/**
 * Pesquisa de satisfação (0 a 10) para o proprietário, depois de 30 dias de uso, no máximo a cada 90 dias.
 *  - 9 ou 10 (promotor): convidamos a avaliar no Google;
 *  - 0 a 6 (detrator): pedimos o que melhorar e avisamos os administradores da plataforma por e-mail.
 * NPS = % de promotores − % de detratores.
 */
export const NPS_AFTER_DAYS = 30;
export const NPS_EVERY_DAYS = 90;
const DAY = 86400_000;

@Injectable()
export class NpsService {
  constructor(private readonly prisma: PrismaService, private readonly mail: MailService) {}

  async status(ctx: RequestContext, now = new Date()) {
    if (ctx.apiKeyId || ctx.roleKey !== 'owner' || !ctx.tenantId) return { ask: false };
    const tenant = await this.prisma.tenant.findUnique({ where: { id: ctx.tenantId }, select: { createdAt: true, isDemo: true, status: true } });
    if (!tenant || tenant.isDemo || tenant.status !== 'ACTIVE') return { ask: false };
    if (now.getTime() - tenant.createdAt.getTime() < NPS_AFTER_DAYS * DAY) return { ask: false };
    const recent = await this.prisma.npsResponse.findFirst({ where: { tenantId: ctx.tenantId, createdAt: { gte: new Date(now.getTime() - NPS_EVERY_DAYS * DAY) } } });
    return { ask: !recent };
  }

  async submit(ctx: RequestContext, score: number, comment?: string) {
    if (!(await this.status(ctx)).ask) throw new BusinessError('NPS_NOT_DUE', 'A pesquisa já foi respondida recentemente. Obrigado!');
    const text = comment?.trim().slice(0, 1000) || null;
    await this.prisma.npsResponse.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, score, comment: text } });
    if (score <= 6) {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: ctx.tenantId }, select: { name: true } });
      const admins = await this.prisma.user.findMany({ where: { isPlatformAdmin: true, active: true }, select: { email: true } });
      const body = `A empresa ${tenant?.name ?? ctx.tenantId} deu nota ${score} de 10 na pesquisa de satisfação.\n\n` +
        `${text ? `O que disse: "${text}"\n\n` : 'Não deixou comentário.\n\n'}` +
        `Vale ligar ou chamar no WhatsApp para entender e resolver. Veja todas as respostas em Painel da plataforma › Satisfação: ${(process.env.APP_PUBLIC_URL ?? '').replace(/\/$/, '')}/plataforma#satisfacao`;
      for (const a of admins) await this.mail.send(a.email, `DistribuiFlow — cliente insatisfeito (nota ${score})`, body).catch(() => undefined);
    }
    return { ok: true, askReview: score >= 9 };
  }

  /** Painel da plataforma: últimos 180 dias. */
  async summary(now = new Date()) {
    const rows = await this.prisma.npsResponse.findMany({
      where: { createdAt: { gte: new Date(now.getTime() - 180 * DAY) } },
      orderBy: { createdAt: 'desc' }, include: { tenant: { select: { name: true } } },
    });
    const promoters = rows.filter((r) => r.score >= 9).length;
    const detractors = rows.filter((r) => r.score <= 6).length;
    const total = rows.length;
    return {
      total, promoters, passives: total - promoters - detractors, detractors,
      nps: total ? Math.round(((promoters - detractors) / total) * 100) : null,
      responses: rows.slice(0, 50).map((r) => ({ tenant: r.tenant.name, score: r.score, comment: r.comment, createdAt: r.createdAt })),
    };
  }
}

const submitSchema = z.object({ score: z.number().int().min(0).max(10), comment: z.string().max(1000).optional() });

@ApiTags('Satisfação')
@Controller('nps')
export class NpsController {
  constructor(private readonly nps: NpsService) {}

  @Get()
  status(@Ctx() ctx: RequestContext) {
    return this.nps.status(ctx);
  }

  @Post()
  @HttpCode(200)
  @ZBody(submitSchema)
  submit(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof submitSchema>) {
    return this.nps.submit(ctx, body.score, body.comment);
  }
}
