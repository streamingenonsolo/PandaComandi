/* Motore audio di PandaComandi, fatto come quello di PandaDrive.
   Un iframe semplice di YouTube (niente script esterni) riceve i comandi con
   postMessage: playVideo, pauseVideo, unMute, setVolume. Lo stato arriva
   indietro con i messaggi «infoDelivery».
   L'iframe nasce dentro il tocco dell'utente, quindi parte da solo e con
   l'audio acceso. A ogni brano il vecchio iframe viene tolto e ne nasce uno
   nuovo: uno stato bloccato non passa al brano dopo. */

const EMBED = 'https://www.youtube.com/embed/';
const PICCOLA = [48, 27];   // riquadro quando il video non si vede

/* iPhone e iPad non danno l'audio a un video che parte da solo: lì il brano
   si prepara e aspetta un tocco, che lo fa suonare subito. */
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

let tela = null;          // l'iframe in ascolto
let coda = [];            // brani in fila
let at = 0;               // indice del brano in ascolto
let sorgente = '';        // elenco di partenza
let stato = -1;           // -1 fermo, 1 suona, 2 pausa, 3 in caricamento
let giro = 0;             // numero del brano caricato
let salti = 0;            // brani saltati di fila
let tempo = 0;            // secondi ascoltati
let durata = 0;           // secondi del brano
let ultimoTempo = 0;      // quando è arrivato l'ultimo tempo dal player
let ultimaFine = 0;       // evita due «fine brano» di fila
let timer = 0;
let ritentativi = [];     // tentativi di avvio ancora in attesa
let audioPronto = false;  // l'audio è già stato acceso per questo brano
let attesaTocco = false;  // su iOS il brano aspetta un tocco per suonare
let trascinando = false;  // il dito è sulla barra e la sposta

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

/* Il video non c'è: l'iframe resta piccolo e trasparente, solo per l'audio. */
function posiziona() {
  const palco = $('#plStage');
  if (!palco) return;
  palco.style.left = '0px';
  palco.style.top = '0px';
  palco.style.width = PICCOLA[0] + 'px';
  palco.style.height = PICCOLA[1] + 'px';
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

/* Tempo scritto breve: 2:31, oppure 1:02:31 per le cose lunghe. */
function tempoTesto(s) {
  s = Math.max(0, Math.round(Number(s) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

/* frac: posizione mostrata sotto il dito mentre si trascina (0..1).
   Senza frac la barra prende la posizione vera del brano. */
function aggiornaBarra(frac) {
  if (trascinando && frac === undefined) return;
  const f = $('#plFill');
  const lungo = durata > 0 ? durata : Number(brano()?.dur) || 0;
  const parte = frac !== undefined ? frac : (lungo > 0 ? Math.min(1, tempo / lungo) : 0);
  const sec = frac !== undefined ? frac * lungo : tempo;
  if (f) f.style.width = (parte * 100).toFixed(1) + '%';
  const t = $('#plTime');
  if (t) t.textContent = tempoTesto(sec) + ' / ' + (lungo > 0 ? tempoTesto(lungo) : '—');
}

/* Spostati dentro il brano: frazione 0..1 della barra. */
function seek(frac) {
  const lungo = durata > 0 ? durata : Number(brano()?.dur) || 0;
  if (!coda.length || lungo <= 0) return;
  const sec = Math.max(0, Math.min(lungo - 2, frac * lungo));
  tempo = sec;
  ultimoTempo = Date.now();
  aggiornaBarra();
  cmd('seekTo', [sec, true]);
}

/* Avanza i secondi da soli mentre il player non manda aggiornamenti. */
function battito(acceso) {
  clearInterval(timer);
  timer = 0;
  if (acceso) {
    timer = setInterval(() => {
      if (stato === 1) {
        const adesso = Date.now();
        if (adesso - ultimoTempo > 1200) {
          tempo += (adesso - (ultimoTempo || adesso)) / 1000;
          ultimoTempo = adesso;
        }
        aggiornaBarra();
      }
    }, 500);
  }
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

/* ---------- comandi al player ---------- */

function cmd(func, args) {
  if (!tela || !tela.contentWindow) return;
  try {
    tela.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args: args || [] }), '*');
  } catch (e) {}
}

function ascolta() {
  if (!tela || !tela.contentWindow) return;
  try {
    tela.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 'panda', channel: 'widget' }), '*');
  } catch (e) {}
}

