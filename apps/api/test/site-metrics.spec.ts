/** Visitas do site e cadastros: contagem agregada sem cookies/IP, robôs ignorados, origem do cadastro. */
import { normalizePath, normalizeSource } from '../src/modules/platform/site-metrics.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, login, raw, registerCompany, startApp, uid } from './helpers';
import { LEGAL_TERMS_VERSION } from '../src/modules/auth/auth.service';

describe('Site e cadastros', () => {
  let admin: Api;
  let user: Api;
  let prisma: PrismaService;
  const browser = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130';

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    await prisma.siteMetric.deleteMany({});
    const r = await registerCompany();
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(r.email, r.password)).body.token);
    await enableMfa(admin);
    const u = await registerCompany();
    user = new Api((await login(u.email, u.password)).body.token);
    await prisma.siteMetric.deleteMany({});
  });
  afterAll(async () => { await app.close(); });

  it('normaliza origem e caminho', () => {
    expect(normalizeSource('Instagram', null)).toBe('instagram');
    expect(normalizeSource(null, 'www.google.com.br')).toBe('google');
    expect(normalizeSource(null, 'l.instagram.com')).toBe('instagram');
    expect(normalizeSource(null, 'distribuiflow.tech')).toBe('direto');
    expect(normalizeSource(null, null)).toBe('direto');
    expect(normalizeSource('panfleto', 'google.com')).toBe('panfleto');
    expect(normalizePath('/sistema-para-adega?x=1')).toBe('/sistema-para-adega');
    expect(normalizePath('/<script>')).toBe('/outro');
  });

  it('conta visita e página vista; robôs não contam', async () => {
    const send = (kind: string, ua = browser) => raw().post('/api/public/site-event').set('User-Agent', ua)
      .send({ kind, path: '/sistema-para-adega', ref: 'https://www.google.com/' });
    expect((await send('visit')).status).toBe(204);
    expect((await send('pageview')).status).toBe(204);
    expect((await send('pageview', 'Googlebot/2.1 (+http://www.google.com/bot.html)')).status).toBe(204);
    const rows = await prisma.siteMetric.findMany({ where: { path: '/sistema-para-adega' } });
    expect(rows.find((r) => r.kind === 'visit')?.source).toBe('google');
    expect(rows.find((r) => r.kind === 'pageview')?.count).toBe(1);
    expect((await raw().post('/api/public/site-event').set('User-Agent', browser).send({ kind: 'hack', path: '/' })).status).toBe(400);
  });

  it('cadastro com origem entra no funil', async () => {
    const email = `owner-${uid()}@teste.local`;
    const res = await raw().post('/api/auth/register').set('x-client', 'api')
      .send({ company: { legalName: `Adega ${uid()}` }, owner: { name: 'Dono', email, password: 'Senha123forte' }, termsVersion: LEGAL_TERMS_VERSION, source: 'instagram' });
    expect(res.status).toBe(201);
    const s = await prisma.siteMetric.findFirst({ where: { kind: 'signup', source: 'instagram' } });
    expect(s?.count).toBe(1);
  });

  it('painel: só o administrador da plataforma vê', async () => {
    expect((await user.get('/platform/health/site')).status).toBe(403);
    const b = (await admin.get('/platform/health/site')).body;
    expect(b.daily).toHaveLength(30);
    expect(b.funnel.visits).toBeGreaterThanOrEqual(1);
    expect(b.funnel.signups).toBeGreaterThanOrEqual(1);
    expect(b.sources.some((x: any) => x.source === 'google')).toBe(true);
  });
});
