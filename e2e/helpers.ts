import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';

export const API = process.env.E2E_API_URL ?? 'http://localhost:3333/api';
/** Versão dos termos aceita no cadastro (a API recusa versão desatualizada). */
const TERMS_VERSION = process.env.E2E_TERMS_VERSION ?? '2026-11-14';

export interface Company { email: string; password: string; token: string; tenantId: string }

export async function call<T = any>(token: string, path: string, body?: unknown, method?: string): Promise<T> {
  const r = await fetch(API + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', 'x-client': 'api', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await r.json().catch(() => null);
  if (r.status >= 300) throw new Error(`${method ?? 'POST'} ${path} → ${r.status} ${JSON.stringify(data)}`);
  return data as T;
}

export async function createCompany(): Promise<Company> {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const email = `e2e-${id}@teste.local`;
  const password = 'Senha123forte';
  const r = await fetch(`${API}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client': 'api' },
    body: JSON.stringify({ company: { legalName: `Distribuidora E2E ${id}` }, owner: { name: 'Dono E2E', email, password }, termsVersion: TERMS_VERSION }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await r.json();
  if (r.status !== 201) throw new Error(`Cadastro falhou: ${r.status} ${JSON.stringify(body)}`);
  return { email, password, token: body.token, tenantId: body.tenantId };
}

export function company(): Company {
  return JSON.parse(readFileSync(join(__dirname, '.e2e-company.json'), 'utf8'));
}

/** Produto com código de barras e estoque, para vender no PDV. */
export async function productWithStock(c: Company, price = '5.00') {
  const sku = `E2E-${Date.now().toString(36).toUpperCase()}`;
  const barcode = `789${Math.floor(Math.random() * 1e10).toString().padStart(10, '0')}`;
  const p = await call(c.token, '/products', { sku, description: `Refrigerante cola lata ${sku}`, baseUnit: 'UN', costPrice: '2.00', salePrice: price, ncm: '22021000', barcodes: [barcode] });
  await call(c.token, '/stock/adjustments', { productId: p.id, type: 'ADJUSTMENT_IN', quantity: '50', reason: 'Estoque inicial do teste' });
  return { id: p.id as string, sku, barcode, description: p.description as string };
}

export async function loginUi(page: Page, c: Company) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(c.email);
  await page.getByLabel('Senha').fill(c.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/(boas-vindas|dashboard)/);
}
