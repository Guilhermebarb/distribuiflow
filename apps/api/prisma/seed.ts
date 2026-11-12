/**
 * Dados de DEMONSTRAÇÃO claramente identificados (tenant.isDemo = true, nomes com "[DEMO]").
 * Uso: npm run db:seed   (idempotente: não recria se a empresa demo já existir)
 *
 * Credenciais de demonstração (somente ambiente local):
 *   proprietario@demo.distribuiflow.local / Demo12345
 *   caixa@demo.distribuiflow.local        / Demo12345
 *   admin@plataforma.distribuiflow.local  / Demo12345   (administrador da plataforma)
 */
import { existsSync } from 'node:fs';
if (existsSync('.env')) process.loadEnvFile('.env');
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/modules/auth/auth.service';
import { ProvisioningService } from '../src/modules/tenancy/provisioning.service';

const prisma = new PrismaClient();
const PASSWORD = 'Demo12345';

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Seed de demonstração não pode rodar em produção');
  const exists = await prisma.user.findUnique({ where: { email: 'proprietario@demo.distribuiflow.local' } });
  if (exists) {
    console.log('Dados de demonstração já existem. Nada a fazer.');
    return;
  }
  const passwordHash = await hashPassword(PASSWORD);
  const provisioning = new ProvisioningService();

  await prisma.$transaction(async (tx) => {
    await provisioning.ensureCatalog(tx);
    await tx.user.create({ data: { email: 'admin@plataforma.distribuiflow.local', name: 'Admin da Plataforma [DEMO]', passwordHash, isPlatformAdmin: true } });
    const owner = await tx.user.create({ data: { email: 'proprietario@demo.distribuiflow.local', name: 'Marina Proprietária [DEMO]', passwordHash } });
    const { tenantId, roleIds } = await provisioning.provision(tx, {
      company: { legalName: '[DEMO] Distribuidora Boa Vista LTDA', tradeName: '[DEMO] Boa Vista Bebidas', document: '11222333000181', segment: 'Bebidas' },
      owner: { userId: owner.id },
      planCode: 'pro',
      isDemo: true,
    });
    const cashier = await tx.user.create({ data: { email: 'caixa@demo.distribuiflow.local', name: 'Carlos Caixa [DEMO]', passwordHash } });
    await tx.membership.create({ data: { tenantId, userId: cashier.id, roleId: roleIds.cashier } });
    await tx.company.update({ where: { tenantId }, data: { city: 'Belo Horizonte', state: 'MG' } });

    const cats = await Promise.all(['Refrigerantes', 'Cervejas', 'Águas', 'Sucos', 'Limpeza'].map((name) => tx.category.create({ data: { tenantId, name } })));
    const supplier = await tx.supplier.create({ data: { tenantId, name: '[DEMO] Fornecedor Central de Bebidas', document: '11444777000161', city: 'Contagem', state: 'MG' } });
    await tx.customer.createMany({
      data: [
        { tenantId, type: 'PJ', name: '[DEMO] Mercearia São José', document: '45723174000110', creditLimit: 2000, paymentTermsDays: 28, city: 'Belo Horizonte', state: 'MG' },
        { tenantId, type: 'PJ', name: '[DEMO] Bar do Zé', creditLimit: 800, city: 'Belo Horizonte', state: 'MG' },
        { tenantId, type: 'PF', name: '[DEMO] Ana Cliente', document: '52998224725', creditLimit: 300 },
      ],
    });
    const products = [
      { sku: 'REF-COLA-350', description: 'Refrigerante cola lata 350ml', cat: 0, cost: '2.10', price: '4.50', box: 12, boxPrice: '48.00', min: 48 },
      { sku: 'REF-GUAR-2L', description: 'Refrigerante guaraná 2L', cat: 0, cost: '4.80', price: '8.99', box: 6, boxPrice: '50.00', min: 24 },
      { sku: 'CERV-LT-350', description: 'Cerveja pilsen lata 350ml', cat: 1, cost: '2.60', price: '4.99', box: 12, boxPrice: '55.00', min: 96 },
      { sku: 'AGUA-500', description: 'Água mineral sem gás 500ml', cat: 2, cost: '0.70', price: '2.00', box: 12, boxPrice: '20.00', min: 60 },
      { sku: 'SUCO-UVA-1L', description: 'Suco integral uva 1L', cat: 3, cost: '6.50', price: '11.90', box: 6, boxPrice: '65.00', min: 12 },
      { sku: 'DET-500', description: 'Detergente neutro 500ml', cat: 4, cost: '1.40', price: '2.99', box: 24, boxPrice: '62.00', min: 24 },
    ];
    for (const p of products) {
      await tx.product.create({
        data: {
          tenantId, sku: p.sku, description: p.description, categoryId: cats[p.cat].id, mainSupplierId: supplier.id, baseUnit: 'UN',
          costPrice: p.cost, salePrice: p.price, minStock: p.min, ncm: p.cat === 4 ? '34022000' : '22021000',
          units: { create: [{ tenantId, code: 'UN', name: 'Unidade base', factor: 1 }, { tenantId, code: 'CX', name: `Caixa ${p.box} un`, factor: p.box, salePrice: p.boxPrice }] },
        },
      });
    }
  });
  console.log('Empresa de demonstração criada. Para estoque, compras e vendas de exemplo, use o fluxo do sistema (ou rode a suíte de testes).');
  console.log(`Login: proprietario@demo.distribuiflow.local / ${PASSWORD}`);
}

main().finally(() => prisma.$disconnect());
