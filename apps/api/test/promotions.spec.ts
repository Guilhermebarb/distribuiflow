/**
 * Promoções (período e quantidade, menor preço vence) e combos/kits (baixa e reserva dos componentes,
 * disponibilidade calculada, devolução e cancelamento devolvem os componentes).
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, raw, registerCompany, setupStore, startApp, uid } from './helpers';

describe('Promoções e combos', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let beer: string; // 24 UN, R$ 4,00/UN, caixa CX = 24
  let ice: string;
  let kit: string;
  const balance = async (productId: string) => (await prisma.stockBalance.findFirst({ where: { tenantId, productId } }))!;
  const quote = async (productId: string, unitCode: string, quantity: string) => (await api.post('/sales/quote', { items: [{ productId, unitCode, quantity }] })).body;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany(undefined, undefined, 'pro');
    api = r.api; tenantId = r.tenantId;
    ({ productId: beer } = await setupStore(api, { boxes: 2 })); // 48 UN
    ice = (await api.post('/products', { sku: `GELO-${uid()}`, description: 'Gelo 5kg', baseUnit: 'UN', costPrice: '3.00', salePrice: '8.00', ncm: '22019000' })).body.id;
    await api.post('/stock/adjustments', { productId: ice, type: 'ADJUSTMENT_IN', quantity: '10', unitCost: '3.00', reason: 'Estoque inicial' });
    kit = (await api.post('/products', { sku: `COMBO-${uid()}`, description: 'Combo churrasco', baseUnit: 'UN', costPrice: '0', salePrice: '50.00', ncm: '22030000' })).body.id;
  });
  afterAll(async () => { await app.close(); });

  it('promoção por período e por quantidade: vale o menor preço, só na vigência', async () => {
    const base = await quote(beer, 'UN', '1');
    expect(base.items?.[0]?.unitPrice ?? base.lines?.[0]?.unitPrice).toBeDefined();
    const priceOf = (q: any) => String(q.items?.[0]?.unitPrice ?? q.lines?.[0]?.unitPrice);
    expect(priceOf(base)).toBe('4');
    // Agendada para o futuro: ainda não vale
    const future = (await api.post('/promotions', { name: 'Black Friday', productId: beer, kind: 'PRICE', price: '3.00', startsAt: new Date(Date.now() + 86400_000).toISOString() })).body;
    expect(priceOf(await quote(beer, 'UN', '1'))).toBe('4');
    expect((await api.get('/promotions?status=SCHEDULED')).body.map((p: any) => p.id)).toContain(future.id);
    // Vigente
    await api.post('/promotions', { name: 'Semana da cerveja', productId: beer, kind: 'PRICE', price: '3.50', endsAt: new Date(Date.now() + 86400_000).toISOString() });
    expect(priceOf(await quote(beer, 'UN', '1'))).toBe('3.5');
    // Quantidade: leve 12 pague 10 → R$ 4 × 10/12 = 3,3333 por unidade a partir de 12
    expect((await api.post('/promotions', { name: 'Leve 12', productId: beer, kind: 'QTY', price: '3.3333', minBaseQty: '1' })).body.code).toBe('PROMO_QTY');
    await api.post('/promotions', { name: 'Leve 12 pague 10', productId: beer, kind: 'QTY', price: '3.3333', minBaseQty: '12' });
    expect(priceOf(await quote(beer, 'UN', '11'))).toBe('3.5');
    expect(priceOf(await quote(beer, 'UN', '12'))).toBe('3.33');
    expect(priceOf(await quote(beer, 'CX', '1'))).toBe('80'); // caixa: 24 × 3,3333
    // Venda no PDV usa o preço promocional
    const sale = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId: beer, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'CASH', amount: '7' }] });
    expect(sale.status).toBe(201);
    expect(sale.body.total).toBe('7');
    // Desativar volta ao normal
    for (const p of (await api.get(`/promotions?productId=${beer}`)).body) await api.patch(`/promotions/${p.id}`, { active: false });
    expect(priceOf(await quote(beer, 'UN', '1'))).toBe('4');
  });

  it('combo: componentes e disponibilidade; não aceita estoque próprio nem combo dentro de combo', async () => {
    expect((await api.put(`/products/${kit}/kit`, { components: [{ productId: kit, quantity: '1' }] })).body.code).toBe('KIT_SELF');
    const k = await api.put(`/products/${kit}/kit`, { components: [{ productId: beer, quantity: '12' }, { productId: ice, quantity: '1' }] });
    expect(k.body).toMatchObject({ isKit: true, available: '3' }); // 46 cervejas / 12 = 3; 10 gelos
    expect(k.body.estimatedCost).toBe('27'); // 12 × 2,00 + 3,00
    const other = (await api.post('/products', { sku: `C2-${uid()}`, description: 'Combo 2', baseUnit: 'UN', costPrice: '0', salePrice: '10', ncm: '22030000' })).body.id;
    expect((await api.put(`/products/${other}/kit`, { components: [{ productId: kit, quantity: '1' }] })).body.code).toBe('KIT_NESTED');
    expect((await api.post('/stock/adjustments', { productId: kit, type: 'ADJUSTMENT_IN', quantity: '1', unitCost: '1', reason: 'teste' })).body.code).toBe('KIT_NO_STOCK');
  });

  it('venda de combo baixa os componentes; cancelamento e devolução devolvem', async () => {
    const before = { beer: (await balance(beer)).quantity, ice: (await balance(ice)).quantity };
    const sale = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId: kit, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'PIX', amount: '100' }] });
    expect(sale.status).toBe(201);
    expect(sale.body.items[0]).toMatchObject({ description: 'Combo churrasco', quantity: '2', total: '100' });
    expect(Number(sale.body.costTotal)).toBeGreaterThan(0);
    expect((await balance(beer)).quantity.toString()).toBe(before.beer.minus(24).toString());
    expect((await balance(ice)).quantity.toString()).toBe(before.ice.minus(2).toString());
    // Devolução de 1 combo
    const ret = await api.post(`/sales/${sale.body.id}/returns`, { reason: 'Cliente devolveu 1 combo', refundMethod: 'CASH', items: [{ saleItemId: sale.body.items[0].id, baseQuantity: '1' }] });
    expect([200, 201]).toContain(ret.status);
    expect((await balance(beer)).quantity.toString()).toBe(before.beer.minus(12).toString());
    expect((await balance(ice)).quantity.toString()).toBe(before.ice.minus(1).toString());
    // Outra venda cancelada devolve tudo
    const s2 = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId: kit, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'PIX', amount: '50' }] });
    await api.post(`/sales/${s2.body.id}/cancel`, { reason: 'Venda lançada por engano' });
    expect((await balance(beer)).quantity.toString()).toBe(before.beer.minus(12).toString());
  });

  it('link de pedidos mostra o combo (pela disponibilidade dos componentes) e o preço de/por da promoção', async () => {
    await api.put('/settings', { orderLinkEnabled: true });
    const slug = (await api.get('/settings')).body.storeSlug;
    await api.post('/promotions', { name: 'Gelo em oferta', productId: ice, kind: 'PRICE', price: '6.00' });
    const cat = (await raw().get(`/api/public/store/${slug}`)).body;
    const combo = cat.products.find((p: any) => p.id === kit);
    expect(combo).toMatchObject({ isKit: true });
    expect(combo.maxBaseQuantity).toBeGreaterThan(0);
    const gelo = cat.products.find((p: any) => p.id === ice);
    expect(gelo.units[0]).toMatchObject({ price: '6', fromPrice: '8', promotion: 'Gelo em oferta' });
  });

  it('pedido de combo reserva os componentes; sem estoque de um componente, não confirma', async () => {
    const o = await api.post('/orders', { channel: 'PHONE', customerName: 'Bar', deliveryType: 'PICKUP', items: [{ productId: kit, unitCode: 'UN', quantity: '1' }], paymentMethod: 'CASH', idempotencyKey: key(), confirm: true });
    expect(o.status).toBe(201);
    expect((await balance(beer)).reserved.toString()).toBe('12');
    expect((await balance(ice)).reserved.toString()).toBe('1');
    const tooMany = await api.post('/orders', { channel: 'PHONE', customerName: 'Bar 2', deliveryType: 'PICKUP', items: [{ productId: kit, unitCode: 'UN', quantity: '5' }], paymentMethod: 'CASH', idempotencyKey: key(), confirm: true });
    expect(tooMany.body.code).toBe('INSUFFICIENT_STOCK');
    await api.post(`/orders/${o.body.id}/cancel`, { reason: 'teste de reserva' });
    expect((await balance(beer)).reserved.toString()).toBe('0');
  });
});
