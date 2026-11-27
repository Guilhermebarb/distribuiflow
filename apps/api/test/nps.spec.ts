/** Pesquisa de satisfação: só o proprietário, após 30 dias, uma vez a cada 90; detrator avisa a plataforma. */
import { MailService } from '../src/modules/auth/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, login, registerCompany, startApp, userWithRole } from './helpers';

describe('Pesquisa de satisfação (NPS)', () => {
  let prisma: PrismaService;
  let admin: Api;
  let adminEmail: string;
  const DAY = 86400_000;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    const r = await registerCompany();
    adminEmail = r.email;
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(r.email, r.password)).body.token);
    await enableMfa(admin);
  });
  afterAll(async () => { await app.close(); });

  it('não pergunta antes de 30 dias nem para quem não é proprietário', async () => {
    const r = await registerCompany();
    expect((await r.api.get('/nps')).body).toEqual({ ask: false });
    await prisma.tenant.update({ where: { id: r.tenantId }, data: { createdAt: new Date(Date.now() - 31 * DAY) } });
    expect((await r.api.get('/nps')).body).toEqual({ ask: true });
    const cashier = await userWithRole(r.api, 'cashier');
    expect((await cashier.get('/nps')).body).toEqual({ ask: false });
  });

  it('promotor recebe convite de avaliação; não pergunta de novo por 90 dias', async () => {
    const r = await registerCompany();
    await prisma.tenant.update({ where: { id: r.tenantId }, data: { createdAt: new Date(Date.now() - 40 * DAY) } });
    expect((await r.api.post('/nps', { score: 11 })).status).toBe(400);
    expect((await r.api.post('/nps', { score: 10 })).body).toEqual({ ok: true, askReview: true });
    expect((await r.api.get('/nps')).body).toEqual({ ask: false });
    expect((await r.api.post('/nps', { score: 9 })).status).toBe(422);
  });

  it('detrator avisa os administradores; painel calcula o NPS', async () => {
    const r = await registerCompany();
    await prisma.tenant.update({ where: { id: r.tenantId }, data: { createdAt: new Date(Date.now() - 40 * DAY) } });
    const res = await r.api.post('/nps', { score: 4, comment: 'Relatório de estoque lento' });
    expect(res.body).toEqual({ ok: true, askReview: false });
    expect(app.get(MailService).outbox.some((m) => m.to === adminEmail && /nota 4/.test(m.subject) && /Relatório de estoque lento/.test(m.body))).toBe(true);
    expect((await r.api.get('/platform/nps')).status).toBe(403);
    const s = (await admin.get('/platform/nps')).body;
    expect(s.total).toBeGreaterThanOrEqual(2);
    expect(typeof s.nps).toBe('number');
    expect(s.responses.some((x: any) => x.comment === 'Relatório de estoque lento')).toBe(true);
  });
});
