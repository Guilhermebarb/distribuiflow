/**
 * Gerador das artes do Instagram/X ("Balcão Vivo"): painel de LED do PDV, cupom fiscal, etiqueta de gôndola,
 * tela do sistema e Reels animados (MP4). Uso:
 *   node marketing/social/gerar.cjs marketing/social/mes1.json            (tudo)
 *   node marketing/social/gerar.cjs marketing/social/mes1.json --sem-reels (só as imagens)
 * Requer: sharp (já no projeto) e o ffmpeg do pacote Python imageio-ffmpeg (para os Reels).
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sharp = require(path.join(__dirname, '../../node_modules/sharp'));

const W = 1080, H = 1350, RH = 1920;
const C = { blue: '#2563EB', light: '#93C5FD', navy: '#0F172A', ink: '#04060B', yellow: '#FACC15', lime: '#A3E635', red: '#F43F5E', paper: '#FFFDF5', mute: '#CBD5E1' };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Quebra o texto em linhas pela largura aproximada da fonte. */
function wrap(text, fontSize, maxWidth, factor = 0.55) {
  const max = Math.max(4, Math.floor(maxWidth / (fontSize * factor)));
  const words = String(text ?? '').split(/\s+/).filter(Boolean);
  const lines = []; let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}
const tspans = (lines, x, lh) => lines.map((l, i) => `<tspan x="${x}" dy="${i ? lh : 0}">${esc(l)}</tspan>`).join('');

/** Símbolo da marca (32 unidades) posicionado e escalado. */
const symbol = (x, y, size) => `<g transform="translate(${x} ${y}) scale(${size / 32})"><rect width="32" height="32" rx="8" fill="${C.blue}"/><path d="M8 10h9a6 6 0 0 1 0 12H8z" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/><path d="M13 16h11" stroke="${C.light}" stroke-width="2.6" stroke-linecap="round"/></g>`;

const defs = `<defs>
  <filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="9" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <filter id="glowSoft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <filter id="shadow" x="-10%" y="-10%" width="130%" height="130%"><feGaussianBlur in="SourceAlpha" stdDeviation="14"/><feOffset dx="10" dy="22" result="o"/><feComponentTransfer><feFuncA type="linear" slope="0.45"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="7" cy="7" r="1.7" fill="#111A2E"/></pattern>
  <pattern id="stripes" width="60" height="60" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)"><rect width="30" height="60" fill="#ffffff" opacity="0.06"/></pattern>
  <linearGradient id="gBlue" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1D4ED8"/><stop offset="1" stop-color="#0B1E5B"/></linearGradient>
  <linearGradient id="gNight" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0F172A"/><stop offset="1" stop-color="#172554"/></linearGradient>
  <radialGradient id="halo" cx="0.8" cy="0.15" r="0.7"><stop offset="0" stop-color="#3B82F6" stop-opacity="0.55"/><stop offset="1" stop-color="#3B82F6" stop-opacity="0"/></radialGradient>
</defs>`;

/** Rodapé comum: marca, endereço, página e seta de "arraste". */
function footer(i, n, dark = true, h = H) {
  const col = dark ? '#E2E8F0' : C.navy;
  const page = n > 1 ? `<text x="${W - 70}" y="${h - 62}" text-anchor="end" font-family="Consolas" font-size="28" fill="${col}" opacity="0.7">${String(i + 1).padStart(2, '0')}/${String(n).padStart(2, '0')}${i < n - 1 ? '  →' : ''}</text>` : '';
  return `${symbol(70, h - 100, 52)}<text x="138" y="${h - 62}" font-family="Segoe UI" font-weight="700" font-size="30" fill="${col}">distribuiflow.tech</text>${page}`;
}

