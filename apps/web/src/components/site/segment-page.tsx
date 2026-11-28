import { ArrowRight, Check, MessageCircle } from 'lucide-react';
import type { Metadata } from 'next';
import { DemoVideoButton } from './demo-video';
import { SiteBeacon } from './beacon';
import { Logo } from './landing';
import { STATUS_PAGE_URL, SUPPORT_WHATSAPP_LABEL, whatsappSupport } from '@/lib/site';

/**
 * Páginas por segmento (adega, depósito, distribuidora) para quem procura no Google.
 * Conteúdo próprio por segmento (não é cópia da página inicial), com perguntas frequentes
 * marcadas para o Google (FAQPage) e chamadas para o teste grátis e o WhatsApp.
 */
export type SegmentContent = {
  slug: string;
  keyword: string; // ex.: "sistema para adega"
  title: string; // <title> e Open Graph
  description: string; // meta description (até ~155 caracteres)
  badge: string;
  h1: string;
  intro: string;
  pains: { pain: string; fix: string }[];
  features: string[];
  faq: { q: string; a: string }[];
  whatsappMsg: string;
  ctaTitle: string;
};

export const SITE_URL = 'https://distribuiflow.tech';

export function segmentMetadata(c: SegmentContent): Metadata {
  const url = `${SITE_URL}/${c.slug}`;
  return {
    title: { absolute: c.title },
    description: c.description,
    alternates: { canonical: url },
    keywords: [c.keyword, 'sistema para depósito de bebidas', 'PDV para adega', 'controle de estoque de bebidas', 'controle de cascos'],
    openGraph: {
      type: 'website', url, siteName: 'DistribuiFlow', locale: 'pt_BR', title: c.title, description: c.description,
      images: [{ url: `${SITE_URL}/marca/linkedin-post-lancamento.png`, width: 1200, height: 627, alt: c.h1 }],
    },
    twitter: { card: 'summary_large_image', title: c.title, description: c.description, images: [`${SITE_URL}/marca/linkedin-post-lancamento.png`] },
    robots: { index: true, follow: true },
  };
}

const OTHER = [
  { slug: 'sistema-para-adega', label: 'Sistema para adega' },
  { slug: 'sistema-para-deposito-de-bebidas', label: 'Sistema para depósito de bebidas' },
  { slug: 'sistema-para-distribuidora-de-bebidas', label: 'Sistema para distribuidora de bebidas' },
  { slug: 'sistema-para-disk-gas', label: 'Sistema para disk gás' },
  { slug: 'sistema-para-distribuidora-de-agua', label: 'Sistema para distribuidora de água' },
];

