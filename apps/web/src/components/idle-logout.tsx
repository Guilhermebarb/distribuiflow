'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Clock } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Button, Card, Field, Modal, Select } from './ui';

/**
 * Sair sozinho por inatividade (por aparelho). Desligado por padrão.
 * Vale para todas as abas do mesmo navegador: qualquer uso em uma aba conta para as outras.
 * 1 minuto antes de sair, mostra um aviso com o botão "Continuar usando".
 */
const KEY_MIN = 'df-idle-min';
const KEY_LAST = 'df-idle-last';
const WARN_MS = 60_000;
const OPTIONS = [['0', 'Nunca (desligado)'], ['15', '15 minutos'], ['30', '30 minutos'], ['60', '1 hora'], ['120', '2 horas'], ['240', '4 horas']] as const;

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };

export function getIdleMinutes() { return Number(read(KEY_MIN) ?? '0') || 0; }

export function IdleLogout() {
  const router = useRouter();
  const qc = useQueryClient();
  const [minutes, setMinutes] = useState(0);
  const [left, setLeft] = useState<number | null>(null);
  const done = useRef(false);

  useEffect(() => {
    setMinutes(getIdleMinutes());
    const onStorage = (e: StorageEvent) => { if (e.key === KEY_MIN) setMinutes(getIdleMinutes()); };
    const onChange = () => setMinutes(getIdleMinutes());
    window.addEventListener('storage', onStorage);
    window.addEventListener('df-idle-change', onChange);
    return () => { window.removeEventListener('storage', onStorage); window.removeEventListener('df-idle-change', onChange); };
  }, []);

  useEffect(() => {
    if (!minutes) { setLeft(null); return; }
    const limit = minutes * 60_000;
    let lastWrite = 0;
    const touch = () => {
      const now = Date.now();
      if (now - lastWrite > 5000) { lastWrite = now; write(KEY_LAST, String(now)); }
    };
    write(KEY_LAST, String(Date.now()));
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove'];
    events.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));
    const timer = window.setInterval(async () => {
      const last = Number(read(KEY_LAST) ?? Date.now());
      const remaining = last + limit - Date.now();
      if (remaining <= 0 && !done.current) {
        done.current = true;
        await api('/auth/logout', { body: {} }).catch(() => {});
        qc.clear();
        try { sessionStorage.setItem('df-idle-out', '1'); } catch {}
        router.push('/login');
        return;
      }
      setLeft(remaining <= WARN_MS ? Math.ceil(remaining / 1000) : null);
    }, 1000);
    return () => { events.forEach((e) => window.removeEventListener(e, touch, { capture: true } as any)); window.clearInterval(timer); };
  }, [minutes, qc, router]);

  if (left == null) return null;
  return (
    <Modal open onClose={() => write(KEY_LAST, String(Date.now()))} title="Você ainda está aí?">
      <div className="space-y-4">
        <p className="flex items-center gap-2 text-sm"><Clock className="h-5 w-5 text-amber-500" /> Por segurança, o sistema vai sair desta conta em <b>{left} segundo(s)</b> por falta de uso.</p>
        <Button className="w-full" onClick={() => { write(KEY_LAST, String(Date.now())); setLeft(null); }}>Continuar usando</Button>
      </div>
    </Modal>
  );
}

/** Configurações › Segurança: escolha do tempo neste aparelho. */
export function IdleLogoutSetting() {
  const [value, setValue] = useState('0');
  useEffect(() => { setValue(String(getIdleMinutes())); }, []);
  return (
    <Card title="Sair sozinho por inatividade">
      <div className="space-y-3">
        <p className="text-sm text-muted">Se ninguém mexer no sistema por esse tempo, ele sai da conta sozinho. Bom para computador de balcão ou que outras pessoas usam. Vale só para <b>este aparelho</b>.</p>
        <Field label="Sair depois de">
          <Select value={value} onChange={(e) => { setValue(e.target.value); write(KEY_MIN, e.target.value); write(KEY_LAST, String(Date.now())); window.dispatchEvent(new Event('df-idle-change')); }}>
            {OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
      </div>
    </Card>
  );
}
