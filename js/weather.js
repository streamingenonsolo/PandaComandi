/* Ricerca città per il meteo di PandaDrive (Open-Meteo geocoding, senza chiave).
   Risultati in cache 7 giorni: la stessa città non si richiede ogni volta. */

const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const CACHE_KEY = 'pandacomandi-geo-v1';
const TTL = 7 * 24 * 60 * 60 * 1000;

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeCache(store) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(store)); } catch (e) {}
}

function labelFor(r) {
  const parts = [r.name, r.admin1 && r.admin1 !== r.name ? r.admin1 : '', r.country || ''].filter(Boolean);
  return parts.join(', ');
}

/**
 * @returns {Promise<Array<{name,label,lat,lon}>>}
 */
export async function searchCity(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];

  const key = q.toLowerCase();
  const memo = readCache();
  const hit = memo[key];
  if (hit && Date.now() - (Number(hit.savedAt) || 0) < TTL) return hit.results || [];

  const url = `${GEO}?name=${encodeURIComponent(q)}&count=6&language=it&format=json`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('Ricerca località non disponibile (' + res.status + ')');
  const data = await res.json().catch(() => ({}));

  const results = (data.results || []).map(r => ({
    name: String(r.name || ''),
    label: labelFor(r),
    lat: Number(r.latitude),
    lon: Number(r.longitude)
  })).filter(r => r.name && Number.isFinite(r.lat) && Number.isFinite(r.lon));

  memo[key] = { savedAt: Date.now(), results };
  writeCache(memo);
  return results;
}
