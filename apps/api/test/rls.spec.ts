/**
 * Segunda camada de isolamento (RLS): mesmo que o código esqueça o filtro de empresa, o banco
 * não mostra nem aceita gravar dados de outra empresa durante uma requisição de empresa.
 */
import { PrismaService, tenantContext } from '../src/prisma/prisma.service';
import { app, registerCompany, startApp } from './helpers';

const real = !!process.env.TEST_DATABASE_URL;

describe('Isolamento por empresa no banco (RLS)', () => {
  let prisma: PrismaService;
  let a: Awaited<ReturnType<typeof registerCompany>>;
  let b: Awaited<ReturnType<typeof registerCompany>>;
  let custA: string;
  let custB: string;
  beforeAll(async () => {
    await startApp();
    prisma = app.get(PrismaService);
    a = await registerCompany();
    b = await registerCompany();
    custA = (await a.api.post('/customers', { name: 'Cliente da A' })).body.id;
    custB = (await b.api.post('/customers', { name: 'Cliente da B' })).body.id;
  });
  afterAll(async () => { await app.close(); });

  (real ? it : it.skip)('o sistema conecta sem superusuário (senão o banco ignoraria as regras)', async () => {
    const [r] = await prisma.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(r).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  (real ? it : it.skip)('auditoria só aceita registros novos: a aplicação não altera nem apaga o histórico', async () => {
    const row = await prisma.auditLog.create({ data: { tenantId: a.tenantId, action: 'test.append_only', entity: 'test' } });
    await expect(prisma.$executeRaw`UPDATE audit_logs SET action = 'adulterado' WHERE id = ${row.id}`).rejects.toThrow(/permission denied|permissão negada/i);
    await expect(prisma.$executeRaw`DELETE FROM audit_logs WHERE id = ${row.id}`).rejects.toThrow(/permission denied|permissão negada/i);
    await expect(prisma.$executeRaw`TRUNCATE audit_logs`).rejects.toThrow(/permission denied|permissão negada|must be owner/i);
    expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).action).toBe('test.append_only');
  });

  it('toda tabela com empresa tem a regra ligada e forçada', async () => {
    const rows = await prisma.$queryRaw<{ table_name: string; rls: boolean; forced: boolean; policy: string | null }[]>`
      SELECT c.table_name, cl.relrowsecurity AS rls, cl.relforcerowsecurity AS forced,
             (SELECT p.policyname FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.table_name AND p.policyname = 'tenant_isolation') AS policy
      FROM information_schema.columns c
      JOIN pg_class cl ON cl.relname = c.table_name
      JOIN pg_namespace n ON n.oid = cl.relnamespace AND n.nspname = 'public'
      WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND cl.relkind = 'r'`;
    expect(rows.length).toBeGreaterThan(40);
    const missing = rows.filter((r) => !r.rls || !r.forced || r.policy !== 'tenant_isolation').map((r) => r.table_name);
    expect(missing).toEqual([]);
  });

  (real ? it : it.skip)('com a empresa A marcada, consultas sem filtro não enxergam nem alteram a B', async () => {
    await tenantContext.run({ tenantId: a.tenantId }, async () => {
      const all = await prisma.customer.findMany(); // "esqueceu" o filtro de empresa
      expect(all.every((c) => c.tenantId === a.tenantId)).toBe(true);
      expect(all.some((c) => c.id === custA)).toBe(true);
      expect(await prisma.customer.findUnique({ where: { id: custB } })).toBeNull();
      expect((await prisma.customer.updateMany({ where: { id: custB }, data: { name: 'invadido' } })).count).toBe(0);
      expect((await prisma.customer.deleteMany({ where: { id: custB } })).count).toBe(0);
      await expect(prisma.customer.create({ data: { tenantId: b.tenantId, name: 'Plantado na B' } })).rejects.toThrow();
      // Dentro de transação também
      await prisma.tx(async (tx) => {
        expect(await tx.customer.findUnique({ where: { id: custB } })).toBeNull();
        const n = await tx.$executeRaw`UPDATE customers SET "name" = 'invadido' WHERE "id" = ${custB}`;
        expect(n).toBe(0);
      });
    });
    const intact = await prisma.customer.findUnique({ where: { id: custB } });
    expect(intact?.name).toBe('Cliente da B');
  });

  it('sem empresa marcada (login, plataforma, webhooks, rotinas) o acesso continua normal', async () => {
    const both = await prisma.customer.findMany({ where: { id: { in: [custA, custB] } } });
    expect(both).toHaveLength(2);
  });

  it('pela API, uma empresa continua sem acesso ao cadastro da outra', async () => {
    expect((await a.api.get(`/customers/${custB}`)).status).toBe(404);
    expect((await a.api.patch(`/customers/${custB}`, { name: 'Nome alterado' })).status).toBe(404);
  });
});
