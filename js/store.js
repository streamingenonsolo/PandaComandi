import { firebaseConfig, IS_CONFIGURED, ROOT } from './firebase-config.js?v=10c2e541';

const CDN = 'https://www.gstatic.com/firebasejs/10.12.2';
const DEMO_KEY = 'pandacomandi-demo-v1';
const MAX_BYTES = 900 * 1024; // il limite Firestore per documento è 1 MiB

export function emptyData() {
  return {
    rev: 0,
    updatedAt: 0,
    settings: {
      volume: 80,             // scritto dall'auto, qui è di sola lettura
      radioShowInfo: true,
      weather: { label: '', lat: null, lon: null }   // meteo scritto dall'auto (sola lettura)
    },
    playlists: {},   // id -> { name, trk:[trackId], createdAt, deletedAt? }
    tracks: {},      // trackId -> { title, artist, dur, thumb }  (ex db.tmap)
    moved: {},       // vecchioId -> nuovoId: brani che hanno cambiato link
    favorites: [],   // [trackId]
    history: [],     // [trackId] ultimi ascoltati in auto (max 60, scritti da PandaDrive)
    radioFavs: [],   // [stationId] radio preferite, condivise con PandaDrive
    stations: [],    // [{ id, name, url, logo }] radio aggiunte qui
    catalog: [],     // [{ id, name, url, logo }] radio che PandaDrive ha già
    // quota YouTube di oggi (giorno del Pacifico), divisa per app:
    // `drive` la scrive PandaDrive, `comandi` la scrive questo programma.
    quota: { day: '', drive: { search: 0, units: 0 }, comandi: { search: 0, units: 0 } }
  };
}

export function normalize(raw) {
  const out = emptyData();
  if (!raw || typeof raw !== 'object') return out;
  out.rev = Number(raw.rev) || 0;
  out.updatedAt = Number(raw.updatedAt) || 0;
  if (raw.settings && typeof raw.settings === 'object') {
    /* Solo i valori condivisi: le vecchie impostazioni d'avvio non tornano più
       nel documento, così la sezione «all'accensione» sparisce per davvero. */
    const s = raw.settings;
    if (Number.isFinite(Number(s.volume))) out.settings.volume = Math.max(0, Math.min(100, Math.round(Number(s.volume))));
    if (typeof s.radioShowInfo === 'boolean') out.settings.radioShowInfo = s.radioShowInfo;
    if (s.weather && typeof s.weather === 'object') {
      out.settings.weather = {
        label: String(s.weather.label || ''),
        lat: s.weather.lat == null ? null : Number(s.weather.lat),
        lon: s.weather.lon == null ? null : Number(s.weather.lon)
      };
    }
  }
  if (raw.playlists && typeof raw.playlists === 'object') out.playlists = raw.playlists;
  if (raw.tracks && typeof raw.tracks === 'object') out.tracks = raw.tracks;
  if (raw.moved && typeof raw.moved === 'object') out.moved = raw.moved;
  if (Array.isArray(raw.favorites)) out.favorites = raw.favorites.filter(id => typeof id === 'string' && id);
  if (Array.isArray(raw.history)) out.history = raw.history.filter(id => typeof id === 'string' && id).slice(0, 60);
  if (Array.isArray(raw.radioFavs)) out.radioFavs = raw.radioFavs.filter(id => typeof id === 'string' && id);
  if (Array.isArray(raw.stations)) out.stations = raw.stations.filter(s => s && typeof s.url === 'string' && s.url);
  if (Array.isArray(raw.catalog)) out.catalog = raw.catalog.filter(s => s && typeof s.url === 'string' && s.url);
  if (raw.quota && typeof raw.quota === 'object') {
    const side = s => ({
      search: Math.max(0, Math.round(Number(s && s.search) || 0)),
      units: Math.max(0, Math.round(Number(s && s.units) || 0))
    });
    const q = raw.quota;
    out.quota = {
      day: String(q.day || ''),
      drive: side(q.drive),
      comandi: side(q.comandi)
    };
  }
  return out;
}

