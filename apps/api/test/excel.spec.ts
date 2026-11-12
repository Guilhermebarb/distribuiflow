/**
 * Planilhas Excel: exportação (produtos, clientes, relatórios), modelos e importação .xlsx/.csv.
 */
import ExcelJS from 'exceljs';
import request from 'supertest';
import { parseXlsx, toXlsx } from '../src/common/xlsx';
import { Api, app, fakeCnpj, registerCompany, setupStore, startApp } from './helpers';

/** Baixa um arquivo binário autenticado. */
async function download(api: Api, path: string) {
  const res = await request(app.getHttpServer()).get(`/api${path}`).set('Authorization', `Bearer ${(api as any).token}`).set('x-client', 'api')
    .buffer(true).parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); });
  return res;
}
const b64 = (buf: Buffer) => buf.toString('base64');

describe('Planilhas Excel', () => {
  let api: Api;
  beforeAll(async () => {
    await startApp();
    api = (await registerCompany(undefined, undefined, 'pro')).api;
    await setupStore(api);
  });
  afterAll(async () => { await app.close(); });

  it('exporta produtos em .xlsx com valores numéricos e reimporta a mesma planilha', async () => {
    const res = await download(api, '/products/export?format=xlsx');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const rows = await parseXlsx(res.body);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ unidade: 'UN' });
    expect(Number(rows[0].preco)).toBe(4);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    expect(wb.worksheets[0].getCell('G2').value).toBe(4); // célula numérica, não texto

    // Reimportar a exportação atualiza (não duplica)
    const imp = await api.post('/products/import', { file: b64(res.body), fileName: 'produtos.xlsx' });
    expect(imp.status).toBe(201);
    expect(imp.body.results.every((r: any) => r.status === 'updated')).toBe(true);
  });

  it('importa produtos de .xlsx com números brasileiros e americanos; aponta erros por linha', async () => {
    const buf = await toXlsx('Produtos', [
      { sku: 'XL-1', descricao: 'Água 1,5 L', unidade: 'FD', custo: '1.234,50', preco: 1500.75, ncm: '22011000' },
      { sku: 'XL-2', descricao: 'Copo 200 ml', unidade: 'PCT', custo: '3.5', preco: '6,90' },
      { sku: '', descricao: 'Sem SKU' },
      { sku: 'XL-4', descricao: 'NCM ruim', ncm: '123' },
    ], ['sku', 'descricao', 'unidade', 'custo', 'preco', 'ncm'].map((k) => ({ key: k, label: k === 'descricao' ? 'Descrição' : k })));
    const imp = await api.post('/products/import', { file: b64(buf), fileName: 'novos.xlsx' });
    const by = (l: number) => imp.body.results.find((r: any) => r.line === l);
    expect(by(2)).toMatchObject({ status: 'created', sku: 'XL-1' });
    expect(by(3)).toMatchObject({ status: 'created' });
    expect(by(4)).toMatchObject({ status: 'error' });
    expect(by(5).message).toContain('NCM');
    const list = (await api.get('/products?q=XL-')).body.items;
    const agua = list.find((p: any) => p.sku === 'XL-1');
    expect(agua).toMatchObject({ costPrice: '1234.5', salePrice: '1500.75', baseUnit: 'FD' });
    expect(list.find((p: any) => p.sku === 'XL-2')).toMatchObject({ costPrice: '3.5', salePrice: '6.9' });
  });

  it('clientes: modelo, importação com validação de CPF/CNPJ, atualização pelo documento e exportação', async () => {
    const tpl = await download(api, '/customers/import-template?format=xlsx');
    expect((await parseXlsx(tpl.body))[0]).toMatchObject({ nome: 'Mercado Bom Preço Ltda', uf: 'MG' });

    const cnpj = fakeCnpj();
    const buf = await toXlsx('Clientes', [
      { nome: 'Padaria Estrela', cpf_cnpj: cnpj, telefone: '(31) 3333-4444', cidade: 'BH', uf: 'mg', limite_credito: '2.000,00', prazo_dias: 28 },
      { nome: 'Cliente CPF', cpf_cnpj: '529.982.247-25', email: 'cliente@exemplo.com' },
      { nome: 'Documento inválido', cpf_cnpj: '11111111111' },
      { nome: 'X' },
    ], ['nome', 'cpf_cnpj', 'telefone', 'email', 'cidade', 'uf', 'limite_credito', 'prazo_dias'].map((k) => ({ key: k, label: k })));
    const imp = await api.post('/customers/import', { file: b64(buf) });
    const st = imp.body.results.map((r: any) => r.status);
    expect(st).toEqual(['created', 'created', 'error', 'error']);
    expect(imp.body.results[2].message).toContain('CPF/CNPJ inválido');

    // Mesmo CNPJ de novo: atualiza
    const again = await api.post('/customers/import', { file: b64(await toXlsx('C', [{ nome: 'Padaria Estrela Ltda', cpf_cnpj: cnpj }], [{ key: 'nome', label: 'nome' }, { key: 'cpf_cnpj', label: 'cpf_cnpj' }])) });
    expect(again.body.results[0].status).toBe('updated');
    const c = (await api.get(`/customers?q=Padaria`)).body.items[0];
    expect(c).toMatchObject({ name: 'Padaria Estrela Ltda', state: 'MG', type: 'PJ' });

    const ex = await download(api, '/customers/export?format=xlsx');
    expect((await parseXlsx(ex.body)).some((r) => r.nome === 'Padaria Estrela Ltda')).toBe(true);
  });

  it('relatório em .xlsx com título do período; CSV continua funcionando', async () => {
    const x = await download(api, '/reports/stock-current?format=xlsx');
    expect(x.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    expect(String(wb.worksheets[0].getCell('A1').value)).toContain('—');
    const csv = await api.get('/reports/stock-current?format=csv');
    expect(csv.headers['content-type']).toContain('text/csv');
  });

  it('rejeita arquivo que não é planilha e protege contra fórmulas', async () => {
    const bad = await api.post('/products/import', { file: Buffer.from('PK\u0003\u0004lixo').toString('base64') });
    expect(bad.body.code).toBe('INVALID_FILE');
    const buf = await toXlsx('T', [{ a: '=HYPERLINK("http://mal")' }], [{ key: 'a', label: 'a' }]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets[0].getCell('A2').value).toBe(`'=HYPERLINK("http://mal")`);
  });
});
