import { store, newId, parseYouTubeId, thumbFor } from './store.js?v=4fffde87';
import { firebaseConfig } from './firebase-config.js?v=10c2e541';
import { searchSongs, hasKey, cacheStats, clearCache, fillTitles, titleFromLink } from './youtube.js?v=fc8d363e';
import { QUOTA_LIMITS, SEARCH_COST, todayQuota, quotaTotal, quotaLeft, nextPacificReset, addSpend, putComandi, setQuotaSink, ytLog, ytLogText } from './quota.js?v=6a787c9a';
import { player } from './player.js?v=cd7abac5';
import { radio as radioPlayer } from './radio.js?v=a0429dd6';
import { veglia } from './veglia.js?v=3f169e4a';

const el = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (name, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const fmtDate = ts => (ts ? new Date(ts).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'mai');
const fmtNum = n => new Intl.NumberFormat('it-IT').format(Math.max(0, Math.round(Number(n) || 0)));
const fmtDur = s => {
  s = Math.max(0, Math.round(Number(s) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

/* ---------------- quota YouTube ---------------- */

/* Ogni chiamata a YouTube costa quota: la ricerca 100 unità (quindi al
   massimo 100 ricerche), le altre chiamate 1 unità su 10.000. Il contatore
   finisce nel documento Firestore, quindi si somma a quello di PandaDrive.
   Il numero del lato `comandi` si conta qui, una volta per chiamata vera, e
   si scrive come valore assoluto: se la transazione riprova, non raddoppia. */
let ownComandi = null;
setQuotaSink((kind, n) => {
  if (!ownComandi) ownComandi = todayQuota(store.data.quota);
  ownComandi = addSpend(ownComandi, kind, n);
  const mine = ownComandi;
  store.save(d => { d.quota = putComandi(d.quota, mine); });
});

function quotaState() {
  const q = quotaTotal(store.data.quota);
  const rest = quotaLeft(store.data.quota);
  const reset = nextPacificReset();
  const ms = Math.max(0, reset - Date.now());
  const h = Math.floor(ms / 3600000);
  const m = Math.round((ms % 3600000) / 60000);
  return {
    q,
    clock: new Date(reset).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }),
    left: (h ? h + 'h ' : '') + m + 'm',
    searchLeft: rest.search,
    unitsLeft: rest.units
  };
}

/* Riga breve: nelle schermate che possono chiamare YouTube. */
function quotaLine() {
  const s = quotaState();
  return `<span>Quota YouTube: ${s.q.search}/${QUOTA_LIMITS.search} ricerche · ${fmtNum(s.q.units)}/${fmtNum(QUOTA_LIMITS.units)} unità</span>`;
}

/* Riquadro completo: nella schermata di ricerca. */
function quotaCard() {
  const s = quotaState();
  return `
  <section class="card">
    <div class="card-head"><h2>Quota YouTube di oggi</h2><span class="chip">${s.q.search + s.q.units ? 'in uso' : 'intatta'}</span></div>
    <div class="stat-grid">
      <div class="stat">
        <span>Ricerche</span>
        <b>${s.q.search} / ${QUOTA_LIMITS.search}</b>
        <small>restano ${s.searchLeft} ricerche</small>
      </div>
      <div class="stat">
        <span>Unità usate</span>
        <b>${fmtNum(s.q.units)} / ${fmtNum(QUOTA_LIMITS.units)}</b>
        <small>restano ${fmtNum(s.unitsLeft)} unità</small>
      </div>
    </div>
    <p class="muted">Contate insieme le chiamate di PandaComandi e di PandaDrive, senza contarle due volte. Si azzera alle ${s.clock} (tra ${s.left}), cioè a mezzanotte del Pacifico: è la regola di YouTube.</p>
    <p class="muted tiny">search.list: 100 unità a chiamata, quindi al massimo 100 ricerche al giorno · videos.list e simili: 1 unità su 10.000.</p>
  </section>`;
}

/* ---------------- stato ---------------- */

let tab = 'playlists';
let openPlaylist = null;
let ordine = false;     // modifica dell'ordine dei brani di una playlist
let dirty = false;
let sheet = null;
let search = { q: '', loading: false, results: [], error: '', fromCache: false, cachedAt: 0, includeLong: false, next: '' };
let favPane = 'favs';   // 'favs' | 'history'
let logOpen = false;    // log delle chiamate YouTube aperto in Impostazioni
let radioQuery = '';
let radioFavOnly = false;

/* ---------------- dati ---------------- */

/* Solo le playlist esistenti: quelle eliminate (tombstone) non compaiono mai. */
const livePlaylists = () => Object.entries(store.data.playlists)
  .filter(([, p]) => p && !p.deletedAt)
  .sort((a, b) => String(a[1].name || '').localeCompare(String(b[1].name || ''), 'it'));

const playlistDur = pl => (pl?.trk || []).reduce((sum, id) => sum + (Number(store.data.tracks[id]?.dur) || 0), 0);
const trackOf = id => ({ id, ...(store.data.tracks[id] || { title: id }) });
const asTrack = t => ({
  id: t.id,
  title: t.title || t.id,
  artist: t.artist || '',
  dur: Number(t.dur) || 0,
  thumb: t.thumb || thumbFor(t.id)
});

/* ---------------- radio ---------------- */

const catalogRadios = () => (Array.isArray(store.data.catalog) ? store.data.catalog : []);
const phoneRadios = () => (Array.isArray(store.data.stations) ? store.data.stations : []);
const sameId = (a, b) => String(a) === String(b);

/* Unisce le radio di PandaDrive con quelle aggiunte dal telefono.
   Se il telefono ha modificato una radio dell'auto, la versione modificata
   prende il posto di quella originale (stesso id). */
function radioList() {
  const custom = phoneRadios();
  const out = [];
  catalogRadios().forEach(car => {
    const edit = custom.find(s => sameId(s.id, car.id));
    out.push({ ...car, ...(edit || {}), source: 'car', edited: !!edit });
  });
  custom.forEach(s => {
    if (!catalogRadios().some(car => sameId(car.id, s.id))) out.push({ ...s, source: 'phone' });
  });
  return out.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'it'));
}

const radioArt = r => {
  // Il logo va bene anche con percorso relativo: assets/radio-logos/aci.png.
  const logo = String(r.logo || '').trim();
  if (logo && !/^(javascript|vbscript|blob):/i.test(logo)) return `<img class="thumb round logo" src="${esc(logo)}" alt="" loading="lazy" width="42" height="42" onerror="this.remove()">`;
  return `<span class="badge-icon">${ic('radio')}</span>`;
};

const radioHost = r => {
  try { return new URL(String(r.url || '')).host; } catch (e) { return String(r.url || ''); }
};

/* Id della radio come lo usa PandaDrive: le radio aggiunte dal telefono
   arrivano in auto con il prefisso «pc-». */
const radioFavId = r => (r && r.source === 'phone' ? 'pc-' + r.id : String((r && r.id) || ''));
const isRadioFav = id => (store.data.radioFavs || []).includes(id);

async function toggleRadioFav(id) {
  if (!id) return false;
  // Lo stato finale si decide prima della scrittura: se Firestore ripete la
  // transazione (due dispositivi che scrivono insieme) il risultato non cambia.
  const add = !isRadioFav(id);
  return store.save(d => {
    d.radioFavs = (d.radioFavs || []).filter(x => x !== id);
    if (add) d.radioFavs.unshift(id);
  });
}

async function addTrackTo(playlistId, rawTrack) {
  const pl = store.data.playlists[playlistId];
  if (!pl || pl.deletedAt) return 'missing';
  const t = asTrack(rawTrack);
  if ((pl.trk || []).includes(t.id)) return 'exists';
  const ok = await store.save(d => {
    const target = d.playlists[playlistId];
    if (!target || target.deletedAt) return;
    target.trk = target.trk || [];
    if (target.trk.includes(t.id)) return;
    target.trk.push(t.id);
    d.tracks[t.id] = { title: t.title, artist: t.artist, dur: t.dur, thumb: t.thumb };
  });
  return ok ? 'added' : 'error';
}

async function createPlaylist(name) {
  const id = newId('pl');
  const ok = await store.save(d => {
    d.playlists[id] = { name: name || 'Nuova playlist', trk: [], createdAt: Date.now() };
  });
  return { id, ok };
}

