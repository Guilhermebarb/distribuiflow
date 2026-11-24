import { Controller, Delete, Get, HttpCode, Injectable, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { StockService } from '../stock/stock.service';

/** Tudo que é exemplo fica identificável: SKU com este prefixo e nomes com "[Exemplo]". */
export const SAMPLE_SKU = 'EXEMPLO-';
export const SAMPLE_ORIGIN = 'SAMPLE_DATA';
const TAG = '[Exemplo]';

const PRODUCTS = [
  { sku: 'COLA-350', description: 'Refrigerante cola lata 350ml', cat: 'Refrigerantes', cost: '2.10', price: '4.50', box: 12, boxPrice: '48.00', boxes: 20, ncm: '22021000' },
  { sku: 'GUARANA-2L', description: 'Refrigerante guaraná 2L', cat: 'Refrigerantes', cost: '4.80', price: '8.99', box: 6, boxPrice: '50.00', boxes: 15, ncm: '22021000' },
  { sku: 'PILSEN-350', description: 'Cerveja pilsen lata 350ml', cat: 'Cervejas', cost: '2.60', price: '4.99', box: 12, boxPrice: '55.00', boxes: 40, ncm: '22030000' },
  { sku: 'PILSEN-600', description: 'Cerveja pilsen garrafa 600ml', cat: 'Cervejas', cost: '5.20', price: '9.50', box: 24, boxPrice: '210.00', boxes: 10, ncm: '22030000' },
  { sku: 'AGUA-500', description: 'Água mineral sem gás 500ml', cat: 'Águas', cost: '0.70', price: '2.00', box: 12, boxPrice: '20.00', boxes: 30, ncm: '22011000' },
  { sku: 'SUCO-UVA-1L', description: 'Suco integral de uva 1L', cat: 'Sucos', cost: '6.50', price: '11.90', box: 6, boxPrice: '65.00', boxes: 8, ncm: '20096100' },
  { sku: 'GELO-5KG', description: 'Gelo em cubos 5kg', cat: 'Gelo e carvão', cost: '6.00', price: '12.00', box: 1, boxPrice: null, boxes: 25, ncm: '22019000' },
  { sku: 'CARVAO-3KG', description: 'Carvão vegetal 3kg', cat: 'Gelo e carvão', cost: '9.00', price: '18.90', box: 1, boxPrice: null, boxes: 12, ncm: '44029000' },
];
const CUSTOMERS = [
  { type: 'PJ' as const, name: `${TAG} Mercearia São José`, phone: '11900000001', creditLimit: 2000, paymentTermsDays: 28 },
  { type: 'PJ' as const, name: `${TAG} Bar do Zé`, phone: '11900000002', creditLimit: 800, paymentTermsDays: 14 },
  { type: 'PF' as const, name: `${TAG} Ana Souza`, phone: '11900000003', creditLimit: 300, paymentTermsDays: 0 },
];

/**
 * "Dados de exemplo": produtos, clientes, estoque e dois pedidos para a pessoa experimentar o PDV e a
 * Central de pedidos sem cadastrar nada. "Remover exemplos" cancela os pedidos de exemplo em aberto,
 * zera o estoque de exemplo (ajuste de saída, fica no histórico) e desativa os cadastros — nada é apagado
 * do banco, porque vendas feitas com eles precisam continuar consultáveis.
 */
@Injectable()
export class SampleDataService {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService, private readonly orders: OrdersService, private readonly audit: AuditService) {}

  async status(tenantId: string) {
    const products = await this.prisma.product.count({ where: { tenantId, active: true, sku: { startsWith: SAMPLE_SKU } } });
    return { loaded: products > 0 };
  }

  async load(ctx: RequestContext) {
    const tenantId = ctx.tenantId;
    if ((await this.status(tenantId)).loaded) throw new BusinessError('SAMPLE_LOADED', 'Os dados de exemplo já estão carregados.');
    const { productIds, customers } = await this.prisma.tx(async (tx) => {
      const supplier = await tx.supplier.create({ data: { tenantId, name: `${TAG} Fornecedor de Bebidas` } });
      const customers = [];
      for (const c of CUSTOMERS) customers.push(await tx.customer.create({ data: { tenantId, ...c, whatsapp: c.phone } }));
      const cats = new Map<string, string>();
      for (const name of [...new Set(PRODUCTS.map((p) => p.cat))]) {
        const c = await tx.category.upsert({ where: { tenantId_name: { tenantId, name } }, update: {}, create: { tenantId, name } });
        cats.set(name, c.id);
      }
      const ids: string[] = [];
      for (const p of PRODUCTS) {
        const units = [{ tenantId, code: 'UN', name: 'Unidade', factor: 1 }];
        if (p.box > 1) units.push({ tenantId, code: 'CX', name: `Caixa ${p.box} un`, factor: p.box, ...(p.boxPrice ? { salePrice: p.boxPrice } : {}) } as any);
        const prod = await tx.product.create({
          data: {
            tenantId, sku: `${SAMPLE_SKU}${p.sku}`, description: `${p.description} ${TAG}`, categoryId: cats.get(p.cat), mainSupplierId: supplier.id,
            baseUnit: 'UN', costPrice: p.cost, salePrice: p.price, minStock: p.box * 2, ncm: p.ncm, units: { create: units },
          },
        });
        await this.stock.move(tx, ctx, { productId: prod.id, type: 'ADJUSTMENT_IN', quantity: p.box * p.boxes, unitCost: p.cost, originType: SAMPLE_ORIGIN, reason: 'Dados de exemplo' });
        ids.push(prod.id);
      }
      await this.audit.log(ctx, 'sample_data.load', 'tenant', tenantId, { products: ids.length }, tx);
      return { productIds: ids, customers };
    });
    const [, bar, ana] = customers;
    try {
      await this.createSampleOrders(ctx, productIds, bar, ana);
    } catch (e) {
      // Sem os pedidos, desfaz a carga (a pessoa pode tentar de novo do zero).
      await this.remove(ctx).catch(() => undefined);
      throw e;
    }
    return this.status(tenantId);
  }

  private async createSampleOrders(ctx: RequestContext, productIds: string[], bar?: { id: string; name: string; phone: string | null }, ana?: { id: string; name: string; phone: string | null }) {
    await this.orders.create(ctx, {
      channel: 'WHATSAPP', customerId: bar?.id, customerName: bar?.name ?? `${TAG} Bar do Zé`, customerPhone: bar?.phone ?? undefined, deliveryType: 'DELIVERY',
      address: { street: 'Rua das Flores', addressNumber: '120', district: 'Centro' },
      items: [{ productId: productIds[2], unitCode: 'CX', quantity: '2' }, { productId: productIds[6], unitCode: 'UN', quantity: '3' }],
      paymentMethod: 'PIX', notes: 'Pedido de exemplo: experimente confirmar, separar e entregar.',
    });
    await this.orders.create(ctx, {
      channel: 'PHONE', customerId: ana?.id, customerName: ana?.name ?? `${TAG} Ana Souza`, customerPhone: ana?.phone ?? undefined, deliveryType: 'PICKUP',
      items: [{ productId: productIds[1], unitCode: 'UN', quantity: '2' }, { productId: productIds[4], unitCode: 'CX', quantity: '1' }],
      paymentMethod: 'CASH', notes: 'Pedido de exemplo para retirar no balcão.',
    });
  }

  async remove(ctx: RequestContext) {
    const tenantId = ctx.tenantId;
    const products = await this.prisma.product.findMany({ where: { tenantId, active: true, sku: { startsWith: SAMPLE_SKU } }, select: { id: true, sku: true } });
    if (!products.length) throw new BusinessError('SAMPLE_NOT_LOADED', 'Não há dados de exemplo para remover.');
    const open = await this.prisma.order.findMany({ where: { tenantId, customerName: { startsWith: TAG }, status: { notIn: ['DELIVERED', 'CANCELLED'] } }, select: { id: true } });
    for (const o of open) await this.orders.cancel(ctx, o.id, 'Remoção dos dados de exemplo');
    await this.prisma.tx(async (tx) => {
      const ids = products.map((p) => p.id);
      // Trava os saldos (mesma ordem do StockService) antes de ler as quantidades.
      const warehouses = await tx.stockBalance.findMany({ where: { tenantId, productId: { in: ids } }, select: { warehouseId: true }, distinct: ['warehouseId'] });
      for (const w of warehouses) await this.stock.lockBalances(tx, tenantId, w.warehouseId, ids);
      const balances = await tx.stockBalance.findMany({ where: { tenantId, productId: { in: ids } } });
      if (balances.some((b) => b.reserved.gt(0))) {
        const res = await tx.stockReservation.findMany({ where: { tenantId, productId: { in: ids }, status: 'ACTIVE', originType: 'ORDER' }, select: { originId: true } });
        const orders = await tx.order.findMany({ where: { tenantId, id: { in: res.map((r) => r.originId) } }, select: { number: true } });
        throw new BusinessError('SAMPLE_RESERVED', `Há pedidos de verdade usando produtos de exemplo (${orders.map((o) => `#${o.number}`).join(', ') || 'reservas em aberto'}). Entregue ou troque os itens desses pedidos antes de remover os exemplos.`);
      }
      for (const b of balances) {
        const free = b.quantity.minus(b.reserved);
        if (free.lte(0)) continue;
        await this.stock.move(tx, ctx, { productId: b.productId, warehouseId: b.warehouseId, type: 'ADJUSTMENT_OUT', quantity: free.negated().toString(), originType: SAMPLE_ORIGIN, reason: 'Remoção dos dados de exemplo' });
      }
      const stamp = Date.now().toString(36);
      // SKU renomeado: libera o código caso a pessoa carregue os exemplos de novo.
      for (const p of products) await tx.product.update({ where: { id: p.id }, data: { active: false, sku: `${p.sku}-REMOVIDO-${stamp}` } });
      await tx.customer.updateMany({ where: { tenantId, name: { startsWith: TAG } }, data: { status: 'INACTIVE' } });
      await tx.supplier.updateMany({ where: { tenantId, name: { startsWith: TAG } }, data: { active: false } });
      await this.audit.log(ctx, 'sample_data.remove', 'tenant', tenantId, { products: products.length }, tx);
    });
    return this.status(tenantId);
  }
}

@ApiTags('Primeiros passos')
@Controller('onboarding/sample-data')
export class SampleDataController {
  constructor(private readonly sample: SampleDataService) {}

  @Get()
  status(@Ctx() ctx: RequestContext) {
    return this.sample.status(ctx.tenantId);
  }

  @Post()
  @Perms('settings.manage')
  @HttpCode(200)
  load(@Ctx() ctx: RequestContext) {
    return this.sample.load(ctx);
  }

  @Delete()
  @Perms('settings.manage')
  remove(@Ctx() ctx: RequestContext) {
    return this.sample.remove(ctx);
  }
}
