/**
 * Regras de negócio obrigatórias (seção 23).
 */
import { createHmac, randomBytes } from 'node:crypto';
import { PrismaService } from '../src/prisma/prisma.service';
import { MailService } from '../src/modules/auth/mail.service';
import { Api, app, enableMfa, fakeCnpj, key, login, raw, registerCompany, setupStore, startApp, uid, upgradePlan, userWithRole } from './helpers';

const SECRET = 'segredo-de-teste-com-tamanho-suficiente';
const sign = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex');

describe('Regras de negócio', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  describe('Permissões por perfil (RBAC no servidor)', () => {
    let owner: Api;
    beforeAll(async () => {
      const r = await registerCompany();
      owner = r.api;
      await upgradePlan(r.tenantId, 'business');
    });

    it('caixa não acessa financeiro, usuários nem ajuste de estoque', async () => {
      const cashier = await userWithRole(owner, 'cashier');
      expect((await cashier.get('/finance/payables')).status).toBe(403);
      expect((await cashier.get('/users')).status).toBe(403);
      expect((await cashier.post('/stock/adjustments', { productId: 'x', type: 'LOSS', quantity: '1', reason: 'teste' })).status).toBe(403);
      expect((await cashier.get('/products')).status).toBe(200);
    });

    it('estoquista não vende nem vê financeiro; financeiro não opera PDV', async () => {
      const stockist = await userWithRole(owner, 'stockist');
      const fin = await userWithRole(owner, 'finance');
      expect((await stockist.post('/sales/checkout', { idempotencyKey: key(), items: [], payments: [] })).status).toBe(403);
      expect((await stockist.get('/finance/accounts')).status).toBe(403);
      expect((await fin.post('/cash/sessions', { cashRegisterId: 'x', openingAmount: '0' })).status).toBe(403);
      expect((await fin.get('/finance/accounts')).status).toBe(200);
    });

    it('permissões individuais na criação e edição do usuário', async () => {
      const email = `custom-${uid()}@teste.local`;
      const r = await owner.post('/users', { name: 'Vendedor externo', email, temporaryPassword: 'Temp1234abc', roleKey: 'cashier', permissions: ['products.view', 'customers.view', 'customers.manage'] });
      expect(r.status).toBe(201);
      const l = await login(email, 'Temp1234abc');
      const custom = new Api(l.body.token);
      expect((await custom.get('/customers')).status).toBe(200);
      expect((await custom.post('/customers', { name: 'Cliente novo' })).status).toBe(201);
      expect((await custom.post('/sales/checkout', { idempotencyKey: key(), items: [], payments: [] })).status).toBe(403);
      // Edição: passa a poder vender e perde o cadastro de clientes
      expect((await owner.put(`/users/${r.body.id}/permissions`, { permissions: ['products.view', 'sales.create', 'cash.operate'] })).status).toBe(200);
      expect((await custom.post('/customers', { name: 'Outro' })).status).toBe(403);
      const me = await custom.get('/auth/me');
      expect(me.body.activeTenant.permissions.sort()).toEqual(['cash.operate', 'products.view', 'sales.create']);
      // Ninguém concede o que não tem: gerente com users.manage? não possui — usa um admin personalizado
      const adminEmail = `adm-${uid()}@teste.local`;
      const a = await owner.post('/users', { name: 'Admin limitado', email: adminEmail, temporaryPassword: 'Temp1234abc', roleKey: 'admin', permissions: ['users.manage', 'products.view'] });
      const limited = new Api((await login(adminEmail, 'Temp1234abc')).body.token);
      const escalate = await limited.post('/users', { name: 'Usuário X', email: `x-${uid()}@t.local`, temporaryPassword: 'Temp1234abc', roleKey: 'cashier', permissions: ['finance.manage'] });
      expect(escalate.status).toBe(403);
      expect(a.status).toBe(201);
    });

    it('limite de usuários do plano é respeitado', async () => {
      const r = await registerCompany();
      await userWithRole(r.api, 'cashier'); // Essencial: até 2 usuários (proprietário + 1)
      const res = await r.api.post('/users', { name: 'Excedente', email: `x-${uid()}@t.local`, temporaryPassword: 'Temp1234abc', roleKey: 'cashier' });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('PLAN_USER_LIMIT');
    });

    it('requisição sem sessão é rejeitada e CSRF é exigido em cookie', async () => {
      expect((await raw().get('/api/products')).status).toBe(401);
      const r = await registerCompany();
      const l = await raw().post('/api/auth/login').send({ email: r.email, password: r.password });
      const cookies = l.headers['set-cookie'] as unknown as string[];
      const res = await raw().post('/api/categories').set('Cookie', cookies.map((c) => c.split(';')[0]).join('; ')).send({ name: 'Sem CSRF' });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('CSRF');
    });
  });

  describe('Estoque', () => {
    it('impede venda com estoque insuficiente e não grava nada', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api, { boxes: 1 }); // 24 un
      const r = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '25' }], payments: [{ method: 'CASH', amount: '100' }] });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('INSUFFICIENT_STOCK');
      expect((await api.get('/sales')).body.total).toBe(0);
      expect((await api.get(`/stock/balances`)).body.items[0].quantity).toBe('24');
    });

    it('vendas simultâneas não vendem além do saldo', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api, { boxes: 1 }); // 24 un
      const attempt = () => api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '15' }], payments: [{ method: 'CASH', amount: '60' }] });
      const results = await Promise.all([attempt(), attempt(), attempt()]);
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 422 && r.body.code === 'INSUFFICIENT_STOCK')).toHaveLength(2);
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('9');
    });

    it('idempotência: mesma chave não baixa estoque duas vezes', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api, { boxes: 1 });
      const k = key();
      const body = { idempotencyKey: k, items: [{ productId, unitCode: 'UN', quantity: '2' }], payments: [{ method: 'CASH', amount: '8' }] };
      const [a, b] = [await api.post('/sales/checkout', body), await api.post('/sales/checkout', body)];
      expect(a.body.id).toBe(b.body.id);
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('22');
    });

    it('ajuste exige justificativa; estorno não apaga o histórico', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api, { boxes: 1 });
      expect((await api.post('/stock/adjustments', { productId, type: 'LOSS', quantity: '2', reason: '' })).status).toBe(400);
      const loss = await api.post('/stock/adjustments', { productId, type: 'LOSS', quantity: '2', reason: 'Avaria no transporte' });
      expect(loss.status).toBe(201);
      const rev = await api.post(`/stock/movements/${loss.body.id}/reverse`, { reason: 'Lançado errado' });
      expect(rev.status).toBe(201);
      expect((await api.post(`/stock/movements/${loss.body.id}/reverse`, { reason: 'de novo' })).body.code).toBe('ALREADY_REVERSED');
      const mv = await api.get(`/stock/movements?productId=${productId}`);
      expect(mv.body.items.map((m: any) => m.type)).toEqual(expect.arrayContaining(['PURCHASE_IN', 'LOSS', 'REVERSAL']));
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('24');
    });

    it('inventário: divergência só ajusta após aprovação', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api, { boxes: 1 });
      const inv = await api.post('/stock/inventories', { productIds: [productId] });
      await api.put(`/stock/inventories/${inv.body.id}/counts`, { items: [{ productId, countedQty: '20' }] });
      await api.post(`/stock/inventories/${inv.body.id}/submit`);
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('24');
      const det = await api.get(`/stock/inventories/${inv.body.id}`);
      expect(det.body.items[0].difference).toBe('-4');
      const ok = await api.post(`/stock/inventories/${inv.body.id}/approve`);
      expect(ok.status).toBe(201);
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('20');
    });

    it('produto com movimentação não pode ser excluído', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api, { boxes: 1 });
      const r = await api.delete(`/products/${productId}`);
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('PRODUCT_HAS_HISTORY');
    });
  });

  describe('Compras', () => {
    it('recebimento parcial e bloqueio de recebimento acima do pedido', async () => {
      const { api } = await registerCompany();
      const sup = await api.post('/suppliers', { name: 'Fornecedor', document: fakeCnpj() });
      const p = await api.post('/products', { sku: 'P1', description: 'Detergente 500ml', baseUnit: 'UN', costPrice: '1', salePrice: '3', units: [{ code: 'FD', name: 'Fardo 12', factor: '12' }] });
      const po = await api.post('/purchases', { supplierId: sup.body.id, items: [{ productId: p.body.id, unitCode: 'FD', quantity: '5', unitPrice: '24' }] });
      await api.post(`/purchases/${po.body.id}/approve`);
      const itemId = po.body.items[0].id;
      const r1 = await api.post(`/purchases/${po.body.id}/receipts`, { items: [{ purchaseOrderItemId: itemId, quantity: '3', divergenceNote: 'Faltaram 2 fardos' }], additionalCosts: '6.00' });
      expect(r1.status).toBe(201);
      let det = await api.get(`/purchases/${po.body.id}`);
      expect(det.body.status).toBe('PARTIALLY_RECEIVED');
      expect(det.body.items[0].pendingBaseQuantity).toBe('24');
      // custo com rateio: (72 + 6) / 36 = 2,1667
      expect((await api.get('/stock/balances')).body.items[0].avgCost).toBe('2.1667');
      const over = await api.post(`/purchases/${po.body.id}/receipts`, { items: [{ purchaseOrderItemId: itemId, quantity: '3' }] });
      expect(over.status).toBe(422);
      expect(over.body.code).toBe('OVER_RECEIPT');
      const r2 = await api.post(`/purchases/${po.body.id}/receipts`, { items: [{ purchaseOrderItemId: itemId, quantity: '2' }] });
      expect(r2.status).toBe(201);
      det = await api.get(`/purchases/${po.body.id}`);
      expect(det.body.status).toBe('RECEIVED');
      expect(det.body.payables).toHaveLength(2);
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('60');
    });
  });

  describe('Vendas, pagamentos, cancelamento e devolução', () => {
    it('pagamento parcial sem prazo é recusado; a prazo exige cliente e respeita limite', async () => {
      const reg = await registerCompany();
      await upgradePlan(reg.tenantId, 'business');
      const { productId } = await setupStore(reg.api);
      // Operador de caixa (sem permissão de exceder limite) em um segundo terminal.
      const reg2 = await app.get(PrismaService).cashRegister.create({ data: { tenantId: reg.tenantId, name: `Caixa ${uid()}` } });
      const api = await userWithRole(reg.api, 'cashier');
      await api.post('/cash/sessions', { cashRegisterId: reg2.id, openingAmount: '0' });
      const items = [{ productId, unitCode: 'CX', quantity: '1' }]; // 96,00
      const p1 = await api.post('/sales/checkout', { idempotencyKey: key(), items, payments: [{ method: 'CASH', amount: '50' }] });
      expect(p1.body.code).toBe('PAYMENT_INCOMPLETE');
      const p2 = await api.post('/sales/checkout', { idempotencyKey: key(), items, payments: [{ method: 'CASH', amount: '50' }], onAccount: { installments: 1, firstDueDays: 30, intervalDays: 30 } });
      expect(p2.body.code).toBe('CUSTOMER_REQUIRED');
      const c = await reg.api.post('/customers', { name: 'Cliente Limite', creditLimit: '20' });
      const p3 = await api.post('/sales/checkout', { idempotencyKey: key(), customerId: c.body.id, items, payments: [{ method: 'CASH', amount: '50' }], onAccount: { installments: 1, firstDueDays: 30, intervalDays: 30 } });
      expect(p3.status).toBe(403);
      expect(p3.body.code).toBe('CREDIT_LIMIT');
      // Proprietário possui 'sales.credit.override' e pode autorizar a exceção.
      const p4 = await reg.api.post('/sales/checkout', { idempotencyKey: key(), customerId: c.body.id, items, payments: [{ method: 'CASH', amount: '50' }], onAccount: { installments: 1, firstDueDays: 30, intervalDays: 30 } });
      expect(p4.status).toBe(201);
    });

    it('venda a prazo parcelada não aumenta saldo bancário antes do recebimento', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api);
      const c = await api.post('/customers', { name: 'Cliente Prazo', creditLimit: '5000' });
      const before = (await api.get('/finance/accounts')).body;
      const s = await api.post('/sales/checkout', { idempotencyKey: key(), customerId: c.body.id, items: [{ productId, unitCode: 'UN', quantity: '25' }], payments: [], onAccount: { installments: 3, firstDueDays: 30, intervalDays: 30 } });
      expect(s.status).toBe(201);
      expect(s.body.receivables.map((r: any) => r.amount)).toEqual(['33.33', '33.33', '33.34']);
      const after = (await api.get('/finance/accounts')).body;
      expect(after.map((a: any) => a.balance)).toEqual(before.map((a: any) => a.balance));
    });

    it('desconto acima do limite exige permissão específica', async () => {
      const r = await registerCompany();
      await upgradePlan(r.tenantId, 'business');
      const { productId } = await setupStore(r.api);
      const cashier = await userWithRole(r.api, 'cashier');
      const regs = await cashier.get('/cash/registers');
      // terminal 01 está com o proprietário; cria outro terminal via banco para o caixa
      const prisma = app.get(PrismaService);
      const reg2 = await prisma.cashRegister.create({ data: { tenantId: r.tenantId, name: `Caixa ${uid()}` } });
      expect(regs.status).toBe(200);
      await cashier.post('/cash/sessions', { cashRegisterId: reg2.id, openingAmount: '0' });
      const res = await cashier.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '10', discount: '10' }], payments: [{ method: 'CASH', amount: '30' }] });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('DISCOUNT_NOT_AUTHORIZED');
      const ownerSale = await r.api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '10', discount: '10' }], payments: [{ method: 'CASH', amount: '30' }] });
      expect(ownerSale.status).toBe(201);
    });

    it('cancelamento estorna estoque, dinheiro e cartão sem apagar a venda', async () => {
      const { api } = await registerCompany();
      const { productId, sessionId } = await setupStore(api);
      const s = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '10' }], payments: [{ method: 'CASH', amount: '20' }, { method: 'CREDIT_CARD', amount: '20', cardBrand: 'MASTER' }] });
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('230');
      const c = await api.post(`/sales/${s.body.id}/cancel`, { reason: 'Cliente desistiu da compra' });
      expect(c.status).toBe(201);
      const sale = await api.get(`/sales/${s.body.id}`);
      expect(sale.body.status).toBe('CANCELLED');
      expect(sale.body.payments.every((p: any) => p.status === 'REFUNDED')).toBe(true);
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('240');
      const sum = await api.get(`/cash/sessions/${sessionId}`);
      expect(sum.body.expectedCash).toBe('100'); // 100 + 20 − 20
      const accounts = (await api.get('/finance/accounts')).body;
      expect(accounts.every((a: any) => Number(a.balance) === 0)).toBe(true);
      expect((await api.post(`/sales/${s.body.id}/cancel`, { reason: 'segunda vez' })).body.code).toBe('ALREADY_CANCELLED');
    });

    it('devolução parcial: retorna estoque, reduz crediário e impede devolver mais que o vendido', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api);
      const c = await api.post('/customers', { name: 'Cliente Devolução', creditLimit: '5000' });
      const s = await api.post('/sales/checkout', { idempotencyKey: key(), customerId: c.body.id, items: [{ productId, unitCode: 'CX', quantity: '1' }], payments: [], onAccount: { installments: 1, firstDueDays: 30, intervalDays: 30 } });
      const itemId = s.body.items[0].id;
      const ret = await api.post(`/sales/${s.body.id}/returns`, { reason: 'Latas amassadas', refundMethod: 'REDUCE_RECEIVABLE', items: [{ saleItemId: itemId, baseQuantity: '6' }] });
      expect(ret.status).toBe(201);
      expect(ret.body.total).toBe('24');
      const sale = await api.get(`/sales/${s.body.id}`);
      expect(sale.body.fulfillmentStatus).toBe('PARTIALLY_RETURNED');
      expect(sale.body.receivables[0].amount).toBe('72');
      expect((await api.get('/stock/balances')).body.items[0].quantity).toBe('222'); // 240 − 24 + 6
      const over = await api.post(`/sales/${s.body.id}/returns`, { reason: 'Excesso', refundMethod: 'REDUCE_RECEIVABLE', items: [{ saleItemId: itemId, baseQuantity: '19' }] });
      expect(over.body.code).toBe('RETURN_EXCEEDS');
    });
  });

  describe('Pix integrado (sandbox) e webhooks', () => {
    it('cobrança só vira pagamento após webhook assinado; duplicado não duplica receita', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api);
      const charge = await api.post('/payments/pix/charges', { amount: '40.00' });
      expect(charge.body.status).toBe('PENDING');
      const items = [{ productId, unitCode: 'UN', quantity: '10' }];
      const early = await api.post('/sales/checkout', { idempotencyKey: key(), items, payments: [{ method: 'PIX', amount: '40', pixChargeId: charge.body.id }] });
      expect(early.body.code).toBe('PIX_NOT_CONFIRMED');

      const event = JSON.stringify({ eventId: `evt_${uid()}`, type: 'charge.paid', chargeId: charge.body.chargeId, amount: '40.00', endToEndId: 'E2E1' });
      const bad = await raw().post('/api/webhooks/pix/sandbox').set('Content-Type', 'application/json').set('x-signature', 'assinatura-falsa').send(event);
      expect(bad.status).toBe(422);
      expect(bad.body.code).toBe('INVALID_SIGNATURE');

      const ok = await raw().post('/api/webhooks/pix/sandbox').set('Content-Type', 'application/json').set('x-signature', sign(event)).send(event);
      expect(ok.body.status).toBe('PROCESSED');
      const dup = await raw().post('/api/webhooks/pix/sandbox').set('Content-Type', 'application/json').set('x-signature', sign(event)).send(event);
      expect(dup.body.status).toBe('DUPLICATE');
      const otherEvt = JSON.stringify({ eventId: `evt_${uid()}`, type: 'charge.paid', chargeId: charge.body.chargeId, amount: '40.00' });
      const replay = await raw().post('/api/webhooks/pix/sandbox').set('Content-Type', 'application/json').set('x-signature', sign(otherEvt)).send(otherEvt);
      expect(replay.body.status).toBe('IGNORED');

      const bank = (await api.get('/finance/accounts')).body.find((a: any) => a.type === 'BANK');
      expect(bank.balance).toBe('40');

      const sale = await api.post('/sales/checkout', { idempotencyKey: key(), items, payments: [{ method: 'PIX', amount: '40', pixChargeId: charge.body.id }] });
      expect(sale.status).toBe(201);
      expect(sale.body.paymentStatus).toBe('PAID');
      const bank2 = (await api.get('/finance/accounts')).body.find((a: any) => a.type === 'BANK');
      expect(bank2.balance).toBe('40'); // vínculo à venda não lança de novo
      const reuse = await api.post('/sales/checkout', { idempotencyKey: key(), items, payments: [{ method: 'PIX', amount: '40', pixChargeId: charge.body.id }] });
      expect(reuse.body.code).toBe('PIX_ALREADY_USED');
    });

    it('webhook com valor divergente é rejeitado', async () => {
      const { api } = await registerCompany();
      const charge = await api.post('/payments/pix/charges', { amount: '10.00' });
      const event = JSON.stringify({ eventId: `evt_${uid()}`, type: 'charge.paid', chargeId: charge.body.chargeId, amount: '1.00' });
      const r = await raw().post('/api/webhooks/pix/sandbox').set('Content-Type', 'application/json').set('x-signature', sign(event)).send(event);
      expect(r.body.status).toBe('REJECTED');
      expect((await api.get(`/payments/pix/charges/${charge.body.id}`)).body.status).toBe('PENDING');
    });
  });

  describe('Frente de caixa', () => {
    it('sangria, suprimento e diferença de caixa no fechamento', async () => {
      const { api } = await registerCompany();
      const { productId, sessionId } = await setupStore(api);
      await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '25' }], payments: [{ method: 'CASH', amount: '100', cashReceived: '100' }] });
      const bank = (await api.get('/finance/accounts')).body.find((a: any) => a.type === 'BANK');
      const tooMuch = await api.post(`/cash/sessions/${sessionId}/movements`, { type: 'WITHDRAWAL', amount: '1000', reason: 'Sangria' });
      expect(tooMuch.body.code).toBe('INSUFFICIENT_CASH');
      expect((await api.post(`/cash/sessions/${sessionId}/movements`, { type: 'WITHDRAWAL', amount: '150', reason: 'Depósito bancário', accountId: bank.id })).status).toBe(201);
      expect((await api.post(`/cash/sessions/${sessionId}/movements`, { type: 'SUPPLY', amount: '20', reason: 'Troco' })).status).toBe(201);
      const sum = await api.get(`/cash/sessions/${sessionId}`);
      expect(sum.body.expectedCash).toBe('70'); // 100 + 100 − 150 + 20
      const close = await api.post(`/cash/sessions/${sessionId}/close`, { countedCash: '65' });
      expect(close.body.difference).toBe('-5');
      const diff = await api.get('/reports/cash-differences');
      expect(diff.body.rows[0].difference).toBe('-5');
      // Transferência da sangria não é receita
      const dre = await api.get('/finance/management-result');
      expect(dre.body.billing).toBe('100');
      expect((await api.get('/finance/accounts')).body.find((a: any) => a.type === 'BANK').balance).toBe('150');
    });

    it('não permite dois caixas abertos no mesmo terminal', async () => {
      const r = await registerCompany();
      await upgradePlan(r.tenantId, 'pro');
      const regs = await r.api.get('/cash/registers');
      await r.api.post('/cash/sessions', { cashRegisterId: regs.body[0].id, openingAmount: '0' });
      const mgr = await userWithRole(r.api, 'manager');
      const second = await mgr.post('/cash/sessions', { cashRegisterId: regs.body[0].id, openingAmount: '0' });
      expect(second.status).toBe(422);
      expect(second.body.code).toBe('REGISTER_IN_USE');
    });
  });

  describe('Financeiro', () => {
    it('contas parceladas, baixa parcial com juros, estorno e transferência', async () => {
      const { api } = await registerCompany();
      const accounts = (await api.get('/finance/accounts')).body;
      const bank = accounts.find((a: any) => a.type === 'BANK');
      const cash = accounts.find((a: any) => a.type === 'CASH');
      const due = new Date(Date.now() + 10 * 86400_000).toISOString();
      const created = await api.post('/finance/payables', { description: 'Aluguel', amount: '1000.00', installments: 3, firstDueDate: due });
      expect(created.body.map((p: any) => p.amount)).toEqual(['333.33', '333.33', '333.34']);
      const id = created.body[0].id;
      // receita prévia para ter saldo
      await api.post('/finance/receivables', { description: 'Serviço avulso', amount: '500', firstDueDate: due }).then(async (r) => {
        await api.post(`/finance/titles/receivables/${r.body[0].id}/settle`, { accountId: bank.id, principal: '500' });
      });
      const over = await api.post(`/finance/titles/payables/${id}/settle`, { accountId: bank.id, principal: '400' });
      expect(over.body.code).toBe('AMOUNT_EXCEEDS_BALANCE');
      const s1 = await api.post(`/finance/titles/payables/${id}/settle`, { accountId: bank.id, principal: '100', interest: '5.00' });
      expect(s1.body.total).toBe('105');
      let t = await api.get(`/finance/titles/payables/${id}`);
      expect(t.body.status).toBe('PARTIAL');
      expect((await api.get('/finance/accounts')).body.find((a: any) => a.id === bank.id).balance).toBe('395');
      const rev = await api.post(`/finance/settlements/${s1.body.id}/reverse`, { reason: 'Pagamento lançado na conta errada' });
      expect(rev.status).toBe(201);
      t = await api.get(`/finance/titles/payables/${id}`);
      expect(t.body.status).toBe('OPEN');
      expect((await api.get('/finance/accounts')).body.find((a: any) => a.id === bank.id).balance).toBe('500');

      // Despesa sem categoria entra no resultado gerencial (regressão: NOT IN excluía NULL).
      const dreExp = (await api.get('/finance/management-result')).body;
      expect(dreExp.operatingExpenses).toBe('1000');
      const dreBefore = (await api.get('/finance/management-result')).body;
      const tr = await api.post('/finance/transfers', { fromAccountId: bank.id, toAccountId: cash.id, amount: '200' });
      expect(tr.status).toBe(201);
      const accs = (await api.get('/finance/accounts')).body;
      expect(accs.find((a: any) => a.id === bank.id).balance).toBe('300');
      expect(accs.find((a: any) => a.id === cash.id).balance).toBe('200');
      const dreAfter = (await api.get('/finance/management-result')).body;
      expect(dreAfter.netRevenue).toBe(dreBefore.netRevenue);
      expect(dreAfter.receivedInPeriod).toBe(dreBefore.receivedInPeriod);
    });
  });

  describe('Autenticação e auditoria', () => {
    it('bloqueia conta após tentativas excessivas', async () => {
      const r = await registerCompany();
      for (let i = 0; i < 5; i++) expect((await login(r.email, 'errada123')).status).toBe(401);
      const locked = await login(r.email, r.password);
      expect(locked.status).toBe(429);
      expect(locked.body.code).toBe('ACCOUNT_LOCKED');
    });

    it('recuperação de senha por token temporário de uso único', async () => {
      const r = await registerCompany();
      await raw().post('/api/auth/forgot-password').send({ email: r.email });
      const mail = app.get(MailService).outbox.filter((m) => m.to === r.email).pop();
      const token = mail!.meta!.resetToken;
      expect((await raw().post('/api/auth/reset-password').send({ token, password: 'NovaSenha456' })).status).toBe(200);
      expect((await raw().post('/api/auth/reset-password').send({ token, password: 'OutraSenha789' })).body.code).toBe('INVALID_TOKEN');
      expect((await login(r.email, 'NovaSenha456')).status).toBe(200);
      // sessões antigas foram encerradas
      expect((await r.api.get('/auth/me')).status).toBe(401);
    });

    it('operações críticas ficam no histórico de auditoria', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api);
      const s = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '4' }] });
      await api.post(`/sales/${s.body.id}/cancel`, { reason: 'Teste de auditoria' });
      const audit = await api.get('/reports/audit');
      const actions = audit.body.rows.map((r: any) => r.action);
      expect(actions).toEqual(expect.arrayContaining(['tenant.register', 'purchase.receive', 'cash.open', 'sale.complete', 'sale.cancel']));
    });

    it('empresa suspensa mantém leitura e bloqueia escrita', async () => {
      const r = await registerCompany();
      const prisma = app.get(PrismaService);
      await prisma.tenant.update({ where: { id: r.tenantId }, data: { status: 'SUSPENDED' } });
      expect((await r.api.get('/products')).status).toBe(200);
      const w = await r.api.post('/categories', { name: 'Nova' });
      expect(w.status).toBe(403);
      expect(w.body.code).toBe('TENANT_SUSPENDED');
    });

    it('administrador da plataforma não acessa dados operacionais das empresas', async () => {
      const prisma = app.get(PrismaService);
      const r = await registerCompany();
      await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
      const other = await registerCompany();
      const l = await login(r.email, r.password);
      const admin = new Api(l.body.token);
      // Painel da plataforma exige 2FA
      expect((await admin.get('/platform/metrics')).body.code).toBe('MFA_REQUIRED');
      await enableMfa(admin);
      expect((await admin.get('/platform/metrics')).status).toBe(200);
      expect((await admin.get('/platform/tenants')).body.length).toBeGreaterThan(1);
      // Rotas operacionais usam a empresa da sessão (a própria), nunca a de outro tenant.
      const products = await admin.get('/products');
      expect(products.status).toBe(200);
      expect(products.body.total).toBe(0);
      const normal = other.api;
      expect((await normal.get('/platform/tenants')).status).toBe(403);
    });
  });

  describe('Falhas de serviços externos', () => {
    it('falha de comunicação com provedor fiscal mantém documento pendente', async () => {
      const { api } = await registerCompany();
      const { productId } = await setupStore(api);
      const s = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '4' }] });
      const { FiscalController } = await import('../src/modules/fiscal/fiscal.controller');
      const ctrl: any = app.get(FiscalController);
      const original = ctrl.provider.issue;
      ctrl.provider.issue = async () => { throw new Error('ETIMEDOUT'); };
      const r = await api.post('/fiscal/documents', { saleId: s.body.id, type: 'NFCE' });
      ctrl.provider.issue = original;
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('FISCAL_COMMUNICATION');
      const docs = await api.get('/fiscal/documents');
      expect(docs.body[0].status).toBe('PENDING');
      expect(docs.body[0].events[0].status).toBe('COMMUNICATION_ERROR');
      // Documento de teste nunca marca a venda como autorizada.
      const ok = await api.post('/fiscal/documents', { saleId: s.body.id, type: 'NFCE' });
      expect(ok.body.isTest).toBe(true);
      expect((await api.get(`/sales/${s.body.id}`)).body.fiscalStatus).toBe('NOT_REQUESTED');
    });
  });

  it('importação de NF-e valida destinatário e duplicidade', async () => {
    const cnpj = fakeCnpj();
    const { api } = await registerCompany('Distribuidora XML', cnpj);
    const chave = Array.from({ length: 44 }, () => Math.floor(Math.random() * 10)).join('');
    const xml = (dest: string) => `<?xml version="1.0"?><nfeProc><NFe><infNFe Id="NFe${chave}"><ide><nNF>10</nNF><serie>1</serie></ide><emit><CNPJ>${fakeCnpj()}</CNPJ><xNome>Fornecedor X</xNome></emit><dest><CNPJ>${dest}</CNPJ></dest><det nItem="1"><prod><cProd>ABC</cProd><cEAN>SEM GTIN</cEAN><xProd>Item</xProd><NCM>22021000</NCM><uCom>CX</uCom><qCom>2</qCom><vUnCom>10</vUnCom><vProd>20</vProd></prod></det><total><ICMSTot><vNF>20</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
    const wrong = await api.post('/purchases/nfe-import', { xml: xml(fakeCnpj()) });
    expect(wrong.body.code).toBe('XML_WRONG_RECIPIENT');
    const ok = await api.post('/purchases/nfe-import', { xml: xml(cnpj) });
    expect(ok.status).toBe(201);
    expect(ok.body.unmatched).toBe(1);
    expect((await api.post('/purchases/nfe-import', { xml: xml(cnpj) })).body.code).toBe('XML_DUPLICATE');
  });

  it('gera ids aleatórios distintos (sanidade do helper)', () => {
    expect(randomBytes(4).toString('hex')).not.toBe(randomBytes(4).toString('hex'));
  });
});
