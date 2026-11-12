/**
 * Exporta a especificação OpenAPI para docs/api/openapi.json (não precisa de banco).
 * Uso: npm run openapi -w @distribuiflow/api
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../src/app.module';
import { buildOpenApi } from '../src/bootstrap';

async function main() {
  process.env.DATABASE_URL ??= 'postgresql://x:x@127.0.0.1:1/x';
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api');
  const doc = buildOpenApi(app);
  const out = resolve(__dirname, '../../../docs/api/openapi.json');
  mkdirSync(resolve(out, '..'), { recursive: true });
  writeFileSync(out, JSON.stringify(doc, null, 2));
  const ops = Object.values(doc.paths).reduce((a, p) => a + Object.keys(p as object).length, 0);
  console.log(`OpenAPI exportado: ${out} (${Object.keys(doc.paths).length} caminhos, ${ops} operações)`);
  await app.close();
}
main();
