/**
 * Conversão de embalagens para a unidade base usando aritmética de ponto fixo (BigInt),
 * sem passar por ponto flutuante. Quantidades em unidade base têm no máximo 3 casas decimais;
 * fatores têm no máximo 6 casas decimais.
 */
const QTY_SCALE = 3;
const FACTOR_SCALE = 6;

function toFixedBig(value: string | number, scale: number): bigint {
  const s = typeof value === 'number' ? numberToPlainString(value) : value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`Valor numérico inválido: ${value}`);
  const neg = s.startsWith('-');
  const [int, frac = ''] = (neg ? s.slice(1) : s).split('.');
  if (frac.length > scale && /[1-9]/.test(frac.slice(scale))) {
    throw new Error(`Valor ${value} excede ${scale} casas decimais`);
  }
  const big = BigInt(int + frac.padEnd(scale, '0').slice(0, scale));
  return neg ? -big : big;
}

function numberToPlainString(n: number): string {
  if (!Number.isFinite(n)) throw new Error('Número inválido');
  return n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
}

function fromFixedBig(v: bigint, scale: number): string {
  const neg = v < 0n;
  const abs = (neg ? -v : v).toString().padStart(scale + 1, '0');
  const int = abs.slice(0, abs.length - scale);
  const frac = abs.slice(abs.length - scale).replace(/0+$/, '');
  return `${neg ? '-' : ''}${int}${frac ? '.' + frac : ''}`;
}

/** Converte uma quantidade em embalagem para a unidade base. Ex.: 10 CX × 24 = "240". */
export function toBaseQuantity(quantity: string | number, factor: string | number): string {
  const q = toFixedBig(quantity, QTY_SCALE);
  const f = toFixedBig(factor, FACTOR_SCALE);
  if (f <= 0n) throw new Error('Fator de conversão deve ser maior que zero');
  const product = q * f; // escala 3 + 6 = 9
  const divisor = 10n ** BigInt(FACTOR_SCALE);
  if (product % divisor !== 0n) {
    throw new Error('A conversão gera fração da unidade base com mais de 3 casas decimais');
  }
  return fromFixedBig(product / divisor, QTY_SCALE);
}

/** Soma quantidades decimais (string) sem ponto flutuante. */
export function addQuantities(...values: (string | number)[]): string {
  return fromFixedBig(values.reduce<bigint>((acc, v) => acc + toFixedBig(v, QTY_SCALE), 0n), QTY_SCALE);
}
