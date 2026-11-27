/**
 * Bloqueio de senhas fracas e já vazadas (sem chamar serviço externo):
 *  - lista das senhas mais usadas em vazamentos públicos (variações com letras e números);
 *  - palavra comum + número óbvio (sequência, repetição ou ano), ex.: "senha2024", "brasil123";
 *  - sequências e repetições ("12345678", "aaaa1111", "abcd1234");
 *  - o nome do sistema ou o próprio e-mail dentro da senha.
 * Complementa as regras de tamanho (8+), letras e números.
 */
const COMMON = new Set([
  'password1', 'password123', 'passw0rd', 'qwerty123', 'qwerty12', 'abc12345', 'abcd1234', 'abc123456', 'a1b2c3d4', '1q2w3e4r', '1q2w3e4r5t', 'q1w2e3r4',
  'zaq12wsx', 'asdf1234', 'qwer1234', 'iloveyou1', 'welcome1', 'admin123', 'admin1234', 'administrador1', 'senha123', 'senha1234', 'senha12345', 'mudar123',
  'teste123', 'teste1234', 'brasil123', 'brasil2024', 'flamengo1', 'flamengo123', 'corinthians1', 'palmeiras1', 'saopaulo1', 'vasco123', 'gremio123',
  'mudar1234', 'trocar123', 'acesso123', 'usuario1', 'usuario123', 'cliente1', 'cliente123', 'loja1234', 'caixa123', 'caixa1234', 'deposito1', 'adega123',
  'bebidas1', 'bebidas123', 'cerveja1', 'cerveja123', 'mercado1', 'empresa1', 'empresa123', 'master123', 'super123', 'jesus123', 'deus1234', 'familia1',
  'amor1234', 'amorzinho1', 'princesa1', 'monkey123', 'dragon123', 'football1', 'baseball1', 'sunshine1', 'letmein1', 'trustno1', 'starwars1',
]);
const WORDS = ['senha', 'password', 'admin', 'administrador', 'teste', 'brasil', 'qwerty', 'mudar', 'trocar', 'acesso', 'usuario', 'cliente', 'loja', 'caixa',
  'deposito', 'adega', 'bebida', 'bebidas', 'cerveja', 'mercado', 'empresa', 'master', 'super', 'jesus', 'deus', 'familia', 'amor', 'flamengo', 'corinthians',
  'palmeiras', 'saopaulo', 'vasco', 'gremio', 'cruzeiro', 'botafogo', 'fluminense', 'santos', 'internacional', 'welcome', 'abc', 'abcd', 'asdf', 'qwer', 'zxcv'];

const strip = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const isSequence = (s: string) => {
  if (s.length < 4) return false;
  let up = true, down = true;
  for (let i = 1; i < s.length; i++) {
    const d = s.charCodeAt(i) - s.charCodeAt(i - 1);
    if (d !== 1) up = false;
    if (d !== -1) down = false;
  }
  return up || down;
};
const obviousNumber = (n: string) => !n || isSequence(n) || /^(\d)\1+$/.test(n) || /^(19|20)\d\d$/.test(n) || n.length <= 3;

/** Mensagem de erro quando a senha é fraca/vazada; null quando é aceitável. */
export function weakPasswordReason(password: string, ctx: { email?: string | null } = {}): string | null {
  const p = strip(password);
  if (COMMON.has(p)) return 'Essa senha aparece em vazamentos de dados. Escolha outra.';
  if (p.includes('distribuiflow')) return 'A senha não pode conter o nome do sistema.';
  const local = strip((ctx.email ?? '').split('@')[0] ?? '');
  if (local.length >= 4 && p.includes(local)) return 'A senha não pode conter o seu e-mail.';
  const letters = p.replace(/[^a-z]/g, '');
  const digits = p.replace(/[^0-9]/g, '');
  if (/^(.)\1+$/.test(letters) && /^(.)\1+$/.test(digits)) return 'Senha muito fácil de adivinhar. Misture letras e números diferentes.';
  if (isSequence(letters) && isSequence(digits)) return 'Senha muito fácil de adivinhar (sequência). Escolha outra.';
  if (WORDS.includes(letters) && obviousNumber(digits)) return 'Senha muito fácil de adivinhar (palavra comum + número). Escolha outra.';
  return null;
}