export function newId(prefix = 'p') {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function parseYouTubeId(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/|\/live\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : '';
}

export function thumbFor(id) {
  return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : '';
}

export const store = {
  mode: 'demo',        // 'demo' | 'cloud'
  ready: false,
  error: '',
  user: null,
  uid: null,
  data: emptyData(),

  _fb: null,
  _unsub: null,
  _subs: new Set(),
  _coda: Promise.resolve(),   // un salvataggio alla volta: meno conflitti con l'altra app
  ultimaFallita: null,        // ultima modifica non salvata, pronta per «Riprova»

  onChange(fn) {
    this._subs.add(fn);
    return () => this._subs.delete(fn);
  },

  _emit() {
    for (const fn of [...this._subs]) {
      try { fn(this); } catch (err) { console.error(err); }
    }
  },

  get needsLogin() {
    return this.mode === 'cloud' && IS_CONFIGURED && !this.uid;
  },

  async init() {
    if (!IS_CONFIGURED) {
      this.mode = 'demo';
      this._loadDemo();
      this.ready = true;
      this._emit();
      return;
    }

    this.mode = 'cloud';
    try {
      const [appMod, authMod, dbMod] = await Promise.all([
        import(`${CDN}/firebase-app.js`),
        import(`${CDN}/firebase-auth.js`),
        import(`${CDN}/firebase-firestore.js`)
      ]);

      const app = appMod.initializeApp(firebaseConfig);
      const auth = authMod.getAuth(app);
      const db = dbMod.getFirestore(app);
      this._fb = { app, auth, db, a: authMod, m: dbMod };

      authMod.onAuthStateChanged(auth, user => {
        this.user = user ? { uid: user.uid, email: user.email || '' } : null;
        this.uid = user ? user.uid : null;
        if (user) this._attach();
        else {
          if (this._unsub) { try { this._unsub(); } catch (e) {} this._unsub = null; }
          this.data = emptyData();
        }
        this.ready = true;
        this._emit();
      });
    } catch (err) {
      this.error = 'Firebase non raggiungibile: ' + (err && err.message ? err.message : err);
      this.ready = true;
      this._emit();
    }
  },

  _attach() {
    if (!this._fb) return;
    if (this._unsub) { try { this._unsub(); } catch (e) {} }
    const { db, m } = this._fb;
    const ref = m.doc(db, ROOT, this.uid);
    this._unsub = m.onSnapshot(ref, snap => {
      this.data = snap.exists() ? normalize(snap.data()) : emptyData();
      this.error = '';
      this.ready = true;
      this._emit();
    }, err => {
      this.error = 'Lettura non riuscita: ' + err.message + ' (controlla le regole Firestore)';
      this._emit();
    });
  },

  /* Mutazione atomica: in cloud usa una transazione, in demo scrive in locale.
     I salvataggi di questa app vanno uno alla volta: due transazioni aperte
     insieme leggono la stessa versione del documento e Firestore deve
     ripeterne una (il 400 in console). In fila non succede.
     Restituisce true se il dato è salvato, false se è andato perso. */
  async save(fn) {
    if (typeof fn !== 'function') return false;
    const esegui = () => this._salva(fn);
    const job = this._coda.then(esegui, esegui);
    this._coda = job.then(() => {}, () => {});
    return job;
  },

  /* Riprova l'ultima modifica non salvata. */
  async riprova() {
    const fn = this.ultimaFallita;
    if (!fn) return false;
    return this.save(fn);
  },

  async _salva(fn) {
    if (this.mode === 'demo' || !this._fb || !this.uid) {
      const next = normalize(JSON.parse(JSON.stringify(this.data)));
      fn(next);
      next.rev = (next.rev || 0) + 1;
      next.updatedAt = Date.now();
      this.data = next;
      try { localStorage.setItem(DEMO_KEY, JSON.stringify(next)); } catch (e) {}
      this.ultimaFallita = null;
      this._emit();
      return true;
    }

    const { db, m } = this._fb;
    const ref = m.doc(db, ROOT, this.uid);
    try {
      await m.runTransaction(db, async tx => {
        const snap = await tx.get(ref);
        const next = snap.exists() ? normalize(snap.data()) : emptyData();
        fn(next);
        next.rev = (next.rev || 0) + 1;
        next.updatedAt = Date.now();
        const payload = JSON.parse(JSON.stringify(next));
        const size = new Blob([JSON.stringify(payload)]).size;
        if (size > MAX_BYTES) {
          throw new Error(`dati troppo grandi (${Math.round(size / 1024)} KB, limite 900 KB)`);
        }
        tx.set(ref, payload);
      });
      this.error = '';
      this.ultimaFallita = null;
      return true;
    } catch (err) {
      /* Firestore ripete da solo la transazione quando un altro dispositivo
         scrive nello stesso momento; se arriva qui, i tentativi sono finiti
         e la modifica non è nel documento: la teniamo per «Riprova». */
      this.error = 'Modifica non salvata: ' + (err && err.message ? err.message : err);
      this.ultimaFallita = fn;
      this._emit();
      return false;
    }
  },

  async signIn(email, password) {
    if (!this._fb) throw new Error('Firebase non configurato');
    this.error = '';
    await this._fb.a.signInWithEmailAndPassword(this._fb.auth, email, password);
  },

  async signOut() {
    if (this._fb && this.uid) {
      await this._fb.a.signOut(this._fb.auth);
      return;
    }
    this.resetDemo();
  },

  startDemo() {
    this.mode = 'demo';
    this.uid = null;
    this.user = null;
    this._loadDemo();
    this.ready = true;
    this._emit();
  },

  resetDemo() {
    this.mode = 'demo';
    this.uid = null;
    this.user = null;
    try { localStorage.removeItem(DEMO_KEY); } catch (e) {}
    this.data = emptyData();
    this.ready = true;
    this._emit();
  },

  _loadDemo() {
    try {
      const raw = localStorage.getItem(DEMO_KEY);
      if (raw) this.data = normalize(JSON.parse(raw));
    } catch (e) {}
  }
};
