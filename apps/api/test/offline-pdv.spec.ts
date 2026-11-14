/**
 * PDV sem internet: catálogo local (sem custo), venda registrada depois com a hora real, preço mostrado ao
 * cliente honrado (divergência marcada), estoque pode ficar negativo (a mercadoria já saiu), reenvio não duplica,
 * e o que não é permitido offline (Pix integrado, crediário, comanda) é recusado.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp } from './helpers';

describe('PDV sem internet', () => {
  let prisma: PrismaService;
  let api: Api;
  let productId: string;
  const stock = async () => Number((await prisma.stockBalance.findFirstOrThrow({ where: { productId } })).quantity);

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    api = r.api;
    ({ productId } = await setupStore(api, { boxes: 1 })); // 24 UN a R$ 4,00
  });
  afterAll(async () => { await app.close(); });

  it('catálogo para guardar no caixa: produtos, embalagens, códigos, promoções — sem custo', async () => {
    await api.post('/promotions', { name: 'Happy hour', productId, kind: 'PRICE', price: '3.50', endsAt: new Date(Date.now() + 86400_000).toISOString() });
    const c = (await api.get('/products/offline-catalog')).body;
    const p = c.products.find((x: any) => x.id === productId);
    expect(p).toMatchObject({ stock: '24' });
    expect(p.units.map((u: any) => u.code)).toEqual(expect.arrayContaining(['UN', 'CX']));
    expect(p.barcodes.length).toBeGreaterThan(0);
    expect(p.costPrice).toBeUndefined();
    expect(p.marginPercent).toBeUndefined();
    expect(c.promotions[0]).toMatchObject({ productId, price: '3.5' });
    expect(c.maxDiscountPercent).toBeDefined();
  });

  it('registra depois com a hora real, honra o preço mostrado (marcando a divergência) e deixa o estoque negativo', async () => {
    const at = new Date(Date.now() - 2 * 3600_000).toISOString();
    const idem = key();
    const body = {
      idempotencyKey: idem, items: [{ productId, unitCode: 'UN', quantity: '30' }], payments: [{ method: 'CASH', amount: '120' }],
      offline: { at, ref: 'CX1-0001', unitPrices: ['4.00'] }, // caixa estava com o catálogo antigo (sem a promoção)
    };
    const s = await api.post('/sales/checkout', body);
    expect(s.status).toBe(201);
    expect(s.body).toMatchObject({ total: '120', offlineRef: 'CX1-0001' });
    expect(new Date(s.body.completedAt).toISOString()).toBe(at);
    expect(s.body.offlineFlags).toEqual([expect.objectContaining({ kind: 'PRICE', offline: '4', system: '3.5' })]);
    expect(await stock()).toBe(-6);
    // Reenvio da fila (internet oscilou): não duplica
    const again = await api.post('/sales/checkout', body);
    expect(again.body.id).toBe(s.body.id);
    expect(await stock()).toBe(-6);
  });

  it('recusa o que não é possível sem internet e datas fora do período', async () => {
    const base = { items: [{ productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '4' }] };
    expect((await api.post('/sales/checkout', { ...base, idempotencyKey: key(), payments: [{ method: 'PIX', amount: '4', pixChargeId: 'x' }], offline: { at: new Date().toISOString(), ref: 'CX1-2', unitPrices: ['4'] } })).body.code).toBe('OFFLINE_NOT_ALLOWED');
    expect((await api.post('/sales/checkout', { ...base, idempotencyKey: key(), offline: { at: new Date().toISOString(), ref: 'CX1-3', unitPrices: [] } })).body.code).toBe('OFFLINE_PRICES');
    expect((await api.post('/sales/checkout', { ...base, idempotencyKey: key(), offline: { at: new Date(Date.now() - 20 * 86400_000).toISOString(), ref: 'CX1-4', unitPrices: ['4'] } })).status).toBe(400);
    // Venda normal continua bloqueando estoque insuficiente
    expect((await api.post('/sales/checkout', { ...base, idempotencyKey: key(), payments: [{ method: 'CASH', amount: '3.50' }] })).body.code).toBe('INSUFFICIENT_STOCK');
  });
});
