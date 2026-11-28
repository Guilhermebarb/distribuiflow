/**
 * Gás e água na entrega: o entregador informa os vazios recebidos em cada parada; o acerto da rota leva esse
 * número para a venda (estoque de vazios da empresa e saldo de cascos do cliente).
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, startApp, userWithRole } from './helpers';

const addr = { street: 'Rua das Flores', addressNumber: '100', district: 'Centro', city: 'Brasília', state: 'DF' };

describe('Vazios na entrega', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let driver: Api;
  let driverId: string;
  let gas: string;
  let p13: string;
  let customerId: string;
  const order = async (p: Record<string, any>) => {
    const r = await api.post('/orders', { channel: 'PHONE', customerName: 'Cliente', deliveryType: 'DELIVERY', address: addr, items: [{ productId: gas, unitCode: 'UN', quantity: '2' }], paymentMethod: 'CASH', idempotencyKey: key(), confirm: true, ...p });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    return r.body;
  };
  const empties = async () => (await api.get('/containers/stock')).body.find((t: any) => t.containerTypeId === p13).empty;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany(undefined, undefined, 'pro');
    api = r.api; tenantId = r.tenantId;
    await prisma.company.update({ where: { tenantId }, data: { segment: 'Gás e água' } });
    await api.post('/onboarding/sample-data');
    gas = (await prisma.product.findFirstOrThrow({ where: { tenantId, sku: 'EXEMPLO-GAS-P13' } })).id;
    p13 = (await prisma.product.findUniqueOrThrow({ where: { id: gas } })).containerTypeId!;
    // Os pedidos de exemplo não entram nesta rota
    driver = await userWithRole(api, 'driver');
    driverId = (await driver.get('/auth/me')).body.user.id;
    customerId = (await api.post('/customers', { name: 'Dona Maria', type: 'PF' })).body.id;
    const regs = await api.get('/cash/registers');
    await api.post('/cash/sessions', { cashRegisterId: regs.body[0].id, openingAmount: '100.00' });
  });
  afterAll(async () => { await app.close(); });

  it('entregador informa vazios; acerto usa o número (estoque e saldo do cliente)', async () => {
    const a = await order({ customerId }); // devolve só 1 de 2
    const b = await order({}); // sem cliente: troca completa
    let route = (await api.post('/deliveries/routes', { orderIds: [a.id, b.id] })).body;
    const stopA = route.stops.find((s: any) => s.order.id === a.id);
    expect(stopA.containers).toEqual([expect.objectContaining({ containerTypeId: p13, quantity: '2' })]);
    await api.patch(`/deliveries/routes/${route.id}`, { driverId });
    route = (await api.post(`/deliveries/routes/${route.id}/start`)).body;
    const stop = (o: any) => route.stops.find((s: any) => s.order.id === o.id).id;

    // Sem cliente no pedido, não pode faltar vazio
    expect((await driver.post(`/deliveries/stops/${stop(b)}/deliver`, { payments: [{ method: 'CASH', amount: '240' }], containerReturns: [{ containerTypeId: p13, quantity: '1' }] })).body.code).toBe('CUSTOMER_REQUIRED');
    // Vasilhame que o pedido não leva
    const g20 = (await api.get('/containers/types')).body.find((t: any) => t.name.startsWith('Galão')).id;
    expect((await driver.post(`/deliveries/stops/${stop(a)}/deliver`, { payments: [{ method: 'CASH', amount: '240' }], containerReturns: [{ containerTypeId: g20, quantity: '1' }] })).body.code).toBe('INVALID_CONTAINER');

    await driver.post(`/deliveries/stops/${stop(a)}/deliver`, { payments: [{ method: 'CASH', amount: '240' }], containerReturns: [{ containerTypeId: p13, quantity: '1' }] });
    route = (await driver.post(`/deliveries/stops/${stop(b)}/deliver`, { payments: [{ method: 'CASH', amount: '240' }] })).body;
    expect(route.empties).toEqual([expect.objectContaining({ containerTypeId: p13, expected: 4, received: 3 })]);

    const before = Number(await empties());
    route = (await api.post(`/deliveries/routes/${route.id}/settle`, { cashReceived: '480' })).body;
    expect(route.status).toBe('SETTLED');
    expect(Number(await empties())).toBe(before + 3);
    const bal = (await api.get(`/containers/customers/${customerId}`)).body.balances;
    expect(bal).toEqual([expect.objectContaining({ containerTypeId: p13, quantity: '1' })]);
  });
});
