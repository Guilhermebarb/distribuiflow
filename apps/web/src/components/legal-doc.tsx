import Link from 'next/link';
import { Logo } from '@/components/logo';
import { LEGAL, type LegalDoc } from '@/lib/legal';

const LINKS = [
  { href: '/termos', label: 'Termos de Uso' },
  { href: '/privacidade', label: 'Política de Privacidade' },
  { href: '/tratamento-de-dados', label: 'Tratamento de Dados (LGPD)' },
];

/** Página pública de documento legal. Sem os dados do prestador preenchidos, só aparece como minuta em ?previa=1. */
export function LegalPage({ doc, path, preview }: { doc: LegalDoc; path: string; preview: boolean }) {
  const show = LEGAL.ready || preview;
  return (
    <div className="min-h-screen bg-surface">
      <header className="border-b border-base">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/"><Logo /></Link>
          <nav className="flex flex-wrap gap-3 text-sm">
            {LINKS.map((l) => <Link key={l.href} href={l.href} className={l.href === path ? 'font-medium text-brand' : 'text-muted hover:text-brand'}>{l.label}</Link>)}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">
        {!LEGAL.ready && preview && (
          <p className="mb-6 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
            <b>MINUTA — não publicada.</b> Os campos entre colchetes serão preenchidos com os dados da empresa responsável pelo DistribuiFlow, e o texto passará por revisão jurídica antes da publicação.
          </p>
        )}
        <h1 className="text-2xl font-semibold">{doc.title}</h1>
        {show ? (
          <>
            <p className="mt-1 text-xs text-muted">Versão {LEGAL.version} · atualizada em {LEGAL.updatedAt}</p>
            <p className="mt-5 leading-relaxed">{doc.intro}</p>
            {doc.sections.map((s) => (
              <section key={s.h} className="mt-6">
                <h2 className="mb-2 text-lg font-semibold">{s.h}</h2>
                <div className="space-y-2 leading-relaxed">
                  {s.p.map((x, i) => Array.isArray(x)
                    ? <ul key={i} className="list-disc space-y-1 pl-5">{x.map((li) => <li key={li}>{li}</li>)}</ul>
                    : <p key={i}>{x}</p>)}
                </div>
              </section>
            ))}
            <p className="mt-8 border-t border-base pt-4 text-sm text-muted">
              Dúvidas sobre privacidade e dados pessoais: <a className="text-brand" href={`mailto:${LEGAL.emails.privacy}`}>{LEGAL.emails.privacy}</a> · Suporte: <a className="text-brand" href={`mailto:${LEGAL.emails.support}`}>{LEGAL.emails.support}</a>
            </p>
          </>
        ) : (
          <div className="mt-5 space-y-3 leading-relaxed">
            <p>Este documento está em finalização e será publicado aqui em breve.</p>
            <p>Enquanto isso, o DistribuiFlow trata os dados pessoais somente para prestar o serviço, com isolamento entre empresas, senhas protegidas por hash, conexão criptografada e backups diários, sem venda de dados nem cookies de publicidade.</p>
            <p>Pedidos e dúvidas sobre dados pessoais (LGPD): <a className="text-brand" href={`mailto:${LEGAL.emails.privacy}`}>{LEGAL.emails.privacy}</a>.</p>
          </div>
        )}
      </main>
    </div>
  );
}
