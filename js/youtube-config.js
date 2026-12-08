/* ------------------------------------------------------------------
   CHIAVE YOUTUBE DATA API v3
   ------------------------------------------------------------------
   È la stessa chiave già usata da PandaDrive in www/index.html
   (const DEFAULT_KEY): la ricerca è gratuita fino a 10.000 unità al
   giorno, e ogni ricerca ne costa 100 → circa 100 ricerche/giorno.

   Consiglio: in Google Cloud Console → API e servizi → Credenziali →
   la tua chiave → "Restrizioni applicazioni" aggiungi i siti da cui la
   usi (es. https://tuo-dominio e http://127.0.0.1:8733). Se la chiave
   ha restrizioni HTTP referrer che non includono il sito, la ricerca
   risponde con un errore 403 e l'app te lo mostra.
   ------------------------------------------------------------------ */

export const YOUTUBE_API_KEY = 'AIzaSyC9kptOHhxQXXl6_F_a22SJ19HE4OJelok';
