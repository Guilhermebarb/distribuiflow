/**
 * Taxa de entrega por bairro (link de pedidos e sugestão na Central) e acompanhamento público do pedido.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, raw, registerCompany, setupStore, startApp, uid } from './helpers';

describe('Taxa por bairro e acompanhamento', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let productId: string;
  let slug: string;
  const pub = (path: string) => raw().get(`/api/public/store/${slug}${path}`);
  const order = (district: string, qty = '10', extra: any = {}) => raw().post(`/api/public/store/${slug}/orders`).send({
    customerName: 'Maria Souza', customerPhone: '31977776666', deliveryType: 'DELIVERY',
    address: { street: 'Rua B', addressNumber: '20', district, city: 'Belo Horizonte', state: 'MG' },
    items: [{ productId, unitCode: 'UN', quantity: qty }], paymentMethod: 'PIX', idempotencyKey: `k-${uid()}`, ...extra,
  });

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany(undefined, undefined, 'pro');
    api = r.api; tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 2 })); // R$ 4,00/UN
    await api.put('/settings', { orderLinkEnabled: true, orderLinkDeliveryFee: '9.00', orderLinkMinValue: '10.00' });
    slug = (await api.get('/settings')).body.storeSlug;
  });
  afterAll(async () => { await app.close(); });

  it('sem tabela, vale a taxa padrão do link (como antes)', async () => {
    const r = await order('Qualquer Bairro');
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ deliveryFee: '9', total: '49' });
    expect(r.body.trackingUrl).toMatch(/\/acompanhar\/[\w-]+$/);
  });

  it('tabela por bairro: taxa, mínimo e prazo; bairro fora recusado ou com taxa padrão', async () => {
    expect((await api.put('/settings/delivery-zones', { outside: 'REFUSE', zones: [{ district: 'Centro', fee: '5' }, { district: 'centro', fee: '6' }] })).body.code).toBe('ZONE_DUPLICATE');
    const saved = await api.put('/settings/delivery-zones', { outside: 'REFUSE', zones: [{ district: 'Savassi', fee: '8', minOrder: '60', etaMinutes: 50 }, { district: 'Centro', fee: '5', etaMinutes: 40 }] });
    expect(saved.body.zones.map((z: any) => z.district)).toEqual(['Centro', 'Savassi']);
    // Sugestão na Central (sem acento e caixa diferente)
    expect((await api.get('/orders-delivery-fee?district=SÁVASSI')).body).toMatchObject({ allowed: true, fee: '8.00', minOrder: '60.00', etaMinutes: 50, zone: 'Savassi' });
    // Catálogo público mostra os bairros atendidos
    const cat = (await pub('')).body;
    expect(cat.zones).toHaveLength(2);
    expect(cat.outsideZones).toBe('REFUSE');
    // Taxa calculada no servidor pelo bairro
    const c = await order('centro');
    expect(c.body).toMatchObject({ deliveryFee: '5', total: '45', etaMinutes: 40 });
    expect((await order('Savassi', '10')).body.code).toBe('MIN_ORDER'); // R$ 40 < mínimo de R$ 60 do bairro
    expect((await order('Savassi', '15')).body).toMatchObject({ deliveryFee: '8', total: '68' });
    expect((await order('Pampulha')).body.code).toBe('DISTRICT_NOT_SERVED');
    // Fora da tabela com taxa padrão
    await api.put('/settings/delivery-zones', { outside: 'DEFAULT', zones: saved.body.zones });
    expect((await order('Pampulha')).body).toMatchObject({ deliveryFee: '9' });
    // Retirada não paga entrega nem consulta bairro
    const pick = await raw().post(`/api/public/store/${slug}/orders`).send({ customerName: 'João', customerPhone: '31966665555', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '3' }], paymentMethod: 'CASH', idempotencyKey: `k-${uid()}` });
    expect(pick.body).toMatchObject({ deliveryFee: '0' });
  });

  it('acompanhamento público: situação e etapas, sem endereço nem telefone; token inválido não acha nada', async () => {
    const created = await order('Centro');
    const token = created.body.trackingUrl.split('/').pop();
    let t = (await raw().get(`/api/public/track/${token}`)).body;
    expect(t).toMatchObject({ number: created.body.number, status: 'NEW', statusLabel: 'Pedido recebido', customerFirstName: 'Maria', deliveryType: 'DELIVERY', total: '45', payment: 'Pix', etaMinutes: 40 });
    expect(t.steps.map((s: any) => s.status)).toEqual(['NEW', 'CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    const json = JSON.stringify(t);
    expect(json).not.toContain('Rua B');
    expect(json).not.toContain('31977776666');
    expect(json).not.toContain(tenantId);
    // Confirmar na Central atualiza a página do cliente
    const o = await prisma.order.findFirstOrThrow({ where: { tenantId, trackingToken: token } });
    await api.post(`/orders/${o.id}/status`, { status: 'CONFIRMED' });
    t = (await raw().get(`/api/public/track/${token}`)).body;
    expect(t.status).toBe('CONFIRMED');
    expect(t.steps[1].at).toBeTruthy();
    expect(t.etaAt).toBeTruthy();
    expect((await raw().get('/api/public/track/token-que-nao-existe')).status).toBe(404);
  });

  it('pedido antigo sem token ganha um link sob demanda; pedidos da Central também têm link', async () => {
    const o = (await api.post('/orders', { channel: 'PHONE', customerName: 'Bar', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'CASH', idempotencyKey: key() })).body;
    expect(o.trackingToken).toBeTruthy();
    await prisma.order.update({ where: { id: o.id }, data: { trackingToken: null } });
    const l = await api.post(`/orders/${o.id}/tracking`);
    expect(l.body.url).toMatch(/\/acompanhar\/[\w-]+$/);
    expect((await api.post(`/orders/${o.id}/tracking`)).body.token).toBe(l.body.token); // estável
    const other = await registerCompany();
    expect((await other.api.post(`/orders/${o.id}/tracking`)).status).toBe(404);
  });
});