/* Il player a volte parte muto: l'audio si accende più volte, senza fretta. */
function audioAcceso() {
  cmd('unMute');
  cmd('setVolume', [100]);
}

/* I tentativi di avvio non devono ripartire dopo una pausa voluta. */
function fermaRitentativi() {
  ritentativi.forEach(id => clearTimeout(id));
  ritentativi = [];
}

/* Chiude il player per bene: ferma il brano, scarica la pagina interna,
   toglie il riquadro e svuota il palco. Dopo non resta niente. */
function distruggi() {
  fermaRitentativi();
  if (tela) {
    cmd('stopVideo');
    try { tela.src = 'about:blank'; } catch (e) {}
    try { tela.remove(); } catch (e) {}
  }
  tela = null;
  stato = -1;
  giro++;
  const palco = $('#plStage');
  if (palco) palco.replaceChildren();
}

function avvia(id) {
  const palco = $('#plStage');
  if (!palco) return;

  distruggi();
  const mio = giro;
  tempo = 0;
  durata = Number(brano()?.dur) || 0;
  ultimoTempo = 0;
  salti = 0;
  audioPronto = false;
  attesaTocco = IOS;
  stato = attesaTocco ? -1 : 3;   // fermo finché il tocco non lo fa partire

  const f = document.createElement('iframe');
  f.id = 'pandaFrame';
  f.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
  f.setAttribute('allowfullscreen', '');
  f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  f.src = EMBED + id + '?' + new URLSearchParams({
    autoplay: attesaTocco ? '0' : '1',
    mute: '0',
    controls: '0',
    playsinline: '1',
    rel: '0',
    modestbranding: '1',
    iv_load_policy: '3',
    disablekb: '1',
    fs: '0',
    enablejsapi: '1',
    origin: location.origin
  }).toString();

  palco.hidden = false;
  palco.replaceChildren(f);   // il palco ha solo il player nuovo
  tela = f;
  posiziona();
  scrivi();

  f.onload = () => {
    if (mio !== giro) return;
    ritentativi.push(setTimeout(() => {
      if (mio !== giro) return;
      ascolta();
      audioAcceso();
      if (!attesaTocco) cmd('playVideo');
    }, 220));
    ritentativi.push(setTimeout(() => {
      if (mio !== giro) return;
      ascolta();
    }, 900));
  };

  // Audio acceso e, se serve, avvio: anche quando il brano sta già suonando.
  [1200, 2400, 4000].forEach(ms => ritentativi.push(setTimeout(() => {
    if (mio !== giro) return;
    ascolta();
    if (attesaTocco) return;   // su iOS comanda il tocco
    audioAcceso();
    if (stato !== 1 && stato !== 3) cmd('playVideo');
  }, ms)));

  if (attesaTocco) avviso('Tocca la copertina per ascoltare');

  battito(true);
  annuncia();
}

/* ---------- messaggi dal player ---------- */

const STATI = [0, 1, 2, 3];   // fine, suona, pausa, in caricamento

window.addEventListener('message', e => {
  if (!tela) return;
  if (e.source !== tela.contentWindow) return;   // messaggio di un player già buttato
  if (!/^https:\/\/(www\.)?youtube(-nocookie)?\.com$/.test(e.origin || '')) return;

  let d;
  try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (err) { return; }
  if (!d) return;

  const codice = d.errorCode !== undefined ? d.errorCode
    : d.info && d.info.errorCode !== undefined ? d.info.errorCode
      : d.info && d.info.code !== undefined ? d.info.code : '';

  if (d.event === 'onError' || d.event === 'error' || (codice !== '' && codice !== null)) {
    rompi();
    return;
  }

  if (d.event === 'onReady' || d.event === 'initialDelivery') {
    ascolta();
    audioAcceso();
  }

  if (d.event === 'infoDelivery' && d.info) {
    if (typeof d.info.currentTime === 'number') {
      tempo = d.info.currentTime;
      ultimoTempo = Date.now();
    }
    if (typeof d.info.duration === 'number' && d.info.duration > 0) durata = d.info.duration;

    const s = STATI.includes(d.info.playerState) ? d.info.playerState : stato;
    if (s !== stato) {
      stato = s;
      segnaTasto();
      annuncia();
    }
    if (stato === 1) {
      salti = 0;
      if (!audioPronto) {
        audioPronto = true;
        audioAcceso();
        ritentativi.push(setTimeout(() => { if (tela) audioAcceso(); }, 700));
      }
    }
    if (stato === 0) prossimo(true);
    aggiornaBarra();
  }
});

