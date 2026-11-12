/**
 * Cadastro automático da empresa na Focus NFe pela conta (token de revenda) da plataforma.
 * A API da Focus é simulada; o certificado nunca pode ser gravado no DistribuiFlow.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { FocusClient } from '../src/modules/fiscal/focus';
import { Api, app, enableMfa, fakeCnpj, key, login, registerCompany, setupStore, startApp } from './helpers';

const REVENDA = 'token-revenda-plataforma-789';
const CERT = Buffer.from('conteudo-falso-do-pfx-para-teste').toString('base64');
const SENHA = 'Senha-Do-Certificado-1';

function fakeFocus() {
  const calls: { method: string; path: string; body?: any; token: string }[] = [];
  const empresas = new Map<number, any>();
  let next = 100;
  let tokensOnCreate = true;
  let ignoreDryRun = false;
  FocusClient.fetchImpl = (async (url: any, init: any) => {
    const u = new URL(String(url));
    const token = Buffer.from(String(init.headers.Authorization).replace('Basic ', ''), 'base64').toString().replace(/:$/, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: u.pathname, body, token });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    if (u.pathname.startsWith('/v2/empresas')) {
      if (u.hostname !== 'api.focusnfe.com.br') return json(404, {});
      if (token !== REVENDA) return new Response('HTTP Basic: Access denied', { status: 401 });
      const id = Number(u.pathname.split('/')[3]);
      if (init.method === 'GET' && !id) return json(200, [...empresas.values()]);
      if (init.method === 'POST' && u.searchParams.get('dry_run') === '1') {
        if (!body.cnpj || body.cnpj.length !== 14) return json(422, { codigo: 'erro_validacao', erros: [{ codigo: 'erro_validacao', campo: 'cnpj', mensagem: 'CNPJ inválido' }] });
        if (body.arquivo_certificado_base64 && body.senha_certificado !== SENHA) return json(422, { codigo: 'erro_validacao', erros: [{ codigo: 'erro_validacao', campo: 'arquivo_certificado_base64', mensagem: 'Arquivo certificado base64 Certificado não pertence ao CNPJ informado' }] });
        if (ignoreDryRun) { const e = { id: next++, ...body }; empresas.set(e.id, e); return json(200, e); }
        return json(200, { id: 9999, ...body, arquivo_certificado_base64: undefined, senha_certificado: undefined });
      }
      if (init.method === 'POST') {
        if (body.senha_certificado !== SENHA) return json(422, { codigo: 'erro_validacao', mensagem: 'Erro de validação', erros: [{ codigo: 'erro_validacao', campo: 'arquivo_certificado_base64', mensagem: 'Arquivo certificado base64 Houve um erro ao instalar o certificado, verifique se a senha está correto' }] });
        const e = { id: next++, ...body, arquivo_certificado_base64: undefined, senha_certificado: undefined, certificado_valido_ate: '2027-10-01T10:00:00-03:00', certificado_cnpj: body.cnpj, token_homologacao: `th-${next}`, token_producao: `tp-${next}` };
        empresas.set(e.id, e);
        return json(200, tokensOnCreate ? e : { ...e, token_homologacao: '', token_producao: '' });
      }
      const e = empresas.get(id);
      if (!e) return json(404, { codigo: 'nao_encontrado', mensagem: 'Empresa não encontrada' });
      if (init.method === 'PUT') { Object.assign(e, body, { arquivo_certificado_base64: undefined, senha_certificado: undefined }); return json(200, { ...e, token_homologacao: '', token_producao: '' }); }
      if (init.method === 'GET') return json(200, e);
    }
    // Emissão (homologação) com o token da empresa
    if (u.pathname.startsWith('/v2/nfce') && init.method === 'POST') {
      if (![...empresas.values()].some((e) => e.token_homologacao === token)) return json(401, { codigo: 'nao_autorizado' });
      return json(201, { status: 'autorizado', chave_nfe: 'NFCe31261100000000000065001000000001100000000', numero: '1', serie: '1' });
    }
    return json(404, {});
  }) as any;
  return { calls, empresas, setTokensOnCreate: (v: boolean) => { tokensOnCreate = v; }, setIgnoreDryRun: (v: boolean) => { ignoreDryRun = v; } };
}

describe('Focus NFe — cadastro automático da empresa', () => {
  const original = FocusClient.fetchImpl;
  let fake: ReturnType<typeof fakeFocus>;
  let admin: Api;
  beforeAll(async () => {
    await startApp();
    fake = fakeFocus();
    const prisma = app.get(PrismaService);
    await prisma.platformSetting.deleteMany({ where: { key: 'focus' } });
    const r = await registerCompany(undefined, undefined, 'pro');
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    admin = new Api((await login(r.email, r.password)).body.token);
    await enableMfa(admin);
  });
  afterAll(async () => {
    FocusClient.fetchImpl = original;
    await app.get(PrismaService).platformSetting.deleteMany({ where: { key: 'focus' } });
    await app.close();
  });

  async function company() {
    const r = await registerCompany(undefined, fakeCnpj(), 'pro');
    await app.get(PrismaService).company.update({ where: { tenantId: r.tenantId }, data: { stateRegistration: '0012345670012', street: 'Rua das Flores', number: '100', district: 'Centro', city: 'Belo Horizonte', state: 'MG', zipCode: '30110-000', email: 'fiscal@exemplo.com' } });
    return r;
  }
  const input = (extra: object = {}) => ({ regimeTributario: 1, habilitaNfe: true, habilitaNfce: true, cscHomologacao: 'CSC-HOMOLOG-123', idTokenHomologacao: '000001', environment: 'SANDBOX', certificateBase64: CERT, certificatePassword: SENHA, ...extra });

  it('sem token de revenda o cadastro automático fica indisponível; só admin com 2FA configura o token', async () => {
    const r = await company();
    expect((await r.api.get('/fiscal/settings')).body.autoRegistration).toBe(false);
    expect((await r.api.post('/fiscal/focus/company', input())).body.code).toBe('FOCUS_PLATFORM_NOT_CONFIGURED');
    expect((await r.api.put('/platform/settings/focus', { token: REVENDA })).status).toBe(403);
    expect((await admin.put('/platform/settings/focus', { token: 'token-errado-123' })).body.code).toBe('FOCUS_UNAUTHORIZED');
    const ok = await admin.put('/platform/settings/focus', { token: REVENDA });
    expect(ok.body).toMatchObject({ configured: true });
    expect(JSON.stringify(ok.body)).not.toContain(REVENDA);
    const row = await app.get(PrismaService).platformSetting.findUniqueOrThrow({ where: { key: 'focus' } });
    expect(JSON.stringify(row.value)).not.toContain(REVENDA);
    expect((await r.api.get('/fiscal/settings')).body.autoRegistration).toBe(true);
  });

  it('cadastra a empresa com os dados certos, não grava o certificado e já conecta a emissão em homologação', async () => {
    const r = await company();
    const semCert = await r.api.post('/fiscal/focus/company', input({ certificateBase64: undefined }));
    expect(semCert.body.code).toBe('CERTIFICATE_REQUIRED');
    const semCsc = await r.api.post('/fiscal/focus/company', input({ cscHomologacao: undefined }));
    expect(semCsc.body.code).toBe('CSC_REQUIRED');
    const senhaErrada = await r.api.post('/fiscal/focus/company', input({ certificatePassword: 'errada' }));
    expect(senhaErrada.body.code).toBe('FOCUS_COMPANY_INVALID');
    expect(senhaErrada.body.message).toContain('Certificado:');

    const ok = await r.api.post('/fiscal/focus/company', input());
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ connected: true, tokensReceived: { homologacao: true, producao: true }, certificadoValidoAte: '2027-10-01T10:00:00-03:00' });
    expect(ok.body.settings.focus).toMatchObject({ managed: true, environment: 'SANDBOX', connected: true });

    const sent = fake.calls.filter((c) => c.method === 'POST' && c.path === '/v2/empresas').pop()!;
    expect(sent.token).toBe(REVENDA);
    expect(sent.body).toMatchObject({ nome: expect.any(String), inscricao_estadual: 12345670012, regime_tributario: 1, uf: 'MG', cep: 30110000, habilita_nfe: true, habilita_nfce: true, csc_nfce_homologacao: 'CSC-HOMOLOG-123', id_token_nfce_homologacao: 1, arquivo_certificado_base64: CERT, senha_certificado: SENHA });

    // Nada do certificado nem dos tokens fica em texto no banco, na resposta ou na auditoria
    const prisma = app.get(PrismaService);
    const integ = await prisma.tenantIntegration.findFirstOrThrow({ where: { tenantId: r.tenantId, provider: 'focusnfe' } });
    const dump = JSON.stringify(integ) + JSON.stringify(ok.body) + JSON.stringify((await r.api.get('/reports/audit')).body);
    for (const secret of [CERT, SENHA, 'th-', 'tp-']) expect(dump).not.toContain(secret);

    // Emite NFC-e de homologação com o token recebido
    const { productId } = await setupStore(r.api);
    await r.api.put('/fiscal/settings', { rules: { naturezaOperacao: 'Venda de mercadoria', cfopNfce: '5102', icmsOrigem: '0', icmsSituacaoTributaria: '102' } });
    await prisma.product.update({ where: { id: productId }, data: { ncm: '22021000' } });
    const s = await r.api.post('/sales/checkout', { idempotencyKey: key(), items: [{ productId, unitCode: 'UN', quantity: '1' }], payments: [{ method: 'CASH', amount: '4' }] });
    expect((await r.api.post('/fiscal/documents', { saleId: s.body.id, type: 'NFCE' })).body.status).toBe('AUTHORIZED');

    // Atualização (sem reenviar certificado) usa PUT no mesmo id e mantém os tokens
    const upd = await r.api.post('/fiscal/focus/company', input({ certificateBase64: undefined, certificatePassword: undefined, regimeTributario: 3 }));
    expect(upd.body).toMatchObject({ connected: true, companyId: ok.body.companyId });
    expect(fake.calls.some((c) => c.method === 'PUT' && c.path === `/v2/empresas/${ok.body.companyId}`)).toBe(true);

    // Troca para produção com o token já recebido; desconectar não apaga o cadastro
    expect((await r.api.patch('/fiscal/focus/environment', { environment: 'PRODUCTION' })).body.focus.environment).toBe('PRODUCTION');
    expect((await r.api.delete('/fiscal/focus')).body.focus).toMatchObject({ managed: true, connected: false });
    expect((await r.api.patch('/fiscal/focus/environment', { environment: 'SANDBOX' })).body.focus).toMatchObject({ connected: true, environment: 'SANDBOX' });
  });

  it('simulação (dry_run): não grava nada, mostra o que a Focus apontou e avisa se a Focus gravou mesmo assim', async () => {
    const prisma = app.get(PrismaService);
    const before = fake.empresas.size;
    const p = await admin.post('/platform/settings/focus/simulate');
    expect(p.body).toMatchObject({ ok: true, reached: true, status: 200, persisted: null });
    expect(p.body.summary.cnpj).toMatch(/^\d{14}$/);
    expect(fake.calls.some((c) => c.method === 'POST' && c.path === '/v2/empresas' && c.body.cnpj === p.body.summary.cnpj)).toBe(true);
    expect(fake.empresas.size).toBe(before);

    const r = await company();
    const sim = await r.api.post('/fiscal/focus/company/simulate', input({ certificatePassword: 'errada' }));
    expect(sim.body).toMatchObject({ ok: false, reached: true, status: 422 });
    expect(sim.body.messages[0]).toContain('Certificado: Certificado não pertence ao CNPJ');
    expect(await prisma.tenantIntegration.count({ where: { tenantId: r.tenantId } })).toBe(0);
    const ok = await r.api.post('/fiscal/focus/company/simulate', input());
    expect(ok.body.ok).toBe(true);
    expect(JSON.stringify(ok.body) + JSON.stringify((await r.api.get('/reports/audit')).body)).not.toContain(SENHA);
    expect(await prisma.tenantIntegration.count({ where: { tenantId: r.tenantId } })).toBe(0);

    fake.setIgnoreDryRun(true);
    const leaked = await admin.post('/platform/settings/focus/simulate');
    fake.setIgnoreDryRun(false);
    expect(leaked.body.persisted).toEqual({ id: expect.any(Number) });
  });

  it('busca os tokens quando o cadastro não os devolve; exige dados completos da empresa', async () => {
    const incompleta = await registerCompany(undefined, fakeCnpj(), 'pro');
    const bad = await incompleta.api.post('/fiscal/focus/company', input());
    expect(bad.body.code).toBe('COMPANY_DATA_MISSING');
    expect(bad.body.message).toContain('Inscrição estadual');

    fake.setTokensOnCreate(false);
    const r = await company();
    const ok = await r.api.post('/fiscal/focus/company', input());
    fake.setTokensOnCreate(true);
    expect(ok.body).toMatchObject({ connected: true, tokensReceived: { homologacao: true, producao: true } });
    expect(fake.calls.some((c) => c.method === 'GET' && c.path === `/v2/empresas/${ok.body.companyId}`)).toBe(true);
  });
});