// ───────────────────────── LED (painel do PDV) ─────────────────────────
function ledCard(card, i, n) {
  const num = (card.kicker.match(/\d+/) || [])[0];
  let ts = 96; let title = wrap(card.titulo.toUpperCase(), ts, 900, 0.52);
  if (title.length > 3) { ts = 78; title = wrap(card.titulo.toUpperCase(), ts, 900, 0.52); }
  const body = wrap(card.texto, 42, 900, 0.5);
  const ty = card.cta ? 520 : card.painel ? 400 : 470;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${defs}
  <rect width="${W}" height="${H}" fill="${C.ink}"/><rect width="${W}" height="${H}" fill="url(#dots)"/>
  <rect x="34" y="34" width="${W - 68}" height="${H - 68}" rx="34" fill="none" stroke="#1E293B" stroke-width="3"/>
  <circle cx="92" cy="104" r="9" fill="${C.lime}" filter="url(#glowSoft)"/>
  <text x="114" y="114" font-family="Consolas" font-weight="700" font-size="30" fill="${C.lime}">PDV-01  ONLINE</text>
  <text x="${W - 80}" y="114" text-anchor="end" font-family="Consolas" font-size="30" fill="#64748B">19:47</text>
  ${num ? `<text x="${W - 40}" y="${H - 170}" text-anchor="end" font-family="Bahnschrift" font-weight="700" font-size="520" fill="none" stroke="${C.yellow}" stroke-width="4" opacity="0.13">${num.padStart(2, '0')}</text>` : ''}
  <text x="80" y="${ty - 110}" font-family="Consolas" font-weight="700" font-size="34" fill="${C.lime}" letter-spacing="4">&gt; ${esc(card.kicker)}</text>
  <text x="80" y="${ty}" font-family="Bahnschrift" font-weight="700" font-size="${ts}" fill="${C.yellow}" filter="url(#glow)">${tspans(title, 80, ts + 8)}</text>
  ${body.length ? `<text x="80" y="${ty + title.length * (ts + 8) + 40}" font-family="Segoe UI" font-size="42" fill="${C.mute}">${tspans(body, 80, 58)}</text>` : ''}
  ${card.painel ? `<rect x="80" y="${H - 420}" width="${W - 160}" height="240" rx="26" fill="#020409" stroke="${({ red: C.red, yellow: C.yellow, lime: C.lime })[card.painel[2]] || C.yellow}" stroke-width="4" filter="url(#glowSoft)"/>
    <text x="120" y="${H - 360}" font-family="Consolas" font-weight="700" font-size="30" fill="${C.lime}" letter-spacing="3">${esc(card.painel[0])}</text>
    <text x="${W - 120}" y="${H - 230}" text-anchor="end" font-family="Bahnschrift" font-weight="700" font-size="130" fill="${({ red: C.red, yellow: C.yellow, lime: C.lime })[card.painel[2]] || C.yellow}" filter="url(#glow)">${esc(card.painel[1])}</text>` : ''}
  ${card.cta ? `<rect x="80" y="${ty + title.length * 104 + 150}" width="560" height="96" rx="48" fill="${C.lime}"/><text x="360" y="${ty + title.length * 104 + 212}" text-anchor="middle" font-family="Segoe UI" font-weight="900" font-size="38" fill="${C.ink}">TESTE GRÁTIS 14 DIAS</text>` : ''}
  ${footer(i, n)}</svg>`;
}

// ───────────────────────── Cupom fiscal ─────────────────────────
function zigzag(x, y, w, h, tooth = 18) {
  let d = `M${x} ${y + tooth}`;
  for (let px = x; px < x + w; px += tooth * 2) d += ` L${px + tooth} ${y} L${Math.min(px + tooth * 2, x + w)} ${y + tooth}`;
  d += ` L${x + w} ${y + h - tooth}`;
  for (let px = x + w; px > x; px -= tooth * 2) d += ` L${px - tooth} ${y + h} L${Math.max(px - tooth * 2, x)} ${y + h - tooth}`;
  return d + ' Z';
}
function receipt(cp, x, y, w, opts = {}) {
  const lh = 58, pad = 56;
  const rows = cp.linhas.length;
  const rodLines = wrap(cp.rodape, 30, w - pad * 2, 0.55).length;
  const h = (opts.minH || 0) + 300 + rows * lh + 220 + (cp.subtitulo ? 50 : 0) + (rodLines - 1) * 40;
  const dash = (yy) => `<line x1="${x + pad}" y1="${yy}" x2="${x + w - pad}" y2="${yy}" stroke="#94A3B8" stroke-width="3" stroke-dasharray="10 9"/>`;
  let yy = y + 100;
  let s = `<g filter="url(#shadow)"><path d="${zigzag(x, y, w, h)}" fill="${C.paper}"/></g>`;
  s += `<text x="${x + w / 2}" y="${yy}" text-anchor="middle" font-family="Consolas" font-weight="700" font-size="44" fill="${C.navy}">${esc(cp.titulo)}</text>`;
  if (cp.subtitulo) { yy += 50; s += `<text x="${x + w / 2}" y="${yy}" text-anchor="middle" font-family="Consolas" font-size="30" fill="#475569">${esc(cp.subtitulo)}</text>`; }
  yy += 40; s += dash(yy); yy += 70;
  for (const [k, v] of cp.linhas) {
    s += `<text x="${x + pad}" y="${yy}" font-family="Consolas" font-size="34" fill="${C.navy}">${esc(k)}</text><text x="${x + w - pad}" y="${yy}" text-anchor="end" font-family="Consolas" font-weight="700" font-size="34" fill="${C.navy}">${esc(v)}</text>`;
    yy += lh;
  }
  yy -= 10; s += dash(yy); yy += 78;
  s += `<text x="${x + pad}" y="${yy}" font-family="Consolas" font-weight="700" font-size="44" fill="${C.navy}">${esc(cp.total[0])}</text><text x="${x + w - pad}" y="${yy}" text-anchor="end" font-family="Consolas" font-weight="700" font-size="44" fill="#DC2626">${esc(cp.total[1])}</text>`;
  yy += 64;
  const rod = wrap(cp.rodape, 30, w - pad * 2, 0.55);
  s += `<text x="${x + w / 2}" y="${yy}" text-anchor="middle" font-family="Consolas" font-size="30" fill="#334155">${rod.map((l, i2) => `<tspan x="${x + w / 2}" dy="${i2 ? 40 : 0}">${esc(l)}</tspan>`).join('')}</text>`;
  // código de barras decorativo
  yy += rod.length * 40 + 10;
  let bx = x + w / 2 - 170;
  const pattern = [3, 1, 2, 1, 4, 2, 1, 3, 1, 1, 2, 3, 1, 2, 4, 1, 2, 1, 3, 2, 1, 1, 3, 1, 2, 2, 1, 4, 1, 2];
  pattern.forEach((p, k) => { if (k % 2 === 0) s += `<rect x="${bx}" y="${yy}" width="${p * 4}" height="54" fill="${C.navy}"/>`; bx += p * 4 + 3; });
  return { svg: s, h };
}
function cupomCover(post, card, i, n) {
  const r = receipt(post.cupom, 150, 400, 780);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${defs}
  <rect width="${W}" height="${H}" fill="url(#gBlue)"/><rect width="${W}" height="${H}" fill="url(#stripes)"/>
  <text x="80" y="140" font-family="Consolas" font-weight="700" font-size="32" fill="${C.yellow}" letter-spacing="4">${esc(card.kicker)}</text>
  <text x="80" y="230" font-family="Segoe UI" font-weight="900" font-size="72" fill="#fff">${tspans(wrap(card.titulo, 72, 920, 0.58), 80, 84)}</text>
  <g transform="rotate(-2 540 760)">${r.svg}</g>
  ${footer(i, n)}</svg>`;
}
function paperCard(card, i, n) {
  const title = wrap(card.titulo, 74, 690, 0.58);
  const body = wrap(card.texto, 40, 660, 0.56);
  const h = 260 + title.length * 86 + body.length * 54 + (card.cta ? 150 : 40);
  const y = (H - h) / 2 - 30;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${defs}
  <rect width="${W}" height="${H}" fill="url(#gBlue)"/><rect width="${W}" height="${H}" fill="url(#stripes)"/>
  <g transform="rotate(${i % 2 ? 1.5 : -1.5} 540 ${y + h / 2})"><g filter="url(#shadow)"><path d="${zigzag(130, y, 820, h)}" fill="${C.paper}"/></g>
  <text x="190" y="${y + 120}" font-family="Consolas" font-weight="700" font-size="32" fill="#2563EB" letter-spacing="3">*** ${esc(card.kicker)} ***</text>
  <line x1="190" y1="${y + 160}" x2="890" y2="${y + 160}" stroke="#94A3B8" stroke-width="3" stroke-dasharray="10 9"/>
  <text x="190" y="${y + 250}" font-family="Segoe UI" font-weight="900" font-size="74" fill="${C.navy}">${tspans(title, 190, 86)}</text>
  <text x="190" y="${y + 250 + title.length * 86 + 30}" font-family="Consolas" font-size="40" fill="#334155">${tspans(body, 190, 54)}</text>
  ${card.cta ? `<rect x="190" y="${y + h - 150}" width="520" height="90" rx="45" fill="${C.navy}"/><text x="450" y="${y + h - 92}" text-anchor="middle" font-family="Segoe UI" font-weight="900" font-size="36" fill="${C.yellow}">TESTE GRÁTIS 14 DIAS</text>` : ''}
  </g>${footer(i, n)}</svg>`;
}
function cupomUnico(post) {
  const probe = receipt(post.cupom, 130, 0, 820);
  const r = receipt(post.cupom, 130, Math.max(80, (H - probe.h) / 2 - 50), 820);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${defs}
  <rect width="${W}" height="${H}" fill="${C.yellow}"/><rect width="${W}" height="${H}" fill="url(#stripes)" opacity="0.6"/>
  <g transform="rotate(2.5 540 ${H / 2})">${r.svg}</g>
  ${footer(0, 1, false)}</svg>`;
}

