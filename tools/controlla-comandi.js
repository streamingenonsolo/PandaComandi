#!/usr/bin/env node
// Controllo di PandaComandi, senza browser:
//  - sintassi di ogni modulo (copiati in .mjs e passati a `node --check`);
//  - ogni `import` punta a un file che esiste;
//  - ogni `?v=` in index.html e negli import combacia col contenuto del file,
//    così il service worker non serve una versione vecchia.
//
//   node scripts/controlla-comandi.js
//   npm run check:comandi
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ROOT, assets } = require('./cache-bust-comandi.js');

const JS = path.join(ROOT, 'js');
const problemi = [];

/* 1. sintassi: i .js sono moduli, quindi la copia si chiama .mjs */
function controllaSintassi() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'comandi-check-'));
  try {
    for (const name of fs.readdirSync(JS)) {
      if (!name.endsWith('.js')) continue;
      const copia = path.join(temp, name.replace(/\.js$/, '.mjs'));
      fs.copyFileSync(path.join(JS, name), copia);
      try {
        execFileSync(process.execPath, ['--check', copia], { stdio: 'pipe' });
      } catch (err) {
        const testo = String(err.stderr || err.message || '').split('\n').slice(0, 3).join(' ');
        problemi.push(`sintassi: js/${name} — ${testo}`);
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

/* 2. gli import devono esistere */
function controllaImport() {
  for (const name of fs.readdirSync(JS)) {
    if (!name.endsWith('.js')) continue;
    const testo = fs.readFileSync(path.join(JS, name), 'utf8');
    for (const m of testo.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;                 // pacchetti: non li usiamo
      const pulito = spec.split('?')[0];
      if (!fs.existsSync(path.join(JS, pulito))) {
        problemi.push(`import mancante: js/${name} → ${spec}`);
      }
    }
  }
}

/* 3. le ?v= devono combaciare col contenuto */
function controllaVersioni() {
  const hashes = assets();
  const file = [path.join(ROOT, 'index.html'), ...fs.readdirSync(JS)
    .filter(n => n.endsWith('.js'))
    .map(n => path.join(JS, n))];

  for (const percorso of file) {
    const testo = fs.readFileSync(percorso, 'utf8');
    const corto = path.relative(ROOT, percorso).replace(/\\/g, '/');
    for (const m of testo.matchAll(/([A-Za-z0-9_./-]+\.(?:js|css))\?v=([^"'\s>]+)/g)) {
      const rel = path.posix.normalize(m[1].replace(/^\.\//, ''));
      const atteso = hashes[rel];
      if (!atteso) continue;                               // file fuori da css/ e js/
      if (atteso !== m[2]) problemi.push(`versione vecchia: ${corto} chiede ${rel}?v=${m[2]}, il file vale ${atteso}`);
    }
  }
}

controllaSintassi();
controllaImport();
controllaVersioni();

if (problemi.length) {
  console.log('problemi trovati:');
  for (const p of problemi) console.log(' - ' + p);
  console.log('\nSistema e rilancia: npm run cache:comandi');
  process.exit(1);
}

console.log('PandaComandi: sintassi ok, import ok, versioni allineate');
