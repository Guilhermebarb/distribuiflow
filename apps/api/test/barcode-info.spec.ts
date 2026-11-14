/**
 * Cadastro pelo código de barras: código inválido, já cadastrado, Open Food Facts (sem token), Cosmos (com token
 * da plataforma), memória que evita consultar de novo, foto só das bases conhecidas e token só pelo admin.
 */
import { BarcodeInfoService, isValidGtin } from '../src/modules/catalog/barcode-info';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, login, registerCompany, setupStore, startApp, uid } from './helpers';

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
});
