/**
 * Módulo Gás e Água: pacote de exemplo pelo segmento, venda "completo" (vasilhame vendido junto) e
 * estoque de vazios da empresa (troca, cancelamento, devolução ao distribuidor e contagem).
 */
import { buildFocusPayload } from '../src/modules/fiscal/focus';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, startApp } from './helpers';

describe('Gás e água', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  const ids: Record<string, string> = {};
  const types: Record<string, string> = {};
  const sell = (body: any) => api.post('/sales/checkout', { idempotencyKey: key(), ...body });
  const p13 = async () => (await api.get('/containers/stock')).body.find((t: any) => t.containerTypeId === types.P13);

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    api = r.api; tenantId = r.tenantId;
    await prisma.company.update({ where: { tenantId }, data: { segment: 'Gás e água' } });
    const regs = await api.get('/cash/registers');
    expect((await api.post('/cash/sessions', { cashRegisterId: regs.body[0].id, openingAmount: '100.00' })).status).toBe(201);
  });
  afterAll(async () => { await app.close(); });

  it('segmento "Gás e água" carrega o pacote: botijões, galões, vasilhames e pedidos', async () => {
    expect((await api.post('/onboarding/sample-data')).status).toBe(200);
    const products = await prisma.product.findMany({ where: { tenantId, sku: { startsWith: 'EXEMPLO-' } } });
    for (const p of products) ids[p.sku.replace('EXEMPLO-', '')] = p.id;
    expect(Object.keys(ids).sort()).toEqual(['AGUA-20L', 'GAS-P13', 'GAS-P45', 'VAS-G20', 'VAS-P13']);
    const t = (await api.get('/containers/types')).body;
    types.P13 = t.find((x: any) => x.name.startsWith('Botijão P13')).id;
    expect(t.find((x: any) => x.id === types.P13).saleProducts.map((p: any) => p.id)).toEqual([ids['VAS-P13']]);
    expect(await p13()).toMatchObject({ empty: '10', full: '30', withCustomers: '0' });
    expect(await prisma.order.count({ where: { tenantId } })).toBe(2);
  });

  it('troca sem cliente: vazio entra no estoque; cancelar desfaz', async () => {
    const r = await sell({ items: [{ productId: ids['GAS-P13'], unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '120' }] });
    expect(r.status).toBe(201);
    expect(await p13()).toMatchObject({ empty: '11', full: '29' });
    await api.post(`/sales/${r.body.id}/cancel`, { reason: 'Teste' });
    expect(await p13()).toMatchObject({ empty: '10', full: '30' });
  });

  it('completo: vendendo o vasilhame junto, não precisa devolver vazio nem identificar o cliente', async () => {
    const r = await sell({
      items: [{ productId: ids['GAS-P13'], unitCode: 'UN', quantity: '1' }, { productId: ids['VAS-P13'], unitCode: 'UN', quantity: '1' }],
      payments: [{ method: 'CASH', amount: '280' }],
    });
    expect(r.status).toBe(201);
    expect(await p13()).toMatchObject({ empty: '10', full: '29', withCustomers: '0' });
    // 2 cheios, 1 completo: só 1 vazio esperado; sem devolver nenhum e sem cliente → exige cliente
    const r2 = await sell({
      containerReturns: [{ containerTypeId: types.P13, quantity: '0' }],
      items: [{ productId: ids['GAS-P13'], unitCode: 'UN', quantity: '2' }, { productId: ids['VAS-P13'], unitCode: 'UN', quantity: '1' }],
      payments: [{ method: 'CASH', amount: '400' }],
    });
    expect(r2.body.code).toBe('CUSTOMER_REQUIRED');
  });

  it('vazios: devolução ao distribuidor, compra e contagem', async () => {
    const url = `/containers/types/${types.P13}/stock`;
    expect((await api.post(url, { kind: 'SUPPLIER_RETURN', quantity: '50' })).body.code).toBe('CONTAINER_STOCK');
    expect((await api.post(url, { kind: 'SUPPLIER_RETURN', quantity: '4' })).body.empty).toBe('6');
    expect((await api.post(url, { kind: 'PURCHASE', quantity: '2' })).body.empty).toBe('8');
    expect((await api.post(url, { kind: 'COUNT', quantity: '7' })).body.empty).toBe('7');
    expect((await api.get(url)).body[0]).toMatchObject({ kind: 'ADJUST', quantity: '-1' });
    // Produto cheio não pode ser também a venda do vasilhame
    expect((await api.put(`/containers/products/${ids['GAS-P13']}/sale`, { containerTypeId: types.P13 })).body.code).toBe('INVALID_LINK');
  });

  it('outra empresa não vê os vazios desta', async () => {
    const other = await registerCompany();
    expect((await other.api.get('/containers/stock')).body).toEqual([]);
    expect((await other.api.post(`/containers/types/${types.P13}/stock`, { kind: 'PURCHASE', quantity: '1' })).status).toBe(404);
  });

  const glpInput = (fiscalData: any, extra: any = {}) => ({
    type: 'NFCE' as const, rules: { naturezaOperacao: 'Venda', cfopNfce: '5102', icmsOrigem: '0', icmsSituacaoTributaria: '102' }, company: { document: '11222333000181', state: 'DF' },
    sale: { total: '120', deliveryFee: '0', items: [{ productId: 'p', description: 'Gás P13', unitCode: 'UN', quantity: '2', unitPrice: '60', discount: '0', total: '120' }], payments: [{ methodCode: '01', amount: '120', status: 'CONFIRMED' }] },
    products: new Map([['p', { ncm: '27111910', cest: null, fiscalData }]]), ...extra,
  });

  it('nota de gás: sem dados da ANP ou sem valor de partida não emite', () => {
    expect(() => buildFocusPayload(glpInput(null))).toThrow(/Dados da ANP/);
    expect(() => buildFocusPayload(glpInput({ anp: { codigo: '210203001', descricao: 'GLP', percentualGlp: '100' } }))).toThrow(/Valor de partida/);
    expect(() => buildFocusPayload(glpInput({ anp: { codigo: '210203001', descricao: 'GLP', percentualGlp: '90', valorPartida: '5' } }))).toThrow(/somar 100%/);
  });

  it('nota de gás: grupo de combustível, kg como unidade tributável e CFOP/CST do produto', () => {
    const pl: any = buildFocusPayload(glpInput({
      cfopNfce: '5656', icmsSituacaoTributaria: '500',
      anp: { codigo: '210203001', descricao: 'GLP', percentualGlp: '100', percentualGasNaturalNacional: '0', percentualGasNaturalImportado: '0', valorPartida: '4.50', kgPorUnidade: '13' },
    }));
    expect(pl.items[0]).toMatchObject({
      cfop: '5656', icms_situacao_tributaria: '500',
      unidade_comercial: 'UN', quantidade_comercial: '2.0000', valor_unitario_comercial: '60.0000',
      unidade_tributavel: 'KG', quantidade_tributavel: '26.0000', valor_unitario_tributavel: '4.6153846154',
      combustivel_codigo_anp: '210203001', combustivel_descricao_anp: 'GLP', combustivel_sigla_uf: 'DF',
      combustivel_percentual_glp: '100.0000', combustivel_percentual_gas_natural_nacional: '0.0000', combustivel_valor_partida: '4.50',
    });
    // Produto comum continua com a parametrização geral
    const water: any = buildFocusPayload(glpInput(null, { products: new Map([['p', { ncm: '22011000', cest: null }]]) }));
    expect(water.items[0]).toMatchObject({ cfop: '5102', icms_situacao_tributaria: '102', unidade_tributavel: 'UN' });
    expect(water.items[0].combustivel_codigo_anp).toBeUndefined();
  });

  it('produto guarda os dados fiscais do gás', async () => {
    const fd = { cfopNfce: '5656', anp: { codigo: '210203001', descricao: 'GLP', percentualGlp: '100', valorPartida: '4.5', kgPorUnidade: '13' } };
    let r = await api.patch(`/products/${ids['GAS-P13']}`, { fiscalData: fd });
    expect(r.status).toBe(200);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: ids['GAS-P13'] } })).fiscalData).toMatchObject(fd);
    r = await api.patch(`/products/${ids['GAS-P13']}`, { fiscalData: { anp: { codigo: '123', descricao: 'GLP' } } });
    expect(r.status).toBe(400);
    r = await api.patch(`/products/${ids['GAS-P13']}`, { fiscalData: null });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: ids['GAS-P13'] } })).fiscalData).toBeNull();
  });
});