/* Il brano può arrivare come solo id (preferiti vecchi) o come oggetto intero
   (risultato di ricerca). Con l'oggetto il titolo vero finisce nel documento:
   PandaDrive mostra il nome della canzone, non il codice YouTube. */
async function toggleFav(id, rawTrack) {
  if (!id) return false;
  const known = store.data.tracks[id] || {};
  const t = asTrack({ ...known, ...(rawTrack || {}), id });
  const good = s => Boolean(String(s || '').trim()) && String(s) !== String(id);
  return store.save(d => {
    d.favorites = d.favorites || [];
    const i = d.favorites.indexOf(id);
    if (i >= 0) d.favorites.splice(i, 1);
    else d.favorites.unshift(id);
    const cur = d.tracks[id] || {};
    d.tracks[id] = {
      title: good(cur.title) ? cur.title : t.title,
      artist: good(cur.artist) ? cur.artist : t.artist,
      dur: Number(cur.dur) || t.dur,
      thumb: cur.thumb || t.thumb
    };
  });
}

/* Brani salvati senza metadati (solo il codice YouTube come titolo): una
   chiamata videos.list li completa, così il nome compare anche in auto. */
const repairTried = new Set();
let repairing = false;
async function repairTitles() {
  if (repairing || !hasKey()) return;
  const bad = Object.entries(store.data.tracks || {})
    .filter(([id, t]) => !repairTried.has(id) && (!t || !String(t.title || '').trim() || String(t.title) === String(id)))
    .map(([id]) => id);
  if (!bad.length) return;
  bad.forEach(id => repairTried.add(id));
  repairing = true;
  try {
    const found = await fillTitles(bad);
    const ids = Object.keys(found);
    if (!ids.length) return;
    await store.save(d => {
      for (const id of ids) {
        const cur = d.tracks[id] || {};
        if (String(cur.title || '').trim() && String(cur.title) !== String(id)) continue;
        d.tracks[id] = {
          title: found[id].title || cur.title || id,
          artist: found[id].artist || cur.artist || '',
          dur: Number(cur.dur) || 0,
          thumb: cur.thumb || found[id].thumb || thumbFor(id)
        };
      }
    });
  } catch (e) {
    /* la riparazione è un extra: senza rete o senza quota resta com'è */
  } finally {
    repairing = false;
  }
}

const isFav = id => (store.data.favorites || []).includes(id);

/* ---------------- viste ---------------- */

function loadingView() {
  return `<section class="card"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></section>`;
}

function loginView() {
  return `
  <section class="card">
    <h2>Accedi a PandaComandi</h2>
    <p class="muted">Usa lo stesso account Firebase di PandaDrive: playlist e radio viaggiano tra telefono e cruscotto.</p>
    <form class="stack" data-act="login">
      <label class="field"><span>Email</span><input name="email" type="email" autocomplete="username" required placeholder="nome@esempio.it"></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required placeholder="••••••••"></label>
      <button class="btn primary block" type="submit">Accedi</button>
    </form>
    <button class="btn ghost block" data-act="demo">Continua in demo (senza Firebase)</button>
    <p class="muted tiny">Progetto Firebase: ${firebaseConfig.projectId ? esc(firebaseConfig.projectId) : 'non configurato'}</p>
  </section>`;
}

function playlistsView() {
  const pls = livePlaylists();

  return `
  <section class="card">
    <div class="card-head">
      <h2>Le tue playlist</h2>
      <button class="btn primary sm" data-act="new-playlist">${ic('plus')} Nuova</button>
    </div>
    ${pls.length ? `
      <ul class="list">
        ${pls.map(([id, p]) => {
          const n = (p.trk || []).length;
          const dur = playlistDur(p);
          return `
          <li class="tile" data-act="open" data-id="${esc(id)}">
            <span class="badge-icon">${ic('playlist')}</span>
            <div class="grow">
              <b>${esc(p.name || 'Senza nome')}</b>
              <span class="meta">${n} ${n === 1 ? 'brano' : 'brani'}${dur ? ' · ' + fmtDur(dur) : ''}</span>
            </div>
            <button class="icon xs" data-act="play-playlist" data-id="${esc(id)}" aria-label="Riproduci la playlist">${ic('play')}</button>
            ${ic('chevron', 'chev')}
          </li>`;
        }).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('playlist')}
           <b>Nessuna playlist</b>
           <span>Crea la prima playlist e riempila dalla ricerca.</span>
           <button class="btn primary" data-act="new-playlist">${ic('plus')} Crea playlist</button>
         </div>`}
  </section>`;
}

function playlistView() {
  const pl = store.data.playlists[openPlaylist];
  if (!pl || pl.deletedAt) {
    openPlaylist = null;
    tab = 'playlists';
    return playlistsView();
  }

  const tracks = (pl.trk || []).map(trackOf);
  const dur = playlistDur(pl);

  return `
  <section class="card">
    <div class="bar">
      <button class="btn ghost sm" data-act="back">${ic('chevron', 'flip')} Playlist</button>
      <div class="bar-actions">
        <button class="icon" data-act="dup" aria-label="Duplica playlist">${ic('copy')}</button>
        <button class="icon danger" data-act="del-playlist" aria-label="Elimina playlist">${ic('trash')}</button>
      </div>
    </div>

    <input class="title-input" data-act="rename" value="${esc(pl.name || '')}" placeholder="Nome playlist" aria-label="Nome playlist">

    <div class="meta-row">
      <span>${tracks.length} ${tracks.length === 1 ? 'brano' : 'brani'}</span>
      ${dur ? `<span>·</span><span>${fmtDur(dur)}</span>` : ''}
    </div>
    <div class="meta-row">${quotaLine()}</div>

    <button class="btn primary block" data-act="play-playlist" data-id="${esc(openPlaylist)}" ${tracks.length ? '' : 'disabled'}>${ic('play')} Riproduci tutto</button>
    <button class="btn ghost block" data-act="go-search">${ic('search')} Cerca brani da aggiungere</button>
  </section>

  <section class="card">
    <div class="card-head">
      <h2>Brani</h2>
      <div class="head-btns">
        ${tracks.length > 1 ? `<button class="btn ${ordine ? 'primary' : 'ghost'} sm" data-act="reorder">${ic(ordine ? 'check' : 'up')} ${ordine ? 'Fine' : 'Riordina'}</button>` : ''}
        <span class="chip">${tracks.length}</span>
      </div>
    </div>
    ${ordine ? '<p class="muted">Tocca ↑ e ↓ per cambiare l\'ordine dei brani.</p>' : ''}
    ${tracks.length ? `
      <ul class="list tight" data-queue="playlist:${esc(openPlaylist)}">
        ${tracks.map((t, i) => {
          const fav = isFav(t.id);
          return `
          <li class="tile" data-trk="${esc(t.id)}">
            <img class="thumb" src="${esc(t.thumb || thumbFor(t.id))}" alt="" loading="lazy" width="42" height="42">
            <div class="grow">
              <b>${esc(t.title || t.id)}</b>
              <span class="meta">${esc(t.artist || '')}${t.dur ? (t.artist ? ' · ' : '') + fmtDur(t.dur) : ''}</span>
            </div>
            ${ordine ? `
              <button class="icon xs" data-act="up" data-idx="${i}" aria-label="Sposta su" ${i === 0 ? 'disabled' : ''}>${ic('up')}</button>
              <button class="icon xs" data-act="down" data-idx="${i}" aria-label="Sposta giù" ${i === tracks.length - 1 ? 'disabled' : ''}>${ic('down')}</button>`
            : `
              <button class="icon xs" data-act="pl-add-to" data-id="${esc(t.id)}" aria-label="Aggiungi a un'altra playlist">${ic('plus')}</button>
              <button class="icon xs ${fav ? 'is-fav' : ''}" data-act="pl-fav" data-id="${esc(t.id)}" aria-label="${fav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}">${ic('heart')}</button>
              <button class="icon xs" data-act="edit-track" data-id="${esc(t.id)}" aria-label="Modifica brano">${ic('pen')}</button>
              <button class="icon xs" data-act="del-track" data-id="${esc(t.id)}" aria-label="Rimuovi brano">${ic('x')}</button>`}
          </li>`;
        }).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('playlist')}
           <b>Playlist vuota</b>
           <span>Usa la ricerca per trovare i brani e aggiungerli qui.</span>
           <button class="btn primary" data-act="go-search">${ic('search')} Cerca su YouTube</button>
         </div>`}
  </section>

  <details class="card adv">
    <summary>${ic('plus')} Aggiungi con link o ID YouTube</summary>
    <form data-act="add-track">
      <input name="link" placeholder="Link o ID video" autocomplete="off" required>
      <input name="title" placeholder="Titolo (lo prendo dal link)" autocomplete="off">
      <input name="artist" placeholder="Artista (facoltativo)" autocomplete="off">
      <p class="muted tiny">Basta il link: titolo e artista arrivano da YouTube.</p>
      <button class="btn block" type="submit">Aggiungi brano</button>
    </form>
  </details>`;
}

