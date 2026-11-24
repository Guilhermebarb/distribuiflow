/**
 * Acompanhamento dos primeiros clientes: indicador de uso no painel da plataforma e
 * mensagens automáticas do teste grátis.
 */
import { MailService } from '../src/modules/auth/mail.service';
import { LifecycleService } from '../src/modules/automations/lifecycle';
import { healthOf } from '../src/modules/platform/platform.controller';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, login, registerCompany, setupStore, startApp, userWithRole } from './helpers';

const DAY = 86_400_000;

describe('Acompanhamento dos primeiros clientes', () => {
  let prisma: PrismaService;
  let admin: Api;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(r.email, r.password)).body.token);
    await enableMfa(admin);
  });
  afterAll(async () => { await app.close(); });

  it('classifica o uso de cada empresa', () => {
    expect(healthOf({ status: 'SUSPENDED', sales: 5, idleDays: 0, ageDays: 10, onboardingComplete: true })).toBe('INACTIVE');
    expect(healthOf({ status: 'ACTIVE', sales: 1, idleDays: 20, ageDays: 30, onboardingComplete: false })).toBe('ACTIVE');
    expect(healthOf({ status: 'ACTIVE', sales: 0, idleDays: null, ageDays: 2, onboardingComplete: false })).toBe('IDLE');
    expect(healthOf({ status: 'ACTIVE', sales: 0, idleDays: 8, ageDays: 10, onboardingComplete: true })).toBe('IDLE');
    expect(healthOf({ status: 'ACTIVE', sales: 0, idleDays: 1, ageDays: 4, onboardingComplete: false })).toBe('STUCK');
    expect(healthOf({ status: 'ACTIVE', sales: 0, idleDays: 0, ageDays: 1, onboardingComplete: false })).toBe('EXPLORING');
  });

  it('painel mostra só contagens de uso, e só para a plataforma', async () => {
    const c = await registerCompany();
    await setupStore(c.api);
    const res = await admin.get('/platform/tenants/activity');
    expect(res.status).toBe(200);
    const row = res.body.find((a: any) => a.tenantId === c.tenantId);
    expect(row).toMatchObject({ sales7d: 0, orders7d: 0, onboardingTotal: expect.any(Number), health: 'EXPLORING' });
    expect(row.onboardingDone).toBeGreaterThanOrEqual(2); // produtos e estoque
    expect(row.lastSeenAt).toBeTruthy();
    expect(row.activeUsers7d).toBe(1);
    // Nada de valores ou dados do negócio
    expect(Object.keys(row).sort()).toEqual(['activeUsers7d', 'ageDays', 'health', 'idleDays', 'lastSeenAt', 'onboardingDone', 'onboardingTotal', 'orders7d', 'sales7d', 'tenantId', 'trialDaysLeft'].sort());
    expect((await c.api.get('/platform/tenants/activity')).status).toBe(403);
  });

  it('envia boas-vindas, lembrete, aviso do fim do teste e "sentimos sua falta" uma vez cada', async () => {
    const mail = app.get(MailService);
    const life = app.get(LifecycleService);
    const c = await registerCompany();
    const mine = () => mail.outbox.filter((m) => m.to === c.email).map((m) => m.meta?.lifecycle);
    const t0 = (await prisma.tenant.findUniqueOrThrow({ where: { id: c.tenantId } })).createdAt.getTime();
    const at = (days: number) => new Date(t0 + days * DAY);
    const only = { tenantIds: [c.tenantId] };

    await life.run(at(0.01), only);
    expect(mine()).toEqual(['welcome']);
    await life.run(at(0.02), only);
    expect(mine()).toEqual(['welcome']); // não repete

    await life.run(at(3.5), only); // passos incompletos
    expect(mine()).toEqual(['welcome', 'nudge']);
    const nudge = mail.outbox.filter((m) => m.to === c.email).pop()!;
    expect(nudge.body).toContain('Cadastre seus produtos');

    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: c.tenantId } });
    await life.run(new Date(sub.currentPeriodEnd.getTime() - 2 * DAY), only);
    expect(mine()).toEqual(['welcome', 'nudge', 'trial_end']);

    // Sem acesso há 7+ dias
    await prisma.userSession.updateMany({ where: { activeTenantId: c.tenantId }, data: { lastSeenAt: at(1) } });
    await life.run(at(9), only);
    expect(mine()).toEqual(['welcome', 'nudge', 'trial_end', 'idle']);
    await life.run(at(20), only);
    expect(mine()).toHaveLength(4);
  });

  it('falha no envio do e-mail não marca a mensagem como enviada (tenta de novo depois)', async () => {
    const mail = app.get(MailService);
    const life = app.get(LifecycleService);
    const c = await registerCompany();
    const spy = jest.spyOn(mail, 'sendOrThrow').mockRejectedValueOnce(new Error('SMTP fora do ar'));
    expect(await life.run(new Date(), { tenantIds: [c.tenantId] })).toEqual([]);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: c.tenantId } })).lifecycleSent).toEqual([]);
    spy.mockRestore();
    expect(await life.run(new Date(), { tenantIds: [c.tenantId] })).toEqual([{ tenantId: c.tenantId, key: 'welcome' }]);
  });

  it('não manda mensagens para empresa de demonstração', async () => {
    const mail = app.get(MailService);
    const life = app.get(LifecycleService);
    const c = await registerCompany();
    await prisma.tenant.update({ where: { id: c.tenantId }, data: { isDemo: true } });
    expect(await life.run(new Date(), { tenantIds: [c.tenantId] })).toEqual([]);
    expect(mail.outbox.filter((m) => m.to === c.email)).toHaveLength(0);
  });
});

