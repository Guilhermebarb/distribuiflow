/**
 * Indique e ganhe: código por empresa, vínculo no cadastro (sem autoindicação), 1 mês grátis para as duas
 * quando a indicada paga a 1ª mensalidade (idempotente) e aplicação automática: avaliação estendida ou
 * próxima mensalidade removida no Asaas. A API do Asaas é simulada.
 */
import { LEGAL_TERMS_VERSION } from '../src/modules/auth/auth.service';
import { MailService } from '../src/modules/auth/mail.service';
import { AsaasClient } from '../src/modules/payments/asaas.client';
import { todayBR } from '../src/modules/payments/asaas.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, fakeCnpj, login, raw, registerCompany, startApp, uid } from './helpers';

const KEY = '$aact_hmlg_000000000000000000000000plataforma';
const DAY = 86400_000;

function fakeAsaas() {
  const calls: { method: string; path: string; body?: any }[] = [];
  const payments = new Map<string, any>();
  AsaasClient.fetchImpl = (async (url: any, init: any) => {
    const u = new URL(String(url));
    const path = u.pathname.replace(/^\/v3/, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    if (path === '/customers' && init.method === 'GET') return json(200, { data: [] });
    if (path === '/customers' && init.method === 'POST') return json(200, { id: `cus_${uid()}` });
    if (path === '/subscriptions' && init.method === 'POST') {
      const s = { id: `sub_${uid()}`, ...body };
      const p = { id: `pay_${uid()}`, subscription: s.id, value: body.value, dueDate: body.nextDueDate, status: 'PENDING', billingType: 'UNDEFINED', invoiceUrl: 'https://sandbox.asaas.com/i/x' };
      payments.set(p.id, p);
      return json(200, s);
    }
    let m = path.match(/^\/subscriptions\/([^/]+)\/payments$/);
    if (m) return json(200, { data: [...payments.values()].filter((p) => p.subscription === m![1] && p.status !== 'DELETED') });
    m = path.match(/^\/payments\/([^/]+)$/);
    if (m && init.method === 'DELETE' && payments.has(m[1])) { payments.get(m[1]).status = 'DELETED'; return json(200, { deleted: true, id: m[1] }); }
    if (m && init.method === 'GET' && payments.has(m[1])) return json(200, payments.get(m[1]));
    return json(404, { errors: [{ description: 'não simulado' }] });
  }) as any;
  return { calls, payments };
}

describe('Indique e ganhe', () => {
  const original = AsaasClient.fetchImpl;
  let fake: ReturnType<typeof fakeAsaas>;
  let admin: Api;
  let prisma: PrismaService;
  let hook: { url: string; token: string };
  const ymd = (d: Date) => todayBR(d);

  beforeAll(async () => {
    await startApp();
    fake = fakeAsaas();
    prisma = app.get(PrismaService);
    await prisma.platformSetting.deleteMany({ where: { key: 'asaas' } });
    const r = await registerCompany();
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(r.email, r.password)).body.token);
    await enableMfa(admin);
    const ok = await admin.put('/platform/settings/asaas', { environment: 'SANDBOX', apiKey: KEY });
    hook = { url: ok.body.webhookUrl, token: ok.body.webhookToken };
  });
  afterAll(async () => {
    AsaasClient.fetchImpl = original;
    await prisma.platformSetting.deleteMany({ where: { key: 'asaas' } });
    await app.close();
  });

  const signup = async (code: string, document: string) => {
    const email = `owner-${uid()}@teste.local`;
    const res = await raw().post('/api/auth/register').set('x-client', 'api')
      .send({ company: { legalName: `Adega ${uid()}`, document }, owner: { name: 'Dono', email, password: 'Senha123forte' }, termsVersion: LEGAL_TERMS_VERSION, referralCode: code });
    expect(res.status).toBe(201);
    return { tenantId: res.body.tenantId as string, email, api: new Api(res.body.token, res.body.tenantId) };
  };
  const send = (event: string, payment: any) =>
    raw().post(new URL(hook.url).pathname).set('asaas-access-token', hook.token).send({ id: `evt_${uid()}`, event, dateCreated: '2026-11-27 10:00:00', payment });
  const outbox = (email: string) => app.get(MailService).outbox.filter((m) => m.to === email);

  it('gera o link, liga a indicada no cadastro e recusa autoindicação (mesmo CNPJ)', async () => {
    const cnpj = fakeCnpj();
    const referrer = await registerCompany(undefined, cnpj);
    const s = (await referrer.api.get('/referrals')).body;
    expect(s.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(s.link).toBe(`https://distribuiflow.tech/?indicacao=${s.code}`);
    expect((await referrer.api.get('/referrals')).body.code).toBe(s.code); // estável

    const friend = await signup(s.code.toLowerCase(), fakeCnpj());
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: friend.tenantId } })).referredByTenantId).toBe(referrer.tenantId);
    const same = await signup(s.code, cnpj);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: same.tenantId } })).referredByTenantId).toBeNull();
    const invalid = await signup('NAOEXISTE', fakeCnpj());
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: invalid.tenantId } })).referredByTenantId).toBeNull();

    const list = (await referrer.api.get('/referrals')).body;
    expect(list.referred).toHaveLength(1);
    expect(list.referred[0]).toMatchObject({ rewarded: false });
  });

  it('1ª mensalidade paga: 1 mês grátis para as duas (uma vez só) e aplicação automática', async () => {
    const referrer = await registerCompany(undefined, fakeCnpj());
    const code = (await referrer.api.get('/referrals')).body.code;
    const friend = await signup(code, fakeCnpj());
    const ownerReferrer = (await prisma.membership.findFirstOrThrow({ where: { tenantId: referrer.tenantId, role: { key: 'owner' } }, include: { user: true } })).user.email;

    // Avaliação da indicada termina → assinatura no Asaas com a 1ª cobrança
    await prisma.subscription.update({ where: { tenantId: friend.tenantId }, data: { currentPeriodEnd: new Date(Date.now() - DAY) } });
    await admin.post('/platform/billing/run');
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: friend.tenantId } });
    const first = [...fake.payments.values()].find((p) => p.subscription === sub.providerSubscriptionId)!;

    expect((await send('PAYMENT_RECEIVED', { ...first, status: 'RECEIVED' })).body.status).toBe('PROCESSED');
    expect((await send('PAYMENT_CONFIRMED', { ...first, status: 'CONFIRMED' })).body.status).toBe('PROCESSED'); // reentrega: não credita de novo
    const [a, b] = await Promise.all([
      prisma.subscription.findUniqueOrThrow({ where: { tenantId: friend.tenantId } }),
      prisma.subscription.findUniqueOrThrow({ where: { tenantId: referrer.tenantId } }),
    ]);
    expect(a.freeMonthsPending + a.freeMonthsUsed).toBe(1);
    expect(b.freeMonthsPending + b.freeMonthsUsed).toBe(1);
    expect(outbox(ownerReferrer).some((m) => /sua indicação deu certo/.test(m.subject))).toBe(true);
    expect((await referrer.api.get('/referrals')).body.referred[0]).toMatchObject({ rewarded: true });

    // Quem indicou ainda está em avaliação: a avaliação ganha +1 mês
    const before = b.currentPeriodEnd.getTime();
    // A indicada já tem a próxima mensalidade gerada no Asaas: ela é removida (não será cobrada)
    const next = { id: `pay_${uid()}`, subscription: sub.providerSubscriptionId, value: first.value, dueDate: ymd(new Date(Date.now() + 30 * DAY)), status: 'PENDING', billingType: 'UNDEFINED', invoiceUrl: 'https://sandbox.asaas.com/i/y' };
    fake.payments.set(next.id, next);
    await admin.post('/platform/billing/run');

    const [a2, b2] = await Promise.all([
      prisma.subscription.findUniqueOrThrow({ where: { tenantId: friend.tenantId } }),
      prisma.subscription.findUniqueOrThrow({ where: { tenantId: referrer.tenantId } }),
    ]);
    expect(b2).toMatchObject({ freeMonthsPending: 0, freeMonthsUsed: 1 });
    expect(b2.currentPeriodEnd.getTime()).toBeGreaterThan(before + 27 * DAY);
    expect(a2).toMatchObject({ freeMonthsPending: 0, freeMonthsUsed: 1 });
    expect(fake.calls.some((c) => c.method === 'DELETE' && c.path === `/payments/${next.id}`)).toBe(true);
    expect((await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { providerPaymentId: next.id } })).status).toBe('CANCELLED');

    // Rodar de novo não remove mais nada
    const deletes = fake.calls.filter((c) => c.method === 'DELETE').length;
    await admin.post('/platform/billing/run');
    expect(fake.calls.filter((c) => c.method === 'DELETE').length).toBe(deletes);
  });

  it('só quem gerencia a empresa vê o link', async () => {
    const r = await registerCompany();
    expect((await raw().get('/api/referrals')).status).toBe(401);
    expect((await r.api.get('/referrals')).status).toBe(200);
  });
});
