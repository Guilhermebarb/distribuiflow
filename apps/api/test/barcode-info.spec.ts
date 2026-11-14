/**
 * Cadastro pelo código de barras: código inválido, já cadastrado, Open Food Facts (sem token), Cosmos (com token
 * da plataforma), memória que evita consultar de novo, foto só das bases conhecidas e token só pelo admin.
 */
import { BarcodeInfoService, isValidGtin } from '../src/modules/catalog/barcode-info';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, fakeCnpj, login, registerCompany, setupStore, startApp, uid } from './helpers';

const gtin = (prefix12: string) => {
  const d = prefix12.split('').map(Number);
  const sum = [...d].reverse().reduce((a, n, i) => a + n * (i % 2 === 0 ? 3 : 1), 0);
  return prefix12 + ((10 - (sum % 10)) % 10);
};

describe('Cadastro pelo código de barras', () => {
  let prisma: PrismaService;
  let api: Api;
  let admin: Api;
  const original = BarcodeInfoService.fetchImpl;
  const calls: string[] = [];
  const base = `78${String(Date.now()).slice(-9)}`; // códigos únicos por execução (a memória é da plataforma)
  const OFF = gtin(`${base}1`);
  const COSMOS = gtin(`${base}2`);
  const NONE = gtin(`${base}3`);
  const FARDO = gtin(`${base}4`);
  const LEARN = gtin(`${base}5`);
  const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    await prisma.platformSetting.deleteMany({ where: { key: 'cosmos' } });
    const r = await registerCompany();
    api = r.api;
    const a = await registerCompany();
    await prisma.user.update({ where: { email: a.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(a.email, a.password)).body.token);
    await enableMfa(admin);
    BarcodeInfoService.fetchImpl = (async (url: any, init: any) => {
      const u = new URL(String(url));
      calls.push(`${u.hostname}${u.pathname}`);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (u.hostname === 'api.cosmos.bluesoft.com.br') {
        if (init.headers['X-Cosmos-Token'] !== 'token-cosmos-valido') return json({ message: 'unauthorized' }, 401);
        const code = u.pathname.split('/').pop();
        if (code === COSMOS) {
          return json({
            description: 'CERVEJA PILSEN LATA 350ML', gtin: Number(COSMOS), thumbnail: `https://cdn-cosmos.bluesoft.com.br/products/${COSMOS}`,
            brand: { name: 'MARCA TESTE' }, ncm: { code: '22030000' }, cest: { code: '0302100' },
            gtins: [{ gtin: Number(COSMOS), commercial_unit: { type_packaging: 'Unidade', quantity_packaging: 1 } }, { gtin: Number(FARDO), commercial_unit: { type_packaging: 'Fardo', quantity_packaging: 12 } }],
          });
        }
        return json({ message: 'not found' }, 404);
      }
      if (u.hostname === 'world.openfoodfacts.org') {
        if (u.pathname.includes(OFF)) return json({ status: 1, product: { product_name: 'Água mineral sem gás', brands: 'Fonte X,Outra', quantity: '500 ml', image_front_url: 'https://images.openfoodfacts.org/images/products/agua.png' } });
        return json({ status: 0, status_verbose: 'product not found' }, 404);
      }
      if (u.hostname === 'cdn-cosmos.bluesoft.com.br') return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
      if (u.hostname === 'images.openfoodfacts.org') return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
      throw new Error(`inesperado: ${url}`);
    }) as any;
  });
  afterAll(async () => {
    BarcodeInfoService.fetchImpl = original;
    await prisma.platformSetting.deleteMany({ where: { key: 'cosmos' } });
    await app.close();
  });

  it('valida o dígito verificador', () => {
    expect(isValidGtin('7891910000197')).toBe(true);
    expect(isValidGtin('7891910000198')).toBe(false);
    expect(isValidGtin('123')).toBe(false);
  });

  it('código já cadastrado aponta o produto; inválido avisa', async () => {
    const { productId } = await setupStore(api);
    const code = (await prisma.productBarcode.findFirstOrThrow({ where: { productId } })).code;
    const r = (await api.get(`/products/barcode-info?code=${code}`)).body;
    expect(r.existing.id).toBe(productId);
    expect((await api.get('/products/barcode-info?code=7891910000198')).body.code).toBe('INVALID_GTIN');
  });

  it('sem token da Cosmos usa a base gratuita e guarda na memória', async () => {
    const r = (await api.get(`/products/barcode-info?code=${OFF}`)).body;
    expect(r.info).toMatchObject({ description: 'Água mineral sem gás 500 ml', brand: 'Fonte X', ncm: null, source: 'Open Food Facts' });
    const before = calls.length;
    expect((await api.get(`/products/barcode-info?code=${OFF}`)).body.info.description).toBe('Água mineral sem gás 500 ml');
    expect(calls.length).toBe(before); // veio da memória
    expect((await api.get(`/products/barcode-info?code=${NONE}`)).body.info).toBeNull();
    // Foto: redirecionamento para endereço fora das bases é recusado.
    expect((await api.get(`/products/barcode-info/image?code=${OFF}`)).body.data).toBeNull();
  });

  it('só o admin da plataforma configura o token; com ele vem NCM, CEST, embalagens e foto', async () => {
    expect((await api.put('/platform/settings/cosmos', { token: 'token-cosmos-valido' })).status).toBe(403);
    expect((await admin.put('/platform/settings/cosmos', { token: 'token-cosmos-errado' })).body.code).toBe('COSMOS_UNAUTHORIZED');
    expect((await admin.put('/platform/settings/cosmos', { token: 'token-cosmos-valido' })).body).toMatchObject({ configured: true });
    const row = await prisma.platformSetting.findUniqueOrThrow({ where: { key: 'cosmos' } });
    expect(JSON.stringify(row.value)).not.toContain('token-cosmos-valido');

    const r = (await api.get(`/products/barcode-info?code=${COSMOS}`)).body;
    expect(r.info).toMatchObject({ description: 'CERVEJA PILSEN LATA 350ML', brand: 'MARCA TESTE', ncm: '22030000', cest: '0302100', source: 'Cosmos' });
    expect(r.info.packages).toEqual([{ gtin: FARDO, type: 'Fardo', quantity: 12 }]);
    const img = (await api.get(`/products/barcode-info/image?code=${COSMOS}`)).body.data;
    expect(img).toMatch(/^data:image\/png;base64,/);
    // O "não achado" de antes é tentado de novo na Cosmos (agora configurada).
    const before = calls.filter((c) => c.startsWith('api.cosmos')).length;
    await api.get(`/products/barcode-info?code=${NONE}`);
    expect(calls.filter((c) => c.startsWith('api.cosmos')).length).toBe(before + 1);
    expect((await admin.get('/platform/settings/cosmos')).body).toMatchObject({ configured: true });
  });

  it('o cadastro com os dados sugeridos funciona', async () => {
    const r = (await api.get(`/products/barcode-info?code=${COSMOS}`)).body.info;
    const p = await api.post('/products', { sku: `CV-${uid()}`, description: r.description, brand: r.brand, ncm: r.ncm, cest: r.cest, baseUnit: 'UN', costPrice: '3', salePrice: '5', barcodes: [COSMOS], units: [{ code: 'FD', name: 'Fardo', factor: '12', barcode: FARDO }] });
    expect(p.status).toBe(201);
    expect((await api.get(`/products/barcode-info?code=${FARDO}`)).body.existing.id).toBe(p.body.id);
  });

  it('sem NCM na base: sugere pelo tipo de bebida', async () => {
    const r = (await api.get(`/products/barcode-info?code=${OFF}`)).body.info;
    expect(r.ncm).toBeNull();
    expect(r.ncmSuggestion).toEqual({ ncm: '22011000', label: 'água mineral' });
  });

  it('aprende NCM e CEST com as notas de fornecedor (código novo e completando a base gratuita) e não perde na renovação', async () => {
    const cnpj = fakeCnpj();
    const c = await registerCompany(undefined, cnpj, 'pro');
    const item = (n: number, ean: string, desc: string, ncm: string, cest: string) =>
      `<det nItem="${n}"><prod><cProd>P${n}</cProd><cEAN>${ean}</cEAN><xProd>${desc}</xProd><NCM>${ncm}</NCM><CEST>${cest}</CEST><uCom>UN</uCom><qCom>1.0000</qCom><vUnCom>5.00</vUnCom><vProd>5.00</vProd></prod></det>`;
    const key = `${'35'.repeat(22)}`.slice(0, 44 - 6) + String(Date.now()).slice(-6);
    const xml = `<?xml version="1.0"?><nfeProc versao="4.00"><NFe><infNFe Id="NFe${key}"><ide><nNF>77</nNF><serie>1</serie><dhEmi>2026-11-14T10:00:00-03:00</dhEmi></ide>`
      + `<emit><CNPJ>${fakeCnpj()}</CNPJ><xNome>Fornecedor de Bebidas Ltda</xNome></emit><dest><CNPJ>${cnpj}</CNPJ></dest>`
      + item(1, LEARN, 'CERVEJA PILSEN LT 350ML', '22030000', '0302100') + item(2, OFF, 'AGUA MIN S/GAS 500ML', '22011000', '0300600') + item(3, 'SEM GTIN', 'GELO 5KG', '22019000', '')
      + `<total><ICMSTot><vNF>15.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
    expect((await c.api.post('/purchases/nfe-import', { xml })).status).toBe(201);

    // Código que nenhuma base conhecia: passa a vir da nota (com NCM e CEST)
    const learned = (await api.get(`/products/barcode-info?code=${LEARN}`)).body.info;
    expect(learned).toMatchObject({ description: 'CERVEJA PILSEN LT 350ML', ncm: '22030000', cest: '0302100', source: 'NF-e de fornecedor', ncmSuggestion: null });
    // Código da base gratuita (sem NCM): mantém nome e foto, ganha o NCM da nota
    const off = (await api.get(`/products/barcode-info?code=${OFF}`)).body.info;
    expect(off).toMatchObject({ description: 'Água mineral sem gás 500 ml', ncm: '22011000', cest: '0300600', source: 'Open Food Facts', ncmSuggestion: null });
    // Só código de barras, descrição, NCM e CEST: nada do fornecedor, preço ou empresa
    const row = await app.get(PrismaService).barcodeCatalog.findUniqueOrThrow({ where: { gtin: LEARN } });
    // Só estes campos (nada de fornecedor, preço, número da nota ou empresa).
    expect(Object.keys(row.data as object).sort()).toEqual(['brand', 'cest', 'description', 'gtin', 'imageUrl', 'ncm', 'packages', 'source']);
    expect(JSON.stringify(row.data)).not.toContain('Fornecedor de Bebidas');
    // Renovação depois de 90 dias (as bases externas não conhecem o código): o NCM aprendido continua
    await app.get(PrismaService).barcodeCatalog.update({ where: { gtin: LEARN }, data: { fetchedAt: new Date(Date.now() - 100 * 86400_000) } });
    expect((await api.get(`/products/barcode-info?code=${LEARN}`)).body.info).toMatchObject({ ncm: '22030000', source: 'NF-e de fornecedor' });
  });
});
