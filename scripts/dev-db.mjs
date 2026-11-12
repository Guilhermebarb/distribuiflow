// Banco local SEM Docker: PostgreSQL compilado para WASM (PGlite) exposto via protocolo Postgres.
// Uso: npm run db:start  → postgresql://postgres:postgres@127.0.0.1:54320/postgres
//
// LIMITAÇÃO: o PGlite tem uma única conexão de backend. O multiplexador enfileira consultas,
// então o Prisma DEVE usar connection_limit=1 (já presente no .env.example). Isso serializa
// transações — adequado para desenvolvimento/testes, NÃO para homologação/produção.
// Para um PostgreSQL real use o docker-compose.yml (porta 5432).
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export async function startDb({ dataDir, port }) {
  if (dataDir !== 'memory://') mkdirSync(dataDir, { recursive: true });
  const db = await PGlite.create(dataDir);
  const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 20 });
  await server.start();
  return {
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable&connection_limit=1&pgbouncer=true`,
    stop: async () => { await server.stop(); await db.close(); },
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
if (isMain) {
  const port = Number(process.env.DEV_DB_PORT ?? 54320);
  const dataDir = process.env.DEV_DB_DIR ?? resolve(process.cwd(), '.pgdata');
  const { url, stop } = await startDb({ dataDir, port });
  console.log(`[db] PGlite pronto em ${url}`);
  const shutdown = async () => { await stop(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
