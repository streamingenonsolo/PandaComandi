/* Player compatto di PandaComandi (variante A): riquadro da 128 px in basso.
   Usa il player ufficiale di YouTube (IFrame API): nessuna chiave, nessuna quota.
   Si apre con il doppio tocco su un brano di un elenco e suona tutta la lista
   da cui è partito. */

const API_URL = 'https://www.youtube.com/iframe_api';

let apiInCorso = null;
let yt = null;           // player YouTube
let pronto = false;      // il player accetta comandi
let coda = [];           // brani in fila
let at = 0;              // indice del brano in ascolto
let sorgente = '';       // elenco di partenza (per la scritta in alto)
let stato = -1;          // -1 fermo, 1 suona, 2 pausa, 3 in caricamento
let salti = 0;           // brani saltati di fila per errore
let timer = 0;

const $ = sel => document.querySelector(sel);
const brano = () => coda[at] || null;

function avviso(testo) {
  document.dispatchEvent(new CustomEvent('pandaavviso', { detail: testo }));
}

function annuncia() {
  document.dispatchEvent(new CustomEvent('pandaplayer', {
    detail: { id: brano() ? String(brano().id) : '', playing: stato === 1 }
  }));
}

/* ---------- schermo ---------- */

function scrivi() {
  const t = brano();
  const now = $('#plNow');
  const titolo = $('#plTitle');
  const artista = $('#plArtist');
  if (now) now.textContent = sorgente ? 'Da ' + sorgente : 'In riproduzione';
  if (titolo) titolo.textContent = t ? (t.title || t.id) : '';
  if (artista) {
    const posizione = coda.length > 1 ? `${at + 1} di ${coda.length}` : '';
    artista.textContent = [t && t.artist, posizione].filter(Boolean).join(' · ');
  }
  aggiornaBarra();
  segnaTasto();
}

function segnaTasto() {
  const b = $('#plPlay');
  const n = $('#plNext');
  if (b) {
    const suona = stato === 1 || stato === 3;
    b.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${suona ? 'pause' : 'play'}"/></svg>`;
    b.setAttribute('aria-label', suona ? 'Pausa' : 'Riproduci');
    b.disabled = !coda.length;
  }
  if (n) n.disabled = at >= coda.length - 1;
}

function aggiornaBarra() {
  const f = $('#plFill');
  if (!f) return;
  let parte = 0;
  try {
    const durata = (yt && yt.getDuration && yt.getDuration()) || Number(brano()?.dur) || 0;
    const ora = (yt && yt.getCurrentTime && yt.getCurrentTime()) || 0;
    parte = durata > 0 ? Math.min(1, ora / durata) : 0;
  } catch (e) {
    parte = 0;
  }
  f.style.width = (parte * 100).toFixed(1) + '%';
}

function battito(acceso) {
  clearInterval(timer);
  timer = 0;
  if (acceso) timer = setInterval(aggiornaBarra, 500);
}

function mostra(visibile) {
  const riquadro = $('#player');
  if (!riquadro) return;
  riquadro.hidden = !visibile;
  document.body.classList.toggle('has-player', !!visibile);
  if (!visibile) {
    battito(false);
    const f = $('#plFill');
    if (f) f.style.width = '0%';
  }
}

/* ---------- YouTube ---------- */

function caricaApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (apiInCorso) return apiInCorso;
  apiInCorso = new Promise((ok, no) => {
    const prima = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prima === 'function') prima();
      ok(window.YT);
    };
    const s = document.createElement('script');
    s.src = API_URL;
    s.async = true;
    s.onerror = () => { apiInCorso = null; no(new Error('script')); };
    document.head.appendChild(s);
    setTimeout(() => {
      if (!(window.YT && window.YT.Player) && apiInCorso) {
        apiInCorso = null;
        no(new Error('tempo'));
      }
    }, 12000);
  });
  return apiInCorso;
}

