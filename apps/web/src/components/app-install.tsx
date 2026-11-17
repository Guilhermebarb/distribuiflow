'use client';
import { Download, Share } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Modal } from './ui';

/** Registra o service worker (só em produção) — necessário para instalar como aplicativo. */
export function useServiceWorker() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || location.hostname === 'localhost') return;
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, []);
}

let deferred: any = null;
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; window.dispatchEvent(new Event('df-installable')); });
}

const standalone = () => typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true);
const isIos = () => typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent);

/** Botão "Instalar aplicativo": usa o convite do navegador; no iPhone mostra o passo a passo. */
export function InstallAppButton({ className, compact, dark }: { className?: string; compact?: boolean; dark?: boolean }) {
  const [can, setCan] = useState(false);
  const [ios, setIos] = useState(false);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    if (standalone()) return;
    setIos(isIos());
    setCan(!!deferred);
    const on = () => setCan(true);
    window.addEventListener('df-installable', on);
    return () => window.removeEventListener('df-installable', on);
  }, []);
  if (!can && !ios) return null;
  async function install() {
    if (ios) return setHelp(true);
    deferred?.prompt();
    await deferred?.userChoice?.catch(() => undefined);
    deferred = null;
    setCan(false);
  }
  return (
    <>
      {dark
        ? <button type="button" className={`df-install-dark ${className ?? ''}`} onClick={install}><Download className="h-4 w-4" /> Instalar aplicativo</button>
        : <Button variant={compact ? 'ghost' : 'secondary'} size={compact ? 'sm' : 'md'} className={className} onClick={install}><Download className="h-4 w-4" /> Instalar aplicativo</Button>}
      <Modal open={help} onClose={() => setHelp(false)} title="Instalar no iPhone">
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          <li>No Safari, toque em <Share className="inline h-4 w-4" /> <b>Compartilhar</b>.</li>
          <li>Escolha <b>Adicionar à Tela de Início</b>.</li>
          <li>Toque em <b>Adicionar</b>. O DistribuiFlow aparece como um aplicativo.</li>
        </ol>
      </Modal>
    </>
  );
}
