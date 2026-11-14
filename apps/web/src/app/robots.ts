import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { isSiteHost } from '@/lib/site';

/** Buscadores indexam só o site; o sistema (app.) fica fora das buscas. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const host = (await headers()).get('host') ?? '';
  if (!isSiteHost(host)) return { rules: [{ userAgent: '*', disallow: '/' }] };
  return { rules: [{ userAgent: '*', allow: '/', disallow: ['/api/'] }], sitemap: 'https://distribuiflow.tech/sitemap.xml', host: 'https://distribuiflow.tech' };
}
