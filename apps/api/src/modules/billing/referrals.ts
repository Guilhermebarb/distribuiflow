import { Controller, Get, Injectable, Logger } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../auth/mail.service';

/**
 * Indique e ganhe.
 *  - Cada empresa tem um código próprio (link distribuiflow.tech/?indicacao=CODIGO).
 *  - A empresa indicada se cadastra com o código (não vale indicar a si mesma nem o mesmo CNPJ/CPF).
 *  - Quando a indicada paga a PRIMEIRA mensalidade/anuidade, as duas ganham 1 mês grátis (uma vez por indicada).
 *  - O mês grátis é aplicado pela rotina de cobrança (BillingService.applyFreeMonths).
 * Só contagens e nomes das empresas indicadas aparecem para quem indicou; nada de dados das pessoas.
 */
export const REFERRAL_SITE = 'https://distribuiflow.tech';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O/1/I para não confundir ao ditar
const newCode = () => Array.from(randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');
export const normalizeReferral = (c?: string | null) => (c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

@Injectable()
export class ReferralsService {
  private readonly log = new Logger('Indicações');
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService) {}

  async codeFor(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { referralCode: true } });
    if (t.referralCode) return t.referralCode;
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      const updated = await this.prisma.tenant.updateMany({ where: { id: tenantId, referralCode: null }, data: { referralCode: code } }).catch(() => null);
      if (updated) {
        const again = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { referralCode: true } });
        if (again.referralCode) return again.referralCode;
      }
    }
    throw new Error('Não foi possível gerar o código de indicação');
  }

  async summary(tenantId: string) {
    const code = await this.codeFor(tenantId);
    const [referred, sub] = await Promise.all([
      this.prisma.tenant.findMany({ where: { referredByTenantId: tenantId }, select: { name: true, createdAt: true, referralRewardedAt: true }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.prisma.subscription.findUnique({ where: { tenantId }, select: { freeMonthsPending: true, freeMonthsUsed: true, billingCycle: true } }),
    ]);
    return {
      code,
      link: `${REFERRAL_SITE}/?indicacao=${code}`,
      referred: referred.map((r) => ({ name: r.name, createdAt: r.createdAt, rewarded: !!r.referralRewardedAt, rewardedAt: r.referralRewardedAt })),
      freeMonthsPending: sub?.freeMonthsPending ?? 0,
      freeMonthsUsed: sub?.freeMonthsUsed ?? 0,
      yearly: sub?.billingCycle === 'YEARLY',
    };
  }

  /** No cadastro: liga a empresa nova a quem indicou (silencioso: código inválido não atrapalha o cadastro). */
  async attachOnSignup(newTenantId: string, code?: string | null, newDocument?: string | null) {
    const c = normalizeReferral(code);
    if (!c) return false;
    try {
      const ref = await this.prisma.tenant.findUnique({ where: { referralCode: c }, include: { company: { select: { document: true } } } });
      if (!ref || ref.id === newTenantId || ref.status === 'CANCELLED' || ref.isDemo) return false;
      const doc = (newDocument ?? '').replace(/\D/g, '');
      if (doc && (ref.company?.document ?? '').replace(/\D/g, '') === doc) return false; // mesma empresa
      await this.prisma.tenant.updateMany({ where: { id: newTenantId, referredByTenantId: null }, data: { referredByTenantId: ref.id } });
      await this.audit.log({ tenantId: newTenantId, userId: null } as any, 'referral.attached', 'tenant', newTenantId, { by: ref.id });
      return true;
    } catch (e: any) {
      this.log.warn(`Indicação não registrada: ${e?.message}`);
      return false;
    }
  }

  /**
   * Primeira mensalidade paga da empresa indicada: dá 1 mês grátis para ela e para quem indicou.
   * Idempotente (marca referralRewardedAt de forma atômica antes de creditar).
   */
  async onFirstPayment(tenantId: string) {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { referredByTenantId: true, referralRewardedAt: true, name: true } });
    if (!t?.referredByTenantId || t.referralRewardedAt) return false;
    const claimed = await this.prisma.tenant.updateMany({ where: { id: tenantId, referralRewardedAt: null }, data: { referralRewardedAt: new Date() } });
    if (!claimed.count) return false;
    const referrer = await this.prisma.tenant.findUnique({ where: { id: t.referredByTenantId }, select: { id: true, status: true } });
    const targets = [tenantId, ...(referrer && referrer.status !== 'CANCELLED' ? [referrer.id] : [])];
    for (const id of targets) {
      await this.prisma.subscription.updateMany({ where: { tenantId: id }, data: { freeMonthsPending: { increment: 1 } } });
      await this.audit.log({ tenantId: id, userId: null } as any, 'referral.reward', 'subscription', id, { referred: tenantId });
    }
    await this.notify(tenantId, 'DistribuiFlow — você ganhou 1 mês grátis', 'Obrigado por assinar o DistribuiFlow! Como você chegou por indicação, ganhou 1 mês grátis. Ele será aplicado automaticamente na sua próxima mensalidade.');
    if (referrer && targets.includes(referrer.id)) {
      await this.notify(referrer.id, 'DistribuiFlow — sua indicação deu certo: 1 mês grátis', `A empresa ${t.name}, que você indicou, assinou o DistribuiFlow. Você ganhou 1 mês grátis, aplicado automaticamente na sua próxima mensalidade. Indique mais: cada empresa que assinar vale mais 1 mês. Veja seu link em Configurações › Indique e ganhe.`);
    }
    return true;
  }

  private async notify(tenantId: string, subject: string, text: string) {
    const owners = await this.prisma.membership.findMany({ where: { tenantId, active: true, role: { key: 'owner' } }, include: { user: true } });
    for (const o of owners) await this.mail.send(o.user.email, subject, text).catch(() => undefined);
  }
}

@ApiTags('Indicações')
@Controller('referrals')
export class ReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  /** Link de indicação, empresas indicadas e meses grátis (proprietário/gestor). */
  @Get()
  @Perms('settings.manage')
  summary(@Ctx() ctx: RequestContext) {
    return this.referrals.summary(ctx.tenantId);
  }
}