// ───────────────────────── Etiqueta de gôndola ─────────────────────────
function etiqueta(post) {
  const e = post.etiqueta;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${defs}
  <rect width="${W}" height="${H}" fill="url(#gBlue)"/><rect width="${W}" height="${H}" fill="url(#stripes)"/>
  <rect y="120" width="${W}" height="70" fill="${C.ink}"/>
  <text x="${W / 2}" y="168" text-anchor="middle" font-family="Consolas" font-weight="700" font-size="34" fill="${C.yellow}" letter-spacing="10">${Array((e.faixa || 'OFERTA').length > 10 ? 1 : 4).fill(esc(e.faixa || 'OFERTA')).join('  •  ')}</text>
  <g transform="rotate(-7 540 690)" filter="url(#shadow)">
    <path d="M150 360 H930 V1020 H150 Z" fill="${C.yellow}"/>
    <circle cx="200" cy="410" r="22" fill="url(#gBlue)"/><circle cx="200" cy="410" r="22" fill="none" stroke="${C.ink}" stroke-width="4"/>
    <text x="560" y="490" text-anchor="middle" font-family="Bahnschrift" font-weight="700" font-size="54" fill="${C.ink}" letter-spacing="3">${esc(e.topo)}</text>
    <text x="540" y="745" text-anchor="middle" font-family="Impact" font-size="${Math.min(270, Math.floor(690 / (e.grande.length * 0.5)))}" fill="${C.ink}">${esc(e.grande)}</text>
    <text x="540" y="830" text-anchor="middle" font-family="Segoe UI" font-weight="700" font-size="${Math.min(46, Math.floor(700 / (e.meio.length * 0.52)))}" fill="${C.ink}">${esc(e.meio)}</text>
    ${(() => { const fs = Math.min(54, Math.floor(560 / (e.rodape.length * 0.78))); const pw = Math.min(700, Math.max(480, e.rodape.length * fs * 0.78 + 80)); return `<rect x="${540 - pw / 2}" y="880" width="${pw}" height="96" rx="12" fill="${C.ink}"/><text x="540" y="${928 + fs * 0.35}" text-anchor="middle" font-family="Bahnschrift" font-weight="700" font-size="${fs}" fill="${C.yellow}" letter-spacing="4">${esc(e.rodape)}</text>`; })()}
  </g>
  ${footer(0, 1)}</svg>`;
}

// ───────────────────────── Tela do sistema ─────────────────────────
function mockup(i) {
  const x = 120, y = 860, w = 840, h = 340;
  const rows = [['Nota 1234 · Distribuidora Sul', 'PRONTA', C.lime], ['Cerveja Pilsen LT 350 (CX 24)', '+48 UN', C.yellow], ['Contas a pagar · 2 parcelas', 'R$ 222,00', C.light]];
  let s = `<g filter="url(#shadow)"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="28" fill="#0B1222" stroke="#334155" stroke-width="2"/></g>`;
  s += [0, 1, 2].map((k) => `<circle cx="${x + 40 + k * 30}" cy="${y + 36}" r="9" fill="${['#F43F5E', '#FACC15', '#22C55E'][k]}"/>`).join('');
  rows.forEach(([a, b, col], k) => {
    const yy = y + 90 + k * 78;
    const on = k <= (i % 4);
    s += `<rect x="${x + 30}" y="${yy}" width="${w - 60}" height="62" rx="14" fill="${on ? '#16213A' : '#111827'}"/>`;
    s += `<text x="${x + 56}" y="${yy + 41}" font-family="Segoe UI" font-size="28" fill="${on ? '#E2E8F0' : '#475569'}">${esc(a)}</text>`;
    s += `<text x="${x + w - 56}" y="${yy + 41}" text-anchor="end" font-family="Consolas" font-weight="700" font-size="28" fill="${on ? col : '#475569'}">${esc(b)}</text>`;
  });
  return s;
}
function telaCard(card, i, n) {
  let ts = 82; let title = wrap(card.titulo, ts, 900, 0.58);
  if (title.length > 3) { ts = 70; title = wrap(card.titulo, ts, 900, 0.58); }
  const body = wrap(card.texto, 42, 900, 0.5);
  const lh = ts + 12;
  const bodyEnd = 290 + title.length * lh + 40 + body.length * 58;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${defs}
  <rect width="${W}" height="${H}" fill="url(#gNight)"/><rect width="${W}" height="${H}" fill="url(#halo)"/>
  <rect x="80" y="110" width="${esc(card.kicker).length * 19 + 60}" height="56" rx="28" fill="${C.blue}"/>
  <text x="110" y="148" font-family="Consolas" font-weight="700" font-size="28" fill="#fff" letter-spacing="2">${esc(card.kicker)}</text>
  <text x="80" y="290" font-family="Segoe UI" font-weight="900" font-size="${ts}" fill="#fff">${tspans(title, 80, lh)}</text>
  ${body.length ? `<text x="80" y="${290 + title.length * lh + 40}" font-family="Segoe UI" font-size="42" fill="${C.mute}">${tspans(body, 80, 58)}</text>` : ''}
  ${card.cta ? `<rect x="80" y="${bodyEnd + 70}" width="560" height="96" rx="48" fill="${C.yellow}"/><text x="360" y="${bodyEnd + 132}" text-anchor="middle" font-family="Segoe UI" font-weight="900" font-size="38" fill="${C.ink}">TESTE GRÁTIS 14 DIAS</text>` : bodyEnd < 820 ? mockup(i) : ''}
  ${footer(i, n)}</svg>`;
}

