'use client';
import { ArrowUpRight, Bike, Check, CloudOff, MessageCircle, QrCode, ScanBarcode } from 'lucide-react';
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';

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

export type Segment = { title: string; bullets: string[]; image: string; alt: string };

/** Cartões com foto por segmento: passam sozinhos, param ao passar o mouse/tocar, bolinhas clicáveis, arrastáveis no celular. */
export function SegmentCarousel({ items, href }: { items: Segment[]; href: string }) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [pages, setPages] = useState(items.length);
  const paused = useRef(false);
  const measure = useCallback(() => {
    const el = track.current;
    const card = el?.firstElementChild as HTMLElement | null;
    if (!el || !card) return { step: 1, visible: 1 };
    const step = card.offsetWidth + parseFloat(getComputedStyle(el).columnGap || '0');
    return { step, visible: Math.max(1, Math.round(el.clientWidth / step)) };
  }, []);
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const update = () => {
      const { step, visible } = measure();
      setPages(Math.max(1, items.length - visible + 1));
      setActive(Math.round(el.scrollLeft / step));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => { el.removeEventListener('scroll', update); window.removeEventListener('resize', update); };
  }, [items.length, measure]);
  const go = useCallback((i: number) => {
    const el = track.current;
    if (!el) return;
    el.scrollTo({ left: i * measure().step, behavior: reduced() ? 'auto' : 'smooth' });
  }, [measure]);
  useEffect(() => {
    if (reduced() || pages <= 1) return;
    const t = setInterval(() => { if (!paused.current) go((active + 1) % pages); }, 4500);
    return () => clearInterval(t);
  }, [active, pages, go]);
  return (
    <div onMouseEnter={() => { paused.current = true; }} onMouseLeave={() => { paused.current = false; }} onTouchStart={() => { paused.current = true; }}>
      <div ref={track} className="df-no-scrollbar -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-6 overflow-x-auto scroll-smooth px-4 pb-2 sm:mx-0 sm:scroll-px-0 sm:px-0">
        {items.map((s) => (
          <a key={s.title} href={href} className="group relative aspect-[9/8] w-[85%] shrink-0 snap-start overflow-hidden rounded-3xl bg-slate-900 shadow-lg sm:w-[calc(50%-12px)] lg:w-[calc((100%-48px)/3)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={s.image} alt={s.alt} loading="lazy" className="absolute inset-0 h-full w-full object-cover transition-transform duration-700 group-hover:scale-110" />
            <div className="absolute inset-0 bg-gradient-to-t from-blue-950/95 via-blue-950/45 to-blue-950/5" />
            <div className="absolute inset-x-0 bottom-0 p-6 text-white">
              <h3 className="text-xl font-extrabold !text-white">{s.title}</h3>
              <ul className="mt-2 space-y-0.5 text-sm text-blue-50">
                {s.bullets.map((b) => <li key={b} className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-sky-300" />{b}</li>)}
              </ul>
            </div>
            <span className="absolute bottom-6 right-6 flex h-9 w-9 items-center justify-center rounded-full bg-white text-blue-700 shadow-md transition group-hover:rotate-45 group-hover:scale-110" aria-hidden>
              <ArrowUpRight className="h-5 w-5" />
            </span>
          </a>
        ))}
      </div>
      {pages > 1 && (
        <div className="mt-6 flex justify-center gap-2" role="tablist" aria-label="Segmentos">
          {Array.from({ length: pages }, (_, i) => (
            <button key={i} type="button" role="tab" aria-selected={i === active} aria-label={`Ir para o grupo ${i + 1}`} onClick={() => go(i)}
              className={`h-2.5 rounded-full transition-all duration-300 ${i === active ? 'w-10 bg-blue-950' : 'w-2.5 bg-slate-300 hover:bg-slate-400'}`} />
          ))}
        </div>
      )}
    </div>
  );
}
