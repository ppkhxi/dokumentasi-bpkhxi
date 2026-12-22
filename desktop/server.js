/* Server statis lokal untuk jendela spacedkpoint.
 *
 * Aplikasi space/ aslinya dilayani Cloudflare Pages; di desktop berkasnya dibaca
 * dari folder space/ lewat 127.0.0.1 (bukan file://) supaya fetch relatif,
 * Worker, blob, localStorage, dan sesi MEGA bekerja seperti di peramban.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

// Sama dengan aturan Cloudflare di space/_headers, tanpa frame-ancestors.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://server.arcgisonline.com https://*.arcgisonline.com https://mt0.google.com https://mt1.google.com https://mt2.google.com https://mt3.google.com",
  "media-src 'self' blob:",
  "connect-src 'self' https://tile.openstreetmap.org https://mt0.google.com https://mt1.google.com https://mt2.google.com https://mt3.google.com https://text.pollinations.ai https://cdn.jsdelivr.net https://*.mega.nz https://*.mega.co.nz https://*.mega.io https://*.userstorage.mega.co.nz https://*.userstorage.mega.nz https://g.api.mega.co.nz https://*.api.mega.co.nz",
  "worker-src 'self' blob:"
].join('; ');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.pbf': 'application/x-protobuf',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function kirim(res, kode, tipe, isi, tambahan) {
  res.writeHead(kode, Object.assign({
    'Content-Type': tipe,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy': CSP
  }, tambahan));
  res.end(isi);
}

// CSP diambil dari _headers folder aktif (bisa berubah lewat pembaruan tampilan), cadangan: CSP di atas.
const cacheCsp = new Map();
function cspDari(akar) {
  if (cacheCsp.has(akar)) return cacheCsp.get(akar);
  let csp = CSP;
  try {
    const baris = fs.readFileSync(path.join(akar, '_headers'), 'utf8').split(/\r?\n/).find(b => /^\s*Content-Security-Policy:/i.test(b));
    if (baris) csp = baris.replace(/^\s*Content-Security-Policy:\s*/i, '').split(';').map(x => x.trim()).filter(x => x && !/^frame-ancestors/i.test(x)).join('; ');
  } catch (_) {}
  cacheCsp.set(akar, csp);
  return csp;
}

// root: jalur folder, atau fungsi yang mengembalikan jalur folder aktif.
function createServer(root) {
  const server = http.createServer((req, res) => {
    const akar = path.resolve(typeof root === 'function' ? root() : root);
    const CSP = cspDari(akar);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      kirim(res, 405, 'text/plain; charset=utf-8', 'Metode tidak didukung');
      return;
    }
    let jalur;
    try {
      jalur = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    } catch (_) {
      kirim(res, 400, 'text/plain; charset=utf-8', 'Alamat tidak valid');
      return;
    }
    if (jalur.endsWith('/')) jalur += 'index.html';
    const berkas = path.resolve(akar, '.' + jalur);
    if (berkas !== akar && !berkas.startsWith(akar + path.sep)) {
      kirim(res, 403, 'text/plain; charset=utf-8', 'Akses ditolak');
      return;
    }
    fs.stat(berkas, (err, st) => {
      if (err || !st.isFile()) {
        kirim(res, 404, 'text/plain; charset=utf-8', 'Tidak ditemukan');
        return;
      }
      const ext = path.extname(berkas).toLowerCase();
      const tipe = MIME[ext] || 'application/octet-stream';
      // HTML/JSON tidak di-cache: pembaruan aplikasi langsung terlihat.
      const cache = ext === '.html' || ext === '.json' ? 'no-store' : 'public, max-age=3600';
      res.writeHead(200, {
        'Content-Type': tipe,
        'Content-Length': st.size,
        'Cache-Control': cache,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Content-Security-Policy': CSP
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const aliran = fs.createReadStream(berkas);
      aliran.on('error', () => res.destroy());
      aliran.pipe(res);
    });
  });
  return server;
}

module.exports = { createServer, CSP };
