// Gera movimento de DEMONSTRAÇÃO pela própria API (mesmas regras de negócio do sistema):
// compra recebida, abertura de caixa e algumas vendas. Uso: node scripts/demo-activity.mjs
// Requer API rodando (API_URL, padrão http://localhost:3333) e o seed aplicado.
const API = process.env.API_URL ?? 'http://localhost:3333';
const key = () => `demo-${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function call(token, path, body, method) {
  const res = await fetch(`${API}/api${path}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', 'x-client': 'api', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

const { token } = await call(null, '/auth/login', { email: 'proprietario@demo.distribuiflow.local', password: 'Demo12345' });
const products = (await call(token, '/products?pageSize=50')).items;
const supplier = (await call(token, '/suppliers')).items[0];
const customers = (await call(token, '/customers')).items;

const po = await call(token, '/purchases', {
  supplierId: supplier.id, installments: 2, firstDueDays: 20, intervalDays: 30,
  items: products.map((p) => ({ productId: p.id, unitCode: 'CX', quantity: '20', unitPrice: (Number(p.costPrice) * Number(p.units.find((u) => u.code === 'CX').factor)).toFixed(2) })),
});
await call(token, `/purchases/${po.id}/approve`, {});
await call(token, `/purchases/${po.id}/receipts`, { invoiceNumber: 'DEMO-001', additionalCosts: '35.00', items: po.items.map((i) => ({ purchaseOrderItemId: i.id, quantity: '20' })), idempotencyKey: key() });

let session = (await call(token, '/cash/current')).session;
if (!session) {
  const regs = await call(token, '/cash/registers');
  session = await call(token, '/cash/sessions', { cashRegisterId: regs[0].id, openingAmount: '150.00' });
}

const sales = [
  { items: [[0, 'CX', '2'], [3, 'UN', '6']], pay: [['CASH', null]] },
  { items: [[2, 'CX', '3']], pay: [['PIX', null]] },
  { items: [[1, 'UN', '4'], [4, 'UN', '2']], pay: [['DEBIT_CARD', null]] },
  { items: [[0, 'CX', '5'], [2, 'CX', '5']], pay: [['CASH', '100']], customer: 0, onAccount: true },
  { items: [[5, 'CX', '1'], [3, 'CX', '2']], pay: [['CREDIT_CARD', null]] },
];
for (const s of sales) {
  const items = s.items.map(([i, unitCode, quantity]) => ({ productId: products[i].id, unitCode, quantity }));
  const quote = await call(token, '/sales/quote', { items, customerId: s.customer !== undefined ? customers[s.customer].id : undefined }, 'POST');
  const total = Number(quote.subtotal);
  const payments = s.pay.map(([method, amount]) => ({ method, amount: amount ?? total.toFixed(2), ...(method === 'CASH' ? { cashReceived: String(Math.ceil(Number(amount ?? total) / 10) * 10) } : {}), ...(method.includes('CARD') ? { cardBrand: 'VISA', authorizationCode: String(Math.floor(Math.random() * 1e6)) } : {}) }));
  await call(token, '/sales/checkout', {
    idempotencyKey: key(), items, payments,
    customerId: s.customer !== undefined ? customers[s.customer].id : undefined,
    onAccount: s.onAccount ? { installments: 2, firstDueDays: 15, intervalDays: 15 } : undefined,
  });
}
await call(token, '/finance/payables', { description: '[DEMO] Aluguel do galpão', amount: '2500.00', installments: 1, firstDueDate: new Date(Date.now() - 2 * 86400_000).toISOString() });
console.log(`Movimento de demonstração criado: compra #${po.number}, ${sales.length} vendas, caixa aberto.`);
