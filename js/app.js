import { store, newId, parseYouTubeId, thumbFor } from './store.js?v=4';
import { firebaseConfig } from './firebase-config.js?v=3';
import { searchSongs, hasKey, cacheStats, clearCache } from './youtube.js?v=3';
import { searchCity } from './weather.js?v=3';

const el = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (name, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const fmtDate = ts => (ts ? new Date(ts).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'mai');
const fmtDur = s => {
  s = Math.max(0, Math.round(Number(s) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

/* ---------------- stato ---------------- */

let tab = 'playlists';
let openPlaylist = null;
let dirty = false;
let volTimer = 0;
let sheet = null;
let search = { q: '', loading: false, results: [], error: '', fromCache: false, cachedAt: 0 };
let favPane = 'favs';   // 'favs' | 'history'
let geo = { q: '', loading: false, results: [], error: '' };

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

async function addTrackTo(playlistId, rawTrack) {
  const pl = store.data.playlists[playlistId];
  if (!pl || pl.deletedAt) return 'missing';
  const t = asTrack(rawTrack);
  if ((pl.trk || []).includes(t.id)) return 'exists';
  await store.save(d => {
    const target = d.playlists[playlistId];
    if (!target || target.deletedAt) return;
    target.trk = target.trk || [];
    if (target.trk.includes(t.id)) return;
    target.trk.push(t.id);
    d.tracks[t.id] = { title: t.title, artist: t.artist, dur: t.dur, thumb: t.thumb };
  });
  return 'added';
}

async function createPlaylist(name) {
  const id = newId('pl');
  await store.save(d => {
    d.playlists[id] = { name: name || 'Nuova playlist', trk: [], createdAt: Date.now() };
  });
  return id;
}

/* ---------------- viste ---------------- */

function loadingView() {
  return `<section class="card"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></section>`;
}

function loginView() {
  return `
  <section class="card">
    <h2>Accedi a PandaComandi</h2>
    <p class="muted">Usa lo stesso account Firebase che userà PandaDrive in auto: le playlist viaggiano tra telefono e cruscotto.</p>
    <form class="stack" data-act="login">
      <label class="field"><span>Email</span><input name="email" type="email" autocomplete="username" required placeholder="nome@esempio.it"></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required placeholder="••••••••"></label>
      <button class="btn primary block" type="submit">Accedi</button>
    </form>
    <button class="btn ghost block" data-act="demo">Continua in demo (senza Firebase)</button>
    <p class="muted" style="margin:12px 0 0;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all">Progetto Firebase: ${firebaseConfig.projectId ? esc(firebaseConfig.projectId) : 'non configurato'}</p>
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
            ${ic('chevron', 'chev')}
          </li>`;
        }).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('playlist')}
           <b>Nessuna playlist</b>
           <span>Crea la prima playlist e riempila dalla ricerca YouTube.</span>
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
  const isBoot = store.data.settings.bootPlaylistId === openPlaylist;

  return `
  <section class="card">
    <div class="bar">
      <button class="btn ghost sm" data-act="back">${ic('chevron', 'flip')} Playlist</button>
      <div class="bar-actions">
        <button class="icon ${isBoot ? 'is-fav' : ''}" data-act="boot-set" aria-label="Usa all'avvio" title="Usa all'avvio">${ic('power')}</button>
        <button class="icon" data-act="dup" aria-label="Duplica playlist">${ic('copy')}</button>
        <button class="icon danger" data-act="del-playlist" aria-label="Elimina playlist">${ic('trash')}</button>
      </div>
    </div>

    <input class="title-input" data-act="rename" value="${esc(pl.name || '')}" placeholder="Nome playlist" aria-label="Nome playlist">

    <div class="meta-row">
      <span>${tracks.length} ${tracks.length === 1 ? 'brano' : 'brani'}</span>
      ${dur ? `<span>·</span><span>${fmtDur(dur)}</span>` : ''}
      ${isBoot ? '<span class="pill">all\'avvio</span>' : ''}
    </div>

    <button class="btn ghost block" data-act="go-search">${ic('search')} Cerca brani da aggiungere</button>
  </section>

  <section class="card">
    <div class="card-head"><h2>Brani</h2><span class="chip">${tracks.length}</span></div>
    ${tracks.length ? `
      <ul class="list">
        ${tracks.map((t, i) => {
          const isFav = store.data.favorites.includes(t.id);
          return `
          <li class="tile">
            <img class="thumb" src="${esc(t.thumb || thumbFor(t.id))}" alt="" loading="lazy" width="42" height="42">
            <div class="grow">
              <b>${esc(t.title || t.id)}</b>
              <span class="meta">${esc(t.artist || '')}${t.dur ? (t.artist ? ' · ' : '') + fmtDur(t.dur) : ''}</span>
            </div>
            <button class="icon xs ${isFav ? 'is-fav' : ''}" data-act="pl-fav" data-id="${esc(t.id)}" aria-label="${isFav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}">${ic('heart')}</button>
            <button class="icon xs" data-act="up" data-idx="${i}" aria-label="Sposta su" ${i === 0 ? 'disabled' : ''}>${ic('up')}</button>
            <button class="icon xs" data-act="down" data-idx="${i}" aria-label="Sposta giù" ${i === tracks.length - 1 ? 'disabled' : ''}>${ic('down')}</button>
            <button class="icon xs" data-act="del-track" data-id="${esc(t.id)}" aria-label="Rimuovi brano">${ic('x')}</button>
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
      <input name="title" placeholder="Titolo" autocomplete="off" required>
      <input name="artist" placeholder="Artista" autocomplete="off">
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
    <p class="muted">Solo video riproducibili in embed, così partono anche in auto. Tocca ${ic('plus')} per scegliere la playlist.</p>
    <p class="muted">Le ricerche restano salvate 24 ore: ripetere la stessa ricerca non consuma quota.</p>
  </section>

  <section class="card">
    <div class="card-head">
      <h2>Risultati</h2>
      <div class="row">
        ${search.fromCache ? `<span class="chip ghost">${ic('clock')} cache</span>` : ''}
        ${search.results.length && !search.loading ? `<button class="icon xs" data-act="search-refresh" aria-label="Ripeti la ricerca su YouTube" title="Ripeti su YouTube (consuma quota)">${ic('refresh')}</button>` : ''}
        <span class="chip">${search.results.length}</span>
      </div>
    </div>
    ${search.fromCache ? `<p class="muted">Risultati salvati ${fmtDate(search.cachedAt)} · 0 quota usata. ${ic('refresh')} ripete la ricerca su YouTube.</p>` : ''}
    ${search.results.length ? `
      <ul class="list">
        ${search.results.map(r => {
          const isFav = store.data.favorites.includes(r.id);
          return `
          <li class="tile">
            <img class="thumb" src="${esc(r.thumb)}" alt="" loading="lazy" width="42" height="42">
            <div class="grow">
              <b>${esc(r.title)}</b>
              <span class="meta">${esc(r.artist || '')}${r.dur ? (r.artist ? ' · ' : '') + fmtDur(r.dur) : ''}</span>
            </div>
            <button class="icon xs ${isFav ? 'is-fav' : ''}" data-act="search-fav" data-id="${esc(r.id)}" aria-label="${isFav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}">${ic('heart')}</button>
            <button class="icon" data-act="search-add" data-id="${esc(r.id)}" aria-label="Aggiungi a una playlist">${ic('plus')}</button>
          </li>`;
        }).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('search')}
           <b>${search.q ? 'Nessun risultato' : 'Cerca un brano'}</b>
           <span>${search.q ? 'Prova con un altro titolo o artista.' : 'Scrivi il titolo: i brani trovati li aggiungi alla playlist che vuoi.'}</span>
         </div>`}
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
      <ul class="list">
        ${hist.map(t => `
          <li class="tile">
            <img class="thumb" src="${esc(t.thumb || thumbFor(t.id))}" alt="" loading="lazy" width="42" height="42">
            <div class="grow">
              <b>${esc(t.title || t.id)}</b>
              <span class="meta">${esc(t.artist || '')}${t.dur ? (t.artist ? ' · ' : '') + fmtDur(t.dur) : ''}</span>
            </div>
            <button class="icon xs" data-act="hist-add-to" data-id="${esc(t.id)}" aria-label="Aggiungi a una playlist">${ic('plus')}</button>
            <button class="icon xs" data-act="hist-del" data-id="${esc(t.id)}" aria-label="Togli dalla cronologia">${ic('x')}</button>
          </li>`).join('')}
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
      <ul class="list">
        ${tracks.map(t => `
          <li class="tile">
            <img class="thumb" src="${esc(t.thumb || thumbFor(t.id))}" alt="" loading="lazy" width="42" height="42">
            <div class="grow">
              <b>${esc(t.title || t.id)}</b>
              <span class="meta">${esc(t.artist || '')}${t.dur ? (t.artist ? ' · ' : '') + fmtDur(t.dur) : ''}</span>
            </div>
            <button class="icon xs" data-act="fav-add-to" data-id="${esc(t.id)}" aria-label="Aggiungi a una playlist">${ic('plus')}</button>
            <button class="icon xs is-fav" data-act="del-fav" data-id="${esc(t.id)}" aria-label="Togli dai preferiti">${ic('heart')}</button>
          </li>`).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('heart')}
           <b>Nessun preferito</b>
           <span>Metti ♥ a un brano dalla ricerca o dalla playlist: lo ritrovi qui.</span>
         </div>`}
  </section>`;
}

function radioView() {
  const stations = store.data.stations || [];
  const catalog = Array.isArray(store.data.catalog) ? store.data.catalog : [];
  const bootId = store.data.settings.bootStationId || '';
  return `
  <section class="card">
    <div class="card-head"><h2>Le tue radio</h2><span class="chip">${stations.length}</span></div>
    ${stations.length ? `
      <ul class="list">
        ${stations.map((s, i) => `
          <li class="tile">
            <span class="badge-icon">${ic('radio')}</span>
            <div class="grow">
              <b>${esc(s.name || 'Radio')}</b>
              <span class="meta">${esc(s.url)}</span>
            </div>
            <button class="icon xs" data-act="del-station" data-idx="${i}" aria-label="Elimina radio">${ic('x')}</button>
          </li>`).join('')}
      </ul>`
      : `<div class="empty-state">
           ${ic('radio')}
           <b>Nessuna radio</b>
           <span>Aggiungi l'indirizzo dello stream: lo ritrovi nel cruscotto di PandaDrive.</span>
         </div>`}
  </section>

  ${catalog.length ? `
  <details class="card adv">
    <summary>${ic('radio')} Radio di PandaDrive <span class="chip">${catalog.length}</span></summary>
    <ul class="list" style="padding:14px 15px">
      ${catalog.map(s => `
        <li class="tile">
          <span class="badge-icon">${ic('radio')}</span>
          <div class="grow">
            <b>${esc(s.name || 'Radio')}</b>
            <span class="meta">${esc(s.url)}</span>
          </div>
          <button class="icon xs ${bootId === s.id ? 'is-fav' : ''}" data-act="catalog-boot" data-id="${esc(s.id)}" aria-label="Usa all'avvio">${ic('power')}</button>
        </li>`).join('')}
    </ul>
    <p class="muted" style="padding:0 15px 14px">Sono le radio già presenti in auto: tocca ${ic('power')} per sceglierla all'accensione.</p>
  </details>` : ''}

  <section class="card">
    <div class="card-head"><h2>Aggiungi una radio</h2></div>
    <form class="stack" data-act="add-station">
      <label class="field"><span>Nome</span><input name="name" placeholder="Es. Radio Relax" required autocomplete="off"></label>
      <label class="field"><span>URL stream</span><input name="url" placeholder="https://…/stream.mp3" inputmode="url" required autocomplete="off"></label>
      <label class="field"><span>Logo (opzionale)</span><input name="logo" placeholder="https://…/logo.png" inputmode="url" autocomplete="off"></label>
      <button class="btn block" type="submit">${ic('plus')} Aggiungi radio</button>
    </form>
  </section>`;
}

function bootView() {
  const s = store.data.settings;
  const rawCache = cacheStats();
  const cacheInfo = { count: rawCache.count, kb: Math.max(1, Math.round(rawCache.bytes / 1024)) };
  const pls = livePlaylists();
  const stations = store.data.stations || [];
  const catalog = Array.isArray(store.data.catalog) ? store.data.catalog : [];
  const extraStations = catalog.filter(c => !stations.some(st => st.id === c.id || st.url === c.url));
  const chosen = pls.find(([id]) => id === s.bootPlaylistId);
  const chosenName = chosen ? chosen[1].name : '';
  const tracks = chosen ? (chosen[1].trk || []).map(id => ({ id, title: (store.data.tracks[id] || {}).title || id })) : [];
  const stationName = (stations.find(st => st.id === s.bootStationId) || catalog.find(st => st.id === s.bootStationId) || {}).name || '';

  const seg = (value, label) => `<button class="seg-item ${s.bootMode === value ? 'on' : ''}" data-act="boot-mode" data-value="${value}">${label}</button>`;
  const warn = (text) => `<div class="alert">${text}</div>`;

  return `
  <section class="card">
    <h2>All'accensione</h2>
    <div class="seg">${seg('resume', 'Riprendi')}${seg('favorites', 'Preferiti')}${seg('history', 'Cronologia')}${seg('playlist', 'Playlist')}${seg('radio', 'Radio')}${seg('none', 'Spento')}</div>
    ${s.bootMode === 'resume' ? '<p class="muted">PandaDrive riparte dall\'ultimo brano ascoltato, come fa oggi.</p>' : ''}
    ${s.bootMode === 'favorites' ? (store.data.favorites.length ? '<p class="muted">All\'accensione parte il primo dei tuoi preferiti.</p>' : warn('Non hai ancora preferiti: partirà l\'ultimo brano.')) : ''}
    ${s.bootMode === 'history' ? (store.data.history.length ? '<p class="muted">All\'accensione riparte dall\'ultimo brano della cronologia.</p>' : warn('La cronologia è vuota: partirà l\'ultimo brano.')) : ''}
    ${s.bootMode === 'none' ? '<p class="muted">All\'accensione il player resta spento: niente musica e niente radio.</p>' : ''}
    ${s.bootMode === 'playlist' && !chosen ? warn('Scegli una playlist qui sotto: senza scelta partirà l\'ultimo brano.') : ''}
    ${s.bootMode === 'radio' && !stations.length && !catalog.length ? warn('Non hai ancora radio: aggiungine una dalla scheda Radio.') : ''}
  </section>

  <section class="card ${s.bootMode === 'playlist' ? '' : 'off'}">
    <div class="card-head"><h2>Playlist di avvio</h2>${chosen ? `<span class="chip">${esc(chosenName)}</span>` : ''}</div>
    ${pls.length ? `
      <label class="field"><span>Playlist</span>
        <select data-act="boot-playlist">
          <option value="">— scegli —</option>
          ${pls.map(([id, p]) => `<option value="${esc(id)}" ${id === s.bootPlaylistId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select>
      </label>
      <label class="field"><span>Brano</span>
        <select data-act="boot-track" ${chosen ? '' : 'disabled'}>
          <option value="">Dall'inizio</option>
          ${tracks.map(t => `<option value="${esc(t.id)}" ${t.id === s.bootTrackId ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}
        </select>
      </label>`
      : `<p class="muted">Nessuna playlist: creane una dalla scheda Playlist.</p>`}
  </section>

  <section class="card ${s.bootMode === 'radio' ? '' : 'off'}">
    <div class="card-head"><h2>Radio di avvio</h2>${stationName ? `<span class="chip">${esc(stationName)}</span>` : ''}</div>
    <label class="field"><span>Stazione</span>
      <select data-act="boot-station">
        <option value="">— scegli —</option>
        ${stations.map(st => `<option value="${esc(st.id)}" ${st.id === s.bootStationId ? 'selected' : ''}>${esc(st.name || st.url)}</option>`).join('')}
        ${extraStations.length ? `<optgroup label="Radio di PandaDrive">${extraStations.map(st => `<option value="${esc(st.id)}" ${st.id === s.bootStationId ? 'selected' : ''}>${esc(st.name || st.url)}</option>`).join('')}</optgroup>` : ''}
      </select>
    </label>
  </section>

  <section class="card">
    <div class="card-head"><h2>Meteo in auto</h2>${s.weather && s.weather.label ? `<span class="chip">${esc(s.weather.label)}</span>` : ''}</div>
    <form class="searchbar" data-act="geo-form">
      ${ic('search')}
      <input name="city" placeholder="Città o paese" value="${esc(geo.q)}" autocomplete="off" enterkeyhint="search" aria-label="Cerca una città">
      <button class="btn primary sm" type="submit" ${geo.loading ? 'disabled' : ''}>Cerca</button>
    </form>
    ${geo.error ? `<div class="alert">${esc(geo.error)}</div>` : ''}
    ${geo.loading ? '<p class="muted">Cerco la località…</p>' : ''}
    ${geo.results.length ? `
      <ul class="list">
        ${geo.results.map((r, i) => `
          <li class="tile" data-act="geo-pick" data-idx="${i}">
            <span class="badge-icon">${ic('clock')}</span>
            <div class="grow">
              <b>${esc(r.name)}</b>
              <span class="meta">${esc(r.label)}</span>
            </div>
            ${ic('check', 'chev')}
          </li>`).join('')}
      </ul>` : ''}
    ${s.weather && s.weather.label
      ? `<p class="muted">In auto comparirà il meteo di ${esc(s.weather.label)}.</p>
         <button class="btn ghost block" data-act="geo-clear">Togli la località</button>`
      : '<p class="muted">Scegli la città: il meteo compare nella home di PandaDrive.</p>'}
  </section>

  <section class="card">
    <div class="card-head"><h2>Volume all\'avvio</h2><span class="chip" id="volOut">${Number(s.volume) || 0}%</span></div>
    <input type="range" min="0" max="100" value="${Number(s.volume) || 0}" id="volume" aria-label="Volume">
    <p class="muted">PandaDrive lo applica una volta, all'accensione: poi il volume resta quello dell'autoradio.</p>
    <label class="check">
      <input type="checkbox" data-act="radio-info" ${s.radioShowInfo !== false ? 'checked' : ''}>
      Mostra le informazioni della radio
    </label>
  </section>

  <section class="card">
    <div class="meta-row">
      <span>${store.mode === 'cloud' ? 'Cloud · ' + esc(store.user?.email || '') : 'Demo: dati solo su questo browser'}</span>
    </div>
    <div class="meta-row">
      <span>Progetto Firebase: ${firebaseConfig.projectId ? esc(firebaseConfig.projectId) : 'non configurato'}</span>
    </div>
    <div class="meta-row">
      <span>Cache ricerche: ${cacheInfo.count} ${cacheInfo.count === 1 ? 'ricerca' : 'ricerche'} · ${cacheInfo.kb} KB</span>
      <button class="btn ghost sm" data-act="clear-cache">Svuota</button>
    </div>
    <div class="meta-row">
      ${ic('clock')}
      <span>Ultima modifica ${fmtDate(store.data.updatedAt)} · rev ${store.data.rev}</span>
    </div>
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
    const isFav = (store.data.favorites || []).includes(sheet.track.id);
    return `
      <p class="muted">Dove metto «${esc(sheet.track.title)}»?</p>
      <button class="btn ${isFav ? 'primary' : 'ghost'} block" data-act="sheet-fav" data-id="${esc(sheet.track.id)}">${ic('heart')} ${isFav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}</button>
      ${pls.length ? `
        <ul class="list">
          ${pls.map(([id, p]) => `
            <li class="tile" data-act="sheet-add" data-id="${esc(id)}">
              <span class="badge-icon">${ic('playlist')}</span>
              <div class="grow">
                <b>${esc(p.name || 'Senza nome')}</b>
                <span class="meta">${(p.trk || []).length} brani</span>
              </div>
              ${ic('plus', 'chev')}
            </li>`).join('')}
        </ul>`
        : `<div class="empty-state">${ic('playlist')}<b>Nessuna playlist</b><span>Creane una e il brano ci finisce subito.</span></div>`}
      <button class="btn ghost block" data-act="sheet-new">${ic('plus')} Nuova playlist</button>`;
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
      <p class="muted">Eliminare <b>${esc(pl?.name || 'questa playlist')}</b>? Se era quella di avvio, PandaDrive tornerà a riprendere l'ultimo brano.</p>
      <div class="row">
        <button class="btn ghost block" data-act="sheet-close">Annulla</button>
        <button class="btn danger block" data-act="del-playlist-confirm" data-id="${esc(sheet.playlistId)}">${ic('trash')} Elimina</button>
      </div>`;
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

  const titles = { 'new-playlist': 'Nuova playlist', 'add-to': 'Aggiungi a…', 'confirm-delete': 'Eliminare la playlist?', 'confirm-history': 'Svuotare la cronologia?' };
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

function alertView(text) {
  return `<div class="alert">${esc(text)}</div>`;
}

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
  if (store.error) html += alertView(store.error);
  if (openPlaylist) html += playlistView();
  else if (tab === 'playlists') html += playlistsView();
  else if (tab === 'search') html += searchView();
  else if (tab === 'favs') html += favsView();
  else if (tab === 'radio') html += radioView();
  else html += bootView();
  view.innerHTML = html;
}

async function runSearch(query, force = false) {
  const q = String(query || '').trim();
  search.q = q;
  if (q.length < 2) { toast('Scrivi almeno 2 lettere'); return; }

  search.loading = true;
  search.error = '';
  render(true);
  try {
    const out = await searchSongs(q, { force });
    search.results = out.results;
    search.fromCache = !!out.fromCache;
    search.cachedAt = out.savedAt || 0;
    if (!out.results.length) toast('Nessun risultato');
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

let toastTimer = 0;
function toast(msg) {
  const t = el('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2200);
}

/* ---------------- azioni ---------------- */

document.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    tab = tabBtn.dataset.tab;
    openPlaylist = null;
    render(true);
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
      render(true);
      return;

    case 'back':
      openPlaylist = null;
      tab = 'playlists';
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
    await store.save(d => { d.history = []; });
    toast('Cronologia svuotata');
    render(true);
    return;
  }

  if (act === 'geo-pick') {
    const r = geo.results[Number(node.dataset.idx)];
    if (!r) return;
    await store.save(d => { d.settings.weather = { label: r.label, lat: r.lat, lon: r.lon }; });
    geo = { q: r.name, loading: false, results: [], error: '' };
    toast(`Meteo impostato su ${r.name}`);
    render(true);
    return;
  }

  if (act === 'geo-clear') {
    await store.save(d => { d.settings.weather = { label: '', lat: null, lon: null }; });
    render(true);
    return;
  }

  /* --- azioni che scrivono --- */

  if (act === 'sheet-fav' && sheet?.track) {
    const t = sheet.track;
    const wasFav = (store.data.favorites || []).includes(t.id);
    await store.save(d => {
      d.favorites = d.favorites || [];
      const i = d.favorites.indexOf(t.id);
      if (i >= 0) d.favorites.splice(i, 1);
      else d.favorites.unshift(t.id);
      d.tracks[t.id] = { title: t.title || t.id, artist: t.artist || '', dur: t.dur || 0, thumb: t.thumb || thumbFor(t.id) };
    });
    closeSheet();
    toast(wasFav ? 'Tolto dai preferiti' : 'Aggiunto ai preferiti');
    render(true);
    return;
  }

  if (act === 'sheet-add' && sheet?.track) {
    const track = sheet.track;
    const res = await addTrackTo(node.dataset.id, track);
    closeSheet();
    if (res === 'added') toast('Aggiunto alla playlist');
    else if (res === 'exists') toast('Era già in quella playlist');
    else toast('Playlist non disponibile');
    render(true);
    return;
  }

  if (act === 'search-add') {
    const r = search.results.find(x => x.id === node.dataset.id);
    if (!r) return;
    openSheet({ kind: 'add-to', track: r });
    return;
  }

  if (act === 'fav-add-to') {
    const t = trackOf(node.dataset.id);
    openSheet({ kind: 'add-to', track: asTrack(t) });
    return;
  }

  if (act === 'search-fav') {
    const r = search.results.find(x => x.id === node.dataset.id);
    if (!r) return;
    await store.save(d => {
      d.favorites = d.favorites || [];
      const i = d.favorites.indexOf(r.id);
      if (i >= 0) d.favorites.splice(i, 1);
      else d.favorites.unshift(r.id);
      d.tracks[r.id] = { title: r.title, artist: r.artist, dur: r.dur || 0, thumb: r.thumb };
    });
    render(true);
    return;
  }

  if (act === 'pl-fav') {
    const id = node.dataset.id;
    await store.save(d => {
      d.favorites = d.favorites || [];
      const i = d.favorites.indexOf(id);
      if (i >= 0) d.favorites.splice(i, 1);
      else d.favorites.unshift(id);
    });
    render(true);
    return;
  }

  if (act === 'del-fav') {
    const id = node.dataset.id;
    await store.save(d => { d.favorites = d.favorites.filter(x => x !== id); });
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
      if (d.settings.bootTrackId === id) d.settings.bootTrackId = null;
    });
    render(true);
    return;
  }

  if (act === 'boot-set' && openPlaylist) {
    await store.save(d => {
      d.settings.bootMode = 'playlist';
      d.settings.bootPlaylistId = openPlaylist;
      d.settings.bootTrackId = null;
    });
    toast('Questa playlist partirà all\'avvio');
    render(true);
    return;
  }

  if (act === 'dup' && openPlaylist) {
    const src = store.data.playlists[openPlaylist];
    if (!src) return;
    const id = newId('pl');
    await store.save(d => {
      d.playlists[id] = {
        name: (src.name || 'Playlist') + ' (copia)',
        trk: [...(src.trk || [])],
        createdAt: Date.now()
      };
    });
    openPlaylist = id;
    render(true);
    toast('Playlist duplicata');
    return;
  }

  if (act === 'del-playlist' && openPlaylist) {
    openSheet({ kind: 'confirm-delete', playlistId: openPlaylist });
    return;
  }

  if (act === 'del-playlist-confirm') {
    const id = node.dataset.id;
    closeSheet();
    await store.save(d => {
      const pl = d.playlists[id];
      if (!pl) return;
      pl.deletedAt = Date.now();
      if (d.settings.bootPlaylistId === id) {
        d.settings.bootPlaylistId = null;
        d.settings.bootTrackId = null;
        if (d.settings.bootMode === 'playlist') d.settings.bootMode = 'resume';
      }
    });
    if (openPlaylist === id) openPlaylist = null;
    render(true);
    toast('Playlist eliminata');
    return;
  }

  if (act === 'del-station') {
    const idx = Number(node.dataset.idx);
    await store.save(d => {
      const st = (d.stations || [])[idx];
      d.stations.splice(idx, 1);
      if (st && d.settings.bootStationId === st.id) {
        d.settings.bootStationId = null;
        if (d.settings.bootMode === 'radio') d.settings.bootMode = 'resume';
      }
    });
    render(true);
    return;
  }

  if (act === 'catalog-boot') {
    const catalog = Array.isArray(store.data.catalog) ? store.data.catalog : [];
    const st = catalog.find(x => x.id === node.dataset.id);
    if (!st) return;
    await store.save(d => {
      d.settings.bootMode = 'radio';
      d.settings.bootStationId = st.id;
    });
    toast(`All'avvio: ${st.name || 'radio'}`);
    render(true);
    return;
  }

  if (act === 'search-refresh') {
    await runSearch(search.q, true);
    return;
  }

  if (act === 'clear-cache') {
    clearCache();
    toast('Cache ricerche svuotata');
    render(true);
    return;
  }

  if (act === 'boot-mode') {
    const value = node.dataset.value;
    await store.save(d => { d.settings.bootMode = value; });
    render(true);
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
    const id = await createPlaylist(name);
    const pending = sheet?.track ? [sheet.track] : (Array.isArray(sheet?.tracks) ? sheet.tracks : []);
    closeSheet();
    let added = 0;
    for (const t of pending) {
      const res = await addTrackTo(id, t);
      if (res === 'added') added++;
    }
    if (!pending.length) toast(`Playlist «${name}» creata`);
    else if (pending.length === 1) toast(added ? `Creata «${name}» con il brano` : `Creata «${name}»`);
    else toast(`Creata «${name}» con ${added} brani`);
    tab = openPlaylist ? tab : 'playlists';
    render(true);
    return;
  }

  if (act === 'login') {
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await store.signIn(email, password);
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
    const title = String(fd.get('title') || '').trim();
    if (!title) { toast('Serve il titolo del brano'); return; }
    const artist = String(fd.get('artist') || '').trim();
    const res = await addTrackTo(openPlaylist, { id, title, artist, thumb: thumbFor(id) });
    if (res !== 'added') { toast(res === 'exists' ? 'Era già in questa playlist' : 'Playlist non disponibile'); return; }
    form.reset();
    render(true);
    toast('Brano aggiunto');
    return;
  }

  if (act === 'add-station') {
    const name = String(fd.get('name') || '').trim();
    const url = String(fd.get('url') || '').trim();
    if (!name || !url) return;
    const logo = String(fd.get('logo') || '').trim();
    await store.save(d => {
      d.stations = d.stations || [];
      d.stations.push({ id: newId('st'), name, url, logo });
    });
    form.reset();
    render(true);
    toast('Radio aggiunta');
    return;
  }

  if (act === 'search-form') {
    await runSearch(String(fd.get('q') || '').trim());
    return;
  }

  if (act === 'geo-form') {
    const q = String(fd.get('city') || '').trim();
    geo.q = q;
    if (q.length < 2) { toast('Scrivi almeno 2 lettere'); return; }
    geo.loading = true;
    geo.error = '';
    geo.results = [];
    render(true);
    try {
      geo.results = await searchCity(q);
      if (!geo.results.length) geo.error = 'Nessuna località trovata';
    } catch (err) {
      geo.error = err && err.message ? err.message : 'Ricerca non riuscita';
    } finally {
      geo.loading = false;
      render(true);
    }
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

  if (act === 'boot-playlist') {
    const value = node.value || null;
    await store.save(d => {
      d.settings.bootPlaylistId = value;
      d.settings.bootTrackId = null;
      if (value) d.settings.bootMode = 'playlist';
    });
    render(true);
    return;
  }

  if (act === 'boot-track') {
    const value = node.value || null;
    await store.save(d => { d.settings.bootTrackId = value; });
    return;
  }

  if (act === 'boot-station') {
    const value = node.value || null;
    await store.save(d => {
      d.settings.bootStationId = value;
      if (value) d.settings.bootMode = 'radio';
    });
    render(true);
    return;
  }

  if (act === 'radio-info') {
    const checked = !!node.checked;
    await store.save(d => { d.settings.radioShowInfo = checked; });
    return;
  }
});

/* volume: valore a schermo subito, salvataggio con debounce */
document.addEventListener('input', (e) => {
  const node = e.target.closest('#volume');
  if (!node) return;
  const value = Math.min(100, Math.max(0, Number(node.value) || 0));
  const out = el('#volOut');
  if (out) out.textContent = value + '%';
  clearTimeout(volTimer);
  volTimer = setTimeout(() => {
    store.save(d => { d.settings.volume = value; });
  }, 350);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheet) closeSheet();
});

/* se un render è stato rimandato perché stavi scrivendo, applicalo ora */
document.addEventListener('focusout', (e) => {
  if (!e.target.closest || !e.target.closest('#view')) return;
  setTimeout(() => { if (dirty && !isEditing()) render(true); }, 0);
});

store.onChange(() => render());
render(true);
store.init();
