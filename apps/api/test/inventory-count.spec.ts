/**
 * Inventário pelo celular: lançamentos que somam (vários contadores), idempotência da fila offline,
 * desfazer, produto fora da lista, contagem às cegas e ajuste que preserva vendas feitas após a contagem.
 */
import { Api, app, key, registerCompany, setupStore, startApp, uid, userWithRole } from './helpers';

describe('Inventário pelo celular', () => {
  let api: Api;
  let productId: string;
  let otherProduct: string;
  let invId: string;
  let counter: Api;
  const add = (who: Api, body: any) => who.post(`/stock/count/${invId}/entries`, { clientRef: `r-${uid()}`, ...body });

  beforeAll(async () => {
    await startApp();
    const r = await registerCompany();
    api = r.api;
    ({ productId } = await setupStore(api, { boxes: 2 })); // 48 UN em estoque
    otherProduct = (await api.post('/products', { sku: `X-${uid()}`, description: 'Gelo 5kg', baseUnit: 'UN', costPrice: '3', salePrice: '8', ncm: '22019000' })).body.id;
    invId = (await api.post('/stock/inventories', { description: 'Geral', productIds: [productId] })).body.id;
    counter = await userWithRole(api, 'stockist');
  });
  afterAll(async () => { await app.close(); });

  it('lista para o celular sem saldo do sistema; contagens de duas pessoas somam; fila offline não duplica', async () => {
    const open = (await api.get('/stock/count/open')).body;
    expect(open.find((i: any) => i.id === invId)).toMatchObject({ total: 1, counted: 0 });
    const sheet = (await api.get(`/stock/count/${invId}`)).body;
    expect(sheet.items[0]).toMatchObject({ productId, countedQty: null });
    expect(sheet.items[0].systemQty).toBeUndefined();
    expect(sheet.items[0].units.map((u: any) => u.code)).toEqual(expect.arrayContaining(['UN', 'CX']));
    // Gôndola: 1 caixa (24) pelo dono; depósito: 20 unidades pelo estoquista
    expect((await add(api, { productId, quantity: '24', unitCode: 'CX', unitQty: '1' })).body.countedQty).toBe('24');
    const ref = `r-${uid()}`;
    const a = await counter.post(`/stock/count/${invId}/entries`, { productId, quantity: '20', clientRef: ref });
    expect(a.body.countedQty).toBe('44');
    // Reenvio da mesma leitura (fila offline): não soma de novo
    const again = await counter.post(`/stock/count/${invId}/entries`, { productId, quantity: '20', clientRef: ref });
    expect(again.body).toMatchObject({ countedQty: '44', duplicate: true });
    expect((await add(api, { productId, quantity: '0' })).body.code).toBe('INVALID_QTY');
  });

  it('desfazer (uma vez só); produto fora da lista só com confirmação', async () => {
    const e = (await add(api, { productId, quantity: '5' })).body;
    expect(e.countedQty).toBe('49');
    expect((await add(api, { productId, quantity: '1', undoOfId: e.entryId })).body.countedQty).toBe('44');
    expect((await add(api, { productId, quantity: '1', undoOfId: e.entryId })).body.code).toBe('ALREADY_UNDONE');
    expect((await add(api, { productId: otherProduct, quantity: '3' })).body.code).toBe('ITEM_NOT_IN_INVENTORY');
    expect((await add(api, { productId: otherProduct, quantity: '3', addIfMissing: true })).body.countedQty).toBe('3');
    const entries = (await api.get(`/stock/count/${invId}/entries`)).body;
    expect(entries.find((x: any) => x.id === e.entryId).undone).toBe(true);
    expect(entries.some((x: any) => x.userName && x.product?.description)).toBe(true);
  });

  it('aprovação ajusta pela diferença do momento da contagem (venda depois da contagem continua valendo)', async () => {
    // Contado 44 com sistema em 48 → falta 4. Depois da contagem, vende 10.
    await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '10' }], payments: [{ method: 'CASH', amount: '40' }] });
    expect((await api.post(`/stock/inventories/${invId}/submit`)).status).toBeLessThan(300);
    // Inventário fechado: celular não conta mais
    expect((await add(api, { productId, quantity: '1' })).body.code).toBe('INVENTORY_LOCKED');
    const ap = await api.post(`/stock/inventories/${invId}/approve`);
    expect(ap.body.adjustments.find((x: any) => x.productId === productId).quantity).toBe('-4');
    const bal = (await api.get(`/stock/balances?productId=${productId}`)).body;
    const row = (bal.items ?? bal).find((b: any) => (b.productId ?? b.product?.id) === productId);
    const qty = Number(row?.quantity ?? NaN);
    expect(qty).toBe(34); // 48 − 10 vendidos − 4 de diferença
    // Outra empresa não acessa
    const o = await registerCompany();
    expect((await o.api.get(`/stock/count/${invId}`)).status).toBe(404);
  });
});
