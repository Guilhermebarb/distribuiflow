import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal-doc';
import { PRIVACY } from '@/lib/legal';

export const metadata: Metadata = { title: 'Política de Privacidade · DistribuiFlow' };

export default async function Page({ searchParams }: { searchParams: Promise<{ previa?: string }> }) {
  const { previa } = await searchParams;
  return <LegalPage doc={PRIVACY} path="/privacidade" preview={previa === '1'} />;
}
