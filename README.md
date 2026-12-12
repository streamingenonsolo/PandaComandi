# PandaComandi

Comandi remoti per PandaDrive, come PWA. Dal telefono cambi playlist, preferiti
e radio; i dati stanno nello stesso documento Firestore di PandaDrive.

- Sito: https://streamingenonsolo.github.io/PandaComandi/
- Accesso: lo stesso account Firebase di PandaDrive, oppure «Continua in demo».

## File

| File | Cosa fa |
| --- | --- |
| `index.html` | pagina unica, icone, avvio del service worker |
| `js/app.js` | tutte le schermate: Playlist, Cerca, Preferiti, Radio, Auto |
| `js/youtube.js` | ricerca su YouTube, cache di 48 ore, filtro di mix e compilation |
| `js/quota.js` | conteggio delle unità YouTube, sommate a quelle di PandaDrive |
| `js/store.js` | dati su Firestore, o `localStorage` in demo |
| `js/player.js` | barra della musica: un iframe di YouTube, solo audio |
| `js/radio.js` | barra delle radio: un elemento audio |
| `js/veglia.js` | opzione «schermo sempre acceso» (Screen Wake Lock) |
| `sw.js` | cache dei file dell'app, si riallinea dalla `?v=` di `app.js` |
| `css/app.css`, `css/player.css` | stili |
| `tools/` | script di manutenzione: versioni e controlli |

## Versioni dei file (importante)

Ogni file statico ha una `?v=` nell'indirizzo. Se una `?v=` resta vecchia, il
service worker serve il file vecchio e la modifica non si vede.

Dopo aver cambiato un file in `js/` o `css/`, dalla cartella di PandaComandi:

    npm run versioni

Lo script scrive in ogni `?v=` un'impronta del contenuto del file, in
`index.html` e negli `import` dei moduli. Si può lanciare quante volte vuoi.

## Controlli

    npm run controlla

Controlla la sintassi di ogni modulo, che gli `import` puntino a file esistenti e
che le `?v=` siano allineate al contenuto. Non apre un browser: prima di
pubblicare conviene aprire la pagina e guardare la console.

## Prova in locale

    py -3 -m http.server 8733 --bind 127.0.0.1

Poi apri http://127.0.0.1:8733/ .

GitHub Pages impiega da uno a due minuti dopo il push.
