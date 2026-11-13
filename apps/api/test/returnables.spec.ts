/**
 * Vasilhames (cascos com clientes) e comodato de equipamentos.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp, uid } from './helpers';

describe('Vasilhames e comodato', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let productId: string;
  let customerId: string;
  let bottle: string;
  const sell = (body: any) => api.post('/sales/checkout', { idempotencyKey: key(), ...body });
  const owed = async () => (await api.get(`/containers/customers/${customerId}`)).body.balances.find((b: any) => b.containerTypeId === bottle)?.quantity ?? '0';

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    api = r.api; tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 5 })); // R$ 4,00/UN
    customerId = (await api.post('/customers', { name: `Bar ${uid()}`, type: 'PF' })).body.id;
  });
  afterAll(async () => { await app.close(); });

  it('cadastra vasilhame e vincula ao produto', async () => {
    const t = await api.post('/containers/types', { name: 'Garrafa 600ml', depositPrice: '1.50' });
    expect(t.status).toBe(201);
    bottle = t.body.id;
    expect((await api.post('/containers/types', { name: 'Garrafa 600ml', depositPrice: '1' })).body.code).toBe('DUPLICATE');
    expect((await api.put(`/containers/products/${productId}`, { containerTypeId: bottle, containerQty: '1' })).status).toBe(200);
    const types = (await api.get('/containers/types')).body;
    expect(types[0].products.map((p: any) => p.id)).toEqual([productId]);
  });

  it('venda: troca completa sem cliente; faltando casco exige cliente e vira saldo; comprovante mostra', async () => {
    expect((await sell({ items: [{ productId, unitCode: 'UN', quantity: '6' }], payments: [{ method: 'CASH', amount: '24' }] })).status).toBe(201);
    let r = await sell({ containerReturns: [{ containerTypeId: bottle, quantity: '4' }], items: [{ productId, unitCode: 'UN', quantity: '6' }], payments: [{ method: 'CASH', amount: '24' }] });
    expect(r.body.code).toBe('CUSTOMER_REQUIRED');
    r = await sell({ customerId, containerReturns: [{ containerTypeId: bottle, quantity: '4' }], items: [{ productId, unitCode: 'UN', quantity: '10' }], payments: [{ method: 'CASH', amount: '40' }] });
    expect(r.status).toBe(201);
    expect(await owed()).toBe('6');
    const rc = (await api.get(`/sales/${r.body.id}/receipt`)).body.text;
    expect(rc).toContain('levou 10, devolveu 4');
    expect(rc).toContain('Saldo de cascos com o cliente: 6');
    // Devolver mais vazios do que deve: bloqueia
    r = await sell({ customerId, containerReturns: [{ containerTypeId: bottle, quantity: '20' }], items: [{ productId, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'CASH', amount: '8' }] });
    expect(r.body.code).toBe('CONTAINER_EXCESS');
    // Devolveu 2 a mais que levou: abate o saldo
    r = await sell({ customerId, containerReturns: [{ containerTypeId: bottle, quantity: '4' }], items: [{ productId, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'CASH', amount: '8' }] });
    expect(r.status).toBe(201);
    expect(await owed()).toBe('4');
    // Cancelar a venda desfaz o efeito (volta a dever 6)
    await api.post(`/sales/${r.body.id}/cancel`, { reason: 'Lançada errada' });
    expect(await owed()).toBe('6');
    expect((await api.get('/containers/balances')).body[0]).toMatchObject({ quantity: '6', depositValue: '9' });
  });

  it('devolução de produto abate o casco; receber e cobrar cascos', async () => {
    const s = (await sell({ customerId, containerReturns: [], items: [{ productId, unitCode: 'UN', quantity: '3' }], payments: [{ method: 'CASH', amount: '12' }] })).body;
    expect(await owed()).toBe('9');
    await api.post(`/sales/${s.id}/returns`, { reason: 'Devolveu 1', refundMethod: 'CASH', items: [{ saleItemId: s.items[0].id, baseQuantity: '1' }] });
    expect(await owed()).toBe('8');
    expect((await api.post(`/containers/customers/${customerId}/receive`, { containerTypeId: bottle, quantity: '20' })).body.code).toBe('CONTAINER_EXCESS');
    expect((await api.post(`/containers/customers/${customerId}/receive`, { containerTypeId: bottle, quantity: '5' })).status).toBe(201);
    expect(await owed()).toBe('3');
    const ch = await api.post(`/containers/customers/${customerId}/charge`, { containerTypeId: bottle, quantity: '2', dueDays: 7 });
    expect(ch.status).toBe(201);
    const rec = await prisma.accountReceivable.findUniqueOrThrow({ where: { id: ch.body.receivableId } });
    expect(rec.amount.toString()).toBe('3');
    expect(rec.customerId).toBe(customerId);
    expect(await owed()).toBe('1');
  });

  it('comodato: empresta, um cliente por vez, consumo mínimo, termo e devolução', async () => {
    const a = (await api.post('/assets', { code: 'fz-01', name: 'Freezer horizontal 400L', serial: 'SN123', value: '3500' })).body;
    expect(a.code).toBe('FZ-01');
    expect((await api.post('/assets', { code: 'FZ-01', name: 'Outro', value: '1' })).body.code).toBe('DUPLICATE');
    const loan = await api.post(`/assets/${a.id}/loan`, { customerId, minMonthlyPurchase: '1000', notes: 'Somente cerveja' });
    expect(loan.status).toBe(201);
    const other = (await api.post('/customers', { name: `Outro ${uid()}`, type: 'PF' })).body.id;
    expect((await api.post(`/assets/${a.id}/loan`, { customerId: other })).body.code).toBe('ASSET_UNAVAILABLE');
    const list = (await api.get('/assets')).body;
    expect(list[0].loan).toMatchObject({ customerId, belowMinimum: true });
    expect(Number(list[0].loan.monthPurchases)).toBeGreaterThan(0);
    expect((await api.get(`/assets/customer/${customerId}`)).body).toHaveLength(1);
    const term = (await api.get(`/assets/loans/${loan.body.id}/term`)).body.text;
    expect(term).toContain('TERMO DE COMODATO');
    expect(term).toContain('FZ-01');
    expect(term).toContain('R$ 1.000,00');
    expect((await api.post(`/assets/loans/${loan.body.id}/return`, { status: 'MAINTENANCE', returnNotes: 'Borracha da tampa gasta' })).status).toBe(200);
    expect((await api.get('/assets')).body[0]).toMatchObject({ status: 'MAINTENANCE', loan: null });
    expect((await api.get(`/assets/${a.id}/history`)).body).toHaveLength(1);
    // Isolamento
    const o = await registerCompany();
    expect((await o.api.get('/assets')).body).toEqual([]);
    expect((await o.api.get('/containers/balances')).body).toEqual([]);
    expect((await o.api.post(`/assets/${a.id}/loan`, { customerId })).status).toBe(404);
    expect(await prisma.asset.count({ where: { tenantId } })).toBe(1);
  });
});
