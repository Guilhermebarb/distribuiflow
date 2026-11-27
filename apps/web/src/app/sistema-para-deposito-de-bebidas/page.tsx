import { headers } from 'next/headers';
import { SegmentPage, segmentMetadata } from '@/components/site/segment-page';
import { DEPOSITO } from '@/components/site/segments';
import { APP_ORIGIN, appUrlFor } from '@/lib/site';

export const metadata = segmentMetadata(DEPOSITO);

export default async function Page() {
  const host = (await headers()).get('host') ?? '';
  return <SegmentPage c={DEPOSITO} appUrl={appUrlFor(host) || APP_ORIGIN} />;
}
