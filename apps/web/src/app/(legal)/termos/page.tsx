import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal-doc';
import { TERMS } from '@/lib/legal';

export const metadata: Metadata = { title: 'Termos de Uso · DistribuiFlow' };

export default async function Page({ searchParams }: { searchParams: Promise<{ previa?: string }> }) {
  const { previa } = await searchParams;
  return <LegalPage doc={TERMS} path="/termos" preview={previa === '1'} />;
}
