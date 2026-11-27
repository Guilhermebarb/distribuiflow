'use client';
import { PlayCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

/**
 * "Ver o sistema em 30 segundos": abre um vídeo vertical (formato celular) numa janela.
 * O vídeo só é baixado quando a pessoa clica (preload="none"), para não pesar a página.
 */
export function DemoVideoButton({ className = '' }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    video.current?.play().catch(() => undefined);
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; };
  }, [open]);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`inline-flex items-center gap-2 rounded-xl px-5 py-3.5 text-base font-semibold text-white ring-1 ring-white/40 hover:bg-white/10 ${className}`}>
        <PlayCircle className="h-5 w-5" /> Ver o sistema em 30 segundos
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label="Vídeo: o DistribuiFlow em 30 segundos"
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/85 p-4" onClick={() => setOpen(false)}>
          <div className="relative w-full max-w-[340px]" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setOpen(false)} aria-label="Fechar vídeo"
              className="absolute -top-11 right-0 inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-sm font-medium text-white hover:bg-white/20">
              <X className="h-4 w-4" /> Fechar
            </button>
            <video ref={video} src="/site/video/sistema-30s.mp4" poster="/site/video/sistema-30s.jpg" controls playsInline preload="none"
              className="aspect-[9/16] max-h-[80vh] w-full rounded-2xl bg-black shadow-2xl">
              Seu navegador não reproduz vídeos.
            </video>
            <p className="mt-3 text-center text-sm text-slate-300">Caixa sem internet · pedidos · nota fiscal · estoque</p>
          </div>
        </div>
      )}
    </>
  );
}
