/**
 * Critérios de aceitação do MVP (seção 26), ponta a ponta via HTTP contra PostgreSQL (PGlite).
 */
import { Api, app, fakeCnpj, key, login, registerCompany, startApp, uid } from './helpers';

describe('MVP — cenário de aceitação completo', () => {
  let api: Api;
  let email: string;
  let password: string;
  let supplierId: string;
  let productId: string;
  let customerId: string;
  let sessionId: string;
  let saleId: string;
  let otherApi: Api;

  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  it('1-3. cria empresa, proprietário e entra no sistema', async () => {
    const r = await registerCompany('Distribuidora Alfa', fakeCnpj());
    api = r.api; email = r.email; password = r.password;
    const l = await login(email, password);
    expect(l.status).toBe(200);
    const me = await api.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.activeTenant.name).toBe('Distribuidora Alfa');
    expect(me.body.activeTenant.role.key).toBe('owner');
  });

  it('4. cadastra fornecedor', async () => {
    const r = await api.post('/suppliers', { name: 'Bebidas Atacado LTDA', document: fakeCnpj() });
    expect(r.status).toBe(201);
    supplierId = r.body.id;
  });

  it('5. cadastra produto com diferentes embalagens', async () => {
    const r = await api.post('/products', {
      sku: 'REFRI-LATA', description: 'Refrigerante lata 350ml', baseUnit: 'UN', costPrice: '2.00', salePrice: '4.00', minStock: '24', ncm: '22021000',
      barcodes: ['7891000000001'],
      units: [{ code: 'CX', name: 'Caixa com 24', factor: '24', barcode: '17891000000008', salePrice: '84.00' }],
    });
    expect(r.status).toBe(201);
    productId = r.body.id;
    expect(r.body.units.map((u: any) => u.code).sort()).toEqual(['CX', 'UN']);
    const lookup = await api.get('/products/lookup?code=17891000000008');
    expect(lookup.body.unitCode).toBe('CX');
  });

  it('6-7. registra compra e recebe no estoque (10 CX = 240 UN)', async () => {
    const po = await api.post('/purchases', { supplierId, items: [{ productId, unitCode: 'CX', quantity: '10', unitPrice: '48.00' }], installments: 2, firstDueDays: 30, intervalDays: 30 });
    expect(po.status).toBe(201);
    expect(po.body.items[0].baseQuantity).toBe('240');
    expect((await api.post(`/purchases/${po.body.id}/approve`)).status).toBe(201);
    const rec = await api.post(`/purchases/${po.body.id}/receipts`, { invoiceNumber: '123', items: [{ purchaseOrderItemId: po.body.items[0].id, quantity: '10' }], idempotencyKey: key() });
    expect(rec.status).toBe(201);
    const bal = await api.get(`/stock/balances?q=REFRI-LATA`);
    expect(bal.body.items[0].quantity).toBe('240');
    expect(bal.body.items[0].avgCost).toBe('2');
    const pay = await api.get('/finance/payables?status=OPEN');
    expect(pay.body.items.filter((p: any) => p.supplierId === supplierId)).toHaveLength(2);
    expect(Number(pay.body.totals.amount)).toBe(480);
    // Compra a prazo não altera saldo bancário.
    const accounts = await api.get('/finance/accounts');
    expect(accounts.body.every((a: any) => Number(a.balance) === 0)).toBe(true);
  });

  it('8. abre o caixa', async () => {
    const regs = await api.get('/cash/registers');
    const s = await api.post('/cash/sessions', { cashRegisterId: regs.body[0].id, openingAmount: '150.00' });
    expect(s.status).toBe(201);
    sessionId = s.body.id;
  });

  it('9-12. venda no PDV com pagamentos mistos e saldo a prazo; estoque atualizado', async () => {
    const c = await api.post('/customers', { type: 'PJ', name: 'Mercado do Bairro', document: fakeCnpj(), creditLimit: '1000.00' });
    expect(c.status).toBe(201);
    customerId = c.body.id;
    // 2 CX (48 un) a 84,00 + 5 UN a 4,00 = 188,00
    const r = await api.post('/sales/checkout', {
      idempotencyKey: key(), customerId,
      items: [{ productId, unitCode: 'CX', quantity: '2' }, { productId, unitCode: 'UN', quantity: '5' }],
      payments: [
        { method: 'PIX', amount: '50.00' },
        { method: 'CASH', amount: '40.00', cashReceived: '50.00' },
        { method: 'DEBIT_CARD', amount: '48.00', cardBrand: 'VISA', authorizationCode: 'NSU123' },
      ],
      onAccount: { installments: 1, firstDueDays: 15, intervalDays: 30 },
    });
    expect(r.status).toBe(201);
    saleId = r.body.id;
    expect(r.body.total).toBe('188');
    expect(r.body.paidTotal).toBe('138');
    expect(r.body.creditTotal).toBe('50');
    expect(r.body.paymentStatus).toBe('PARTIAL');
    expect(r.body.payments).toHaveLength(3);
    expect(r.body.payments.find((p: any) => p.methodCode === 'CASH').changeGiven).toBe('10');
    expect(r.body.receivables).toHaveLength(1);
    const bal = await api.get(`/stock/balances?q=REFRI-LATA`);
    expect(bal.body.items[0].quantity).toBe('187'); // 240 - 48 - 5
  });

  it('13. registra recebimento posterior do saldo a prazo', async () => {
    const sale = await api.get(`/sales/${saleId}`);
    const recv = sale.body.receivables[0];
    const bank = (await api.get('/finance/accounts')).body.find((a: any) => a.type === 'BANK');
    const before = Number(bank.balance);
    const s = await api.post(`/finance/titles/receivables/${recv.id}/settle`, { accountId: bank.id, principal: '50.00', idempotencyKey: key() });
    expect(s.status).toBe(201);
    const after = Number((await api.get('/finance/accounts')).body.find((a: any) => a.id === bank.id).balance);
    expect(after - before).toBeCloseTo(50, 2);
    const sale2 = await api.get(`/sales/${saleId}`);
    expect(sale2.body.paymentStatus).toBe('PAID');
    expect(sale2.body.paidTotal).toBe('188');
  });

  it('14. fecha o caixa separando dinheiro físico e eletrônicos', async () => {
    const sum = await api.get(`/cash/sessions/${sessionId}`);
    expect(sum.body.expectedCash).toBe('190'); // 150 + 40
    expect(sum.body.totalPix).toBe('50');
    expect(sum.body.totalDebit).toBe('48');
    const close = await api.post(`/cash/sessions/${sessionId}/close`, { countedCash: '190.00' });
    expect(close.status).toBe(201);
    expect(close.body.difference).toBe('0');
    // Após o fechamento, alterações diretas são bloqueadas.
    const blocked = await api.post(`/cash/sessions/${sessionId}/movements`, { type: 'SUPPLY', amount: '10', reason: 'teste' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('CASH_CLOSED');
  });

  it('15. visualiza informações financeiras (DRE gerencial e fluxo)', async () => {
    const dre = await api.get('/finance/management-result');
    expect(dre.status).toBe(200);
    expect(dre.body.billing).toBe('188');
    expect(dre.body.cogs).toBe('106'); // 53 un × 2,00
    expect(dre.body.grossProfit).toBe('82');
    const flow = await api.get('/finance/cash-flow');
    expect(flow.status).toBe(200);
    expect(flow.body.projected.length).toBeGreaterThan(0); // contas a pagar da compra
  });

  it('16. consulta o histórico da venda e comprovante não fiscal', async () => {
    const list = await api.get('/sales');
    expect(list.body.items.some((s: any) => s.id === saleId)).toBe(true);
    const rc = await api.get(`/sales/${saleId}/receipt`);
    expect(rc.body.text).toContain('NÃO É DOCUMENTO FISCAL');
  });

  it('17. gera relatórios (JSON e CSV)', async () => {
    const r = await api.get('/reports/sales-by-product');
    expect(r.status).toBe(200);
    expect(r.body.rows[0].quantity).toBe('53');
    const csv = await api.get('/reports/stock-current?format=csv');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const dash = await api.get('/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.kpis.salesMonth).toBe('188');
  });

  it('18. outra empresa NÃO acessa esses registros', async () => {
    otherApi = (await registerCompany(`Concorrente ${uid()}`)).api;
    for (const path of [`/sales/${saleId}`, `/products/${productId}`, `/customers/${customerId}`, `/suppliers/${supplierId}`, `/cash/sessions/${sessionId}`]) {
      const r = await otherApi.get(path);
      expect([403, 404]).toContain(r.status);
    }
    expect((await otherApi.get('/products')).body.total).toBe(0);
    expect((await otherApi.get('/sales')).body.total).toBe(0);
    // Escrita cruzada por ID direto também é bloqueada.
    expect((await otherApi.patch(`/products/${productId}`, { description: 'invadido' })).status).toBe(404);
    expect((await otherApi.post(`/sales/${saleId}/cancel`, { reason: 'tentativa indevida' })).status).toBe(404);
    const p = await api.get(`/products/${productId}`);
    expect(p.body.description).toBe('Refrigerante lata 350ml');
  });
});
