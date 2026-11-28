import type { MetadataRoute } from 'next';

export default function sitemap(): MetadataRoute.Sitemap {
  const base = 'https://distribuiflow.tech';
  return [
    { url: base, changeFrequency: 'weekly', priority: 1 },
    { url: `${base}/sistema-para-adega`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${base}/sistema-para-deposito-de-bebidas`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${base}/sistema-para-distribuidora-de-bebidas`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${base}/sistema-para-disk-gas`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${base}/sistema-para-distribuidora-de-agua`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${base}/desenvolvedores`, changeFrequency: 'monthly', priority: 0.4 },
    { url: `${base}/termos`, changeFrequency: 'yearly', priority: 0.2 },
    { url: `${base}/privacidade`, changeFrequency: 'yearly', priority: 0.2 },
    { url: `${base}/tratamento-de-dados`, changeFrequency: 'yearly', priority: 0.2 },
  ];
}
