/**
 * Primeiros passos (calculados pelo uso) e automações (resumo do dia e estoque mínimo por e-mail).
 */
import { MailService } from '../src/modules/auth/mail.service';
import { AutomationsService } from '../src/modules/automations/automations';
import { PrismaService } from '../src/prisma/prisma.service';
import { app, fakeCnpj, key, registerCompany, setupStore, startApp, upgradePlan } from './helpers';

describe('Primeiros passos e automações', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  it('primeiros passos vão sendo marcados conforme a empresa usa o sistema; dá para esconder', async () => {
    const r = await registerCompany();
    let s = (await r.api.get('/onboarding')).body;
    expect(s).toMatchObject({ requiredDone: 0, allRequiredDone: false, dismissed: false });
    expect(s.steps.map((x: any) => x.key)).toEqual(expect.arrayContaining(['company', 'products', 'stock', 'cash', 'sale', 'team', 'pix']));

    const { productId } = await setupStore(r.api); // produto + entrada de estoque + caixa aberto
    await r.api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '4' }] });
    await app.get(PrismaService).company.update({ where: { tenantId: r.tenantId }, data: { document: fakeCnpj(), street: 'Rua A', city: 'BH' } });
    s = (await r.api.get('/onboarding')).body;
    expect(s).toMatchObject({ requiredDone: 5, requiredTotal: 5, allRequiredDone: true });
    expect(s.steps.find((x: any) => x.key === 'team')).toMatchObject({ done: false, optional: true });

    expect((await r.api.post('/onboarding/dismiss', { dismissed: true })).body.dismissed).toBe(true);
  });

  it('automações exigem o plano Business; resumo diário sai uma vez por dia no horário e só para dono/admin', async () => {
    const r = await registerCompany(undefined, undefined, 'pro');
    const cfg = { dailySummary: { enabled: true, hour: 0 }, lowStock: { enabled: true }, extraEmails: ['gerente@exemplo.com'] };
    expect((await r.api.put('/automations', cfg)).body.code).toBe('PLAN_FEATURE');
    expect((await r.api.put('/automations', { ...cfg, dailySummary: { enabled: false, hour: 7 }, lowStock: { enabled: false } })).status).toBe(200); // desligar sempre pode

    await upgradePlan(r.tenantId, 'business');
    const { productId } = await setupStore(r.api, { boxes: 1 });
    await app.get(PrismaService).product.update({ where: { id: productId }, data: { minStock: 100 } }); // 24 UN < 100
    const saved = await r.api.put('/automations', cfg);
    expect(saved.body).toMatchObject({ available: true, dailySummary: { enabled: true, hour: 0 } });
    expect(saved.body.recipients).toEqual(expect.arrayContaining([r.email, 'gerente@exemplo.com']));
    expect((await r.api.put('/automations', { ...cfg, extraEmails: ['não-é-email'] })).status).toBe(400);

    const mail = app.get(MailService);
    mail.outbox.splice(0);
    const svc = app.get(AutomationsService);
    await svc.runDue();
    const mine = mail.outbox.filter((m) => m.to === r.email);
    expect(mine).toHaveLength(1);
    expect(mine[0].subject).toContain('Resumo de ontem');
    expect(mine[0].body).toContain('VENDAS DE ONTEM');
    expect(mine[0].body).toContain('ESTOQUE ABAIXO DO MÍNIMO');
    expect(mine[0].body).toMatch(/Refrigerante lata 350ml .*: 24 UN \(mínimo 100\)/);
    expect(mail.outbox.some((m) => m.to === 'gerente@exemplo.com')).toBe(true);

    // Mesmo dia: não repete
    mail.outbox.splice(0);
    await svc.runDue();
    expect(mail.outbox.filter((m) => m.to === r.email)).toHaveLength(0);

    // Botão "enviar teste"
    const t = await r.api.post('/automations/test');
    expect(t.body).toMatchObject({ ok: true });
    expect(mail.outbox.some((m) => m.to === r.email && m.subject.startsWith('[Teste]'))).toBe(true);
  });

  it('só alerta de estoque: sem produto abaixo do mínimo, nenhum e-mail', async () => {
    const r = await registerCompany(undefined, undefined, 'business');
    await r.api.put('/automations', { dailySummary: { enabled: false, hour: 0 }, lowStock: { enabled: true }, extraEmails: [] });
    const mail = app.get(MailService);
    mail.outbox.splice(0);
    await app.get(AutomationsService).runDue();
    expect(mail.outbox.filter((m) => m.to === r.email)).toHaveLength(0);
  });
});