describe('Dados de exemplo', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  it('carrega produtos, clientes, estoque e pedidos de exemplo e remove tudo sem apagar histórico', async () => {
    const c = await registerCompany();
    expect((await c.api.get('/onboarding/sample-data')).body).toEqual({ loaded: false });
    const load = await c.api.post('/onboarding/sample-data');
    expect(load.status).toBe(200);
    expect(load.body).toEqual({ loaded: true });
    expect((await c.api.post('/onboarding/sample-data')).body.code).toBe('SAMPLE_LOADED');

    const products = await c.api.get('/products?q=Exemplo');
    expect(products.body.total).toBeGreaterThanOrEqual(8);
    const orders = await c.api.get('/orders');
    const list = orders.body.data ?? orders.body;
    expect(list.filter((o: any) => o.customerName.startsWith('[Exemplo]'))).toHaveLength(2);

    // Exemplos não contam como passos concluídos
    const ob = await c.api.get('/onboarding');
    expect(ob.body.steps.find((s: any) => s.key === 'products').done).toBe(false);
    expect(ob.body.steps.find((s: any) => s.key === 'stock').done).toBe(false);

    const rm = await c.api.delete('/onboarding/sample-data');
    expect(rm.status).toBe(200);
    expect(rm.body).toEqual({ loaded: false });
    const prisma = app.get(PrismaService);
    const balances = await prisma.stockBalance.findMany({ where: { tenantId: c.tenantId } });
    expect(balances.every((b) => b.quantity.isZero() && b.reserved.isZero())).toBe(true);
    expect(await prisma.product.count({ where: { tenantId: c.tenantId, active: true } })).toBe(0);
    expect(await prisma.order.count({ where: { tenantId: c.tenantId, status: { not: 'CANCELLED' } } })).toBe(0);

    // Dá para carregar de novo
    expect((await c.api.post('/onboarding/sample-data')).body).toEqual({ loaded: true });
  });

  it('não remove exemplos enquanto um pedido de verdade reserva um produto de exemplo', async () => {
    const c = await registerCompany();
    await c.api.post('/onboarding/sample-data');
    const prod = (await c.api.get('/products?q=Exemplo')).body.items[0];
    const real = await c.api.post('/orders', { channel: 'PHONE', customerName: 'Cliente de verdade', deliveryType: 'PICKUP', items: [{ productId: prod.id, unitCode: 'UN', quantity: '1' }], paymentMethod: 'CASH', confirm: true });
    expect(real.status).toBe(201);
    const rm = await c.api.delete('/onboarding/sample-data');
    expect(rm.body.code).toBe('SAMPLE_RESERVED');
    expect(rm.body.message).toContain(`#${real.body.number}`);
    expect((await c.api.get('/onboarding/sample-data')).body.loaded).toBe(true);
  });

  it('só quem administra a empresa carrega ou remove', async () => {
    const c = await registerCompany();
    const cashier = await userWithRole(c.api, 'cashier');
    expect((await cashier.post('/onboarding/sample-data')).status).toBe(403);
  });
});
