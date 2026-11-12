'use client';
import { useEffect, useState } from 'react';
import { Logo } from './logo';

/**
 * Painel do login: uma esteira de expedição com caixas marcadas pela conversão de embalagem
 * e o "movimento do dia" de uma distribuidora. Ilustrativo (não são dados reais).
 */
const BOXES = [
  { label: 'CX · 24 UN', sku: 'REFRI LATA 350', w: 92 },
  { label: 'FD · 12 UN', sku: 'ÁGUA 1,5 L', w: 78 },
  { label: 'PCT · 6 UN', sku: 'DETERGENTE', w: 64 },
  { label: 'CX · 48 UN', sku: 'COPO 200 ML', w: 104 },
  { label: 'FD · 6 UN', sku: 'ÓLEO 900 ML', w: 70 },
  { label: 'CX · 12 UN', sku: 'CERVEJA 600', w: 86 },
];

const EVENTS = [
  { tag: 'WhatsApp', text: 'Pedido 1042 · Mercado Bom Preço', value: 'R$ 386,00' },
  { tag: 'Pix', text: 'Pagamento confirmado no caixa 01', value: 'R$ 74,90' },
  { tag: 'Estoque', text: 'Entrada NF 8812 · 10 CX → 240 UN', value: '+240 UN' },
  { tag: 'Entrega', text: 'Pedido 1039 saiu para entrega', value: 'Rota Centro' },
  { tag: 'Financeiro', text: 'Boleto baixado · Padaria Estrela', value: 'R$ 1.210,00' },
  { tag: 'PDV', text: 'Venda 2231 · 3 FD água + 1 CX refri', value: 'R$ 162,40' },
  { tag: 'Alerta', text: 'Copo 200 ml abaixo do mínimo', value: '18 UN' },
];

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(m.matches);
    const on = () => setReduced(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return reduced;
}

export function Conveyor({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`df-belt ${compact ? 'df-belt--compact' : ''}`} aria-hidden>
      <div className="df-belt-track">
        {BOXES.map((b, i) => (
          <div key={i} className="df-box" style={{ width: compact ? Math.max(58, b.w * 0.72) : b.w, animationDelay: `${-(i * 4.5)}s` }}>
            <span className="df-box-tape" />
            {!compact && <span className="df-box-sku">{b.sku}</span>}
            <span className="df-box-label">{b.label}</span>
          </div>
        ))}
      </div>
      <div className="df-rollers" />
    </div>
  );
}

function Feed() {
  const reduced = useReducedMotion();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (reduced) return;
    const t = setInterval(() => setTick((x) => x + 1), 2600);
    return () => clearInterval(t);
  }, [reduced]);
  const rows = [0, 1, 2, 3].map((k) => ({ ...EVENTS[(tick + 3 - k) % EVENTS.length], key: tick - k }));
  return (
    <ol className="df-feed" aria-label="Exemplo do movimento de uma distribuidora">
      {rows.map((e, i) => (
        <li key={e.key} className="df-feed-row" style={{ opacity: 1 - i * 0.24 }}>
          <span className="df-feed-tag">{e.tag}</span>
          <span className="df-feed-text">{e.text}</span>
          <span className="df-feed-value">{e.value}</span>
        </li>
      ))}
    </ol>
  );
}

export function AuthShowcase() {
  return (
    <aside className="df-showcase hidden lg:flex">
      <div className="flex items-center justify-between">
        <Logo className="text-white [&_span_span]:text-[#8DB4FF]" />
        <span className="df-live"><span className="df-live-dot" /> Movimento do dia</span>
      </div>
      <div className="df-hero">
        <h2 className="df-headline">Cada caixa<br />no lugar certo.</h2>
        <p className="df-sub">Pedidos do WhatsApp e do link da loja, PDV, estoque em caixas e unidades e o financeiro andando no mesmo fluxo.</p>
      </div>
      <div className="space-y-6">
        <Conveyor />
        <Feed />
        <p className="df-foot">Exemplo ilustrativo · © DistribuiFlow</p>
      </div>
    </aside>
  );
}
