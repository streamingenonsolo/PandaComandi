/* Player delle radio in streaming.
   Usa la stessa barra della musica: copertina, titolo, tasto play/pausa e ✕.
   Cambia solo il motore: qui c'è un semplice elemento audio, non un video.
   La barra è una sola: quando parte una radio, la musica si chiude. */

import { player } from './player.js?v=cd7abac5';

let audio = null;     // l'elemento che suona
let stazione = null;  // la radio accesa
let avviato = false;
let stato = 'ferma';      // ferma | carico | diretta | pausa
let pausaVoluta = false;  // l'utente ha fermato lui la diretta
let timerAvvio = 0;       // attesa prima di dire che la radio non parte

const AVA_MS = 15000;     // oltre: la radio non arriva

const $ = sel => document.querySelector(sel);

function avviso(testo) {
  document.dispatchEvent(new CustomEvent('pandaavviso', { detail: testo }));
}

const hostDi = r => {
  try { return new URL(String(r.url || '')).host; } catch (e) { return ''; }
};

/* Il logo va bene anche con percorso relativo (assets/radio-logos/aci.png):
   il browser lo cerca nella pagina. Resta fuori solo ciò che non è un'immagine. */
const logoDi = r => {
  const logo = String((r && r.logo) || '').trim();
  if (!logo || /^(javascript|vbscript|blob):/i.test(logo)) return '';
  return logo;
};

/* La scritta in alto dice cosa sta succedendo. */
function statoTesto(testo) {
  const ora = $('#plNow');
  if (ora) ora.textContent = testo;
}

function testoStato() {
  if (stato === 'carico') return 'Sto caricando…';
  if (stato === 'pausa') return 'In pausa';
  if (stato === 'ferma') return 'Non parte';
  return 'In diretta';
}

function mostra(visibile) {
  const barra = $('#player');
  if (barra) {
    barra.hidden = !visibile;
    barra.classList.toggle('radio', !!visibile);
  }
  const palco = $('#plStage');
  if (palco && visibile) palco.hidden = true;   // niente video: solo audio
  document.body.classList.toggle('has-player', !!visibile);
}

function tasto(suona) {
  const icona = suona ? 'pause' : 'play';
  const b = $('#plPlay');
  if (b) {
    b.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${icona}"/></svg>`;
    b.setAttribute('aria-label', suona ? 'Pausa' : 'Riproduci');
    b.disabled = false;   // la musica con la coda vuota lo spegne
  }
  const g = $('#plGlyph');
  if (g) g.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${icona}"/></svg>`;
}

function scrivi() {
  const r = stazione;
  const ora = $('#plNow');
  if (ora) ora.textContent = testoStato();
  const titolo = $('#plTitle');
  if (titolo) titolo.textContent = r ? (r.name || 'Radio') : '';
  const artista = $('#plArtist');
  if (artista) artista.textContent = [r && r.cat, r && hostDi(r)].filter(Boolean).join(' · ');
  const copertina = $('#plArt');
  if (copertina) {
    const logo = logoDi(r);
    // Un file mancante non deve lasciare l'icona di immagine rotta.
    copertina.onerror = () => { copertina.onerror = null; copertina.removeAttribute('src'); };
    if (logo) copertina.src = logo;
    else copertina.removeAttribute('src');
  }
}

/* Chiude il suono e libera la rete. */
function scarica() {
  clearTimeout(timerAvvio);
  timerAvvio = 0;
  if (!audio) return;
  try { audio.pause(); } catch (e) {}
  try { audio.removeAttribute('src'); audio.load(); } catch (e) {}
  try { audio.remove(); } catch (e) {}
  audio = null;
}

function stop() {
  scarica();
  stazione = null;
  stato = 'ferma';
  pausaVoluta = false;
  const barra = $('#player');
  if (barra && barra.classList.contains('radio')) mostra(false);
}

