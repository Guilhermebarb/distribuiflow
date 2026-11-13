/**
 * Comandas e mesas: abrir (nome único entre as abertas), lançar com preço do momento, garçom sem poder de
 * cancelar/fechar, cancelar item com motivo, transferir/juntar, conta de conferência, fechamento no PDV
 * com taxa de serviço opcional, estoque só no fechamento e a taxa como "outras despesas" na nota.
 */
import { buildFocusPayload } from '../src/modules/fiscal/focus';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp, userWithRole } from './helpers';

describe('Comandas e mesas', () => {
  let prisma: PrismaService;
  let api: Api;
  let waiter: Api;
  let productId: string;
  let tabA: string;
  let tabB: string;
  const stock = async () => Number((await prisma.stockBalance.findFirstOrThrow({ where: { productId } })).quantity);

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    api = r.api;
    ({ productId } = await setupStore(api, { boxes: 2 })); // 48 UN a R$ 4,00
    waiter = await userWithRole(api, 'waiter');
  });
  afterAll(async () => { await app.close(); });

  it('abre comandas (nome único entre as abertas) e o garçom lança itens com o preço do momento', async () => {
    tabA = (await waiter.post('/tabs', { label: 'Mesa 5', people: 2 })).body.id;
    expect((await waiter.post('/tabs', { label: 'mesa 5' })).body.code).toBe('TAB_LABEL_IN_USE');
    tabB = (await api.post('/tabs', { label: 'Mesa 7' })).body.id;
    const t = (await waiter.post(`/tabs/${tabA}/items`, { items: [{ productId, unitCode: 'UN', quantity: '3', notes: 'bem gelada' }, { productId, unitCode: 'UN', quantity: '2' }] })).body;
    expect(t).toMatchObject({ subtotal: '20', serviceFee: '2', totalWithService: '22', itemCount: 2 });
    expect(t.items[0]).toMatchObject({ unitPrice: '4', notes: 'bem gelada' });
    // Preço muda depois: o lançado continua valendo
    await api.patch(`/products/${productId}`, { salePrice: '5.00', priceChangeReason: 'Reajuste' });
    expect(await stock()).toBe(48); // lançar não baixa estoque
    // Garçom não cancela item nem fecha no PDV
    expect((await waiter.post(`/tabs/${tabA}/items/${t.items[1].id}/cancel`, { reason: 'Engano' })).status).toBe(403);
    expect((await waiter.post('/sales/checkout', { idempotencyKey: key(), tabId: tabA, items: [], payments: [] })).status).toBe(403);
    const list = (await waiter.get('/tabs')).body;
    expect(list.tabs.map((x: any) => x.label)).toEqual(['Mesa 5', 'Mesa 7']);
  });

  it('cancelar item exige motivo; transferir e juntar; conta de conferência', async () => {
    const t = (await api.get(`/tabs/${tabA}`)).body;
    expect((await api.post(`/tabs/${tabA}/items/${t.items[1].id}/cancel`, { reason: '' })).status).toBe(400);
    expect((await api.post(`/tabs/${tabA}/items/${t.items[1].id}/cancel`, { reason: 'Cliente desistiu' })).body.subtotal).toBe('12');
    // Mesa 7 consome 1 (já com preço novo) e junta na Mesa 5
    await api.post(`/tabs/${tabB}/items`, { items: [{ productId, unitCode: 'UN', quantity: '1' }] });
    const merged = (await waiter.post(`/tabs/${tabB}/transfer`, { targetId: tabA })).body;
    expect(merged.subtotal).toBe('17');
    expect((await api.get(`/tabs/${tabB}`)).body.status).toBe('CANCELLED');
    const bill = (await api.get(`/tabs/${tabA}/bill`)).body.text;
    expect(bill).toContain('CONFERÊNCIA DE CONTA');
    expect(bill).toContain('Mesa 5');
    expect(bill).toContain('TOTAL: R$ 18,70');
    expect(bill).toContain('Por pessoa (2): R$ 9,35');
  });

  it('fecha no PDV com taxa de serviço; baixa estoque; não fecha duas vezes; taxa vai como outras despesas na nota', async () => {
    expect((await api.post('/sales/checkout', { idempotencyKey: key(), withServiceFee: true, items: [{ productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '5' }] })).body.code).toBe('SERVICE_FEE_TAB_ONLY');
    const s = await api.post('/sales/checkout', { idempotencyKey: key(), tabId: tabA, withServiceFee: true, items: [], payments: [{ method: 'CASH', amount: '18.70' }] });
    expect(s.status).toBe(201);
    expect(s.body).toMatchObject({ total: '18.7', serviceFee: '1.7', subtotal: '17', tabId: tabA });
    expect(await stock()).toBe(44);
    expect((await api.get(`/tabs/${tabA}`)).body).toMatchObject({ status: 'CLOSED', saleId: s.body.id });
    expect((await api.post('/sales/checkout', { idempotencyKey: key(), tabId: tabA, items: [], payments: [{ method: 'CASH', amount: '18.70' }] })).body.code).toBe('TAB_CLOSED');
    expect((await api.get(`/sales/${s.body.id}/receipt`)).body.text).toContain('Taxa de serviço');

    const sale = await prisma.sale.findUniqueOrThrow({ where: { id: s.body.id }, include: { items: true, payments: true } });
    const payload: any = buildFocusPayload({
      type: 'NFCE', company: { document: '11222333000181' }, sale, products: new Map([[productId, { ncm: '22021000', cest: null }]]),
      rules: { naturezaOperacao: 'Venda', cfopNfce: '5102', cfopNfe: '5102', icmsOrigem: '0', icmsSituacaoTributaria: '102' } as any,
    });
    const outras = payload.items.reduce((a: number, i: any) => a + Number(i.valor_outras_despesas ?? 0), 0);
    expect(outras).toBeCloseTo(1.7, 2);
    const bruto = payload.items.reduce((a: number, i: any) => a + Number(i.valor_bruto) - Number(i.valor_desconto ?? 0), 0);
    expect(bruto + outras).toBeCloseTo(18.7, 2);
    // Sem taxa (cliente recusou)
    const c = (await api.post('/tabs', { label: 'Balcão João' })).body.id;
    await api.post(`/tabs/${c}/items`, { items: [{ productId, unitCode: 'UN', quantity: '2' }] });
    expect((await api.post('/sales/checkout', { idempotencyKey: key(), tabId: c, withServiceFee: false, items: [], payments: [{ method: 'CASH', amount: '10' }] })).body).toMatchObject({ total: '10', serviceFee: '0' });
    // Isolamento
    const o = await registerCompany();
    expect((await o.api.get(`/tabs/${c}`)).status).toBe(404);
  });
});
