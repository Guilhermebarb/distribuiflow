export * from './permissions';
export * from './units';
export * from './modules';
export * from './open-api';
export * from './ncm';

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Dinheiro',
  PIX: 'Pix',
  DEBIT_CARD: 'Cartão de débito',
  CREDIT_CARD: 'Cartão de crédito',
  BANK_TRANSFER: 'Transferência bancária',
  STORE_CREDIT: 'Crédito ao cliente (a prazo)',
};

export const STOCK_MOVEMENT_LABELS: Record<string, string> = {
  PURCHASE_IN: 'Entrada por compra',
  SALE_OUT: 'Saída por venda',
  RESERVATION: 'Reserva de pedido',
  RESERVATION_RELEASE: 'Liberação de reserva',
  CUSTOMER_RETURN: 'Devolução de cliente',
  SUPPLIER_RETURN: 'Devolução a fornecedor',
  ADJUSTMENT_IN: 'Ajuste positivo',
  ADJUSTMENT_OUT: 'Ajuste negativo',
  LOSS: 'Perda',
  INVENTORY: 'Inventário',
  TRANSFER_IN: 'Transferência (entrada)',
  TRANSFER_OUT: 'Transferência (saída)',
  REVERSAL: 'Estorno',
};
