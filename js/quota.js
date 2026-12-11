/* PandaComandi · quota YouTube
   ------------------------------------------------------------------
   Regole Google (YouTube Data API v3, pagina «Quota Calculator»):
   - il tetto giornaliero è 10.000 unità per tutte le chiamate;
   - search.list costa 100 unità, quindi al massimo 100 ricerche al
     giorno;
   - videos.list, playlistItems.list e simili costano 1 unità;
   - anche una chiamata sbagliata costa almeno 1 unità;
   - i tetti si azzerano a mezzanotte del Pacifico: in Italia sono le
     09:00 d'inverno e le 10:00 d'estate (ora legale).
   PandaComandi e PandaDrive scrivono lo stesso contatore nel documento
   Firestore condiviso, ma ognuno tocca solo il proprio lato (qui
   `comandi`), quindi i numeri si sommano senza contarsi due volte.
   ------------------------------------------------------------------ */

export const QUOTA_LIMITS = { search: 100, units: 10000 };

/* Costo di una search.list: 100 unità del tetto comune. I due contatori non
   sono indipendenti, perché le ricerche mangiano le stesse unità. */
export const SEARCH_COST = 100;

/* Giorno della quota: quello del Pacifico, non quello del telefono. */
export function pacificDay(ts = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(ts));
}

/* Momento in cui la quota riparte (prossima mezzanotte del Pacifico). */
export function nextPacificReset(ts = Date.now()) {
  const day = pacificDay(ts);
  let lo = ts;
  let hi = ts + 26 * 3600 * 1000;
  while (hi - lo > 60000) {
    const mid = Math.floor((lo + hi) / 2);
    if (pacificDay(mid) === day) lo = mid;
    else hi = mid;
  }
  return hi;
}

const sideOf = raw => {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    search: Math.max(0, Math.round(Number(s.search) || 0)),
    units: Math.max(0, Math.round(Number(s.units) || 0))
  };
};

/* Contatore di oggi diviso per app. Questo programma scrive solo il lato
   `comandi`; il lato `drive` lo scrive PandaDrive. Così nessuna fusione deve
   sommare due totali e il numero non si conta due volte.
   Se il giorno salvato è un altro, si riparte da zero. */
export function todayQuota(raw) {
  const day = pacificDay();
  const q = raw && typeof raw === 'object' ? raw : {};
  if (String(q.day || '') !== day) {
    return { day, drive: { search: 0, units: 0 }, comandi: { search: 0, units: 0 } };
  }
  return { day, drive: sideOf(q.drive), comandi: sideOf(q.comandi) };
}

/* Somma dei due lati: è il numero che si mostra. `other` sono le chiamate che
   costano 1 unità; `units` è il consumo vero, ricerche comprese. */
export function quotaTotal(raw) {
  const q = todayQuota(raw);
  const search = q.drive.search + q.comandi.search;
  const other = q.drive.units + q.comandi.units;
  return { day: q.day, search, other, units: other + search * SEARCH_COST };
}

/* Quanto resta: le ricerche finiscono al primo dei due tetti. */
export function quotaLeft(raw) {
  const t = quotaTotal(raw);
  const units = Math.max(0, QUOTA_LIMITS.units - t.units);
  const bySearch = Math.max(0, QUOTA_LIMITS.search - t.search);
  return { search: Math.min(bySearch, Math.floor(units / SEARCH_COST)), units };
}

/* Aggiunge una spesa: 'search' per search.list, 'units' per le altre chiamate. */
export function addSpend(raw, kind, n = 1) {
  const q = todayQuota(raw);
  const add = Math.max(1, Math.round(Number(n) || 1));
  if (kind === 'search') q.comandi.search += add;
  else q.comandi.units += add;
  return q;
}

/* Mette nel documento il totale del lato `comandi` come valore assoluto.
   Serve perché una transazione Firestore può riprovare più volte lo stesso
   salvataggio: con un valore assoluto il secondo tentativo non aggiunge
   niente, con un incremento contava due o tre volte la stessa chiamata. */
export function putComandi(raw, own) {
  const q = todayQuota(raw);
  const o = todayQuota(own);
  q.comandi = {
    search: Math.max(q.comandi.search, o.comandi.search),
    units: Math.max(q.comandi.units, o.comandi.units)
  };
  return q;
}

/* ------------------------------------------------------------------
   LOG GIORNALIERO DELLE CHIAMATE
   Serve a confrontare il contatore con il consumo vero della console
   Google. Per ogni giorno del Pacifico (lo stesso giorno della quota)
   si salvano quante search.list, quante videos.list e quante altre
   chiamate sono state fatte. Restano gli ultimi 30 giorni.
   ------------------------------------------------------------------ */
const LOG_KEY = 'pandacomandi-yt-log-v1';
const LOG_DAYS = 30;

function readLog() {
  try {
    const raw = localStorage.getItem(LOG_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

const logNumber = value => Math.max(0, Math.round(Number(value) || 0));

/* Una chiamata appena fatta finisce nel registro del giorno.
   'search' = search.list, 'videos' = videos.list, altro = resto. */
export function logCall(kind, n = 1) {
  const add = Math.max(1, Math.round(Number(n) || 1));
  const day = pacificDay();
  const log = readLog();
  const row = log[day] && typeof log[day] === 'object' ? log[day] : {};
  const counts = {
    search: logNumber(row.search),
    videos: logNumber(row.videos),
    other: logNumber(row.other)
  };
  if (kind === 'search') counts.search += add;
  else if (kind === 'videos') counts.videos += add;
  else counts.other += add;
  log[day] = counts;
  const days = Object.keys(log).sort().reverse();
  for (let i = LOG_DAYS; i < days.length; i++) delete log[days[i]];
  try { localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch (e) {}
  return counts;
}

/* Riga di un giorno: conteggi e unità stimate (search.list = 100 unità). */
export function ytLog(day) {
  const key = String(day || pacificDay());
  const log = readLog();
  const row = log[key] && typeof log[key] === 'object' ? log[key] : {};
  const search = logNumber(row.search);
  const videos = logNumber(row.videos);
  const other = logNumber(row.other);
  return { day: key, search, videos, other, units: search * SEARCH_COST + videos + other };
}

/* Testo da copiare: una riga per giorno, da mettere accanto alla console. */
export function ytLogText() {
  const log = readLog();
  const rows = Object.keys(log).sort().map(day => {
    const r = ytLog(day);
    return [r.day, r.search, r.videos, r.other, r.units].join('\t');
  });
  const head = ['Giorno (Pacifico)', 'search.list', 'videos.list', 'altre', 'unità stimate'].join('\t');
  return [head].concat(rows).join('\n');
}

/* Chi ascolta le spese: app.js lo collega al documento Firestore. */
let sink = null;
export function setQuotaSink(fn) {
  sink = typeof fn === 'function' ? fn : null;
}

export function report(kind, n = 1) {
  logCall(kind, n);
  try {
    if (sink) sink(kind, n);
  } catch (e) {
    /* il conteggio è un extra: non deve mai fermare una ricerca */
  }
}
