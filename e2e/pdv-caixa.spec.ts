import { expect, test } from '@playwright/test';
import { call, createCompany, loginUi, productWithStock } from './helpers';

test.describe.serial('PDV e caixa', () => {
  test('abre o caixa, vende pelo código de barras em dinheiro e fecha o caixa', async ({ page }) => {
    // Empresa nova a cada tentativa: uma repetição não encontra o caixa da tentativa anterior aberto.
    const c = await createCompany();
    const prod = await productWithStock(c, '5.00');
    await loginUi(page, c);

    // Abrir caixa pelo PDV
    await page.goto('/pdv');
    await expect(page.getByText('Caixa fechado').first()).toBeVisible();
    await page.getByLabel('Fundo de troco em dinheiro (R$)').fill('100');
    await page.getByRole('button', { name: 'Abrir caixa' }).click();

    // Venda: 2 unidades pelo código de barras (2*código)
    const search = page.getByPlaceholder(/Código de barras, SKU ou nome/);
    await expect(search).toBeVisible();
    await search.fill(`2*${prod.barcode}`);
    await search.press('Enter');
    await expect(page.getByText(prod.description)).toBeVisible();
    await expect(page.getByText('R$ 10,00').first()).toBeVisible();

    await page.getByRole('button', { name: /Pagamentos \(F8\)/ }).click();
    const pay = page.getByRole('dialog', { name: /Pagamentos/ });
    await pay.getByRole('button', { name: 'Dinheiro' }).click();
    await pay.getByRole('button', { name: /Adicionar pagamento/ }).click();
    await pay.getByRole('button', { name: 'Concluir' }).click();
    await page.getByRole('button', { name: /FINALIZAR VENDA/ }).click();
    await expect(page.getByRole('dialog', { name: /Venda #\d+ concluída/ })).toBeVisible();
    await page.getByRole('button', { name: /Nova venda/ }).click();

    // Estoque baixou
    const balance = await call(c.token, `/stock/balances?q=${prod.sku}`);
    expect(balance.items.find((b: any) => b.productId === prod.id).quantity).toBe('48');

    // Fechamento: esperado = 100 de fundo + 10 da venda
    await page.goto('/caixa');
    await expect(page.getByText('R$ 110,00').first()).toBeVisible();
    await page.getByRole('button', { name: 'Fechar caixa' }).click();
    const close = page.getByRole('dialog', { name: 'Fechamento de caixa' });
    await close.getByLabel('Dinheiro contado (R$)').fill('110');
    await close.getByRole('button', { name: 'Confirmar fechamento' }).click();
    await expect(close).toBeHidden();
    const sessions = await call(c.token, '/cash/sessions');
    const list = Array.isArray(sessions) ? sessions : sessions.data;
    expect(list[0].status).toBe('CLOSED');
  });
});
