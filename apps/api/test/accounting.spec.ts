/**
 * Arquivos para o contador: .zip com XMLs emitidos/recebidos, planilha e LEIA-ME; envio por e-mail com link
 * de 30 dias; envio automático mensal uma vez.
 */
import JSZip from 'jszip';
import { MailService } from '../src/modules/auth/mail.service';
import { AccountingService } from '../src/modules/fiscal/accounting';
import { FocusClient } from '../src/modules/fiscal/focus';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, raw, registerCompany, setupStore, startApp, uid } from './helpers';

const binary = (res: any, cb: any) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); };
const monthNow = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date());

describe('Arquivos para o contador', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  const issuedKey = '3' + '1'.repeat(43);
  const receivedKey = '3' + '2'.repeat(43);
  const original = FocusClient.fetchImpl;
  let fetches = 0;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    FocusClient.fetchImpl = (async (url: any) => { fetches++; return String(url).includes('nota-ok') ? new Response(`<nfeProc><NFe>${issuedKey}</NFe></nfeProc>`, { status: 200 }) : new Response('nao', { status: 404 }); }) as any;
    const r = await registerCompany(undefined, undefined, 'pro');
    api = r.api; tenantId = r.tenantId;
    const { productId } = await setupStore(api, { boxes: 1 });
    const sale = await api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '3' }], payments: [{ method: 'PIX', amount: '12' }] });
    await prisma.fiscalDocument.create({ data: { tenantId, saleId: sale.body.id, type: 'NFCE', environment: 'PRODUCAO', isTest: false, status: 'AUTHORIZED', number: 15, series: 1, accessKey: issuedKey, provider: 'focusnfe', xmlUrl: 'https://api.focusnfe.com.br/arquivos/nota-ok.xml' } });
    await prisma.fiscalDocument.create({ data: { tenantId, type: 'NFE', environment: 'PRODUCAO', isTest: false, status: 'AUTHORIZED', number: 16, series: 1, accessKey: '3' + '3'.repeat(43), provider: 'focusnfe', xmlUrl: 'https://api.focusnfe.com.br/arquivos/sumiu.xml' } });
    await prisma.fiscalDocument.create({ data: { tenantId, type: 'NFCE', environment: 'HOMOLOGACAO', isTest: true, status: 'AUTHORIZED', number: 1, provider: 'focusnfe' } }); // teste: fora
    await prisma.supplierInvoiceImport.create({ data: { tenantId, accessKey: receivedKey, parsed: { number: '900', series: '1', issuedAt: new Date().toISOString(), emitter: { name: 'Cervejaria X', document: '11222333000181' }, total: '480.00' }, xml: `<nfeProc>${receivedKey}</nfeProc>` } });
  });
  afterAll(async () => { FocusClient.fetchImpl = original; await app.close(); });

  it('zip do mês: XMLs emitidos e recebidos, planilha e pendências; XML baixado fica guardado', async () => {
    const res = await api.get(`/accounting/export?month=${monthNow()}`).buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/zip');
    const zip = await JSZip.loadAsync(res.body);
    const names = Object.keys(zip.files);
    expect(names).toEqual(expect.arrayContaining([`notas-emitidas/nfce/NFCe${issuedKey}.xml`, `notas-recebidas/NFe${receivedKey}.xml`, `relatorio-${monthNow()}.xlsx`, 'LEIA-ME.txt']));
    expect(names.some((n) => n.includes('NFe3333'))).toBe(false); // XML indisponível
    const readme = await zip.file('LEIA-ME.txt')!.async('string');
    expect(readme).toContain('Vendas no mês: 1');
    expect(readme).toContain('Notas emitidas: 2 autorizada(s)');
    expect(readme).toContain('Notas recebidas: 1');
    expect(readme).toContain('PENDÊNCIAS');
    const doc = await prisma.fiscalDocument.findFirst({ where: { tenantId, accessKey: issuedKey } });
    expect(doc?.xmlContent).toContain(issuedKey);
    const before = fetches;
    await api.get(`/accounting/export?month=${monthNow()}`).buffer(true).parse(binary);
    expect(fetches - before).toBe(1); // só o que ainda falta é baixado de novo
    expect((await api.get('/accounting/export?month=2026-13')).body.code).toBe('INVALID_MONTH');
  });

  it('envio ao contador com link de 30 dias; link inválido não baixa; outra empresa não vê', async () => {
    expect((await api.post('/accounting/send', { month: monthNow() })).body.code).toBe('ACCOUNTANT_EMAIL');
    const email = `contador-${uid()}@teste.local`;
    expect((await api.put('/accounting/settings', { email, autoDay: null })).body).toMatchObject({ email });
    const sent = await api.post('/accounting/send', { month: monthNow() });
    expect(sent.body).toMatchObject({ sentTo: email, issued: 2, received: 1, pending: 1 });
    const mail = app.get(MailService).outbox.filter((m) => m.to === email).pop()!;
    expect(mail.subject).toContain('Arquivos de');
    const link = mail.body.match(/\/api\/accounting\/download\/([\w-]+)/)!;
    const dl = await raw().get(`/api/accounting/download/${link[1]}`).buffer(true).parse(binary);
    expect(dl.status).toBe(200);
    expect(Object.keys((await JSZip.loadAsync(dl.body)).files)).toContain('LEIA-ME.txt');
    expect((await raw().get('/api/accounting/download/token-falso')).status).toBe(404);
    const other = await registerCompany();
    expect((await other.api.get('/accounting/settings')).body.history).toEqual([]);
  });

  it('envio automático no dia escolhido manda o mês anterior uma vez só', async () => {
    const email = `auto-${uid()}@teste.local`;
    await api.put('/accounting/settings', { email, autoDay: 1 });
    const svc = app.get(AccountingService);
    await svc.runDue();
    await svc.runDue();
    expect(app.get(MailService).outbox.filter((m) => m.to === email)).toHaveLength(1);
    expect((await api.get('/accounting/settings')).body.lastSentMonth).toMatch(/^\d{4}-\d{2}$/);
    expect((await api.put('/accounting/settings', { email: null, autoDay: 5 })).body.code).toBe('ACCOUNTANT_EMAIL');
  });
});
