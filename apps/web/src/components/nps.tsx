'use client';
import { useQuery } from '@tanstack/react-query';
import { Heart, Star, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { GOOGLE_REVIEW_URL } from '@/lib/site';
import { celebrate } from './alive';
import { Button, Card, Textarea, useToast } from './ui';

const SKIP_KEY = 'df-nps-depois';

/** Pesquisa de satisfação no painel (só proprietário, após 30 dias, a cada 90). 9–10 → convite para avaliar no Google. */
export function NpsPrompt() {
  const toast = useToast();
  const { data } = useQuery({ queryKey: ['nps'], queryFn: () => api('/nps'), staleTime: 3600_000 });
  const [skipped, setSkipped] = useState(true);
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [step, setStep] = useState<'ask' | 'comment' | 'review' | 'thanks'>('ask');
  const [sending, setSending] = useState(false);
  useEffect(() => {
    try { setSkipped(Number(localStorage.getItem(SKIP_KEY) ?? 0) > Date.now()); } catch { setSkipped(false); }
  }, []);
  if (!data?.ask || step === 'thanks' || (skipped && step === 'ask')) return null;

  const later = () => {
    try { localStorage.setItem(SKIP_KEY, String(Date.now() + 7 * 86400_000)); } catch { /* sem armazenamento: some só nesta visita */ }
    setSkipped(true);
  };
  const send = async (s: number, c?: string) => {
    setSending(true);
    try {
      const r = await api('/nps', { body: { score: s, comment: c || undefined } });
      if (r.askReview) { setStep('review'); celebrate(); } else { setStep('thanks'); toast.success('Obrigado! Sua opinião vai direto para a nossa equipe.'); }
    } catch (e) { toast.error(e); } finally { setSending(false); }
  };
  const pick = (s: number) => { setScore(s); if (s >= 9) send(s); else setStep('comment'); };
  const tone = (i: number) => (i <= 6
    ? 'border-rose-200 hover:bg-rose-50 dark:border-rose-900 dark:hover:bg-rose-950/40'
    : i <= 8 ? 'border-amber-200 hover:bg-amber-50 dark:border-amber-900 dark:hover:bg-amber-950/40'
      : 'border-emerald-200 hover:bg-emerald-50 dark:border-emerald-900 dark:hover:bg-emerald-950/40');

  return (
    <Card className="df-pop mb-4 border-brand/40">
      {step === 'ask' && (
        <div>
          <div className="flex items-start justify-between gap-2">
            <p className="font-medium">De 0 a 10, quanto você recomendaria o DistribuiFlow para outro dono de depósito ou adega?</p>
            <button type="button" onClick={later} className="text-muted hover:text-brand" aria-label="Responder depois"><X className="h-4 w-4" /></button>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {Array.from({ length: 11 }, (_, i) => (
              <button key={i} type="button" disabled={sending} onClick={() => pick(i)} className={`h-10 w-10 rounded-lg border text-sm font-semibold transition hover:scale-105 ${tone(i)}`}>{i}</button>
            ))}
          </div>
          <p className="mt-2 flex justify-between text-xs text-muted"><span>0 = nada provável</span><span>10 = com certeza</span></p>
        </div>
      )}
      {step === 'comment' && (
        <div className="space-y-3">
          <p className="font-medium">Obrigado pela nota {score}. O que podemos melhorar para você?</p>
          <Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Conte o que está faltando ou atrapalhando no dia a dia (opcional)" maxLength={1000} />
          <div className="flex gap-2">
            <Button loading={sending} onClick={() => send(score!, comment)}>Enviar</Button>
            <Button variant="ghost" onClick={() => send(score!)}>Enviar sem comentário</Button>
          </div>
        </div>
      )}
      {step === 'review' && (
        <div className="flex flex-wrap items-center gap-3">
          <Heart className="h-6 w-6 shrink-0 text-rose-500" />
          <p className="flex-1 text-sm"><b>Que bom que você está gostando!</b> Pode nos ajudar com uma avaliação no Google? Leva 1 minuto e ajuda outros donos de depósito a conhecer o DistribuiFlow.</p>
          <a href={GOOGLE_REVIEW_URL} target="_blank" rel="noopener noreferrer" onClick={() => setStep('thanks')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-dark"><Star className="h-4 w-4" /> Avaliar no Google</a>
          <Button variant="ghost" size="sm" onClick={() => setStep('thanks')}>Agora não</Button>
        </div>
      )}
    </Card>
  );
}