// ───────────────────────── Reels (animação) ─────────────────────────
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - Math.pow(1 - clamp(t), 3);
const at = (t, a, b) => ease((t - a) / (b - a));
function reelEnd(t, start, tag) {
  const k = ease((t - start) / 0.5);
  return `<g opacity="${k}"><rect width="${W}" height="${RH}" fill="url(#gNight)"/><rect width="${W}" height="${RH}" fill="url(#halo)"/>
    ${symbol(W / 2 - 90, 640 - 40 * (1 - k), 180)}
    <text x="${W / 2}" y="960" text-anchor="middle" font-family="Segoe UI" font-weight="900" font-size="92" fill="#fff">DistribuiFlow</text>
    <text x="${W / 2}" y="1050" text-anchor="middle" font-family="Segoe UI" font-size="46" fill="${C.mute}">${esc(tag)}</text>
    <rect x="${W / 2 - 300}" y="1150" width="600" height="110" rx="55" fill="${C.yellow}"/>
    <text x="${W / 2}" y="1222" text-anchor="middle" font-family="Segoe UI" font-weight="900" font-size="44" fill="${C.ink}">TESTE GRÁTIS 14 DIAS</text>
    <text x="${W / 2}" y="1360" text-anchor="middle" font-family="Consolas" font-size="40" fill="${C.light}">distribuiflow.tech</text></g>`;
}
const reelBase = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${RH}">${defs}<rect width="${W}" height="${RH}" fill="${C.ink}"/><rect width="${W}" height="${RH}" fill="url(#dots)"/>${inner}</svg>`;
const check = (x, y, s, col) => `<polyline points="${x},${y} ${x + s * 0.35},${y + s * 0.35} ${x + s},${y - s * 0.4}" fill="none" stroke="${col}" stroke-width="${s * 0.16}" stroke-linecap="round" stroke-linejoin="round"/>`;

const REELS = {
  'reels-offline': { dur: 8, frame(t) {
    const blink = Math.floor(t * 3) % 2 === 0;
    const offline = t < 5.2;
    let s = `<text x="80" y="200" font-family="Consolas" font-weight="700" font-size="40" fill="#64748B">SEXTA · 19:47</text>`;
    s += `<circle cx="${W - 120}" cy="186" r="16" fill="${offline ? (blink ? C.red : '#7F1D1D') : C.lime}" filter="url(#glowSoft)"/>`;
    s += `<text x="${W - 150}" y="200" text-anchor="end" font-family="Consolas" font-weight="700" font-size="40" fill="${offline ? C.red : C.lime}">${offline ? 'SEM INTERNET' : 'ONLINE'}</text>`;
    const typed = 'A INTERNET CAIU.'.slice(0, Math.floor(clamp(t / 1.2) * 16));
    s += `<text x="80" y="390" font-family="Bahnschrift" font-weight="700" font-size="120" fill="${C.yellow}" filter="url(#glow)">${esc(typed)}</text>`;
    s += `<text x="80" y="510" font-family="Bahnschrift" font-weight="700" font-size="120" fill="${C.lime}" filter="url(#glow)" opacity="${at(t, 1.4, 1.9)}">O CAIXA, NÃO.</text>`;
    // impressora e cupom saindo
    s += `<rect x="200" y="640" width="680" height="70" rx="18" fill="#1E293B"/><rect x="250" y="668" width="580" height="12" rx="6" fill="#020617"/>`;
    const items = [['Cerveja LT 350 x12', '72,00'], ['Gelo 5kg x2', '24,00'], ['Refri 2L x3', '29,70'], ['Carvão 3kg', '19,90']];
    const shown = Math.floor(clamp((t - 1.8) / 2.6) * items.length + 0.0001);
    const paperH = 120 + shown * 70 + (t > 4.4 ? 130 : 0);
    if (t > 1.8) {
      s += `<path d="${zigzag(270, 674, 540, paperH + 18)}" fill="${C.paper}"/>`;
      s += `<text x="540" y="740" text-anchor="middle" font-family="Consolas" font-weight="700" font-size="34" fill="${C.navy}">VENDA SALVA OFFLINE</text>`;
      items.slice(0, shown).forEach(([a, b], k) => { s += `<text x="300" y="${810 + k * 70}" font-family="Consolas" font-size="32" fill="${C.navy}">${esc(a)}</text><text x="780" y="${810 + k * 70}" text-anchor="end" font-family="Consolas" font-weight="700" font-size="32" fill="${C.navy}">${b}</text>`; });
      if (t > 4.4) s += `<text x="300" y="${810 + items.length * 70 + 40}" font-family="Consolas" font-weight="700" font-size="40" fill="${C.navy}">TOTAL</text><text x="780" y="${810 + items.length * 70 + 40}" text-anchor="end" font-family="Consolas" font-weight="700" font-size="40" fill="#DC2626">145,60</text>`;
    }
    if (t > 5.2) {
      const k = at(t, 5.2, 5.7);
      s += `<g opacity="${k}"><rect x="140" y="1430" width="800" height="150" rx="30" fill="#052e16" stroke="${C.lime}" stroke-width="4"/>${check(200, 1505, 60, C.lime)}<text x="300" y="1495" font-family="Bahnschrift" font-weight="700" font-size="50" fill="${C.lime}">INTERNET VOLTOU</text><text x="300" y="1550" font-family="Segoe UI" font-size="38" fill="#D9F99D">3 vendas enviadas, sem duplicar</text></g>`;
    }
    return reelBase(s + (t > 6.6 ? reelEnd(t, 6.6, 'PDV que vende sem internet') : ''));
  } },
  'reels-pedidos': { dur: 8, frame(t) {
    const total = Math.round(128 * at(t, 1.2, 5.2));
    let s = `<text x="${W / 2}" y="250" text-anchor="middle" font-family="Consolas" font-weight="700" font-size="42" fill="${C.lime}" letter-spacing="6">BLACK FRIDAY · PEDIDOS HOJE</text>`;
    s += `<text x="${W / 2}" y="560" text-anchor="middle" font-family="Bahnschrift" font-weight="700" font-size="300" fill="${C.yellow}" filter="url(#glow)">${String(total).padStart(3, '0')}</text>`;
    const ch = [['BALCÃO', C.light, -1], ['WHATSAPP', C.lime, 1], ['IFOOD', C.red, -1], ['WHATSAPP', C.lime, 1], ['BALCÃO', C.light, -1], ['IFOOD', C.red, 1]];
    ch.forEach(([name, col, side], k) => {
      const st = 1 + k * 0.6; const p = at(t, st, st + 0.6);
      if (t < st) return;
      const y = 760 + k * 120; const x = 140 + (1 - p) * side * 900;
      s += `<g opacity="${p}"><rect x="${x}" y="${y}" width="800" height="96" rx="24" fill="#111827" stroke="${col}" stroke-width="3"/><circle cx="${x + 50}" cy="${y + 48}" r="14" fill="${col}"/><text x="${x + 90}" y="${y + 62}" font-family="Bahnschrift" font-weight="700" font-size="42" fill="#fff">${name}</text><text x="${x + 760}" y="${y + 62}" text-anchor="end" font-family="Consolas" font-size="34" fill="${col}">#${String(100 + k * 7)}</text></g>`;
    });
    s += `<text x="${W / 2}" y="1600" text-anchor="middle" font-family="Segoe UI" font-weight="900" font-size="64" fill="#fff" opacity="${at(t, 5, 5.5)}">Tudo numa tela só.</text>`;
    return reelBase(s + (t > 6.6 ? reelEnd(t, 6.6, 'Balcão, WhatsApp e iFood juntos') : ''));
  } },
  'reels-nota': { dur: 8, frame(t) {
    let s = `<text x="${W / 2}" y="230" text-anchor="middle" font-family="Consolas" font-weight="700" font-size="42" fill="${C.lime}" letter-spacing="4">NOTA DO FORNECEDOR CHEGOU</text>`;
    const dy = (1 - at(t, 0.3, 1.5)) * -700;
    s += `<g transform="translate(0 ${dy})"><rect x="290" y="320" width="500" height="560" rx="20" fill="${C.paper}" filter="url(#shadow)"/><text x="540" y="400" text-anchor="middle" font-family="Consolas" font-weight="700" font-size="40" fill="${C.navy}">NF-e 1234</text>${[0, 1, 2, 3, 4].map((k) => `<rect x="340" y="${450 + k * 70}" width="${380 - (k % 2) * 90}" height="22" rx="11" fill="#CBD5E1"/>`).join('')}</g>`;
    const press = at(t, 1.9, 2.2);
    s += `<rect x="290" y="960" width="500" height="120" rx="60" fill="${t > 2.2 ? C.lime : C.yellow}" transform="translate(${540 * (1 - (1 - press * 0.06))} ${1020 * (1 - (1 - press * 0.06))}) scale(${1 - press * 0.06})"/><text x="540" y="1036" text-anchor="middle" font-family="Segoe UI" font-weight="900" font-size="46" fill="${C.ink}">${t > 2.2 ? 'ENTRADA FEITA' : 'DAR ENTRADA'}</text>`;
    const res = [['ESTOQUE', '+48 UN', C.yellow], ['CUSTO', 'ATUALIZADO', C.light], ['CONTAS A PAGAR', '2 PARCELAS', C.lime]];
    res.forEach(([a, b, col], k) => {
      const st = 2.6 + k * 0.7; const p = at(t, st, st + 0.4); if (t < st) return;
      const y = 1180 + k * 130;
      s += `<g opacity="${p}"><rect x="140" y="${y}" width="800" height="104" rx="24" fill="#111827" stroke="${col}" stroke-width="3"/>${check(190, y + 54, 40, col)}<text x="260" y="${y + 66}" font-family="Bahnschrift" font-weight="700" font-size="42" fill="#fff">${a}</text><text x="900" y="${y + 66}" text-anchor="end" font-family="Consolas" font-weight="700" font-size="38" fill="${col}">${b}</text></g>`;
    });
    return reelBase(s + (t > 6.6 ? reelEnd(t, 6.6, 'Nota de compra em 1 clique') : ''));
  } },
  'reels-estoque': { dur: 8, frame(t) {
    const temp = Math.round(24 + 14 * at(t, 0.4, 4.4));
    const stock = 1 - 0.82 * at(t, 0.4, 4.4);
    let s = `<text x="${W / 2}" y="230" text-anchor="middle" font-family="Consolas" font-weight="700" font-size="42" fill="${C.lime}" letter-spacing="4">O CALOR SOBE. O ESTOQUE DESCE.</text>`;
    // termômetro
    s += `<rect x="190" y="360" width="90" height="760" rx="45" fill="#111827" stroke="#334155" stroke-width="4"/><circle cx="235" cy="1170" r="85" fill="${C.red}" filter="url(#glowSoft)"/>`;
    const th = 700 * ((temp - 20) / 20);
    s += `<rect x="212" y="${1120 - th}" width="46" height="${th + 20}" rx="23" fill="${C.red}"/>`;
    s += `<text x="235" y="1330" text-anchor="middle" font-family="Bahnschrift" font-weight="700" font-size="90" fill="${C.red}" filter="url(#glow)">${temp}°</text>`;
    // barra de estoque
    s += `<text x="420" y="420" font-family="Bahnschrift" font-weight="700" font-size="54" fill="#fff">Cerveja LT 350</text>`;
    s += `<rect x="420" y="460" width="520" height="90" rx="20" fill="#111827" stroke="#334155" stroke-width="3"/>`;
    const col = stock > 0.4 ? C.lime : stock > 0.25 ? C.yellow : C.red;
    s += `<rect x="430" y="470" width="${500 * stock}" height="70" rx="14" fill="${col}"/>`;
    s += `<text x="420" y="630" font-family="Consolas" font-weight="700" font-size="44" fill="${col}">${Math.round(stock * 480)} UN em estoque</text>`;
    s += `<line x1="${430 + 500 * 0.3}" y1="450" x2="${430 + 500 * 0.3}" y2="560" stroke="${C.yellow}" stroke-width="4" stroke-dasharray="8 6"/><text x="${430 + 500 * 0.3}" y="440" text-anchor="middle" font-family="Consolas" font-size="26" fill="${C.yellow}">mínimo</text>`;
    if (t > 3.6) {
      const k = at(t, 3.6, 4.1);
      s += `<g opacity="${k}" transform="translate(0 ${(1 - k) * 60})"><rect x="420" y="760" width="560" height="300" rx="30" fill="#422006" stroke="${C.yellow}" stroke-width="4"/><text x="460" y="840" font-family="Bahnschrift" font-weight="700" font-size="46" fill="${C.yellow}">ESTOQUE MÍNIMO</text><text x="460" y="910" font-family="Segoe UI" font-size="38" fill="#FEF3C7">Aviso enviado por e-mail</text><text x="460" y="970" font-family="Segoe UI" font-size="38" fill="#FEF3C7">antes de acabar.</text>${check(870, 1000, 50, C.lime)}</g>`;
    }
    s += `<text x="${W / 2}" y="1620" text-anchor="middle" font-family="Segoe UI" font-weight="900" font-size="62" fill="#fff" opacity="${at(t, 4.6, 5.2)}">Verão sem ruptura.</text>`;
    return reelBase(s + (t > 6.6 ? reelEnd(t, 6.6, 'Estoque mínimo com aviso') : ''));
  } },
};

async function png(svg, file) { await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(file); }

async function renderReel(post, dir) {
  const r = REELS[post.estilo]; const fps = 30; const frames = Math.round(r.dur * fps);
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'reel-'));
  for (let f = 0; f < frames; f++) await sharp(Buffer.from(r.frame(f / fps))).png({ compressionLevel: 1 }).toFile(path.join(tmp, `f${String(f).padStart(4, '0')}.png`));
  const ffmpeg = execFileSync('python', ['-c', 'import imageio_ffmpeg as f; print(f.get_ffmpeg_exe())']).toString().trim();
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(tmp, 'f%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', path.join(dir, 'reels.mp4')]);
  fs.copyFileSync(path.join(tmp, `f${String(Math.round(2.2 * fps)).padStart(4, '0')}.png`), path.join(dir, 'capa.png'));
  fs.rmSync(tmp, { recursive: true, force: true });
}

