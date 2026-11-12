/**
 * Registro do aceite dos Termos de Uso / Política de Privacidade (LGPD).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaService } from '../src/prisma/prisma.service';
import { LEGAL_TERMS_VERSION } from '../src/modules/auth/auth.service';
import { app, raw, registerCompany, startApp, uid } from './helpers';

describe('Aceite dos termos', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  // O contêiner de testes da API não tem o código do site; no CI e localmente a checagem roda.
  const webFile = join(__dirname, '../../web/src/lib/legal.ts');
  (existsSync(webFile) ? it : it.skip)('a versão da API é a mesma publicada no site', () => {
    const web = readFileSync(webFile, 'utf8');
    expect(web).toContain(`version: '${LEGAL_TERMS_VERSION}'`);
  });

  it('cadastro exige a versão vigente e registra data, IP e auditoria', async () => {
    const body = (v?: string) => ({ company: { legalName: `Dist ${uid()}` }, owner: { name: 'Fulano', email: `t-${uid()}@teste.local`, password: 'Senha123forte' }, ...(v ? { termsVersion: v } : {}) });
    expect((await raw().post('/api/auth/register').send(body())).status).toBe(400);
    expect((await raw().post('/api/auth/register').send(body('2000-01-01'))).body.code).toBe('TERMS_OUTDATED');

    const r = await registerCompany();
    const user = await app.get(PrismaService).user.findUniqueOrThrow({ where: { email: r.email } });
    expect(user.termsVersion).toBe(LEGAL_TERMS_VERSION);
    expect(user.termsAcceptedAt).toBeInstanceOf(Date);
    const me = (await r.api.get('/auth/me')).body.user;
    expect(me).toMatchObject({ termsVersion: LEGAL_TERMS_VERSION, termsCurrentVersion: LEGAL_TERMS_VERSION });
    const audit = (await r.api.get('/reports/audit')).body.rows.map((x: any) => x.action);
    expect(audit).toContain('user.terms_accepted');

    // Novo aceite (ex.: usuário criado pelo proprietário ou após atualização)
    expect((await r.api.post('/auth/accept-terms', { version: '1999-01-01' })).body.code).toBe('TERMS_OUTDATED');
    expect((await r.api.post('/auth/accept-terms', { version: LEGAL_TERMS_VERSION })).status).toBe(200);
  });
});
