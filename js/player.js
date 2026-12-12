/* Player compatto di PandaComandi (variante A): riquadro da 128 px in basso.
   Usa il player ufficiale di YouTube (IFrame API): nessuna chiave, nessuna quota.
   Si apre con il doppio tocco su un brano di un elenco e suona tutta la lista
   da cui è partito.

   A ogni brano il player viene buttato e rifatto: uno stato vecchio (errore,
   blocco, annuncio rimasto appeso) non passa al brano dopo. Come in PandaDrive.

   Due modi:
   - «Mostra video» acceso: il video 16:9 si vede nella barra.
   - «Mostra video» spento: nella barra c'è la copertina. Il player YouTube resta
     in un riquadro di 48×27 pixel, trasparente e sempre sopra ogni altra cosa,
     così niente lo copre. */

const API_URL = 'https://www.youtube.com/iframe_api';
const PICCOLA = [48, 27];   // riquadro del player quando il video non si vede

let apiInCorso = null;
let yt = null;           // player YouTube
let pronto = false;      // il player accetta comandi
let coda = [];           // brani in fila
let at = 0;              // indice del brano in ascolto
let sorgente = '';       // elenco di partenza (per la scritta in alto)
let stato = -1;          // -1 fermo, 1 suona, 2 pausa, 3 in caricamento
let salti = 0;           // brani saltati di fila per errore
let errore = false;      // l'ultimo brano non si è potuto caricare
let video = false;       // il video si vede nella barra
let timer = 0;
let giro = 0;            // numero del brano caricato: scarta le risposte vecchie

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

/* ---------- posizione del player ---------- */

/* Con il video acceso il player sta esattamente sopra al riquadro della barra.
   Spento, diventa 48×27 nell'angolo, trasparente e sopra a tutto. */
function posiziona() {
  const palco = $('#plStage');
  const buco = $('.pl-video');
  if (!palco) return;

  if (!video || !buco) {
    palco.classList.remove('video');
    palco.style.left = '0px';
    palco.style.top = '0px';
    palco.style.width = PICCOLA[0] + 'px';
    palco.style.height = PICCOLA[1] + 'px';
    return;
  }

  const r = buco.getBoundingClientRect();
  palco.classList.add('video');
  palco.style.left = Math.round(r.left) + 'px';
  palco.style.top = Math.round(r.top) + 'px';
  palco.style.width = Math.round(r.width) + 'px';
  palco.style.height = Math.round(r.height) + 'px';
}

/* ---------- schermo ---------- */

function scrivi() {
  const t = brano();
  const now = $('#plNow');
  const titolo = $('#plTitle');
  const artista = $('#plArtist');
  const copertina = $('#plArt');
  if (now) now.textContent = sorgente ? 'Da ' + sorgente : 'In riproduzione';
  if (titolo) titolo.textContent = t ? (t.title || t.id) : '';
  if (artista) {
    const posizione = coda.length > 1 ? `${at + 1} di ${coda.length}` : '';
    artista.textContent = [t && t.artist, posizione].filter(Boolean).join(' · ');
  }
  if (copertina) copertina.src = t ? (t.thumb || `https://i.ytimg.com/vi/${t.id}/mqdefault.jpg`) : '';
  aggiornaBarra();
  segnaTasto();
}

function segnaTasto() {
  const suona = stato === 1 || stato === 3;
  const icona = suona ? 'pause' : 'play';
  const b = $('#plPlay');
  const n = $('#plNext');
  const g = $('#plGlyph');
  if (b) {
    b.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${icona}"/></svg>`;
    b.setAttribute('aria-label', suona ? 'Pausa' : 'Riproduci');
    b.disabled = !coda.length;
  }
  if (g) g.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${icona}"/></svg>`;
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
  const palco = $('#plStage');
  if (!riquadro) return;
  riquadro.hidden = !visibile;
  if (palco) palco.hidden = !visibile;
  document.body.classList.toggle('has-player', !!visibile);
  if (!visibile) {
    battito(false);
    const f = $('#plFill');
    if (f) f.style.width = '0%';
  } else {
    posiziona();
    setTimeout(posiziona, 260);   // la barra entra con una piccola animazione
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
  // Se il browser lascia il brano fermo (autoplay bloccato), riprova una volta.
  const mio = giro;
  setTimeout(() => {
    if (mio !== giro || !yt || !pronto) return;
    if (stato === -1 || stato === 5) {
      try { yt.playVideo(); } catch (e) {}
    }
  }, 700);
}

function onStateChange(e) {
  if (e && e.target && e.target !== yt) return;   // player già buttato
  stato = e.data;
  if (stato === 1) salti = 0;
  segnaTasto();
  aggiornaBarra();
  annuncia();
  if (stato === 0) prossimo(true);   // brano finito: si passa avanti
}

function onError(e) {
  if (e && e.target && e.target !== yt) return;   // player già buttato
  // 100 video sparito, 101/150 incorporamento non permesso
  errore = true;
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

/* Butta il player e il suo riquadro: il brano dopo parte da zero. */
function distruggi() {
  if (yt) {
    try { yt.destroy(); } catch (e) {}
  }
  yt = null;
  pronto = false;
  stato = -1;
  const palco = $('#plStage');
  if (palco) palco.innerHTML = '';
}

function avvia(id) {
  const palco = $('#plStage');
  if (!palco) return;
  errore = false;
  giro++;
  const mio = giro;
  distruggi();
  palco.hidden = false;
  posiziona();

  caricaApi().then(YT => {
    if (mio !== giro) return;   // nel frattempo è partito un altro brano
    if (!yt) {
      const punto = document.createElement('div');
      punto.id = 'plFrame';
      palco.innerHTML = '';
      palco.appendChild(punto);
      yt = new YT.Player('plFrame', {
        width: '100%',
        height: '100%',
        videoId: id,
        playerVars: {
          autoplay: 1,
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

  // Se il browser blocca la partenza, un tocco sulla copertina o sul video la sblocca.
  // Con un errore di YouTube l'avviso non serve: resta il messaggio dell'errore.
  setTimeout(() => {
    if (!coda.length || stato !== -1 || errore) return;
    avviso(video ? 'Tocca il video per far partire' : 'Tocca la copertina per far partire');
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
  giro++;
  distruggi();
  stato = -1;
  coda = [];
  at = 0;
  sorgente = '';
  mostra(false);
  segnaTasto();
  annuncia();
}

/* Il video si vede o no nella barra. */
function setVideo(acceso) {
  video = !!acceso;
  const riquadro = $('#player');
  if (riquadro) riquadro.classList.toggle('senza-video', !video);
  const b = $('#plVideo');
  if (b) {
    b.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${video ? 'video' : 'video-off'}"/></svg>`;
    b.classList.toggle('on', video);
    b.setAttribute('aria-label', video ? 'Nascondi il video' : 'Mostra il video');
    b.setAttribute('aria-pressed', video ? 'true' : 'false');
  }
  posiziona();
  setTimeout(posiziona, 260);
}

function videoAcceso() {
  return video;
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
  const bVideo = $('#plVideo');
  if (bVideo) bVideo.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('pandavideo-toggle'));
  });
  window.addEventListener('resize', () => { posiziona(); });
  window.addEventListener('orientationchange', () => setTimeout(posiziona, 300));
  setVideo(video);
  segnaTasto();
}

export const player = {
  init,
  play,
  stop,
  toggle,
  next: () => prossimo(false),
  setVideo,
  videoOn: videoAcceso,
  current: () => (brano() ? String(brano().id) : '')
};
