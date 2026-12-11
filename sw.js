// Service worker minimo di PandaComandi: tiene in cache i file dell'app,
// così Chrome propone «Installa app» e l'app si apre anche senza rete.
// Le chiamate a Firebase e YouTube non passano dalla cache.
//
// Nessun elenco da aggiornare a mano: a ogni caricamento la pagina manda la
// sua versione (?v= di app.js), il service worker rilegge index.html, prende
// i file con la ?v= nuova e butta quelli con la ?v= vecchia.

const CACHE = 'pandacomandi-cache';

// File che non hanno una ?v= propria. Indirizzi assoluti, così il confronto è esatto.
const FISSI = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png'
].map(url => new URL(url, self.location).href);

// Segue gli import di un modulo e aggiunge i file che trova.
async function seguiImport(url, file, profondita) {
  if (profondita > 3) return;
  try {
    const risposta = await fetch(url, { cache: 'no-store' });
    if (!risposta.ok) return;
    const testo = await risposta.text();
    for (const m of testo.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      const u = new URL(m[1], url);
      if (u.origin !== self.location.origin || file.has(u.href)) continue;
      file.add(u.href);
      if (u.pathname.endsWith('.js')) await seguiImport(u.href, file, profondita + 1);
    }
  } catch (error) {
    // Un modulo non raggiungibile non blocca gli altri.
  }
}

// Legge index.html, prende la versione di app.js, i file con ?v= (js e css)
// e segue gli import dei moduli.
async function fileApp() {
  const file = new Set(FISSI);
  let versione = null;
  try {
    const risposta = await fetch('./index.html', { cache: 'no-store' });
    if (risposta.ok) {
      const html = await risposta.text();
      const v = html.match(/js\/app\.js\?v=([^"'&]+)/);
      if (v) versione = v[1];
      for (const m of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css)\?v=[^"]*)"/g)) {
        file.add(new URL(m[1], self.location).href);
      }
    }
  } catch (error) {
    // Senza rete si usa solo l'elenco fisso.
  }
  for (const url of [...file]) {
    if (new URL(url).pathname.endsWith('.js')) await seguiImport(url, file, 0);
  }
  return { file: [...file], versione };
}

// Un file dell'app? Serve per togliere le versioni vecchie.
function eFileApp(url) {
  const p = new URL(url).pathname;
  return p === '/' || p === '/index.html' || p === '/manifest.webmanifest' ||
    p.startsWith('/js/') || p.startsWith('/css/') || p.startsWith('/icons/');
}

// Versione già messa in cache da questo service worker.
let versioneVista = null;
let inCorso = null;

// Riallinea la cache all'elenco attuale: aggiunge i file nuovi, toglie i vecchi.
async function allinea() {
  const { file, versione } = await fileApp();
  const attesi = new Set(file);
  const cache = await caches.open(CACHE);
  await Promise.all(file.map(url => cache.add(url).catch(() => {})));
  for (const req of await cache.keys()) {
    if (eFileApp(req.url) && !attesi.has(req.url)) await cache.delete(req);
  }
  if (versione) versioneVista = versione;
}

// Una sola esecuzione alla volta: install e messaggio non si sovrappongono.
function allineaUnaVolta() {
  if (!inCorso) inCorso = allinea().finally(() => { inCorso = null; });
  return inCorso;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await allineaUnaVolta();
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

// La pagina manda la sua versione a ogni caricamento.
// Se è la stessa già in cache, non si rifà niente.
self.addEventListener('message', event => {
  const dati = event.data;
  if (!dati || dati.tipo !== 'versione') return;
  if (dati.versione && dati.versione === versioneVista) return;
  event.waitUntil(allineaUnaVolta());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // Firebase, YouTube, CDN

  // Pagina: prima la rete, così gli aggiornamenti arrivano subito.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const fresca = await fetch(req);
        cache.put('./index.html', fresca.clone());
        return fresca;
      } catch (error) {
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  // File statici: prima la cache, poi la rete.
  // Il confronto è esatto, ?v= compreso: una versione nuova va sempre in rete.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const salvata = await cache.match(req);
    if (salvata) return salvata;

    const risposta = await fetch(req);
    if (risposta && risposta.ok && risposta.type === 'basic') {
      await cache.put(req, risposta.clone());
      // Butta le versioni vecchie dello stesso file.
      for (const vecchia of await cache.keys()) {
        const u = new URL(vecchia.url);
        if (u.pathname === url.pathname && u.href !== url.href) await cache.delete(vecchia);
      }
    }
    return risposta;
  })());
});
