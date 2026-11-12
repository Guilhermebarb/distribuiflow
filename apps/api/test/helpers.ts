import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { LEGAL_TERMS_VERSION } from '../src/modules/auth/auth.service';

export let app: INestApplication;

export async function startApp() {
  app = await createApp({ logger: false });
  await app.init();
  return app;
}

export const uid = () => randomBytes(5).toString('hex');

export class Api {
  constructor(public token: string, public tenantId?: string) {}
  private h(r: request.Test) {
    return r.set('Authorization', `Bearer ${this.token}`).set('x-client', 'api');
  }
  get(path: string) { return this.h(request(app.getHttpServer()).get(`/api${path}`)); }
  post(path: string, body: unknown = {}) { return this.h(request(app.getHttpServer()).post(`/api${path}`)).send(body as object); }
  put(path: string, body: unknown = {}) { return this.h(request(app.getHttpServer()).put(`/api${path}`)).send(body as object); }
  patch(path: string, body: unknown = {}) { return this.h(request(app.getHttpServer()).patch(`/api${path}`)).send(body as object); }
  delete(path: string) { return this.h(request(app.getHttpServer()).delete(`/api${path}`)); }
}

export function raw() {
  return request(app.getHttpServer());
}

/** Gera um CNPJ válido aleatório (dados de teste). */
export function fakeCnpj() {
  const n = Array.from({ length: 12 }, (_, i) => (i === 0 ? 0 : i < 8 ? Math.floor(Math.random() * 10) : i === 11 ? 1 : 0));
  const calc = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((a, wi, i) => a + n[i] * wi, 0);
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  n.push(calc(12));
  n.push(calc(13));
  return n.join('');
}

/** Cria empresa (plano Essencial). `plan` sobe o plano para usar recursos como integrações e relatórios avançados. */
export async function registerCompany(name = `Distribuidora ${uid()}`, document?: string, plan?: 'pro' | 'business') {
  const email = `owner-${uid()}@teste.local`;
  const password = 'Senha123forte';
  const res = await raw()
    .post('/api/auth/register')
    .set('x-client', 'api')
    .send({ company: { legalName: name, document }, owner: { name: 'Proprietário Teste', email, password }, termsVersion: LEGAL_TERMS_VERSION });
  if (res.status !== 201) throw new Error(`register falhou: ${res.status} ${JSON.stringify(res.body)}`);
  if (plan) await upgradePlan(res.body.tenantId, plan);
  return { api: new Api(res.body.token, res.body.tenantId), email, password, tenantId: res.body.tenantId as string };
}

export async function login(email: string, password: string) {
  const res = await raw().post('/api/auth/login').set('x-client', 'api').send({ email, password });
  return res;
}

/** Cria usuário com perfil e devolve um cliente autenticado. */
export async function userWithRole(owner: Api, roleKey: string) {
  const email = `${roleKey}-${uid()}@teste.local`;
  const r = await owner.post('/users', { name: `Usuário ${roleKey}`, email, temporaryPassword: 'Temp1234abc', roleKey });
  if (r.status !== 201) throw new Error(`criar usuário falhou: ${JSON.stringify(r.body)}`);
  const l = await login(email, 'Temp1234abc');
  return new Api(l.body.token, l.body.tenantId);
}

export async function upgradePlan(tenantId: string, planCode: 'pro' | 'business') {
  const { PrismaService } = await import('../src/prisma/prisma.service');
  const prisma = app.get(PrismaService);
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: planCode } });
  await prisma.subscription.update({ where: { tenantId }, data: { planId: plan.id } });
}

/** Cria fornecedor + produto com caixa de 24, recebe compra e abre o caixa. */
export async function setupStore(api: Api, opts: { boxes?: number; costPerBox?: string; salePrice?: string } = {}) {
  const sup = await api.post('/suppliers', { name: `Fornecedor ${uid()}`, document: fakeCnpj() });
  const sku = `SKU-${uid()}`;
  const prod = await api.post('/products', {
    sku, description: `Refrigerante lata 350ml ${sku}`, baseUnit: 'UN', costPrice: '2.00', salePrice: opts.salePrice ?? '4.00', minStock: '10', ncm: '22021000',
    barcodes: [`789${Math.floor(Math.random() * 1e10)}`],
    units: [{ code: 'CX', name: 'Caixa 24 un', factor: '24', forSale: true, forPurchase: true }],
  });
  if (prod.status !== 201) throw new Error(JSON.stringify(prod.body));
  const po = await api.post('/purchases', { supplierId: sup.body.id, items: [{ productId: prod.body.id, unitCode: 'CX', quantity: String(opts.boxes ?? 10), unitPrice: opts.costPerBox ?? '48.00' }], installments: 1, firstDueDays: 30 });
  await api.post(`/purchases/${po.body.id}/approve`);
  const rec = await api.post(`/purchases/${po.body.id}/receipts`, { items: [{ purchaseOrderItemId: po.body.items[0].id, quantity: String(opts.boxes ?? 10) }] });
  if (rec.status !== 201) throw new Error(JSON.stringify(rec.body));
  const regs = await api.get('/cash/registers');
  const sess = await api.post('/cash/sessions', { cashRegisterId: regs.body[0].id, openingAmount: '100.00' });
  if (sess.status !== 201) throw new Error(JSON.stringify(sess.body));
  return { supplierId: sup.body.id as string, productId: prod.body.id as string, sessionId: sess.body.id as string, purchaseOrder: po.body };
}

export const key = () => `k-${uid()}-${Date.now()}`;

/** Ativa o 2FA da conta e devolve o segredo (para gerar códigos nos testes) e os códigos de recuperação. */
export async function enableMfa(api: Api) {
  const { base32Decode, totp, TOTP_STEP_SECONDS } = await import('../src/modules/auth/totp');
  const setup = await api.post('/auth/mfa/setup');
  if (setup.status !== 200) throw new Error(`mfa setup: ${JSON.stringify(setup.body)}`);
  const secret = base32Decode(setup.body.secret);
  const r = await api.post('/auth/mfa/enable', { code: totp(secret) });
  if (r.status !== 200) throw new Error(`mfa enable: ${JSON.stringify(r.body)}`);
  /** Código do próximo passo (o atual já foi consumido na ativação; a janela aceita ±1). */
  const nextCode = (offsetSteps = 1) => totp(secret, Date.now() + offsetSteps * TOTP_STEP_SECONDS * 1000);
  return { secret, recoveryCodes: r.body.recoveryCodes as string[], nextCode };
}
