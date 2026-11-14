import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Founder, Landing, PublicPlan } from '@/components/site/landing';
import { appUrlFor, isAppHost } from '@/lib/site';

const SITE_URL = 'https://distribuiflow.tech';
const TITLE = 'DistribuiFlow — Gestão para depósitos e distribuidoras de bebidas';
const DESCRIPTION = 'PDV, estoque, vasilhames, pedidos do iFood e WhatsApp, entregas, financeiro e nota fiscal num só sistema para depósitos, adegas e distribuidoras de bebidas. Teste grátis por 14 dias.';

export async function generateMetadata(): Promise<Metadata> {
  const host = (await headers()).get('host') ?? '';
  if (isAppHost(host)) return {};
  return {
    title: { absolute: TITLE },
    description: DESCRIPTION,
    alternates: { canonical: SITE_URL },
    keywords: ['sistema para distribuidora de bebidas', 'sistema para depósito de bebidas', 'PDV', 'controle de estoque', 'adega', 'disk bebidas', 'NFC-e', 'ERP'],
    openGraph: {
      type: 'website', url: SITE_URL, siteName: 'DistribuiFlow', locale: 'pt_BR', title: TITLE, description: DESCRIPTION,
      images: [{ url: `${SITE_URL}/marca/linkedin-post-lancamento.png`, width: 1200, height: 627, alt: 'DistribuiFlow — seu depósito de bebidas organizado, do balcão ao atacado' }],
    },
    twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION, images: [`${SITE_URL}/marca/linkedin-post-lancamento.png`] },
    robots: { index: true, follow: true },
  };
}

async function loadPlans(): Promise<{ plans: PublicPlan[]; trialDays: number; yearlyMonths?: number; founder?: Founder } | null> {
  try {
    const api = process.env.API_INTERNAL_URL ?? 'http://localhost:3333';
    const r = await fetch(`${api}/api/public/plans`, { next: { revalidate: 600 } });
    return r.ok ? await r.json() : null;
  } catch {
    return null; // sem preços, a página mostra só a chamada para o teste
  }
}

export default async function Home() {
  const host = (await headers()).get('host') ?? '';
  // No endereço do sistema (app.), a raiz continua levando para o login.
  if (isAppHost(host)) redirect('/login');
  const data = await loadPlans();
  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'DistribuiFlow', applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web', description: DESCRIPTION, url: SITE_URL,
    provider: { '@type': 'Organization', name: 'DistribuiFlow', url: SITE_URL, email: 'suporte@distribuiflow.tech',
      contactPoint: { '@type': 'ContactPoint', telephone: '+55-61-99365-2073', contactType: 'customer support', availableLanguage: 'Portuguese' } },
    ...(data?.plans?.length ? { offers: data.plans.map((p) => ({ '@type': 'Offer', name: p.name, price: Number(p.priceMonthly).toFixed(2), priceCurrency: 'BRL' })) } : {}),
  };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />
      <Landing plans={data?.plans ?? null} trialDays={data?.trialDays ?? 14} yearlyMonths={data?.yearlyMonths ?? 10} founder={data?.founder ?? null} appUrl={appUrlFor(host)} />
    </>
  );
}
