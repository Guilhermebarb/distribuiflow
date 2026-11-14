/* DistribuiFlow — service worker.
 * Não guarda respostas da API (dados da empresa vêm sempre do servidor).
 * Guarda: a página "sem conexão", a tela do PDV e os arquivos do app (JS/CSS com nome versionado),
 * para o caixa conseguir abrir o PDV e vender em contingência quando a internet cair. */
const CACHE = 'df-shell-v2';
const OFFLINE = '/offline.html';
const PDV = '/pdv';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all([OFFLINE, '/icons/icon-192.png', PDV].map((u) => c.add(u).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return; // API: sempre na rede

  // Arquivos do app com nome versionado: guardados na primeira vez (servem o PDV sem internet).
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }

  if (req.mode === 'navigate') {
    const isPdv = url.pathname === PDV;
    event.respondWith(fetch(req).then((res) => {
      if (isPdv && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(PDV, copy)); }
      return res;
    }).catch(() => (isPdv ? caches.match(PDV).then((hit) => hit || caches.match(OFFLINE)) : caches.match(OFFLINE))));
  }
});