function searchView() {
  return `
  <section class="card">
    <div class="card-head"><h2>Cerca su YouTube</h2>${hasKey() ? '' : '<span class="chip">senza chiave</span>'}</div>
    <form class="searchbar" data-act="search-form">
      ${ic('search')}
      <input name="q" placeholder="Brano o artista" value="${esc(search.q)}" autocomplete="off" enterkeyhint="search" aria-label="Cerca su YouTube">
      <button class="btn primary sm" type="submit" ${search.loading ? 'disabled' : ''}>Cerca</button>
    </form>
    ${hasKey() ? '' : `<div class="alert">Manca la chiave YouTube in js/youtube-config.js: la ricerca non può partire.</div>`}
    ${search.error ? `<div class="alert">${esc(search.error)}</div>` : ''}
    ${search.loading ? '<p class="muted">Cerco su YouTube…</p>' : ''}
    <p class="muted">Tocca ${ic('heart')} per mettere un brano nei preferiti, ${ic('plus')} per aggiungerlo a una playlist. Doppio tocco per ascoltarlo qui.</p>
    <div class="row">
      <button class="btn ${search.includeLong ? 'primary' : 'ghost'} sm" data-act="search-long">${ic('clock')} ${search.includeLong ? 'Mix lunghi inclusi' : 'Solo brani (no mix lunghi)'}</button>
    </div>
    <p class="muted">${search.includeLong ? 'Mostro tutto: mix, compilation e podcast fino a 3 ore.' : 'Restano fuori mix e compilation oltre 15 minuti: i risultati sono i brani.'}</p>
  </section>

  ${quotaCard()}

  <section class="card">
    <div class="card-head">
      <h2>Risultati</h2>
      <div class="row">
        ${search.fromCache ? `<span class="chip ghost">${ic('clock')} cache</span>` : ''}
        ${search.results.length && !search.loading ? `<button class="icon xs" data-act="search-more" aria-label="Mostra altri risultati su YouTube" title="Chiede a YouTube i risultati dopo questi (consuma quota)">${ic('refresh')}</button>` : ''}
        <span class="chip">${search.results.length}</span>
      </div>
    </div>
    ${search.fromCache ? `<p class="muted">Risultati salvati ${fmtDate(search.cachedAt)} · 0 quota usata.</p>` : ''}
    ${search.results.length ? `
      <ul class="list" data-queue="search">
        ${search.results.map(r => {
          const fav = isFav(r.id);
          return `
          <li class="tile" data-trk="${esc(r.id)}">
            <img class="thumb" src="${esc(r.thumb)}" alt="" loading="lazy" width="42" height="42">
            <div class="grow">
              <b>${esc(r.title)}</b>
              <span class="meta">${esc(r.artist || '')}${r.dur ? (r.artist ? ' · ' : '') + fmtDur(r.dur) : ''}</span>
            </div>
            <button class="icon xs ${fav ? 'is-fav' : ''}" data-act="search-fav" data-id="${esc(r.id)}" aria-label="${fav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}">${ic('heart')}</button>
            <button class="icon" data-act="search-add" data-id="${esc(r.id)}" aria-label="Aggiungi a una playlist">${ic('plus')}</button>
            <button class="icon xs" data-act="edit-track" data-id="${esc(r.id)}" aria-label="Modifica brano">${ic('pen')}</button>
          </li>`;
        }).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('search')}
           <b>${search.q ? 'Nessun risultato' : 'Cerca un brano'}</b>
           <span>${search.q ? 'Prova con un altro titolo o artista.' : 'Scrivi il titolo: i brani trovati li aggiungi alla playlist che vuoi.'}</span>
         </div>`}
    ${search.results.length && !search.loading ? `<button class="btn ghost block" data-act="search-more">${ic('refresh')} Mostra altri 20 risultati</button>` : ''}
  </section>`;
}

function favsView() {
  const tracks = (store.data.favorites || []).map(trackOf);
  const hist = (store.data.history || []).map(trackOf);
  const seg = (value, label, n) => `<button class="seg-item ${favPane === value ? 'on' : ''}" data-act="fav-pane" data-value="${value}">${label} ${n}</button>`;
  const tabs = `<div class="seg">${seg('favs', 'Preferiti', tracks.length)}${seg('history', 'Cronologia', hist.length)}</div>`;

  if (favPane === 'history') {
    return `
  <section class="card">
    ${tabs}
    <div class="card-head"><h2>Ascoltati in auto</h2>${hist.length ? `<span class="chip">${hist.length}</span>` : ''}</div>
    <p class="muted">PandaDrive scrive qui gli ultimi 60 brani passati in macchina.</p>
    ${hist.length ? `
      <div class="row">
        <button class="btn primary sm" data-act="hist-to-playlist">${ic('plus')} Salva come playlist</button>
        <button class="btn ghost sm" data-act="hist-clear">${ic('trash')} Svuota</button>
      </div>
      <ul class="list" data-queue="history">
        ${hist.map(t => {
          const fav = isFav(t.id);
          return `
          <li class="tile" data-trk="${esc(t.id)}">
            <img class="thumb" src="${esc(t.thumb || thumbFor(t.id))}" alt="" loading="lazy" width="42" height="42">
            <div class="grow">
              <b>${esc(t.title || t.id)}</b>
              <span class="meta">${esc(t.artist || '')}${t.dur ? (t.artist ? ' · ' : '') + fmtDur(t.dur) : ''}</span>
            </div>
            <button class="icon xs ${fav ? 'is-fav' : ''}" data-act="hist-fav" data-id="${esc(t.id)}" aria-label="${fav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}">${ic('heart')}</button>
            <button class="icon xs" data-act="hist-add-to" data-id="${esc(t.id)}" aria-label="Aggiungi a una playlist">${ic('plus')}</button>
            <button class="icon xs" data-act="edit-track" data-id="${esc(t.id)}" aria-label="Modifica brano">${ic('pen')}</button>
            <button class="icon xs" data-act="hist-del" data-id="${esc(t.id)}" aria-label="Togli dalla cronologia">${ic('x')}</button>
          </li>`;
        }).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('clock')}
           <b>Cronologia vuota</b>
           <span>Appena ascolti qualcosa in auto, i brani arrivano qui.</span>
         </div>`}
  </section>`;
  }

  return `
  <section class="card">
    ${tabs}
    <div class="card-head"><h2>Preferiti</h2><span class="chip">${tracks.length}</span></div>
    ${tracks.length ? `
      <ul class="list" data-queue="favs">
        ${tracks.map(t => `
          <li class="tile" data-trk="${esc(t.id)}">
            <img class="thumb" src="${esc(t.thumb || thumbFor(t.id))}" alt="" loading="lazy" width="42" height="42">
            <div class="grow">
              <b>${esc(t.title || t.id)}</b>
              <span class="meta">${esc(t.artist || '')}${t.dur ? (t.artist ? ' · ' : '') + fmtDur(t.dur) : ''}</span>
            </div>
            <button class="icon xs" data-act="fav-add-to" data-id="${esc(t.id)}" aria-label="Aggiungi a una playlist">${ic('plus')}</button>
            <button class="icon xs is-fav" data-act="del-fav" data-id="${esc(t.id)}" aria-label="Togli dai preferiti">${ic('heart')}</button>
            <button class="icon xs" data-act="edit-track" data-id="${esc(t.id)}" aria-label="Modifica brano">${ic('pen')}</button>
          </li>`).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('heart')}
           <b>Nessun preferito</b>
           <span>Tocca il cuore accanto a un brano: lo ritrovi qui.</span>
         </div>`}
  </section>`;
}

