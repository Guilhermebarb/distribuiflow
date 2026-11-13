/**
 * Módulos do negócio: escolhidos no cadastro, aparecem em /auth/me, mudam em Configurações e adaptam os
 * primeiros passos. Empresas sem escolha ficam com tudo ligado.
 */
import { LEGAL_TERMS_VERSION } from '../src/modules/auth/auth.service';
import { Api, app, raw, registerCompany, startApp, uid } from './helpers';

describe('Módulos do negócio', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  const signup = async (modules?: any) => {
    const r = await raw().post('/api/auth/register').set('x-client', 'api').send({
      company: { legalName: `Adega ${uid()}` }, owner: { name: 'Dono', email: `dono-${uid()}@teste.local`, password: 'Senha123forte' }, termsVersion: LEGAL_TERMS_VERSION, ...(modules ? { modules } : {}),
    });
    return r;
  };

  it('cadastro grava como a empresa vende; sem escolha fica tudo ligado; nenhuma opção é recusada', async () => {
    const adega = await signup({ counter: true, delivery: true, wholesale: false, field: false });
    expect(adega.status).toBe(201);
    const api = new Api(adega.body.token, adega.body.tenantId);
    expect((await api.get('/auth/me')).body.activeTenant.modules).toEqual({ counter: true, delivery: true, wholesale: false, field: false });

    const antiga = await registerCompany();
    expect((await antiga.api.get('/auth/me')).body.activeTenant.modules).toEqual({ counter: true, delivery: true, wholesale: true, field: true });
    expect((await antiga.api.get('/settings/modules')).body).toMatchObject({ chosen: false });

    expect((await signup({ counter: false, delivery: false, wholesale: false, field: false })).status).toBe(400);
  });

  it('Configurações › Módulos altera o que a empresa usa e os primeiros passos se adaptam', async () => {
    const r = await registerCompany();
    let steps = (await r.api.get('/onboarding')).body.steps.map((s: any) => s.key);
    expect(steps).toEqual(expect.arrayContaining(['cash', 'sale', 'store', 'field']));

    expect((await r.api.put('/settings/modules', { counter: false, delivery: false, wholesale: false, field: false })).status).toBe(400);
    const saved = await r.api.put('/settings/modules', { counter: false, delivery: false, wholesale: true, field: true });
    expect(saved.body).toMatchObject({ chosen: true, modules: { counter: false, delivery: false, wholesale: true, field: true } });
    expect((await r.api.get('/auth/me')).body.activeTenant.modules.counter).toBe(false);

    const onboarding = (await r.api.get('/onboarding')).body.steps;
    steps = onboarding.map((s: any) => s.key);
    expect(steps).not.toContain('cash');
    expect(steps).not.toContain('store');
    expect(onboarding.find((s: any) => s.key === 'sale').href).toBe('/pedidos');
    expect(steps).toContain('field');
  });
});
