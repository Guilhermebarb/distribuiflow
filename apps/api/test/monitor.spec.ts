/**
 * Saúde do sistema: erros internos agrupados, estado do servidor (vigia) e alertas por e-mail.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MailService } from '../src/modules/auth/mail.service';
import { fingerprintOf, MonitorService } from '../src/modules/platform/monitor.service';
import { ReportsService } from '../src/modules/reports/reports.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { Api, app, enableMfa, login, registerCompany, startApp } from './helpers';

describe('Saúde do sistema', () => {
  let admin: Api;
  let adminEmail: string;
  let prisma: PrismaService;
  const dir = mkdtempSync(join(tmpdir(), 'df-monitor-'));
  const statusFile = join(dir, 'status.json');
  const host = (over: object = {}) => writeFileSync(statusFile, JSON.stringify({
    checkedAt: new Date().toISOString(), docker: true, services: { postgres: true, api: true, web: true }, apiHealthy: true,
    diskPercent: 70, diskFreeGb: 14, lastBackupAt: new Date().toISOString(), lastBackupBytes: 175000, restoreTestAt: null, restoreTestOk: null,
    actions: [], problems: [], warnings: [], ...over,
  }));

  beforeAll(async () => {
    process.env.MONITOR_STATUS_FILE = statusFile;
    await startApp();
    prisma = app.get(PrismaService);
    await prisma.errorEvent.deleteMany({});
    await prisma.platformSetting.deleteMany({ where: { key: 'monitor' } });
    const r = await registerCompany();
    adminEmail = r.email;
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(r.email, r.password)).body.token);
    await enableMfa(admin);
  });
  afterAll(async () => {
    delete process.env.MONITOR_STATUS_FILE;
    await prisma.platformSetting.deleteMany({ where: { key: 'monitor' } });
    await app.close();
  });

  it('agrupa erros iguais trocando ids e números', () => {
    const a = fingerprintOf('GET', '/api/sales/cmabc123def456ghi789jk/receipt', 'Falhou no item 12');
    const b = fingerprintOf('GET', '/api/sales/cmzzz999yyy888xxx777ww/receipt', 'Falhou no item 7');
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.normalizedPath).toBe('/api/sales/:id/receipt');
    expect(fingerprintOf('GET', '/api/x', 'Outro erro').fingerprint).not.toBe(a.fingerprint);
  });

  it('erro interno vira registro agrupado, aparece no painel e gera um único alerta; resolvido volta a avisar se repetir', async () => {
    const r = await registerCompany();
    const spy = jest.spyOn(app.get(ReportsService), 'salesByDay').mockRejectedValue(new Error('conexão perdida com 10.0.0.5'));
    const e1 = await r.api.get('/reports/sales-by-day');
    const e2 = await r.api.get('/reports/sales-by-day');
    spy.mockRestore();
    expect(e1.status).toBe(500);
    expect(e1.body).toMatchObject({ code: 'INTERNAL' });
    expect(JSON.stringify(e1.body)).not.toContain('10.0.0.5'); // detalhe interno não vaza para o usuário
    // Gravação é assíncrona: espera as duas ocorrências chegarem ao banco.
    for (let i = 0; i < 40; i++) {
      const row = await prisma.errorEvent.findFirst({ where: { path: '/api/reports/sales-by-day' } });
      if (row?.count === 2) break;
      await new Promise((ok) => setTimeout(ok, 100));
    }

    host();
    const h = (await admin.get('/platform/health')).body;
    expect(h.database.ok).toBe(true);
    expect(h.host).toMatchObject({ docker: true, stale: false, diskPercent: 70 });
    const err = h.errors.find((x: any) => x.path === '/api/reports/sales-by-day');
    expect(err).toMatchObject({ count: 2, notified: false, method: 'GET' });
    expect(err.lastErrorId).toBe(e2.body.errorId);

    const mail = app.get(MailService);
    mail.outbox.splice(0);
    const before = 0;
    expect((await admin.post('/platform/health/check')).body).toMatchObject({ alerted: true, newErrors: 1 });
    const sent = mail.outbox.slice(before).filter((m) => m.to === adminEmail);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain('/api/reports/sales-by-day');
    // Não repete o mesmo aviso
    expect((await admin.post('/platform/health/check')).body.alerted).toBe(false);

    expect((await admin.post(`/platform/health/errors/${err.id}/resolve`)).status).toBe(200);
    expect((await admin.get('/platform/health')).body.errors.some((x: any) => x.id === err.id)).toBe(false);
    await app.get(MonitorService).recordError({ method: 'GET', path: '/api/reports/sales-by-day', message: 'conexão perdida com 10.0.0.9', errorId: 'x' });
    expect((await admin.post('/platform/health/check')).body.newErrors).toBe(1);
  });

  it('erros iguais ao mesmo tempo somam certo (sem corrida)', async () => {
    const svc = app.get(MonitorService);
    await Promise.all(Array.from({ length: 10 }, (_, i) => svc.recordError({ method: 'POST', path: '/api/simultaneo', message: `falha ${i}`, errorId: `e${i}` })));
    const row = await prisma.errorEvent.findFirstOrThrow({ where: { path: '/api/simultaneo' } });
    expect(row.count).toBe(10);
  });

  it('problema no servidor e vigia parado geram alerta (no máximo a cada 6 h); ações automáticas são informadas', async () => {
    const mail = app.get(MailService);
    host({ problems: ['Disco com 93% usado (3 GB livres)'], actions: ['Docker estava parado e foi religado'] });
    mail.outbox.splice(0);
    let before = 0;
    expect((await admin.post('/platform/health/check')).body).toMatchObject({ alerted: true, hostIssues: 1 });
    const body = mail.outbox.slice(before).find((m) => m.to === adminEmail)!.body;
    expect(body).toContain('Disco com 93%');
    expect(body).toContain('Docker estava parado e foi religado');
    host({ problems: ['Disco com 93% usado (3 GB livres)'] });
    expect((await admin.post('/platform/health/check')).body.hostIssues).toBe(0); // já avisado

    host({ checkedAt: new Date(Date.now() - 60 * 60_000).toISOString() });
    mail.outbox.splice(0);
    before = 0;
    expect((await admin.post('/platform/health/check')).body.hostIssues).toBe(1);
    expect(mail.outbox.slice(before).find((m) => m.to === adminEmail)!.body).toContain('vigia do servidor não roda');
    expect((await admin.get('/platform/health')).body.host.stale).toBe(true);
  });

  it('somente administradores da plataforma com 2FA', async () => {
    const other = (await registerCompany()).api;
    expect((await other.get('/platform/health')).status).toBe(403);
  });
});
