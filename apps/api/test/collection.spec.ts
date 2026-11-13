/**
 * Régua de cobrança: avisos antes/no dia/depois do vencimento, sem repetir, por e-mail e WhatsApp oficial
 * (modelo aprovado fora da janela de 24 h), envio manual e bloqueio de venda a prazo para cliente em atraso.
 */
import { MailService } from '../src/modules/auth/mail.service';
import { CollectionService } from '../src/modules/finance/collection';
import { WhatsappClient } from '../src/modules/integrations/whatsapp';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, key, registerCompany, setupStore, startApp, uid, userWithRole } from './helpers';

const DAY = 86400_000;
const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

describe('Régua de cobrança', () => {
  let prisma: PrismaService;
  let api: Api;
  let tenantId: string;
  let customerId: string;
  let productId: string;
  const email = `cliente-${uid()}@teste.local`;
  const waCalls: any[] = [];
  const original = WhatsappClient.fetchImpl;
  const outbox = () => app.get(MailService).outbox.filter((m) => m.to === email);
  /** Título com vencimento a N dias de hoje (meio-dia em Brasília). */
  const title = async (days: number, description: string, amount = '100.00') => {
    const due = new Date(Date.now() + days * DAY);
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(due);
    return prisma.accountReceivable.create({ data: { tenantId, customerId, description, issueDate: new Date(), dueDate: new Date(`${ymd}T12:00:00-03:00`), groupId: uid(), amount } });
  };
  const base = { enabled: true, hour: 6, steps: [-3, 0, 1, 7], whatsapp: false, email: true, attachCharge: false, blockOverdueDays: null, whatsappTemplate: null, templateLang: 'pt_BR' };

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    WhatsappClient.fetchImpl = (async (url: any, init: any) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      waCalls.push({ url: String(url), method: init?.method ?? 'GET', body });
      if (!body) return json(200, { id: '999', display_phone_number: '+55 31 90000-0000', verified_name: 'Teste' });
      return json(200, { messages: [{ id: `wamid.C${waCalls.length}` }] });
    }) as any;
    const r = await registerCompany(undefined, undefined, 'pro');
    api = r.api; tenantId = r.tenantId;
    ({ productId } = await setupStore(api, { boxes: 2 }));
    customerId = (await api.post('/customers', { name: 'Bar do Zé Silva', email, whatsapp: '(31) 97777-6666', creditLimit: '5000' })).body.id;
  });
  afterAll(async () => { WhatsappClient.fetchImpl = original; await app.close(); });

  it('plano Essencial não liga a régua; sem canal não liga', async () => {
    const e = await registerCompany();
    expect((await e.api.put('/collection', base)).body.code).toBe('PLAN_FEATURE');
    expect((await api.put('/collection', { ...base, email: false })).body.code).toBe('COLLECTION_CHANNEL');
    expect((await api.put('/collection', { ...base, steps: [2] })).status).toBe(400);
  });

  it('avisa 3 dias antes, no dia e depois do vencimento, uma vez só, com mensagem certa', async () => {
    expect((await api.put('/collection', base)).body).toMatchObject({ enabled: true, steps: [-3, 0, 1, 7], available: true });
    await title(3, 'Venda #10 — parcela 1/2');
    await title(0, 'Venda #11');
    await title(-1, 'Venda #12');
    await title(-8, 'Venda #13'); // 8 dias de atraso: ainda dentro do passo de 7 (tolerância)
    await title(-20, 'Venda #14'); // fora da régua
    await title(10, 'Venda #15'); // longe do vencimento
    const svc = app.get(CollectionService);
    const r1 = await svc.runTenant(tenantId, (await svc.get(tenantId)) as any);
    expect(r1.sent).toBe(4);
    const mails = outbox();
    expect(mails).toHaveLength(4);
    const before = mails.find((m) => m.body.includes('Venda #10'))!;
    expect(before.subject).toContain('Lembrete de vencimento');
    expect(before.body).toContain('Olá, Bar!');
    expect(before.body).toContain('vence em 3 dia(s)');
    expect(before.body).toContain('R$ 100,00');
    expect(mails.find((m) => m.body.includes('Venda #11'))!.body).toContain('vence hoje');
    const late = mails.find((m) => m.body.includes('Venda #13'))!;
    expect(late.subject).toContain('Pagamento em aberto');
    expect(late.body).toContain('8 dia(s) de atraso');
    expect(mails.some((m) => m.body.includes('Venda #14') || m.body.includes('Venda #15'))).toBe(false);
    // Rodar de novo no mesmo dia não repete
    expect((await svc.runTenant(tenantId, (await svc.get(tenantId)) as any)).sent).toBe(0);
    expect(outbox()).toHaveLength(4);
    const notices = (await api.get('/collection/notices')).body;
    expect(notices.filter((n: any) => n.status === 'SENT')).toHaveLength(4);
    expect(notices[0]).toMatchObject({ channel: 'email', destination: email, receivable: expect.objectContaining({ customer: 'Bar do Zé Silva' }) });
  });

  it('título pago não recebe aviso', async () => {
    const t = await title(0, 'Venda #16 já paga');
    await prisma.accountReceivable.update({ where: { id: t.id }, data: { status: 'PAID', receivedAmount: '100.00' } });
    const svc = app.get(CollectionService);
    await svc.runTenant(tenantId, (await svc.get(tenantId)) as any);
    expect(outbox().some((m) => m.body.includes('Venda #16'))).toBe(false);
  });

  it('WhatsApp oficial: fora da janela usa o modelo aprovado com as 5 variáveis; sem modelo registra a falha', async () => {
    await api.put('/integrations/whatsapp', { phoneNumberId: '999000111', accessToken: 'token-valido-da-meta-0000000000', appSecret: 'segredo-do-app-meta-123456' });
    await api.put('/collection', { ...base, whatsapp: true, email: false });
    const t = await title(-3, 'Venda #17');
    const svc = app.get(CollectionService);
    await svc.runTenant(tenantId, (await svc.get(tenantId)) as any);
    const failed = (await api.get('/collection/notices')).body.find((n: any) => n.receivable?.id === t.id && n.channel === 'whatsapp');
    expect(failed).toMatchObject({ status: 'FAILED' });
    expect(failed.error).toContain('modelo');

    await api.put('/collection', { ...base, whatsapp: true, email: false, whatsappTemplate: 'cobranca_vencimento' });
    const t2 = await title(-3, 'Venda #18', '59.90');
    waCalls.length = 0;
    await svc.runTenant(tenantId, (await svc.get(tenantId)) as any);
    const sent = waCalls.find((c) => c.body?.type === 'template')!;
    expect(sent.body).toMatchObject({ to: '+5531977776666', template: { name: 'cobranca_vencimento', language: { code: 'pt_BR' } } });
    const params = sent.body.template.components[0].parameters.map((p: any) => p.text);
    expect(params).toEqual(['Bar', 'Venda #18', 'R$ 59,90', expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/), 'combine com a loja']);
    expect((await api.get('/collection/notices')).body.find((n: any) => n.receivable?.id === t2.id)).toMatchObject({ status: 'SENT', channel: 'whatsapp' });
  });

  it('envio manual pelo título', async () => {
    await api.put('/collection', { ...base, whatsapp: false, email: true });
    const t = await title(5, 'Venda #19');
    const r = await api.post(`/collection/receivables/${t.id}/send`);
    expect(r.status).toBe(200);
    expect(r.body.results).toEqual([expect.objectContaining({ channel: 'email', status: 'SENT' })]);
    expect(outbox().some((m) => m.body.includes('Venda #19') && m.body.includes('vence em 5 dia(s)'))).toBe(true);
    // pode reenviar manualmente
    expect((await api.post(`/collection/receivables/${t.id}/send`)).body.results[0].status).toBe('SENT');
  });

  it('bloqueio: cliente com título vencido há mais de N dias não compra a prazo (salvo quem pode liberar crédito)', async () => {
    await api.put('/collection', { ...base, blockOverdueDays: 5 });
    const cashier = await userWithRole(api, 'cashier');
    const order = (by: Api) => by.post('/orders', { channel: 'PHONE', customerId, customerName: 'Bar do Zé Silva', deliveryType: 'PICKUP', items: [{ productId, unitCode: 'UN', quantity: '1' }], paymentMethod: 'ON_ACCOUNT', idempotencyKey: key() });
    const blocked = await order(cashier);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('CUSTOMER_OVERDUE');
    expect(blocked.body.message).toContain('Venda #14'); // o título mais antigo em atraso
    // Dono (pode liberar crédito) passa
    expect((await order(api)).status).toBe(201);
    // Sem limite configurado, ninguém é bloqueado
    await api.put('/collection', { ...base, blockOverdueDays: null });
    expect((await order(cashier)).status).toBe(201);
  });

  it('prévia mostra a mensagem antes e depois do vencimento', async () => {
    const p = (await api.get('/collection/preview')).body;
    expect(p.before).toContain('vence em 3 dia(s)');
    expect(p.after).toContain('de atraso');
  });
});
