/**
 * Capas e stories dos Destaques do Instagram do DistribuiFlow (1080x1920).
 * Uso: node marketing/instagram/gerar-destaques.cjs
 * Saída: marketing/instagram/destaques/ e cópia em apps/web/public/marca/social/destaques/ (para baixar no celular).
 */
const fs = require('node:fs');
const path = require('node:path');
const sharp = require(path.join(__dirname, '../../node_modules/sharp'));

const W = 1080, H = 1920;
const C = { blue: '#2563EB', light: '#93C5FD', navy: '#0F172A', deep: '#0B1E5B', yellow: '#FACC15', green: '#22C55E', white: '#FFFFFF', mute: '#CBD5E1' };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const OUT = path.join(__dirname, 'destaques');
const PUB = path.join(__dirname, '../../apps/web/public/marca/social/destaques');

function wrap(text, size, maxW, f = 0.56) {
  const max = Math.max(4, Math.floor(maxW / (size * f)));
  const lines = []; let cur = '';
  for (const w of String(text).split(/\s+/)) {
    if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}
const symbol = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s / 32})"><rect width="32" height="32" rx="8" fill="${C.blue}"/><path d="M8 10h9a6 6 0 0 1 0 12H8z" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/><path d="M13 16h11" stroke="${C.light}" stroke-width="2.6" stroke-linecap="round"/></g>`;

const bg = `<defs>
  <linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#0F172A"/><stop offset="1" stop-color="#172554"/></linearGradient>
  <radialGradient id="glow" cx="0.85" cy="0.12" r="0.6"><stop offset="0" stop-color="#2563EB" stop-opacity="0.45"/><stop offset="1" stop-color="#2563EB" stop-opacity="0"/></radialGradient>
  <pattern id="grid" width="60" height="60" patternUnits="userSpaceOnUse"><path d="M60 0H0V60" fill="none" stroke="#1E293B" stroke-width="1.2"/></pattern>
</defs>
<rect width="${W}" height="${H}" fill="url(#g)"/><rect width="${W}" height="${H}" fill="url(#grid)" opacity="0.6"/><rect width="${W}" height="${H}" fill="url(#glow)"/>`;

/* Ícones desenhados (caixa de 200x200, traço branco) */
const ICONS = {
  comece: `<path d="M100 22l22 50 54 5-41 36 13 53-48-28-48 28 13-53-41-36 54-5z" fill="${C.yellow}"/>`,
  planos: `<path d="M30 40h80l62 62-70 70-62-62V40z" fill="none" stroke="#fff" stroke-width="14" stroke-linejoin="round"/><circle cx="66" cy="76" r="13" fill="${C.yellow}"/>`,
  funciona: `<rect x="20" y="36" width="160" height="108" rx="14" fill="none" stroke="#fff" stroke-width="14"/><path d="M84 66v48l40-24z" fill="${C.yellow}"/><path d="M70 170h60" stroke="#fff" stroke-width="14" stroke-linecap="round"/>`,
  duvidas: `<circle cx="100" cy="100" r="78" fill="none" stroke="#fff" stroke-width="14"/><path d="M72 78a28 28 0 1 1 40 25c-9 4-12 10-12 20" fill="none" stroke="${C.yellow}" stroke-width="16" stroke-linecap="round"/><circle cx="100" cy="150" r="10" fill="${C.yellow}"/>`,
  suporte: `<path d="M28 96a72 66 0 1 1 30 54l-34 14 10-32a66 66 0 0 1-6-36z" fill="none" stroke="#fff" stroke-width="14" stroke-linejoin="round"/><circle cx="70" cy="98" r="10" fill="${C.yellow}"/><circle cx="102" cy="98" r="10" fill="${C.yellow}"/><circle cx="134" cy="98" r="10" fill="${C.yellow}"/>`,
};

