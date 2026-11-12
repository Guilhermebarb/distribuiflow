import { execSync, spawn } from 'node:child_process';
import { resolve } from 'node:path';

/** Sobe um PostgreSQL (PGlite) em memória exclusivo para a suíte e aplica as migrações. */
export default async function globalSetup() {
  const port = 54329;
  const root = resolve(__dirname, '../../../..');
  const child = spawn(process.execPath, [resolve(root, 'scripts/dev-db.mjs')], {
    env: { ...process.env, DEV_DB_PORT: String(port), DEV_DB_DIR: 'memory://' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('Banco de testes não iniciou')), 60_000);
    child.stdout.on('data', (d) => { if (String(d).includes('pronto')) { clearTimeout(timer); ok(); } });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('exit', (code) => fail(new Error(`Banco de testes encerrou (${code})`)));
  });
  (globalThis as any).__DB_PROCESS__ = child;
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable&connection_limit=1&pgbouncer=true`;
  Object.assign(process.env, {
    DATABASE_URL: url,
    NODE_ENV: 'test',
    THROTTLE_DISABLED: 'true',
    PIX_PROVIDER: 'sandbox',
    PIX_WEBHOOK_SECRET: 'segredo-de-teste-com-tamanho-suficiente',
    FISCAL_PROVIDER: 'test',
    MAIL_PROVIDER: 'log',
  });
  execSync('npx prisma migrate deploy', { cwd: resolve(__dirname, '../..'), env: process.env, stdio: 'pipe' });
}
