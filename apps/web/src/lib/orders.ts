import { brl } from './format';

export const CHANNELS: { key: string; label: string; color: string }[] = [
  { key: 'WHATSAPP', label: 'WhatsApp', color: 'bg-green-600' },
  { key: 'PHONE', label: 'Telefone', color: 'bg-slate-600' },
  { key: 'COUNTER', label: 'Balcão', color: 'bg-slate-500' },
  { key: 'ONLINE_LINK', label: 'Link de pedidos', color: 'bg-brand' },
  { key: 'FIELD_SALES', label: 'Vendedor externo', color: 'bg-indigo-600' },
  { key: 'IFOOD', label: 'iFood', color: 'bg-red-600' },
  { key: 'ZE_DELIVERY', label: 'Zé Delivery', color: 'bg-yellow-500' },
  { key: 'RAPPI', label: 'Rappi', color: 'bg-orange-500' },
  { key: 'AIQFOME', label: 'Aiqfome', color: 'bg-purple-600' },
  { key: 'OTHER', label: 'Outro', color: 'bg-slate-400' },
];
export const APP_CHANNELS = ['IFOOD', 'ZE_DELIVERY', 'RAPPI', 'AIQFOME'];
export const channelOf = (k: string) => CHANNELS.find((c) => c.key === k) ?? CHANNELS[CHANNELS.length - 1];

export const ORDER_PAYMENT_LABELS: Record<string, string> = {
  CASH: 'Dinheiro na entrega', PIX: 'Pix', DEBIT_CARD: 'Cartão de débito', CREDIT_CARD: 'Cartão de crédito',
  BANK_TRANSFER: 'Transferência', ON_ACCOUNT: 'A prazo (crediário)', PAID_IN_APP: 'Pago no aplicativo',
};

export const ORDER_STATUS: Record<string, string> = {
  NEW: 'Novo', CONFIRMED: 'Confirmado', PREPARING: 'Em separação', OUT_FOR_DELIVERY: 'Saiu para entrega', DELIVERED: 'Entregue', CANCELLED: 'Cancelado', EDITED: 'Alterado',
  NOTE: 'Aviso',
};

/** Link wa.me: abre o WhatsApp do operador com a mensagem pronta (nada é enviado automaticamente). */
export function waLink(phone: string | null | undefined, text: string) {
  const d = (phone ?? '').replace(/\D/g, '');
  const full = d.length === 10 || d.length === 11 ? `55${d}` : d;
  return `https://wa.me/${full}?text=${encodeURIComponent(text)}`;
}

export function orderSummaryText(o: any) {
  const lines = o.items.map((i: any) => `• ${Number(i.quantity).toLocaleString('pt-BR')} ${i.unitCode} ${i.description} — ${brl(i.total)}`);
  return [
    ...lines,
    Number(o.deliveryFee) > 0 ? `Entrega: ${brl(o.deliveryFee)}` : '',
    `*Total: ${brl(o.total)}*`,
    `Pagamento: ${ORDER_PAYMENT_LABELS[o.paymentMethod] ?? o.paymentMethod}${o.changeFor ? ` (troco para ${brl(o.changeFor)})` : ''}`,
  ].filter(Boolean).join('\n');
}

export function addressText(o: any) {
  if (o.deliveryType === 'PICKUP') return 'Retirada no local';
  return [[o.street, o.addressNumber].filter(Boolean).join(', '), o.complement, o.district, [o.city, o.state].filter(Boolean).join('/'), o.reference ? `Ref.: ${o.reference}` : ''].filter(Boolean).join(' · ');
}

export function minutesAgo(iso: string) {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'agora';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h${String(m % 60).padStart(2, '0')}` : `${Math.floor(h / 24)}d`;
}

/** Bipe curto via Web Audio (sem arquivo de som). */
export function beep() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    [0, 0.25].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.2, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.2);
    });
  } catch {
    /* navegador sem suporte a áudio */
  }
}
