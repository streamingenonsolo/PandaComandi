import { YOUTUBE_API_KEY } from './youtube-config.js';
import { report } from './quota.js?v=6a787c9a';

const API = 'https://www.googleapis.com/youtube/v3';
const SEARCH_LIMIT = 30; // risultati chiesti a YouTube (prima del filtro)
const KEEP_LIMIT = 20;   // risultati mostrati dopo il filtro

/* ------------------------------------------------------------------
   FILTRO "BRANI, NON MIX"
   La ricerca di YouTube mette davanti anche mix da un'ora, compilation
   e podcast: qui restano fuori. Un brano dura pochi minuti, quindi
   sopra i 15 minuti si scarta, salvo che la ricerca chieda un mix.
   ------------------------------------------------------------------ */
const SONG_MAX = 15 * 60;      // oltre: mix, compilation, podcast
const SONG_MIN = 20;           // sotto: clip, anteprime, shorts
const LONG_MAX = 3 * 60 * 60;  // con "mix lunghi" attivi: massimo 3 ore

// Parole che dicono "qui il lungo va bene".
const LONG_INTENT = /\b(mix|mega ?mix|medley|dj ?set|live ?set|concerto|concert|live|dal vivo|album|full|completo|completa|compilation|raccolta|podcast|sleep|dormire|per dormire|study|studio|strumentale|strumentali|instrumental|lo-?fi|hours?|ora|ore|maratona|playlist|non ?stop|radio)\b/i;

// Titoli che sono quasi sempre raccolte, non il brano che cerchi.
const COMPILATION = /(\b\d+\s*(?:hours?|ore|hrs?|h)\b|\bhours? of\b|mega ?mix|non ?stop|compilation|full album|album completo|raccolta|greatest hits|best of|top \d+|playlist|sleep|per dormire|study|studio|meditation|rilassante)/i;

const NOISE_WORDS = new Set(['the', 'of', 'a', 'il', 'lo', 'la', 'i', 'gli', 'le', 'di', 'da', 'e', 'and', 'official', 'video', 'audio', 'lyrics', 'lyric', 'testo', 'hd', 'hq', 'feat', 'ft']);

function fold(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function queryTokens(query) {
  return fold(query).split(/[^a-z0-9]+/).filter(w => w.length > 1 && !NOISE_WORDS.has(w));
}

/**
 * Sceglie i risultati utili: via mix e compilation, poi i più vicini
 * alla ricerca in cima.
 */
function pickSongs(results, query, { includeLong = false } = {}) {
  const longOk = includeLong || LONG_INTENT.test(fold(query));
  const maxDur = longOk ? LONG_MAX : SONG_MAX;
  const tokens = queryTokens(query);

  const kept = [];
  for (const t of results) {
    const dur = Number(t.dur) || 0;
    if (dur && dur < SONG_MIN) continue;                       // clip e shorts
    if (dur > maxDur) continue;                                 // mix di ore
    if (!longOk && COMPILATION.test(t.title)) continue;         // raccolte

    const hay = fold(`${t.title} ${t.artist}`);
    let score = 0;
    for (const w of tokens) {
      if (fold(t.title).includes(w)) score += 4;
      else if (hay.includes(w)) score += 2;
    }
    if (dur && !longOk) {
      if (dur > 8 * 60) score -= 2;                             // extended, live lunghi
      if (dur < 60) score -= 2;                                 // teaser
    }
    kept.push({ track: t, score });
  }

  kept.sort((a, b) => b.score - a.score);

  // al massimo due versioni con lo stesso titolo, così i risultati non si ripetono
  const out = [];
  const seen = new Map();
  for (const { track } of kept) {
    const base = fold(track.title).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 5).join(' ');
    const n = seen.get(base) || 0;
    if (n >= 2) continue;
    seen.set(base, n + 1);
    out.push(track);
    if (out.length >= KEEP_LIMIT) break;
  }
  return out;
}

/* ------------------------------------------------------------------
   CACHE DELLE RICERCHE
   Ogni search.list costa 100 delle 10.000 unità giornaliere: ripetere la
   stessa ricerca è il modo più stupido di bruciare quota. Qui i risultati
   restano 48 ore in localStorage, quindi la seconda volta la ricerca è
   gratuita. Il pulsante ↻ in "Risultati" forza l'aggiornamento.
   Due richieste identiche partite insieme aspettano la stessa risposta
   (PENDING), così un doppio tocco non costa due ricerche.
   ------------------------------------------------------------------ */
const CACHE_KEY = 'pandacomandi-yt-search-v1';
/* 48 ore e 60 voci: gli stessi numeri della cache di PandaDrive, così la
   stessa ricerca non costa 100 unità in una app e zero nell'altra. */
const CACHE_TTL = 48 * 60 * 60 * 1000; // 48 ore
const EMPTY_TTL = 2 * 60 * 60 * 1000;  // ricerca senza risultati: 2 ore, così non costa 100 unità ogni volta
const CACHE_MAX = 60;                  // quante ricerche conservare
const MEMORY = new Map();              // copia di sessione, evita di rileggere localStorage
const PENDING = new Map();             // ricerche in corso, per non ripeterle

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

