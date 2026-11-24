/**
 * Entregas e rotas: montagem, saída, registro pelo entregador (só as próprias), acerto no caixa
 * (vendas, a prazo, diferença de dinheiro) e volta para a fila do que não foi entregue.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp, userWithRole } from './helpers';

const addr = { street: 'Rua das Flores', addressNumber: '100', district: 'Centro', city: 'Belo Horizonte', state: 'MG' };

describe('Entregas e rotas', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let productId: string;
  let driver: Api;
  let driverId: string;
  let other: Api;
  let customerId: string;
  const order = async (p: Record<string, any> = {}) => {
    const r = await api.post('/orders', { channel: 'PHONE', customerName: 'Cliente', deliveryType: 'DELIVERY', address: addr, items: [{ productId, unitCode: 'UN', quantity: '5' }], deliveryFee: '5', paymentMethod: 'CASH', idempotencyKey: key(), confirm: true, ...p });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    return r.body;
  };

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany(undefined, undefined, 'pro');
    api = r.api; tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 2 })); // 48 UN a R$ 4,00
    driver = await userWithRole(api, 'driver');
    other = await userWithRole(api, 'driver');
    driverId = (await driver.get('/auth/me')).body.user.id;
    customerId = (await api.post('/customers', { name: 'Mercearia Boa', creditLimit: '1000', paymentTermsDays: 15 })).body.id;
  });
  afterAll(async () => { await app.close(); });

  it('entregas e rotas são dos planos Pro e Business: no Essencial não monta rota', async () => {
    const e = await registerCompany();
    const r = await e.api.post('/deliveries/routes', { orderIds: ['x'] });
    expect(r.status).toBe(403);
    expect(r.body.message).toContain('Pro e Business');
  });

  it('entregador só vê as próprias entregas; não acessa pedidos nem a montagem', async () => {
    expect((await driver.get('/orders')).status).toBe(403);
    expect((await driver.get('/deliveries/available')).status).toBe(403);
    expect((await driver.get('/deliveries/mine')).body).toEqual([]);
    const drivers = (await api.get('/deliveries/drivers')).body;
    expect(drivers.find((d: any) => d.id === driverId)).toMatchObject({ isDriver: true, role: 'Entregador' });
  });

  it('rota completa: montagem, saída, entregas na rua, acerto no caixa e volta para a fila', async () => {
    const a = await order({ paymentMethod: 'CASH', changeFor: '50' });
    const b = await order({ paymentMethod: 'PIX' });
    const c = await order({ paymentMethod: 'ON_ACCOUNT', customerId });
    const f = await order({ paymentMethod: 'CASH' });
    const pickup = await order({ deliveryType: 'PICKUP', address: undefined });
    const novo = await order({ confirm: false });
    const avail = (await api.get('/deliveries/available')).body.map((o: any) => o.id);
    expect(avail).toEqual(expect.arrayContaining([a.id, b.id, c.id, f.id]));
    expect(avail).not.toContain(pickup.id);
    expect(avail).not.toContain(novo.id);
    expect((await api.post('/deliveries/routes', { orderIds: [pickup.id] })).body.code).toBe('ORDER_PICKUP');

    let route = (await api.post('/deliveries/routes', { orderIds: [a.id, b.id, c.id, f.id], vehicle: 'Fiorino ABC1D23' })).body;
    expect(route).toMatchObject({ number: 1, status: 'PLANNED', totals: { stops: 4, value: '100' } });
    expect(route.load).toEqual([expect.objectContaining({ quantity: '20', unitCode: 'UN' })]); // carga somada
    expect((await api.post('/deliveries/routes', { orderIds: [a.id] })).body.code).toBe('ORDER_IN_ROUTE');
    expect((await api.post(`/deliveries/routes/${route.id}/start`)).body.code).toBe('DRIVER_REQUIRED');
    route = (await api.patch(`/deliveries/routes/${route.id}`, { driverId })).body;
    // Entregador vê a rota, mas só registra depois da saída
    const mine = (await driver.get('/deliveries/mine')).body;
    expect(mine).toHaveLength(1);
    expect(mine[0].stops[0].order).toMatchObject({ number: a.number, street: 'Rua das Flores', changeFor: '50' });
    const stop = (o: any) => route.stops.find((s: any) => s.order.id === o.id).id;
    expect((await driver.post(`/deliveries/stops/${stop(a)}/deliver`, { payments: [{ method: 'CASH', amount: '25' }] })).body.code).toBe('ROUTE_NOT_STARTED');

    route = (await api.post(`/deliveries/routes/${route.id}/start`)).body;
    expect(route.status).toBe('IN_PROGRESS');
    expect((await api.get(`/orders/${a.id}`)).body.status).toBe('OUT_FOR_DELIVERY');
    expect((await api.patch(`/deliveries/routes/${route.id}`, { orderIds: [a.id] })).body.code).toBe('ROUTE_STARTED');

    // Outro entregador não mexe nesta rota
    expect((await other.post(`/deliveries/stops/${stop(a)}/deliver`, { payments: [{ method: 'CASH', amount: '25' }] })).status).toBe(403);
    // Total precisa bater
    expect((await driver.post(`/deliveries/stops/${stop(a)}/deliver`, { payments: [{ method: 'CASH', amount: '20' }] })).body.code).toBe('PAYMENT_TOTAL');
    await driver.post(`/deliveries/stops/${stop(a)}/deliver`, { payments: [{ method: 'CASH', amount: '25', cashReceived: '50' }], receiverName: 'João', latitude: -19.92, longitude: -43.94 });
    await driver.post(`/deliveries/stops/${stop(b)}/deliver`, { payments: [{ method: 'PIX', amount: '25' }] });
    // C: engano, desfaz e registra a prazo
    await driver.post(`/deliveries/stops/${stop(c)}/fail`, { reason: 'Cliente ausente' });
    await driver.post(`/deliveries/stops/${stop(c)}/reopen`);
    await driver.post(`/deliveries/stops/${stop(c)}/deliver`, { payments: [], onAccount: true });
    // Acerto antes de terminar
    expect((await api.post(`/deliveries/routes/${route.id}/settle`, { cashReceived: '20' })).body.code).toBe('ROUTE_NOT_RETURNED');
    route = (await driver.post(`/deliveries/stops/${stop(f)}/fail`, { reason: 'Estabelecimento fechado' })).body;
    expect(route).toMatchObject({ status: 'RETURNED', totals: { delivered: 3, failed: 1, pending: 0, cash: '25' } });

    // Acerto: entregador devolveu R$ 20 em dinheiro (faltaram R$ 5)
    route = (await api.post(`/deliveries/routes/${route.id}/settle`, { cashReceived: '20', failed: 'requeue' })).body;
    expect(route).toMatchObject({ status: 'SETTLED', cashExpected: '25', cashReceived: '20', cashDifference: '-5' });
    for (const o of [a, b, c]) {
      const got = (await api.get(`/orders/${o.id}`)).body;
      expect(got.status).toBe('DELIVERED');
      expect(got.saleId).toBeTruthy();
    }
    const saleA = (await api.get(`/sales/${(await api.get(`/orders/${a.id}`)).body.saleId}`)).body;
    expect(saleA.payments[0]).toMatchObject({ methodCode: 'CASH', changeGiven: '25' });
    const rec = await prisma.accountReceivable.findMany({ where: { tenantId, customerId } });
    expect(rec).toHaveLength(1);
    expect(rec[0].amount.toString()).toBe('25');
    expect((await api.get(`/orders/${f.id}`)).body.status).toBe('CONFIRMED'); // volta para a fila
    expect((await api.get('/deliveries/available')).body.map((o: any) => o.id)).toContain(f.id);
    expect((await api.get('/stock/balances')).body.items[0]).toMatchObject({ quantity: '33', reserved: '10' }); // 48 - 15 vendidos; F e "novo"... reservas de F e pickup
    // Repetir o acerto não duplica
    expect((await api.post(`/deliveries/routes/${route.id}/settle`, { cashReceived: '20' })).body.status).toBe('SETTLED');
    expect(await prisma.sale.count({ where: { tenantId, orderId: { in: [a.id, b.id, c.id] } } })).toBe(3);
    expect((await driver.get('/deliveries/mine')).body).toEqual([]);
  });

  it('cancelar rota que já saiu devolve os pedidos para a fila', async () => {
    const o = await order();
    let r = (await api.post('/deliveries/routes', { orderIds: [o.id], driverId })).body;
    r = (await api.post(`/deliveries/routes/${r.id}/start`)).body;
    expect((await api.get(`/orders/${o.id}`)).body.status).toBe('OUT_FOR_DELIVERY');
    r = (await api.post(`/deliveries/routes/${r.id}/cancel`)).body;
    expect(r.status).toBe('CANCELLED');
    expect((await api.get(`/orders/${o.id}`)).body.status).toBe('CONFIRMED');
    expect((await api.get('/deliveries/routes?status=open')).body.find((x: any) => x.id === r.id)).toBeUndefined();
  });
  it('comprovante de entrega: foto e assinatura privadas, vistas só pela empresa', async () => {
    const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');
    const jpg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
    const o = await order({ paymentMethod: 'PIX' });
    let route = (await api.post('/deliveries/routes', { orderIds: [o.id], driverId })).body;
    route = (await api.post(`/deliveries/routes/${route.id}/start`)).body;
    const stopId = route.stops[0].id;
    // Assinatura inválida: nada é gravado (nem a foto válida)
    const files0 = await prisma.storedFile.count({ where: { tenantId } });
    const bad = await driver.post(`/deliveries/stops/${stopId}/deliver`, { payments: [{ method: 'PIX', amount: route.stops[0].order.total }], photo: jpg, signature: 'data:image/png;base64,YWJj' });
    expect(bad.body.code).toBe('INVALID_IMAGE');
    expect(await prisma.storedFile.count({ where: { tenantId } })).toBe(files0);
    const r = await driver.post(`/deliveries/stops/${stopId}/deliver`, { payments: [{ method: 'PIX', amount: route.stops[0].order.total }], receiverName: 'Seu João', photo: jpg, signature: png });
    expect(r.status).toBe(200);
    const st = await prisma.deliveryStop.findUniqueOrThrow({ where: { id: stopId } });
    expect(st.proofPhotoKey).toMatch(/\.jpg$/);
    expect(st.signatureKey).toMatch(/\.png$/);

    const photo = await api.get(`/deliveries/stops/${stopId}/proof/photo`);
    expect(photo.status).toBe(200);
    expect(photo.headers['content-type']).toContain('image/jpeg');
    expect(photo.headers['cache-control']).toContain('no-store');
    expect((await driver.get(`/deliveries/stops/${stopId}/proof/signature`)).status).toBe(200);
    // Outro entregador e outra empresa não veem; a rota pública de fotos de produto também não serve
    expect((await other.get(`/deliveries/stops/${stopId}/proof/photo`)).status).toBe(403);
    const stranger = await registerCompany();
    expect((await stranger.api.get(`/deliveries/stops/${stopId}/proof/photo`)).status).toBe(404);
    expect((await api.get(`/files/${st.proofPhotoKey}`)).status).toBe(404);

    // Reabrir a entrega descarta o comprovante
    await driver.post(`/deliveries/stops/${stopId}/reopen`, {});
    const after = await prisma.deliveryStop.findUniqueOrThrow({ where: { id: stopId } });
    expect(after.proofPhotoKey).toBeNull();
    expect(await prisma.storedFile.count({ where: { key: { in: [st.proofPhotoKey!, st.signatureKey!] } } })).toBe(0);
  });
});