module.exports = { etiqueta, png };

if (require.main === module) (async () => {
  const src = process.argv[2] || path.join(__dirname, 'mes1.json');
  const skipReels = process.argv.includes('--sem-reels');
  const data = JSON.parse(fs.readFileSync(src, 'utf8'));
  const out = path.join(__dirname, 'instagram');
  for (const post of data.instagram) {
    const dir = path.join(out, `${post.data}-${post.slug}`);
    fs.mkdirSync(dir, { recursive: true });
    if (post.tipo === 'reels') { if (!skipReels) await renderReel(post, dir); }
    else if (post.estilo === 'etiqueta') await png(etiqueta(post), path.join(dir, 'card-01.png'));
    else if (post.estilo === 'cupom-unico') await png(cupomUnico(post), path.join(dir, 'card-01.png'));
    else {
      const n = post.cards.length;
      for (let i = 0; i < n; i++) {
        const c = post.cards[i];
        const svg = post.estilo === 'led' ? ledCard(c, i, n) : post.estilo === 'tela' ? telaCard(c, i, n) : c.usaCupom ? cupomCover(post, c, i, n) : paperCard(c, i, n);
        await png(svg, path.join(dir, `card-${String(i + 1).padStart(2, '0')}.png`));
      }
    }
    fs.writeFileSync(path.join(dir, 'legenda.txt'), `${post.legenda}\n\n${data.hashtags}\n`);
    process.stdout.write(`ok ${post.data} ${post.slug}\n`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
