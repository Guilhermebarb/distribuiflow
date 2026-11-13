/**
 * Vendedor externo: carteira própria, ficha do cliente, catálogo com preço/estoque, pedido na visita
 * (idempotente, limite de crédito e atraso), visita sem pedido, metas e visão do gestor.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, registerCompany, setupStore, startApp, uid, userWithRole } from './helpers';

const todayWeekday = () => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short' }).format(new Date()));

describe('Vendedor externo', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let productId: string;
  let seller: Api;
  let sellerId: string;
  let seller2Id: string;
  let c1: string;
  let c2: string;
  let c3: string;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany(undefined, undefined, 'business');
    api = r.api; tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 2 })); // 48 UN a R$ 4,00; CX = 24 UN
    seller = await userWithRole(api, 'seller');
    const seller2 = await userWithRole(api, 'seller');
    sellerId = (await seller.get('/auth/me')).body.user.id;
    seller2Id = (await seller2.get('/auth/me')).body.user.id;
    const mk = async (name: string, extra: any = {}) => (await api.post('/customers', { name, street: 'Rua A', number: '10', district: 'Centro', city: 'Belo Horizonte', state: 'MG', creditLimit: '50', ...extra })).body.id;
    c1 = await mk('Bar do Zé');
    c2 = await mk('Adega da Ana');
    c3 = await mk('Mercadinho Sem Dono');
  });
  afterAll(async () => { await app.close(); });

  it('vendedor externo é do plano Business: no Pro não monta carteira nem tira pedido', async () => {
    const pro = await registerCompany(undefined, undefined, 'pro');
    const s = await userWithRole(pro.api, 'seller');
    const sid = (await s.get('/auth/me')).body.user.id;
    const cust = (await pro.api.post('/customers', { name: 'Cliente Pro' })).body.id;
    const a = await pro.api.post('/field/assign', { sellerId: sid, customerIds: [cust] });
    expect(a.status).toBe(403);
    expect(a.body).toMatchObject({ code: 'PLAN_FEATURE' });
    expect(a.body.message).toContain('plano Business');
    expect((await s.post('/field/visits', { customerId: cust, reason: 'teste', clientRef: `x-${uid()}` })).body.code).toBe('PLAN_FEATURE');
  });

  it('gestor monta as carteiras; vendedor não acessa clientes nem a central', async () => {
    expect((await seller.get('/customers')).status).toBe(403);
    expect((await seller.get('/orders')).status).toBe(403);
    expect((await seller.post('/field/assign', { sellerId, customerIds: [c1] })).status).toBe(403);
    expect((await api.post('/field/assign', { sellerId: 'qualquer', customerIds: [c1] })).body.code).toBe('SELLER_INVALID');
    expect((await api.post('/field/assign', { sellerId, customerIds: [c1], visitWeekdays: [todayWeekday()] })).body.updated).toBe(1);
    await api.post('/field/assign', { sellerId: seller2Id, customerIds: [c2] });
    expect((await api.get('/field/assign/customers?unassigned=true')).body.map((c: any) => c.id)).toEqual(expect.arrayContaining([c3]));
  });

  it('vendedor vê só a carteira dele, com os clientes do dia primeiro', async () => {
    const p = (await seller.get('/field/portfolio')).body;
    expect(p.map((c: any) => c.id)).toEqual([c1]);
    expect(p[0]).toMatchObject({ name: 'Bar do Zé', today: true, visitedToday: null, overdue: false });
    expect((await seller.get(`/field/customers/${c2}`)).status).toBe(403);
    const ficha = (await seller.get(`/field/customers/${c1}`)).body;
    expect(ficha).toMatchObject({ creditLimit: '50', creditAvailable: '50', overdue: [], lastOrders: [] });
  });

  it('catálogo com preço e estoque livre por embalagem', async () => {
    const cat = (await seller.get(`/field/catalog?customerId=${c1}`)).body;
    const p = cat.find((x: any) => x.id === productId);
    expect(p.units).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'UN', price: '4', available: 48 }), expect.objectContaining({ code: 'CX', price: '96', available: 2 })]));
  });

  it('pedido na visita: limite de crédito barra antes de lançar; reenvio sem sinal não duplica', async () => {
    const ref = `ref-${uid()}-1`;
    const over = await seller.post('/field/orders', { customerId: c1, items: [{ productId, unitCode: 'UN', quantity: '20' }], paymentMethod: 'ON_ACCOUNT', clientRef: ref });
    expect(over.status).toBe(403);
    expect(over.body.code).toBe('CREDIT_LIMIT');
    expect(await prisma.order.count({ where: { tenantId, channel: 'FIELD_SALES' } })).toBe(0); // nada lançado
    const ok = await seller.post('/field/orders', { customerId: c1, items: [{ productId, unitCode: 'UN', quantity: '10' }], paymentMethod: 'ON_ACCOUNT', clientRef: ref, latitude: -19.9, longitude: -43.9 });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ channel: 'FIELD_SALES', sellerId, total: '40', deliveryType: 'DELIVERY', street: 'Rua A', status: 'NEW' });
    const again = await seller.post('/field/orders', { customerId: c1, items: [{ productId, unitCode: 'UN', quantity: '10' }], paymentMethod: 'ON_ACCOUNT', clientRef: ref });
    expect(again.body.id).toBe(ok.body.id);
    expect(await prisma.order.count({ where: { tenantId, channel: 'FIELD_SALES' } })).toBe(1);
    // Cliente de outro vendedor
    expect((await seller.post('/field/orders', { customerId: c2, items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'CASH', clientRef: `ref-${uid()}-2` })).status).toBe(403);
    // Ficha mostra o último pedido (para repetir)
    expect((await seller.get(`/field/customers/${c1}`)).body.lastOrders[0].items[0]).toMatchObject({ productId, unitCode: 'UN', quantity: '10' });
  });

  it('visita sem pedido; resumo do vendedor com meta; visão do gestor', async () => {
    const ref = `vis-${uid()}`;
    await seller.post('/field/visits', { customerId: c1, reason: 'Estoque cheio', clientRef: ref });
    await seller.post('/field/visits', { customerId: c1, reason: 'Estoque cheio', clientRef: ref }); // reenvio
    expect(await prisma.fieldVisit.count({ where: { tenantId, sellerId, outcome: 'NO_ORDER' } })).toBe(1);
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date());
    await api.put('/field/goals', { sellerId, month, amount: '400' });
    const me = (await seller.get('/field/me')).body;
    expect(me).toMatchObject({ sold: '40', orders: 1, goal: '400', goalPercent: 10, today: { orders: 1, visits: 2, withOrder: 1 } });
    const team = (await api.get('/field/sellers')).body;
    expect(team.find((s: any) => s.id === sellerId)).toMatchObject({ isSeller: true, customers: 1, sold: '40' });
    const visits = (await api.get(`/field/visits?sellerId=${sellerId}`)).body;
    expect(visits).toHaveLength(2);
    expect(visits.find((v: any) => v.outcome === 'ORDER')).toMatchObject({ customer: { name: 'Bar do Zé' }, order: expect.objectContaining({ total: '40' }), latitude: -19.9 });
    expect((await seller.get('/field/sellers')).status).toBe(403);
  });

  it('cliente com conta atrasada não compra a prazo pelo vendedor (régua com bloqueio)', async () => {
    await api.put('/collection', { enabled: false, hour: 9, steps: [0], whatsapp: false, email: true, attachCharge: false, blockOverdueDays: 3, whatsappTemplate: null, templateLang: 'pt_BR' });
    await prisma.accountReceivable.create({ data: { tenantId, customerId: c1, description: 'Venda antiga', issueDate: new Date(), dueDate: new Date(Date.now() - 10 * 86400_000), groupId: uid(), amount: '5.00' } });
    const r = await seller.post('/field/orders', { customerId: c1, items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'ON_ACCOUNT', clientRef: `ref-${uid()}-3` });
    expect(r.body.code).toBe('CUSTOMER_OVERDUE');
    // À vista passa
    expect((await seller.post('/field/orders', { customerId: c1, items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'PIX', clientRef: `ref-${uid()}-4` })).status).toBe(201);
    expect((await seller.get('/field/portfolio')).body[0].overdue).toBe(true);
  });
});
