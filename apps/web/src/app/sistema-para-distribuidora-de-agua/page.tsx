import { headers } from 'next/headers';
import { SegmentPage, segmentMetadata } from '@/components/site/segment-page';
import { AGUA } from '@/components/site/segments';
import { APP_ORIGIN, appUrlFor } from '@/lib/site';

export const metadata = segmentMetadata(AGUA);

export default async function Page() {
  const host = (await headers()).get('host') ?? '';
  return <SegmentPage c={AGUA} appUrl={appUrlFor(host) || APP_ORIGIN} />;
}