/** Capa: só o ícone no círculo central (o Instagram corta em círculo). */
const cover = (icon) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${bg}
  <circle cx="540" cy="960" r="330" fill="${C.blue}"/><circle cx="540" cy="960" r="330" fill="none" stroke="${C.light}" stroke-width="10" opacity="0.5"/>
  <g transform="translate(320 740) scale(2.2)">${ICONS[icon]}</g></svg>`;

/** Story: etiqueta, título grande, itens e chamada no rodapé. */
function story({ tag, title, items = [], note, cta }) {
  let y = 500;
  const tl = wrap(title, 104, 900, 0.53);
  const titleSvg = tl.map((l, i) => `<text x="90" y="${y + i * 112}" font-family="Bahnschrift, 'Segoe UI', sans-serif" font-weight="700" font-size="104" fill="#fff">${esc(l)}</text>`).join('');
  y += tl.length * 112 + 60;
  const itemsSvg = items.map((it) => {
    const lines = wrap(it, 50, 790, 0.5);
    const block = `<rect x="90" y="${y - 44}" width="900" height="${lines.length * 62 + 48}" rx="26" fill="#ffffff" opacity="0.07"/>
      <circle cx="140" cy="${y - 2}" r="16" fill="${C.yellow}"/>` +
      lines.map((l, i) => `<text x="180" y="${y + 14 + i * 62}" font-family="'Segoe UI', sans-serif" font-size="50" fill="#E2E8F0">${esc(l)}</text>`).join('');
    y += lines.length * 62 + 78;
    return block;
  }).join('');
  if (cta && y > 1600) throw new Error(`Texto demais no story "${title}" (passa da chamada)`);
  const noteSvg = note ? wrap(note, 42, 900, 0.5).map((l, i) => `<text x="90" y="${y + 20 + i * 54}" font-family="'Segoe UI', sans-serif" font-size="42" fill="${C.light}">${esc(l)}</text>`).join('') : '';
  const ctaSvg = cta ? `<rect x="90" y="1620" width="900" height="130" rx="65" fill="${C.yellow}"/><text x="540" y="1705" text-anchor="middle" font-family="Bahnschrift, 'Segoe UI', sans-serif" font-weight="700" font-size="52" fill="${C.navy}">${esc(cta)}</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${bg}
    ${symbol(90, 150, 96)}<text x="210" y="216" font-family="Bahnschrift, 'Segoe UI', sans-serif" font-weight="700" font-size="54" fill="#fff">Distribui<tspan fill="${C.light}">Flow</tspan></text>
    <rect x="90" y="300" width="${tag.length * 26 + 70}" height="70" rx="35" fill="${C.blue}"/><text x="125" y="347" font-family="Consolas, monospace" font-size="36" fill="#fff" letter-spacing="2">${esc(tag.toUpperCase())}</text>
    ${titleSvg}${itemsSvg}${noteSvg}${ctaSvg}</svg>`;
}

const WHATS = 'WhatsApp (61) 99365-2073';
const HIGHLIGHTS = [
  { key: 'comece', name: 'Comece aqui', stories: [
    { tag: 'Comece aqui', title: 'O sistema feito para depósito, adega e distribuidora', items: ['Frente de caixa rápida, que vende até sem internet', 'Estoque em caixa e unidade', 'Fiado com limite e controle de cascos', 'Pedidos do WhatsApp e do iFood num lugar só'] },
    { tag: 'Comece aqui', title: 'Teste grátis por 14 dias', items: ['Cadastro em poucos minutos', 'Funciona no computador, no celular e no tablet', 'Nada para instalar: é só entrar pelo navegador'], cta: 'distribuiflow.tech' },
    { tag: 'Comece aqui', title: 'Quer ver funcionando na sua loja?', items: ['Chame a gente no WhatsApp', 'Mostramos o sistema em 15 minutos, com os seus produtos'], cta: WHATS },
  ]},
  { key: 'planos', name: 'Planos', stories: [
    { tag: 'Planos', title: 'Planos do tamanho da sua loja', items: ['Essencial · R$ 149/mês: PDV, estoque, caixa, financeiro e cascos', 'Pro · R$ 249/mês: + entregas, iFood, WhatsApp, Pix e boleto', 'Business · R$ 399/mês: + vendedor externo e automações'], cta: 'Teste grátis 14 dias' },
    { tag: 'Oferta', title: 'Cliente fundador: 50% de desconto', items: ['Metade do preço nas 3 primeiras mensalidades', 'Só 5 vagas, no plano mensal', 'Prefere anual? Paga 10 meses e usa 12'], note: 'Enquanto houver vagas. Fale com a gente para garantir a sua.', cta: WHATS },
  ]},
  { key: 'funciona', name: 'Como funciona', stories: [
    { tag: 'Como funciona', title: 'Caixa que não para', items: ['Bipou, vendeu: leitor de código de barras e atalhos', 'Internet caiu? O caixa continua vendendo e envia depois', 'Fechamento de caixa mostra a diferença na hora'] },
    { tag: 'Como funciona', title: 'Pedidos sem bagunça', items: ['WhatsApp, telefone, iFood e link da loja num quadro só', 'Aviso sonoro de pedido novo', 'Rota de entrega com romaneio e acerto do entregador'] },
    { tag: 'Como funciona', title: 'Estoque que bate', items: ['Compra em caixa, vende em unidade: o estoque acompanha', 'A nota de compra entra sozinha', 'Aviso de estoque baixo e inventário pelo celular'], cta: 'distribuiflow.tech' },
  ]},
  { key: 'duvidas', name: 'Dúvidas', stories: [
    { tag: 'Dúvidas', title: 'Perguntas que mais recebemos', items: ['Precisa instalar? Não. Funciona no navegador, e dá para instalar como aplicativo', 'Funciona sem internet? O caixa sim: vende e envia quando a internet volta', 'Meus dados ficam seguros? Sim: cópia de segurança diária e criptografada'] },
    { tag: 'Dúvidas', title: 'E se eu tiver dúvida no dia a dia?', items: ['Suporte humano pelo WhatsApp', 'Central de ajuda dentro do sistema', 'Ajudamos a cadastrar os primeiros produtos'], cta: WHATS },
  ]},
  { key: 'suporte', name: 'Suporte', stories: [
    { tag: 'Suporte', title: 'Fale com a gente', items: ['WhatsApp: (61) 99365-2073', 'E-mail: suporte@distribuiflow.tech', 'Segunda a sábado, das 8h às 18h'], cta: 'Toque no botão WhatsApp do perfil' },
  ]},
];

(async () => {
  for (const d of [OUT, PUB]) fs.mkdirSync(d, { recursive: true });
  const files = [];
  let n = 0;
  for (const h of HIGHLIGHTS) {
    n++;
    const items = [[`${n}-${h.key}-capa.png`, cover(h.key)], ...h.stories.map((s, i) => [`${n}-${h.key}-story-${i + 1}.png`, story(s)])];
    for (const [name, svg] of items) {
      const buf = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
      fs.writeFileSync(path.join(OUT, name), buf);
      fs.writeFileSync(path.join(PUB, name), buf);
      files.push({ h: h.name, name });
    }
  }
  // Página simples para abrir no celular e salvar as imagens (toque e segure > Salvar imagem)
  const groups = HIGHLIGHTS.map((h) => `<h2>${esc(h.name)}</h2><div class="g">${files.filter((f) => f.h === h.name).map((f) => `<a href="${f.name}" download><img src="${f.name}" alt="${esc(f.name)}" loading="lazy"><span>${esc(f.name)}</span></a>`).join('')}</div>`).join('');
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Destaques do Instagram</title>
<style>body{margin:0;padding:16px;font-family:system-ui,sans-serif;background:#0F172A;color:#E2E8F0}h1{font-size:20px}h2{font-size:16px;margin:24px 0 8px;color:#93C5FD}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}a{color:#CBD5E1;text-decoration:none;font-size:11px}img{width:100%;border-radius:10px;display:block;margin-bottom:4px}p{font-size:14px;color:#94A3B8}</style></head>
<body><h1>Destaques do Instagram — DistribuiFlow</h1><p>No celular: toque na imagem, depois toque e segure &gt; Salvar imagem. A "capa" é a foto do destaque; os "story" são publicados nos stories e adicionados ao destaque.</p>${groups}</body></html>`;
  fs.writeFileSync(path.join(PUB, 'index.html'), html);
  console.log(`${files.length} imagens geradas`);
})();
