import { isValidCnpj, isValidCpf, maskDocument } from '../src/common/br';
import { parseCsv, toCsv } from '../src/common/csv';
import { splitInstallments } from '../src/common/money';

describe('unit — utilitários', () => {
  it('parcelamento sem perda de centavos', () => {
    expect(splitInstallments('100', 3).map(String)).toEqual(['33.33', '33.33', '33.34']);
    expect(splitInstallments('0.05', 2).map(String)).toEqual(['0.02', '0.03']);
  });

  it('valida CPF/CNPJ e mascara CPF', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-80')).toBe(false);
    expect(maskDocument('52998224725')).toBe('***.982.247-**');
  });

  it('CSV com aspas, ; e proteção contra injeção de fórmula', () => {
    const rows = parseCsv('sku;descricao\n"A1";"Caixa ""grande""; 24un"\nB2;Simples');
    expect(rows).toEqual([{ sku: 'A1', descricao: 'Caixa "grande"; 24un' }, { sku: 'B2', descricao: 'Simples' }]);
    const out = toCsv([{ a: '=HYPERLINK("x")', b: '-10.5' }], [{ key: 'a', label: 'a' }, { key: 'b', label: 'b' }]);
    expect(out).toContain(`"'=HYPERLINK(""x"")"`);
    expect(out).toContain('-10.5');
  });
});

describe('unit — e-mail', () => {
  const { MailService } = require('../src/modules/auth/mail.service');
  const prev = { ...process.env };
  afterEach(() => { process.env = { ...prev }; });

  it('SMTP envia com remetente configurado e não lança erro se o servidor falhar', async () => {
    process.env.MAIL_PROVIDER = 'smtp';
    process.env.SMTP_HOST = 'smtp.teste.local';
    process.env.MAIL_FROM = 'nao-responda@empresa.com.br';
    const svc = new MailService();
    const sent: any[] = [];
    let transport: any = { sendMail: async (m: any) => { sent.push(m); } };
    svc['smtp'] = () => transport;
    await svc.send('cliente@exemplo.com', 'Assunto', 'Corpo');
    expect(sent[0]).toMatchObject({ from: 'nao-responda@empresa.com.br', to: 'cliente@exemplo.com', subject: 'Assunto', text: 'Corpo' });
    transport = { sendMail: async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); } };
    await expect(svc.send('a@b.com', 'S', 'C')).resolves.toBeUndefined();
    expect(svc.outbox).toHaveLength(0);
  });

  it('provider desconhecido é recusado', async () => {
    process.env.MAIL_PROVIDER = 'pombo';
    await expect(new MailService().send('a@b.com', 's', 'c')).rejects.toThrow('não suportado');
  });
});
