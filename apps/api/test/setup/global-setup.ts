import { execSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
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

  // PostgreSQL real: a suíte inteira roda com um usuário SEM superpoderes, como em produção,
  // para que as regras por empresa (RLS) valham de verdade. Senha aleatória a cada execução.
  if (process.env.TEST_DATABASE_URL) {
    const user = 'df_app_test';
    const password = randomBytes(18).toString('hex');
    const sql = readFileSync(resolve(apiDir, '../../scripts/db-app-role.sql.tpl'), 'utf8').replace(/__APP_USER__/g, user).replace(/__APP_PASSWORD__/g, password);
    execSync(`npx prisma db execute --stdin --url "${url}"`, { cwd: apiDir, input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
    const appUrl = new URL(url);
    appUrl.username = user;
    appUrl.password = password;
    process.env.TEST_OWNER_DATABASE_URL = url;
    process.env.DATABASE_URL = appUrl.toString();
    process.stdout.write(`[testes] sistema conectado como "${user}" (sem superusuário: RLS ativo)\n`);
  }
}
