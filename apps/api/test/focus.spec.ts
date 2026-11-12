/**
 * Focus NFe por empresa: token cifrado, bloqueio sem parametrização do contador, NFC-e síncrona,
 * NF-e assíncrona com consulta, cancelamento e regra "homologação não muda a situação fiscal da venda".
 * A API da Focus é simulada (nenhuma chamada externa).
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { buildFocusPayload, FocusClient } from '../src/modules/fiscal/focus';
import { app, fakeCnpj, key, registerCompany, setupStore, startApp } from './helpers';

const TOKEN = 'token-focus-homologacao-123';
const PROD = 'token-focus-producao-456';
const RULES = { naturezaOperacao: 'Venda de mercadoria', cfopNfce: '5102', cfopNfe: '5102', icmsOrigem: '0', icmsSituacaoTributaria: '102' };

function fakeFocus() {
  const calls: { method: string; path: string; body?: any; env: string }[] = [];
  const docs = new Map<string, any>();
  FocusClient.fetchImpl = (async (url: any, init: any) => {
    const u = new URL(String(url));
    const env = u.hostname.startsWith('homologacao') ? 'h' : 'p';
    const token = Buffer.from(String(init.headers.Authorization).replace('Basic ', ''), 'base64').toString().replace(/:$/, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: u.pathname + u.search, body, env });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    if ((env === 'h' && token !== TOKEN) || (env === 'p' && token !== PROD)) return json(401, { codigo: 'nao_autorizado', mensagem: 'Token inválido' });
    const [, , kind, ref] = u.pathname.split('/'); // /v2/nfce/REF
    if (init.method === 'POST') {
      const r = u.searchParams.get('ref')!;
      const chave = `${kind === 'nfce' ? 'NFCe' : 'NFe'}3126110000000000000065001000000001100000000${docs.size}`;
      const done = { status: 'autorizado', status_sefaz: '100', mensagem_sefaz: 'Autorizado o uso da NF-e', chave_nfe: chave, numero: String(docs.size + 1), serie: '1', protocolo: '1312600000001', caminho_xml_nota_fiscal: `/arquivos/${r}.xml`, caminho_danfe: `/arquivos/${r}.html` };
      docs.set(r, done);
      return kind === 'nfe' ? json(202, { status: 'processando_autorizacao', ref: r }) : json(201, done);
    }
    if (init.method === 'GET') return docs.has(ref) ? json(200, docs.get(ref)) : json(404, { codigo: 'nao_encontrado', mensagem: 'Nota fiscal não encontrada' });
    if (init.method === 'DELETE') return json(200, { status: 'cancelado', status_sefaz: '135', mensagem_sefaz: 'Evento registrado e vinculado a NF-e' });
    return json(404, {});
  }) as any;
  return { calls, docs };
}

describe('Focus NFe por empresa', () => {
  const original = FocusClient.fetchImpl;
  let fake: ReturnType<typeof fakeFocus>;
  beforeAll(async () => { await startApp(); fake = fakeFocus(); });
  afterAll(async () => { FocusClient.fetchImpl = original; await app.close(); });

  async function sale(document?: string) {
    const r = await registerCompany(undefined, document, 'pro');
    const { productId } = await setupStore(r.api);
    const s = await r.api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '3', discount: '2.00' }], payments: [{ method: 'CASH', amount: '10' }] });
    if (s.status !== 201) throw new Error(JSON.stringify(s.body));
    return { ...r, productId, sale: s.body };
  }

  it('conecta com token validado e cifrado; sem conexão usa o adaptador de teste', async () => {
    const r = await registerCompany(undefined, undefined, 'pro');
    expect((await r.api.put('/fiscal/focus', { environment: 'SANDBOX', token: 'token-errado-000' })).body.code).toBe('FOCUS_UNAUTHORIZED');
    const ok = await r.api.put('/fiscal/focus', { environment: 'SANDBOX', token: TOKEN });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ provider: 'focusnfe', providerIsTest: false, environment: 'HOMOLOGACAO', focus: { connected: true, environment: 'SANDBOX' } });
    expect(JSON.stringify(ok.body)).not.toContain(TOKEN);
    const row = await app.get(PrismaService).tenantIntegration.findFirstOrThrow({ where: { tenantId: r.tenantId, provider: 'focusnfe' } });
    expect(row.apiKeyEnc).not.toContain(TOKEN);
    expect((await r.api.delete('/fiscal/focus')).body.providerIsTest).toBe(true);
  });

  it('bloqueia emissão sem CNPJ, sem parametrização do contador ou sem NCM — nada é enviado', async () => {
    const s = await sale();
    await s.api.put('/fiscal/focus', { environment: 'SANDBOX', token: TOKEN });
    const before = fake.calls.filter((c) => c.method === 'POST').length;
    const r = await s.api.post('/fiscal/documents', { saleId: s.sale.id, type: 'NFCE' });
    expect(r.body.code).toBe('FISCAL_DATA_MISSING');
    expect(r.body.message).toContain('CNPJ da empresa');
    expect(r.body.message).toContain('CFOP da NFC-e');
    expect(fake.calls.filter((c) => c.method === 'POST').length).toBe(before);
    expect((await s.api.put('/fiscal/settings', { rules: { cfopNfce: '51' } })).status).toBe(400);
  });

  it('NFC-e em homologação: payload correto, autorizada, sem duplicar e sem mudar a situação fiscal da venda; cancela', async () => {
    const s = await sale(fakeCnpj());
    await s.api.put('/fiscal/focus', { environment: 'SANDBOX', token: TOKEN });
    expect((await s.api.put('/fiscal/settings', { rules: RULES })).status).toBe(200);
    const r = await s.api.post('/fiscal/documents', { saleId: s.sale.id, type: 'NFCE' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'AUTHORIZED', isTest: true, environment: 'HOMOLOGACAO', provider: 'focusnfe', number: 1, series: 1 });
    expect(r.body.accessKey).toMatch(/^\d+$/);
    expect(r.body.danfeUrl).toBe(`https://homologacao.focusnfe.com.br/arquivos/${r.body.id}.html`);

    const sent = fake.calls.find((c) => c.method === 'POST' && c.path.includes(r.body.id))!;
    expect(sent.env).toBe('h');
    expect(sent.body).toMatchObject({ natureza_operacao: 'Venda de mercadoria', presenca_comprador: '1', modalidade_frete: '9', formas_pagamento: [{ forma_pagamento: '01', valor_pagamento: '10.00' }] });
    const item = sent.body.items[0];
    expect(item).toMatchObject({ cfop: '5102', codigo_ncm: '22021000', icms_origem: '0', icms_situacao_tributaria: '102', valor_bruto: '12.00', valor_desconto: '2.00', quantidade_comercial: '3.0000' });
    expect(sent.body.data_emissao).toMatch(/-03:00$/);

    expect((await s.api.get(`/sales/${s.sale.id}`)).body.fiscalStatus).toBe('NOT_REQUESTED'); // homologação
    expect((await s.api.post('/fiscal/documents', { saleId: s.sale.id, type: 'NFCE' })).body.code).toBe('FISCAL_ALREADY_AUTHORIZED');
    expect((await s.api.post(`/fiscal/documents/${r.body.id}/cancel`, { reason: 'curta' })).status).toBe(400);
    const c = await s.api.post(`/fiscal/documents/${r.body.id}/cancel`, { reason: 'Cliente desistiu da compra no balcão' });
    expect(c.body.status).toBe('CANCELLED');
    expect(fake.calls.some((x) => x.method === 'DELETE' && x.body?.justificativa === 'Cliente desistiu da compra no balcão')).toBe(true);
  });

  it('NF-e em produção é assíncrona: fica pendente, consulta autoriza e a venda passa a autorizada', async () => {
    const s = await sale(fakeCnpj());
    const customer = (await s.api.post('/customers', { name: 'Mercado Central', document: fakeCnpj(), stateRegistration: '0012345670012', street: 'Rua A', number: '10', district: 'Centro', city: 'Belo Horizonte', state: 'MG', zipCode: '30110000' })).body;
    const s2 = await s.api.post('/sales/checkout', { idempotencyKey: key(), customerId: customer.id, items: [{ productId: s.productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '4' }] });
    const saleId = s2.body.id;
    await s.api.put('/fiscal/focus', { environment: 'PRODUCTION', token: PROD });
    await s.api.put('/fiscal/settings', { rules: RULES });
    const semCliente = await s.api.post('/fiscal/documents', { saleId: s.sale.id, type: 'NFE' });
    expect(semCliente.body.code).toBe('FISCAL_DATA_MISSING');
    expect(semCliente.body.message).toContain('NF-e exige cliente identificado');
    expect(s2.status).toBe(201);
    const r = await s.api.post('/fiscal/documents', { saleId, type: 'NFE' });
    expect(r.body).toMatchObject({ status: 'PENDING', isTest: false, environment: 'PRODUCAO' });
    const sent = fake.calls.find((c) => c.method === 'POST' && c.path.includes(r.body.id))!;
    expect(sent.env).toBe('p');
    expect(sent.body).toMatchObject({ cnpj_destinatario: customer.document, indicador_inscricao_estadual_destinatario: '1', uf_destinatario: 'MG', tipo_documento: '1', finalidade_emissao: '1' });
    const q = await s.api.post(`/fiscal/documents/${r.body.id}/refresh`);
    expect(q.body.status).toBe('AUTHORIZED');
    expect((await s.api.get(`/sales/${saleId}`)).body.fiscalStatus).toBe('AUTHORIZED');
  });
});

describe('Nota com taxa de entrega (montagem do JSON)', () => {
  const RULES = { naturezaOperacao: 'Venda de mercadoria', cfopNfce: '5102', cfopNfe: '5102', icmsOrigem: '0', icmsSituacaoTributaria: '102' };
  const products = new Map([['a', { ncm: '22021000', cest: null, sku: 'A' }], ['b', { ncm: '22021000', cest: null, sku: 'B' }]]);
  const sale = {
    total: '35.00', deliveryFee: '10.00',
    items: [
      { productId: 'a', description: 'Refri', unitCode: 'UN', quantity: '3', unitPrice: '5.00', discount: '0', total: '15.00' },
      { productId: 'b', description: 'Água', unitCode: 'UN', quantity: '2', unitPrice: '5.00', discount: '0', total: '10.00' },
    ],
    payments: [{ methodCode: 'CASH', amount: '35.00', status: 'CONFIRMED' }],
  };
  const customer = { name: 'Mercado', document: '11222333000181', stateRegistration: null, email: null, street: 'Rua A', number: '1', district: 'Centro', city: 'BH', state: 'MG', zipCode: '30110000' };
  const sumOf = (items: any[], k: string) => items.reduce((a, x) => a + Number(x[k] ?? 0), 0).toFixed(2);

  it('NFC-e: taxa rateada como outras despesas e sem frete (modFrete 9)', () => {
    const p: any = buildFocusPayload({ type: 'NFCE', rules: RULES, company: { document: '11222333000181' }, sale, products });
    expect(p.modalidade_frete).toBe('9');
    expect(sumOf(p.items, 'valor_outras_despesas')).toBe('10.00');
    expect(p.items[0].valor_outras_despesas).toBe('6.00'); // 15/25 da taxa
    expect(p.items.some((x: any) => x.valor_frete)).toBe(false);
    expect(p.items.some((x: any) => x.valor_desconto)).toBe(false); // taxa não vira desconto negativo
  });

  it('NF-e: taxa rateada como frete do emitente (modFrete 0)', () => {
    const p: any = buildFocusPayload({ type: 'NFE', rules: RULES, company: { document: '11222333000181' }, sale, products, customer });
    expect(p.modalidade_frete).toBe('0');
    expect(sumOf(p.items, 'valor_frete')).toBe('10.00');
  });
});
