#!/usr/bin/env node
// Allinea le `?v=` di PandaComandi con il contenuto dei file: in index.html e
// negli `import` dei moduli. Idempotente: un file che non cambia non prende
// una versione nuova.
//
//   node scripts/cache-bust-comandi.js
//   npm run cache:comandi
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');

const hash8 = text => crypto.createHash('md5').update(text).digest('hex').slice(0, 8);
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// { 'css/app.css': 'a1b2c3d4', 'js/app.js': ... }
function assets() {
  const out = {};
  for (const sub of ['css', 'js']) {
    const dir = path.join(ROOT, sub);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (!/\.(css|js)$/.test(name)) continue;
      const rel = sub + '/' + name;
      out[rel] = hash8(fs.readFileSync(path.join(dir, name)));
    }
  }
  return out;
}

// index.html: solo i file già scritti con una `?v=`.
function reIndex(text, hashes) {
  let out = text;
  for (const rel of Object.keys(hashes)) {
    out = out.replace(new RegExp(escapeRe(rel) + '\\?v=[^"\']+', 'g'), rel + '?v=' + hashes[rel]);
  }
  return out;
}

// Moduli: gli import usano il percorso relativo, es. './veglia.js?v=3'.
function reImports(text, hashes) {
  let out = text;
  for (const rel of Object.keys(hashes)) {
    if (!rel.startsWith('js/')) continue;
    const base = rel.slice(3);                       // 'veglia.js'
    const nome = escapeRe(base.replace(/\.js$/, ''));
    const re = new RegExp('(\\./)' + nome + '\\.js\\?v=[^\'"]+', 'g');
    out = out.replace(re, '$1' + base + '?v=' + hashes[rel]);
  }
  return out;
}

function scriviIndex(hashes) {
  const file = path.join(ROOT, 'index.html');
  const prima = fs.readFileSync(file, 'utf8');
  const dopo = reIndex(prima, hashes);
  if (dopo !== prima) fs.writeFileSync(file, dopo);
  return dopo !== prima;
}

function scriviModuli(hashes) {
  const cambiati = [];
  const dir = path.join(ROOT, 'js');
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.js')) continue;
    const file = path.join(dir, name);
    const prima = fs.readFileSync(file, 'utf8');
    const dopo = reImports(prima, hashes);
    if (dopo !== prima) {
      fs.writeFileSync(file, dopo);
      cambiati.push('js/' + name);
    }
  }
  return cambiati;
}

/* Un giro solo non basta: cambiare la `?v=` dentro app.js cambia il contenuto
   di app.js, quindi il suo valore va ricalcolato. Si ripete finché è fermo. */
function run() {
  const cambiati = [];
  let hashes = assets();
  for (let giro = 0; giro < 6; giro++) {
    const prima = JSON.stringify(hashes);
    if (scriviIndex(hashes)) cambiati.push('index.html');
    cambiati.push(...scriviModuli(hashes));
    hashes = assets();
    if (JSON.stringify(hashes) === prima) break;
  }
  const unici = [...new Set(cambiati)];
  console.log(unici.length ? 'versioni aggiornate in: ' + unici.join(', ') : 'versioni già allineate');
  return unici;
}

if (require.main === module) run();

module.exports = { ROOT, assets, reIndex, reImports, run };
