/**
 * Etiquetas: dados com preço da regra do PDV, promoção (de/por), preço da caixa e código de barras;
 * lista de "preço mudou desde"; itens de um recebimento de compra; isolamento entre empresas.
 */
import { Api, app, registerCompany, setupStore, startApp } from './helpers';

describe('Etiquetas', () => {
  let api: Api;
  let productId: string;
  let purchase: any;
  const since = new Date(Date.now() - 60_000).toISOString();

  beforeAll(async () => {
    await startApp();
    const r = await registerCompany();
    api = r.api;
    ({ productId, purchaseOrder: purchase } = await setupStore(api, { boxes: 3 })); // R$ 4,00/UN, CX = 24
  });
  afterAll(async () => { await app.close(); });

  it('dados da etiqueta: preço, caixa, código de barras e promoção de/por', async () => {
    let d = (await api.post('/labels/data', { productIds: [productId] })).body;
    expect(d.items[0]).toMatchObject({ id: productId, price: '4', promo: null });
    expect(d.items[0].barcode).toMatch(/^789\d+/);
    expect(d.items[0].units[0]).toMatchObject({ code: 'CX', price: '96' });
    await api.post('/promotions', { name: 'Semana do refri', productId, kind: 'PRICE', price: '3.50', endsAt: new Date(Date.now() + 86400_000).toISOString() });
    await api.post('/promotions', { name: 'Leve 12', productId, kind: 'QTY', price: '3.20', minBaseQty: '12' });
    d = (await api.post('/labels/data', { productIds: [productId] })).body;
    expect(d.items[0].price).toBe('4');
    expect(d.items[0].promo).toMatchObject({ price: '3.5', name: 'Semana do refri' });
    expect(d.items[0].qtyPromo).toMatchObject({ minQty: '12', price: '3.2' });
  });

  it('preço mudou desde; itens do recebimento; outra empresa não vê', async () => {
    await api.patch(`/products/${productId}`, { salePrice: '4.50', priceChangeReason: 'Reajuste' });
    const ch = (await api.get(`/labels/changed?since=${encodeURIComponent(since)}`)).body;
    expect(ch).toHaveLength(1);
    expect(ch[0].reasons).toEqual(expect.arrayContaining(['Preço alterado', 'Promoção: Semana do refri']));
    expect((await api.get(`/labels/changed?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)).body).toEqual([]);
    const recs = (await api.get('/labels/receipts')).body;
    expect(recs[0]).toMatchObject({ purchaseNumber: purchase.number, items: 1 });
    const items = (await api.get(`/labels/receipts/${recs[0].id}`)).body;
    expect(items[0]).toMatchObject({ id: productId, quantity: 72 });
    const o = await registerCompany();
    expect((await o.api.get(`/labels/receipts/${recs[0].id}`)).status).toBe(404);
    expect((await o.api.post('/labels/data', { productIds: [productId] })).body.items).toEqual([]);
  });
});
