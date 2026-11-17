/**
 * Ilustrações próprias do DistribuiFlow (tema depósito de bebidas), em SVG leve e nas cores da marca.
 * Funcionam no tema claro e escuro: o neutro usa a cor do texto (currentColor) com transparência.
 */
import type { ReactNode } from 'react';

export type ArtName = 'caixa' | 'pedidos' | 'estoque' | 'busca' | 'dinheiro' | 'entrega' | 'tampinha' | 'erro';

const B = '#2563EB', L = '#93C5FD', Y = '#FACC15';

const shadow = <ellipse cx="100" cy="128" rx="62" ry="7" fill="currentColor" opacity="0.08" />;

const ARTS: Record<ArtName, ReactNode> = {
  // Engradado vazio com uma garrafa deitada
  caixa: (<>{shadow}
    <rect x="48" y="58" width="104" height="64" rx="8" fill={B} />
    <rect x="48" y="58" width="104" height="14" rx="6" fill="#1D4ED8" />
    {[0, 1, 2, 3].map((i) => <rect key={i} x={60 + i * 22} y="80" width="14" height="30" rx="4" fill="#1E3A8A" opacity="0.55" />)}
    <rect x="86" y="88" width="28" height="12" rx="4" fill={L} />
    <g transform="rotate(-18 150 52)"><rect x="132" y="44" width="40" height="14" rx="6" fill={L} /><rect x="170" y="47" width="10" height="8" rx="2" fill={Y} /></g>
    <circle cx="44" cy="40" r="5" fill={Y} /><circle cx="160" cy="26" r="3" fill={L} />
  </>),
  // Comanda/cupom com relógio
  pedidos: (<>{shadow}
    <path d="M62 24h64v96l-8-6-8 6-8-6-8 6-8-6-8 6-8-6-8 6z" fill="#fff" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
    {[40, 52, 64, 76].map((y, i) => <rect key={y} x="72" y={y} width={i % 2 ? 30 : 44} height="6" rx="3" fill="currentColor" opacity="0.18" />)}
    <rect x="72" y="92" width="44" height="8" rx="4" fill={B} />
    <circle cx="140" cy="58" r="20" fill={Y} /><path d="M140 46v12l8 6" stroke="#0F172A" strokeWidth="4" fill="none" strokeLinecap="round" />
  </>),
  // Caixas empilhadas
  estoque: (<>{shadow}
    <rect x="52" y="78" width="46" height="44" rx="6" fill={B} /><rect x="102" y="78" width="46" height="44" rx="6" fill="#1D4ED8" />
    <rect x="77" y="36" width="46" height="42" rx="6" fill={L} />
    {[[75, 78], [125, 78], [100, 36]].map(([x, y]) => <rect key={`${x}-${y}`} x={x - 8} y={y} width="16" height="10" rx="2" fill={Y} />)}
    <path d="M150 40l8-8m0 0l8 8m-8-8v24" stroke={B} strokeWidth="4" strokeLinecap="round" fill="none" />
  </>),
  // Lupa sobre etiqueta
  busca: (<>{shadow}
    <g transform="rotate(-8 92 74)"><path d="M54 52h64l14 22-14 22H54z" fill={Y} /><circle cx="66" cy="74" r="5" fill="#0F172A" opacity="0.6" />
      <rect x="80" y="66" width="34" height="6" rx="3" fill="#0F172A" opacity="0.5" /><rect x="80" y="78" width="22" height="6" rx="3" fill="#0F172A" opacity="0.3" /></g>
    <circle cx="128" cy="58" r="22" fill="none" stroke={B} strokeWidth="8" /><circle cx="128" cy="58" r="14" fill={L} opacity="0.5" />
    <path d="M144 74l16 16" stroke={B} strokeWidth="10" strokeLinecap="round" />
  </>),
  // Moedas e nota
  dinheiro: (<>{shadow}
    <rect x="46" y="54" width="92" height="52" rx="8" fill="#22C55E" opacity="0.85" /><circle cx="92" cy="80" r="14" fill="#fff" opacity="0.7" />
    <text x="92" y="86" textAnchor="middle" fontSize="16" fontWeight="800" fill="#15803D">$</text>
    {[0, 1, 2].map((i) => <ellipse key={i} cx="146" cy={112 - i * 10} rx="20" ry="7" fill={i === 2 ? Y : '#EAB308'} />)}
    <circle cx="58" cy="36" r="4" fill={Y} />
  </>),
  // Moto de entrega com caixa
  entrega: (<>{shadow}
    <circle cx="66" cy="112" r="14" fill="none" stroke="#0F172A" strokeWidth="6" opacity="0.75" /><circle cx="140" cy="112" r="14" fill="none" stroke="#0F172A" strokeWidth="6" opacity="0.75" />
    <path d="M66 112h30l14-30h22l8 30" stroke={B} strokeWidth="8" fill="none" strokeLinejoin="round" strokeLinecap="round" />
    <rect x="58" y="62" width="40" height="34" rx="5" fill={Y} /><rect x="58" y="62" width="40" height="8" rx="3" fill="#EAB308" />
    <path d="M124 82l10-16" stroke={B} strokeWidth="6" strokeLinecap="round" />
    {[0, 1, 2].map((i) => <rect key={i} x={20 + i * 6} y={70 + i * 12} width={24 - i * 6} height="4" rx="2" fill={L} />)}
  </>),
  // Tampinha perdida (página não encontrada)
  tampinha: (<>{shadow}
    <circle cx="100" cy="76" r="40" fill={B} />
    {Array.from({ length: 21 }).map((_, i) => { const a = (i / 21) * Math.PI * 2; return <circle key={i} cx={100 + Math.cos(a) * 40} cy={76 + Math.sin(a) * 40} r="5" fill={B} />; })}
    <circle cx="100" cy="76" r="28" fill="#1D4ED8" />
    <text x="100" y="86" textAnchor="middle" fontSize="28" fontWeight="900" fill="#fff">404</text>
    <circle cx="40" cy="40" r="5" fill={Y} /><circle cx="162" cy="30" r="4" fill={L} />
  </>),
  // Garrafa quebrada (erro inesperado)
  erro: (<>{shadow}
    <g transform="rotate(-10 96 80)"><rect x="80" y="44" width="34" height="76" rx="10" fill={L} /><rect x="88" y="24" width="18" height="24" rx="5" fill={L} />
      <rect x="86" y="18" width="22" height="8" rx="3" fill={Y} /><rect x="84" y="70" width="26" height="22" rx="3" fill={B} /></g>
    <path d="M128 96l14-10 4 14 12-6" stroke="#F43F5E" strokeWidth="5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="146" cy="44" r="12" fill="#F43F5E" /><rect x="144" y="36" width="4" height="10" rx="2" fill="#fff" /><circle cx="146" cy="50" r="2.5" fill="#fff" />
  </>),
};

/** Escolhe a ilustração pelo assunto do texto (para as telas vazias). */
export function artFor(text: string): ArtName {
  const t = text.toLowerCase();
  if (/busca|encontrad|resultado|filtro/.test(t)) return 'busca';
  if (/pedido|comanda|mesa|nota|cupom|venda/.test(t)) return 'pedidos';
  if (/produto|estoque|invent|lote|vasilham|casco|embalag/.test(t)) return 'estoque';
  if (/conta|fatura|pagamento|receb|caixa aberto|lançament|financ|cobran/.test(t)) return 'dinheiro';
  if (/entrega|rota|motoboy|entregador/.test(t)) return 'entrega';
  return 'caixa';
}

export function Illustration({ name, className = 'h-32 w-48' }: { name: ArtName; className?: string }) {
  return (
    <svg viewBox="0 0 200 140" className={`text-muted ${className}`} aria-hidden="true" role="img">
      {ARTS[name]}
    </svg>
  );
}