/* Un errore di YouTube: salta il brano, con un limite. */
function rompi() {
  if (salti < 3 && at + 1 < coda.length) {
    salti++;
    avviso('Brano non disponibile: passo al successivo');
    at++;
    scrivi();
    avvia(coda[at].id);
    return;
  }
  avviso('Questo brano non si può riprodurre qui');
  stato = -1;
  segnaTasto();
}

/* ---------- comandi pubblici ---------- */

function play(lista, indice, opzioni) {
  const pulita = (Array.isArray(lista) ? lista : []).filter(t => t && t.id);
  if (!pulita.length) { avviso('Nessun brano da riprodurre'); return; }
  coda = pulita;
  at = Math.max(0, Math.min(Number(indice) || 0, coda.length - 1));
  sorgente = (opzioni && opzioni.label) || '';
  mostra(true);
  scrivi();
  annuncia();
  avvia(coda[at].id);   // dentro il tocco: il browser lascia partire l'audio
}

function prossimo(auto) {
  if (!coda.length) return;
  if (at + 1 < coda.length) {
    const adesso = Date.now();
    if (adesso - ultimaFine < 1200 && auto) return;
    ultimaFine = adesso;
    at++;
    scrivi();
    annuncia();
    avvia(coda[at].id);
    return;
  }
  if (auto) {
    annuncia();
    avviso('Fine della coda');
  }
}

function toggle() {
  if (!coda.length) return;
  fermaRitentativi();   // un tocco dell'utente ha sempre l'ultima parola
  if (!tela) { avvia(coda[at].id); return; }

  // Su iOS il primo tocco è quello che dà il suono: qui siamo dentro il gesto.
  if (attesaTocco) {
    attesaTocco = false;
    audioAcceso();
    cmd('playVideo');
    stato = 3;
    segnaTasto();
    annuncia();
    return;
  }
  if (stato === 1 || stato === 3) {
    cmd('pauseVideo');
    stato = 2;
  } else {
    cmd('unMute');
    cmd('setVolume', [100]);
    cmd('playVideo');
    stato = 3;
  }
  segnaTasto();
  annuncia();
}

function stop() {
  distruggi();
  attesaTocco = false;
  stato = -1;
  coda = [];
  at = 0;
  sorgente = '';
  tempo = 0;
  durata = 0;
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

  // Barra: si tocca o si trascina. Il riempimento segue il dito, il brano
  // salta quando il dito si alza. La diretta non si sposta.
  const barra = $('#plBar');
  if (barra) {
    const punto = e => {
      const r = barra.getBoundingClientRect();
      if (!r.width) return 0;
      return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    };
    const pronta = () => {
      const riquadro = $('#player');
      if (riquadro && riquadro.classList.contains('radio')) return false;
      return coda.length > 0;
    };

    barra.addEventListener('pointerdown', e => {
      if (!pronta()) return;
      trascinando = true;
      barra.classList.add('dragging');
      try { barra.setPointerCapture(e.pointerId); } catch (errore) {}
      aggiornaBarra(punto(e));
      e.preventDefault();
    });

    barra.addEventListener('pointermove', e => {
      if (!trascinando) return;
      aggiornaBarra(punto(e));
      e.preventDefault();
    });

    barra.addEventListener('pointerup', e => {
      if (!trascinando) return;
      const frac = punto(e);
      trascinando = false;
      barra.classList.remove('dragging');
      try { barra.releasePointerCapture(e.pointerId); } catch (errore) {}
      seek(frac);
    });

    // Dito tolto senza lasciare (chiamata, gesto di sistema): si torna al vero punto.
    barra.addEventListener('pointercancel', () => {
      if (!trascinando) return;
      trascinando = false;
      barra.classList.remove('dragging');
      aggiornaBarra();
    });
  }

  posiziona();
  segnaTasto();
}

export const player = {
  init,
  play,
  stop,
  toggle,
  seek,
  next: () => prossimo(false),
  current: () => (brano() ? String(brano().id) : '')
};
