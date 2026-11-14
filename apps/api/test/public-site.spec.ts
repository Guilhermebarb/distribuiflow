/** Site público: planos ativos sem login, só com dados de vitrine. */
import { app, raw, startApp } from './helpers';

describe('Site público — planos', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  it('lista os planos ativos sem login, sem identificadores internos', async () => {
    const r = await raw().get('/api/public/plans');
    expect(r.status).toBe(200);
    expect(r.body.trialDays).toBe(14);
    expect(r.body.plans.length).toBeGreaterThan(0);
    const p = r.body.plans[0];
    expect(Object.keys(p).sort()).toEqual(['code', 'features', 'maxUsers', 'name', 'priceMonthly']);
    const prices = r.body.plans.map((x: any) => Number(x.priceMonthly));
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });
});
