/**
 * Sugestão de NCM pelo tipo de bebida (quando nenhuma base informa o NCM do produto).
 * Só categorias com NCM inequívoco na TIPI; o resultado é SEMPRE uma sugestão a confirmar com o contador.
 * A ordem importa: regras mais específicas primeiro (ex.: "água tônica" é refrigerante, não água mineral).
 * As regras são escritas sem acento: a descrição é normalizada antes (o \b do JavaScript não reconhece letras acentuadas).
 */
const RULES: { re: RegExp; ncm: string; label: string }[] = [
  { re: /\bgelo\b/, ncm: '22019000', label: 'gelo' },
  { re: /\b(tonica|refri|refrigerante|guarana|soda|cola|pepsi|fanta|sprite|sukita)\b/, ncm: '22021000', label: 'refrigerante' },
  { re: /\b(cerveja|chopp?e?|pilsen|lager|malzbier|puro malte|ipa|stout|weiss|witbier)\b/, ncm: '22030000', label: 'cerveja' },
  { re: /\b(espumante|champagne|champanhe|prosecco|frisante|cava)\b/, ncm: '22041090', label: 'espumante' },
  { re: /\bvinho\b/, ncm: '22042100', label: 'vinho' },
  { re: /\b(vodka|vodca)\b/, ncm: '22086000', label: 'vodca' },
  { re: /\b(cachaca|aguardente de cana|pinga|rum)\b/, ncm: '22084000', label: 'cachaça/rum' },
  { re: /\b(gin|genebra)\b/, ncm: '22085000', label: 'gim' },
  { re: /\blicor\b/, ncm: '22087000', label: 'licor' },
  { re: /\bagua\b(?!.*\bcoco\b)/, ncm: '22011000', label: 'água mineral' },
];

const COMBINING_MARKS = new RegExp('[\\u0300-\\u036f]', 'g');

export function suggestNcm(description: string | null | undefined): { ncm: string; label: string } | null {
  const d = String(description ?? '').normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase();
  if (!d.trim()) return null;
  const r = RULES.find((x) => x.re.test(d));
  return r ? { ncm: r.ncm, label: r.label } : null;
}

/** 22030000 → 2203.00.00 */
export const formatNcm = (n: string) => (/^\d{8}$/.test(n) ? `${n.slice(0, 4)}.${n.slice(4, 6)}.${n.slice(6)}` : n);
