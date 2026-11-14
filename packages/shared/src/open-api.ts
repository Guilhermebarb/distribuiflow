import type { PermissionKey } from './permissions';

/**
 * Permissões que uma chave de API pode receber. Ficam de fora usuários, configurações, assinatura,
 * fiscal, caixa e autorizações especiais: essas ações continuam só pela tela, com uma pessoa logada.
 */
export const API_KEY_SCOPES: PermissionKey[] = [
  'products.view', 'products.manage', 'products.price',
  'customers.view', 'customers.manage', 'customers.export',
  'suppliers.view', 'suppliers.manage',
  'stock.view',
  'purchases.view',
  'sales.view',
  'orders.view', 'orders.manage',
  'finance.view',
  'reports.view',
];

/** Eventos que podem ser enviados aos webhooks (o corpo traz o tipo do objeto e o id; os detalhes vêm pela API). */
export const WEBHOOK_EVENTS = {
  'sale.completed': 'Venda concluída',
  'sale.cancelled': 'Venda cancelada',
  'sale.returned': 'Devolução de venda',
  'order.created': 'Pedido criado',
  'order.updated': 'Pedido alterado',
  'order.status_changed': 'Pedido mudou de situação',
  'order.cancelled': 'Pedido cancelado',
  'order.delivered': 'Pedido entregue',
  'product.created': 'Produto cadastrado',
  'product.updated': 'Produto alterado',
  'product.deleted': 'Produto excluído',
  'customer.created': 'Cliente cadastrado',
  'customer.updated': 'Cliente alterado',
  'purchase.received': 'Compra recebida no estoque',
  'stock.adjusted': 'Ajuste de estoque',
  'fiscal.issued': 'Nota fiscal emitida',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
