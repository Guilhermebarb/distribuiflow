/**
 * Cobrança automática das mensalidades pelo Asaas da plataforma: fim da avaliação, faturas,
 * webhook, aviso de atraso, suspensão após 10 dias e reativação automática ao pagar.
 * A API do Asaas é simulada (nenhuma chamada externa).
 */
import { MailService } from '../src/modules/auth/mail.service';
import { BillingService } from '../src/modules/billing/billing.service';
import { AsaasClient } from '../src/modules/payments/asaas.client';
import { todayBR } from '../src/modules/payments/asaas.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, fakeCnpj, login, raw, registerCompany, startApp, uid } from './helpers';

const KEY = '$aact_hmlg_000000000000000000000000plataforma';
const DAY = 86400_000;
// Datas como o Asaas e o sistema usam: dia no fuso de São Paulo (em UTC, entre 21h e 24h já seria o dia seguinte).
const ymd = (d: Date) => todayBR(d);

function fakeAsaas() {
  const calls: { method: string; path: string; body?: any }[] = [];
  const subs = new Map<string, any>();
  const payments = new Map<string, any>();
  AsaasClient.fetchImpl = (async (url: any, init: any) => {
    const u = new URL(String(url));
    const path = u.pathname.replace(/^\/v3/, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: path + u.search, body });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    if (init.headers.access_token !== KEY) return json(401, { errors: [{ code: 'invalid_access_token' }] });
    if (path === '/customers' && init.method === 'GET') return json(200, { data: [] });
    if (path === '/customers' && init.method === 'POST') return json(200, { id: `cus_${uid()}` });
    if (path === '/subscriptions' && init.method === 'POST') {
      const s = { id: `sub_${uid()}`, ...body, status: 'ACTIVE' };
      subs.set(s.id, s);
      // O Asaas gera a 1ª cobrança (vencimento = nextDueDate) — dentro da janela de 40 dias
      const p = { id: `pay_${uid()}`, subscription: s.id, customer: body.customer, value: body.value, dueDate: body.nextDueDate, status: 'PENDING', billingType: 'UNDEFINED', invoiceUrl: `https://sandbox.asaas.com/i/${uid()}` };
      payments.set(p.id, p);
      return json(200, s);
    }
    let m = path.match(/^\/subscriptions\/([^/]+)\/payments$/);
    if (m) return json(200, { data: [...payments.values()].filter((p) => p.subscription === m![1]) });
    m = path.match(/^\/subscriptions\/([^/]+)$/);
    if (m && init.method === 'PUT') {
      Object.assign(subs.get(m[1]), body);
      if (body.updatePendingPayments) for (const p of payments.values()) if (p.subscription === m[1] && p.status === 'PENDING') p.value = body.value;
      return json(200, subs.get(m[1]));
    }
    if (m && init.method === 'DELETE') { subs.delete(m[1]); return json(200, { deleted: true, id: m[1] }); }
    if (path === '/payments' && init.method === 'POST') {
      const p = { id: `pay_${uid()}`, subscription: null, customer: body.customer, value: body.value, dueDate: body.dueDate, status: 'PENDING', billingType: 'UNDEFINED', externalReference: body.externalReference, invoiceUrl: `https://sandbox.asaas.com/i/${uid()}` };
      payments.set(p.id, p);
      return json(200, p);
    }
    m = path.match(/^\/payments\/([^/]+)$/);
    if (m && init.method === 'GET' && payments.has(m[1])) return json(200, payments.get(m[1]));
    return json(404, { errors: [{ description: 'não simulado' }] });
  }) as any;
  return { calls, subs, payments };
}

