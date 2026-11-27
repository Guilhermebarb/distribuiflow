/** Bloqueio de senhas fracas/vazadas (lista local, sem serviço externo). */
import { weakPasswordReason } from '../src/common/passwords';

describe('Senhas fracas', () => {
  it.each(['senha123', 'Senha@2024', 'brasil2025', 'Flamengo1', 'abcd1234', 'aaaa1111', 'distribuiflow1', 'admin0000', 'Qwerty123'])('recusa %s', (p) => {
    expect(weakPasswordReason(p)).not.toBeNull();
  });
  it.each(['Cerveja-Gelada-77x', 'xk29mq7pl', 'Deposito do Ze 1988!', 'amarelo4banana'])('aceita %s', (p) => {
    expect(weakPasswordReason(p)).toBeNull();
  });
  it('recusa a senha que contém o próprio e-mail', () => {
    expect(weakPasswordReason('joaosilva9', { email: 'joaosilva@loja.com' })).not.toBeNull();
  });
});
