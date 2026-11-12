/**
 * Verificação em duas etapas (TOTP + códigos de recuperação) e políticas de exigência.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { base32Decode, base32Encode, decryptSecret, encryptSecret, hotp, totp, verifyTotp } from '../src/modules/auth/totp';
import { Api, app, enableMfa, login, raw, registerCompany, startApp, upgradePlan, userWithRole } from './helpers';

describe('TOTP (RFC 6238) — unidade', () => {
  // Vetores oficiais da RFC 6238 (SHA1, segredo ASCII "12345678901234567890").
  const seed = Buffer.from('12345678901234567890');
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
  ])('T=%i → %s', (t, expected) => {
    expect(hotp(seed, Math.floor(t / 30), 8)).toBe(expected);
  });

  it('base32 ida e volta, janela de ±1 passo e bloqueio de reutilização', () => {
    const secret = Buffer.from('distribuiflow-segredo-20b'.slice(0, 20));
    expect(base32Decode(base32Encode(secret)).equals(secret)).toBe(true);
    const now = Date.now();
    const code = totp(secret, now);
    const step = verifyTotp(secret, code, { now })!;
    expect(step).not.toBeNull();
    expect(verifyTotp(secret, totp(secret, now - 30_000), { now })).toBe(step - 1);
    expect(verifyTotp(secret, totp(secret, now - 90_000), { now })).toBeNull();
    expect(verifyTotp(secret, code, { now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, 'abcdef', { now })).toBeNull();
  });

  it('segredo cifrado em repouso (AES-256-GCM) e adulteração detectada', () => {
    const enc = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(enc).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decryptSecret(enc)).toBe('JBSWY3DPEHPK3PXP');
    const parts = enc.split(':');
    parts[3] = Buffer.from('xxxxxxxxxxxxxxxx').toString('base64');
    expect(() => decryptSecret(parts.join(':'))).toThrow();
  });
});

describe('Verificação em duas etapas — fluxo', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  it('ativa, exige código no login, rejeita errado/reutilizado, aceita recuperação uma vez e desativa', async () => {
    const r = await registerCompany();
    const setup = await r.api.post('/auth/mfa/setup');
    expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/DistribuiFlow/);
    expect(setup.body.qrCode).toMatch(/^data:image\/png;base64,/);
    expect((await r.api.post('/auth/mfa/enable', { code: '000000' })).body.code).toBe('MFA_INVALID');

    const prisma = app.get(PrismaService);
    const { recoveryCodes, nextCode } = await enableMfa(r.api);
    expect(recoveryCodes).toHaveLength(10);
    const dbUser = await prisma.user.findUniqueOrThrow({ where: { email: r.email } });
    expect(dbUser.mfaSecret).toMatch(/^v1:/); // cifrado, nunca em texto
    expect(dbUser.mfaRecoveryCodes.every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true); // só hashes
    expect((await r.api.get('/auth/mfa')).body).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });

    // Login agora é em duas etapas: senha certa NÃO cria sessão
    const l1 = await login(r.email, r.password);
    expect(l1.body).toMatchObject({ mfaRequired: true });
    expect(l1.body.token).toBeUndefined();
    expect(l1.headers['set-cookie']).toBeUndefined();
    const wrong = await raw().post('/api/auth/mfa/verify').set('x-client', 'api').send({ mfaToken: l1.body.mfaToken, code: '123456' });
    expect(wrong.body.code).toBe('MFA_INVALID');
    const code = nextCode();
    const ok = await raw().post('/api/auth/mfa/verify').set('x-client', 'api').send({ mfaToken: l1.body.mfaToken, code });
    expect(ok.status).toBe(200);
    expect((await new Api(ok.body.token).get('/auth/me')).status).toBe(200);
    // Desafio usado não serve de novo
    expect((await raw().post('/api/auth/mfa/verify').send({ mfaToken: l1.body.mfaToken, code })).body.code).toBe('MFA_EXPIRED');
    // Mesmo código em outro login: reutilização bloqueada
    const l2 = await login(r.email, r.password);
    expect((await raw().post('/api/auth/mfa/verify').send({ mfaToken: l2.body.mfaToken, code })).body.code).toBe('MFA_INVALID');

    // Código de recuperação: funciona uma vez
    const rec = await raw().post('/api/auth/mfa/verify').set('x-client', 'api').send({ mfaToken: l2.body.mfaToken, code: recoveryCodes[0].toUpperCase() });
    expect(rec.status).toBe(200);
    expect(rec.body.remainingRecoveryCodes).toBe(9);
    const l3 = await login(r.email, r.password);
    expect((await raw().post('/api/auth/mfa/verify').send({ mfaToken: l3.body.mfaToken, code: recoveryCodes[0] })).body.code).toBe('MFA_INVALID');

    // Desativar exige senha + código
    const api = new Api(rec.body.token);
    expect((await api.post('/auth/mfa/disable', { password: 'errada', code: recoveryCodes[1] })).body.code).toBe('INVALID_PASSWORD');
    expect((await api.post('/auth/mfa/disable', { password: r.password, code: recoveryCodes[1] })).status).toBe(200);
    expect((await login(r.email, r.password)).body.token).toBeDefined();
  });

  it('limita tentativas por desafio', async () => {
    const r = await registerCompany();
    await enableMfa(r.api);
    const l = await login(r.email, r.password);
    for (let i = 0; i < 5; i++) {
      expect((await raw().post('/api/auth/mfa/verify').send({ mfaToken: l.body.mfaToken, code: '111111' })).body.code).toBe('MFA_INVALID');
    }
    const blocked = await raw().post('/api/auth/mfa/verify').send({ mfaToken: l.body.mfaToken, code: '111111' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('MFA_TOO_MANY');
  });

  it('empresa pode exigir 2FA de proprietário/administrador; caixa não é afetado; redefinição pelo dono', async () => {
    const r = await registerCompany();
    await upgradePlan(r.tenantId, 'business');
    const admin = await userWithRole(r.api, 'admin');
    const cashier = await userWithRole(r.api, 'cashier');
    // Só ativa a política quem já usa 2FA
    expect((await r.api.put('/settings', { requireMfaForAdmins: true })).body.code).toBe('MFA_SELF_FIRST');
    await enableMfa(r.api);
    expect((await r.api.put('/settings', { requireMfaForAdmins: true })).status).toBe(200);

    expect((await admin.get('/products')).body.code).toBe('MFA_REQUIRED');
    expect((await admin.get('/auth/me')).status).toBe(200); // pode acessar a configuração do 2FA
    expect((await cashier.get('/products')).status).toBe(200);
    await enableMfa(admin);
    expect((await admin.get('/products')).status).toBe(200);
    // Com a política, o administrador não desativa por conta própria
    expect((await admin.post('/auth/mfa/disable', { password: 'Temp1234abc', code: '000000' })).body.code).toBe('MFA_POLICY');

    // Proprietário redefine o 2FA do administrador (celular perdido): sessões encerradas
    const users = (await r.api.get('/users')).body;
    const m = users.find((u: any) => u.role.key === 'admin');
    expect(m.user.mfaEnabled).toBe(true);
    expect((await r.api.post(`/users/${m.id}/reset-mfa`)).status).toBe(201);
    expect((await admin.get('/auth/me')).status).toBe(401);
    const audit = (await r.api.get('/reports/audit')).body.rows.map((x: any) => x.action);
    expect(audit).toEqual(expect.arrayContaining(['auth.mfa_enabled', 'user.mfa_reset']));
  });
});

describe('Painel da plataforma — e-mail do sistema', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => {
    // Não deixa SMTP ativo para as outras suítes (que usam a caixa de saída em memória).
    await app.get(PrismaService).platformSetting.deleteMany({ where: { key: 'email' } });
    await app.close();
  });

  it('salva SMTP com senha cifrada, envia teste e explica falhas; só admin com 2FA', async () => {
    const { MailService } = await import('../src/modules/auth/mail.service');
    const prisma = app.get(PrismaService);
    const r = await registerCompany();
    await prisma.user.update({ where: { email: r.email }, data: { isPlatformAdmin: true } });
    const admin = new Api((await login(r.email, r.password)).body.token);
    expect((await admin.get('/platform/settings/email')).body.code).toBe('MFA_REQUIRED');
    await enableMfa(admin);
    const other = (await registerCompany()).api;
    expect((await other.get('/platform/settings/email')).status).toBe(403);

    const base = { enabled: true, host: 'smtp.hostinger.com', port: 465, secure: true, user: 'suporte@distribuiflow.tech', fromAddress: 'nao-responda@distribuiflow.tech', fromName: 'DistribuiFlow', replyTo: 'suporte@distribuiflow.tech' };
    expect((await admin.put('/platform/settings/email', base)).body.code).toBe('EMAIL_PASSWORD');
    const saved = await admin.put('/platform/settings/email', { ...base, password: 'Senha-Da-Caixa-123' });
    expect(saved.body).toMatchObject({ enabled: true, hasPassword: true, user: 'suporte@distribuiflow.tech' });
    expect(JSON.stringify(saved.body)).not.toContain('Senha-Da-Caixa-123');
    const row = await prisma.platformSetting.findUniqueOrThrow({ where: { key: 'email' } });
    expect(JSON.stringify(row.value)).not.toContain('Senha-Da-Caixa-123');

    // Atualizar sem senha mantém a senha anterior
    expect((await admin.put('/platform/settings/email', { ...base, fromName: 'DistribuiFlow ERP' })).body.hasPassword).toBe(true);

    const mail = app.get(MailService);
    const sent: any[] = [];
    let auth: any = null;
    mail['smtp'] = (c: any) => { auth = c; return { sendMail: async (m: any) => { sent.push(m); } } as any; };
    const ok = await admin.post('/platform/settings/email/test', { to: 'destino@exemplo.com' });
    expect(ok.body.ok).toBe(true);
    expect(auth).toMatchObject({ host: 'smtp.hostinger.com', port: 465, user: 'suporte@distribuiflow.tech', pass: 'Senha-Da-Caixa-123' });
    expect(sent[0]).toMatchObject({ to: 'destino@exemplo.com', from: '"DistribuiFlow ERP" <nao-responda@distribuiflow.tech>', replyTo: 'suporte@distribuiflow.tech' });

    mail['smtp'] = () => ({ sendMail: async () => { throw Object.assign(new Error('Invalid login'), { responseCode: 535 }); } }) as any;
    const fail = await admin.post('/platform/settings/email/test', { to: 'destino@exemplo.com' });
    expect(fail.body).toMatchObject({ ok: false });
    expect(fail.body.message).toContain('senha');

    // Desativado: volta ao modo de registro (sem envio real)
    await admin.put('/platform/settings/email', { ...base, enabled: false });
    expect((await admin.post('/platform/settings/email/test', { to: 'x@exemplo.com' })).body.ok).toBe(false);
  });
});
