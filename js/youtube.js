import { YOUTUBE_API_KEY } from './youtube-config.js';

const API = 'https://www.googleapis.com/youtube/v3';
const SEARCH_LIMIT = 20; // risultati per ricerca

/* ------------------------------------------------------------------
   CACHE DELLE RICERCHE
   Ogni search.list costa 100 unità delle 10.000 giornaliere, quindi
   ripetere la stessa ricerca è il modo più stupido di bruciare quota.
   Qui i risultati restano 24 ore in localStorage: la seconda volta la
   ricerca è gratuita. Il pulsante ↻ in "Risultati" forza l'aggiornamento.
   ------------------------------------------------------------------ */
const CACHE_KEY = 'pandacomandi-yt-search-v1';
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 ore
const CACHE_MAX = 40;                  // quante ricerche conservare
const MEMORY = new Map();              // copia di sessione, evita di rileggere localStorage

export const hasKey = () => Boolean(YOUTUBE_API_KEY);

function normQuery(query) {
  return String(query || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function readStore() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeStore(value) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(value));
  } catch (e) {
    /* quota del browser piena: la cache è un'ottimizzazione, si può perdere */
  }
}

function cleanResults(list) {
  return (Array.isArray(list) ? list : [])
    .filter(t => t && typeof t.id === 'string' && t.id)
    .map(t => ({
      id: t.id,
      title: String(t.title || ''),
      artist: String(t.artist || ''),
      thumb: String(t.thumb || ''),
      dur: Math.max(0, Number(t.dur) || 0)
    }));
}

function getCached(key) {
  const hit = MEMORY.get(key);
  if (hit && Date.now() - hit.savedAt < CACHE_TTL) return hit;

  const entry = readStore()[key];
  if (!entry || !Array.isArray(entry.results)) return null;

  const savedAt = Number(entry.savedAt) || 0;
  if (!savedAt || Date.now() - savedAt >= CACHE_TTL) return null;

  const value = { savedAt, results: cleanResults(entry.results) };
  MEMORY.set(key, value);
  return value;
}

function setCached(key, results) {
  const savedAt = Date.now();
  MEMORY.set(key, { savedAt, results });

  const store = readStore();
  store[key] = { savedAt, results };

  // tieni solo le ricerche più recenti
  const entries = Object.entries(store).sort((a, b) => (Number(b[1]?.savedAt) || 0) - (Number(a[1]?.savedAt) || 0));
  for (let i = CACHE_MAX; i < entries.length; i++) delete store[entries[i][0]];

  writeStore(store);
}

export function cacheStats() {
  const store = readStore();
  const entries = Object.entries(store).filter(([, e]) => e && Array.isArray(e.results));
  let bytes = 0;
  try {
    bytes = new Blob([JSON.stringify(store)]).size;
  } catch (e) {
    bytes = JSON.stringify(store).length;
  }
  return {
    count: entries.length,
    bytes,
    last: entries.reduce((max, [, e]) => Math.max(max, Number(e.savedAt) || 0), 0)
  };
}

export function clearCache() {
  MEMORY.clear();
  try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
}

/* ---------------- chiamate API ---------------- */

function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function apiError(data, status) {
  const reason = data?.error?.errors?.[0]?.reason || '';
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') return 'Quota YouTube esaurita per oggi: riprova domani (le ricerche già fatte restano in cache)';
  if (reason === 'keyInvalid' || reason === 'badRequest') return 'Chiave YouTube non valida';
  if (reason === 'ipRefererBlocked' || reason === 'forbidden') return 'La chiave YouTube rifiuta le richieste da questo sito (restrizioni HTTP referrer)';
  if (reason === 'accessNotConfigured') return 'YouTube Data API v3 non abilitata su questo progetto Google Cloud';
  return data?.error?.message || `Errore YouTube ${status}`;
}

export function parseISODuration(iso) {
  const m = /^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso || ''));
  if (!m) return 0;
  const [, d, h, mi, s] = m;
  return (Number(d) || 0) * 86400 + (Number(h) || 0) * 3600 + (Number(mi) || 0) * 60 + (Number(s) || 0);
}

/**
 * Cerca su YouTube usando prima la cache (24h).
 * @returns {Promise<{results: Array, fromCache: boolean, savedAt: number}>}
 */
export async function searchSongs(query, { limit = SEARCH_LIMIT, force = false } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return { results: [], fromCache: false, savedAt: 0 };
  if (!YOUTUBE_API_KEY) throw new Error('Manca la chiave YouTube in js/youtube-config.js');

  const key = normQuery(q);
  if (!force) {
    const cached = getCached(key);
    if (cached) return { results: cached.results, fromCache: true, savedAt: cached.savedAt };
  }

  // videoEmbeddable=true: solo video riproducibili in iframe, cioè quelli
  // che PandaDrive riesce a suonare davvero (evita gli errori 150/153).
  const url = `${API}/search?part=snippet&type=video&videoEmbeddable=true&maxResults=${limit}`
    + `&q=${encodeURIComponent(q)}&key=${YOUTUBE_API_KEY}`;

  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(apiError(data, res.status));

  const items = (data.items || []).map(it => {
    const id = it?.id?.videoId || '';
    return {
      id,
      title: decodeEntities(it?.snippet?.title || ''),
      artist: decodeEntities(it?.snippet?.channelTitle || ''),
      thumb: it?.snippet?.thumbnails?.medium?.url || (id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : ''),
      dur: 0
    };
  }).filter(t => t.id);

  await fillDurations(items);

  const results = cleanResults(items);
  if (results.length) setCached(key, results);
  return { results, fromCache: false, savedAt: Date.now() };
}

/* Titoli mancanti: un brano salvato con il solo codice YouTube (vecchi
   preferiti) riceve qui il titolo vero. Una chiamata copre 50 brani. */
export async function fillTitles(ids) {
  const out = {};
  const list = [...new Set((Array.isArray(ids) ? ids : [])
    .map(id => String(id || '').trim())
    .filter(id => /^[A-Za-z0-9_-]{11}$/.test(id)))].slice(0, 50);
  if (!list.length || !YOUTUBE_API_KEY) return out;

  const res = await fetch(`${API}/videos?part=snippet&id=${list.join(',')}&key=${YOUTUBE_API_KEY}`, { cache: 'no-store' });
  if (!res.ok) return out;
  const data = await res.json().catch(() => ({}));
  for (const it of data.items || []) {
    const id = it?.id || '';
    if (!id) continue;
    out[id] = {
      title: decodeEntities(it?.snippet?.title || ''),
      artist: decodeEntities(it?.snippet?.channelTitle || ''),
      thumb: it?.snippet?.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
    };
  }
  return out;
}

/* Le durate non arrivano da search.list: una sola chiamata videos.list
   (costo 1 unità) le aggiunge a tutti i risultati. */
async function fillDurations(items) {
  if (!items.length) return;
  try {
    const ids = items.map(t => t.id).join(',');
    const res = await fetch(`${API}/videos?part=contentDetails&id=${ids}&key=${YOUTUBE_API_KEY}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    const byId = {};
    for (const it of data.items || []) byId[it.id] = parseISODuration(it?.contentDetails?.duration);
    for (const t of items) if (byId[t.id]) t.dur = byId[t.id];
  } catch (e) {
    /* senza durate la ricerca funziona lo stesso */
  }
}
