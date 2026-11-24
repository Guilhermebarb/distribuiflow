/**
 * Acompanhamento dos primeiros clientes: indicador de uso no painel da plataforma e
 * mensagens automáticas do teste grátis.
 */
import { MailService } from '../src/modules/auth/mail.service';
import { LifecycleService } from '../src/modules/automations/lifecycle';
import { healthOf } from '../src/modules/platform/platform.controller';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, login, registerCompany, setupStore, startApp } from './helpers';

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

    await life.run(at(0.01));
    expect(mine()).toEqual(['welcome']);
    await life.run(at(0.02));
    expect(mine()).toEqual(['welcome']); // não repete

    await life.run(at(3.5)); // passos incompletos
    expect(mine()).toEqual(['welcome', 'nudge']);
    const nudge = mail.outbox.filter((m) => m.to === c.email).pop()!;
    expect(nudge.body).toContain('Cadastre seus produtos');

    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: c.tenantId } });
    await life.run(new Date(sub.currentPeriodEnd.getTime() - 2 * DAY));
    expect(mine()).toEqual(['welcome', 'nudge', 'trial_end']);

    // Sem acesso há 7+ dias
    await prisma.userSession.updateMany({ where: { activeTenantId: c.tenantId }, data: { lastSeenAt: at(1) } });
    await life.run(at(9));
    expect(mine()).toEqual(['welcome', 'nudge', 'trial_end', 'idle']);
    await life.run(at(20));
    expect(mine()).toHaveLength(4);
  });

  it('não manda mensagens para empresa de demonstração', async () => {
    const mail = app.get(MailService);
    const life = app.get(LifecycleService);
    const c = await registerCompany();
    await prisma.tenant.update({ where: { id: c.tenantId }, data: { isDemo: true } });
    await life.run();
    expect(mail.outbox.filter((m) => m.to === c.email)).toHaveLength(0);
  });
});