export function SegmentPage({ c, appUrl, trialDays = 14 }: { c: SegmentContent; appUrl: string; trialDays?: number }) {
  const signup = `${appUrl}/cadastro`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'FAQPage', mainEntity: c.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
      {
        '@type': 'SoftwareApplication', name: 'DistribuiFlow', applicationCategory: 'BusinessApplication', operatingSystem: 'Web, Android, iOS',
        url: `${SITE_URL}/${c.slug}`, description: c.description, offers: { '@type': 'Offer', price: '149', priceCurrency: 'BRL' },
      },
    ],
  };
  return (
    <div className="min-h-screen bg-white text-slate-700 [&_h1]:text-slate-900 [&_h2]:text-slate-900 [&_h3]:text-slate-900">
      <SiteBeacon />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <a href={whatsappSupport(c.whatsappMsg)} target="_blank" rel="noreferrer" aria-label="Fale conosco no WhatsApp"
        className="fixed bottom-5 right-5 z-50 inline-flex items-center gap-2 rounded-full bg-emerald-500 px-5 py-3.5 font-bold text-white shadow-xl shadow-emerald-600/30 transition hover:scale-105 hover:bg-emerald-600">
        <MessageCircle className="h-6 w-6" /><span className="hidden sm:inline">Fale conosco no WhatsApp</span>
      </a>

      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4 sm:px-6">
          <a href="/" aria-label="DistribuiFlow — início"><Logo /></a>
          <div className="ml-auto flex items-center gap-2">
            <a href="/#planos" className="hidden rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 sm:inline">Planos</a>
            <a href={signup} className="whitespace-nowrap rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 sm:px-4">Teste grátis</a>
          </div>
        </div>
      </header>

      <main>
        <section className="bg-gradient-to-br from-blue-950 via-blue-800 to-blue-600 text-white">
          <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 md:py-20">
            <p className="inline-flex rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-blue-100 ring-1 ring-white/20">{c.badge}</p>
            <h1 className="mt-5 text-3xl font-extrabold leading-tight tracking-tight !text-white sm:text-5xl">{c.h1}</h1>
            <p className="mt-5 max-w-2xl text-lg text-blue-100">{c.intro}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href={signup} className="group inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3.5 text-base font-bold text-blue-700 shadow-lg shadow-blue-950/30 hover:bg-blue-50">
                Testar grátis por {trialDays} dias <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
              </a>
              <DemoVideoButton />
            </div>
            <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-blue-100">
              {['Sem cartão de crédito', 'Nada para instalar', 'Computador e celular'].map((t) => (
                <li key={t} className="flex items-center gap-1.5"><Check className="h-4 w-4 text-emerald-300" /> {t}</li>
              ))}
            </ul>
          </div>
        </section>

        <section className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
          <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Os problemas do dia a dia, resolvidos</h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            {c.pains.map((p) => (
              <div key={p.pain} className="rounded-2xl border border-slate-200 p-5">
                <p className="text-sm font-semibold text-rose-600">{p.pain}</p>
                <p className="mt-2 text-slate-700">{p.fix}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="bg-slate-50">
          <div className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
            <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">O que vem no DistribuiFlow</h2>
            <ul className="mt-6 grid gap-3 sm:grid-cols-2">
              {c.features.map((f) => (
                <li key={f} className="flex gap-2"><Check className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" /> <span>{f}</span></li>
              ))}
            </ul>
            <p className="mt-6 text-sm text-slate-500">Planos a partir de R$ 149 por mês. <a href="/#planos" className="font-semibold text-blue-600 hover:underline">Ver todos os planos</a>.</p>
          </div>
        </section>

        <section className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
          <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Perguntas frequentes</h2>
          <div className="mt-6 divide-y divide-slate-200 rounded-2xl border border-slate-200">
            {c.faq.map((f) => (
              <details key={f.q} className="group p-5">
                <summary className="cursor-pointer list-none font-semibold text-slate-900 marker:hidden">{f.q}</summary>
                <p className="mt-2 text-slate-600">{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="bg-blue-700 text-white">
          <div className="mx-auto max-w-4xl px-4 py-14 text-center sm:px-6">
            <h2 className="text-2xl font-extrabold tracking-tight !text-white sm:text-3xl">{c.ctaTitle}</h2>
            <p className="mt-3 text-blue-100">{trialDays} dias grátis, sem cartão. Ajudamos a cadastrar os primeiros produtos.</p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <a href={signup} className="rounded-xl bg-white px-6 py-3.5 font-bold text-blue-700 hover:bg-blue-50">Começar teste grátis</a>
              <a href={whatsappSupport(c.whatsappMsg)} target="_blank" rel="noreferrer" className="rounded-xl px-6 py-3.5 font-semibold text-white ring-1 ring-white/50 hover:bg-white/10">WhatsApp {SUPPORT_WHATSAPP_LABEL}</a>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-slate-50">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <nav className="flex flex-wrap gap-x-5 gap-y-2">
            {OTHER.filter((o) => o.slug !== c.slug).map((o) => <a key={o.slug} href={`/${o.slug}`} className="hover:text-blue-600">{o.label}</a>)}
            <a href="/" className="hover:text-blue-600">Página inicial</a>
          </nav>
          <a href={STATUS_PAGE_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-green-700">
            <span className="h-2 w-2 rounded-full bg-green-500" /> Status do sistema
          </a>
        </div>
        <p className="border-t border-slate-200 py-4 text-center text-xs text-slate-500">© {new Date().getFullYear()} DistribuiFlow</p>
      </footer>
    </div>
  );
}
