/**
 * Central de pedidos: reserva de estoque, conversão em venda, cancelamento, canais de app e link público.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, raw, registerCompany, setupStore, startApp, upgradePlan, userWithRole } from './helpers';

const addr = { street: 'Rua das Flores', addressNumber: '100', district: 'Centro', city: 'Belo Horizonte', state: 'MG' };

describe('Central de pedidos', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  let api: Api;
  let tenantId: string;
  let productId: string;
  const balance = async () => (await api.get('/stock/balances')).body.items[0];

  beforeAll(async () => {
    const r = await registerCompany(undefined, undefined, 'pro');
    api = r.api;
    tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 1 })); // 24 un, venda 4,00/un
  });

  it('pedido do WhatsApp: confirmar reserva estoque e o PDV não vende o reservado', async () => {
    const o = await api.post('/orders', {
      channel: 'WHATSAPP', customerName: 'Bar do João', customerPhone: '(31) 98888-7777', deliveryType: 'DELIVERY', address: addr,
      items: [{ productId, unitCode: 'UN', quantity: '20' }], deliveryFee: '5.00', paymentMethod: 'CASH', changeFor: '100', idempotencyKey: key(),
    });
    expect(o.status).toBe(201);
    expect(o.body).toMatchObject({ status: 'NEW', itemsTotal: '80', deliveryFee: '5', total: '85', customerPhone: '31988887777' });
    expect((await balance()).reserved).toBe('0'); // pedido novo não reserva

    const c = await api.post(`/orders/${o.body.id}/status`, { status: 'CONFIRMED' });
    expect(c.body.status).toBe('CONFIRMED');
    expect((await balance())).toMatchObject({ quantity: '24', reserved: '20', available: '4' });

    // Balcão tenta vender 5 (só 4 livres)
    const pdv = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '5' }], payments: [{ method: 'CASH', amount: '20' }] });
    expect(pdv.body.code).toBe('STOCK_RESERVED');
    // Outro pedido não confirma além do disponível
    const o2 = await api.post('/orders', { channel: 'PHONE', customerName: 'Outro', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '5' }], paymentMethod: 'PIX', confirm: true });
    expect(o2.body.code).toBe('INSUFFICIENT_STOCK');

    await api.post(`/orders/${o.body.id}/status`, { status: 'PREPARING' });
    await api.post(`/orders/${o.body.id}/status`, { status: 'OUT_FOR_DELIVERY' });
    // Transição inválida
    expect((await api.post(`/orders/${o.body.id}/status`, { status: 'CONFIRMED' })).body.code).toBe('INVALID_TRANSITION');

    // Entrega: vira venda com taxa, troco, baixa de estoque e reserva liberada
    const d = await api.post(`/orders/${o.body.id}/deliver`, { payments: [{ method: 'CASH', amount: '85', cashReceived: '100' }] });
    expect(d.status).toBe(200);
    expect(d.body.status).toBe('DELIVERED');
    expect((await balance())).toMatchObject({ quantity: '4', reserved: '0' });
    const sale = (await api.get(`/sales/${d.body.saleId}`)).body;
    expect(sale).toMatchObject({ total: '85', deliveryFee: '5', paymentStatus: 'PAID', orderId: o.body.id });
    expect(sale.payments[0].changeGiven).toBe('15');
    // Repetir a entrega não gera outra venda
    const again = await api.post(`/orders/${o.body.id}/deliver`, { payments: [{ method: 'CASH', amount: '85' }] });
    expect(again.body.saleId).toBe(d.body.saleId);
    // Taxa de entrega entra na receita do DRE
    const dre = (await api.get(`/finance/management-result?to=${new Date(Date.now() + 86400_000).toISOString()}`)).body;
    expect(dre.deliveryFees).toBe('5');
  });

  it('editar pedido: mantém o preço combinado, refaz a reserva, bloqueia falta de estoque e pedido despachado', async () => {
    const r = await registerCompany(undefined, undefined, 'pro');
    const { productId: pid } = await setupStore(r.api, { boxes: 1 }); // 24 UN a R$ 4,00
    const bal = async () => (await r.api.get('/stock/balances')).body.items[0];
    const o = (await r.api.post('/orders', { channel: 'PHONE', customerName: 'Mercearia', deliveryType: 'DELIVERY', address: addr, items: [{ productId: pid, unitCode: 'UN', quantity: '10' }], deliveryFee: '5', paymentMethod: 'PIX', idempotencyKey: key() })).body;
    await r.api.post(`/orders/${o.id}/status`, { status: 'CONFIRMED' });
    expect((await bal()).reserved).toBe('10');

    // Preço sobe depois do pedido: quem já estava no pedido mantém o combinado
    await app.get(PrismaService).product.update({ where: { id: pid }, data: { salePrice: '9.00' } });
    expect((await r.api.patch(`/orders/${o.id}`, { items: [{ productId: pid, unitCode: 'UN', quantity: '15' }] })).body.code).toBe('VALIDATION_ERROR'); // motivo obrigatório
    const e = await r.api.patch(`/orders/${o.id}`, { items: [{ productId: pid, unitCode: 'UN', quantity: '15' }], deliveryFee: '7', reason: 'Cliente pediu mais 5' });
    expect(e.status).toBe(200);
    expect(e.body).toMatchObject({ itemsTotal: '60', deliveryFee: '7', total: '67' });
    expect(e.body.items[0]).toMatchObject({ quantity: '15', unitPrice: '4' });
    expect((await bal()).reserved).toBe('15');
    expect(e.body.events.some((ev: any) => ev.status === 'EDITED' && ev.note.includes('Cliente pediu mais 5') && ev.note.includes('Total: R$ 45,00 → R$ 67,00'))).toBe(true);

    // Falta de estoque: nada muda
    const bad = await r.api.patch(`/orders/${o.id}`, { items: [{ productId: pid, unitCode: 'UN', quantity: '30' }], reason: 'Teste de estoque' });
    expect(bad.body.code).toBe('INSUFFICIENT_STOCK');
    expect((await bal()).reserved).toBe('15');
    expect((await r.api.get(`/orders/${o.id}`)).body.total).toBe('67');

    // Saiu para entrega: não edita mais
    await r.api.post(`/orders/${o.id}/status`, { status: 'OUT_FOR_DELIVERY' });
    expect((await r.api.patch(`/orders/${o.id}`, { deliveryFee: '0', reason: 'Tentativa tardia' })).body.code).toBe('ORDER_NOT_EDITABLE');
    const audit = (await r.api.get('/reports/audit')).body.rows.map((x: any) => x.action);
    expect(audit).toContain('order.edit');
  });

  it('cancelamento libera a reserva; pedido entregue não é cancelado por aqui', async () => {
    const o = await api.post('/orders', { channel: 'PHONE', customerName: 'Cliente X', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '3' }], paymentMethod: 'PIX', confirm: true });
    expect(o.body.status).toBe('CONFIRMED');
    expect((await balance()).reserved).toBe('3');
    const c = await api.post(`/orders/${o.body.id}/cancel`, { reason: 'Cliente desistiu' });
    expect(c.body.status).toBe('CANCELLED');
    expect((await balance()).reserved).toBe('0');
    expect(c.body.events.map((e: any) => e.status)).toEqual(['NEW', 'CONFIRMED', 'CANCELLED']);
    const delivered = (await api.get('/orders?status=DELIVERED')).body[0];
    expect((await api.post(`/orders/${delivered.id}/cancel`, { reason: 'tentativa' })).body.code).toBe('ORDER_DELIVERED');
  });

  it('pedido de app pago no aplicativo gera valor a receber do intermediário e bloqueia duplicidade', async () => {
    const ref = `IF-${Date.now()}`;
    const o = await api.post('/orders', { channel: 'IFOOD', externalRef: ref, customerName: 'Cliente iFood', deliveryType: 'DELIVERY', address: addr, items: [{ productId, unitCode: 'UN', quantity: '2' }], paymentMethod: 'PAID_IN_APP', confirm: true });
    expect(o.status).toBe(201);
    const dup = await api.post('/orders', { channel: 'IFOOD', externalRef: ref, customerName: 'Cliente iFood', deliveryType: 'DELIVERY', address: addr, items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'PAID_IN_APP' });
    expect(dup.body.code).toBe('ORDER_DUPLICATE');
    const d = await api.post(`/orders/${o.body.id}/deliver`, { payments: [] });
    expect(d.body.status).toBe('DELIVERED');
    const sale = (await api.get(`/sales/${d.body.saleId}`)).body;
    expect(sale.paymentStatus).toBe('PENDING');
    expect(sale.receivables[0].description).toContain('Repasse iFood');
    // "Pago no app" não vale para WhatsApp
    const bad = await api.post('/orders', { channel: 'WHATSAPP', customerName: 'X Y', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'PAID_IN_APP' });
    expect(bad.body.code).toBe('PAYMENT_CHANNEL');
  });

  it('busca cliente pelo telefone com último pedido; relatório por canal', async () => {
    const r = await api.get('/orders/customer-by-phone?phone=31988887777');
    expect(r.body.lastOrder.customerName).toBe('Bar do João');
    expect(r.body.lastOrder.items).toHaveLength(1);
    const rep = await api.get('/reports/orders-by-channel');
    const wa = rep.body.rows.find((x: any) => x.channel === 'WhatsApp');
    expect(wa).toMatchObject({ orders: 1, delivered: 1, revenue: '85', fees: '5' });
  });

  it('permissões: estoquista despacha mas não finaliza (gera venda); outra empresa não vê pedidos', async () => {
    await upgradePlan(tenantId, 'business');
    const stockist = await userWithRole(api, 'stockist');
    const o = await api.post('/orders', { channel: 'COUNTER', customerName: 'Balcão', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'CASH', confirm: true });
    expect((await stockist.post(`/orders/${o.body.id}/status`, { status: 'PREPARING' })).status).toBe(200);
    expect((await stockist.post(`/orders/${o.body.id}/deliver`, { payments: [{ method: 'CASH', amount: '4' }] })).status).toBe(403);
    const other = (await registerCompany()).api;
    expect((await other.get(`/orders/${o.body.id}`)).status).toBe(404);
    expect((await other.get('/orders')).body).toHaveLength(0);
  });

  describe('Link público de pedidos', () => {
    let slug: string;
    beforeAll(async () => {
      slug = (await app.get(PrismaService).tenant.findUniqueOrThrow({ where: { id: tenantId } })).slug;
      // repõe estoque
      await api.post('/stock/adjustments', { productId, type: 'ADJUSTMENT_IN', quantity: '50', reason: 'Reposição para teste' });
    });

    it('desativado por padrão; ativado expõe catálogo sem custo', async () => {
      expect((await raw().get(`/api/public/store/${slug}`)).status).toBe(404);
      await api.put('/settings', { orderLinkEnabled: true, orderLinkDeliveryFee: '7.00', orderLinkMinValue: '20.00', orderLinkWhatsapp: '31999990000' });
      const c = await raw().get(`/api/public/store/${slug}`);
      expect(c.status).toBe(200);
      expect(c.body.deliveryFee).toBe('7');
      expect(c.body.products[0].units.find((u: any) => u.code === 'CX').price).toBe('96');
      expect(JSON.stringify(c.body)).not.toMatch(/costPrice|avgCost/);
    });

    it('cliente faz pedido pelo link; pedido mínimo e anti-robô', async () => {
      const small = await raw().post(`/api/public/store/${slug}/orders`).send({ customerName: 'Ana', customerPhone: '31977776666', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'PIX', idempotencyKey: key() });
      expect(small.body.code).toBe('MIN_ORDER');
      const bot = await raw().post(`/api/public/store/${slug}/orders`).send({ customerName: 'Bot', customerPhone: '31977776666', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '10' }], paymentMethod: 'PIX', idempotencyKey: key(), website: 'spam' });
      expect(bot.status).toBe(400);
      const ok = await raw().post(`/api/public/store/${slug}/orders`).send({ customerName: 'Ana Souza', customerPhone: '(31) 97777-6666', deliveryType: 'DELIVERY', address: addr, items: [{ productId, unitCode: 'CX', quantity: '1' }], paymentMethod: 'CASH', changeFor: '150', idempotencyKey: key() });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ total: '103', deliveryFee: '7', whatsapp: '31999990000' });
      const board = (await api.get('/orders?board=true')).body;
      const fromLink = board.find((o: any) => o.number === ok.body.number);
      expect(fromLink).toMatchObject({ channel: 'ONLINE_LINK', status: 'NEW', customerName: 'Ana Souza' });
      expect((await api.get('/orders/summary')).body.counts.NEW).toBeGreaterThanOrEqual(1);
    });
  });
});
