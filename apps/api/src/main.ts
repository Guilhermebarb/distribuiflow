import 'reflect-metadata';
import { existsSync } from 'node:fs';
if (existsSync('.env')) process.loadEnvFile('.env');
import { createApp } from './bootstrap';

async function main() {
  for (const key of ['DATABASE_URL']) {
    if (!process.env[key]) throw new Error(`Variável de ambiente obrigatória ausente: ${key}`);
  }
  if (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'true') {
    throw new Error('Em produção COOKIE_SECURE deve ser true (HTTPS obrigatório)');
  }
  const app = await createApp();
  const port = Number(process.env.PORT ?? 3333);
  await app.listen(port);
  process.stdout.write(JSON.stringify({ level: 'info', msg: `DistribuiFlow API ouvindo em http://localhost:${port}/api (docs: /api/docs)` }) + '\n');
}
main();
