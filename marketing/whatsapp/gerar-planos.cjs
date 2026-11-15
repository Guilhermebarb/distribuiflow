// Imagens dos planos para o catálogo do WhatsApp (estilo etiqueta de gôndola).
const path = require('node:path');
const { etiqueta, png } = require('../social/gerar.cjs');
const planos = [
  ['essencial', 'PLANO ESSENCIAL', 'R$ 149', 'por mês · até 2 usuários', 'DEPÓSITO DE BALCÃO'],
  ['pro', 'PLANO PRO', 'R$ 249', 'por mês · até 5 usuários', 'DELIVERY E IFOOD'],
  ['business', 'PLANO BUSINESS', 'R$ 399', 'por mês · até 15 usuários', 'DISTRIBUIDORA'],
];
(async () => {
  for (const [slug, topo, grande, meio, rodape] of planos) {
    await png(etiqueta({ etiqueta: { topo, grande, meio, rodape, faixa: 'TESTE GRÁTIS 14 DIAS' } }), path.join(__dirname, `plano-${slug}.png`));
    console.log('ok', slug);
  }
})();
