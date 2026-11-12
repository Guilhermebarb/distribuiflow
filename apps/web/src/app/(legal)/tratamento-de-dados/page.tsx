import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal-doc';
import { DPA } from '@/lib/legal';

export const metadata: Metadata = { title: 'Acordo de Tratamento de Dados · DistribuiFlow' };

export default async function Page({ searchParams }: { searchParams: Promise<{ previa?: string }> }) {
  const { previa } = await searchParams;
  return <LegalPage doc={DPA} path="/tratamento-de-dados" preview={previa === '1'} />;
}
