/**
 * Vários depósitos (limite do plano), caixa ligado a depósito, transferência e lotes com validade (FEFO).
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp } from './helpers';

const days = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const addr = { street: 'Rua A', addressNumber: '1', district: 'Centro', city: 'BH', state: 'MG' };

async function balanceIn(api: Api, productId: string, warehouseId: string) {
  const row = (await api.get(`/stock/balances?warehouseId=${warehouseId}&pageSize=200`)).body.items.find((r: any) => r.productId === productId);
  return row ? { quantity: row.quantity, reserved: row.reserved } : { quantity: '0', reserved: '0' };
}

describe('Depósitos, transferências e lotes', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  it('limite de depósitos pelo plano; padrão único; não desativa com estoque', async () => {
    const ess = await registerCompany();
    expect((await ess.api.post('/stock/warehouses', { name: 'Loja 2' })).body.code).toBe('PLAN_UNIT_LIMIT');

    const r = await registerCompany(undefined, undefined, 'business'); // até 3
    const w2 = (await r.api.post('/stock/warehouses', { name: 'Loja Centro' })).body;
    await r.api.post('/stock/warehouses', { name: 'Depósito Norte' });
    expect((await r.api.post('/stock/warehouses', { name: 'Quarta' })).body.code).toBe('PLAN_UNIT_LIMIT');
    const list = (await r.api.get('/stock/warehouses')).body;
    expect(list).toMatchObject({ maxActive: 3 });
    const def = list.items.find((w: any) => w.isDefault);
    expect((await r.api.patch(`/stock/warehouses/${def.id}`, { active: false })).body.code).toBe('DEFAULT_WAREHOUSE');
    await r.api.patch(`/stock/warehouses/${w2.id}`, { isDefault: true });
    const after = (await r.api.get('/stock/warehouses')).body.items;
    expect(after.filter((w: any) => w.isDefault).map((w: any) => w.id)).toEqual([w2.id]);
  });

  it('transferência leva quantidade e custo, respeita reservas e é idempotente; caixa vende do seu depósito', async () => {
    const r = await registerCompany(undefined, undefined, 'business');
    const { productId } = await setupStore(r.api); // 240 UN no depósito padrão, custo 2,00; caixa aberto
    const whs = (await r.api.get('/stock/warehouses')).body.items;
    const main = whs.find((w: any) => w.isDefault);
    const loja = (await r.api.post('/stock/warehouses', { name: 'Loja Centro' })).body;

    const k = key();
    const t = await r.api.post('/stock/transfers', { fromWarehouseId: main.id, toWarehouseId: loja.id, items: [{ productId, quantity: '100' }], idempotencyKey: k });
    expect(t.status).toBe(201);
    expect((await r.api.post('/stock/transfers', { fromWarehouseId: main.id, toWarehouseId: loja.id, items: [{ productId, quantity: '100' }], idempotencyKey: k })).body.id).toBe(t.body.id);
    expect(await balanceIn(r.api, productId, main.id)).toMatchObject({ quantity: '140' });
    expect(await balanceIn(r.api, productId, loja.id)).toMatchObject({ quantity: '100' });
    const lojaBal = await app.get(PrismaService).stockBalance.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId: loja.id, productId } } });
    expect(lojaBal.avgCost.toString()).toBe('2');

    // Reserva de pedido no depósito padrão não pode ser levada embora
    const o = (await r.api.post('/orders', { channel: 'PHONE', customerName: 'Bar', deliveryType: 'DELIVERY', address: addr, items: [{ productId, unitCode: 'UN', quantity: '100' }], paymentMethod: 'CASH', idempotencyKey: key() })).body;
    await r.api.post(`/orders/${o.id}/status`, { status: 'CONFIRMED' });
    expect((await r.api.post('/stock/transfers', { fromWarehouseId: main.id, toWarehouseId: loja.id, items: [{ productId, quantity: '50' }] })).body.code).toBe('STOCK_RESERVED');
    expect((await r.api.post('/stock/transfers', { fromWarehouseId: loja.id, toWarehouseId: loja.id, items: [{ productId, quantity: '1' }] })).body.code).toBe('SAME_WAREHOUSE');

    // Caixa ligado à loja: a venda baixa de lá
    const reg = (await r.api.get('/cash/registers')).body[0];
    expect((await r.api.patch(`/stock/registers/${reg.id}`, { warehouseId: loja.id })).status).toBe(200);
    const s = await r.api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '10' }], payments: [{ method: 'CASH', amount: '40' }] });
    expect(s.status).toBe(201);
    expect(await balanceIn(r.api, productId, loja.id)).toMatchObject({ quantity: '90' });
    expect(await balanceIn(r.api, productId, main.id)).toMatchObject({ quantity: '140' });
    const hist = (await r.api.get('/stock/transfers')).body;
    expect(hist[0]).toMatchObject({ from: main.name, to: 'Loja Centro' });
  });

  it('lotes: entrada exige lote; venda consome o que vence primeiro sem usar vencido; devolução, transferência e perda por lote', async () => {
    const r = await registerCompany(undefined, undefined, 'business');
    await setupStore(r.api); // abre caixa
    const p = (await r.api.post('/products', { sku: `IOG-${key()}`, description: 'Iogurte 170g', baseUnit: 'UN', costPrice: '1.00', salePrice: '3.00', tracksLots: true })).body;
    const adj = (body: object) => r.api.post('/stock/adjustments', { productId: p.id, type: 'ADJUSTMENT_IN', reason: 'Entrada de teste', ...body });
    expect((await adj({ quantity: '5' })).body.code).toBe('LOT_REQUIRED');
    await adj({ quantity: '10', lotCode: 'a10', expiresAt: days(10) });
    await adj({ quantity: '10', lotCode: 'B40', expiresAt: days(40) });
    await adj({ quantity: '5', lotCode: 'VENCIDO', expiresAt: days(-1) });

    const sale = await r.api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId: p.id, unitCode: 'UN', quantity: '12' }], payments: [{ method: 'CASH', amount: '36' }] });
    expect(sale.status).toBe(201);
    const lots = async () => Object.fromEntries((await r.api.get(`/stock/lots?productId=${p.id}&includeEmpty=true`)).body.map((l: any) => [`${l.code}@${l.warehouse}`, l.quantity]));
    const whs = (await r.api.get('/stock/warehouses')).body.items;
    const main = whs.find((w: any) => w.isDefault);
    expect(await lots()).toMatchObject({ [`A10@${main.name}`]: '0', [`B40@${main.name}`]: '8', [`VENCIDO@${main.name}`]: '5' }); // FEFO, código em maiúsculas

    // Devolução de 3: volta para os lotes de onde saiu
    const items = (await r.api.get(`/sales/${sale.body.id}`)).body.items;
    expect((await r.api.post(`/sales/${sale.body.id}/returns`, { reason: 'Cliente devolveu', refundMethod: 'CASH', idempotencyKey: key(), items: [{ saleItemId: items[0].id, baseQuantity: '3' }] })).status).toBe(201);
    expect(await lots()).toMatchObject({ [`A10@${main.name}`]: '3' });

    // Transferência leva o lote junto
    const loja = (await r.api.post('/stock/warehouses', { name: 'Loja Sul' })).body;
    await r.api.post('/stock/transfers', { fromWarehouseId: main.id, toWarehouseId: loja.id, items: [{ productId: p.id, quantity: '4' }] });
    const l2 = await lots();
    expect(l2[`A10@${main.name}`]).toBe('0');
    expect(l2['A10@Loja Sul']).toBe('3');
    expect(l2['B40@Loja Sul']).toBe('1');

    // Perda do lote vencido, escolhendo o lote
    const venc = (await r.api.get(`/stock/lots?productId=${p.id}`)).body.find((l: any) => l.code === 'VENCIDO');
    expect(venc.daysToExpire).toBeLessThan(0);
    const exp = (await r.api.get('/reports/lots-expiring')).body;
    expect(exp.rows.some((x: any) => x.lot === 'VENCIDO' && x.days < 0)).toBe(true);
    expect((await r.api.post('/stock/adjustments', { productId: p.id, type: 'LOSS', quantity: '9', reason: 'Vencido', lotId: venc.lotId })).body.code).toBe('LOT_INSUFFICIENT');
    expect((await r.api.post('/stock/adjustments', { productId: p.id, type: 'LOSS', quantity: '5', reason: 'Lote vencido descartado', lotId: venc.lotId })).status).toBe(201);
    expect((await lots())[`VENCIDO@${main.name}`]).toBe('0');

    // Cancelar a venda devolve aos lotes originais (estorno espelha a saída)
    const sale2 = await r.api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId: p.id, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'CASH', amount: '6' }] });
    const before = await lots();
    await r.api.post(`/sales/${sale2.body.id}/cancel`, { reason: 'Lançada em duplicidade' });
    const after = await lots();
    expect(Number(after[`B40@${main.name}`])).toBe(Number(before[`B40@${main.name}`]) + 2);
  });
});
