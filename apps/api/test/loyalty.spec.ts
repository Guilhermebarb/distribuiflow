/**
 * Fidelidade (cashback): ganha em venda com cliente; usa como desconto (limite de saldo e % máximo);
 * cancelamento/devolução estornam; vencimento por inatividade; isolamento entre empresas.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp, uid } from './helpers';

describe('Fidelidade e cashback', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let productId: string;
  let customerId: string;
  const bal = async (id = customerId) => (await api.get(`/loyalty/customers/${id}`)).body.balance;
  const sell = (body: any) => api.post('/sales/checkout', { idempotencyKey: key(), ...body });

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    api = r.api; tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 5 })); // R$ 4,00/UN
    customerId = (await api.post('/customers', { name: `Cliente ${uid()}`, type: 'PF' })).body.id;
  });
  afterAll(async () => { await app.close(); });

  it('desligado não gera nada; ligado gera % da venda e aparece no comprovante', async () => {
    await sell({ customerId, items: [{ productId, unitCode: 'UN', quantity: '10' }], payments: [{ method: 'CASH', amount: '40' }] });
    expect(await bal()).toBe('0');
    expect((await api.put('/loyalty', { enabled: true, percent: 5, maxRedeemPercent: 50, expiryDays: 90 })).status).toBe(200);
    const s = (await sell({ customerId, items: [{ productId, unitCode: 'UN', quantity: '25' }], payments: [{ method: 'CASH', amount: '100' }] })).body;
    expect(await bal()).toBe('5');
    const rc = (await api.get(`/sales/${s.id}/receipt`)).body.text;
    expect(rc).toContain('Cashback ganho');
    expect(rc).toContain('Saldo de cashback');
    // Sem cliente: não gera
    await sell({ items: [{ productId, unitCode: 'UN', quantity: '5' }], payments: [{ method: 'CASH', amount: '20' }] });
    expect((await api.get('/loyalty')).body.summary.earned).toBe('5');
  });

  it('usar cashback: vira desconto, respeita saldo e % máximo, e não esbarra no limite de desconto', async () => {
    // saldo 5; compra de 8 → máx 50% = 4
    let r = await sell({ customerId, cashbackAmount: '4.5', items: [{ productId, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'CASH', amount: '3.5' }] });
    expect(r.body.code).toBe('LOYALTY_MAX');
    r = await sell({ customerId, cashbackAmount: '6', items: [{ productId, unitCode: 'UN', quantity: '10' }], payments: [{ method: 'CASH', amount: '34' }] });
    expect(r.body.code).toBe('LOYALTY_BALANCE');
    r = await sell({ cashbackAmount: '1', items: [{ productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '3' }] });
    expect(r.body.code).toBe('CUSTOMER_REQUIRED');
    // 4 de cashback em compra de 8 = 50% de desconto (acima do limite do operador), aceito por ser cashback
    r = await sell({ customerId, cashbackAmount: '4', items: [{ productId, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'CASH', amount: '4' }] });
    expect(r.status).toBe(201);
    expect(r.body.total).toBe('4');
    expect(r.body.discountTotal).toBe('4');
    // saldo: 5 - 4 + 5% de 4 (0,20) = 1,20
    expect(await bal()).toBe('1.2');
    // Cancelar devolve o usado e tira o ganho
    expect((await api.post(`/sales/${r.body.id}/cancel`, { reason: 'Cliente desistiu' })).status).toBeLessThan(300);
    expect(await bal()).toBe('5');
  });

  it('devolução estorna na proporção; extrato e ajuste manual', async () => {
    const s = (await sell({ customerId, items: [{ productId, unitCode: 'UN', quantity: '10' }], payments: [{ method: 'CASH', amount: '40' }] })).body;
    expect(await bal()).toBe('7'); // +2
    await api.post(`/sales/${s.id}/returns`, { reason: 'Devolveu metade', refundMethod: 'CASH', items: [{ saleItemId: s.items[0].id, baseQuantity: '5' }] });
    expect(await bal()).toBe('6'); // -1
    await api.post(`/sales/${s.id}/returns`, { reason: 'Devolveu o resto', refundMethod: 'CASH', items: [{ saleItemId: s.items[0].id, baseQuantity: '5' }] });
    expect(await bal()).toBe('5'); // -1 (nunca mais que o ganho)
    expect((await api.post(`/loyalty/customers/${customerId}/adjust`, { amount: '-10', note: 'Teste' })).body.code).toBe('LOYALTY_BALANCE');
    expect((await api.post(`/loyalty/customers/${customerId}/adjust`, { amount: '2.5', note: 'Bônus de aniversário' })).body.balance).toBe('7.5');
    const st = (await api.get(`/loyalty/customers/${customerId}`)).body;
    expect(st.entries.map((e: any) => e.type)).toEqual(expect.arrayContaining(['EARN', 'REDEEM', 'REVERSAL', 'ADJUST']));
  });

  it('saldo vence sem comprar; outra empresa não vê', async () => {
    await prisma.loyaltyEntry.updateMany({ where: { tenantId, customerId }, data: { createdAt: new Date(Date.now() - 100 * 86400_000) } });
    expect(await bal()).toBe('0');
    const exp = await prisma.loyaltyEntry.findFirst({ where: { tenantId, customerId, type: 'EXPIRE' } });
    expect(exp?.amount.toString()).toBe('-7.5');
    const other = await registerCompany();
    expect((await other.api.get(`/loyalty/customers/${customerId}`)).status).toBe(404);
  });
});
