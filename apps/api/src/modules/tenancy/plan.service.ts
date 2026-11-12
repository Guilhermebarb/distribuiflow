import { Injectable } from '@nestjs/common';
import { BusinessError } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class PlanService {
  constructor(private readonly prisma: PrismaService) {}

  private async subscription(tenantId: string) {
    return this.prisma.subscription.findUnique({ where: { tenantId }, include: { plan: { include: { features: true } } } });
  }

  async hasFeature(tenantId: string, key: string) {
    const s = await this.subscription(tenantId);
    return !!s?.plan?.features.some((f) => f.featureKey === key && f.enabled);
  }

  async assertFeature(tenantId: string, key: string) {
    if (!(await this.hasFeature(tenantId, key))) {
      throw new BusinessError('PLAN_FEATURE', 'Recurso não incluído no plano contratado. Faça upgrade para utilizar.');
    }
  }

  async assertUserLimit(tenantId: string) {
    const s = await this.subscription(tenantId);
    if (s && !s.plan) throw new BusinessError('NO_PLAN', 'Escolha um plano em Configurações › Assinatura.');
    const max = s?.plan?.maxUsers;
    if (max == null) return;
    const count = await this.prisma.membership.count({ where: { tenantId, active: true } });
    if (count >= max) throw new BusinessError('PLAN_USER_LIMIT', `O plano ${s!.plan!.name} permite até ${max} usuários ativos.`);
  }
}
