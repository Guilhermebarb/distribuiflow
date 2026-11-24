import { expect, test } from '@playwright/test';
import { company, loginUi } from './helpers';

/**
 * Impressão direta por USB: a impressora é simulada (navigator.usb falso) e o teste confere que o
 * cupom sai em ESC/POS (inicializa, texto com acentos em CP850 e corte do papel).
 */
test('imprime o teste direto na térmica USB', async ({ page }) => {
  await page.addInitScript(() => {
    const sent: number[][] = [];
    (window as any).__usbSent = sent;
    const device = {
      opened: false,
      configuration: { interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, endpoints: [{ direction: 'in', type: 'bulk', endpointNumber: 1 }, { direction: 'out', type: 'bulk', endpointNumber: 2 }] }] }] },
      async open() { this.opened = true; },
      async selectConfiguration() {},
      async claimInterface() {},
      async selectAlternateInterface() {},
      async transferOut(ep: number, data: Uint8Array) { sent.push([ep, ...Array.from(data)]); return { status: 'ok', bytesWritten: data.length }; },
    };
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [device], requestDevice: async () => device, addEventListener: () => undefined } });
    localStorage.setItem('df:printer', JSON.stringify({ mode: 'usb', width: 80, autoPrint: false, drawerOnCash: false, baudRate: 9600, cut: true }));
  });
  await loginUi(page, company());
  await page.goto('/configuracoes?tab=operacao');
  await expect(page.getByText('Impressora deste computador')).toBeVisible();
  await page.getByRole('button', { name: 'Imprimir teste' }).click();
  await expect(page.getByText('Teste enviado')).toBeVisible();
  const sent: number[][] = await page.evaluate(() => (window as any).__usbSent);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent[0][0]).toBe(2); // endpoint de saída
  const bytes = sent.flatMap((s) => s.slice(1));
  expect(bytes.slice(0, 2)).toEqual([0x1b, 0x40]); // ESC @ (inicializa)
  expect(bytes).toContain(0x80); // "Ç" em CP850
  expect(bytes).toContain(0x56); // GS V (corte)
});
