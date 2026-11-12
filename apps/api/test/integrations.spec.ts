/**
 * Integrações: consulta CNPJ/CEP (serviço externo simulado) e conciliação bancária por OFX.
 */
import { LookupService } from '../src/modules/integrations/lookup.service';
import { parseOfx, parseOfxDate } from '../src/modules/integrations/ofx';
import { Api, app, raw, registerCompany, startApp } from './helpers';

const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

function ofx(lines: { fitId: string; date: string; amount: string; memo: string }[], balance?: { amount: string; date: string }) {
  return `OFXHEADER:100
DATA:OFXSGML
VERSION:102
ENCODING:USASCII
CHARSET:1252

<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20261112<LANGUAGE>POR</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS><CURDEF>BRL
<BANKACCTFROM><BANKID>0001<ACCTID>123456-7<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261101<DTEND>20261130
${lines.map((l) => `<STMTTRN><TRNTYPE>${l.amount.startsWith('-') ? 'DEBIT' : 'CREDIT'}<DTPOSTED>${l.date}120000[-3:BRT]<TRNAMT>${l.amount}<FITID>${l.fitId}<MEMO>${l.memo}</STMTTRN>`).join('\n')}
</BANKTRANLIST>
${balance ? `<LEDGERBAL><BALAMT>${balance.amount}<DTASOF>${balance.date}</LEDGERBAL>` : ''}
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
}

const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '');

describe('Integrações', () => {
  beforeAll(async () => { await startApp(); });
  afterAll(async () => { await app.close(); });

  describe('Parser OFX', () => {
    it('lê OFX 1.x (SGML) com vírgula decimal, fuso e FITID repetido', () => {
      const s = parseOfx(ofx([
        { fitId: 'A1', date: '20261105', amount: '-35,90', memo: 'TARIFA PACOTE' },
        { fitId: 'A1', date: '20261106', amount: '1.250,00', memo: 'PIX RECEBIDO' },
      ], { amount: '1214.10', date: '20261130' }));
      expect(s.bankId).toBe('0001');
      expect(s.transactions.map((t) => t.amount)).toEqual(['-35.90', '1250.00']);
      expect(s.transactions[1].fitId).toBe('A1#1');
      expect(s.ledgerBalance).toBe('1214.10');
      expect(s.transactions[0].postedAt.toISOString()).toBe('2026-11-05T15:00:00.000Z');
    });

    it('lê OFX 2.x (XML) e datas sem horário', () => {
      const xml = `<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL</CURDEF><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261103</DTPOSTED><TRNAMT>-10.00</TRNAMT><FITID>X9</FITID><NAME>Boleto &amp; cia</NAME></STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
      const s = parseOfx(xml);
      expect(s.transactions[0]).toMatchObject({ fitId: 'X9', amount: '-10.00', description: 'Boleto & cia' });
      expect(parseOfxDate('20261103')!.toISOString()).toBe('2026-11-03T15:00:00.000Z');
      // Saldo "do dia" sem hora vale no fim do dia (Brasília), não ao meio-dia
      expect(parseOfxDate('20261103', { endOfDay: true })!.toISOString()).toBe('2026-11-04T02:59:59.000Z');
    });

    it('rejeita arquivo que não é OFX', () => {
      expect(() => parseOfx('nome;valor\nx;1')).toThrow();
    });
  });

  describe('Conciliação bancária', () => {
    let api: Api;
    let bankId: string;
    const today = new Date();
    const d = ymd(today);

    beforeAll(async () => {
      api = (await registerCompany(undefined, undefined, 'pro')).api;
      const accounts = (await api.get('/finance/accounts')).body;
      bankId = accounts.find((a: any) => a.type === 'BANK').id;
      // Movimentos do sistema: recebimento de 500 e pagamento de 105 (com juros)
      const due = new Date(Date.now() + 5 * 86400_000).toISOString();
      const rec = await api.post('/finance/receivables', { description: 'Venda a prazo', amount: '500', firstDueDate: due });
      await api.post(`/finance/titles/receivables/${rec.body[0].id}/settle`, { accountId: bankId, principal: '500' });
      const pay = await api.post('/finance/payables', { description: 'Fornecedor', amount: '100', firstDueDate: due });
      await api.post(`/finance/titles/payables/${pay.body[0].id}/settle`, { accountId: bankId, principal: '100', interest: '5' });
      // Dois movimentos de mesmo valor (ambíguo)
      for (const n of [1, 2]) {
        const r = await api.post('/finance/receivables', { description: `Avulso ${n}`, amount: '80', firstDueDate: due });
        await api.post(`/finance/titles/receivables/${r.body[0].id}/settle`, { accountId: bankId, principal: '80' });
      }
    });

    it('importa, concilia automaticamente o inequívoco e não duplica na reimportação', async () => {
      const file = ofx([
        { fitId: 'F1', date: d, amount: '500.00', memo: 'PIX RECEBIDO CLIENTE' },
        { fitId: 'F2', date: d, amount: '-105.00', memo: 'PAGAMENTO BOLETO' },
        { fitId: 'F3', date: d, amount: '-12.50', memo: 'TARIFA DOC' },
        { fitId: 'F4', date: d, amount: '80.00', memo: 'TED RECEBIDA' },
        { fitId: 'F5', date: d, amount: '30.00', memo: 'ESTORNO DESCONHECIDO' },
      ], { amount: '622.50', date: d });
      const r = await api.post('/finance/reconciliation/import', { accountId: bankId, fileName: 'extrato.ofx', content: file });
      expect(r.status).toBe(201);
      expect(r.body.linesImported).toBe(5);
      expect(r.body.linesAutoMatched).toBe(2); // F1 e F2; F4 é ambíguo (dois movimentos de 80)
      const again = await api.post('/finance/reconciliation/import', { accountId: bankId, fileName: 'extrato.ofx', content: file });
      expect(again.body.linesImported).toBe(0);
      expect(again.body.linesDuplicated).toBe(5);
      // Importar extrato não altera saldo
      expect((await api.get('/finance/accounts')).body.find((a: any) => a.id === bankId).balance).toBe('555');
    });

    it('associação manual, divergência de valor, ignorar e registrar lançamento faltante', async () => {
      const lines = (await api.get(`/finance/reconciliation/lines?accountId=${bankId}&status=UNMATCHED`)).body;
      const byFit = (f: string) => lines.find((l: any) => l.fitId === f);
      const sug = (await api.get(`/finance/reconciliation/lines/${byFit('F4').id}/suggestions`)).body;
      expect(sug.filter((s: any) => s.sameAmount)).toHaveLength(2);
      const mismatch = await api.post(`/finance/reconciliation/lines/${byFit('F5').id}/match`, { bankMovementId: sug[0].id });
      expect(mismatch.body.code).toBe('AMOUNT_MISMATCH');
      expect((await api.post(`/finance/reconciliation/lines/${byFit('F4').id}/match`, { bankMovementId: sug[0].id })).status).toBe(200);
      expect((await api.post(`/finance/reconciliation/lines/${byFit('F5').id}/ignore`, { reason: 'Estorno do próprio banco, já devolvido' })).status).toBe(200);

      const cats = (await api.get('/finance/categories')).body;
      const fees = cats.find((c: any) => c.kind === 'EXPENSE' && c.name === 'Impostos e taxas');
      const reg = await api.post(`/finance/reconciliation/lines/${byFit('F3').id}/register`, { categoryId: fees.id, description: 'Tarifa bancária DOC' });
      expect(reg.status).toBe(200);
      expect(reg.body.matchMode).toBe('CREATED');
      // A tarifa entrou no saldo e no resultado gerencial
      expect((await api.get('/finance/accounts')).body.find((a: any) => a.id === bankId).balance).toBe('542.5');
      const tomorrow = new Date(Date.now() + 2 * 86400_000).toISOString();
      const dre = (await api.get(`/finance/management-result?to=${tomorrow}`)).body;
      expect(dre.expensesByCategory.find((e: any) => e.category === 'Impostos e taxas').amount).toBe('12.5');

      const sum = (await api.get(`/finance/reconciliation/summary?accountId=${bankId}`)).body;
      expect(sum.unmatched).toBe(0);
      expect(sum.matched).toBe(4);
      expect(sum.ignored).toBe(1);
      expect(sum.systemMovementsNotInStatement).toBe(1); // o segundo recebimento de 80
      expect(sum.balanceCheck.difference).toBe('80'); // banco 622,50 × sistema 542,50 → falta o recebimento ausente do extrato
    });

    it('linha gerada por registro não pode ser simplesmente desfeita; outra empresa não acessa', async () => {
      const lines = (await api.get(`/finance/reconciliation/lines?accountId=${bankId}`)).body;
      const created = lines.find((l: any) => l.matchMode === 'CREATED');
      expect((await api.post(`/finance/reconciliation/lines/${created.id}/unmatch`)).body.code).toBe('LINE_CREATED_ENTRY');
      const manual = lines.find((l: any) => l.matchMode === 'MANUAL');
      expect((await api.post(`/finance/reconciliation/lines/${manual.id}/unmatch`)).status).toBe(200);

      const other = (await registerCompany(undefined, undefined, 'pro')).api;
      expect((await other.get(`/finance/reconciliation/lines?accountId=${bankId}`)).status).toBe(404);
      expect((await other.post(`/finance/reconciliation/lines/${manual.id}/ignore`, { reason: 'invasão' })).status).toBe(404);
    });
  });

  describe('Consulta CNPJ e CEP', () => {
    let lookup: LookupService;
    let original: LookupService['fetcher'];
    beforeAll(() => { lookup = app.get(LookupService); original = lookup.fetcher; });
    afterEach(() => { lookup.fetcher = original; });

    it('mapeia dados da empresa e descarta o quadro societário', async () => {
      const calls: string[] = [];
      lookup.fetcher = (url) => {
        calls.push(String(url));
        return json(200, {
          cnpj: '11222333000181', razao_social: 'DISTRIBUIDORA EXEMPLO LTDA', nome_fantasia: 'EXEMPLO BEBIDAS', descricao_situacao_cadastral: 'ATIVA',
          cep: '30140071', descricao_tipo_de_logradouro: 'AVENIDA', logradouro: 'AFONSO PENA', numero: '1000', bairro: 'CENTRO', municipio: 'BELO HORIZONTE', uf: 'MG',
          ddd_telefone_1: '3133334444', email: 'CONTATO@EXEMPLO.COM.BR', cnae_fiscal: 4635499, cnae_fiscal_descricao: 'Comércio atacadista de bebidas',
          opcao_pelo_simples: true, qsa: [{ nome_socio: 'FULANO DE TAL', cnpj_cpf_do_socio: '***123456**' }],
        });
      };
      const r = await raw().get('/api/lookup/cnpj/11222333000181');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ legalName: 'DISTRIBUIDORA EXEMPLO LTDA', tradeName: 'EXEMPLO BEBIDAS', active: true, email: 'contato@exemplo.com.br', address: { street: 'AVENIDA AFONSO PENA', city: 'BELO HORIZONTE', state: 'MG', zipCode: '30140071' } });
      expect(JSON.stringify(r.body)).not.toContain('FULANO');
      await raw().get('/api/lookup/cnpj/11222333000181');
      expect(calls).toHaveLength(1); // segunda consulta veio do cache
    });

    it('CNPJ inválido, inexistente e serviço fora do ar', async () => {
      expect((await raw().get('/api/lookup/cnpj/11222333000180')).body.code).toBe('INVALID_CNPJ');
      lookup.fetcher = () => json(404, { message: 'not found' });
      expect((await raw().get('/api/lookup/cnpj/11444777000161')).body.code).toBe('CNPJ_NOT_FOUND');
      lookup.fetcher = () => Promise.reject(Object.assign(new Error('timeout'), { name: 'AbortError' }));
      const down = await raw().get('/api/lookup/cnpj/45723174000110');
      expect(down.status).toBe(422);
      expect(down.body.code).toBe('LOOKUP_UNAVAILABLE');
    });

    it('CEP usa ViaCEP e cai para BrasilAPI quando o primeiro falha', async () => {
      lookup.fetcher = (url) => (String(url).includes('viacep') ? Promise.reject(new Error('ECONNRESET')) : json(200, { cep: '01001000', state: 'SP', city: 'São Paulo', neighborhood: 'Sé', street: 'Praça da Sé', ibge: { city: '3550308' } }));
      const r = await raw().get('/api/lookup/cep/01001-000');
      expect(r.body).toMatchObject({ zipCode: '01001000', street: 'Praça da Sé', city: 'São Paulo', state: 'SP', source: 'BrasilAPI' });
      lookup.fetcher = () => json(200, { erro: true });
      expect((await raw().get('/api/lookup/cep/99999999')).body.code).toBe('CEP_NOT_FOUND');
      expect((await raw().get('/api/lookup/cep/123')).body.code).toBe('INVALID_CEP');
    });
  });
});
