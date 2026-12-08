/* ------------------------------------------------------------------
   CONFIGURAZIONE FIREBASE
   ------------------------------------------------------------------
   Prendi i valori da:
   Console Firebase (https://console.firebase.google.com)
   → Impostazioni progetto (ingranaggio) → "Le tue app"
   → app Web  </>  →  "Configurazione SDK" →  Configurazione SDK

   Prima di incollare, nella console assicurati di avere:
   1) Firestore Database creato (Build → Firestore Database → Crea database)
   2) Authentication → Sign-in method → "Email/Password" ABILITATO
   3) Authentication → Users → "Aggiungi utente" (email + password)
      → sono le stesse credenziali che userai qui e nell'app in auto.
   4) Regole Firestore incollate da firestore.rules (solo il tuo utente
      può leggere e scrivere il documento).

   Questi valori NON sono segreti (la apiKey web di Firebase è pubblica):
   la sicurezza vera la fanno le regole + l'utente autenticato.
   ------------------------------------------------------------------ */

export const firebaseConfig = {
  apiKey: "AIzaSyAaBM9gAoCZ0GoOZDUlO8sEXUYhW-zPsfE",
  authDomain: "pandadrive-29284.firebaseapp.com",
  projectId: "pandadrive-29284",
  storageBucket: "pandadrive-29284.firebasestorage.app",
  messagingSenderId: "463860306066",
  appId: "1:463860306066:web:884af0ea0cac2d9c97d64b"
};

/* Documento condiviso: pandadrive/{uid} — l'auto legge e scrive lo stesso. */
export const ROOT = "pandadrive";

/* true solo quando apiKey e projectId sono stati compilati. */
export const IS_CONFIGURED = Boolean(
  firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId
);
