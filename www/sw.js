/* Service worker Portal Dokumentasi dkpoint
   Strategi: cache-first untuk berkas aplikasi, dengan pembaruan di latar
   belakang. Foto TIDAK disimpan di sini — foto ada di IndexedDB. */

const VERSI = 'dkpoint-v4.26.1-apk';
const CACHE_TILES = 'dkpoint-tiles-v2';
const MAKS_TILE = 1200;   // simpan lebih banyak tile basemap agar area kerja tetap bisa dibuka offline berhari-hari

async function batasiCache(nama, maks) {
  const c = await caches.open(nama);
  const kunci = await c.keys();
  if (kunci.length > maks) {
    await Promise.all(kunci.slice(0, kunci.length - maks).map(k => c.delete(k)));
  }
}
const BERKAS = [
  './',
  './index.html',
  './css/app.css',
  './css/baru.css?v=4.26.1',
  './admin.html',
  './flyout.html',
  './privasi.html',
  './periksa.html',
  './peta.js',
  './js/util.js',
  './js/video.js',
  './js/security.js',
  './js/exif-gps.js',
  './js/shp.min.js',
  './js/leaflet.js',
  './js/leaflet.css',
  './js/maplibre-gl.css',
  './js/maplibre-gl.js',
  './js/leaflet-maplibre-gl.js',
  './js/megajs.umd.js',
  './js/mega-engine.js',
  './js/titik-rencana-logika.js',
  './js/titik-rencana.js',
  './js/ptt.js?v=4.26.1',
  './js/pdf.js',
  './js/jspdf.umd.min.js',
  './js/pdf.worker.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-96.png',
  './icons/logo-dokumentasi.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSI)
      .then(c => c.addAll(BERKAS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(k => Promise.all(k.filter(n => n !== VERSI && n !== CACHE_TILES).map(n => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1. Tile Peta & CDN Eksternal: Cache-First agar peta tetap tampil saat offline di hutan/lapangan
  const isTile = (url.hostname.includes('google.com') && url.pathname.includes('/vt')) ||
                 url.hostname.includes('openstreetmap.org') ||
                 url.hostname.includes('arcgisonline.com');
  const isCdn = url.hostname.includes('unpkg.com') || url.hostname.includes('cdnjs.cloudflare.com');

  if (isTile || isCdn) {
    e.respondWith(
      caches.open(CACHE_TILES).then(cache => {
        return cache.match(req).then(cached => {
          if (cached) return cached;
          return fetch(req).then(networkRes => {
            if (networkRes && (networkRes.status === 200 || networkRes.type === 'opaque')) {
              cache.put(req, networkRes.clone()).then(() => {
                // Pangkas hanya sesekali supaya tidak membaca seluruh cache di setiap tile
                if (Math.random() < 0.05) batasiCache(CACHE_TILES, MAKS_TILE);
              });
            }
            return networkRes;
          }).catch(() => cached);
        });
      })
    );
    return;
  }

  if (url.origin !== location.origin) return;

  // Navigasi: coba jaringan dulu supaya versi baru cepat terpakai,
  // jatuh ke cache kalau sedang offline.
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then(res => {
          if (res.ok && (url.pathname === '/' || url.pathname === '/index.html')) {
            const salinan = res.clone();
            caches.open(VERSI).then(c => c.put('./index.html', salinan));
          }
          return res;
        })
        .catch(() => caches.match('./index.html').then(r => r || caches.match('./')))
    );
    return;
  }

  // Aset lain: cache dulu, perbarui diam-diam di latar belakang.
  e.respondWith(
    caches.match(req).then(tersimpan => {
      const jaringan = fetch(req)
        .then(res => {
          if (res && res.status === 200) {
            const salinan = res.clone();
            caches.open(VERSI).then(c => c.put(req, salinan));
          }
          return res;
        })
        .catch(() => tersimpan);
      return tersimpan || jaringan;
    })
  );
});
