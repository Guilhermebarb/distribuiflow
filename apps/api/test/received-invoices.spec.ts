/**
 * Notas de compra automáticas: busca na Focus (resumos por versão), ciência automática, XML completo importado,
 * entrada em um clique (fornecedor novo, pedido, estoque, parcelas das duplicatas), confirmação na SEFAZ,
 * vínculo aprendido para a próxima nota, ações (não realizada / ignorar) e isolamento entre empresas.
 */
import { encryptSecret } from '../src/modules/auth/totp';
import { FocusClient } from '../src/modules/fiscal/focus';
import { ReceivedInvoicesService } from '../src/modules/purchases/received-invoices';
import { PrismaService, tenantContext } from '../src/prisma/prisma.service';
import { Api, app, fakeCnpj, registerCompany, setupStore, startApp, uid } from './helpers';

const key = (d: string) => (d.repeat(44)).slice(0, 44);
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

describe('Notas de compra automáticas (SEFAZ via Focus)', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let productId: string;
  let ean: string;
  const cnpj = fakeCnpj();
  const supplierCnpj = fakeCnpj();
  const A = key('41');
  const B = key('52');
  const original = FocusClient.fetchImpl;
  let completeA = false;
  const manifests: { chave: string; tipo: string }[] = [];

  const xmlA = (chave: string, itens: string) => `<?xml version="1.0"?><nfeProc versao="4.00"><NFe><infNFe Id="NFe${chave}"><ide><nNF>1234</nNF><serie>1</serie><dhEmi>2026-11-14T10:00:00-03:00</dhEmi></ide>`
    + `<emit><CNPJ>${supplierCnpj}</CNPJ><xNome>Distribuidora de Bebidas Exemplo Ltda</xNome></emit><dest><CNPJ>${cnpj}</CNPJ></dest>${itens}`
    + `<total><ICMSTot><vNF>222.00</vNF></ICMSTot></total><cobr><dup><nDup>001</nDup><dVenc>${day(15)}</dVenc><vDup>111.00</vDup></dup><dup><nDup>002</nDup><dVenc>${day(45)}</dVenc><vDup>111.00</vDup></dup></cobr></infNFe></NFe></nfeProc>`;
  const itensA = () => `<det nItem="1"><prod><cProd>CV350</cProd><cEAN>${ean}</cEAN><xProd>REFRI LATA 350 CX24</xProd><NCM>22021000</NCM><uCom>CX</uCom><qCom>2.0000</qCom><vUnCom>96.0000000000</vUnCom><vProd>192.00</vProd></prod></det>`
    + `<det nItem="2"><prod><cProd>GEL5</cProd><cEAN>SEM GTIN</cEAN><xProd>GELO 5KG</xProd><NCM>22019000</NCM><uCom>UN</uCom><qCom>3.0000</qCom><vUnCom>10.0000000000</vUnCom><vProd>30.00</vProd></prod></det>`;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany(`Depósito ${uid()}`, cnpj, 'pro');
    api = r.api; tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 10 })); // 240 UN; CX = 24
    ean = (await prisma.productBarcode.findFirstOrThrow({ where: { tenantId, productId } })).code;
    await prisma.tenantIntegration.create({ data: { tenantId, provider: 'focusnfe', environment: 'SANDBOX', apiKeyEnc: encryptSecret('token-focus-teste'), webhookId: `wh-${uid()}` } });
    FocusClient.fetchImpl = (async (url: any, init: any) => {
      const u = new URL(String(url));
      const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });
      if (u.pathname.endsWith('/nfes_recebidas') && init?.method === 'GET') {
        if (u.searchParams.get('cnpj') !== cnpj) return new Response(JSON.stringify({ codigo: 'permissao_negada' }), { status: 403 });
        const since = Number(u.searchParams.get('versao') ?? 0);
        const all = [
          { chave_nfe: A, nome_emitente: 'Distribuidora de Bebidas Exemplo Ltda', documento_emitente: supplierCnpj, valor_total: '222.00', data_emissao: '2026-11-14T10:00:00-03:00', situacao: 'autorizada', manifestacao_destinatario: completeA ? 'ciencia' : 'nulo', nfe_completa: completeA, versao: completeA ? 9 : 5 },
          { chave_nfe: B, nome_emitente: 'Outro Fornecedor', documento_emitente: fakeCnpj(), valor_total: '50.00', data_emissao: '2026-11-13T09:00:00-03:00', situacao: 'cancelada', manifestacao_destinatario: 'nulo', nfe_completa: false, versao: 6 },
        ].filter((n) => n.versao > since);
        return json(all, { 'X-Max-Version': String(Math.max(since, ...all.map((n) => n.versao))) });
      }
      const m = u.pathname.match(/nfes_recebidas\/(\d{44})\/manifesto$/);
      if (m) {
        const body = JSON.parse(init.body);
        manifests.push({ chave: m[1], tipo: body.tipo });
        return json({ status: 'evento_registrado', status_sefaz: '135', mensagem_sefaz: 'Evento registrado e vinculado a NF-e' });
      }
      const x = u.pathname.match(/nfes_recebidas\/(\d{44})\.xml$/);
      if (x && x[1] === A && completeA) return new Response(xmlA(A, itensA()), { status: 200, headers: { 'content-type': 'application/xml' } });
      return new Response(JSON.stringify({ codigo: 'nao_encontrada' }), { status: 404 });
    }) as any;
  });
  afterAll(async () => { FocusClient.fetchImpl = original; await app.close(); });

  it('busca as notas novas, dá ciência sozinho e, com o XML completo, deixa pronta para a entrada', async () => {
    const s1 = await api.post('/purchase-inbox/sync', {});
    expect(s1.status).toBe(200);
    const a1 = s1.body.invoices.find((n: any) => n.accessKey === A);
    expect(a1).toMatchObject({ status: 'NEW', manifestacao: 'ciencia', emitterName: 'Distribuidora de Bebidas Exemplo Ltda', total: '222' });
    expect(s1.body.invoices.find((n: any) => n.accessKey === B)).toMatchObject({ situacao: 'cancelada' });
    expect(manifests).toEqual([{ chave: A, tipo: 'ciencia' }]); // a cancelada não recebe ciência
    expect((await api.post('/purchase-inbox/sync', {})).body.code).toBe('INBOX_TOO_SOON');
    // A SEFAZ libera o XML completo; a próxima rodada da rotina importa.
    completeA = true;
    await tenantContext.run({ tenantId }, () => app.get(ReceivedInvoicesService).sync(tenantId));
    const ov = (await api.get('/purchase-inbox')).body;
    expect(ov.invoices.find((n: any) => n.accessKey === A).status).toBe('READY');
    expect(ov.lastError).toBeNull();
    const nf = (await api.get(`/purchases/nfe-imports/${A}`)).body;
    expect(nf).toMatchObject({ number: '1234', unmatched: 1, supplierId: null });
    expect(nf.installments).toHaveLength(2);
    expect(nf.items[0].match).toMatchObject({ productId, by: 'EAN', unitCode: 'CX' });
    expect(nf.items[1].match).toBeNull();
  });

  it('entrada em um clique: fornecedor novo, pedido, estoque, parcelas e confirmação na SEFAZ', async () => {
    expect((await api.post(`/purchases/nfe-imports/${A}/entry`, { items: [{ index: 0, productId, unitCode: 'CX' }] })).body.code).toBe('NFE_ITEM_UNMAPPED');
    const gelo = (await api.post('/products', { sku: `GELO-${uid()}`, description: 'Gelo 5kg', baseUnit: 'UN', costPrice: '8.00', salePrice: '14.00', ncm: '22019000' })).body.id;
    const before = Number((await prisma.stockBalance.findFirstOrThrow({ where: { tenantId, productId } })).quantity);
    const e = await api.post(`/purchases/nfe-imports/${A}/entry`, { items: [{ index: 0, productId, unitCode: 'CX' }, { index: 1, productId: gelo, unitCode: 'UN' }] });
    expect(e.status).toBe(201);
    const after = Number((await prisma.stockBalance.findFirstOrThrow({ where: { tenantId, productId } })).quantity);
    expect(after - before).toBe(48);
    expect(Number((await prisma.stockBalance.findFirstOrThrow({ where: { tenantId, productId: gelo } })).quantity)).toBe(3);
    const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: e.body.purchaseOrderId }, include: { supplier: true } });
    expect(po.status).toBe('RECEIVED');
    expect(po.supplier.document).toBe(supplierCnpj);
    const payables = await prisma.accountPayable.findMany({ where: { tenantId, supplierId: po.supplierId }, orderBy: { dueDate: 'asc' } });
    expect(payables).toHaveLength(2);
    expect(payables.reduce((a, p) => a + Number(p.amount), 0)).toBeCloseTo(222, 2);
    expect(payables[0].documentNumber).toBe('1234');
    expect(manifests).toContainEqual({ chave: A, tipo: 'confirmacao' });
    expect((await api.get('/purchase-inbox')).body.invoices.find((n: any) => n.accessKey === A)).toMatchObject({ status: 'ENTERED', manifestacao: 'confirmacao', purchaseOrderId: po.id });
    expect((await api.post(`/purchases/nfe-imports/${A}/entry`, { items: [{ index: 0, productId, unitCode: 'CX' }, { index: 1, productId: gelo, unitCode: 'UN' }] })).body.code).toBe('NFE_ALREADY_ENTERED');
    // Próxima nota do mesmo fornecedor: o gelo já vem ligado pelo vínculo aprendido.
    const xml2 = xmlA(key('63'), itensA());
    const nf2 = (await api.post('/purchases/nfe-import', { xml: xml2 })).body;
    expect(nf2.unmatched).toBe(0);
    expect(nf2.items[1].match).toMatchObject({ productId: gelo, by: 'VINCULO', unitCode: 'UN' });
  });

  it('não realizada exige motivo; ignorar tira da lista; outra empresa não vê', async () => {
    expect((await api.post(`/purchase-inbox/${B}/action`, { action: 'nao_realizada', justificativa: 'curto' })).body.code).toBe('JUSTIFICATIVA');
    const ig = (await api.post(`/purchase-inbox/${B}/action`, { action: 'ignorar' })).body;
    expect(ig.invoices.find((n: any) => n.accessKey === B).status).toBe('DISMISSED');
    const other = await registerCompany(undefined, undefined, 'pro');
    expect((await other.api.get('/purchase-inbox')).body.invoices).toEqual([]);
    expect((await other.api.get(`/purchases/nfe-imports/${A}`)).status).toBe(404);
  });
});
