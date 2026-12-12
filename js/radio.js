/* Player delle radio in streaming.
   Usa la stessa barra della musica: copertina, titolo, tasto play/pausa e ✕.
   Cambia solo il motore: qui c'è un semplice elemento audio, non un video.
   La barra è una sola: quando parte una radio, la musica si chiude. */

import { player } from './player.js?v=17';

let audio = null;     // l'elemento che suona
let stazione = null;  // la radio accesa
let avviato = false;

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
  if (ora) ora.textContent = 'In diretta';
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
  if (!audio) return;
  try { audio.pause(); } catch (e) {}
  try { audio.removeAttribute('src'); audio.load(); } catch (e) {}
  try { audio.remove(); } catch (e) {}
  audio = null;
}

function stop() {
  scarica();
  stazione = null;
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
  audio.addEventListener('playing', () => tasto(true));
  audio.addEventListener('pause', () => tasto(false));
  audio.addEventListener('error', () => {
    if (!audio) return;
    tasto(false);
    avviso('Radio non raggiungibile');
  });

  mostra(true);
  scrivi();
  tasto(true);

  // Qui siamo dentro il doppio tocco: il browser lascia partire il suono.
  const prova = audio.play();
  if (prova && prova.catch) prova.catch(() => { tasto(false); avviso('La radio non parte'); });
}

function toggle() {
  if (!audio) return;
  if (audio.paused) {
    const prova = audio.play();
    if (prova && prova.catch) prova.catch(() => avviso('La radio non riparte'));
    tasto(true);
  } else {
    audio.pause();
    tasto(false);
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
}

export const radio = {
  init,
  play,
  stop,
  toggle,
  current: () => (stazione ? String(stazione.id) : '')
};
