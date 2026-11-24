import { defineConfig, devices } from '@playwright/test';

/**
 * Testes de ponta a ponta (navegador de verdade) dos fluxos críticos: login, PDV e fechamento de caixa.
 *
 * Precisa de um banco PostgreSQL EXCLUSIVO para testes (E2E_DATABASE_URL), já com as migrações.
 * Sobe sozinho a API (apps/api/dist) e a web (next start) já construídas:
 *   npm run build && E2E_DATABASE_URL=postgresql://... npm run e2e
 * Se a API (3333) e a web (3000) já estiverem rodando, reaproveita (fora do CI).
 */
const db = process.env.E2E_DATABASE_URL;
const CI = !!process.env.CI;

export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: CI ? 1 : 0,
  reporter: CI ? [['list'], ['html', { open: 'never', outputFolder: '../playwright-report' }]] : 'list',
  outputDir: '../test-results',
  globalSetup: './global-setup.ts',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node apps/api/dist/main.js',
      cwd: '..',
      url: 'http://localhost:3333/api/health',
      reuseExistingServer: !CI,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test', PORT: '3333', DATABASE_URL: db ?? '', WEB_ORIGIN: 'http://localhost:3000', COOKIE_SECURE: 'false',
        THROTTLE_DISABLED: 'true', PIX_PROVIDER: 'sandbox', PIX_WEBHOOK_SECRET: 'segredo-de-teste-com-tamanho-suficiente',
        FISCAL_PROVIDER: 'test', MAIL_PROVIDER: 'log', APP_PUBLIC_URL: 'http://localhost:3000',
      },
    },
    {
      command: 'npm run start -w @distribuiflow/web',
      cwd: '..',
      url: 'http://localhost:3000/login',
      reuseExistingServer: !CI,
      timeout: 120_000,
      env: { API_INTERNAL_URL: 'http://localhost:3333' },
    },
  ],
});
