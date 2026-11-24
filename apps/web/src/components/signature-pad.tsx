'use client';
import { Eraser } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from './ui';

/**
 * Campo de assinatura com o dedo (celular) ou mouse. Devolve a imagem PNG (data URL) a cada traço,
 * ou null quando limpo. Fundo branco para a assinatura ficar legível em qualquer tela.
 */
export function SignaturePad({ onChange, height = 160 }: { onChange: (dataUrl: string | null) => void; height?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  /** Tamanho lógico do desenho (fixado na abertura); o toque é convertido pela largura exibida atual. */
  const logical = useRef({ w: 1, h: 1 });
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const c = ref.current!;
    const ratio = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    c.width = Math.round(c.clientWidth * ratio);
    c.height = Math.round(height * ratio);
    logical.current = { w: c.clientWidth || 1, h: height };
    const ctx = c.getContext('2d')!;
    ctx.scale(ratio, ratio);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111827';
  }, [height]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Se a tela girar, a largura exibida muda mas o desenho não é refeito (apagaria a assinatura): converte a escala.
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * logical.current.w) / (r.width || 1), y: ((e.clientY - r.top) * logical.current.h) / (r.height || 1) };
  };
  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const ctx = e.currentTarget.getContext('2d')!;
    const p = point(e);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + 0.1, p.y + 0.1);
    ctx.stroke();
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = e.currentTarget.getContext('2d')!;
    const p = point(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  };
  const end = () => {
    if (!drawing.current) return;
    drawing.current = false;
    setEmpty(false);
    onChange(ref.current!.toDataURL('image/png'));
  };
  const clear = () => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.restore();
    setEmpty(true);
    onChange(null);
  };

  return (
    <div>
      <div className="relative overflow-hidden rounded-lg border border-base bg-white">
        <canvas ref={ref} aria-label="Assinatura de quem recebeu" style={{ height, touchAction: 'none' }} className="block w-full cursor-crosshair"
          onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onPointerLeave={end} />
        {empty && <span className="pointer-events-none absolute inset-x-0 bottom-3 text-center text-xs text-gray-400">Assine aqui com o dedo</span>}
      </div>
      {!empty && <Button type="button" size="sm" variant="ghost" className="mt-1" onClick={clear}><Eraser className="h-4 w-4" /> Limpar assinatura</Button>}
    </div>
  );
}
