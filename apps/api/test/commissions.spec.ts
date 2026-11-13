/**
 * Comissão: pedidos do vendedor externo e (opcional) vendas de balcão do operador; percentual por categoria;
 * devolução reduz a base; pagamento gera conta a pagar e não paga o mesmo período duas vezes.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp, uid, userWithRole } from './helpers';

describe('Comissão de vendedores', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let ownerId: string;
  let productId: string;
  let seller: Api;
  let sellerId: string;
  let customerId: string;
  const from = new Date(Date.now() - 86400_000).toISOString();
  const to = () => new Date(Date.now() + 86400_000).toISOString();
  const get = async () => (await api.get(`/commissions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to())}`)).body;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany(undefined, undefined, 'business');
    api = r.api; tenantId = r.tenantId;
    ownerId = (await api.get('/auth/me')).body.user.id;
    ({ productId } = await setupStore(api, { boxes: 2 })); // R$ 4,00/UN
    seller = await userWithRole(api, 'seller');
    sellerId = (await seller.get('/auth/me')).body.user.id;
    customerId = (await api.post('/customers', { name: 'Bar do Zé', street: 'Rua A', number: '1', district: 'Centro', city: 'BH', state: 'MG', creditLimit: '1000' })).body.id;
    await api.post('/field/assign', { sellerId, customerIds: [customerId] });
  });
  afterAll(async () => { await app.close(); });

  it('pedido do vendedor entregue gera comissão; balcão só se marcado; categoria muda o percentual', async () => {
    expect((await api.put('/commissions/rates', { userId: 'x', percent: '5', includePdv: false })).status).toBe(404);
    await api.put('/commissions/rates', { userId: sellerId, percent: '5', includePdv: false });
    const o = (await seller.post('/field/orders', { customerId, items: [{ productId, unitCode: 'UN', quantity: '10' }], paymentMethod: 'PIX', clientRef: `c-${uid()}` })).body;
    await api.post(`/orders/${o.id}/status`, { status: 'CONFIRMED' });
    const d = await api.post(`/orders/${o.id}/deliver`, { payments: [{ method: 'PIX', amount: o.total }] });
    expect(d.status).toBe(200);
    // Venda de balcão do dono: só conta se ele tiver comissão com "inclui balcão"
    await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '5' }], payments: [{ method: 'CASH', amount: '20' }] });
    let rows = await get();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: sellerId, base: '40', commission: '2' });
    expect(rows[0].sales[0]).toMatchObject({ source: 'PEDIDO', orderNumber: o.number });
    await api.put('/commissions/rates', { userId: ownerId, percent: '1', includePdv: true });
    rows = await get();
    expect(rows.find((r: any) => r.userId === ownerId)).toMatchObject({ base: '20', commission: '0.2' });
    // Categoria com 10% substitui o percentual de todos nos itens dela
    const cat = (await api.post('/categories', { name: `Cervejas ${uid()}` })).body.id;
    await prisma.product.update({ where: { id: productId }, data: { categoryId: cat } });
    await api.put('/commissions/category-rates', { categoryId: cat, percent: '10' });
    rows = await get();
    expect(rows.find((r: any) => r.userId === sellerId).commission).toBe('4');
    await api.put('/commissions/category-rates', { categoryId: cat, percent: null });
    expect((await get()).find((r: any) => r.userId === sellerId).commission).toBe('2');
  });

  it('devolução reduz a base e cancelamento tira a venda', async () => {
    const s = (await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '10' }], payments: [{ method: 'CASH', amount: '40' }] })).body;
    let owner = (await get()).find((r: any) => r.userId === ownerId);
    expect(owner.base).toBe('60');
    await api.post(`/sales/${s.id}/returns`, { reason: 'Devolveu metade', refundMethod: 'CASH', items: [{ saleItemId: s.items[0].id, baseQuantity: '5' }] });
    owner = (await get()).find((r: any) => r.userId === ownerId);
    expect(owner.base).toBe('40');
    // Venda cancelada sai da base
    const s2 = (await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '3' }], payments: [{ method: 'CASH', amount: '12' }] })).body;
    expect((await get()).find((r: any) => r.userId === ownerId).base).toBe('52');
    expect((await api.post(`/sales/${s2.id}/cancel`, { reason: 'Lançada por engano' })).status).toBeLessThan(300);
    owner = (await get()).find((r: any) => r.userId === ownerId);
    expect(owner.base).toBe('40');
  });

  it('pagar comissão gera conta a pagar e não paga o mesmo período duas vezes; planilha exporta', async () => {
    const pay = await api.post('/commissions/pay', { userId: sellerId, from, to: to(), dueDate: new Date(Date.now() + 5 * 86400_000).toISOString() });
    expect(pay.status).toBe(201);
    const payable = await prisma.accountPayable.findUniqueOrThrow({ where: { id: pay.body.payableId } });
    expect(payable.amount.toString()).toBe('2');
    expect(payable.description).toContain('Comissão');
    expect((await api.post('/commissions/pay', { userId: sellerId, from, to: to(), dueDate: new Date().toISOString() })).body.code).toBe('COMMISSION_ALREADY_PAID');
    expect((await get()).find((r: any) => r.userId === sellerId).paid).toHaveLength(1);
    const x = await api.get(`/commissions/export?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to())}`);
    expect(x.status).toBe(200);
    expect(x.headers['content-type']).toContain('spreadsheetml');
    // Outra empresa não vê nada
    const other = await registerCompany();
    expect((await other.api.get(`/commissions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to())}`)).body).toEqual([]);
    expect((await seller.get('/commissions/settings')).status).toBe(403);
  });
});
