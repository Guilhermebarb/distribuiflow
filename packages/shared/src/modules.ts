/**
 * Módulos do negócio: o que a empresa disse que usa. Servem para ADAPTAR a experiência (menu, atalhos,
 * primeiros passos e cartões de configuração). Não são permissão nem plano: desligar só esconde, nada é apagado,
 * e o que o plano não inclui continua bloqueado pelo plano.
 */
export interface BusinessModules {
  /** Venda no balcão: PDV e caixa */
  counter: boolean;
  /** Delivery para o consumidor: WhatsApp, iFood, link de pedidos, motoboy */
  delivery: boolean;
  /** Venda para outros comércios: a prazo, tabela de preço por cliente, régua de cobrança, rotas */
  wholesale: boolean;
  /** Vendedores na rua (pré-venda) */
  field: boolean;
}

export const BUSINESS_MODULES: { key: keyof BusinessModules; label: string; hint: string }[] = [
  { key: 'counter', label: 'No balcão / loja', hint: 'PDV (frente de caixa), caixa, maquininha, NFC-e' },
  { key: 'delivery', label: 'Delivery para o consumidor', hint: 'WhatsApp, iFood, link de pedidos, entregas por motoboy' },
  { key: 'wholesale', label: 'Para outros comércios', hint: 'Bares, mercados e restaurantes: a prazo, tabela de preço por cliente, rotas, cobrança, NF-e' },
  { key: 'field', label: 'Tenho vendedores na rua', hint: 'Carteira de clientes, visitas, pedido no celular e metas' },
];

/** Empresas antigas (sem escolha registrada) ficam com tudo ligado. */
export const ALL_MODULES: BusinessModules = { counter: true, delivery: true, wholesale: true, field: true };

export function modulesOf(raw: unknown): BusinessModules {
  if (!raw || typeof raw !== 'object') return { ...ALL_MODULES };
  const r = raw as Partial<BusinessModules>;
  return { counter: r.counter !== false, delivery: r.delivery !== false, wholesale: r.wholesale !== false, field: r.field !== false };
}

/** Pelo menos um jeito de vender precisa estar ligado. */
export function anyModule(m: BusinessModules) {
  return m.counter || m.delivery || m.wholesale || m.field;
}
