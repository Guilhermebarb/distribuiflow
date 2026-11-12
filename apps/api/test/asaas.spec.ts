/**
 * Asaas por empresa: conexão com chave cifrada, Pix no PDV, boleto de título a receber e webhook
 * autenticado por token. A API do Asaas é simulada (nenhuma chamada externa).
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { AsaasClient } from '../src/modules/payments/asaas.client';
import { app, fakeCnpj, raw, registerCompany, startApp, uid } from './helpers';

const VALID = '$aact_hmlg_000000000000000000000000chave-de-teste';

/** Asaas falso em memória. */
function fakeAsaas() {
  const calls: { method: string; path: string; body?: any; key?: string }[] = [];
  const payments = new Map<string, any>();
  let n = 0;
  AsaasClient.fetchImpl = (async (url: any, init: any) => {
    const u = new URL(String(url));
    const path = u.pathname.replace(/^\/v3/, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    const key = init.headers.access_token;
    calls.push({ method: init.method, path: path + u.search, body, key });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (key !== VALID) return json(401, { errors: [{ code: 'invalid_access_token', description: 'invalid' }] });
    if (init.method === 'GET' && path === '/customers') return json(200, { data: [] });
    if (init.method === 'POST' && path === '/customers') return json(200, { id: `cus_${++n}` });
    if (init.method === 'POST' && path === '/payments') {
      const p = { id: `pay_${uid()}`, status: 'PENDING', customer: body.customer, billingType: body.billingType, value: body.value, netValue: +(body.value - 0.99).toFixed(2), dueDate: body.dueDate, invoiceUrl: 'https://sandbox.asaas.com/i/x', bankSlipUrl: body.billingType === 'BOLETO' ? 'https://sandbox.asaas.com/b/pdf/x' : null, externalReference: body.externalReference };
      payments.set(p.id, p);
      return json(200, p);
    }
    let m = path.match(/^\/payments\/([^/]+)\/pixQrCode$/);
    if (m) return json(200, { encodedImage: 'iVBORw0KGgo=', payload: `00020126PIX-${m[1]}`, expirationDate: '2099-12-31 23:59:59' });
    m = path.match(/^\/payments\/([^/]+)\/identificationField$/);
    if (m) return json(200, { identificationField: '00190000090123456789012345678901234567890123', nossoNumero: '123', barCode: '0019' });
    m = path.match(/^\/payments\/([^/]+)$/);
    if (m && init.method === 'DELETE') return json(200, { deleted: true, id: m[1] });
    return json(404, { errors: [{ description: 'não simulado' }] });
  }) as any;
  return { calls, payments };
}

const event = (type: string, p: any, value = p.value) => ({ id: `evt_${uid()}`, event: type, dateCreated: '2026-11-12 10:00:00', payment: { ...p, value, netValue: +(value - 0.99).toFixed(2) } });

describe('Asaas por empresa', () => {
  const original = AsaasClient.fetchImpl;
  let fake: ReturnType<typeof fakeAsaas>;
  beforeAll(async () => { await startApp(); fake = fakeAsaas(); });
  afterAll(async () => { AsaasClient.fetchImpl = original; await app.close(); });

  async function connected(document?: string) {
    const r = await registerCompany(undefined, document, 'pro');
    const res = await r.api.put('/integrations/asaas', { environment: 'SANDBOX', apiKey: VALID });
    expect(res.status).toBe(200);
    return { ...r, integration: res.body };
  }
  const hook = (i: any, body: unknown, token = i.webhookToken) =>
    raw().post(new URL(i.webhookUrl).pathname).set('asaas-access-token', token).send(body as object);

  it('conecta validando ambiente e chave; a chave fica cifrada e não volta para a tela', async () => {
    const r = await registerCompany(undefined, undefined, 'pro');
    expect((await r.api.put('/integrations/asaas', { environment: 'PRODUCTION', apiKey: VALID })).body.code).toBe('ASAAS_KEY_ENV');
    expect((await r.api.put('/integrations/asaas', { environment: 'SANDBOX', apiKey: '$aact_hmlg_chave-errada-0000000000' })).body.code).toBe('ASAAS_UNAUTHORIZED');
    const ok = await r.api.put('/integrations/asaas', { environment: 'SANDBOX', apiKey: VALID });
    expect(ok.body).toMatchObject({ connected: true, environment: 'SANDBOX', enabled: true });
    expect(ok.body.webhookUrl).toMatch(/\/api\/webhooks\/asaas\/[0-9a-f]{32}$/);
    expect(ok.body.webhookToken.length).toBeGreaterThanOrEqual(32);
    expect(JSON.stringify(ok.body)).not.toContain(VALID);
    const row = await app.get(PrismaService).tenantIntegration.findFirstOrThrow({ where: { tenantId: r.tenantId } });
    expect(row.apiKeyEnc).not.toContain('aact');
    const audit = (await r.api.get('/reports/audit')).body.rows;
    expect(JSON.stringify(audit)).not.toContain(VALID);
    // Caixa não acessa a integração
    expect((await r.api.delete('/integrations/asaas')).status).toBe(200);
    expect((await r.api.get('/integrations/asaas')).body).toEqual({ connected: false });
  });

  it('Pix no PDV: exige CPF/CNPJ do pagador, baixa pelo webhook com token, tarifa lançada, idempotente', async () => {
    const semCnpj = await connected();
    expect((await semCnpj.api.post('/payments/pix/charges', { amount: '10.00' })).body.code).toBe('PAYER_DOCUMENT');

    const a = await connected(fakeCnpj());
    const charge = await a.api.post('/payments/pix/charges', { amount: '25.50' });
    expect(charge.status).toBe(201);
    expect(charge.body).toMatchObject({ provider: 'asaas', sandbox: true, amount: '25.5' });
    expect(charge.body.payload).toContain('PIX-');
    const p = fake.payments.get(charge.body.chargeId);
    expect(p).toMatchObject({ billingType: 'PIX', value: 25.5, externalReference: charge.body.id });

    // Token errado / de outra empresa: rejeitado
    const b = await connected(fakeCnpj());
    expect((await hook(a.integration, event('PAYMENT_RECEIVED', p), 'token-errado')).status).toBe(422);
    const cross = await hook(b.integration, event('PAYMENT_RECEIVED', p));
    expect(cross.body.status).toBe('IGNORED');
    expect((await a.api.get(`/payments/pix/charges/${charge.body.id}`)).body.status).toBe('PENDING');

    const ev = event('PAYMENT_RECEIVED', p);
    expect((await hook(a.integration, ev)).body.status).toBe('PROCESSED');
    expect((await hook(a.integration, ev)).body.status).toBe('DUPLICATE');
    expect((await hook(a.integration, event('PAYMENT_CONFIRMED', p))).body.status).toBe('IGNORED');
    const t = await app.get(PrismaService).paymentTransaction.findUniqueOrThrow({ where: { id: charge.body.id } });
    expect(t.status).toBe('CONFIRMED');
    expect(t.feeAmount.toString()).toBe('0.99');
    const moves = await app.get(PrismaService).bankMovement.findMany({ where: { paymentTransactionId: t.id } });
    expect(moves.map((m) => m.amount.toString()).sort()).toEqual(['-0.99', '25.5']);
  });

  it('boleto de título a receber: exige cliente com documento, reaproveita pendente e dá baixa no título', async () => {
    const a = await connected(fakeCnpj());
    const due = new Date(Date.now() + 5 * 86400_000).toISOString();
    const semCliente = (await a.api.post('/finance/receivables', { description: 'Sem cliente', amount: '100', firstDueDate: due })).body[0];
    expect((await a.api.post(`/payments/receivables/${semCliente.id}/boleto`)).body.code).toBe('PAYER_REQUIRED');

    const customer = (await a.api.post('/customers', { name: 'Mercado Bom Preço', document: fakeCnpj() })).body;
    const title = (await a.api.post('/finance/receivables', { partnerId: customer.id, description: 'Pedido 123', amount: '300', firstDueDate: due })).body[0];
    const b1 = await a.api.post(`/payments/receivables/${title.id}/boleto`);
    expect(b1.status).toBe(201);
    expect(b1.body).toMatchObject({ status: 'PENDING', amount: '300' });
    expect(b1.body.boletoLine).toMatch(/^\d{44,48}$/);
    expect(b1.body.boletoUrl).toContain('/b/pdf/');
    expect((await a.api.post(`/payments/receivables/${title.id}/boleto`)).body.id).toBe(b1.body.id); // não duplica

    const p = fake.payments.get(b1.body.chargeId);
    expect(p).toMatchObject({ billingType: 'BOLETO', value: 300 });
    expect((await hook(a.integration, event('PAYMENT_OVERDUE', p))).body.status).toBe('PROCESSED');
    expect((await a.api.get(`/payments/receivables/${title.id}/charges`)).body.charges[0].status).toBe('PENDING'); // boleto vencido segue pagável
    expect((await hook(a.integration, event('PAYMENT_RECEIVED', p, 306))).body.status).toBe('PROCESSED'); // pago com multa/juros
    const after = (await a.api.get(`/finance/titles/receivables/${title.id}`)).body;
    expect(after.status).toBe('PAID');
    expect(after.receivedAmount).toBe('300');
    expect((await a.api.post(`/payments/receivables/${title.id}/boleto`)).body.code).toBe('TITLE_CLOSED');
  });

  it('cancelamento de cobrança pendente', async () => {
    const a = await connected(fakeCnpj());
    const customer = (await a.api.post('/customers', { name: 'Cliente CPF', document: '52998224725' })).body;
    const title = (await a.api.post('/finance/receivables', { partnerId: customer.id, description: 'Parcela', amount: '50', firstDueDate: new Date().toISOString() })).body[0];
    const b = (await a.api.post(`/payments/receivables/${title.id}/boleto`)).body;
    expect((await a.api.post(`/payments/charges/${b.id}/cancel`)).body.ok).toBe(true);
    expect(fake.calls.some((c) => c.method === 'DELETE' && c.path === `/payments/${b.chargeId}`)).toBe(true);
    expect((await a.api.post(`/payments/charges/${b.id}/cancel`)).body.code).toBe('CHARGE_NOT_PENDING');
  });
});