function radioView() {
  const all = radioList();
  const q = radioQuery.trim().toLowerCase();
  let list = q
    ? all.filter(r => [r.name, r.cat, r.url].some(v => String(v || '').toLowerCase().includes(q)))
    : all;
  if (radioFavOnly) list = list.filter(r => isRadioFav(radioFavId(r)));
  const favCount = all.filter(r => isRadioFav(radioFavId(r))).length;

  return `
  <section class="card">
    <div class="card-head">
      <h2>Radio</h2>
      <button class="btn primary sm" data-act="new-radio">${ic('plus')} Nuova</button>
    </div>
    <p class="muted">Le radio di PandaDrive. Doppio tocco su una radio per ascoltarla. La matita cambia nome, indirizzo e dettagli. Il cuore la mette nei preferiti.</p>
    <form class="searchbar" data-act="radio-form">
      ${ic('search')}
      <input name="q" placeholder="Cerca una radio" value="${esc(radioQuery)}" autocomplete="off" enterkeyhint="search">
    </form>
    <div class="row">
      <button class="btn ${radioFavOnly ? 'primary' : 'ghost'} sm" data-act="radio-fav-filter">${ic('heart')} Preferite ${favCount}</button>
    </div>
  </section>

  <section class="card">
    <div class="card-head"><h2>${q ? 'Trovate' : (radioFavOnly ? 'Preferite' : 'Elenco')}</h2><span class="chip">${list.length}</span></div>
    ${list.length ? `
      <ul class="list">
        ${list.map(r => `
          <li class="tile" data-radio="${esc(r.id)}">
            ${radioArt(r)}
            <div class="grow">
              <b>${esc(r.name || 'Radio')}</b>
              <span class="meta">${r.cat ? esc(r.cat) + ' · ' : ''}${esc(radioHost(r))}</span>
            </div>
            ${r.edited ? '<span class="pill">modificata</span>' : ''}
            ${r.source === 'phone' ? '<span class="pill">mia</span>' : ''}
            <button class="icon xs ${isRadioFav(radioFavId(r)) ? 'is-fav' : ''}" data-act="radio-fav" data-id="${esc(radioFavId(r))}" aria-label="${isRadioFav(radioFavId(r)) ? 'Togli dai preferiti' : 'Metti nei preferiti'}">${ic('heart')}</button>
            <button class="icon xs" data-act="edit-radio" data-id="${esc(r.id)}" aria-label="Modifica la radio">${ic('pen')}</button>
          </li>`).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('radio')}
           <b>${q ? 'Nessuna radio' : (radioFavOnly ? 'Nessuna radio preferita' : 'Nessuna radio in auto')}</b>
           <span>${q ? 'Prova con un altro nome.' : (radioFavOnly ? 'Tocca il cuore accanto a una radio.' : 'Aggiungi una radio con il pulsante Nuova.')}</span>
         </div>`}
  </section>`;
}

function autoView() {
  const s = store.data.settings || {};
  const w = s.weather || {};
  const rawCache = cacheStats();
  const cacheInfo = { count: rawCache.count, kb: Math.max(1, Math.round(rawCache.bytes / 1024)) };
  const logInfo = ytLog();
  const vol = Number(s.volume);
  const hasWeather = !!(w.label && String(w.label).trim());
  const notaVeglia = !veglia.attivo
    ? 'Lo schermo si spegne da solo.'
    : !veglia.supportato
      ? 'Questo browser non permette lo schermo sempre acceso.'
      : veglia.avviso
        ? "Il browser non ha dato il permesso. Tocca l'interruttore per riprovare."
        : 'Lo schermo non si spegne mentre l\'app è aperta.';

  return `
  <section class="card">
    <div class="card-head"><h2>Opzioni</h2></div>
    <div class="opt">
      <div class="grow">
        <b>Schermo sempre acceso</b>
        <span class="meta">${notaVeglia}</span>
      </div>
      <button class="switch ${veglia.attivo ? 'on' : ''}" type="button" role="switch" aria-checked="${veglia.attivo ? 'true' : 'false'}" aria-label="Schermo sempre acceso" data-act="toggle-veglia"><i></i></button>
    </div>
  </section>

  <section class="card">
    <div class="card-head"><h2>In auto</h2><span class="chip">${store.mode === 'cloud' ? 'cloud' : 'demo'}</span></div>
    <div class="stat-grid">
      <div class="stat">
        <span>Meteo</span>
        <b>${hasWeather ? esc(w.label) : '—'}</b>
        <small>${hasWeather ? 'Letto da PandaDrive' : 'PandaDrive non ha ancora inviato il meteo'}</small>
      </div>
      <div class="stat">
        <span>Volume</span>
        <b>${Number.isFinite(vol) ? Math.round(vol) + '%' : '—'}</b>
        <small>Impostato in auto</small>
      </div>
    </div>
    <p class="muted">Meteo e volume sono di sola lettura: li imposta PandaDrive. Da qui cambi playlist, preferiti e radio.</p>
  </section>

  <section class="card">
    <div class="card-head"><h2>Account</h2></div>
    <div class="account">
      <span class="dot small" aria-hidden="true"></span>
      <div class="grow">
        <b>${store.mode === 'cloud' ? esc(store.user?.email || 'account collegato') : 'Demo'}</b>
        <span class="meta">${store.mode === 'cloud' ? 'Sincronizzato con PandaDrive' : 'Dati solo su questo browser'}</span>
      </div>
    </div>
    <div class="meta-row">
      <span>Ultima modifica ${fmtDate(store.data.updatedAt)} · rev ${store.data.rev}</span>
    </div>
    <div class="meta-row">
      <span>Progetto Firebase: ${firebaseConfig.projectId ? esc(firebaseConfig.projectId) : 'non configurato'}</span>
    </div>
    <div class="meta-row">
      <span>Cache ricerche: ${cacheInfo.count} ${cacheInfo.count === 1 ? 'ricerca' : 'ricerche'} · ${cacheInfo.kb} KB</span>
      <button class="btn ghost sm" data-act="clear-cache">Svuota</button>
    </div>
    <div class="meta-row">
      <span>Chiamate di oggi: ${logInfo.search} search.list · ${logInfo.videos} videos.list</span>
      <button class="btn ghost sm" data-act="toggle-yt-log">${logOpen ? 'Nascondi' : 'Log'}</button>
    </div>
    ${logOpen ? `<textarea readonly rows="6" style="width:100%;font-family:monospace;font-size:.75rem">${esc(ytLogText())}</textarea>
    <p class="muted tiny">Seleziona il testo e confrontalo con la console Google.</p>` : ''}
    <div class="meta-row">${quotaLine()}</div>
    <button class="btn ghost block" data-act="signout">${store.mode === 'cloud' ? 'Esci' : 'Azzera dati demo'}</button>
  </section>`;
}

/* ---------------- foglio (bottom sheet) ---------------- */

