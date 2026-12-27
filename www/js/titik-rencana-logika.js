/* Titik Rencana: logika murni (tanpa DOM). Dipakai layar Titik Rencana di dkpoint dan diuji
   dengan node --test (tests/titik-rencana). Ekspor UMD: module.exports atau window.TRLogika. */
(function (akar, buat) {
  if (typeof module === 'object' && module.exports) module.exports = buat();
  else akar.TRLogika = buat();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- Jarak dan proyeksi ---------- */
  const R_BUMI = 6371008.8;
  const rad = d => d * Math.PI / 180, der = r => r * 180 / Math.PI;

  function jarak(lat1, lon1, lat2, lon2) {
    const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R_BUMI * Math.asin(Math.sqrt(Math.min(1, h)));
  }

  // WGS84, rumus sama dengan Geo.dariTm di PetaActivity.kt
  const A = 6378137.0, F = 1 / 298.257223563, K0 = 0.9996;
  const E2 = F * (2 - F), EP2 = E2 / (1 - E2);

  function utmKeWgs(e, n, zona, selatan) {
    const lon0 = (zona - 1) * 6 - 180 + 3;
    const x = e - 500000, y = n - (selatan ? 10000000 : 0);
    const e4 = E2 * E2, e6 = e4 * E2;
    const mu = y / K0 / (A * (1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256));
    const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
    const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) +
      (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
    const n1 = A / Math.sqrt(1 - E2 * Math.sin(p1) ** 2);
    const t1 = Math.tan(p1) ** 2, c1 = EP2 * Math.cos(p1) ** 2;
    const r1 = A * (1 - E2) / (1 - E2 * Math.sin(p1) ** 2) ** 1.5;
    const d = x / (n1 * K0);
    const lat = p1 - (n1 * Math.tan(p1) / r1) * (d * d / 2 - (5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * d ** 4 / 24 +
      (61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) * d ** 6 / 720);
    const lon = rad(lon0) + (d - (1 + 2 * t1 + c1) * d ** 3 / 6 + (5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) * d ** 5 / 120) / Math.cos(p1);
    return { lat: der(lat), lon: der(lon) };
  }

  /* ---------- CSV titik rencana ---------- */
  function bacaCsvRencana(teks, opsi) {
    opsi = opsi || {};
    const galat = [];
    const baris = String(teks || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(b => b.trim());
    if (baris.length < 2) return { titik: [], galat: ['Berkas kosong atau hanya berisi judul kolom.'] };
    const pemisah = [';', '\t', ','].reduce((m, c) => (baris[0].split(c).length > baris[0].split(m).length ? c : m), ',');
    const pecah = b => b.split(pemisah).map(s => s.trim().replace(/^"|"$/g, ''));
    const kepala = pecah(baris[0]).map(s => s.toLowerCase());
    const cari = (...k) => {
      const i = kepala.findIndex(h => k.includes(h));
      return i >= 0 ? i : kepala.findIndex(h => k.some(x => h.includes(x)));
    };
    const iNama = cari('pal', 'nama', 'titik', 'kode', 'no');
    const iY = cari('lat', 'lintang', 'y', 'northing');
    const iX = cari('lon', 'lng', 'bujur', 'x', 'easting');
    const iKet = kepala.findIndex(h => h.startsWith('ket') || h === 'keterangan' || h === 'deskripsi');
    if (iY < 0 || iX < 0) return { titik: [], galat: ['Kolom koordinat tidak ditemukan (lat/lon atau X/Y).'] };

    const mentah = [];
    baris.slice(1).forEach((b, idx) => {
      const c = pecah(b);
      const x = parseFloat(String(c[iX] || '').replace(',', '.'));
      const y = parseFloat(String(c[iY] || '').replace(',', '.'));
      if (!isFinite(x) || !isFinite(y)) { galat.push('Baris ' + (idx + 2) + ': koordinat tidak terbaca.'); return; }
      mentah.push({ pal: (iNama >= 0 && c[iNama]) || ('T' + (idx + 1)), x, y, ket: iKet >= 0 ? (c[iKet] || '') : '' });
    });
    if (!mentah.length) return { titik: [], galat: galat.concat('Tidak ada baris koordinat yang valid.') };

    const utm = Math.abs(mentah[0].x) > 1000;
    if (utm && !opsi.zonaUtm) return { titik: [], galat: ['Koordinat UTM: pilih zona UTM dulu.'], perluZona: true };
    const titik = mentah.map(m => {
      const ll = utm ? utmKeWgs(m.x, m.y, opsi.zonaUtm, opsi.selatan !== false) : { lat: m.y, lon: m.x };
      return { pal: m.pal, lat: ll.lat, lon: ll.lon, ket: m.ket };
    });
    const lihat = {};
    titik.forEach(t => { if (lihat[t.pal]) galat.push('Nama titik ganda: ' + t.pal); lihat[t.pal] = true; });
    return { titik, galat };
  }

  return { jarak, utmKeWgs, bacaCsvRencana };
});
