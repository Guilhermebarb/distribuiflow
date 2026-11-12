import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export const cn = (...v: ClassValue[]) => twMerge(clsx(v));

const brlFmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const numFmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });

export const brl = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : brlFmt.format(Number(v)));
export const num = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : numFmt.format(Number(v)));
export const pct = (v: unknown) => (v === null || v === undefined ? '—' : `${numFmt.format(Number(v))}%`);

export function date(v: unknown, withTime = false) {
  if (!v) return '—';
  const s = String(v);
  // Datas no formato AAAA-MM-DD (agregações por dia) não devem sofrer conversão de fuso.
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(s)) return s.split('-').reverse().join('/');
  const d = new Date(s);
  return withTime ? d.toLocaleString('pt-BR') : d.toLocaleDateString('pt-BR');
}

/** Converte entrada brasileira ("1.234,56") em string decimal ("1234.56"). */
export function parseDecimal(v: string) {
  const s = v.trim();
  if (!s) return '';
  return s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
}

export function maskCpfCnpj(v: string) {
  const d = v.replace(/\D/g, '').slice(0, 14);
  if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
}

export function maskPhone(v: string) {
  const d = v.replace(/\D/g, '').slice(0, 11);
  return d.length > 10 ? d.replace(/(\d{2})(\d{5})(\d{0,4})/, '($1) $2-$3') : d.replace(/(\d{2})(\d{4})(\d{0,4})/, '($1) $2-$3');
}

export const STATUS_LABELS: Record<string, string> = {
  COMPLETED: 'Concluída', CANCELLED: 'Cancelada', PENDING: 'Pendente', PARTIAL: 'Parcial', PAID: 'Pago', REFUNDED: 'Estornado',
  DELIVERED: 'Entregue', PARTIALLY_RETURNED: 'Devolução parcial', RETURNED: 'Devolvida', OPEN: 'Aberto', CLOSED: 'Fechado',
  DRAFT: 'Rascunho', APPROVED: 'Aprovado', PARTIALLY_RECEIVED: 'Receb. parcial', RECEIVED: 'Recebido', ACTIVE: 'Ativo',
  BLOCKED: 'Bloqueado', INACTIVE: 'Inativo', SUSPENDED: 'Suspensa', TRIALING: 'Avaliação', PAST_DUE: 'Em atraso',
  CONFIRMED: 'Confirmado', EXPIRED: 'Expirado', FAILED: 'Falhou', PENDING_APPROVAL: 'Aguardando aprovação',
  NOT_REQUESTED: 'Não emitido', AUTHORIZED: 'Autorizado', REJECTED: 'Rejeitado',
};

export const MOVEMENT_LABELS: Record<string, string> = {
  PURCHASE_IN: 'Entrada por compra', SALE_OUT: 'Saída por venda', CUSTOMER_RETURN: 'Devolução de cliente', SUPPLIER_RETURN: 'Devolução a fornecedor',
  ADJUSTMENT_IN: 'Ajuste positivo', ADJUSTMENT_OUT: 'Ajuste negativo', LOSS: 'Perda', INVENTORY: 'Inventário', REVERSAL: 'Estorno',
  RESERVATION: 'Reserva', RESERVATION_RELEASE: 'Liberação de reserva', TRANSFER_IN: 'Transferência (entrada)', TRANSFER_OUT: 'Transferência (saída)',
};

export const METHOD_LABELS: Record<string, string> = {
  CASH: 'Dinheiro', PIX: 'Pix', DEBIT_CARD: 'Débito', CREDIT_CARD: 'Crédito', BANK_TRANSFER: 'Transferência', STORE_CREDIT: 'A prazo',
};
