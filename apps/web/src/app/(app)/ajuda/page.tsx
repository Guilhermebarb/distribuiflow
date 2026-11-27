'use client';
import { Activity, ChevronDown, LifeBuoy, Mail, MessageCircle, Search } from 'lucide-react';
import { STATUS_PAGE_URL, SUPPORT_WHATSAPP_LABEL, UPTIME_PAGE_URL, whatsappSupport } from '@/lib/site';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Card, Input, PageHeader } from '@/components/ui';
import { HELP } from '@/lib/help';
import { HelpVideos } from '@/components/help-videos';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export default function HelpPage() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const list = useMemo(() => {
    const t = norm(q.trim());
    if (!t) return HELP;
    return HELP.filter((a) => norm([a.title, a.summary, a.category, ...(a.steps ?? []), ...(a.tips ?? [])].join(' ')).includes(t));
  }, [q]);
  const groups = list.reduce((acc: Record<string, typeof HELP>, a) => ({ ...acc, [a.category]: [...(acc[a.category] ?? []), a] }), {});

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Central de ajuda" description="Passo a passo das tarefas do dia a dia." />
      <div className="relative mb-4">
        <Search className="absolute left-3 top-3 h-5 w-5 text-muted" />
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busque: Pix, embalagem, fechar caixa, nota fiscal…" className="h-11 pl-10 text-base" aria-label="Buscar na ajuda" />
      </div>
      {!q.trim() && <HelpVideos />}
      {!list.length && <Card><p className="text-sm text-muted">Nada encontrado para “{q}”. Tente outra palavra ou fale com o suporte.</p></Card>}
      <div className="space-y-5">
        {Object.entries(groups).map(([cat, items]) => (
          <section key={cat}>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">{cat}</h2>
            <div className="divide-y divide-[var(--border)] rounded-xl border border-base bg-surface">
              {items.map((a) => {
                const isOpen = open === a.slug || !!q.trim();
                return (
                  <div key={a.slug}>
                    <button className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2" onClick={() => setOpen(open === a.slug ? null : a.slug)} aria-expanded={isOpen}>
                      <div className="min-w-0 flex-1"><p className="font-medium">{a.title}</p><p className="text-sm text-muted">{a.summary}</p></div>
                      <ChevronDown className={`h-4 w-4 shrink-0 text-muted transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {isOpen && (
                      <div className="space-y-3 px-4 pb-4 text-sm">
                        {a.steps && <ol className="list-decimal space-y-1 pl-5">{a.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
                        {a.tips && <ul className="space-y-1 rounded-lg bg-surface-2 p-3 text-muted">{a.tips.map((t) => <li key={t}>💡 {t}</li>)}</ul>}
                        {a.link && <Link href={a.link.href} className="inline-block font-medium text-brand">{a.link.label} →</Link>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <Card className="mt-6">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <LifeBuoy className="h-5 w-5 text-brand" />
          <p className="flex-1">Não achou o que precisava? Fale com o suporte informando a tela e, se houver, o código do erro.</p>
          <a href={whatsappSupport()} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-green-700 dark:text-green-400"><MessageCircle className="h-4 w-4" /> WhatsApp {SUPPORT_WHATSAPP_LABEL}</a>
          <a href="mailto:suporte@distribuiflow.tech" className="inline-flex items-center gap-1 font-medium text-brand"><Mail className="h-4 w-4" /> suporte@distribuiflow.tech</a>
          <a href={STATUS_PAGE_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-brand" title="Veja se o sistema está no ar"><Activity className="h-4 w-4" /> Status do sistema</a>
          <a href={UPTIME_PAGE_URL} target="_blank" rel="noopener noreferrer" className="text-xs text-muted hover:text-brand" title="Verificação automática a cada 5 minutos">medição automática</a>
        </div>
      </Card>
    </div>
  );
}
