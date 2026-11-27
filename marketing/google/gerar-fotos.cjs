/**
 * Fotos do Perfil da Empresa no Google: 4 telas ilustrativas do DistribuiFlow (1200x900, 4:3, JPG).
 * Uso: node marketing/google/gerar-fotos.cjs   →  marketing/google/fotos/*.jpg
 * Dados fictícios de exemplo (nenhum cliente real).
 */
const fs = require('node:fs');
const path = require('node:path');
const sharp = require(path.join(__dirname, '../../node_modules/sharp'));

const W = 1200, H = 900;
const C = { blue: '#2563EB', navy: '#0F172A', light: '#93C5FD', bg: '#F1F5F9', card: '#FFFFFF', line: '#E2E8F0', text: '#0F172A', mute: '#64748B', green: '#16A34A', red: '#DC2626', amber: '#F59E0B', yellow: '#FACC15' };
const F = "'Segoe UI', Arial, sans-serif";
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const t = (x, y, s, size = 16, fill = C.text, weight = 400, anchor = 'start') =>
  `<text x="${x}" y="${y}" font-family="${F}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
const r = (x, y, w, h, fill, rx = 12, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" ${extra}/>`;
const symbol = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s / 32})"><rect width="32" height="32" rx="8" fill="${C.blue}"/><path d="M8 10h9a6 6 0 0 1 0 12H8z" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/><path d="M13 16h11" stroke="${C.light}" stroke-width="2.6" stroke-linecap="round"/></g>`;

