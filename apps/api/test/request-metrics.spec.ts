/** Acessos e velocidade da API: medição por requisição, soma por hora no banco e resumo do painel. */
import { bucketIndex, hourOf, percentileFromBuckets, RequestMetricsService } from '../src/modules/platform/request-metrics.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, login, registerCompany, startApp } from './helpers';

describe('Acessos e velocidade', () => {
  let admin: Api;
  let user: Api;
  let prisma: PrismaService;
  let metrics: RequestMetricsService;

  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    metrics = app.get(RequestMetricsService);
    await prisma.requestMetric.deleteMany({});
    await prisma.routeMetric.deleteMany({});
    const r = await registerCompany();
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(r.email, r.password)).body.token);
    await enableMfa(admin);
    const u = await registerCompany();
    user = new Api((await login(u.email, u.password)).body.token);
  });
  afterAll(async () => { await app.close(); });

  it('histograma: balde certo e percentil aproximado', () => {
    expect(bucketIndex(10)).toBe(0);
    expect(bucketIndex(150)).toBe(2);
    expect(bucketIndex(9000)).toBe(7);
    // 90 rápidas (≤50 ms) e 10 lentas (≤1000 ms): p95 cai no balde de 1000 ms
    expect(percentileFromBuckets([90, 0, 0, 0, 10, 0, 0, 0], 0.95)).toBe(1000);
    expect(percentileFromBuckets([90, 0, 0, 0, 10, 0, 0, 0], 0.5)).toBe(50);
    expect(percentileFromBuckets([0, 0, 0, 0, 0, 0, 0, 0], 0.95)).toBeNull();
  });

  it('mede requisições reais, ignora /health, soma por hora no banco e agrupa ids na rota', async () => {
    await metrics.flush();
    await prisma.requestMetric.deleteMany({});
    await prisma.routeMetric.deleteMany({});
    for (let i = 0; i < 3; i++) await user.get('/products');
    await user.get('/products/cmabc123def456ghi789jk'); // id inexistente: 404 conta como 4xx
    await user.get('/health');
    await metrics.flush();
    // Duas gravações na mesma hora somam (não sobrescrevem)
    metrics.record('GET', '/api/products', 200, 30);
    await metrics.flush();

    const row = await prisma.requestMetric.findUnique({ where: { hour: hourOf(new Date()) } });
    expect(row?.requests).toBe(5);
    expect(row?.errors4xx).toBe(1);
    expect(row?.buckets.reduce((a, b) => a + b, 0)).toBe(5);
    const routes = await prisma.routeMetric.findMany({ where: { hour: hourOf(new Date()) } });
    expect(routes.find((r) => r.path === '/api/products')?.count).toBe(4);
    expect(routes.some((r) => r.path === '/api/products/:id')).toBe(true);
    expect(routes.some((r) => r.path.includes('cmabc123'))).toBe(false);
    expect(routes.some((r) => r.path === '/api/health')).toBe(false);
  });

  it('painel: só o administrador da plataforma vê; traz 24 h, totais e rotas', async () => {
    expect((await user.get('/platform/health/traffic')).status).toBe(403);
    const res = await admin.get('/platform/health/traffic');
    expect(res.status).toBe(200);
    const b = res.body;
    expect(b.last24h.requests).toBeGreaterThanOrEqual(5);
    expect(b.hourly.length).toBeGreaterThanOrEqual(1);
    expect(b.busiestRoutes[0]).toMatchObject({ method: 'GET' });
    expect(typeof b.last7d.avgMs).toBe('number');
  });
});
