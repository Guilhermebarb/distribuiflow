import { expect, test } from '@playwright/test';
import { company, loginUi } from './helpers';

test.describe('Login', () => {
  test('senha errada mostra aviso e não entra', async ({ page }) => {
    const c = company();
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(c.email);
    await page.getByLabel('Senha').fill('SenhaErrada123');
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByText(/incorret|inválid/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test('entra, vê a empresa e sai', async ({ page }) => {
    const c = company();
    await loginUi(page, c);
    await expect(page.getByText('Distribuidora E2E').first()).toBeVisible();
    await page.getByRole('button', { name: 'Sair' }).first().click();
    await expect(page).toHaveURL(/\/login/);
  });

  test('sem login, telas internas mandam para o login', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);
  });
});