function sheetBody() {
  if (!sheet) return '';

  if (sheet.kind === 'new-playlist') {
    const many = Array.isArray(sheet.tracks) ? sheet.tracks.length : 0;
    return `
      <form class="stack" data-act="sheet-create">
        <label class="field"><span>Nome</span>
          <input name="name" value="${esc(sheet.name || '')}" placeholder="Es. Viaggio in montagna" required autocomplete="off" maxlength="60">
        </label>
        ${sheet.track ? `<p class="muted">«${esc(sheet.track.title)}» verrà aggiunto subito alla nuova playlist.</p>` : ''}
        ${many ? `<p class="muted">Ci finiscono ${many} brani della cronologia.</p>` : ''}
        <button class="btn primary block" type="submit">${ic('check')} Crea playlist</button>
      </form>`;
  }

  if (sheet.kind === 'add-to') {
    const pls = livePlaylists();
    const fav = isFav(sheet.track.id);
    const mette = p => Array.isArray(p.trk) && p.trk.includes(sheet.track.id);
    const gia = pls.filter(([, p]) => mette(p)).map(([, p]) => p.name || 'Senza nome');
    return `
      <p class="muted">Dove metto «${esc(sheet.track.title)}»?</p>
      ${gia.length ? `<p class="muted">Già in <b class="in-pl-txt">${esc(gia.join(', '))}</b></p>` : ''}
      <button class="btn ${fav ? 'primary' : 'ghost'} block" data-act="sheet-fav" data-id="${esc(sheet.track.id)}">${ic('heart')} ${fav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}</button>
      ${pls.length ? `
        <ul class="list">
          ${pls.map(([id, p]) => {
            const dentro = mette(p);
            return `
            <li class="tile${dentro ? ' is-in-pl' : ''}" data-act="sheet-add" data-id="${esc(id)}">
              <span class="badge-icon">${ic(dentro ? 'check' : 'playlist')}</span>
              <div class="grow">
                <b>${esc(p.name || 'Senza nome')}</b>
                <span class="meta">${(p.trk || []).length} ${(p.trk || []).length === 1 ? 'brano' : 'brani'}${dentro ? ' · già dentro' : ''}</span>
              </div>
              ${ic(dentro ? 'check' : 'plus', 'chev')}
            </li>`;
          }).join('')}
        </ul>`
        : `<div class="empty-state">${ic('playlist')}<b>Nessuna playlist</b><span>Creane una e il brano ci finisce subito.</span></div>`}
      <button class="btn ghost block" data-act="sheet-new">${ic('plus')} Nuova playlist</button>`;
  }

  if (sheet.kind === 'edit-track') {
    const t = sheet.track || {};
    return `
      <form class="stack" data-act="edit-track-save" data-id="${esc(t.id)}">
        <label class="field"><span>Link o ID YouTube</span>
          <input name="link" value="${esc(t.id ? 'https://youtu.be/' + t.id : '')}" placeholder="Link o ID video" autocomplete="off" inputmode="url">
        </label>
        <label class="field"><span>Titolo</span>
          <input name="title" value="${esc(t.title || '')}" placeholder="Titolo" required autocomplete="off" maxlength="120">
        </label>
        <label class="field"><span>Artista</span>
          <input name="artist" value="${esc(t.artist || '')}" placeholder="Artista" autocomplete="off" maxlength="120">
        </label>
        <p class="muted tiny">Se cambi il link, il brano prende il nuovo video. Titolo e artista valgono per tutte le playlist, i preferiti e PandaDrive.</p>
        <button class="btn primary block" type="submit">${ic('check')} Salva brano</button>
      </form>`;
  }

  if (sheet.kind === 'confirm-history') {
    return `
      <p class="muted">Svuotare la cronologia degli ascolti in auto? I brani restano nelle playlist.</p>
      <div class="row">
        <button class="btn ghost block" data-act="sheet-close">Annulla</button>
        <button class="btn danger block" data-act="hist-clear-confirm">${ic('trash')} Svuota</button>
      </div>`;
  }

  if (sheet.kind === 'confirm-delete') {
    const pl = store.data.playlists[sheet.playlistId];
    return `
      <p class="muted">Eliminare <b>${esc(pl?.name || 'questa playlist')}</b>? Sparisce anche da PandaDrive.</p>
      <div class="row">
        <button class="btn ghost block" data-act="sheet-close">Annulla</button>
        <button class="btn danger block" data-act="del-playlist-confirm" data-id="${esc(sheet.playlistId)}">${ic('trash')} Elimina</button>
      </div>`;
  }

  if (sheet.kind === 'radio') {
    const r = sheet.station || {};
    const isPhone = sheet.station && sheet.station.source === 'phone';
    return `
      <form class="stack" data-act="radio-save">
        <label class="field"><span>Nome</span>
          <input name="name" value="${esc(r.name || '')}" placeholder="Es. Radio Relax" required autocomplete="off" maxlength="60">
        </label>
        <label class="field"><span>Indirizzo stream</span>
          <input name="url" value="${esc(r.url || '')}" placeholder="https://…/stream.mp3" required inputmode="url" autocomplete="off">
        </label>
        <label class="field"><span>Logo (facoltativo)</span>
          <input name="logo" value="${esc(r.logo || '')}" placeholder="https://…/logo.png" inputmode="url" autocomplete="off">
        </label>
        <label class="field"><span>Categoria (facoltativa)</span>
          <input name="cat" value="${esc(r.cat || '')}" placeholder="Es. Rock, News" autocomplete="off" maxlength="40">
        </label>
        <button class="btn primary block" type="submit">${ic('check')} Salva radio</button>
        ${isPhone ? `<button class="btn danger block" type="button" data-act="del-radio" data-id="${esc(r.id)}">${ic('trash')} Elimina radio</button>` : ''}
      </form>`;
  }

  return '';
}

function renderSheet() {
  const host = el('#sheet');
  if (!host) return;

  if (!sheet) {
    host.classList.remove('open');
    host.setAttribute('aria-hidden', 'true');
    host.innerHTML = '';
    document.body.classList.remove('sheet-open');
    return;
  }

  const titles = { 'new-playlist': 'Nuova playlist', 'add-to': 'Aggiungi a…', 'edit-track': 'Modifica brano', 'confirm-delete': 'Eliminare la playlist?', 'confirm-history': 'Svuotare la cronologia?', 'radio': sheet.station ? 'Modifica radio' : 'Nuova radio' };
  host.classList.add('open');
  host.setAttribute('aria-hidden', 'false');
  document.body.classList.add('sheet-open');
  host.innerHTML = `
    <div class="sheet-backdrop" data-act="sheet-close"></div>
    <div class="sheet-panel" role="dialog" aria-modal="true" aria-label="${esc(titles[sheet.kind] || '')}">
      <div class="grab"></div>
      <div class="sheet-head">
        <h2>${esc(titles[sheet.kind] || '')}</h2>
        <button class="icon" data-act="sheet-close" aria-label="Chiudi">${ic('x')}</button>
      </div>
      <div class="sheet-body">${sheetBody()}</div>
    </div>`;

  if (sheet.kind === 'new-playlist') {
    const input = host.querySelector('input[name="name"]');
    if (input) setTimeout(() => input.focus(), 60);
  }
}

const openSheet = next => { sheet = next; renderSheet(); };
const closeSheet = () => { sheet = null; renderSheet(); };

/* ---------------- render ---------------- */

function isEditing() {
  const a = document.activeElement;
  return !!a && !!a.closest && !!a.closest('#view') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
}

function alertView(text, riprova) {
  return `<div class="alert">${esc(text)}${riprova ? ' <button class="btn ghost sm" data-act="riprova">Riprova</button>' : ''}</div>`;
}

/* Titoli e artisti più lunghi della riga: il testo scorre piano avanti e
   indietro, così si legge tutto. Vale per ogni elenco: playlist, ricerca,
   preferiti, cronologia e radio. */
const mqPhase = new Map();   // testo -> millisecondi già scorsi nell'animazione

/* Salva il punto raggiunto da ogni testo che sta scorrendo. Si chiama prima di
   ridisegnare la pagina: la nuova riga riparte da lì, non da capo. */
function mqSaveLive(root) {
  if (!root) return;
  root.querySelectorAll('.tile .grow .mq').forEach(b => {
    const span = b.firstElementChild;
    if (!span || typeof span.getAnimations !== 'function') return;
    const a = span.getAnimations()[0];
    if (!a || typeof a.currentTime !== 'number') return;
    // il ritardo negativo (--delay) sposta già avanti l'animazione: si conta
    const delay = parseFloat(getComputedStyle(span).animationDelay) * 1000 || 0;
    mqPhase.set(span.textContent, Math.max(0, a.currentTime - delay));
  });
  if (mqPhase.size > 400) mqPhase.clear();
}

function fitLines(root) {
  if (!root) return;
  mqSaveLive(root);
  root.querySelectorAll('.tile .grow b, .tile .grow .meta').forEach(b => {
    let span = b.firstElementChild;
    if (!span || !span.classList.contains('mq-t')) {
      span = document.createElement('span');
      span.className = 'mq-t';
      span.textContent = b.textContent;
      b.textContent = '';
      b.appendChild(span);
    }
    b.classList.remove('mq');
    b.style.removeProperty('--mq-x');
    span.style.removeProperty('animation-delay');
    const over = Math.ceil(span.getBoundingClientRect().width) - b.clientWidth;
    if (over <= 4) return;
    b.style.setProperty('--mq-x', (-over) + 'px');
    // circa 28 px al secondo: la corsa dura quanto serve, tra 6 e 20 secondi
    const dur = Math.max(6, Math.min(20, (b.clientWidth + over) / 28)).toFixed(1);
    b.style.setProperty('--mq-dur', dur + 's');
    b.classList.add('mq');
    const was = mqPhase.get(span.textContent);
    if (was) {
      // un giro completo (avanti e indietro) dura il doppio della corsa
      const cycle = 2 * parseFloat(dur) * 1000;
      span.style.animationDelay = '-' + Math.round(was % cycle) + 'ms';
    }
  });
}

let fitTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => fitLines(el('#view')), 200);
});

function render(force) {
  if (!force && isEditing()) { dirty = true; return; }
  dirty = false;

  const badge = el('#modeBadge');
  if (badge) {
    badge.textContent = store.mode === 'cloud' ? 'cloud' : 'demo';
    badge.dataset.mode = store.mode;
  }

  const tabs = el('#tabs');
  const view = el('#view');
  if (!tabs || !view) return;

  if (!store.ready) {
    tabs.hidden = true;
    view.innerHTML = (store.error ? alertView(store.error) : '') + loadingView();
    return;
  }

  if (store.needsLogin) {
    tabs.hidden = true;
    view.innerHTML = (store.error ? alertView(store.error) : '') + loginView();
    return;
  }

  tabs.hidden = false;
  const activeTab = openPlaylist ? 'playlists' : tab;
  tabs.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === activeTab));

  let html = '';
  if (store.error) html += alertView(store.error, store.ultimaFallita);
  if (openPlaylist) html += playlistView();
  else if (tab === 'playlists') html += playlistsView();
  else if (tab === 'search') html += searchView();
  else if (tab === 'favs') html += favsView();
  else if (tab === 'radio') html += radioView();
  else html += autoView();
  mqSaveLive(view);   // i testi che scorrono riprendono dal punto in cui sono
  view.innerHTML = html;
  fitLines(view);
  segnaAscolto();

  /* Il foglio «Aggiungi a…» resta aggiornato se le playlist arrivano dal cloud. */
  if (sheet && sheet.kind === 'add-to') renderSheet();
}

async function runSearch(query, force = false) {
  const q = String(query || '').trim();
  search.q = q;
  if (q.length < 2) { toast('Scrivi almeno 2 lettere'); return; }

  search.loading = true;
  search.error = '';
  search.next = '';
  render(true);
  try {
    const out = await searchSongs(q, { force, includeLong: search.includeLong });
    search.results = out.results;
    search.next = out.nextPageToken || '';
    search.fromCache = !!out.fromCache;
    search.cachedAt = out.savedAt || 0;
    if (!out.results.length) toast(out.fromCache ? 'Nessun risultato (ricerca salvata: 0 quota)' : 'Nessun risultato');
    else if (out.fromCache) toast('Risultati dalla cache: nessuna quota usata');
    else if (force) toast(`${out.results.length} risultati aggiornati da YouTube`);
  } catch (err) {
    search.error = err && err.message ? err.message : 'Ricerca non riuscita';
    search.results = [];
    search.fromCache = false;
    search.cachedAt = 0;
  } finally {
    search.loading = false;
    render(true);
  }
}

/* «Mostra altri 20»: chiede a YouTube la pagina dopo e la aggiunge ai risultati
   già visti. Le canzoni nuove sono altre, non le stesse di prima. */
async function moreResults() {
  const q = search.q;
  if (!q || search.loading) return;
  if (!search.next) { toast('YouTube non ha altri risultati per questa ricerca'); return; }

  search.loading = true;
  search.error = '';
  render(true);
  try {
    const out = await searchSongs(q, { includeLong: search.includeLong, pageToken: search.next });
    const visti = new Set(search.results.map(r => String(r.id)));
    const nuovi = out.results.filter(r => !visti.has(String(r.id)));
    search.next = out.nextPageToken || '';
    search.results = search.results.concat(nuovi);
    search.fromCache = false;
    search.cachedAt = 0;
    toast(nuovi.length ? `Altri ${nuovi.length} risultati` : 'Nessun risultato nuovo');
  } catch (err) {
    search.error = err && err.message ? err.message : 'Ricerca non riuscita';
  } finally {
    search.loading = false;
    render(true);
  }
}

let toastTimer = 0;
/* Un salvataggio non riuscito non deve mai sembrare riuscito: qui il messaggio
   diventa l'errore vero. Gli altri messaggi restano come sono. */
function toastSalvato(msg, ok) {
  toast(ok ? msg : (store.error || 'Modifica non salvata'));
}

