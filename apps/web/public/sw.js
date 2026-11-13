/* DistribuiFlow — service worker mínimo.
 * Não guarda dados da empresa nem respostas da API (tudo vem sempre do servidor).
 * Só mantém uma página "sem conexão" para quando a internet cair ao abrir uma tela. */
const CACHE = 'df-shell-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, '/icons/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.mode !== 'navigate') return; // API, arquivos e envios: direto na rede
  event.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
});
