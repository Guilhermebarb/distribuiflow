'use client';
import { Bike, Check, CloudOff, MessageCircle, QrCode, ScanBarcode } from 'lucide-react';
import { ReactNode, useEffect, useRef, useState } from 'react';

const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Mostra o conteúdo com um leve "subir e aparecer" quando entra na tela. `delay` em ms (efeito cascata). */
export function Reveal({ children, delay = 0, className = '' }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduced() || !('IntersectionObserver' in window)) { setShown(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setShown(true); io.disconnect(); } }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={`df-reveal ${shown ? 'df-reveal-on' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

function Mark({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="8" fill="#2563EB" />
      <path d="M8 10h9a6 6 0 0 1 0 12H8z" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M13 16h11" stroke="#93C5FD" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

const ITEMS = [
  { d: 'Cerveja Pilsen lata 350ml', q: '12 UN', v: 47.88 },
  { d: 'Refrigerante cola 2L', q: '2 UN', v: 22.98 },
  { d: 'Gelo em cubo 5kg', q: '1 UN', v: 12.0 },
  { d: 'Água mineral 20L (casco)', q: '1 UN', v: 18.0 },
];
const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const NOTES = [
  { icon: MessageCircle, tone: 'bg-red-100 text-red-600', text: 'Novo pedido iFood #4821 · R$ 86,40' },
  { icon: QrCode, tone: 'bg-emerald-100 text-emerald-600', text: 'Pix recebido · R$ 98,86' },
  { icon: Bike, tone: 'bg-blue-100 text-blue-600', text: 'Rota 3 saiu para entrega · 6 pedidos' },
  { icon: CloudOff, tone: 'bg-amber-100 text-amber-600', text: 'Internet caiu? O caixa continua vendendo.' },
];

/** Total que "sobe" até o valor (animação curta). */
function useCountTo(target: number, ms = 450) {
  const [v, setV] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (reduced()) { setV(target); from.current = target; return; }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      setV(a + (target - a) * e);
      if (k < 1) raf = requestAnimationFrame(tick); else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

/** Caixa do topo do site: itens entrando, total subindo, venda concluída e recomeço — em ciclo. */
export function AnimatedPdv() {
  const [step, setStep] = useState(ITEMS.length); // começa cheio (sem JS / movimento reduzido)
  const [note, setNote] = useState(0);
  useEffect(() => {
    if (reduced()) return;
    setStep(0);
    // 0..4 = itens; 5 = finalizar pulsando; 6 = venda concluída; volta ao 0
    const t = setInterval(() => setStep((s) => (s >= ITEMS.length + 2 ? 0 : s + 1)), 1300);
    const n = setInterval(() => setNote((x) => (x + 1) % NOTES.length), 3200);
    return () => { clearInterval(t); clearInterval(n); };
  }, []);
  const count = Math.min(step, ITEMS.length);
  const subtotal = ITEMS.slice(0, count).reduce((a, i) => a + i.v, 0);
  const cashback = count === ITEMS.length ? 2 : 0;
  const total = useCountTo(Math.max(0, subtotal - cashback));
  const done = step === ITEMS.length + 2;
  const finishing = step === ITEMS.length + 1;
  const N1 = NOTES[note];
  const N2 = NOTES[(note + 2) % NOTES.length];
  return (
    <div className="relative">
      <div className="absolute -inset-6 -z-10 rounded-[2rem] bg-gradient-to-tr from-blue-500/30 via-sky-400/20 to-transparent blur-2xl df-glow" />
      <div className="df-float overflow-hidden rounded-2xl border border-white/20 bg-white shadow-2xl shadow-blue-950/40">
        <div className="flex items-center gap-2 bg-blue-950 px-4 py-2.5 text-xs text-white">
          <Mark /><span className="font-semibold">Frente de caixa</span>
          <span className="ml-auto flex items-center gap-1.5 rounded bg-white/15 px-2 py-0.5"><span className="df-dot h-1.5 w-1.5 rounded-full bg-emerald-400" /> Caixa 01 · aberto</span>
        </div>
        <div className="grid gap-3 p-4 sm:grid-cols-[1fr_170px]">
          <div className="space-y-2">
            <div className="relative flex items-center gap-2 overflow-hidden rounded-lg border border-blue-500 px-3 py-2 text-xs text-slate-400">
              <ScanBarcode className="h-4 w-4 text-slate-500" />
              {step < ITEMS.length ? <span className="text-slate-600">Lendo código de barras…</span> : 'Código de barras ou nome'}
              {step < ITEMS.length && <span className="df-scan absolute inset-y-0 w-16 bg-gradient-to-r from-transparent via-red-400/40 to-transparent" />}
            </div>
            <div className="min-h-[124px] space-y-1.5">
              {ITEMS.slice(0, count).map((it, i) => (
                <div key={`${it.d}-${i}`} className={`df-line flex items-center justify-between gap-2 border-b border-slate-100 pb-1.5 text-xs ${i === count - 1 && step <= ITEMS.length ? 'df-line-new' : ''}`}>
                  <span className="truncate font-medium text-slate-800">{it.d}</span>
                  <span className="whitespace-nowrap text-slate-500">{it.q} · <b className="text-slate-800">{brl(it.v)}</b></span>
                </div>
              ))}
            </div>
          </div>
          <div className="flex flex-col justify-between gap-3 rounded-xl bg-slate-50 p-3 text-xs">
            <div className="space-y-1 text-slate-600">
              <p className="flex justify-between"><span>Subtotal</span><span>{brl(subtotal)}</span></p>
              <p className="flex justify-between"><span>Cashback</span><span className={cashback ? 'text-red-600' : ''}>{cashback ? `- ${brl(cashback)}` : '—'}</span></p>
            </div>
            <div><p className="text-slate-500">TOTAL</p><p className="text-2xl font-extrabold tabular-nums text-slate-900">{brl(total)}</p></div>
            <div className={`rounded-lg py-2 text-center font-bold text-white transition-colors ${done ? 'bg-emerald-600' : 'bg-emerald-500'} ${finishing ? 'df-press' : ''}`}>
              {done ? <span className="inline-flex items-center gap-1"><Check className="h-4 w-4" /> Venda concluída</span> : 'FINALIZAR (F10)'}
            </div>
          </div>
        </div>
      </div>
      <div className="df-float-slow absolute -bottom-5 -left-4 hidden sm:block">
        <div key={`a-${note}`} className="df-pop flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-lg">
          <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${N1.tone}`}><N1.icon className="h-4 w-4" /></span>{N1.text}
        </div>
      </div>
      <div className="df-float-slow absolute -right-3 -top-4 hidden sm:block" style={{ animationDelay: '-2s' }}>
        <div key={`b-${note}`} className="df-pop flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-lg" style={{ animationDelay: '0.2s' }}>
          <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${N2.tone}`}><N2.icon className="h-4 w-4" /></span>{N2.text}
        </div>
      </div>
    </div>
  );
}
