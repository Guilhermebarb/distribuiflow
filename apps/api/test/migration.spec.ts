/**
 * Migração de outro sistema: "qual coluna é qual", estoque inicial, fornecedores, fiado, contas a pagar e cascos.
 * Conferência (dryRun) não grava; linhas com problema voltam com o motivo e não impedem as outras.
 */
import { parseSheetDate } from '../src/modules/tenancy/migration';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, registerCompany, startApp, uid } from './helpers';

describe('Migração de outro sistema', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    api = r.api; tenantId = r.tenantId;
  });
  afterAll(async () => { await app.close(); });

  it('lê datas de planilha em vários formatos', () => {
    expect(parseSheetDate('05/12/2026')!.toISOString().slice(0, 10)).toBe('2026-12-05');
    expect(parseSheetDate('2026-12-05')!.toISOString().slice(0, 10)).toBe('2026-12-05');
    expect(parseSheetDate('46361')!.toISOString().slice(0, 10)).toBe('2026-12-05');
    expect(parseSheetDate('31/02/2026')).toBeNull();
    expect(parseSheetDate('')).toBeNull();
  });

  it('prévia mostra as colunas; produtos e clientes entram com "qual coluna é qual"', async () => {
    const prods = 'Código;Produto;Preço Venda;Custo\nCERV-1;Cerveja lata 350ml;4,99;2,60\nREFRI-2;Refrigerante 2L;8,99;4,80\n';
    const pv = (await api.post('/migration/preview', { file: b64(prods), fileName: 'p.csv' })).body;
    expect(pv).toMatchObject({ headers: ['codigo', 'produto', 'preco_venda', 'custo'], total: 2 });
    const imp = await api.post('/products/import', { file: b64(prods), fileName: 'p.csv', mapping: { sku: 'codigo', descricao: 'produto', preco: 'preco_venda', custo: 'custo' } });
    expect(imp.status).toBe(201);
    expect(await prisma.product.count({ where: { tenantId, sku: { in: ['CERV-1', 'REFRI-2'] } } })).toBe(2);

    const custs = 'Nome Cliente;Fone;Documento\nBar do Zé;(61) 98888-1111;\nMercearia Boa;61977772222;11222333000181\n';
    const ci = await api.post('/customers/import', { file: b64(custs), fileName: 'c.csv', mapping: { nome: 'nome_cliente', telefone: 'fone', cpf_cnpj: 'documento' } });
    expect([200, 201]).toContain(ci.status);
    expect(await prisma.customer.count({ where: { tenantId, name: { in: ['Bar do Zé', 'Mercearia Boa'] } } })).toBe(2);
  });

  it('estoque inicial: conferência não grava; importação deixa o saldo igual ao da planilha', async () => {
    const csv = 'sku;quantidade\nCERV-1;120\nREFRI-2;30\nNAO-EXISTE;5\n';
    let r = (await api.post('/migration/stock', { csv, dryRun: true })).body;
    expect(r).toMatchObject({ dryRun: true, total: 3, ok: 2, errors: 1 });
    expect(r.results[2].message).toContain('produto não encontrado');
    const cerv = await prisma.product.findUniqueOrThrow({ where: { tenantId_sku: { tenantId, sku: 'CERV-1' } } });
    expect(await prisma.stockBalance.count({ where: { tenantId, productId: cerv.id } })).toBe(0);
    r = (await api.post('/migration/stock', { csv })).body;
    expect(r.ok).toBe(2);
    const bal = await prisma.stockBalance.findFirstOrThrow({ where: { tenantId, productId: cerv.id } });
    expect(bal.quantity.toString()).toBe('120');
    // Rodar de novo com outro número ajusta para o novo valor (não soma)
    await api.post('/migration/stock', { csv: 'sku;quantidade\nCERV-1;100\n' });
    expect((await prisma.stockBalance.findFirstOrThrow({ where: { tenantId, productId: cerv.id } })).quantity.toString()).toBe('100');
  });

  it('fornecedores, fiado e contas a pagar', async () => {
    const sup = (await api.post('/migration/suppliers', { csv: `nome;cpf_cnpj;telefone\nDistribuidora Ambev Teste ${uid()};11444777000161;61 3333-4444\nFornecedor Ruim;123;\n` })).body;
    expect(sup).toMatchObject({ ok: 1, errors: 1 });

    const rec = (await api.post('/migration/receivables', { csv: 'Cliente;Telefone;Valor Devido;Vence\nBar do Zé;;150,50;10/12/2026\n;61977772222;80;\nFulano Inexistente;;10;01/12/2026\n', mapping: { cliente: 'cliente', valor: 'valor_devido', vencimento: 'vence' } })).body;
    expect(rec).toMatchObject({ ok: 2, errors: 1 });
    expect(rec.results[2].message).toContain('cliente não encontrado');
    const titles = await prisma.accountReceivable.findMany({ where: { tenantId }, orderBy: { amount: 'desc' } });
    expect(titles.map((t) => t.amount.toString())).toEqual(['150.5', '80']);
    expect(titles[0].dueDate.toISOString().slice(0, 10)).toBe('2026-12-10');

    const pay = (await api.post('/migration/payables', { csv: 'fornecedor;cpf_cnpj;valor;vencimento;descricao\n;11444777000161;1200;15/12/2026;Boleto cerveja\nX;;10;sem data;\n' })).body;
    expect(pay).toMatchObject({ ok: 1, errors: 1 });
    expect((await prisma.accountPayable.findFirstOrThrow({ where: { tenantId } })).description).toBe('Boleto cerveja');
  });

  it('cascos com clientes', async () => {
    await api.post('/containers/types', { name: 'Garrafa 600ml', depositPrice: '1.50' });
    const r = (await api.post('/migration/containers', { csv: 'cliente;vasilhame;quantidade\nBar do Zé;garrafa 600ml;24\nBar do Zé;Engradado;2\n' })).body;
    expect(r).toMatchObject({ ok: 1, errors: 1 });
    const bal = (await api.get('/containers/balances')).body;
    expect(bal[0]).toMatchObject({ quantity: '24', containerType: { name: 'Garrafa 600ml' } });
  });

  it('só o dono/gerente migra; outra empresa não acha os clientes desta', async () => {
    const other = await registerCompany();
    const r = (await other.api.post('/migration/receivables', { csv: 'cliente;valor\nBar do Zé;10\n' })).body;
    expect(r.results[0].message).toContain('cliente não encontrado');
  });
});
