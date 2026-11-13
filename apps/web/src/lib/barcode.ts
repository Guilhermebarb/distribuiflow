/**
 * Códigos de barras em SVG, sem dependências: EAN-13 (códigos de 13 dígitos com dígito verificador válido)
 * e Code 128 B (qualquer outro texto, ex.: SKU).
 */
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function ean13Valid(code: string) {
  if (!/^\d{13}$/.test(code)) return false;
  const d = code.split('').map(Number);
  const sum = d.slice(0, 12).reduce((a, n, i) => a + n * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === d[12];
}

/** Sequência de módulos (1 = barra) do EAN-13. */
export function ean13Bits(code: string) {
  const d = code.split('').map(Number);
  const par = PARITY[d[0]];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  return bits + '101';
}

// Larguras (barra, espaço, ...) dos símbolos 0–106 do Code 128.
const C128 = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 ' +
  '221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 ' +
  '231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 ' +
  '314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 ' +
  '114131 311141 411131 211412 211214 211232 2331112'
).split(' ');

/** Sequência de módulos do Code 128 B (caracteres ASCII 32–126). */
export function code128Bits(text: string) {
  const vals = [104];
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    vals.push(c >= 32 && c <= 126 ? c - 32 : 31 /* '?' */);
  }
  const check = vals.reduce((a, v, i) => a + v * (i === 0 ? 1 : i), 0) % 103;
  let bits = '';
  for (const v of [...vals, check, 106]) {
    C128[v].split('').forEach((w, i) => { bits += (i % 2 ? '0' : '1').repeat(Number(w)); });
  }
  return bits;
}

/** SVG do código (escala livre: ocupa 100% da largura e altura do contêiner). */
export function barcodeSvg(code: string) {
  const isEan = ean13Valid(code);
  const bits = isEan ? ean13Bits(code) : code128Bits(code);
  const quiet = isEan ? 9 : 10;
  const w = bits.length + quiet * 2;
  let rects = '';
  for (let i = 0; i < bits.length; ) {
    if (bits[i] !== '1') { i++; continue; }
    let j = i;
    while (bits[j] === '1') j++;
    rects += `<rect x="${i + quiet}" y="0" width="${j - i}" height="40"/>`;
    i = j;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} 40" preserveAspectRatio="none" shape-rendering="crispEdges" style="width:100%;height:100%;display:block"><g fill="#000">${rects}</g></svg>`;
}
