import { headers } from 'next/headers';
import { SegmentPage, segmentMetadata } from '@/components/site/segment-page';
import { GAS } from '@/components/site/segments';
import { APP_ORIGIN, appUrlFor } from '@/lib/site';

export const metadata = segmentMetadata(GAS);

export default async function Page() {
  const host = (await headers()).get('host') ?? '';
  return <SegmentPage c={GAS} appUrl={appUrlFor(host) || APP_ORIGIN} />;
}
