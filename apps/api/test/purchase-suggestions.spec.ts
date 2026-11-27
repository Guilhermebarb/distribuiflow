/** Sugestão de compra: estoque mínimo, venda média, pedidos em aberto, arredondamento para a caixa e fornecedor. */
import { roundUp } from '../src/modules/purchases/suggestions';
import { PrismaService } from '../src/prisma/prisma.service';
import { app, registerCompany, setupStore, startApp } from './helpers';

describe('Sugestão de compra', () => {
  let prisma: PrismaService;
  beforeAll(async () => { await startApp(); prisma = app.get(PrismaService); });
  afterAll(async () => { await app.close(); });

  it('arredonda para cima na embalagem de compra', () => {
    expect(roundUp(60, 24)).toBe(3);
    expect(roundUp(48, 24)).toBe(2);
    expect(roundUp(0, 24)).toBe(0);
    expect(roundUp(5, 1)).toBe(5);
  });

  it('sugere o que falta para o mínimo, desconta pedidos em aberto e agrupa pelo fornecedor', async () => {
    const r = await registerCompany();
    const s = await setupStore(r.api); // 10 cx de 24 = 240 un; mínimo 10
    expect((await r.api.get('/purchase-suggestions')).body.products).toBe(0);

    await prisma.product.update({ where: { id: s.productId }, data: { minStock: 300, mainSupplierId: s.supplierId } });
    let res = (await r.api.get('/purchase-suggestions')).body;
    expect(res.groups).toHaveLength(1);
    expect(res.groups[0].supplierId).toBe(s.supplierId);
    expect(res.groups[0].items[0]).toMatchObject({ productId: s.productId, unitCode: 'CX', quantity: 3, baseQuantity: '72.000', reason: 'below_min' });

    // Pedido de compra ainda não recebido conta como "a caminho"
    const po = await r.api.post('/purchases', { supplierId: s.supplierId, items: [{ productId: s.productId, unitCode: 'CX', quantity: '2', unitPrice: '48.00' }], installments: 1, firstDueDays: 30 });
    expect(po.status).toBe(201);
    res = (await r.api.get('/purchase-suggestions')).body;
    expect(res.groups[0].items[0]).toMatchObject({ quantity: 1, pending: '48.000' });

    // Outra empresa não vê nada desta
    const other = await registerCompany();
    expect((await other.api.get('/purchase-suggestions')).body.products).toBe(0);
  });
});