function toast(msg) {
  const t = el('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2200);
}

/* ---------------- ascolto dei brani ---------------- */

/* Il doppio tocco su una riga manda al player l'elenco intero da cui è partita,
   così «avanti» continua nella stessa coda: playlist, ricerca, preferiti o
   cronologia. Un tocco solo mostra come si fa. */
let tocco = { id: '', quando: 0 };

function codaDi(riga) {
  const lista = riga.closest('.list');
  const fonte = (lista && lista.dataset.queue) || '';

  if (fonte === 'search') return { brani: search.results.map(asTrack), nome: 'Ricerca' };
  if (fonte === 'favs') return { brani: (store.data.favorites || []).map(trackOf).map(asTrack), nome: 'Preferiti' };
  if (fonte === 'history') return { brani: (store.data.history || []).map(trackOf).map(asTrack), nome: 'Cronologia' };

  if (fonte.startsWith('playlist:')) {
    const id = fonte.slice('playlist:'.length);
    const pl = store.data.playlists[id];
    if (pl && !pl.deletedAt) return { brani: (pl.trk || []).map(trackOf).map(asTrack), nome: pl.name || 'Playlist' };
  }

  return { brani: [asTrack(trackOf(riga.dataset.trk))], nome: '' };
}

function toccoBrano(riga) {
  const id = riga.dataset.trk || '';
  if (!id) return;
  const adesso = Date.now();
  const doppio = tocco.id === id && adesso - tocco.quando < 420;
  tocco = { id: doppio ? '' : id, quando: adesso };

  if (!doppio) {
    toast('Tocca di nuovo per ascoltare');
    return;
  }

  const { brani, nome } = codaDi(riga);
  const indice = brani.findIndex(t => String(t.id) === String(id));
  radioPlayer.stop();   // una barra sola: la radio si chiude
  player.play(brani, Math.max(0, indice), { label: nome });
}

/* Radio: un tocco non fa niente, il doppio tocco accende la diretta. */
let toccoRadio = { id: '', quando: 0 };

function doppioToccoRadio(riga) {
  const id = riga.dataset.radio || '';
  if (!id) return;
  const adesso = Date.now();
  const doppio = toccoRadio.id === id && adesso - toccoRadio.quando < 420;
  toccoRadio = { id: doppio ? '' : id, quando: adesso };
  if (!doppio) return;
  const scelta = radioList().find(r => sameId(r.id, id));
  if (scelta) radioPlayer.play(scelta);
}

/* Segna la riga che sta suonando, senza ridisegnare la pagina. */
function segnaAscolto() {
  const view = el('#view');
  if (!view) return;
  const id = player.current();
  view.querySelectorAll('.tile[data-trk]').forEach(li => {
    li.classList.toggle('is-playing', !!id && li.dataset.trk === id);
  });
}

/* ---------------- azioni ---------------- */

document.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    tab = tabBtn.dataset.tab;
    openPlaylist = null;
    ordine = false;
    render(true);
    return;
  }

  const rigaRadio = e.target.closest('.tile[data-radio]');
  if (rigaRadio && !e.target.closest('button')) {
    doppioToccoRadio(rigaRadio);
    return;
  }

  const riga = e.target.closest('.tile[data-trk]');
  if (riga && !e.target.closest('button')) {
    if (ordine && openPlaylist) return;   // stai riordinando: il tocco non fa partire la musica
    toccoBrano(riga);
    return;
  }

  const node = e.target.closest('[data-act]');
  if (!node) return;
  // il click su un submit dentro un form lo gestisce il listener "submit"
  if (node.tagName === 'BUTTON' && node.type === 'submit' && node.closest('form')) return;

  const act = node.dataset.act;

  switch (act) {
    case 'sheet-close':
      closeSheet();
      return;

    case 'new-playlist':
      openSheet({ kind: 'new-playlist' });
      return;

    case 'sheet-new':
      openSheet({ kind: 'new-playlist', track: sheet?.track || null });
      return;

    case 'open':
      openPlaylist = node.dataset.id;
      ordine = false;
      render(true);
      return;

    case 'back':
      openPlaylist = null;
      ordine = false;
      tab = 'playlists';
      render(true);
      return;

    case 'reorder':
      ordine = !ordine;
      render(true);
      return;

    case 'go-search':
      tab = 'search';
      openPlaylist = null;
      render(true);
      return;

    case 'demo':
      closeSheet();
      store.startDemo();
      return;

    case 'signout':
      closeSheet();
      await store.signOut();
      return;
  }

  if (act === 'fav-pane') {
    favPane = node.dataset.value === 'history' ? 'history' : 'favs';
    render(true);
    return;
  }

  if (act === 'hist-add-to') {
    openSheet({ kind: 'add-to', track: asTrack(trackOf(node.dataset.id)) });
    return;
  }

  if (act === 'hist-to-playlist') {
    const tracks = (store.data.history || []).map(trackOf).map(asTrack);
    if (!tracks.length) return;
    const now = new Date();
    const name = `Cronologia ${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}`;
    openSheet({ kind: 'new-playlist', tracks, name });
    return;
  }

  if (act === 'hist-clear') {
    openSheet({ kind: 'confirm-history' });
    return;
  }

  if (act === 'hist-clear-confirm') {
    closeSheet();
    const ok = await store.save(d => { d.history = []; });
    render(true);
    toastSalvato('Cronologia svuotata', ok);
    return;
  }

  if (act === 'hist-fav') {
    const prima = isFav(node.dataset.id);
    const ok = await toggleFav(node.dataset.id, trackOf(node.dataset.id));
    render(true);
    toastSalvato(prima ? 'Tolto dai preferiti' : 'Aggiunto ai preferiti', ok);
    return;
  }

  if (act === 'play-playlist') {
    const pl = store.data.playlists[node.dataset.id];
    if (!pl || pl.deletedAt) return;
    const brani = (pl.trk || []).map(trackOf).map(asTrack);
    if (!brani.length) { toast('Playlist vuota'); return; }
    radioPlayer.stop();   // una barra sola: la radio si chiude
    player.play(brani, 0, { label: pl.name || 'Playlist' });
    return;
  }

  if (act === 'pl-add-to') {
    openSheet({ kind: 'add-to', track: asTrack(trackOf(node.dataset.id)) });
    return;
  }

  /* --- azioni che scrivono --- */

  if (act === 'sheet-fav' && sheet?.track) {
    const t = sheet.track;
    const wasFav = isFav(t.id);
    const ok = await toggleFav(t.id, t);
    closeSheet();
    render(true);
    toastSalvato(wasFav ? 'Tolto dai preferiti' : 'Aggiunto ai preferiti', ok);
    return;
  }

  if (act === 'sheet-add' && sheet?.track) {
    const track = sheet.track;
    const res = await addTrackTo(node.dataset.id, track);
    closeSheet();
    render(true);
    if (res === 'added') toast('Aggiunto alla playlist');
    else if (res === 'exists') toast('Era già in quella playlist');
    else if (res === 'error') toastSalvato('', false);
    else toast('Playlist non disponibile');
    return;
  }

  if (act === 'search-add') {
    const r = search.results.find(x => x.id === node.dataset.id);
    if (!r) return;
    openSheet({ kind: 'add-to', track: r });
    return;
  }

  if (act === 'fav-add-to') {
    openSheet({ kind: 'add-to', track: asTrack(trackOf(node.dataset.id)) });
    return;
  }

  if (act === 'search-fav') {
    await toggleFav(node.dataset.id, search.results.find(x => x.id === node.dataset.id));
    render(true);
    return;
  }

  if (act === 'pl-fav') {
    await toggleFav(node.dataset.id, trackOf(node.dataset.id));
    render(true);
    return;
  }

  if (act === 'del-fav') {
    const id = node.dataset.id;
    await store.save(d => { d.favorites = (d.favorites || []).filter(x => x !== id); });
    render(true);
    return;
  }

  if (act === 'hist-del') {
    const id = node.dataset.id;
    await store.save(d => { d.history = (d.history || []).filter(x => x !== id); });
    render(true);
    return;
  }

  if ((act === 'up' || act === 'down') && openPlaylist) {
    const idx = Number(node.dataset.idx);
    const to = act === 'up' ? idx - 1 : idx + 1;
    await store.save(d => {
      const pl = d.playlists[openPlaylist];
      if (!pl) return;
      const arr = pl.trk || [];
      if (idx < 0 || to < 0 || idx >= arr.length || to >= arr.length) return;
      const tmp = arr[idx];
      arr[idx] = arr[to];
      arr[to] = tmp;
    });
    render(true);
    return;
  }

  if (act === 'del-track' && openPlaylist) {
    const id = node.dataset.id;
    await store.save(d => {
      const pl = d.playlists[openPlaylist];
      if (!pl) return;
      pl.trk = (pl.trk || []).filter(x => x !== id);
    });
    render(true);
    return;
  }

  if (act === 'dup' && openPlaylist) {
    const src = store.data.playlists[openPlaylist];
    if (!src) return;
    const id = newId('pl');
    const ok = await store.save(d => {
      d.playlists[id] = {
        name: (src.name || 'Playlist') + ' (copia)',
        trk: [...(src.trk || [])],
        createdAt: Date.now()
      };
    });
    if (ok) openPlaylist = id;   // una copia non salvata non si apre
    render(true);
    toastSalvato('Playlist duplicata', ok);
    return;
  }

  if (act === 'del-playlist' && openPlaylist) {
    openSheet({ kind: 'confirm-delete', playlistId: openPlaylist });
    return;
  }

  if (act === 'del-playlist-confirm') {
    const id = node.dataset.id;
    closeSheet();
    const ok = await store.save(d => {
      const pl = d.playlists[id];
      if (!pl) return;
      pl.deletedAt = Date.now();
    });
    if (ok && openPlaylist === id) openPlaylist = null;
    render(true);
    toastSalvato('Playlist eliminata', ok);
    return;
  }

  if (act === 'new-radio') {
    openSheet({ kind: 'radio', station: null });
    return;
  }

  if (act === 'radio-fav') {
    const id = node.dataset.id;
    const was = isRadioFav(id);
    const ok = await toggleRadioFav(id);
    render(true);
    toastSalvato(was ? 'Tolta dalle radio preferite' : 'Aggiunta alle radio preferite', ok);
    return;
  }

  if (act === 'radio-fav-filter') {
    radioFavOnly = !radioFavOnly;
    render(true);
    return;
  }

  if (act === 'edit-radio') {
    const radio = radioList().find(r => sameId(r.id, node.dataset.id));
    if (!radio) return;
    openSheet({ kind: 'radio', station: radio });
    return;
  }

  if (act === 'edit-track') {
    const id = node.dataset.id;
    if (!id) return;
    openSheet({ kind: 'edit-track', track: asTrack(trackOf(id)) });
    return;
  }

  if (act === 'del-radio') {
    const id = node.dataset.id;
    closeSheet();
    const ok = await store.save(d => {
      d.stations = (d.stations || []).filter(s => !sameId(s.id, id));
      d.radioFavs = (d.radioFavs || []).filter(x => !sameId(x, id) && !sameId(x, 'pc-' + id));
    });
    render(true);
    toastSalvato('Radio eliminata', ok);
    return;
  }

  if (act === 'search-more') {
    await moreResults();
    return;
  }

  if (act === 'search-long') {
    search.includeLong = !search.includeLong;
    if (search.q.length >= 2) await runSearch(search.q);
    else render(true);
    return;
  }

  if (act === 'riprova') {
    const ok = await store.riprova();
    render(true);
    toast(ok ? 'Modifica salvata' : 'Ancora non salvata');
    return;
  }

  if (act === 'clear-cache') {
    clearCache();
    toast('Cache ricerche svuotata');
    render(true);
    return;
  }

  if (act === 'toggle-yt-log') {
    logOpen = !logOpen;
    render(true);
    return;
  }

  if (act === 'toggle-veglia') {
    await veglia.toggle();
    render(true);
    if (!veglia.attivo) toast('Schermo normale');
    else if (veglia.errore) toast('Il browser ha rifiutato lo schermo acceso');
    else toast('Schermo sempre acceso');
    return;
  }

});

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-act]');
  if (!form) return;
  e.preventDefault();
  const act = form.dataset.act;
  const fd = new FormData(form);

  if (act === 'sheet-create') {
    const name = String(fd.get('name') || '').trim();
    if (!name) return;
    const { id, ok } = await createPlaylist(name);
    const pending = sheet?.track ? [sheet.track] : (Array.isArray(sheet?.tracks) ? sheet.tracks : []);
    closeSheet();
    tab = openPlaylist ? tab : 'playlists';
    if (!ok) { render(true); toastSalvato('', false); return; }
    let added = 0;
    let falliti = 0;
    for (const t of pending) {
      const res = await addTrackTo(id, t);
      if (res === 'added') added++;
      else if (res === 'error') falliti++;
    }
    render(true);
    const fatto = !pending.length ? `Playlist «${name}» creata`
      : pending.length === 1 ? (added ? `Creata «${name}» con il brano` : `Creata «${name}»`)
        : `Creata «${name}» con ${added} brani`;
    toastSalvato(fatto, falliti === 0);
    return;
  }

  if (act === 'login') {
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await store.signIn(email, password);
      render(true);   // il campo password ha ancora il fuoco: forza il cambio vista
    } catch (err) {
      const code = err?.code || '';
      const msg = code.includes('invalid-credential') || code.includes('wrong-password')
        ? 'Email o password non validi'
        : code.includes('user-not-found') ? 'Utente inesistente su Firebase'
          : code.includes('network') ? 'Rete non disponibile'
            : (err.message || 'Accesso non riuscito');
      toast(msg);
      store.error = msg;
      render(true);
    } finally {
      if (btn) btn.disabled = false;
    }
    return;
  }

  if (act === 'add-track' && openPlaylist) {
    const id = parseYouTubeId(fd.get('link'));
    if (!id) { toast('Link o ID YouTube non valido'); return; }
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    let title = String(fd.get('title') || '').trim();
    let artist = String(fd.get('artist') || '').trim();
    try {
      // Titolo e artista dal link: oEmbed non usa la chiave e non consuma quota.
      // Ogni campo vuoto si riempie, anche se l'altro è scritto a mano.
      if (!title || !artist) {
        const trovato = (await titleFromLink(id)) || (await fillTitles([id]))[id] || null;
        if (trovato) {
          if (!title) title = String(trovato.title || '').trim();
          if (!artist) artist = String(trovato.artist || '').trim();
        }
      }
      if (!title) title = id;   // ripiego: il codice del video
      const res = await addTrackTo(openPlaylist, { id, title, artist, thumb: thumbFor(id) });
      if (res === 'error') { render(true); toastSalvato('', false); return; }
      if (res !== 'added') { toast(res === 'exists' ? 'Era già in questa playlist' : 'Playlist non disponibile'); return; }
      form.reset();
      render(true);
      toast(title === id ? 'Brano aggiunto · titolo non trovato' : 'Brano aggiunto');
    } finally {
      if (btn) btn.disabled = false;
    }
    return;
  }

  if (act === 'edit-track-save') {
    const oldId = String(form.dataset.id || '');
    if (!oldId) return;
    const link = String(fd.get('link') || '').trim();
    // Senza link resta l'id di prima; con un link nuovo cambia il video.
    const id = link ? parseYouTubeId(link) : oldId;
    if (!id) { toast('Link o ID YouTube non valido'); return; }
    const title = String(fd.get('title') || '').trim() || id;
    const artist = String(fd.get('artist') || '').trim();
    closeSheet();
    const ok = await store.save(d => {
      d.tracks = d.tracks || {};
      const prev = d.tracks[oldId] || {};
      // Lo stesso brano vive in un solo posto (d.tracks): qui cambia per tutte le liste.
      if (id !== oldId) delete d.tracks[oldId];
      d.tracks[id] = {
        title,
        artist,
        dur: Number(prev.dur) || 0,
        thumb: id === oldId ? (prev.thumb || thumbFor(id)) : thumbFor(id)
      };
      if (id !== oldId) {
        const scambia = lista => {
          const out = [];
          for (const x of Array.isArray(lista) ? lista : []) {
            const y = x === oldId ? id : x;
            if (!out.includes(y)) out.push(y);
          }
          return out;
        };
        Object.values(d.playlists || {}).forEach(p => {
          if (p && Array.isArray(p.trk)) p.trk = scambia(p.trk);
        });
        d.favorites = scambia(d.favorites);
        d.history = scambia(d.history);
        /* Il vecchio id non deve tornare da un apparecchio che non ha ancora
           sincronizzato: resta scritto qui che è diventato il nuovo id. */
        d.moved = d.moved || {};
        for (const [vecchio, nuovo] of Object.entries(d.moved)) {
          if (nuovo === oldId) d.moved[vecchio] = id;
        }
        d.moved[oldId] = id;
        const chiavi = Object.keys(d.moved);
        for (const k of chiavi.slice(0, Math.max(0, chiavi.length - 200))) delete d.moved[k];
      }
    });
    render(true);
    toastSalvato(id === oldId ? 'Brano aggiornato' : 'Brano aggiornato con il nuovo link', ok);
    return;
  }

  if (act === 'radio-save') {
    const id = sheet?.station?.id || newId('st');
    const name = String(fd.get('name') || '').trim();
    const url = String(fd.get('url') || '').trim();
    if (!name || !url) return;
    const item = {
      id: String(id),
      name,
      url,
      logo: String(fd.get('logo') || '').trim(),
      cat: String(fd.get('cat') || '').trim()
    };
    closeSheet();
    const ok = await store.save(d => {
      d.stations = d.stations || [];
      const at = d.stations.findIndex(s => sameId(s.id, item.id));
      if (at >= 0) d.stations[at] = { ...d.stations[at], ...item };
      else d.stations.push(item);
    });
    render(true);
    toastSalvato('Radio salvata', ok);
    return;
  }

  if (act === 'search-form') {
    await runSearch(String(fd.get('q') || '').trim());
    return;
  }

  if (act === 'radio-form') {
    radioQuery = String(fd.get('q') || '').trim();
    render(true);
    return;
  }
});

