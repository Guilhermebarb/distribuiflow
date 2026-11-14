/**
 * API aberta: chaves de API (permissões limitadas, rotas proibidas, revogação, plano), webhooks
 * (endereço seguro, segredo uma vez só, evento gravado junto com a ação, assinatura HMAC, novas tentativas,
 * desligamento por falhas) e isolamento entre empresas.
 */
import { createHmac } from 'node:crypto';
import { checkWebhookUrl, isBlockedAddress, WebhooksService } from '../src/modules/integrations/open-api';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, login, registerCompany, startApp, uid, userWithRole } from './helpers';

describe('API aberta: chaves e webhooks', () => {
  let prisma: PrismaService;
  let owner: Api;
  let tenantId: string;
  const original = WebhooksService.send;
  const received: { url: string; body: string; headers: Record<string, string> }[] = [];
  let reply = 200;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany(undefined, undefined, 'pro');
    owner = r.api; tenantId = r.tenantId;
    // Empresa já liberada pela plataforma (o fluxo de pedido/liberação tem teste próprio abaixo).
    await prisma.tenant.update({ where: { id: tenantId }, data: { apiAccess: 'ENABLED' } });
    WebhooksService.send = async (url, body, headers) => { received.push({ url, body, headers }); return { status: reply }; };
  });
  afterAll(async () => { WebhooksService.send = original; await app.close(); });

  const product = (sku = `P-${uid()}`) => ({ sku, description: 'Refrigerante 2L', baseUnit: 'UN', costPrice: '5', salePrice: '9' });

  it('proteção de rede: recusa endereços internos', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.5', '192.168.0.10', '169.254.169.254', '100.64.1.1', '::1', 'fe80::1', '::ffff:10.0.0.1', 'lixo']) expect(isBlockedAddress(a)).toBe(true);
    for (const a of ['8.8.8.8', '2.25.200.187', '2001:4860:4860::8888']) expect(isBlockedAddress(a)).toBe(false);
    expect(() => checkWebhookUrl('http://exemplo.com.br/x')).toThrow('https');
    expect(() => checkWebhookUrl('https://localhost/x')).toThrow();
    expect(() => checkWebhookUrl('https://10.0.0.1/x')).toThrow();
    expect(() => checkWebhookUrl('https://api/x')).toThrow();
    expect(checkWebhookUrl('https://hooks.exemplo.com.br/df')).toBe('https://hooks.exemplo.com.br/df');
  });

  it('chave de API: só as permissões escolhidas, sem rotas de conta, revogável', async () => {
    expect((await owner.post('/api-keys', { name: 'ERP', scopes: ['users.manage'] })).body.code).toBe('API_KEY_SCOPE');
    const k = await owner.post('/api-keys', { name: 'Loja virtual', scopes: ['products.view', 'orders.view'] });
    expect(k.status).toBe(201);
    expect(k.body.token).toMatch(/^dfk_/);
    const listed = (await owner.get('/api-keys')).body;
    expect(JSON.stringify(listed)).not.toContain(k.body.token);
    expect(listed[0]).not.toHaveProperty('tokenHash');

    const key = new Api(k.body.token);
    await owner.post('/products', product());
    const list = await key.get('/products');
    expect(list.status).toBe(200);
    expect(list.body.total ?? list.body.items?.length ?? list.body.length).toBeGreaterThan(0);
    expect((await key.post('/products', product())).status).toBe(403); // sem products.manage
    expect((await key.get('/api-keys')).body.code).toBe('FORBIDDEN'); // settings.manage nunca vai para chave
    expect((await key.get('/auth/me')).body.code).toBe('API_KEY_ROUTE');
    expect((await key.get('/platform/tenants')).body.code).toBe('API_KEY_ROUTE');

    expect((await owner.delete(`/api-keys/${k.body.id}`)).status).toBe(200);
    const after = await key.get('/products');
    expect(after.status).toBe(401);
    expect(after.body.code).toBe('API_KEY_INVALID');
    expect((await new Api('dfk_inventada').get('/products')).status).toBe(401);
  });

  it('plano sem integrações não cria chave; chave para de funcionar se o plano cair', async () => {
    const basic = await registerCompany();
    expect((await basic.api.post('/api-keys', { name: 'Teste', scopes: ['products.view'] })).body.code).toBe('PLAN_FEATURE');
    const k = (await owner.post('/api-keys', { name: 'Temporária', scopes: ['products.view'] })).body;
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    const essencial = await prisma.plan.findFirstOrThrow({ where: { features: { none: { featureKey: 'integrations', enabled: true } } } });
    await prisma.subscription.update({ where: { tenantId }, data: { planId: essencial.id } });
    expect((await new Api(k.token).get('/products')).body.code).toBe('PLAN_FEATURE');
    await prisma.subscription.update({ where: { tenantId }, data: { planId: sub.planId } });
    expect((await new Api(k.token).get('/products')).status).toBe(200);
  });

  it('webhook: evento gravado com a ação, assinado, com novas tentativas e reenvio', async () => {
    expect((await owner.post('/outbound-webhooks', { url: 'http://exemplo.com.br/x', events: ['product.created'] })).body.code).toBe('WEBHOOK_URL');
    expect((await owner.post('/outbound-webhooks', { url: 'https://hooks.exemplo.com.br/x', events: ['evento.inventado'] })).status).toBe(400);
    const c = await owner.post('/outbound-webhooks', { url: 'https://hooks.exemplo.com.br/df', description: 'Loja', events: ['product.created', 'order.created'] });
    expect(c.status).toBe(201);
    const secret = c.body.secret as string;
    expect(secret).toMatch(/^whsec_/);
    const listed = (await owner.get('/outbound-webhooks')).body;
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect(listed[0]).not.toHaveProperty('secretEnc');

    // Teste na hora
    received.length = 0;
    const t = (await owner.post(`/outbound-webhooks/${c.body.id}/test`)).body;
    expect(t).toMatchObject({ status: 'DELIVERED', statusCode: 200 });

    // Ação feita por uma chave de API → evento na fila, marcado na auditoria
    const k = (await owner.post('/api-keys', { name: 'Cadastro', scopes: ['products.view', 'products.manage'] })).body;
    const p = await new Api(k.token).post('/products', product());
    expect(p.status).toBe(201);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId, action: 'product.create', entityId: p.body.id } });
    expect((audit.data as any).viaApiKey).toBe(k.id);
    const queued = await prisma.webhookDelivery.findFirstOrThrow({ where: { tenantId, event: 'product.created', status: 'PENDING' } });
    expect((queued.payload as any).data).toMatchObject({ object: 'product', id: p.body.id });
    // Evento não assinado não entra
    await owner.post('/customers', { name: `Cliente ${uid()}`, type: 'PF' });
    expect(await prisma.webhookDelivery.count({ where: { tenantId, event: 'customer.created' } })).toBe(0);

    received.length = 0;
    await app.get(WebhooksService).runDue();
    // A rotina envia a fila de todas as empresas: pega o aviso deste produto.
    const sent = received.find((r) => r.headers['X-DistribuiFlow-Event'] === 'product.created' && JSON.parse(r.body).data.id === p.body.id)!;
    expect(sent.url).toBe('https://hooks.exemplo.com.br/df');
    const [, ts, sig] = sent.headers['X-DistribuiFlow-Signature'].match(/^t=(\d+),v1=([a-f0-9]{64})$/)!;
    expect(sig).toBe(createHmac('sha256', secret).update(`${ts}.${sent.body}`).digest('hex'));
    expect(JSON.parse(sent.body)).toMatchObject({ type: 'product.created', data: { id: p.body.id } });
    expect((await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe('DELIVERED');

    // Falha: fica pendente para nova tentativa em ~1 min; o reenvio manual entrega
    reply = 500;
    await owner.post('/products', product());
    await app.get(WebhooksService).runDue();
    const failed = await prisma.webhookDelivery.findFirstOrThrow({ where: { tenantId, event: 'product.created' }, orderBy: { createdAt: 'desc' } });
    expect(failed).toMatchObject({ status: 'PENDING', attempts: 1, lastStatusCode: 500 });
    expect(failed.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    reply = 200;
    expect((await owner.post(`/outbound-webhooks/deliveries/${failed.id}/resend`)).body.status).toBe('DELIVERED');
    expect((await owner.get(`/outbound-webhooks/${c.body.id}/deliveries`)).body.length).toBeGreaterThanOrEqual(3);
  });

  it('desliga o endereço depois de muitas falhas seguidas', async () => {
    const c = (await owner.post('/outbound-webhooks', { url: 'https://quebrado.exemplo.com.br/df', events: ['product.updated'] })).body;
    await prisma.webhookEndpoint.update({ where: { id: c.id }, data: { consecutiveFailures: 49 } });
    const prod = (await owner.post('/products', product())).body;
    reply = 503;
    await owner.patch(`/products/${prod.id}`, { description: 'Refrigerante 2L gelado' });
    await app.get(WebhooksService).runDue();
    reply = 200;
    const ep = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: c.id } });
    expect(ep.active).toBe(false);
    expect(ep.disabledReason).toContain('50 falhas');
    // Reativar zera as falhas
    expect((await owner.patch(`/outbound-webhooks/${c.id}`, { active: true })).body).toMatchObject({ active: true, consecutiveFailures: 0 });
  });

  it('liberação: o proprietário pede, a plataforma libera ou bloqueia; só o proprietário cria chaves', async () => {
    const c = await registerCompany(undefined, undefined, 'pro');
    expect((await c.api.get('/api-keys/access')).body).toMatchObject({ status: 'NONE' });
    expect((await c.api.post('/api-keys', { name: 'Teste', scopes: ['products.view'] })).body.code).toBe('API_ACCESS_DISABLED');
    expect((await c.api.post('/outbound-webhooks', { url: 'https://hooks.exemplo.com.br/x', events: ['product.created'] })).body.code).toBe('API_ACCESS_DISABLED');
    const adminRole = await userWithRole(c.api, 'admin');
    expect((await adminRole.post('/api-keys/access/request', {})).body.code).toBe('OWNER_ONLY');
    expect((await c.api.post('/api-keys/access/request', { message: 'Vamos ligar a loja virtual' })).body).toMatchObject({ status: 'REQUESTED' });

    // Administração da plataforma (com 2FA) vê o pedido e libera
    const a = await registerCompany();
    await prisma.user.update({ where: { email: a.email }, data: { isPlatformAdmin: true } });
    const admin = new Api((await login(a.email, a.password)).body.token);
    await enableMfa(admin);
    expect((await c.api.get('/platform/api-access')).status).toBe(403);
    const pending = (await admin.get('/platform/api-access')).body.find((t: any) => t.id === c.tenantId);
    expect(pending).toMatchObject({ apiAccess: 'REQUESTED', apiAccessNote: 'Vamos ligar a loja virtual', activeKeys: 0 });
    expect((await admin.patch(`/platform/api-access/${c.tenantId}`, { status: 'ENABLED' })).body).toMatchObject({ status: 'ENABLED' });

    expect((await adminRole.post('/api-keys', { name: 'Teste', scopes: ['products.view'] })).body.code).toBe('OWNER_ONLY');
    const k = (await c.api.post('/api-keys', { name: 'Loja', scopes: ['products.view'] })).body;
    expect((await new Api(k.token).get('/products')).status).toBe(200);
    expect((await admin.get('/platform/api-access')).body.find((t: any) => t.id === c.tenantId).activeKeys).toBe(1);

    // Bloqueio: a chave para na hora e o cliente não pede de novo
    await admin.patch(`/platform/api-access/${c.tenantId}`, { status: 'BLOCKED' });
    expect((await new Api(k.token).get('/products')).body.code).toBe('API_ACCESS_DISABLED');
    expect((await c.api.post('/api-keys/access/request', {})).body.code).toBe('API_ACCESS_BLOCKED');
    expect((await c.api.get('/api-keys/access')).body.status).toBe('BLOCKED');
  });

  it('outra empresa não vê nem mexe nos webhooks e chaves desta', async () => {
    const other = await registerCompany(undefined, undefined, 'pro');
    const mine = (await owner.get('/outbound-webhooks')).body[0];
    expect((await other.api.get('/outbound-webhooks')).body).toEqual([]);
    expect((await other.api.get('/api-keys')).body).toEqual([]);
    expect((await other.api.delete(`/outbound-webhooks/${mine.id}`)).status).toBe(404);
    const k = (await owner.post('/api-keys', { name: 'Leitura', scopes: ['products.view'] })).body;
    expect((await other.api.delete(`/api-keys/${k.id}`)).status).toBe(404);
    // A chave desta empresa só enxerga os produtos desta empresa
    await other.api.post('/products', product(`OUTRA-${uid()}`));
    const items = (await new Api(k.token).get('/products?pageSize=200')).body.items ?? [];
    expect(items.every((i: any) => !String(i.sku).startsWith('OUTRA-'))).toBe(true);
  });
});
