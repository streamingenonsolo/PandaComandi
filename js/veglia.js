/* Schermo sempre acceso (Screen Wake Lock).
   Lo schermo resta acceso finché la pagina si vede: in auto basta un'occhiata
   per leggere i comandi, senza toccare il telefono.
   La scelta vale per questo telefono (localStorage), non per l'account.
   Di serie è acceso; si spegne da Auto → Opzioni. */

const CHIAVE = 'pandacomandi-veglia-v1';

const supportato = () => !!(navigator.wakeLock && navigator.wakeLock.request);

let scelto = true;      // la scelta dell'utente
let sentinella = null;  // il permesso che il browser ci ha dato
let errore = '';
let tentato = false;    // l'utente ha già toccato l'interruttore


function leggi() {
  try {
    const v = localStorage.getItem(CHIAVE);
    return v === null ? true : v === '1';   // mai salvato: acceso
  } catch (e) {
    return true;
  }
}

function salva() {
  try { localStorage.setItem(CHIAVE, scelto ? '1' : '0'); } catch (e) {}
}

/* Chiede lo schermo acceso al browser. Può rifiutare: batteria scarica,
   pagina non visibile, browser senza il permesso. In quei casi si riprova
   al prossimo ritorno in primo piano. */
async function chiedi() {
  if (!scelto || !supportato()) return;
  if (document.visibilityState !== 'visible') return;   // da nascosta il browser rifiuta
  if (sentinella && !sentinella.released) return;
  try {
    const s = await navigator.wakeLock.request('screen');
    sentinella = s;
    errore = '';
    s.addEventListener('release', () => {
      if (sentinella === s) sentinella = null;   // tolto dal browser: si richiede
    });
  } catch (err) {
    sentinella = null;
    errore = (err && err.message) || 'richiesta rifiutata';
  }
}

async function rilascia() {
  const s = sentinella;
  sentinella = null;
  if (s) { try { await s.release(); } catch (e) {} }
}

export const veglia = {
  get attivo() { return scelto; },
  get errore() { return errore; },

  /* Il messaggio si mostra solo dopo un tocco dell'utente: all'avvio
     l'app non deve sembrare rotta. */
  get avviso() { return tentato ? errore : ''; },
  get supportato() { return supportato(); },

  /* Scrive la scelta e la applica subito. True = schermo acceso. */
  async imposta(su) {
    tentato = true;
    scelto = !!su;
    salva();
    if (scelto) await chiedi();
    else await rilascia();
  },

  toggle() {
    return this.imposta(!scelto);
  },

  /* Il browser toglie il permesso quando la pagina va in secondo piano:
     al ritorno si richiede, se la scelta è ancora accesa. */
  init() {
    scelto = leggi();
    const riprova = () => { if (scelto) chiedi(); };
    document.addEventListener('visibilitychange', riprova);
    window.addEventListener('focus', riprova);
    document.addEventListener('pointerdown', riprova, true);
    chiedi();
  }
};
