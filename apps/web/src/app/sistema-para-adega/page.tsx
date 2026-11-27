import { headers } from 'next/headers';
import { SegmentPage, segmentMetadata } from '@/components/site/segment-page';
import { ADEGA } from '@/components/site/segments';
import { APP_ORIGIN, appUrlFor } from '@/lib/site';

export const metadata = segmentMetadata(ADEGA);

export default async function Page() {
  const host = (await headers()).get('host') ?? '';
  return <SegmentPage c={ADEGA} appUrl={appUrlFor(host) || APP_ORIGIN} />;
}
