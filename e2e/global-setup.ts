import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCompany } from './helpers';

/** Cria uma empresa nova para a rodada (dados isolados de outras rodadas no mesmo banco). */
export default async function globalSetup() {
  const company = await createCompany();
  writeFileSync(join(__dirname, '.e2e-company.json'), JSON.stringify(company));
}