/* Una ricerca a vuoto vale meno a lungo di una con risultati: un vuoto
   momentaneo di YouTube non deve bloccare la ricerca per 48 ore. */
function ttlOf(entry) {
  return entry && Array.isArray(entry.results) && entry.results.length ? CACHE_TTL : EMPTY_TTL;
}

function getCached(key) {
  const hit = MEMORY.get(key);
  if (hit && Date.now() - hit.savedAt < ttlOf(hit)) return hit;

  const entry = readStore()[key];
  if (!entry || !Array.isArray(entry.results)) return null;

  const savedAt = Number(entry.savedAt) || 0;
  if (!savedAt || Date.now() - savedAt >= ttlOf(entry)) return null;

  const value = { savedAt, results: cleanResults(entry.results), next: String(entry.next || ''), key };
  MEMORY.set(key, value);
  return value;
}

/* `next` è il segnaposto della pagina dopo: con quello si chiedono i 20
   risultati successivi, senza rifare la ricerca da capo. */
function setCached(key, results, next = '') {
  const savedAt = Date.now();
  MEMORY.set(key, { savedAt, results, next });

  const store = readStore();
  store[key] = { savedAt, results, next };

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
 * Cerca su YouTube usando prima la cache (48h).
 * @returns {Promise<{results: Array, fromCache: boolean, savedAt: number}>}
 */
export async function searchSongs(query, { limit = SEARCH_LIMIT, force = false, includeLong = false, pageToken = '' } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return { results: [], fromCache: false, savedAt: 0, nextPageToken: '' };
  if (!YOUTUBE_API_KEY) throw new Error('Manca la chiave YouTube in js/youtube-config.js');

  // la ricerca con i mix lunghi ha una cache sua: stesso testo, risultati diversi
  const key = normQuery(q) + (includeLong ? '|long' : '');
  const pagina = String(pageToken || '');

  // La cache vale solo per la prima pagina: le pagine dopo servono una volta
  // sola e costano 100 unità come la prima.
  if (!force && !pagina) {
    const cached = getCached(key);
    if (cached) {
      // ripulisce anche le ricerche salvate prima del filtro anti-mix
      const results = pickSongs(cached.results, q, { includeLong });
      return { results, fromCache: true, savedAt: cached.savedAt, nextPageToken: cached.next || '' };
    }
  }

  // stessa ricerca già in corso: si aspetta quella, non se ne fa una seconda
  const attesa = key + (pagina ? '|' + pagina : '');
  if (PENDING.has(attesa)) {
    const same = await PENDING.get(attesa).catch(() => null);
    if (same) return { results: same.results, fromCache: same.fromCache, savedAt: same.savedAt, nextPageToken: same.nextPageToken };
  }

  const job = searchRemote(q, { limit, includeLong, key, pageToken: pagina });
  PENDING.set(attesa, job);
  try {
    return await job;
  } finally {
    if (PENDING.get(attesa) === job) PENDING.delete(attesa);
  }
}

async function searchRemote(q, { limit, includeLong, key, pageToken = '' }) {
  // videoEmbeddable=true: solo video riproducibili in iframe, cioè quelli
  // che PandaDrive riesce a suonare davvero (evita gli errori 150/153).
  const url = `${API}/search?part=snippet&type=video&videoEmbeddable=true&maxResults=${limit}`
    + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '')
    + `&q=${encodeURIComponent(q)}&key=${YOUTUBE_API_KEY}`;

  const res = await fetch(url, { cache: 'no-store' });
  report('search', 1);   // search.list: 100 unità, al massimo 100 ricerche al giorno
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

  const results = pickSongs(cleanResults(items), q, { includeLong });
  const next = String(data.nextPageToken || '');
  // Si salva anche la lista vuota: la ricerca ripetuta non costa 100 unità.
  // Le pagine dopo la prima non si salvano: si chiedono una volta sola.
  if (!pageToken) setCached(key, results, next);
  return { results, fromCache: false, savedAt: Date.now(), nextPageToken: next };
}

/* Titolo e artista di un video partendo dal solo link.
   L'indirizzo oEmbed di YouTube risponde senza chiave e senza quota. */
export async function titleFromLink(id) {
  const video = String(id || '').trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(video)) return null;
  const url = 'https://www.youtube.com/oembed?format=json&url='
    + encodeURIComponent('https://www.youtube.com/watch?v=' + video);
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || !data.title) return null;
    return {
      title: decodeEntities(data.title),
      artist: decodeEntities(data.author_name || '')
    };
  } catch (e) {
    return null;   // senza rete si ripiega su videos.list o sul codice
  }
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
  report('videos', 1);   // videos.list: 1 unità del tetto delle 10.000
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
    report('videos', 1);   // videos.list: 1 unità del tetto delle 10.000
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    const byId = {};
    for (const it of data.items || []) byId[it.id] = parseISODuration(it?.contentDetails?.duration);
    for (const t of items) if (byId[t.id]) t.dur = byId[t.id];
  } catch (e) {
    /* senza durate la ricerca funziona lo stesso */
  }
}
