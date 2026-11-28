/** "Chamar hoje": intervalo de recompra por cliente e vasilhame, estimativa para quem comprou 1 vez, e quem some da lista. */
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, startApp, uid } from './helpers';

describe('Chamar hoje (recompra)', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let gas: string;
  let p13: string;
  const DAY = 86_400_000;
  const customer = async (name: string) => (await api.post('/customers', { name: `${name} ${uid()}`, type: 'PF', phone: '61988887777' })).body.id as string;
  /** Venda de 1 P13 (troca) para o cliente, com data de N dias atrás. */
  const buy = async (customerId: string, daysAgo: number) => {
    const r = await api.post('/sales/checkout', { idempotencyKey: key(), customerId, items: [{ productId: gas, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '120' }] });
    expect(r.status).toBe(201);
    await prisma.sale.update({ where: { id: r.body.id }, data: { completedAt: new Date(Date.now() - daysAgo * DAY) } });
  };
  const list = async () => (await api.get('/repurchase')).body;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    api = r.api; tenantId = r.tenantId;
    await prisma.company.update({ where: { tenantId }, data: { segment: 'Gás e água' } });
    await api.post('/onboarding/sample-data');
    gas = (await prisma.product.findFirstOrThrow({ where: { tenantId, sku: 'EXEMPLO-GAS-P13' } })).id;
    p13 = (await prisma.product.findUniqueOrThrow({ where: { id: gas } })).containerTypeId!;
    const regs = await api.get('/cash/registers');
    await api.post('/cash/sessions', { cashRegisterId: regs.body[0].id, openingAmount: '100.00' });
  });
  afterAll(async () => { await app.close(); });

  it('lista quem está no ponto de recompra e estima quem comprou uma vez', async () => {
    const regular = await customer('Regular'); // a cada 45 dias, última há 45 → hoje
    await buy(regular, 90); await buy(regular, 45);
    const notYet = await customer('Recente'); // a cada 45 dias, última há 10 → daqui a 35
    await buy(notYet, 55); await buy(notYet, 10);
    const once = await customer('Uma vez'); // só 1 compra há 50 dias → estimado 45 → 5 dias de atraso
    await buy(once, 50);
    const lost = await customer('Sumido'); // última há 200 dias → fora (mudou de fornecedor)
    await buy(lost, 290); await buy(lost, 245); await buy(lost, 200);

    const { rows } = await list();
    const ids = rows.map((r: any) => r.customer.id);
    expect(ids).toEqual([once, regular]); // atrasado primeiro
    expect(rows[0]).toMatchObject({ estimated: true, intervalDays: 45, daysUntil: -5, purchases: 1, containerType: { id: p13 } });
    expect(rows[1]).toMatchObject({ estimated: false, intervalDays: 45, daysUntil: 0, purchases: 2, usualQuantity: 1 });
  });

  it('some da lista quem já foi chamado ou tem pedido em aberto', async () => {
    let { rows } = await list();
    const [once, regular] = rows.map((r: any) => r.customer.id);
    expect((await api.post('/repurchase/contacts', { customerId: once, containerTypeId: p13, outcome: 'WHATSAPP' })).status).toBe(200);
    await api.post('/orders', { channel: 'PHONE', customerId: regular, customerName: 'Regular', deliveryType: 'PICKUP', items: [{ productId: gas, unitCode: 'UN', quantity: '1' }], paymentMethod: 'CASH' });
    const r = await list();
    expect(r.rows).toEqual([]);
    expect(r.hidden).toBe(2);
    // Outra empresa não registra contato em cliente desta
    const other = await registerCompany();
    expect((await other.api.post('/repurchase/contacts', { customerId: once, containerTypeId: p13, outcome: 'CALLED' })).status).toBe(404);
    expect((await other.api.get('/repurchase')).body.rows).toEqual([]);
  });

  it('relatório: cheios vendidos, vazios, margem e clientes que pararam de comprar', async () => {
    const day = (n: number) => new Date(Date.now() - n * DAY - 3 * 3600_000).toISOString().slice(0, 10);
    const r = (await api.get(`/repurchase/report?from=${day(400)}&to=${day(0)}`)).body;
    const t = r.totals.find((x: any) => x.containerTypeId === p13);
    expect(t.full).toBe(8); // 2 + 2 + 1 + 3 vendas de 1 P13
    expect(t.revenue).toBe(960);
    expect(t.margin).toBe(200); // (120 - 95) x 8
    expect(t.marginPerUnit).toBe(25);
    expect(r.stopped.map((x: any) => x.customer.name)).toEqual([expect.stringContaining('Sumido')]);
    expect(r.stopped[0].daysLate).toBe(155);
    expect((await api.get(`/repurchase/report?from=ontem&to=${day(0)}`)).status).toBe(400);
  });
});