function onReady() {
  pronto = true;
  salti = 0;
  try { yt.playVideo(); } catch (e) {}
  segnaTasto();
}

function onStateChange(e) {
  stato = e.data;
  if (stato === 1) salti = 0;
  segnaTasto();
  aggiornaBarra();
  annuncia();
  if (stato === 0) prossimo(true);   // brano finito: si passa avanti
}

function onError() {
  // 100 video sparito, 101/150 incorporamento non permesso
  if (salti < 3 && at + 1 < coda.length) {
    salti++;
    avviso('Brano non disponibile: passo al successivo');
    at++;
    scrivi();
    avvia(coda[at].id);
    return;
  }
  avviso('Questo brano non si può riprodurre qui');
  try { if (yt && pronto) yt.stopVideo(); } catch (e) {}
  stato = -1;
  segnaTasto();
}

function avvia(id) {
  const host = $('#plFrameHost');
  if (!host) return;

  caricaApi().then(YT => {
    if (!yt) {
      const punto = document.createElement('div');
      punto.id = 'plFrame';
      host.innerHTML = '';
      host.appendChild(punto);
      yt = new YT.Player('plFrame', {
        width: '100%',
        height: '100%',
        videoId: id,
        playerVars: {
          controls: 0, playsinline: 1, rel: 0, fs: 0,
          modestbranding: 1, iv_load_policy: 3, disablekb: 1,
          origin: location.origin
        },
        events: { onReady, onStateChange, onError }
      });
      return;
    }
    if (!pronto) return;
    try { yt.loadVideoById(id); } catch (e) { avviso('Riproduzione non riuscita'); }
  }).catch(() => avviso('YouTube non raggiungibile'));

  // Se il browser blocca la partenza, il tocco sul video la sblocca.
  setTimeout(() => {
    if (coda.length && stato === -1) avviso('Tocca il video per far partire');
  }, 2600);
}

/* ---------- comandi ---------- */

function play(lista, indice, opzioni) {
  const pulita = (Array.isArray(lista) ? lista : []).filter(t => t && t.id);
  if (!pulita.length) { avviso('Nessun brano da riprodurre'); return; }
  coda = pulita;
  at = Math.max(0, Math.min(Number(indice) || 0, coda.length - 1));
  sorgente = (opzioni && opzioni.label) || '';
  salti = 0;
  stato = -1;
  mostra(true);
  scrivi();
  battito(true);
  annuncia();
  avvia(coda[at].id);
}

function prossimo(auto) {
  if (!coda.length) return;
  if (at + 1 < coda.length) {
    at++;
    scrivi();
    annuncia();
    avvia(coda[at].id);
    return;
  }
  if (auto) {
    try { if (yt && pronto) yt.pauseVideo(); } catch (e) {}
    avviso('Fine della coda');
  }
}

function toggle() {
  if (!coda.length) return;
  if (!yt || !pronto) { avvia(coda[at].id); return; }
  try {
    if (stato === 1 || stato === 3) yt.pauseVideo();
    else yt.playVideo();
  } catch (e) {
    avviso('Riproduzione non riuscita');
  }
}

function stop() {
  try { if (yt && pronto) yt.stopVideo(); } catch (e) {}
  stato = -1;
  coda = [];
  at = 0;
  sorgente = '';
  mostra(false);
  segnaTasto();
  annuncia();
}

let avviato = false;
function init() {
  if (avviato) return;
  avviato = true;
  const cop = $('#plCover');
  if (cop) cop.addEventListener('click', toggle);
  const bPlay = $('#plPlay');
  if (bPlay) bPlay.addEventListener('click', toggle);
  const bNext = $('#plNext');
  if (bNext) bNext.addEventListener('click', () => prossimo(false));
  const bClose = $('#plClose');
  if (bClose) bClose.addEventListener('click', stop);
  segnaTasto();
}

export const player = {
  init,
  play,
  stop,
  toggle,
  next: () => prossimo(false),
  current: () => (brano() ? String(brano().id) : '')
};
