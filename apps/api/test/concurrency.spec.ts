/**
 * Estresse de concorrência. Só é significativo com PostgreSQL REAL (TEST_DATABASE_URL), quando as
 * requisições usam conexões diferentes ao mesmo tempo. No PGlite as operações são serializadas,
 * mas as mesmas invariantes devem valer.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp } from './helpers';

const real = !!process.env.TEST_DATABASE_URL;

describe(`Concorrência (${real ? 'PostgreSQL real' : 'PGlite serializado'})`, () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  let api: Api;
  let productId: string;
  let tenantId: string;
  const balance = async () => (await api.get('/stock/balances')).body.items[0];

  beforeAll(async () => {
    const r = await registerCompany();
    api = r.api;
    tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 2 })); // 48 un
  });

  it('20 vendas simultâneas de 5 un com 48 em estoque: exatamente 9 passam, nunca negativo', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '5' }], payments: [{ method: 'CASH', amount: '20' }] })),
    );
    const ok = results.filter((r) => r.status === 201);
    expect(ok).toHaveLength(9);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect((await balance()).quantity).toBe('3');
    // O livro bate com o saldo
    const prisma = app.get(PrismaService);
    const agg = await prisma.stockMovement.aggregate({ where: { tenantId, productId }, _sum: { quantity: true } });
    expect(agg._sum.quantity!.toString()).toBe('3');
  });

  it('mesma chave de idempotência enviada 5 vezes ao mesmo tempo gera UMA venda', async () => {
    await api.post('/stock/adjustments', { productId, type: 'ADJUSTMENT_IN', quantity: '30', reason: 'Reposição para teste' });
    const k = key();
    const body = { idempotencyKey: k, items: [{ productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '4' }] };
    const results = await Promise.all(Array.from({ length: 5 }, () => api.post('/sales/checkout', body)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect((await balance()).quantity).toBe('32'); // 3 + 30 − 1
  });

  it('confirmações simultâneas de pedidos disputando estoque não reservam além do disponível', async () => {
    const orders = await Promise.all(
      Array.from({ length: 6 }, (_, i) => api.post('/orders', { channel: 'PHONE', customerName: `Cliente ${i}`, deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '10' }], paymentMethod: 'PIX' })),
    );
    const confirms = await Promise.all(orders.map((o) => api.post(`/orders/${o.body.id}/status`, { status: 'CONFIRMED' })));
    expect(confirms.filter((r) => r.status === 200)).toHaveLength(3); // 32 disponíveis / 10
    const b = await balance();
    expect(b.reserved).toBe('30');
    expect(Number(b.available)).toBe(2);
  });

  it('5 recebimentos simultâneos de 4 CX num pedido de 10 CX: só 2 entram', async () => {
    const sup = (await api.get('/suppliers')).body.items[0];
    const po = await api.post('/purchases', { supplierId: sup.id, items: [{ productId, unitCode: 'CX', quantity: '10', unitPrice: '48' }] });
    await api.post(`/purchases/${po.body.id}/approve`);
    const itemId = po.body.items[0].id;
    const results = await Promise.all(Array.from({ length: 5 }, () => api.post(`/purchases/${po.body.id}/receipts`, { items: [{ purchaseOrderItemId: itemId, quantity: '4' }] })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.code === 'OVER_RECEIPT')).toBe(true);
    const det = (await api.get(`/purchases/${po.body.id}`)).body;
    expect(det.items[0].receivedBaseQuantity).toBe('192'); // 8 CX × 24
    expect(det.payables).toHaveLength(2);
  });

  it('5 baixas simultâneas de 40 num título de 100: só 2 passam, saldo da conta consistente', async () => {
    const bank = (await api.get('/finance/accounts')).body.find((a: any) => a.type === 'BANK');
    const before = Number(bank.balance);
    const rec = await api.post('/finance/receivables', { description: 'Concorrência', amount: '100', firstDueDate: new Date(Date.now() + 86400_000).toISOString() });
    const id = rec.body[0].id;
    const results = await Promise.all(Array.from({ length: 5 }, () => api.post(`/finance/titles/receivables/${id}/settle`, { accountId: bank.id, principal: '40' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    const t = (await api.get(`/finance/titles/receivables/${id}`)).body;
    expect(t.receivedAmount).toBe('80');
    const after = Number((await api.get('/finance/accounts')).body.find((a: any) => a.id === bank.id).balance);
    expect(after - before).toBeCloseTo(80, 2);
    // Livro da conta = saldo
    const prisma = app.get(PrismaService);
    const agg = await prisma.bankMovement.aggregate({ where: { tenantId, financialAccountId: bank.id }, _sum: { amount: true } });
    expect(Number(agg._sum.amount)).toBeCloseTo(after, 2);
  });
});
