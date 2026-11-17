/** Moldura HTML dos e-mails: botão no primeiro link, texto escapado, rodapé de suporte. */
import { writeFileSync } from 'node:fs';
import { buttonLabel, renderEmailHtml } from '../src/common/email-template';

describe('E-mails com a marca', () => {
  it('transforma o texto em HTML seguro, com botão no primeiro link', () => {
    const html = renderEmailHtml('DistribuiFlow — redefinição de senha',
      'Para redefinir sua senha acesse: https://app.distribuiflow.tech/redefinir-senha?token=abc123\nO link expira em 30 minutos.\n\nSe não foi você, ignore este e-mail. <script>alert(1)</script>');
    expect(html).toContain('>Redefinição de senha</h1>');
    expect(html).toContain('href="https://app.distribuiflow.tech/redefinir-senha?token=abc123"');
    expect(html).toContain('Criar nova senha');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('suporte@distribuiflow.tech');
    expect(html).toContain('wa.me/5561993652073');
    if (process.env.EMAIL_PREVIEW) writeFileSync(process.env.EMAIL_PREVIEW, html);
  });

  it('sem link, sem botão; parágrafos e quebras preservados', () => {
    const html = renderEmailHtml('Aviso', 'Linha 1\nLinha 2\n\nParágrafo 2');
    expect(html).not.toContain('border-radius:10px;background');
    expect(html).toContain('Linha 1<br>Linha 2');
    expect((html.match(/<p style/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  it('nomeia o botão pelo destino', () => {
    expect(buttonLabel('https://www.asaas.com/i/123')).toBe('Ver e pagar a fatura');
    expect(buttonLabel('https://app.distribuiflow.tech/plataforma#saude')).toBe('Abrir o painel da plataforma');
    expect(buttonLabel('https://app.distribuiflow.tech/vendas')).toBe('Abrir o DistribuiFlow');
  });
});