/** Moldura comum: faixa de título em cima (o que a tela faz) e a "janela" do sistema embaixo. */
function frame(title, subtitle, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1E3A8A"/><stop offset="1" stop-color="#2563EB"/></linearGradient>
  <filter id="sh" x="-5%" y="-5%" width="110%" height="115%"><feDropShadow dx="0" dy="10" stdDeviation="14" flood-color="#0F172A" flood-opacity="0.35"/></filter></defs>
  <rect width="${W}" height="${H}" fill="url(#g)"/>
  ${symbol(48, 40, 52)}<text x="114" y="76" font-family="${F}" font-size="30" font-weight="700" fill="#fff">Distribui<tspan fill="${C.light}">Flow</tspan></text>
  ${t(48, 150, title, 44, '#fff', 800)}${t(48, 192, subtitle, 22, '#DBEAFE')}
  <g filter="url(#sh)">${r(48, 230, W - 96, H - 270, C.bg, 18)}
  ${r(48, 230, W - 96, 44, '#fff', 18)}<rect x="48" y="256" width="${W - 96}" height="18" fill="#fff"/>
  <circle cx="76" cy="252" r="7" fill="#F87171"/><circle cx="98" cy="252" r="7" fill="#FBBF24"/><circle cx="120" cy="252" r="7" fill="#34D399"/>
  ${t(150, 258, 'app.distribuiflow.tech', 15, C.mute)}</g>
  ${body}
</svg>`;
}

/* 1) Frente de caixa (PDV) */
function pdv() {
  const items = [['Cerveja Lata 350ml (cx 12)', '2 cx', 'R$ 95,80'], ['Refrigerante 2L', '3 un', 'R$ 29,70'], ['Gelo 5kg', '2 un', 'R$ 24,00'], ['Água mineral 500ml (fardo)', '1 fd', 'R$ 18,90']];
  let rows = '';
  items.forEach(([n, q, v], i) => {
    const y = 384 + i * 62;
    rows += r(80, y - 34, 640, 52, '#fff', 10) + t(100, y, n, 20, C.text, 600) + t(560, y, q, 18, C.mute, 400, 'end') + t(700, y, v, 20, C.text, 700, 'end');
  });
  const body = `
  ${r(80, 296, 640, 40, '#fff', 10)}${t(100, 323, 'Bipe o código de barras ou digite o produto…', 17, C.mute)}
  ${rows}
  ${r(760, 296, 360, 520, '#fff', 14)}
  ${t(790, 340, 'Total da venda', 20, C.mute)}${t(790, 400, 'R$ 168,40', 52, C.text, 800)}
  ${r(790, 430, 140, 52, '#DBEAFE', 10)}${t(860, 464, 'Pix', 20, C.blue, 700, 'middle')}
  ${r(950, 430, 140, 52, '#F1F5F9', 10)}${t(1020, 464, 'Dinheiro', 20, C.text, 600, 'middle')}
  ${r(790, 496, 140, 52, '#F1F5F9', 10)}${t(860, 530, 'Cartão', 20, C.text, 600, 'middle')}
  ${r(950, 496, 140, 52, '#F1F5F9', 10)}${t(1020, 530, 'Fiado', 20, C.text, 600, 'middle')}
  ${r(790, 580, 300, 64, C.green, 12)}${t(940, 621, 'Finalizar venda (F2)', 22, '#fff', 800, 'middle')}
  ${r(790, 670, 300, 120, '#FEF3C7', 12)}${t(810, 705, 'Sem internet? Continua vendendo', 17, '#92400E', 700)}
  ${t(810, 738, 'As vendas são guardadas e enviadas', 16, '#92400E')}${t(810, 764, 'sozinhas quando a conexão voltar.', 16, '#92400E')}
  ${r(80, 640, 640, 150, '#fff', 12)}${t(100, 680, 'Cliente: Bar do Zé', 19, C.text, 600)}${t(100, 712, 'Cascos: deixou 2 · levou 2 (saldo 0)', 17, C.mute)}
  ${t(100, 744, 'Fiado: limite R$ 500,00 · disponível R$ 320,00', 17, C.mute)}${t(100, 774, 'Comprovante sai na impressora térmica', 17, C.mute)}`;
  return frame('Frente de caixa rápida', 'Bipou, vendeu. E o caixa não para quando a internet cai.', body);
}

/* 2) Central de pedidos */
function pedidos() {
  const cols = [['Novos', C.blue, [['#1042', 'WhatsApp', '#16A34A', 'R$ 86,50'], ['#1043', 'iFood', '#DC2626', 'R$ 142,00']]],
    ['Preparando', C.amber, [['#1039', 'Link da loja', '#7C3AED', 'R$ 64,90'], ['#1040', 'Telefone', '#0891B2', 'R$ 210,00']]],
    ['Saiu p/ entrega', '#7C3AED', [['#1036', 'iFood', '#DC2626', 'R$ 98,00']]],
    ['Concluídos', C.green, [['#1031', 'Balcão', '#475569', 'R$ 45,00'], ['#1033', 'WhatsApp', '#16A34A', 'R$ 132,80']]]];
  let body = '';
  cols.forEach(([name, color, cards], i) => {
    const x = 80 + i * 262;
    body += r(x, 296, 246, 520, '#E2E8F0', 14) + `<rect x="${x}" y="296" width="246" height="6" rx="3" fill="${color}"/>` + t(x + 16, 336, `${name} (${cards.length})`, 19, C.text, 700);
    cards.forEach(([n, ch, chc, v], j) => {
      const y = 360 + j * 150;
      body += r(x + 12, y, 222, 132, '#fff', 12, i === 0 && j === 0 ? `stroke="${C.blue}" stroke-width="3"` : '') +
        t(x + 28, y + 36, n, 21, C.text, 800) + r(x + 120, y + 16, 100, 28, chc, 8) + t(x + 170, y + 36, ch, 14, '#fff', 700, 'middle') +
        t(x + 28, y + 74, 'Entrega · 12 min', 16, C.mute) + t(x + 28, y + 108, v, 20, C.text, 700);
    });
  });
  body += r(840, 770, 280, 40, '#FEF9C3', 20) + t(980, 796, '🔔 Aviso sonoro de pedido novo', 15, '#854D0E', 700, 'middle');
  return frame('Pedidos num lugar só', 'WhatsApp, iFood, telefone, balcão e link da loja no mesmo quadro.', body);
}

/* 3) Estoque */
function estoque() {
  const rows = [['Cerveja Lata 350ml', '48 cx', '576 un', 'OK', C.green], ['Refrigerante 2L', '6 fd', '36 un', 'Baixo', C.amber], ['Água 500ml', '20 fd', '240 un', 'OK', C.green], ['Gelo 5kg', '—', '8 un', 'Repor', C.red], ['Cerveja 600ml retornável', '30 cx', '720 un', 'OK', C.green]];
  let body = r(80, 296, 1040, 56, '#fff', 12) + t(104, 332, 'Produto', 18, C.mute, 700) + t(560, 332, 'Em caixas', 18, C.mute, 700) + t(740, 332, 'Em unidades', 18, C.mute, 700) + t(940, 332, 'Situação', 18, C.mute, 700);
  rows.forEach(([n, cx, un, st, col], i) => {
    const y = 368 + i * 62;
    body += r(80, y, 1040, 52, '#fff', 10) + t(104, y + 33, n, 20, C.text, 600) + t(560, y + 33, cx, 20, C.text) + t(740, y + 33, un, 20, C.text) +
      r(940, y + 12, 96, 28, col, 14) + t(988, y + 32, st, 15, '#fff', 700, 'middle');
  });
  body += r(80, 690, 500, 120, '#fff', 12) + t(104, 728, '♻  Cascos e vasilhames', 20, C.text, 700) + t(104, 762, 'Com clientes: 132 · Devolvidos hoje: 48', 17, C.mute) + t(104, 790, 'Termo de comodato por cliente', 17, C.mute);
  body += r(620, 690, 500, 120, '#fff', 12) + t(644, 728, '🧾  Nota de compra automática', 20, C.text, 700) + t(644, 762, 'A nota do fornecedor chega da SEFAZ', 17, C.mute) + t(644, 790, 'e entra no estoque com poucos cliques.', 17, C.mute);
  return frame('Estoque que bate', 'Compra em caixa, vende em unidade: o estoque acompanha.', body);
}

/* 4) Painel */
function painel() {
  const kpis = [['Vendas de hoje', 'R$ 3.482,40', C.text], ['Vendas do mês', 'R$ 68.915,00', C.text], ['A receber', 'R$ 4.120,00', C.text], ['Margem bruta', '31,8%', C.green]];
  let body = '';
  kpis.forEach(([l, v, c], i) => {
    const x = 80 + i * 262;
    body += r(x, 296, 246, 110, '#fff', 12) + t(x + 20, 334, l, 17, C.mute, 600) + t(x + 20, 382, v, 30, c, 800);
  });
  body += r(80, 426, 640, 390, '#fff', 12) + t(104, 466, 'Vendas por dia (últimos 14 dias)', 19, C.text, 700);
  const vals = [52, 61, 48, 70, 88, 95, 60, 55, 66, 72, 91, 99, 64, 78];
  vals.forEach((v, i) => {
    const h = v * 2.8, x = 112 + i * 42;
    body += `<rect x="${x}" y="${780 - h}" width="28" height="${h}" rx="5" fill="${i === vals.length - 1 ? C.blue : '#93C5FD'}"/>`;
  });
  body += r(740, 426, 380, 390, '#fff', 12) + t(764, 466, 'Mais vendidos', 19, C.text, 700);
  [['Cerveja Lata 350ml', 'R$ 18.420'], ['Cerveja 600ml', 'R$ 12.980'], ['Refrigerante 2L', 'R$ 6.310'], ['Gelo 5kg', 'R$ 2.940'], ['Água 500ml', 'R$ 2.105']].forEach(([n, v], i) => {
    const y = 516 + i * 58;
    body += t(764, y, `${i + 1}. ${n}`, 18, C.text, 600) + t(1096, y, v, 18, C.mute, 600, 'end') + `<rect x="764" y="${y + 12}" width="${300 - i * 50}" height="6" rx="3" fill="${C.blue}" opacity="0.7"/>`;
  });
  return frame('Seu negócio em números', 'Vendas, lucro, contas e estoque numa tela só, no computador ou no celular.', body);
}

(async () => {
  const out = path.join(__dirname, 'fotos');
  fs.mkdirSync(out, { recursive: true });
  const files = [['1-frente-de-caixa.jpg', pdv()], ['2-central-de-pedidos.jpg', pedidos()], ['3-estoque.jpg', estoque()], ['4-painel.jpg', painel()]];
  for (const [name, svg] of files) {
    const info = await sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toFile(path.join(out, name));
    console.log(name, info.width, info.height, Math.round(info.size / 1024) + ' KB');
  }
})();
