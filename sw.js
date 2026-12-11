// Service worker minimo di PandaComandi: tiene in cache i file dell'app,
// così Chrome propone «Installa app» e l'app si apre anche senza rete.
// Le chiamate a Firebase e YouTube non passano dalla cache.
const CACHE = 'pandacomandi-v1';

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css?v=8',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './js/app.js?v=22',
  './js/store.js?v=9',
  './js/firebase-config.js?v=3',
  './js/youtube.js?v=10',
  './js/youtube-config.js',
  './js/quota.js?v=5',
  './js/weather.js'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Un file mancante non deve bloccare l'installazione.
    await Promise.all(SHELL.map(url => cache.add(url).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const nomi = await caches.keys();
    await Promise.all(nomi.filter(n => n !== CACHE).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // Firebase, YouTube, CDN

  // Pagina: prima la rete, così gli aggiornamenti arrivano subito.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresca = await fetch(req);
        const cache = await caches.open(CACHE);
        cache.put('./index.html', fresca.clone());
        return fresca;
      } catch (error) {
        const cache = await caches.open(CACHE);
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  // File statici: prima la cache, poi la rete.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const salvata = await cache.match(req, { ignoreSearch: true });
    if (salvata) return salvata;
    const risposta = await fetch(req);
    if (risposta && risposta.ok && risposta.type === 'basic') cache.put(req, risposta.clone());
    return risposta;
  })());
});