function play(nuova) {
  if (!nuova || !nuova.url) { avviso('Questa radio non ha un indirizzo'); return; }
  if (/^http:\/\//i.test(nuova.url) && location.protocol === 'https:') {
    avviso('Indirizzo http non ammesso qui: serve https');
    return;
  }

  player.stop();      // una barra sola: la musica si chiude
  scarica();

  stazione = nuova;
  audio = new Audio();
  audio.id = 'plAudio';
  audio.preload = 'none';
  audio.setAttribute('aria-hidden', 'true');
  audio.src = nuova.url;
  document.body.appendChild(audio);
  audio.addEventListener('playing', () => {
    clearTimeout(timerAvvio);
    stato = 'diretta';
    tasto(true);
    statoTesto('In diretta');
  });
  audio.addEventListener('pause', () => {
    if (!audio || stato === 'carico') return;   // durante il carico il browser manda pause da solo
    stato = pausaVoluta ? 'pausa' : 'ferma';
    tasto(false);
    statoTesto(testoStato());
  });
  audio.addEventListener('waiting', () => {
    if (!audio || stato !== 'diretta') return;
    statoTesto('Sto caricando…');
  });
  audio.addEventListener('error', () => {
    if (!audio) return;
    clearTimeout(timerAvvio);
    stato = 'ferma';
    tasto(false);
    statoTesto('Non parte');
    avviso('Radio non raggiungibile');
  });

  stato = 'carico';
  pausaVoluta = false;
  mostra(true);
  scrivi();
  tasto(true);
  attesaAvvio('La radio non parte: controlla la rete o l\'indirizzo');

  // Qui siamo dentro il doppio tocco: il browser lascia partire il suono.
  const prova = audio.play();
  if (prova && prova.catch) prova.catch(() => {
    if (!audio) return;
    clearTimeout(timerAvvio);
    stato = 'ferma';
    tasto(false);
    scrivi();
    avviso('La radio non parte');
  });
}

/* Nessuna notizia dopo AVA_MS: la radio si ferma e lo dice. Una barra muta
   senza spiegazione sembra un'app rotta. */
function attesaAvvio(messaggio) {
  clearTimeout(timerAvvio);
  timerAvvio = setTimeout(() => {
    if (!audio || stato !== 'carico') return;
    stato = 'ferma';
    try { audio.pause(); } catch (e) {}
    tasto(false);
    statoTesto('Non parte');
    avviso(messaggio);
  }, AVA_MS);
}

/* La pagina torna visibile o la rete torna: se l'utente non ha messo pausa,
   la diretta riprende. Su iOS il browser può rifiutare: in quel caso resta
   in pausa e basta. */
function riprendi() {
  if (!audio || !stazione || pausaVoluta) return;
  if (!audio.paused) return;
  stato = 'carico';
  tasto(true);
  statoTesto('Sto caricando…');
  attesaAvvio('La radio non riparte: tocca play');
  const prova = audio.play();
  if (prova && prova.catch) prova.catch(() => {
    if (!audio) return;
    clearTimeout(timerAvvio);
    stato = 'pausa';
    tasto(false);
    statoTesto('In pausa');
  });
}

function toggle() {
  if (!audio) return;
  if (audio.paused) {
    pausaVoluta = false;
    stato = 'carico';
    tasto(true);
    statoTesto('Sto caricando…');
    attesaAvvio('La radio non riparte: controlla la rete');
    const prova = audio.play();
    if (prova && prova.catch) prova.catch(() => { tasto(false); avviso('La radio non riparte'); });
  } else {
    pausaVoluta = true;
    clearTimeout(timerAvvio);
    stato = 'pausa';
    audio.pause();
    tasto(false);
    statoTesto('In pausa');
  }
}

function init() {
  if (avviato) return;
  avviato = true;
  const bPlay = $('#plPlay');
  if (bPlay) bPlay.addEventListener('click', toggle);
  const cop = $('#plCover');
  if (cop) cop.addEventListener('click', toggle);
  const bClose = $('#plClose');
  if (bClose) bClose.addEventListener('click', stop);
  // Se parte un brano, la radio si chiude: la barra è una sola.
  document.addEventListener('pandaplayer', e => {
    const id = String((e.detail || {}).id || '');
    if (id && audio) stop();
  });
  // Torna la pagina o la rete: la diretta riprende da sola, salvo pausa voluta.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) riprendi(); });
  window.addEventListener('online', riprendi);
}

export const radio = {
  init,
  play,
  stop,
  toggle,
  current: () => (stazione ? String(stazione.id) : '')
};