document.addEventListener('change', async (e) => {
  const node = e.target.closest('[data-act]');
  if (!node || !/^(SELECT|INPUT)$/.test(node.tagName)) return;
  if (node.type === 'range') return;
  const act = node.dataset.act;

  if (act === 'rename' && openPlaylist) {
    const name = String(node.value || '').trim() || 'Senza nome';
    await store.save(d => { if (d.playlists[openPlaylist]) d.playlists[openPlaylist].name = name; });
    return;
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheet) closeSheet();
});

/* se un render è stato rimandato perché stavi scrivendo, applicalo ora */
document.addEventListener('focusout', (e) => {
  if (!e.target.closest || !e.target.closest('#view')) return;
  setTimeout(() => { if (dirty && !isEditing()) render(true); }, 0);
});

document.addEventListener('pandaplayer', () => segnaAscolto());

/* Avvio automatico del brano. Non tocchiamo il motore del player: quando arriva
   un brano nuovo e il tasto mostra «Riproduci», premiamo noi quel tasto. */
let ultimoTitolo = '';
let ultimoIdAuto = '';
let ultimaPressione = 0;

/* iOS non dà suono a un avvio fatto dal codice: il clic partirebbe muto e
   lascerebbe il tasto fuori fase. Lì serve un tocco vero, e basta quello. */
const IOS_AUDIO = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function premiPlaySeFermo() {
  if (IOS_AUDIO) return;
  const b = document.getElementById('plPlay');
  if (!b || b.disabled) return;
  if (b.getAttribute('aria-label') !== 'Riproduci') return;
  const adesso = Date.now();
  if (adesso - ultimaPressione < 400) return;
  ultimaPressione = adesso;
  b.click();
}

document.addEventListener('pandaplayer', e => {
  const id = String((e.detail || {}).id || '');
  if (!id || id === ultimoIdAuto) return;
  ultimoIdAuto = id;
  setTimeout(premiPlaySeFermo, 0);
});

const titoloPlayer = document.getElementById('plTitle');
if (titoloPlayer) {
  ultimoTitolo = titoloPlayer.textContent;
  new MutationObserver(() => {
    if (titoloPlayer.textContent === ultimoTitolo) return;
    ultimoTitolo = titoloPlayer.textContent;
    setTimeout(premiPlaySeFermo, 60);
  }).observe(titoloPlayer, { childList: true, characterData: true, subtree: true });
}
document.addEventListener('pandaavviso', e => toast(String(e.detail || '')));
player.init();
radioPlayer.init();
veglia.init();

store.onChange(() => { render(); repairTitles(); });
render(true);
store.init();
