'use client';
import { PlayCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Card } from './ui';

/** Central de ajuda › Vídeos rápidos (formato celular). O vídeo só carrega quando a pessoa clica. */
const VIDEOS = [
  { slug: 'caixa-sem-internet', title: 'Caixa sem internet', text: 'O PDV continua vendendo e envia tudo quando a conexão volta.' },
  { slug: 'central-de-pedidos', title: 'Central de pedidos', text: 'WhatsApp, iFood, telefone e balcão no mesmo quadro.' },
  { slug: 'nota-de-compra', title: 'Nota de compra automática', text: 'A nota do fornecedor chega da SEFAZ e entra no estoque.' },
  { slug: 'estoque-minimo', title: 'Estoque mínimo', text: 'Aviso de reposição e sugestão de compra.' },
];

export function HelpVideos() {
  const [open, setOpen] = useState<(typeof VIDEOS)[number] | null>(null);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    document.addEventListener('keydown', onKey);
    ref.current?.play().catch(() => undefined);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <Card title="Vídeos rápidos" className="mb-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {VIDEOS.map((v) => (
          <button key={v.slug} type="button" onClick={() => setOpen(v)} className="group overflow-hidden rounded-xl border border-base text-left transition hover:border-brand">
            <div className="relative aspect-[9/12] overflow-hidden bg-slate-900">
              <img src={`/site/video/ajuda-${v.slug}.jpg`} alt="" loading="lazy" className="h-full w-full object-cover object-top opacity-90 transition group-hover:scale-105" />
              <PlayCircle className="absolute inset-0 m-auto h-12 w-12 text-white drop-shadow" />
            </div>
            <div className="p-2.5"><p className="text-sm font-semibold">{v.title}</p><p className="text-xs text-muted">{v.text}</p></div>
          </button>
        ))}
      </div>
      {open && (
        <div role="dialog" aria-modal="true" aria-label={`Vídeo: ${open.title}`} className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/85 p-4" onClick={() => setOpen(null)}>
          <div className="relative w-full max-w-[340px]" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setOpen(null)} aria-label="Fechar vídeo" className="absolute -top-11 right-0 inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-sm text-white hover:bg-white/20"><X className="h-4 w-4" /> Fechar</button>
            <video ref={ref} src={`/site/video/ajuda-${open.slug}.mp4`} poster={`/site/video/ajuda-${open.slug}.jpg`} controls playsInline preload="none" className="aspect-[9/16] max-h-[80vh] w-full rounded-2xl bg-black" />
            <p className="mt-3 text-center text-sm text-slate-200">{open.title}</p>
          </div>
        </div>
      )}
    </Card>
  );
}
