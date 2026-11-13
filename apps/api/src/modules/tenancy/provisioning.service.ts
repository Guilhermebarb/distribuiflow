import { Injectable } from '@nestjs/common';
import { ALL_PERMISSIONS, BusinessModules, PERMISSIONS, SYSTEM_ROLES, SystemRoleKey } from '@distribuiflow/shared';
import { randomBytes } from 'node:crypto';
import { Tx } from '../../prisma/prisma.service';

export const DEFAULT_PLANS = [
  { code: 'essencial', name: 'Essencial', priceMonthly: '149.00', maxUsers: 2, maxUnits: 1, features: ['stock', 'purchases', 'sales', 'cash', 'finance_basic'] },
  { code: 'pro', name: 'Pro', priceMonthly: '249.00', maxUsers: 5, maxUnits: 1, features: ['stock', 'purchases', 'sales', 'cash', 'finance_basic', 'price_lists', 'advanced_permissions', 'extra_reports', 'integrations', 'deliveries'] },
  { code: 'business', name: 'Business', priceMonthly: '399.00', maxUsers: 15, maxUnits: 3, features: ['stock', 'purchases', 'sales', 'cash', 'finance_basic', 'price_lists', 'advanced_permissions', 'extra_reports', 'integrations', 'automations', 'deliveries', 'field_sales'] },
];

export interface ProvisionInput {
  company: { legalName: string; tradeName?: string; document?: string; segment?: string; email?: string; phone?: string };
  owner: { userId: string };
  planCode?: string;
  isDemo?: boolean;
  modules?: BusinessModules;
}

function slugify(s: string) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 40);
}

@Injectable()
export class ProvisioningService {
  /** Garante catálogo global de permissões e planos padrão (idempotente). */
  async ensureCatalog(tx: Tx) {
    for (const key of ALL_PERMISSIONS) {
      await tx.permission.upsert({ where: { key }, update: { description: PERMISSIONS[key] }, create: { key, description: PERMISSIONS[key] } });
    }
    for (const p of DEFAULT_PLANS) {
      const plan = await tx.plan.upsert({
        where: { code: p.code },
        update: {},
        create: { code: p.code, name: p.name, priceMonthly: p.priceMonthly, maxUsers: p.maxUsers, maxUnits: p.maxUnits },
      });
      for (const f of p.features) {
        await tx.planFeature.upsert({
          where: { planId_featureKey: { planId: plan.id, featureKey: f } },
          update: {},
          create: { planId: plan.id, featureKey: f },
        });
      }
    }
  }

  /** Cria uma empresa completa com dados mínimos de operação. Executar dentro de transação. */
  async provision(tx: Tx, input: ProvisionInput) {
    await this.ensureCatalog(tx);
    const slug = `${slugify(input.company.tradeName || input.company.legalName) || 'empresa'}-${randomBytes(3).toString('hex')}`;
    const tenant = await tx.tenant.create({
      data: { name: input.company.tradeName || input.company.legalName, slug, isDemo: !!input.isDemo },
    });
    const tenantId = tenant.id;
    await tx.company.create({ data: { tenantId, ...input.company } });
    await tx.companySettings.create({ data: { tenantId, ...(input.modules ? { modules: input.modules as any } : {}) } });
    await tx.fiscalSettings.create({ data: { tenantId } });

    const plan = await tx.plan.findUniqueOrThrow({ where: { code: input.planCode ?? 'essencial' } });
    const now = new Date();
    await tx.subscription.create({
      data: {
        tenantId,
        planId: plan.id,
        status: 'TRIALING',
        priceMonthly: plan.priceMonthly,
        currentPeriodStart: now,
        currentPeriodEnd: new Date(now.getTime() + 14 * 86400_000),
      },
    });

    const roleIds: Record<string, string> = {};
    for (const [key, def] of Object.entries(SYSTEM_ROLES) as [SystemRoleKey, (typeof SYSTEM_ROLES)[SystemRoleKey]][]) {
      const role = await tx.role.create({
        data: { tenantId, key, name: def.name, isSystem: true, permissions: { create: def.permissions.map((permissionKey) => ({ permissionKey })) } },
      });
      roleIds[key] = role.id;
    }
    await tx.membership.create({ data: { tenantId, userId: input.owner.userId, roleId: roleIds.owner } });

    await tx.warehouse.create({ data: { tenantId, name: 'Depósito principal', isDefault: true } });
    await tx.cashRegister.create({ data: { tenantId, name: 'Caixa 01' } });

    const cash = await tx.financialAccount.create({ data: { tenantId, name: 'Caixa físico', type: 'CASH' } });
    const bank = await tx.financialAccount.create({ data: { tenantId, name: 'Banco principal', type: 'BANK' } });
    const cards = await tx.financialAccount.create({ data: { tenantId, name: 'Recebíveis de cartão', type: 'SETTLEMENT' } });

    const methods = [
      { code: 'CASH', name: 'Dinheiro', financialAccountId: cash.id },
      { code: 'PIX', name: 'Pix', financialAccountId: bank.id },
      { code: 'DEBIT_CARD', name: 'Cartão de débito', financialAccountId: cards.id, feePercent: '1.5', settlementDays: 1 },
      { code: 'CREDIT_CARD', name: 'Cartão de crédito', financialAccountId: cards.id, feePercent: '3.5', settlementDays: 30 },
      { code: 'BANK_TRANSFER', name: 'Transferência bancária', financialAccountId: bank.id },
      { code: 'STORE_CREDIT', name: 'A prazo (crediário)', financialAccountId: null },
    ];
    await tx.paymentMethod.createMany({ data: methods.map((m) => ({ tenantId, ...m })) });

    const categories: { name: string; kind: 'REVENUE' | 'EXPENSE' }[] = [
      { name: 'Vendas de mercadorias', kind: 'REVENUE' },
      { name: 'Outras receitas', kind: 'REVENUE' },
      { name: 'Compra de mercadorias', kind: 'EXPENSE' },
      { name: 'Despesas administrativas', kind: 'EXPENSE' },
      { name: 'Pessoal', kind: 'EXPENSE' },
      { name: 'Aluguel e utilidades', kind: 'EXPENSE' },
      { name: 'Taxas de cartão', kind: 'EXPENSE' },
      { name: 'Impostos e taxas', kind: 'EXPENSE' },
      { name: 'Frete e logística', kind: 'EXPENSE' },
    ];
    await tx.financialCategory.createMany({ data: categories.map((c) => ({ tenantId, ...c })) });

    return { tenantId, roleIds };
  }
}
