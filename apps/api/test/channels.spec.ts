/**
 * Etapa F: WhatsApp oficial (Cloud API), maquininha integrada (Mercado Pago Point) e pedidos do iFood.
 * As APIs externas são simuladas; o que se testa é o comportamento do DistribuiFlow.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { PrismaService } from '../src/prisma/prisma.service';
import { encryptSecret } from '../src/modules/auth/totp';
import { WhatsappClient } from '../src/modules/integrations/whatsapp';
import { MercadoPagoClient, MercadoPagoService, validMpSignature } from '../src/modules/payments/mercadopago';
import { IfoodClient, IfoodService } from '../src/modules/integrations/ifood';
import { Api, app, key, raw, registerCompany, setupStore, startApp } from './helpers';

type Call = { url: string; method: string; body: any; headers: Record<string, string> };
const json = (status: number, data: unknown) => new Response(data === undefined ? null : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const parse = (b: any) => { try { return typeof b === 'string' ? JSON.parse(b) : b; } catch { return b; } };

describe('Canais e maquininha (Etapa F)', () => {
  let prisma: PrismaService;
  const originals = { wa: WhatsappClient.fetchImpl, mp: MercadoPagoClient.fetchImpl, ifood: IfoodClient.fetchImpl };
  beforeAll(async () => { await startApp(); prisma = app.get(PrismaService); });
  afterAll(async () => {
    WhatsappClient.fetchImpl = originals.wa; MercadoPagoClient.fetchImpl = originals.mp; IfoodClient.fetchImpl = originals.ifood;
    await prisma.platformSetting.deleteMany({ where: { key: 'ifood_platform' } });
    await app.close();
  });

  describe('WhatsApp oficial', () => {
    const calls: Call[] = [];
    let api: Api;
    let tenantId: string;
    let status: any;
    const SECRET = 'segredo-do-app-meta-123456';
    beforeAll(async () => {
      WhatsappClient.fetchImpl = (async (url: any, init: any) => {
        const call = { url: String(url), method: init?.method ?? 'GET', body: parse(init?.body), headers: init?.headers ?? {} };
        calls.push(call);
        if (call.method === 'GET') return call.headers.Authorization === 'Bearer token-valido-da-meta-0000000000' ? json(200, { id: '1234567890', display_phone_number: '+55 31 99999-0000', verified_name: 'Distribuidora Teste' }) : json(401, { error: { code: 190, message: 'Invalid OAuth access token' } });
        return json(200, { messaging_product: 'whatsapp', contacts: [{ wa_id: call.body.to.replace('+', '') }], messages: [{ id: `wamid.OUT${calls.length}` }] });
      }) as any;
      const r = await registerCompany(undefined, undefined, 'pro');
      api = r.api; tenantId = r.tenantId;
    });
    const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
    const post = (body: unknown, signature?: string) => {
      const s = JSON.stringify(body);
      return raw().post(`/api/webhooks/whatsapp/${status.webhookUrl.split('/').pop()}`).set('Content-Type', 'application/json').set('x-hub-signature-256', signature ?? sign(s)).send(s);
    };
    const incoming = (id: string, from: string, text: string, ts = Math.floor(Date.now() / 1000)) => ({
      object: 'whatsapp_business_account',
      entry: [{ id: 'WABA1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '5531999990000', phone_number_id: '1234567890' }, contacts: [{ profile: { name: 'João do Bar' }, wa_id: from }], messages: [{ from, id, timestamp: String(ts), type: 'text', text: { body: text } }] } }] }],
    });

    it('conecta conferindo o número na Meta; token errado é recusado e nada é gravado', async () => {
      const bad = await api.put('/integrations/whatsapp', { phoneNumberId: '1234567890', accessToken: 'token-errado-da-meta-00000000000', appSecret: SECRET });
      expect(bad.body.code).toBe('WHATSAPP_UNAUTHORIZED');
      const ok = await api.put('/integrations/whatsapp', { phoneNumberId: '1234567890', accessToken: 'token-valido-da-meta-0000000000', appSecret: SECRET });
      expect(ok.status).toBe(200);
      status = ok.body;
      expect(status).toMatchObject({ connected: true, displayPhone: '+55 31 99999-0000', verifiedName: 'Distribuidora Teste' });
      expect(JSON.stringify(status)).not.toContain('token-valido');
      expect(JSON.stringify(status)).not.toContain(SECRET);
    });

    it('verificação do webhook devolve o desafio só com o token certo', async () => {
      const id = status.webhookUrl.split('/').pop();
      const okv = await raw().get(`/api/webhooks/whatsapp/${id}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(status.verifyToken)}&hub.challenge=987654`);
      expect(okv.status).toBe(200);
      expect(okv.text).toBe('987654');
      expect((await raw().get(`/api/webhooks/whatsapp/${id}?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=1`)).status).toBe(403);
    });

    it('mensagem recebida: assinatura conferida, cliente reconhecido pelo celular, sem duplicar', async () => {
      const cust = await api.post('/customers', { name: 'Bar do João', whatsapp: '(31) 98888-7777' });
      expect((await post(incoming('wamid.IN1', '5531988887777', 'Oi, quero 2 caixas'), 'sha256=00')).status).toBe(401);
      const r = await post(incoming('wamid.IN1', '5531988887777', 'Oi, quero 2 caixas'));
      expect(r.status).toBe(200);
      expect(r.body.received).toBe(1);
      expect((await post(incoming('wamid.IN1', '5531988887777', 'Oi, quero 2 caixas'))).body.received).toBe(0); // reentrega
      // Outro número da Meta (de outra empresa) é ignorado
      const other = incoming('wamid.X', '5531911112222', 'oi');
      other.entry[0].changes[0].value.metadata.phone_number_id = '999';
      expect((await post(other)).body.received).toBe(0);

      const list = (await api.get('/whatsapp/conversations')).body;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ waId: '5531988887777', contactName: 'João do Bar', customerId: cust.body.id, customerName: 'Bar do João', unread: 1, windowOpen: true });
      const conv = (await api.get('/whatsapp/conversations/5531988887777')).body;
      expect(conv.messages[0]).toMatchObject({ direction: 'IN', body: 'Oi, quero 2 caixas' });
      expect((await api.get('/whatsapp/unread')).body.unread).toBe(0);
    });

    it('resposta dentro da janela de 24 h; status de entrega atualiza; fora da janela exige modelo', async () => {
      const s = await api.post('/whatsapp/conversations/5531988887777/send', { text: 'Separando seu pedido!' });
      expect(s.status).toBe(201);
      const sent = calls.filter((c) => c.method === 'POST').pop()!;
      expect(sent.url).toBe('https://graph.facebook.com/v27.0/1234567890/messages');
      expect(sent.body).toMatchObject({ messaging_product: 'whatsapp', to: '+5531988887777', type: 'text', text: { body: 'Separando seu pedido!' } });
      const delivered = { object: 'whatsapp_business_account', entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1234567890' }, statuses: [{ id: s.body.wamid, status: 'read', recipient_id: '5531988887777' }] } }] }] };
      expect((await post(delivered)).body.updated).toBe(1);
      expect((await api.get('/whatsapp/conversations/5531988887777')).body.messages.pop().status).toBe('READ');

      // Cliente que nunca escreveu (ou há mais de 24 h): texto livre bloqueado
      expect((await api.post('/whatsapp/conversations/5531977776666/send', { text: 'Promoção!' })).body.code).toBe('WHATSAPP_WINDOW_CLOSED');
    });

    it('aviso de status do pedido: texto na janela; modelo fora dela; automático quando ligado', async () => {
      const { productId } = await setupStore(api, { boxes: 1 });
      const order = async (phone: string) => (await api.post('/orders', { channel: 'WHATSAPP', customerName: 'Maria Souza', customerPhone: phone, deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'PIX', idempotencyKey: key() })).body;
      const inWindow = await order('31988887777');
      const n1 = await api.post(`/whatsapp/orders/${inWindow.id}/notify`);
      expect(n1.status).toBe(200);
      expect(n1.body).toMatchObject({ type: 'text' });
      expect(n1.body.body.startsWith(`Olá, Maria! Seu pedido #${inWindow.number} está recebido.
Acompanhe: `)).toBe(true);
      expect(n1.body.body).toMatch(/\/acompanhar\/[\w-]+$/);

      const cold = await order('31966665555');
      expect((await api.post(`/whatsapp/orders/${cold.id}/notify`)).body.code).toBe('WHATSAPP_TEMPLATE_REQUIRED');
      expect((await api.patch('/integrations/whatsapp', { notifyStatus: true })).body.code).toBe('WHATSAPP_TEMPLATE_REQUIRED');
      expect((await api.patch('/integrations/whatsapp', { templateName: 'status_pedido', notifyStatus: true })).body).toMatchObject({ templateName: 'status_pedido', notifyStatus: true });

      const before = calls.length;
      await api.post(`/orders/${cold.id}/status`, { status: 'CONFIRMED' }); // dispara o aviso automático
      const tpl = calls.slice(before).find((c) => c.method === 'POST')!;
      expect(tpl.body).toMatchObject({ to: '+5531966665555', type: 'template', template: { name: 'status_pedido', language: { code: 'pt_BR' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Maria' }, { type: 'text', text: String(cold.number) }, { type: 'text', text: 'confirmado' }] }] } });
      const msgs = await prisma.whatsappMessage.findMany({ where: { tenantId, orderId: cold.id } });
      expect(msgs).toHaveLength(1);
    });

    it('outra empresa não vê as conversas', async () => {
      const b = await registerCompany(undefined, undefined, 'pro');
      expect((await b.api.get('/whatsapp/conversations')).body).toEqual([]);
      expect((await b.api.get('/whatsapp/conversations/5531988887777')).body.messages).toEqual([]);
    });
  });

  describe('Maquininha integrada (Mercado Pago Point)', () => {
    const calls: Call[] = [];
    let orderStatus = 'at_terminal';
    let lastOrderId = '';
    const oauthCalls: any[] = [];
    beforeAll(() => {
      MercadoPagoClient.fetchImpl = (async (url: any, init: any) => {
        const call = { url: String(url), method: init?.method ?? 'GET', body: parse(init?.body), headers: init?.headers ?? {} };
        calls.push(call);
        if (call.url.endsWith('/oauth/token')) {
          oauthCalls.push(call.body);
          if (call.body.client_secret !== 'segredo-app-mp-1234') return json(400, { error: 'invalid_client' });
          if (call.body.grant_type === 'client_credentials') return json(200, { access_token: 'APP_USR-app-token', expires_in: 21600 });
          if (call.body.grant_type === 'authorization_code') return call.body.code === 'code-ok' ? json(200, { access_token: 'TEST-1234567890-abcdefghijklmnop', refresh_token: 'rt-1', expires_in: 15552000, user_id: 777, live_mode: false, scope: 'offline_access read write' }) : json(400, { error: 'invalid_grant' });
          if (call.body.grant_type === 'refresh_token') return call.body.refresh_token === 'rt-1' ? json(200, { access_token: 'TEST-refreshed-token-0000000000', refresh_token: 'rt-2', expires_in: 15552000, user_id: 777, live_mode: false }) : json(400, { error: 'invalid_grant' });
        }
        if (!['Bearer TEST-1234567890-abcdefghijklmnop', 'Bearer TEST-refreshed-token-0000000000'].includes(call.headers.Authorization)) return json(401, { message: 'invalid token' });
        if (call.url.includes('/terminals/v1/list')) return json(200, { data: { terminals: [{ id: 'NEWLAND_N950__SBX0000001', operating_mode: 'STANDALONE' }, { id: 'GERTEC_MP35P__SBX0000002', operating_mode: 'PDV' }] } });
        if (call.url.includes('/terminals/v1/setup')) return json(200, { terminals: call.body.terminals });
        if (call.method === 'POST' && call.url.endsWith('/v1/orders')) { lastOrderId = `ORD${Math.random().toString(36).slice(2, 12).toUpperCase()}`; return json(201, { id: lastOrderId, status: 'created', external_reference: call.body.external_reference }); }
        if (call.url.endsWith('/cancel')) return json(200, { id: call.url.split('/').slice(-2)[0], status: 'canceled' });
        if (call.url.includes('/v1/orders/')) return json(200, { id: call.url.split('/').pop(), status: orderStatus, transactions: { payments: [{ id: 'PAY01', amount: '24.00', status: orderStatus, reference_id: '0123456789', payment_method: { id: 'master', type: 'credit_card', installments: 2 } }] } });
        return json(404, { message: 'not found' });
      }) as any;
    });

    it('conecta, escolhe o terminal (modo PDV), cobra na maquininha e só fecha a venda depois de aprovado', async () => {
      const r = await registerCompany(undefined, undefined, 'pro');
      const { productId } = await setupStore(r.api, { boxes: 1, salePrice: '12.00' });
      expect((await r.api.put('/integrations/mercadopago', { accessToken: 'APP_USR-token-errado-000000000' })).body.code).toBe('MP_UNAUTHORIZED');
      const c = await r.api.put('/integrations/mercadopago', { accessToken: 'TEST-1234567890-abcdefghijklmnop' });
      expect(c.body).toMatchObject({ connected: true, environment: 'SANDBOX', terminalId: null, ready: false });
      // Credencial de teste no formato novo (APP_USR-) com ambiente informado
      expect((await r.api.put('/integrations/mercadopago', { accessToken: 'TEST-1234567890-abcdefghijklmnop', environment: 'PRODUCTION' })).body.environment).toBe('SANDBOX');
      expect(c.body.terminals).toHaveLength(2);
      expect((await r.api.get('/payments/card/terminal')).body.ready).toBe(false);
      expect((await r.api.post('/payments/card/charges', { amount: '24.00', method: 'CREDIT_CARD' })).body.code).toBe('MP_NO_TERMINAL');

      expect((await r.api.patch('/integrations/mercadopago', { terminalId: 'NAO_EXISTE' })).body.code).toBe('MP_TERMINAL');
      const t = await r.api.patch('/integrations/mercadopago', { terminalId: 'NEWLAND_N950__SBX0000001' });
      expect(t.body.ready).toBe(true);
      // Em teste o dispositivo virtual padrão sempre aparece (mesmo fora da lista da conta) e não recebe o PATCH de modo
      expect(t.body.terminals.map((x: any) => x.id)).toContain('NEWLAND_N950__SBX0000001');
      expect(calls.some((x) => x.url.includes('/terminals/v1/setup'))).toBe(false); // virtual: sem PATCH
      // Terminal físico: colocado em modo PDV
      expect((await r.api.patch('/integrations/mercadopago', { terminalId: 'GERTEC_MP35P__SBX0000002' })).body.terminalId).toBe('GERTEC_MP35P__SBX0000002');
      expect(calls.find((x) => x.url.includes('/terminals/v1/setup'))!.body).toEqual({ terminals: [{ id: 'GERTEC_MP35P__SBX0000002', operating_mode: 'PDV' }] });
      await r.api.patch('/integrations/mercadopago', { terminalId: 'NEWLAND_N950__SBX0000001' });

      const ch = await r.api.post('/payments/card/charges', { amount: '24.00', method: 'CREDIT_CARD', installments: 2 });
      expect(ch.status).toBe(201);
      expect(ch.body).toMatchObject({ status: 'PENDING', orderId: lastOrderId, sandbox: true });
      const created = calls.find((x) => x.method === 'POST' && x.url.endsWith('/v1/orders'))!;
      expect(created.headers['X-Idempotency-Key']).toBe(ch.body.id);
      expect(created.body).toMatchObject({ type: 'point', external_reference: ch.body.id, transactions: { payments: [{ amount: '24.00' }] }, config: { point: { terminal_id: 'NEWLAND_N950__SBX0000001' }, payment_method: { default_type: 'credit_card', default_installments: 2 } } });

      const checkout = (cardChargeId: string) => r.api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'CREDIT_CARD', amount: '24.00', cardChargeId }] });
      expect((await checkout(ch.body.id)).body.code).toBe('CARD_NOT_CONFIRMED');
      expect((await r.api.get(`/payments/card/charges/${ch.body.id}`)).body.status).toBe('PENDING');
      orderStatus = 'processed';
      expect((await r.api.get(`/payments/card/charges/${ch.body.id}`)).body).toMatchObject({ status: 'CONFIRMED', cardBrand: 'MASTER', installments: 2 });

      const sale = await checkout(ch.body.id);
      expect(sale.status).toBe(201);
      expect(sale.body).toMatchObject({ total: '24', paymentStatus: 'PAID' });
      const pt = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: ch.body.id } });
      expect(pt.saleId).toBe(sale.body.id);
      expect(pt.confirmationSource).toBe('PROVIDER');
      expect((await checkout(ch.body.id)).body.code).toBe('CARD_ALREADY_USED');

      // Cancelar cobrança ainda não paga
      orderStatus = 'at_terminal';
      const ch2 = await r.api.post('/payments/card/charges', { amount: '10.00', method: 'DEBIT_CARD' });
      expect((await r.api.post(`/payments/card/charges/${ch2.body.id}/cancel`)).body.status).toBe('CANCELLED');
      // Outra empresa não enxerga a cobrança
      const b = await registerCompany(undefined, undefined, 'pro');
      expect((await b.api.get(`/payments/card/charges/${ch.body.id}`)).status).toBe(404);
    });

    it('Conectar com Mercado Pago (OAuth): autoriza, conecta, recusa link adulterado e renova o acesso', async () => {
      const r = await registerCompany(undefined, undefined, 'pro');
      await prisma.platformSetting.deleteMany({ where: { key: 'mercadopago_platform' } });
      expect((await r.api.get('/integrations/mercadopago')).body).toMatchObject({ connected: false, platformAvailable: false });
      expect((await r.api.get('/integrations/mercadopago/oauth/start')).body.code).toBe('MP_PLATFORM_NOT_CONFIGURED');
      await prisma.platformSetting.create({ data: { key: 'mercadopago_platform', value: { clientId: '5658752257317833', clientSecretEnc: encryptSecret('segredo-app-mp-1234'), updatedAt: new Date().toISOString() } } });
      try {
        const start = (await r.api.get('/integrations/mercadopago/oauth/start')).body;
        const u = new URL(start.url);
        expect(u.origin + u.pathname).toBe('https://auth.mercadopago.com/authorization');
        expect(u.searchParams.get('client_id')).toBe('5658752257317833');
        expect(u.searchParams.get('response_type')).toBe('code');
        expect(u.searchParams.get('redirect_uri')).toMatch(/\/api\/integrations\/mercadopago\/oauth\/callback$/);
        const state = u.searchParams.get('state')!;
        // state adulterado (outra empresa) é recusado
        const [payload, sig] = state.split('.');
        const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), t: 'outra-empresa' })).toString('base64url') + '.' + sig;
        const bad = await raw().get(`/api/integrations/mercadopago/oauth/callback?code=code-ok&state=${encodeURIComponent(forged)}`);
        expect(bad.status).toBe(302);
        expect(bad.headers.location).toContain('mp=erro');
        // cliente cancelou
        expect((await raw().get(`/api/integrations/mercadopago/oauth/callback?error=access_denied&state=${encodeURIComponent(state)}`)).headers.location).toContain('mp=erro');
        // autorizado
        const ok = await raw().get(`/api/integrations/mercadopago/oauth/callback?code=code-ok&state=${encodeURIComponent(state)}`);
        expect(ok.status).toBe(302);
        expect(ok.headers.location).toMatch(/\/configuracoes\?tab=integracoes&mp=ok$/);
        expect(oauthCalls.find((b) => b.grant_type === 'authorization_code')).toMatchObject({ client_id: '5658752257317833', code: 'code-ok', redirect_uri: u.searchParams.get('redirect_uri') });
        const st = (await r.api.get('/integrations/mercadopago')).body;
        expect(st).toMatchObject({ connected: true, oauth: true, environment: 'SANDBOX', platformAvailable: true });
        expect(JSON.stringify(st)).not.toContain('rt-1');
        // Renovação: perto do vencimento, troca o acesso e guarda o novo refresh_token
        const integ = await prisma.tenantIntegration.findUniqueOrThrow({ where: { tenantId_provider: { tenantId: r.tenantId, provider: 'mercadopago' } } });
        await prisma.tenantIntegration.update({ where: { id: integ.id }, data: { config: { ...(integ.config as any), expiresAt: new Date(Date.now() + 86400_000).toISOString() } } });
        const due = await app.get(MercadoPagoService).refreshDue();
        expect(due.renewed).toBeGreaterThanOrEqual(1);
        expect(oauthCalls.find((b) => b.grant_type === 'refresh_token')).toMatchObject({ refresh_token: 'rt-1' });
        const after = await prisma.tenantIntegration.findUniqueOrThrow({ where: { id: integ.id } });
        expect(new Date((after.config as any).expiresAt).getTime()).toBeGreaterThan(Date.now() + 100 * 86400_000);
        expect(after.apiKeyEnc).not.toBe(integ.apiKeyEnc);
        // "Atualizar lista": relê as maquininhas com o acesso renovado
        const rf = await r.api.post('/integrations/mercadopago/terminals/refresh', {});
        expect(rf.status).toBe(200);
        expect(rf.body.terminals.map((t: any) => t.id)).toEqual(expect.arrayContaining(['NEWLAND_N950__SBX0000001', 'GERTEC_MP35P__SBX0000002']));
        expect(JSON.stringify(rf.body)).not.toContain('TEST-refreshed');
        // Plataforma valida o app ao salvar
        expect(oauthCalls.length).toBeGreaterThan(1);
      } finally {
        await prisma.platformSetting.deleteMany({ where: { key: 'mercadopago_platform' } });
      }
    });

    it('assinatura do webhook (x-signature) e reconsulta da order', async () => {
      const secret = 'chave-secreta-webhook';
      const ts = '1704908010';
      let v1 = createHmac('sha256', secret).update(`id:ord01teste;request-id:req-1;ts:${ts};`).digest('hex');
      expect(validMpSignature(secret, `ts=${ts},v1=${v1}`, 'req-1', 'ORD01TESTE')).toBe(true);
      expect(validMpSignature(secret, `ts=${ts},v1=${v1}`, 'req-2', 'ORD01TESTE')).toBe(false);
      expect(validMpSignature(secret, undefined, 'req-1', 'ORD01TESTE')).toBe(false);

      const r = await registerCompany(undefined, undefined, 'pro');
      await r.api.put('/integrations/mercadopago', { accessToken: 'TEST-1234567890-abcdefghijklmnop', webhookSecret: secret });
      const st = (await r.api.patch('/integrations/mercadopago', { terminalId: 'NEWLAND_N950__SBX0000001' })).body;
      orderStatus = 'at_terminal';
      const ch = (await r.api.post('/payments/card/charges', { amount: '24.00', method: 'DEBIT_CARD' })).body;
      orderStatus = 'processed';
      const oid = ch.orderId as string;
      v1 = createHmac('sha256', secret).update(`id:${oid.toLowerCase()};request-id:req-1;ts:${ts};`).digest('hex');
      const url = `/api/webhooks/mercadopago/${st.webhookUrl.split('/').pop()}?data.id=${oid}&type=order`;
      const body = JSON.stringify({ type: 'order', action: 'order.processed', data: { id: oid } });
      expect((await raw().post(url).set('Content-Type', 'application/json').set('x-signature', `ts=${ts},v1=${'0'.repeat(64)}`).set('x-request-id', 'req-1').send(body)).status).toBe(401);
      const ok = await raw().post(url).set('Content-Type', 'application/json').set('x-signature', `ts=${ts},v1=${v1}`).set('x-request-id', 'req-1').send(body);
      expect(ok.status).toBe(200);
      expect((await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: ch.id } })).status).toBe('CONFIRMED');
    });
  });

  describe('Pedidos do iFood', () => {
    const calls: Call[] = [];
    let queue: any[] = [];
    let details: Record<string, any> = {};
    let api: Api;
    let tenantId: string;
    let sku: string;
    let productId: string;
    const MERCHANT = randomUUID();
    const R = `${randomUUID().slice(0, 8)}-`;
    const ifood = () => app.get(IfoodService);
    const detail = (id: string, items: any[], extra: any = {}) => ({
      id, displayId: '4521', orderType: 'DELIVERY', orderTiming: 'IMMEDIATE', createdAt: new Date().toISOString(),
      customer: { name: 'Ana Lima', phone: { number: '0800 705 0500', localizer: '12345678' } },
      delivery: { deliveredBy: 'IFOOD', observations: 'Portão azul', deliveryAddress: { streetName: 'Rua A', streetNumber: '10', neighborhood: 'Centro', city: 'Belo Horizonte', state: 'MG', postalCode: '30110000', reference: 'Perto da praça' } },
      items, total: { subTotal: 20, deliveryFee: 5, benefits: 2, additionalFees: 0.99, orderAmount: 23.99 },
      payments: { prepaid: 23.99, pending: 0, methods: [{ value: 23.99, currency: 'BRL', type: 'ONLINE', method: 'CREDIT' }] }, ...extra,
    });

    beforeAll(async () => {
      IfoodClient.clearCache();
      IfoodClient.fetchImpl = (async (url: any, init: any) => {
        const call = { url: String(url), method: init?.method ?? 'GET', body: parse(init?.body), headers: init?.headers ?? {} };
        calls.push(call);
        if (call.url.endsWith('/oauth/token')) return String(init.body).includes('clientSecret=segredo-ifood-ok') ? json(200, { accessToken: 'jwt-ifood', type: 'bearer', expiresIn: 21600 }) : json(401, { error: { code: 'Unauthorized' } });
        if (call.url.includes('events:polling')) { const q = queue; queue = []; return q.length ? json(200, q) : new Response(null, { status: 204 }); }
        if (call.url.endsWith('/acknowledgment')) return json(202, undefined);
        if (call.url.endsWith('/cancellationReasons')) return json(200, [{ cancelCodeId: '501', description: 'Problemas de sistema' }, { cancelCodeId: '503', description: 'Item indisponível' }]);
        if (call.method === 'POST') return json(202, { status: 'ACCEPTED' });
        const id = call.url.split('/').pop()!;
        return details[id] ? json(200, details[id]) : json(404, { error: { message: 'not found' } });
      }) as any;
      await prisma.platformSetting.upsert({ where: { key: 'ifood_platform' }, update: { value: { clientId: 'client-ifood-1', clientSecretEnc: encryptSecret('segredo-ifood-ok'), updatedAt: new Date().toISOString() } }, create: { key: 'ifood_platform', value: { clientId: 'client-ifood-1', clientSecretEnc: encryptSecret('segredo-ifood-ok'), updatedAt: new Date().toISOString() } } });
      const r = await registerCompany(undefined, undefined, 'pro');
      api = r.api; tenantId = r.tenantId;
      ({ productId } = await setupStore(api, { boxes: 1 }));
      sku = (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).sku;
    });

    it('conecta a loja (uma loja só pode estar em uma empresa)', async () => {
      expect((await api.put('/integrations/ifood', { merchantId: 'abc' })).body.code).toBe('VALIDATION_ERROR');
      const c = await api.put('/integrations/ifood', { merchantId: MERCHANT, autoConfirm: true });
      expect(c.body).toMatchObject({ connected: true, available: true, merchantId: MERCHANT, autoConfirm: true });
      const other = await registerCompany(undefined, undefined, 'pro');
      expect((await other.api.put('/integrations/ifood', { merchantId: MERCHANT })).body.code).toBe('IFOOD_MERCHANT_TAKEN');
    });

    it('novo pedido: grava, confirma a leitura, cria na central com os preços do iFood e confirma no prazo', async () => {
      details[`${R}ord-1`] = detail(`${R}ord-1`, [{ name: 'Refrigerante', externalCode: sku, quantity: 4, unitPrice: 5, totalPrice: 20, observations: 'Bem gelado' }]);
      queue = [{ id: `${R}evt-1`, code: 'PLC', fullCode: 'PLACED', orderId: `${R}ord-1`, merchantId: MERCHANT, createdAt: new Date().toISOString() }, { id: `${R}evt-x`, code: 'PLC', orderId: `${R}ord-y`, merchantId: 'outra-loja', createdAt: new Date().toISOString() }];
      const p = await ifood().pollOnce();
      expect(p.stored).toBe(1);
      const poll = calls.find((x) => x.url.includes('events:polling'))!;
      expect(poll.headers['x-polling-merchants'].split(',')).toContain(MERCHANT);
      expect(calls.find((x) => x.url.endsWith('/acknowledgment'))!.body).toEqual([{ id: `${R}evt-1` }, { id: `${R}evt-x` }]); // ACK de tudo
      // Reenvio do mesmo evento não duplica
      queue = [{ id: `${R}evt-1`, code: 'PLC', orderId: `${R}ord-1`, merchantId: MERCHANT, createdAt: new Date().toISOString() }];
      expect((await ifood().pollOnce()).stored).toBe(0);

      await ifood().processPending();
      const o = await prisma.order.findFirstOrThrow({ where: { tenantId, channel: 'IFOOD', externalRef: `${R}ord-1` }, include: { items: true } });
      expect(o).toMatchObject({ status: 'CONFIRMED', customerName: 'Ana Lima', customerPhone: null, paymentMethod: 'PAID_IN_APP', deliveryType: 'DELIVERY', street: 'Rua A', district: 'Centro' });
      expect(o.items[0].unitPrice.toString()).toBe('5');
      expect(o.deliveryFee.toString()).toBe('5.99');
      expect(o.discount.toString()).toBe('2');
      expect(o.total.toString()).toBe('23.99'); // = orderAmount do iFood
      expect(o.notes).toContain('iFood #4521');
      expect(o.notes).toContain('Bem gelado');
      expect(calls.some((x) => x.method === 'POST' && x.url.endsWith(`/orders/${R}ord-1/confirm`))).toBe(true);
      expect((await api.get('/stock/balances')).body.items[0].reserved).toBe('4');

      // Saiu para entrega na central → avisa o iFood (pronto + despacho)
      await api.post(`/orders/${o.id}/status`, { status: 'OUT_FOR_DELIVERY' });
      expect(calls.some((x) => x.url.endsWith(`/orders/${R}ord-1/readyToPickup`))).toBe(true);
    });

    it('item sem vínculo fica com erro até corrigir o código; reprocessar cria o pedido', async () => {
      details[`${R}ord-2`] = detail(`${R}ord-2`, [{ name: 'Água 500ml', externalCode: 'SEM-CADASTRO', quantity: 1, unitPrice: 3, totalPrice: 3 }], { orderType: 'TAKEOUT', payments: { prepaid: 0, pending: 3, methods: [{ value: 3, type: 'OFFLINE', method: 'CASH', cash: { changeFor: 10 } }] } });
      queue = [{ id: `${R}evt-2`, code: 'PLC', orderId: `${R}ord-2`, merchantId: MERCHANT, createdAt: new Date().toISOString() }];
      await ifood().pollOnce();
      await ifood().processPending();
      const st = (await api.get('/integrations/ifood')).body;
      expect(st.errors[0]).toMatchObject({ id: `${R}evt-2`, code: 'PLC' });
      expect(st.errors[0].error).toContain('SEM-CADASTRO');

      details[`${R}ord-2`].items[0].externalCode = sku.toLowerCase(); // corrigido no iFood
      const re = await api.post(`/integrations/ifood/events/${R}evt-2/reprocess`);
      expect(re.body.errors).toHaveLength(0);
      const o = await prisma.order.findFirstOrThrow({ where: { tenantId, externalRef: `${R}ord-2` } });
      expect(o).toMatchObject({ deliveryType: 'PICKUP', paymentMethod: 'CASH' });
      expect(o.changeFor?.toString()).toBe('10');
    });

    it('vínculo manual: item sem código fica parado; vincular ao produto reprocessa e vale para os próximos pedidos', async () => {
      const items = () => [{ name: 'PRODUTO 1 - NÃO ENTREGAR', externalCode: String(Math.floor(Math.random() * 9000) + 1000), quantity: 1, unitPrice: 5, totalPrice: 5 }];
      details[`${R}ord-L1`] = detail(`${R}ord-L1`, items());
      queue = [{ id: `${R}evt-L1`, code: 'PLC', orderId: `${R}ord-L1`, merchantId: MERCHANT, createdAt: new Date().toISOString() }];
      await ifood().pollOnce();
      await ifood().processPending();
      let st = (await api.get('/integrations/ifood')).body;
      const err = st.errors.find((e: any) => e.id === `${R}evt-L1`);
      expect(err.missing).toEqual([expect.objectContaining({ key: 'produto 1 - nao entregar', name: 'PRODUTO 1 - NÃO ENTREGAR' })]);
      // Outra empresa não consegue vincular produto que não é dela
      const other = await registerCompany(undefined, undefined, 'pro');
      expect((await other.api.post('/integrations/ifood/links', { itemName: 'PRODUTO 1 - NÃO ENTREGAR', productId })).status).toBe(404);
      st = (await api.post('/integrations/ifood/links', { itemName: 'Produto 1 - Nao  Entregar', productId })).body;
      expect(st.links).toEqual([expect.objectContaining({ itemName: 'Produto 1 - Nao  Entregar', product: expect.objectContaining({ id: productId }) })]);
      expect(st.errors.find((e: any) => e.id === `${R}evt-L1`)).toBeUndefined();
      expect(await prisma.order.findFirst({ where: { tenantId, externalRef: `${R}ord-L1` } })).not.toBeNull();
      // Próximo pedido com outro código entra direto
      details[`${R}ord-L2`] = detail(`${R}ord-L2`, items());
      queue = [{ id: `${R}evt-L2`, code: 'PLC', orderId: `${R}ord-L2`, merchantId: MERCHANT, createdAt: new Date().toISOString() }];
      await ifood().pollOnce();
      await ifood().processPending();
      expect(await prisma.order.findFirst({ where: { tenantId, externalRef: `${R}ord-L2` } })).not.toBeNull();
      // Remover o vínculo
      expect((await api.delete(`/integrations/ifood/links/${st.links[0].id}`)).body.links).toEqual([]);
    });

    it('webhook: assinatura do iFood (exemplo oficial) e pedido processado na hora', async () => {
      // Vetor de teste da documentação do iFood
      const doc = '{"code":"PLC","createdAt":"2023-02-20T18:19:03.20162269Z","fullCode":"PLACED","id":"a38ba215-f949-4b2c-982a-0582a9d0c10e","merchantId":"cad65e8f-6fc6-438a-b159-e64a902a6b9a","orderId":"2c97e104-35ed-4c18-85d7-854a40b6b9e3"}';
      expect(createHmac('sha256', 'dummysecret').update(doc).digest('hex')).toBe('6f9ed23a7b505a3b6907c5f6eb2ad1b056fbf35a643d365a9a072ed7aabca153');
      details[`${R}ord-W`] = detail(`${R}ord-W`, [{ name: 'Refrigerante', externalCode: sku, quantity: 1, unitPrice: 5, totalPrice: 5 }]);
      const body = JSON.stringify({ id: `${R}evt-W`, code: 'PLC', fullCode: 'PLACED', orderId: `${R}ord-W`, merchantId: MERCHANT, createdAt: new Date().toISOString() });
      const sig = createHmac('sha256', 'segredo-ifood-ok').update(body).digest('hex');
      expect((await raw().post('/api/webhooks/ifood').set('Content-Type', 'application/json').set('X-IFood-Signature', '0'.repeat(64)).send(body)).status).toBe(401);
      const ok = await raw().post('/api/webhooks/ifood').set('Content-Type', 'application/json').set('X-IFood-Signature', sig).send(body);
      expect(ok.status).toBe(202);
      expect(ok.body.stored).toBe(1);
      let order = null;
      for (let i = 0; i < 40 && !order; i++) { await new Promise((r) => setTimeout(r, 100)); order = await prisma.order.findFirst({ where: { tenantId, externalRef: `${R}ord-W` } }); }
      expect(order).not.toBeNull();
      // Reenvio do mesmo evento (pelo webhook ou pelo polling) não duplica
      expect((await raw().post('/api/webhooks/ifood').set('Content-Type', 'application/json').set('X-IFood-Signature', sig).send(body)).body.stored).toBe(0);
    });

    it('cancelado no iFood cancela na central e libera o estoque; cancelar na central pede cancelamento ao iFood', async () => {
      queue = [{ id: `${R}evt-3`, code: 'CAN', orderId: `${R}ord-2`, merchantId: MERCHANT, createdAt: new Date().toISOString() }];
      await ifood().pollOnce();
      await ifood().processPending();
      const o2 = await prisma.order.findFirstOrThrow({ where: { tenantId, externalRef: `${R}ord-2` } });
      expect(o2).toMatchObject({ status: 'CANCELLED', cancelReason: 'Cancelado no iFood' });
      expect(calls.some((x) => x.url.endsWith(`/orders/${R}ord-2/requestCancellation`))).toBe(false); // não devolve o cancelamento ao iFood

      details[`${R}ord-3`] = detail(`${R}ord-3`, [{ name: 'Refrigerante', externalCode: sku, quantity: 1, unitPrice: 5, totalPrice: 5 }]);
      queue = [{ id: `${R}evt-4`, code: 'PLC', orderId: `${R}ord-3`, merchantId: MERCHANT, createdAt: new Date().toISOString() }];
      await ifood().pollOnce();
      await ifood().processPending();
      const o3 = await prisma.order.findFirstOrThrow({ where: { tenantId, externalRef: `${R}ord-3` } });
      const rs = (await api.get(`/orders/${o3.id}/ifood-cancel-reasons`)).body;
      expect(rs).toMatchObject({ ifood: true, available: true, reasons: [{ code: '501', description: 'Problemas de sistema' }, { code: '503', description: 'Item indisponível' }] });
      await api.post(`/orders/${o3.id}/cancel`, { reason: 'Acabou o refrigerante', ifoodReasonCode: '503' });
      const req = calls.find((x) => x.url.endsWith(`/orders/${R}ord-3/requestCancellation`))!;
      expect(req.body).toEqual({ cancellationCode: '503', reason: 'Acabou o refrigerante' });
      // Pedido que não é do iFood
      const local = (await api.post('/orders', { channel: 'PHONE', customerName: 'Balcão', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'CASH', idempotencyKey: key() })).body;
      expect((await api.get(`/orders/${local.id}/ifood-cancel-reasons`)).body).toEqual({ ifood: false, reasons: [] });
    });
  });
});
