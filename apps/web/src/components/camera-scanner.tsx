'use client';
import { Camera, SwitchCamera, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from './ui';

/**
 * Leitura de código de barras e QR code pela câmera.
 *  - Usa o leitor nativo do navegador (BarcodeDetector) quando existe (Chrome no Android/Mac);
 *  - senão, a biblioteca ZXing (Chrome/Edge no Windows, Safari, Firefox), carregada só quando usada.
 *  - Modo contínuo: cada código lido é enviado uma vez; o mesmo código só conta de novo após 1,5 s.
 * Exige HTTPS (ou localhost) e permissão de câmera.
 */
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code', 'data_matrix'];
const REPEAT_MS = 1500;

function beep() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 1250;
    g.gain.value = 0.08;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.09);
    o.onended = () => ctx.close();
  } catch { /* sem áudio */ }
}

export function CameraScanner({ open, onClose, onCode, lastResult }: {
  open: boolean;
  onClose: () => void;
  /** Recebe o código lido; devolve o texto a mostrar (ex.: nome do produto adicionado) ou lança erro. */
  onCode: (code: string) => Promise<string>;
  lastResult?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stopRef = useRef<() => void>(() => undefined);
  const last = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [engine, setEngine] = useState<'nativo' | 'zxing' | null>(null);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');

  const handle = useCallback(async (raw: string) => {
    const code = raw.trim();
    const now = Date.now();
    if (!code || (code === last.current.code && now - last.current.at < REPEAT_MS)) return;
    last.current = { code, at: now };
    beep();
    navigator.vibrate?.(60);
    try { setFeedback({ ok: true, text: await onCode(code) }); }
    catch (e: any) { setFeedback({ ok: false, text: e?.message ?? `Código não encontrado: ${code}` }); }
  }, [onCode]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null); setFeedback(null);
    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError('A câmera só funciona com o sistema aberto em HTTPS (endereço seguro).');
        return;
      }
      const constraints: MediaStreamConstraints = { audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } } };
      const Native = (window as any).BarcodeDetector;
      let nativeOk = false;
      if (Native) {
        try { const sup: string[] = await Native.getSupportedFormats(); nativeOk = FORMATS.some((f) => sup.includes(f)); } catch { nativeOk = false; }
      }
      try {
        if (nativeOk) {
          const stream = await navigator.mediaDevices.getUserMedia(constraints);
          if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
          const v = video.current!;
          v.srcObject = stream;
          await v.play();
          const sup: string[] = await Native.getSupportedFormats();
          const detector = new Native({ formats: FORMATS.filter((f) => sup.includes(f)) });
          setEngine('nativo');
          let raf = 0;
          let busy = false;
          const loop = async () => {
            if (cancelled) return;
            if (!busy && v.readyState >= 2) {
              busy = true;
              try { const found = await detector.detect(v); if (found[0]?.rawValue) await handle(found[0].rawValue); } catch { /* quadro ignorado */ }
              busy = false;
            }
            raf = requestAnimationFrame(loop);
          };
          raf = requestAnimationFrame(loop);
          stopRef.current = () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); };
        } else {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          if (cancelled) return;
          const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 120, delayBetweenScanSuccess: 300 });
          setEngine('zxing');
          const controls = await reader.decodeFromConstraints(constraints, video.current!, (result) => { if (result) handle(result.getText()); });
          if (cancelled) { controls.stop(); return; }
          stopRef.current = () => controls.stop();
        }
      } catch (e: any) {
        const name = e?.name ?? '';
        setError(name === 'NotAllowedError' ? 'Permissão da câmera negada. Libere a câmera para este site nas configurações do navegador e tente de novo.'
          : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'Nenhuma câmera encontrada neste aparelho.'
          : name === 'NotReadableError' ? 'A câmera está em uso por outro aplicativo.'
          : 'Não foi possível abrir a câmera.');
      }
    })();
    return () => { cancelled = true; stopRef.current(); stopRef.current = () => undefined; };
  }, [open, facing, handle]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[90] flex flex-col bg-black/90 text-white" role="dialog" aria-modal="true" aria-label="Ler código com a câmera">
      <div className="flex items-center justify-between p-3">
        <span className="flex items-center gap-2 text-sm font-medium"><Camera className="h-4 w-4" /> Aponte para o código de barras ou QR code</span>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))} title="Trocar câmera"><SwitchCamera className="h-4 w-4" /></Button>
          <Button size="sm" variant="secondary" onClick={onClose}><X className="h-4 w-4" /> Concluir</Button>
        </div>
      </div>
      <div className="relative mx-auto flex w-full max-w-2xl flex-1 items-center justify-center overflow-hidden">
        <video ref={video} className="max-h-full w-full object-contain" playsInline muted />
        {!error && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative h-40 w-72 max-w-[80%] rounded-xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]">
              <div className="absolute inset-x-3 top-1/2 h-0.5 -translate-y-1/2 bg-red-500/80 motion-safe:animate-pulse" />
            </div>
          </div>
        )}
        {error && <p className="absolute max-w-sm rounded-lg bg-red-600/90 p-4 text-center text-sm">{error}</p>}
      </div>
      <div className="min-h-20 p-3 text-center text-sm" aria-live="polite">
        {feedback ? <p className={feedback.ok ? 'text-green-300' : 'text-red-300'}>{feedback.text}</p> : <p className="text-white/60">Os itens lidos entram direto no carrinho. Pode ler vários em sequência.</p>}
        {lastResult && <p className="mt-1 text-white/70">{lastResult}</p>}
        {engine && <p className="mt-1 text-[11px] text-white/40">Leitor: {engine === 'nativo' ? 'nativo do navegador' : 'compatível (ZXing)'}</p>}
      </div>
    </div>
  );
}