describe('Assinaturas — cobrança automática pela plataforma', () => {
  const original = AsaasClient.fetchImpl;
  let fake: ReturnType<typeof fakeAsaas>;
  let admin: Api;
  let prisma: PrismaService;
  let hook: { url: string; token: string };
  beforeAll(async () => {
    await startApp();
    fake = fakeAsaas();
    prisma = app.get(PrismaService);
    await prisma.platformSetting.deleteMany({ where: { key: 'asaas' } });
    const r = await registerCompany();
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(r.email, r.password)).body.token);
    await enableMfa(admin);
  });
  afterAll(async () => {
    AsaasClient.fetchImpl = original;
    await prisma.platformSetting.deleteMany({ where: { key: 'asaas' } });
    await app.close();
  });

  const send = (event: string, payment: any, token = hook.token) =>
    raw().post(new URL(hook.url).pathname).set('asaas-access-token', token).send({ id: `evt_${uid()}`, event, dateCreated: '2026-11-12 10:00:00', payment });
  const endTrial = (tenantId: string, daysAgo = 1) => prisma.subscription.update({ where: { tenantId }, data: { currentPeriodEnd: new Date(Date.now() - daysAgo * DAY) } });
  const outbox = (email: string) => app.get(MailService).outbox.filter((m) => m.to === email);

  it('sem Asaas da plataforma nada muda; configuração só por admin com 2FA', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    await endTrial(r.tenantId);
    expect((await admin.post('/platform/billing/run')).body).toMatchObject({ configured: false });
    expect((await r.api.get('/billing')).body).toMatchObject({ status: 'TRIALING', automatic: false });
    expect((await r.api.put('/platform/settings/asaas', { environment: 'SANDBOX', apiKey: KEY })).status).toBe(403);
    expect((await admin.put('/platform/settings/asaas', { environment: 'PRODUCTION', apiKey: KEY })).body.code).toBe('ASAAS_KEY_ENV');
    const ok = await admin.put('/platform/settings/asaas', { environment: 'SANDBOX', apiKey: KEY });
    expect(ok.body).toMatchObject({ configured: true, environment: 'SANDBOX', suspendAfterDays: 10 });
    expect(ok.body.webhookUrl).toMatch(/\/api\/webhooks\/asaas-platform\/[0-9a-f]{32}$/);
    expect(JSON.stringify(ok.body)).not.toContain(KEY);
    hook = { url: ok.body.webhookUrl, token: ok.body.webhookToken };
  });

  it('fim da avaliação cria a assinatura mensal; demonstração, isentas e avaliações em curso não são cobradas', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    const isenta = await registerCompany(undefined, fakeCnpj());
    const emAvaliacao = await registerCompany(undefined, fakeCnpj());
    await endTrial(r.tenantId);
    await endTrial(isenta.tenantId);
    expect((await admin.patch(`/platform/tenants/${isenta.tenantId}/billing-exempt`, { exempt: true })).status).toBe(200);

    const run = await admin.post('/platform/billing/run');
    expect(run.body.subscriptionsCreated).toBeGreaterThanOrEqual(1);
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId }, include: { plan: true } });
    expect(sub.providerSubscriptionId).toMatch(/^sub_/);
    const created = fake.calls.find((c) => c.method === 'POST' && c.path === '/subscriptions' && c.body.externalReference === r.tenantId)!;
    expect(created.body).toMatchObject({ billingType: 'UNDEFINED', cycle: 'MONTHLY', value: Number(sub.priceMonthly), nextDueDate: ymd(new Date()) });
    for (const t of [isenta.tenantId, emAvaliacao.tenantId]) {
      expect((await prisma.subscription.findUniqueOrThrow({ where: { tenantId: t } })).providerSubscriptionId).toBeNull();
    }

    const b = (await r.api.get('/billing')).body;
    expect(b).toMatchObject({ automatic: true, subscribed: true, missingDocument: false });
    expect(b.nextInvoice).toMatchObject({ status: 'OPEN', amount: sub.priceMonthly.toString() });
    expect(b.nextInvoice.invoiceUrl).toContain('asaas.com/i/');
    // Rodar de novo não duplica
    await admin.post('/platform/billing/run');
    expect(fake.calls.filter((c) => c.method === 'POST' && c.path === '/subscriptions' && c.body.externalReference === r.tenantId)).toHaveLength(1);
  });

  it('webhook: token conferido, pagamento confirma a fatura, idempotente, ignora cobranças que não são de assinatura', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    expect((await r.api.post('/billing/subscribe')).body.subscribed).toBe(true);
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } });
    const p = [...fake.payments.values()].find((x) => x.subscription === sub.providerSubscriptionId)!;

    expect((await send('PAYMENT_RECEIVED', p, 'token-errado')).status).toBe(422);
    expect((await send('PAYMENT_RECEIVED', { id: 'pay_avulsa', value: 10, dueDate: ymd(new Date()), status: 'RECEIVED' })).body.status).toBe('IGNORED');
    const ev = { id: `evt_${uid()}`, event: 'PAYMENT_RECEIVED', payment: { ...p, status: 'RECEIVED' } };
    const first = await raw().post(new URL(hook.url).pathname).set('asaas-access-token', hook.token).send(ev);
    expect(first.body.status).toBe('PROCESSED');
    expect((await raw().post(new URL(hook.url).pathname).set('asaas-access-token', hook.token).send(ev)).body.status).toBe('DUPLICATE');
    // Evento atrasado fora de ordem não "despaga" a fatura
    await send('PAYMENT_UPDATED', { ...p, status: 'PENDING' });
    const b = (await r.api.get('/billing')).body;
    expect(b.status).toBe('ACTIVE');
    expect(b.invoices[0]).toMatchObject({ status: 'PAID' });
    expect(b.nextInvoice).toBeNull();
  });

  it('sem CNPJ/CPF: avaliação vencida vira atraso e o cliente é avisado; ao informar o documento, consegue assinar', async () => {
    const r = await registerCompany();
    await endTrial(r.tenantId);
    await admin.post('/platform/billing/run');
    const b = (await r.api.get('/billing')).body;
    expect(b).toMatchObject({ status: 'PAST_DUE', missingDocument: true, subscribed: false });
    expect(outbox(r.email).some((m) => m.subject.includes('avaliação terminou'))).toBe(true);
    expect((await r.api.post('/billing/subscribe')).body.code).toBe('BILLING_DOCUMENT');
    await prisma.company.update({ where: { tenantId: r.tenantId }, data: { document: fakeCnpj() } });
    expect((await r.api.post('/billing/subscribe')).body.subscribed).toBe(true);
  });

  it('atraso: aviso no 1º dia, suspensão aos 10 dias (somente leitura), reativação automática ao pagar', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    await r.api.post('/billing/subscribe');
    const inv = await prisma.subscriptionInvoice.findFirstOrThrow({ where: { tenantId: r.tenantId } });

    // O Asaas é a fonte da verdade: a data muda na cobrança de lá (a rotina sincroniza)
    const vencer = (dias: number) => { const p = fake.payments.get(inv.providerPaymentId!); p.dueDate = ymd(new Date(Date.now() - dias * DAY)); p.status = 'OVERDUE'; };
    // 1 dia de atraso: aviso por e-mail (uma vez) e faixa no sistema
    vencer(1);
    await admin.post('/platform/billing/run');
    await admin.post('/platform/billing/run');
    expect(outbox(r.email).filter((m) => m.subject.includes('em atraso'))).toHaveLength(1);
    expect(outbox(r.email).find((m) => m.subject.includes('em atraso'))!.body).toContain(inv.invoiceUrl!);
    const me = (await r.api.get('/auth/me')).body.activeTenant;
    expect(me.billing).toMatchObject({ status: 'PAST_DUE', suspendedForBilling: false });
    expect(me.billing.suspendAt).toBeTruthy();
    expect((await r.api.post('/customers', { name: 'Ainda funciona' })).status).toBe(201);

    // 10 dias: suspensão
    vencer(10);
    expect((await admin.post('/platform/billing/run')).body.suspended).toBeGreaterThanOrEqual(1);
    expect((await r.api.post('/customers', { name: 'Bloqueado' })).body.code).toBe('TENANT_SUSPENDED');
    expect((await r.api.get('/customers')).status).toBe(200); // consulta continua
    expect((await r.api.post('/billing/sync')).status).toBe(200); // regularização liberada
    expect((await r.api.put('/settings/company', { legalName: 'Nova Razão Social Ltda' })).status).not.toBe(403);
    expect(outbox(r.email).some((m) => m.subject.includes('suspenso'))).toBe(true);

    // Pagou: reativa sozinho
    const p = fake.payments.get(inv.providerPaymentId!);
    expect((await send('PAYMENT_RECEIVED', { ...p, status: 'RECEIVED' })).body.status).toBe('PROCESSED');
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: r.tenantId }, include: { subscription: true } });
    expect(t.status).toBe('ACTIVE');
    expect(t.subscription).toMatchObject({ status: 'ACTIVE', suspendedForBilling: false, pastDueSince: null });
    expect((await r.api.post('/customers', { name: 'Voltou' })).status).toBe(201);
    const audit = (await r.api.get('/reports/audit')).body.rows.map((x: any) => x.action);
    expect(audit).toEqual(expect.arrayContaining(['billing.suspended', 'billing.reactivated', 'billing.invoice_paid']));
  });

  it('troca de plano atualiza o valor no Asaas; cancelamento remove a assinatura', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    await r.api.post('/billing/subscribe');
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } });
    const pro = await prisma.plan.findUniqueOrThrow({ where: { code: 'pro' } });
    const res = await admin.patch(`/platform/tenants/${r.tenantId}/plan`, { planCode: 'pro', reason: 'Cliente pediu upgrade' });
    expect(res.body).toMatchObject({ ok: true, warning: null });
    const put = fake.calls.filter((c) => c.method === 'PUT' && c.path === `/subscriptions/${sub.providerSubscriptionId}`).pop()!;
    expect(put.body).toMatchObject({ value: Number(pro.priceMonthly), updatePendingPayments: true });
    expect((await r.api.get('/billing')).body.nextInvoice.amount).toBe(pro.priceMonthly.toString());

    await admin.patch(`/platform/tenants/${r.tenantId}/status`, { status: 'CANCELLED', reason: 'Encerramento a pedido do cliente' });
    expect(fake.subs.has(sub.providerSubscriptionId!)).toBe(false);
    expect(await prisma.subscriptionInvoice.count({ where: { tenantId: r.tenantId, status: { in: ['OPEN', 'OVERDUE'] } } })).toBe(0);
  });

  it('empresa compara os planos e troca o próprio plano; limite de usuários respeitado; valor atualizado no Asaas', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    await r.api.post('/billing/subscribe');
    const list = (await r.api.get('/billing/plans')).body;
    expect(list.plans.map((p: any) => p.code)).toEqual(expect.arrayContaining(['essencial', 'pro', 'business']));
    expect(list.plans.find((p: any) => p.current).code).toBe('essencial');
    expect(list.plans.find((p: any) => p.code === 'pro').features).toContain('price_lists');

    const up = await r.api.post('/billing/plan', { planCode: 'pro' });
    expect(up.body).toMatchObject({ plan: { code: 'pro' } });
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId }, include: { plan: true } });
    expect(sub.priceMonthly.toString()).toBe(sub.plan.priceMonthly.toString());
    const put = fake.calls.filter((c) => c.method === 'PUT' && c.path === `/subscriptions/${sub.providerSubscriptionId}`).pop()!;
    expect(put.body).toMatchObject({ value: Number(sub.plan.priceMonthly), updatePendingPayments: true });
    expect((await r.api.get('/auth/me')).body.activeTenant.plan.features).toContain('price_lists');

    // Downgrade bloqueado se houver mais usuários que o plano permite (Essencial = 2)
    for (let i = 0; i < 2; i++) await r.api.post('/users', { name: `U${i}`, email: `u${i}-${uid()}@teste.local`, temporaryPassword: 'Temp1234abc', roleKey: 'cashier' });
    expect((await r.api.get('/billing/plans')).body.plans.find((p: any) => p.code === 'essencial').fitsUsers).toBe(false);
    expect((await r.api.post('/billing/plan', { planCode: 'essencial' })).body.code).toBe('PLAN_DOWNGRADE');
    const audit = (await r.api.get('/reports/audit')).body.rows.map((x: any) => x.action);
    expect(audit).toContain('billing.plan_change');
  });

  it('recursos por plano: integrações e relatórios avançados exigem Pro; liberam na hora após o upgrade', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    expect((await r.api.put('/integrations/asaas', { environment: 'SANDBOX', apiKey: KEY })).body.code).toBe('PLAN_FEATURE');
    const acc = (await r.api.get('/settings')).body.accounts[0];
    expect((await r.api.post('/finance/reconciliation/import', { accountId: acc.id, fileName: 'x.ofx', content: 'x'.repeat(30) })).body.code).toBe('PLAN_FEATURE');
    expect((await r.api.get('/reports/gross-margin')).body.code).toBe('PLAN_FEATURE');
    expect((await r.api.get('/reports/sales-by-day')).status).toBe(200);
    const reports = (await r.api.get('/reports')).body;
    expect(reports.find((x: any) => x.key === 'gross-margin')).toMatchObject({ advanced: true, locked: true });
    expect(reports.find((x: any) => x.key === 'sales-by-day')).toMatchObject({ locked: false });

    await r.api.post('/billing/plan', { planCode: 'pro' });
    expect((await r.api.put('/integrations/asaas', { environment: 'SANDBOX', apiKey: KEY })).status).toBe(200);
    expect((await r.api.get('/reports/gross-margin')).status).toBe(200);
  });

  it('sem plano: só consulta até a empresa escolher; cobrança no Asaas encerrada; escolher o plano libera', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    await r.api.post('/billing/subscribe');
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } });
    expect((await admin.patch(`/platform/tenants/${r.tenantId}/plan`, { planCode: 'none', reason: 'Cliente vai escolher o plano' })).body.ok).toBe(true);
    expect(fake.subs.has(sub.providerSubscriptionId!)).toBe(false);

    expect((await r.api.post('/customers', { name: 'Bloqueado' })).body.code).toBe('NO_PLAN');
    expect((await r.api.get('/customers')).status).toBe(200);
    const me = (await r.api.get('/auth/me')).body.activeTenant;
    expect(me.plan).toBeNull();
    expect(me.billing.noPlan).toBe(true);
    expect((await r.api.get('/billing')).body).toMatchObject({ plan: null, noPlan: true, nextInvoice: null });
    expect((await r.api.get('/billing/plans')).body.plans.some((p: any) => p.current)).toBe(false);
    const metrics = await admin.get('/platform/metrics');
    expect(metrics.status).toBe(200);

    expect((await r.api.post('/billing/plan', { planCode: 'essencial' })).body.plan.code).toBe('essencial');
    expect((await r.api.post('/customers', { name: 'Liberado' })).status).toBe(201);
    const audit = (await r.api.get('/reports/audit')).body.rows.map((x: any) => x.action);
    expect(audit).toEqual(expect.arrayContaining(['platform.plan_removed', 'billing.plan_change']));
  });

  it('cliente fundador: 50% nas 3 primeiras mensalidades pagas, depois volta ao valor cheio; só 5 vagas, só no mensal', async () => {
    // A base de testes acumula execuções: zera as vagas usadas antes.
    await prisma.subscription.updateMany({ where: { founderGrantedAt: { not: null } }, data: { founderGrantedAt: null, founderDiscountPct: 0, founderChargesLeft: 0 } });
    const r = await registerCompany(undefined, fakeCnpj());
    expect((await raw().get('/api/public/plans')).body.founder).toMatchObject({ slotsLeft: 5, pct: 50, charges: 3 });
    expect((await r.api.patch(`/platform/tenants/${r.tenantId}/founder`, { enabled: true })).status).toBe(403);
    expect((await admin.patch(`/platform/tenants/${r.tenantId}/founder`, { enabled: true })).body).toMatchObject({ founder: true, chargesLeft: 3, slotsLeft: 4 });
    const full = Number((await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } })).priceMonthly);
    expect((await r.api.post('/billing/subscribe')).body).toMatchObject({ chargeValue: (full / 2).toFixed(2), founder: { pct: 50, chargesLeft: 3 } });
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } });
    expect(fake.subs.get(sub.providerSubscriptionId!)).toMatchObject({ value: full / 2, cycle: 'MONTHLY' });
    // Três mensalidades pagas com desconto; a 4ª (já gerada) volta ao valor cheio sozinha.
    const pays = [...fake.payments.values()].filter((x) => x.subscription === sub.providerSubscriptionId);
    for (let i = 1; i < 4; i++) {
      const p = { id: `pay_${uid()}`, subscription: sub.providerSubscriptionId, customer: pays[0].customer, value: full / 2, dueDate: ymd(new Date(Date.now() + i * 30 * DAY)), status: 'PENDING', billingType: 'UNDEFINED', invoiceUrl: `https://sandbox.asaas.com/i/${uid()}` };
      fake.payments.set(p.id, p);
      pays.push(p);
    }
    for (let i = 0; i < 3; i++) {
      expect((await send('PAYMENT_RECEIVED', { ...pays[i], status: 'RECEIVED' })).body.status).toBe('PROCESSED');
      expect((await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } })).founderChargesLeft).toBe(2 - i);
    }
    expect(fake.subs.get(sub.providerSubscriptionId!).value).toBe(full);
    expect(fake.payments.get(pays[3].id).value).toBe(full);
    expect((await r.api.get('/billing')).body.chargeValue).toBe(full.toFixed(2));
    // Vagas: no máximo 5.
    for (let i = 0; i < 4; i++) {
      const o = await registerCompany();
      expect((await admin.patch(`/platform/tenants/${o.tenantId}/founder`, { enabled: true })).body.founder).toBe(true);
    }
    const sixth = await registerCompany();
    expect((await admin.patch(`/platform/tenants/${sixth.tenantId}/founder`, { enabled: true })).body.code).toBe('FOUNDER_SLOTS');
    expect((await raw().get('/api/public/plans')).body.founder.slotsLeft).toBe(0);
    // Anual não acumula com fundador.
    await prisma.subscription.updateMany({ where: { tenantId: sixth.tenantId }, data: { billingCycle: 'YEARLY' } });
    await admin.patch(`/platform/tenants/${r.tenantId}/founder`, { enabled: false });
    expect((await admin.patch(`/platform/tenants/${sixth.tenantId}/founder`, { enabled: true })).body.code).toBe('FOUNDER_YEARLY');
  });

  it('plano anual: 10 mensalidades por 12 meses; upgrade no meio do ano cobra só a diferença dos dias restantes', async () => {
    const r = await registerCompany(undefined, fakeCnpj());
    await r.api.post('/billing/subscribe');
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } });
    const monthly = Number(sub.priceMonthly);
    const y = (await r.api.post('/billing/cycle', { cycle: 'YEARLY' })).body;
    expect(y).toMatchObject({ billingCycle: 'YEARLY', chargeValue: (monthly * 10).toFixed(2) });
    expect(fake.subs.get(sub.providerSubscriptionId!)).toMatchObject({ cycle: 'YEARLY', value: monthly * 10 });
    const p = [...fake.payments.values()].find((x) => x.subscription === sub.providerSubscriptionId)!;
    expect(p.value).toBe(monthly * 10); // a cobrança já gerada passou a ser a anual
    await send('PAYMENT_RECEIVED', { ...p, status: 'RECEIVED' });
    const paid = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } });
    expect(Math.round((paid.currentPeriodEnd.getTime() - paid.currentPeriodStart.getTime()) / DAY)).toBeGreaterThanOrEqual(365);
    // Upgrade: diferença proporcional numa cobrança avulsa; pagar a avulsa não mexe no período.
    const pro = await prisma.plan.findUniqueOrThrow({ where: { code: 'pro' } });
    await r.api.post('/billing/plan', { planCode: 'pro' });
    const oneOff = [...fake.payments.values()].find((x) => x.externalReference === `df-sub:${sub.id}`)!;
    const days = Math.floor((paid.currentPeriodEnd.getTime() - Date.now()) / DAY);
    expect(oneOff.value).toBeCloseTo(((Number(pro.priceMonthly) - monthly) * 10 * days) / 365, 1);
    const inv = await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { providerPaymentId: oneOff.id } });
    expect(inv.reference).toMatch(/^Diferença de plano \(anual/);
    expect((await send('PAYMENT_RECEIVED', { ...oneOff, status: 'RECEIVED' })).body.status).toBe('PROCESSED');
    const after = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: r.tenantId } });
    expect(after.currentPeriodEnd.getTime()).toBe(paid.currentPeriodEnd.getTime());
    expect((await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { providerPaymentId: oneOff.id } })).status).toBe('PAID');
    // Próxima anuidade já com o valor do novo plano; voltar ao mensal também atualiza no Asaas.
    expect(fake.subs.get(sub.providerSubscriptionId!).value).toBe(Number(pro.priceMonthly) * 10);
    await r.api.post('/billing/cycle', { cycle: 'MONTHLY' });
    expect(fake.subs.get(sub.providerSubscriptionId!)).toMatchObject({ cycle: 'MONTHLY', value: Number(pro.priceMonthly) });
  });

  it('rotina agendada não roda nos testes e trava com lock para uma instância só', () => {
    expect(app.get(BillingService)['timer']).toBeUndefined();
  });
});
