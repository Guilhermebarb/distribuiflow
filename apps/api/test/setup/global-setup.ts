import { execSync, spawn } from 'node:child_process';
import { resolve } from 'node:path';

const TEST_ENV = {
  NODE_ENV: 'test',
  THROTTLE_DISABLED: 'true',
  PIX_PROVIDER: 'sandbox',
  PIX_WEBHOOK_SECRET: 'segredo-de-teste-com-tamanho-suficiente',
  FISCAL_PROVIDER: 'test',
  MAIL_PROVIDER: 'log',
};

/**
 * Banco da suíte:
 *  - TEST_DATABASE_URL definido → PostgreSQL REAL (CI, Docker ou instalação local). Recomendado:
 *    é o único modo que exercita concorrência real (várias conexões, SELECT … FOR UPDATE).
 *  - caso contrário → PGlite em memória (conexão única), útil quando não há PostgreSQL disponível.
 */
export default async function globalSetup() {
  const apiDir = resolve(__dirname, '../..');
  let url = process.env.TEST_DATABASE_URL;
  if (url) {
    process.stdout.write(`\n[testes] PostgreSQL real: ${url.replace(/\/\/[^@]*@/, '//***@')}\n`);
  } else {
    const port = 54329;
    const root = resolve(apiDir, '../..');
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
    url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable&connection_limit=1&pgbouncer=true`;
    process.stdout.write('\n[testes] PGlite em memória (conexão única — concorrência real NÃO exercitada)\n');
  }
  Object.assign(process.env, { DATABASE_URL: url, ...TEST_ENV });
  execSync('npx prisma migrate deploy', { cwd: apiDir, env: process.env, stdio: 'pipe' });
}
