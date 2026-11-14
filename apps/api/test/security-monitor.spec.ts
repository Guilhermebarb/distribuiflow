/**
 * Detecção de atividade suspeita: classificação de padrões de ataque, identificador de correlação,
 * registro na auditoria (sem parâmetros/segredos) e bloqueio TEMPORÁRIO de varreduras em massa.
 */
import { classifyRequest } from '../src/modules/platform/security-monitor';
import { PrismaService } from '../src/prisma/prisma.service';
import { app, raw, startApp } from './helpers';

/** O registro na auditoria é feito em segundo plano: espera até aparecer (no máximo 5 s). */
async function eventually<T>(fn: () => Promise<T>, ok: (v: T) => boolean) {
  let v = await fn();
  for (let i = 0; i < 50 && !ok(v); i++) { await new Promise((r) => setTimeout(r, 100)); v = await fn(); }
  return v;
}

describe('Monitor de segurança', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  it('classifica sondagens e injeções sem acusar requisições normais', () => {
    expect(classifyRequest('/api/products?search=coca%20cola&page=1')).toEqual({ probe: false, attack: null });
    expect(classifyRequest('/api/orders?status=CONFIRMED')).toEqual({ probe: false, attack: null });
    expect(classifyRequest('/.env').probe).toBe(true);
    expect(classifyRequest('/wp-login.php').probe).toBe(true);
    expect(classifyRequest("/api/products?search=1'%20OR%20'1'='1").attack).toBe('sql_injection');
    expect(classifyRequest('/api/products?search=1%20UNION%20SELECT%20password').attack).toBe('sql_injection');
    expect(classifyRequest('/api/files/x/..%2F..%2Fetc%2Fpasswd').attack).toBe('path_traversal');
    expect(classifyRequest('/api/x?q=%3Cscript%3Ealert(1)%3C/script%3E').attack).toBe('xss');
    expect(classifyRequest('/api/x?q=a;cat%20/etc/passwd').attack).not.toBeNull();
  });

  it('toda resposta traz identificador de correlação (e aceita o do cliente se for seguro)', async () => {
    const r = await raw().get('/api/health');
    expect(r.headers['x-request-id']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect((await raw().get('/api/health').set('X-Request-Id', 'meu-id-12345')).headers['x-request-id']).toBe('meu-id-12345');
    expect((await raw().get('/api/health').set('X-Request-Id', '<script>')).headers['x-request-id']).not.toBe('<script>');
  });

  it('tentativa de injeção vai para a auditoria sem os parâmetros', async () => {
    const prisma = app.get(PrismaService);
    const before = await prisma.auditLog.count({ where: { action: 'security.sql_injection' } });
    await raw().get("/api/lookup/cep/01001000?x=1'%20OR%20'1'='1&senha=segredo123");
    expect(await eventually(() => prisma.auditLog.count({ where: { action: 'security.sql_injection' } }), (n) => n > before)).toBe(before + 1);
    const rows = await prisma.auditLog.findMany({ where: { action: 'security.sql_injection' }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(JSON.stringify(rows[0].data)).not.toContain('segredo123');
    expect((rows[0].data as any).path).toBe('/api/lookup/cep/01001000');
  });

  it('varredura em massa: bloqueio temporário do IP, com registro', async () => {
    let blocked = 0;
    for (let i = 0; i < 35; i++) {
      const r = await raw().get(i % 2 ? '/api/.env' : '/api/wp-login.php');
      if (r.body?.code === 'TEMPORARILY_BLOCKED') blocked++;
    }
    expect(blocked).toBeGreaterThan(0);
    // Durante o bloqueio, até rotas normais respondem 429 para esse IP.
    expect((await raw().get('/api/health')).body.code).toBe('TEMPORARILY_BLOCKED');
    expect(await eventually(() => app.get(PrismaService).auditLog.count({ where: { action: 'security.temporary_block' } }), (n) => n > 0)).toBeGreaterThan(0);
  });
});
