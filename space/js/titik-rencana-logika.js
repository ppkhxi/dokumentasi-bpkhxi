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

  /* ---------- Koordinat hasil GNSS (CSV, GeoJSON, KML, GPX, SHP) ---------- */
  const JAUH_GNSS = 100, DEKAT_GNSS = 25, SALAH_GNSS = 5000;
  // Menerima 541000.30, 541000,30, 541.000,30, dan 541,000.30.
  function angkaGnss(v) {
    if (typeof v === 'number') return v;
    let s = String(v === null || v === undefined ? '' : v).trim().replace(/\s/g, '');
    if (!/^[-+]?[\d.,]+(e[-+]?\d+)?$/i.test(s)) return NaN;
    const k = s.lastIndexOf(','), t = s.lastIndexOf('.');
    if (k >= 0 && t >= 0) s = k > t ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (k >= 0) s = s.split(',').length > 2 ? s.replace(/,/g, '') : s.replace(',', '.');
    else if (s.split('.').length > 2) s = s.replace(/\./g, '');
    return parseFloat(s);
  }
  const normPal = v => String(v === null || v === undefined ? '' : v).toUpperCase().replace(/[^A-Z0-9]+/g, '').replace(/^([A-Z]+)0+(?=\d)/, '$1');
  const KOLOM_PAL = /^(no|nomor|no_?pal|nomor_?pal|pal|nama|name|point|titik|kode|id|label)$/i;

  // Semua pembaca berkas menghasilkan bentuk ini: [{x, y, p: {kolom: nilai}}]; x/y boleh derajat atau UTM.
  function bacaCsvGnss(teks) {
    const baris = String(teks || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(b => b.trim());
    if (baris.length < 2) throw new Error('Berkas kosong atau hanya berisi judul kolom.');
    const pemisah = [';', '\t', ','].reduce((m, c) => (baris[0].split(c).length > baris[0].split(m).length ? c : m), ',');
    const pecah = b => {
      const h = []; let s = '', kutip = false;
      for (const c of b) { if (c === '"') kutip = !kutip; else if (c === pemisah && !kutip) { h.push(s.trim()); s = ''; } else s += c; }
      h.push(s.trim()); return h;
    };
    const kepala = pecah(baris[0]), kecil = kepala.map(k => k.toLowerCase());
    const cari = n => kecil.findIndex(k => n.includes(k.replace(/\s*\(.*\)$/, '')));
    const iX = cari(['x', 'easting', 'timur', 'east', 'e', 'lon', 'long', 'lng', 'longitude', 'bujur', 'x_coord', 'point_x', 'koordinat x']);
    const iY = cari(['y', 'northing', 'utara', 'north', 'n', 'lat', 'latitude', 'lintang', 'y_coord', 'point_y', 'koordinat y']);
    if (iX < 0 || iY < 0) throw new Error('CSV perlu baris judul dengan kolom nomor pal, X, dan Y (atau lat dan lon).');
    return baris.slice(1).map(b => {
      const c = pecah(b), p = {};
      kepala.forEach((k, i) => { if (i !== iX && i !== iY) p[k] = c[i] || ''; });
      return { x: angkaGnss(c[iX]), y: angkaGnss(c[iY]), p };
    });
  }
  function bacaGeojsonGnss(gj) {
    const L_ = Array.isArray(gj) ? gj : [gj], hasil = [];
    L_.forEach(g => ((g && g.features) || (g && g.type === 'Feature' ? [g] : [])).forEach(f => {
      const m = f && f.geometry; if (!m || !m.coordinates) return;
      (m.type === 'Point' ? [m.coordinates] : m.type === 'MultiPoint' ? m.coordinates : []).forEach(c => hasil.push({ x: +c[0], y: +c[1], p: f.properties || {} }));
    }));
    return hasil;
  }

  // Mencocokkan titik ukur ke titik rencana: lewat nomor pal, atau lewat tempat (<= 25 m) bila tanpa nomor.
  function cocokkanGnss(mentah, rencana) {
    const T = (rencana || []).filter(t => t && isFinite(t.lat) && isFinite(t.lon));
    const A_ = (mentah || []).filter(m => isFinite(m.x) && isFinite(m.y));
    if (!A_.length) throw new Error('Tidak ada titik koordinat di berkas itu.');
    if (!T.length) throw new Error('Rencana titik belum ada.');
    const perPal = {}; T.forEach(t => { perPal[normPal(t.pal)] = t; });
    const derajat = A_.every(m => Math.abs(m.x) <= 180 && Math.abs(m.y) <= 90);
    const olah = ubah => {
      const H = new Map(), lain = []; let ganda = 0;
      A_.forEach(m => {
        const ll = ubah(m); if (!isFinite(ll.lat) || !isFinite(ll.lon)) return;
        const K = Object.keys(m.p || {}), utama = K.filter(k => KOLOM_PAL.test(k.trim()));
        const kol = utama.concat(K).find(k => /[a-z]/i.test(String(m.p[k])) && perPal[normPal(m.p[k])]);
        let t = kol === undefined ? null : perPal[normPal(m.p[kol])];
        if (!t) {
          const nama = utama.map(k => String(m.p[k] === null || m.p[k] === undefined ? '' : m.p[k]).trim()).find(v => /[a-z]/i.test(v));
          if (!nama) { let dekat = DEKAT_GNSS; T.forEach(x => { const d = jarak(x.lat, x.lon, ll.lat, ll.lon); if (d < dekat) { dekat = d; t = x; } }); }
          if (!t) { lain.push(nama || 'tanpa nomor'); return; }
        }
        const kA = K.find(k => /^(hrms|h_rms|rms|akurasi|accuracy|hacc|h_acc|hprecision)/i.test(k.trim())), a = kA ? angkaGnss(m.p[kA]) : NaN;
        if (H.has(t.pal)) ganda++;
        H.set(t.pal, { pal: t.pal, lat: Math.round(ll.lat * 1e9) / 1e9, lon: Math.round(ll.lon * 1e9) / 1e9, akurasi: isFinite(a) ? a : null, jarak: jarak(t.lat, t.lon, ll.lat, ll.lon) });
      });
      const hasil = [...H.values()], J = hasil.map(h => h.jarak).sort((a, b) => a - b);
      return { hasil, lain, ganda, tengah: J.length ? J[J.length >> 1] : Infinity };
    };
    let r;
    if (derajat) r = olah(m => ({ lat: m.y, lon: m.x }));
    else {
      // Zona UTM diambil dari letak rencana; zona sebelahnya dicoba juga karena areal bisa di tepi zona.
      const lon = T.reduce((s, t) => s + t.lon, 0) / T.length, lat = T.reduce((s, t) => s + t.lat, 0) / T.length, z = Math.floor((lon + 180) / 6) + 1;
      [z, z - 1, z + 1].forEach(zona => { const c = Object.assign(olah(m => utmKeWgs(m.x, m.y, zona, lat < 0)), { zona: zona + (lat < 0 ? 'S' : 'N') }); if (!r || c.hasil.length > r.hasil.length && c.tengah < SALAH_GNSS || c.tengah < r.tengah) r = c; });
    }
    if (!r.hasil.length) throw new Error('Tidak ada titik yang cocok dengan rencana. Samakan nomornya, misalnya ' + T[0].pal + '.');
    if (r.tengah > SALAH_GNSS) throw new Error('Titik ukur sekitar ' + Math.round(r.tengah / 1000) + ' km dari rencana. Periksa sistem koordinatnya.');
    r.jauh = r.hasil.filter(h => h.jarak > JAUH_GNSS).map(h => h.pal);
    return r;
  }

  /* ---------- Pelacak zona (port dari ZonaActivity.kt, branch uji-zona) ---------- */
  const N_STABIL = 3, MARGIN_KELUAR = 5, LEBIH_DEKAT = 3, JENDELA_MS = 10000;

  function PelacakZona(titik, opsi) {
    this.titik = (titik || []).filter(t => t && isFinite(t.lat) && isFinite(t.lon));
    this.buffer = (opsi && opsi.buffer) || 15;
    this.selesai = new Set();
    this.reset();
  }
  PelacakZona.prototype.reset = function () {
    this.riwayat = []; this.aktif = null; this.calon = null; this.nMasuk = 0; this.nKeluar = 0; this.nBacaan = 0;
  };
  PelacakZona.prototype.aturSelesai = function (set) { this.selesai = new Set(set || []); };

  PelacakZona.prototype._halus = function (f) {
    if ((f.kecepatan || 0) >= 1) { this.riwayat = [f]; return { lat: f.lat, lon: f.lon, akurasi: f.akurasi }; }
    this.riwayat.push(f);
    while (this.riwayat.length && f.waktu - this.riwayat[0].waktu > JENDELA_MS) this.riwayat.shift();
    if (this.riwayat.length < 2) return { lat: f.lat, lon: f.lon, akurasi: f.akurasi };
    let sw = 0, sLat = 0, sLon = 0, minAcc = Infinity;
    this.riwayat.forEach(r => {
      const a = Math.max(1, r.akurasi || 99), w = 1 / (a * a);
      sw += w; sLat += r.lat * w; sLon += r.lon * w; minAcc = Math.min(minAcc, a);
    });
    return { lat: sLat / sw, lon: sLon / sw, akurasi: Math.max(1 / Math.sqrt(sw), minAcc / 2) };
  };

  // Titik pilihan di antara yang berjarak <= batas: utamakan yang belum selesai, lalu yang terdekat.
  PelacakZona.prototype._pilih = function (urut, batas) {
    const dalam = urut.filter(u => u.jarak <= batas);
    if (!dalam.length) return null;
    return dalam.find(u => !this.selesai.has(u.pal)) || dalam[0];
  };

  PelacakZona.prototype.masukkan = function (f) {
    this.nBacaan++;
    const h = this._halus(f), B = this.buffer;
    const keadaan = { diZona: false, pal: null, jarak: null, menuju: null, halus: h, nBacaan: this.nBacaan, mock: !!f.mock, menstabilkan: 0, akurasi: f.akurasi };
    if (!this.titik.length) return keadaan;
    const urut = this.titik.map(t => ({ pal: t.pal, jarak: jarak(h.lat, h.lon, t.lat, t.lon) })).sort((a, b) => a.jarak - b.jarak);
    const pilihan = this._pilih(urut, B);

    if (this.aktif == null) {
      if (pilihan) {
        if (this.calon === pilihan.pal) this.nMasuk++; else { this.calon = pilihan.pal; this.nMasuk = 1; }
        if (this.nMasuk >= N_STABIL) { this.aktif = pilihan.pal; this.nKeluar = 0; }
      } else { this.calon = null; this.nMasuk = 0; }
    } else {
      const a = urut.find(u => u.pal === this.aktif), dA = a ? a.jarak : Infinity;
      const pindah = pilihan && pilihan.pal !== this.aktif && pilihan.jarak < dA - LEBIH_DEKAT;
      if (dA > B + MARGIN_KELUAR || pindah) this.nKeluar++; else this.nKeluar = 0;
      if (this.nKeluar >= N_STABIL) { this.aktif = null; this.nKeluar = 0; this.calon = null; this.nMasuk = 0; }
    }

    if (this.aktif != null) {
      keadaan.diZona = true; keadaan.pal = this.aktif;
      keadaan.jarak = urut.find(u => u.pal === this.aktif).jarak;
    } else {
      const tujuan = urut.find(u => !this.selesai.has(u.pal)) || urut[0];
      keadaan.menuju = { pal: tujuan.pal, jarak: tujuan.jarak };
      keadaan.jarak = tujuan.jarak;
      keadaan.menstabilkan = this.nMasuk;
    }
    return keadaan;
  };

  /* ---------- Penilaian foto dan status titik ---------- */
  function nilaiFoto(o) {
    const B = o.buffer || 15, pos = o.pos;
    const hasil = { jarak: null, akurasi: null, kode: [], wajibKet: false, lebihDekat: null };
    const dipilih = (o.titik || []).find(t => t.pal === o.palDipilih);
    if (!pos || !isFinite(pos.lat) || !isFinite(pos.lon) || !dipilih) {
      hasil.kode.push('P03'); hasil.wajibKet = true; return hasil;
    }
    const acc = isFinite(pos.akurasi) ? pos.akurasi : 99;
    const d = jarak(pos.lat, pos.lon, dipilih.lat, dipilih.lon);
    hasil.jarak = d; hasil.akurasi = acc;
    if (acc > B) hasil.kode.push('P02');
    else if (d - Math.min(acc, B) > B) hasil.kode.push('P01');
    if (d >= 2 * B) hasil.wajibKet = true;
    let lain = null;
    o.titik.forEach(t => {
      if (t.pal === dipilih.pal) return;
      const dl = jarak(pos.lat, pos.lon, t.lat, t.lon);
      if (dl < d && (!lain || dl < lain.jarak)) lain = { pal: t.pal, jarak: dl };
    });
    if (lain) { hasil.kode.push('P04'); hasil.lebihDekat = lain; }
    return hasil;
  }

  function statusTitik(progres, pal) {
    const k = (progres && progres.kunjungan && progres.kunjungan[pal]) || {};
    const foto = (k.foto || []).slice().sort((a, b) => a.waktu - b.waktu);
    const kode = [];
    foto.forEach(f => (f.kode || []).forEach(c => { if (!kode.includes(c)) kode.push(c); }));
    const utama = foto.find(f => !(f.kode || []).length) || foto[0] || null;
    return {
      status: foto.length ? 'terfoto' : k.alasan ? 'beralasan' : 'belum',
      jmlFoto: foto.length, kode, fotoUtama: utama ? utama.id : null, alasan: k.alasan || ''
    };
  }

  function ringkasProgres(rencana, progres) {
    const daftar = (rencana && rencana.titik) || [];
    const selesai = daftar.filter(t => statusTitik(progres, t.pal).status === 'terfoto').length;
    return { selesai, total: daftar.length, persen: daftar.length ? Math.round(selesai * 100 / daftar.length) : 0 };
  }

  /* ---------- Gabungan banyak HP, kelompok, keputusan admin, jejak ---------- */
  // daftar: berkas progres tiap HP {id, nama, kelompok, tsSync, kunjungan}. Foto dengan id sama dihitung sekali.
  function gabungProgres(daftar) {
    const kunjungan = {}, gnss = {}, lihat = new Set();
    (daftar || []).forEach(hp => {
      Object.keys((hp && hp.gnss) || {}).forEach(pal => {
        const g = hp.gnss[pal];
        if (g && isFinite(g.lat) && isFinite(g.lon) && (!gnss[pal] || (g.waktu || 0) > gnss[pal].waktu)) gnss[pal] = Object.assign({}, g, { waktu: g.waktu || 0, oleh: hp.nama || hp.id, hp: hp.id });
      });
      Object.keys((hp && hp.kunjungan) || {}).forEach(pal => {
        const k = hp.kunjungan[pal];
        if (!k || typeof k !== 'object') return;
        const g = (kunjungan[pal] = kunjungan[pal] || { foto: [] });
        (Array.isArray(k.foto) ? k.foto : []).forEach(f => {
          if (!f || lihat.has(f.id)) return;
          lihat.add(f.id);
          g.foto.push(Object.assign({}, f, { oleh: hp.nama || hp.id, hp: hp.id }));
        });
        if (k.alasan && (!g.alasan || (k.alasanWaktu || 0) > (g.alasanWaktu || 0))) {
          g.alasan = k.alasan; g.alasanKet = k.alasanKet || ''; g.alasanWaktu = k.alasanWaktu || 0; g.alasanOleh = hp.nama || hp.id;
        }
      });
    });
    return Object.keys(gnss).length ? { kunjungan, gnss } : { kunjungan };
  }

  // Setelah rencana dikunci untuk BA: buang foto dan alasan yang datang setelah waktu kunci.
  function potongSetelahKunci(gabungan, kunci) {
    if (!kunci || !kunci.ts) return gabungan;
    const kunjungan = {};
    Object.keys((gabungan && gabungan.kunjungan) || {}).forEach(pal => {
      const g = gabungan.kunjungan[pal], foto = (g.foto || []).filter(f => (f.waktu || 0) <= kunci.ts);
      const n = { foto };
      if (g.alasan && (g.alasanWaktu || 0) <= kunci.ts) Object.assign(n, { alasan: g.alasan, alasanKet: g.alasanKet, alasanWaktu: g.alasanWaktu, alasanOleh: g.alasanOleh });
      kunjungan[pal] = n;
    });
    const gnss = {};
    Object.keys((gabungan && gabungan.gnss) || {}).forEach(pal => { if ((gabungan.gnss[pal].waktu || 0) <= kunci.ts) gnss[pal] = gabungan.gnss[pal]; });
    return Object.keys(gnss).length ? { kunjungan, gnss } : { kunjungan };
  }

  function titikKelompok(rencana, idKelompok) {
    const semua = (rencana && rencana.titik) || [];
    const k = idKelompok && (rencana.kelompok || []).find(x => x.id === idKelompok);
    if (!k) return semua;                   // tanpa kelompok: semua titik
    if (!k.titik || !k.titik.length) return [];
    const set = new Set(k.titik);
    return semua.filter(t => set.has(t.pal));
  }

  function ringkasKelompok(rencana, gabungan, daftarHp) {
    return ((rencana && rencana.kelompok) || []).map(k => {
      const titik = titikKelompok(rencana, k.id);
      let selesai = 0, beralasan = 0, berkode = 0;
      titik.forEach(t => {
        const s = statusTitik(gabungan, t.pal);
        if (s.status === 'terfoto') { selesai++; if (s.kode.length) berkode++; }
        else if (s.status === 'beralasan') beralasan++;
      });
      const hp = (daftarHp || []).filter(h => h.kelompok === k.id).map(h => ({ id: h.id, nama: h.nama || h.id, tsSync: h.tsSync || null }));
      const ts = hp.map(h => h.tsSync).filter(Boolean);
      return { id: k.id, nama: k.nama, jenis: k.jenis || '', ketua: k.ketua || '', total: titik.length,
        target: Math.min(k.target || titik.length, titik.length), selesai, beralasan, berkode, hp, sinkronTerakhir: ts.length ? Math.max.apply(null, ts) : null };
    });
  }

  // Keputusan admin untuk satu titik; "minta_ulang" berakhir begitu ada foto lebih baru dari keputusannya.
  function keputusanAktif(keputusan, gabungan, pal) {
    const d = keputusan && keputusan.titik && keputusan.titik[pal];
    if (!d) return null;
    if (d.status === 'minta_ulang') {
      const foto = (gabungan && gabungan.kunjungan && gabungan.kunjungan[pal] && gabungan.kunjungan[pal].foto) || [];
      if (foto.some(f => f.waktu > d.ts)) return null;
    }
    return d;
  }

  // Jejak ringkas: satu titik per menit, maks 1500 titik (sekitar satu hari kerja).
  function tambahJejak(jejak, f) {
    const j = (jejak || []).slice(), akhir = j[j.length - 1];
    if (akhir && f.waktu - akhir[0] < 60000) return j;
    j.push([f.waktu, Math.round(f.lat * 1e6) / 1e6, Math.round(f.lon * 1e6) / 1e6]);
    return j.length > 1500 ? j.slice(j.length - 1500) : j;
  }

  /* ---------- Penyimpanan (adapter: {ambil(id), simpan(rec)}; di HP = store IndexedDB 'ceklist') ---------- */
  const kunciRoom = room => String(room || '').trim().toUpperCase() || 'LOKAL';

  function buatPenyimpanan(gudang) {
    const idR = room => 'tr_rencana_' + kunciRoom(room), idP = room => 'tr_progres_' + kunciRoom(room);
    async function ambilProgres(room) {
      const p = await gudang.ambil(idP(room));
      return p || { id: idP(room), room: kunciRoom(room), kunjungan: {}, log: [], perluSync: false };
    }
    async function ubah(room, fn) {
      const p = await ambilProgres(room);
      fn(p);
      p.perluSync = true; p.diubah = Date.now();
      await gudang.simpan(p);
      return p;
    }
    const kunj = (p, pal) => (p.kunjungan[pal] = p.kunjungan[pal] || { foto: [] });
    return {
      ambilRencana: async room => { const r = await gudang.ambil(idR(room)); return r ? r.rencana : null; },
      simpanRencana: (room, rencana) => gudang.simpan({ id: idR(room), room: kunciRoom(room), rencana, disimpan: Date.now() }),
      ambilProgres,
      simpanProgres: p => gudang.simpan(p),
      ambilData: id => gudang.ambil(id),
      simpanData: rec => gudang.simpan(rec),
      catatFoto: (room, pal, foto) => ubah(room, p => { kunj(p, pal).foto.push(foto); }),
      perbaruiFoto: (room, pal, idFoto, data) => ubah(room, p => {
        const f = kunj(p, pal).foto.find(x => x.id === idFoto); if (f) Object.assign(f, data);
      }),
      catatAlasan: (room, pal, alasan, ket) => ubah(room, p => { const k = kunj(p, pal); k.alasan = alasan; k.alasanKet = ket || ''; k.alasanWaktu = Date.now(); }),
      // daftar: hasil cocokkanGnss. Titik yang diisi ulang memakai koordinat terakhir.
      catatGnss: (room, daftar, berkas) => ubah(room, p => {
        const waktu = Date.now(); p.gnss = p.gnss || {};
        daftar.forEach(d => { p.gnss[d.pal] = { lat: d.lat, lon: d.lon, akurasi: d.akurasi, berkas: berkas || '', waktu }; });
      }),
      hapusGnss: (room, pal) => ubah(room, p => { if (p.gnss) delete p.gnss[pal]; }),
      pindahFoto: (room, idFoto, dari, ke) => ubah(room, p => {
        const a = kunj(p, dari), i = a.foto.findIndex(x => x.id === idFoto);
        if (i < 0) return;
        const [f] = a.foto.splice(i, 1);
        kunj(p, ke).foto.push(f);
        p.log.push({ ts: Date.now(), aksi: 'pindah', foto: idFoto, dari, ke });
      })
    };
  }

  /* ---------- Arah nomor PAL ---------- */
  // Penilaian penomoran hanya melihat arah: nomor tidak boleh menghadap ke dalam poligon.
  function azimut(lat1, lon1, lat2, lon2) {
    const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
    const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
    return (der(Math.atan2(y, x)) + 360) % 360;
  }
  function selisihSudut(a, b) { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }
  const norm = a => ((a % 360) + 360) % 360;

  // Hasil: { PAL: { mulai, lebar, rencana } }. Zona dalam = dari `mulai` searah jarum jam sejauh `lebar` derajat.
  // Cincin poligon dari rencana.poligon (daftar nama PAL); tanpa kolom itu, urutan rencana.titik dianggap satu cincin (>= 3 titik).
  function zonaArahNomor(rencana) {
    const titik = ((rencana && rencana.titik) || []).filter(t => t && isFinite(t.lat) && isFinite(t.lon));
    const per = {}; titik.forEach(t => { per[t.pal] = t; });
    // rencana.poligon ada (walau kosong) = admin sudah menentukan batas; tanpa itu (rencana lama) urutan titik dipakai.
    let cincin = Array.isArray(rencana && rencana.poligon)
      ? rencana.poligon.map(c => (c || []).map(p => per[p]).filter(Boolean))
      : [titik];
    cincin = cincin.map(c => (c.length > 1 && c[0].pal === c[c.length - 1].pal ? c.slice(0, -1) : c)).filter(c => c.length >= 3);
    const hasil = {};
    cincin.forEach(c => {
      const lat0 = c[0].lat, kx = Math.cos(rad(lat0));
      let luas = 0;
      c.forEach((p, i) => { const q = c[(i + 1) % c.length]; luas += p.lon * kx * q.lat - q.lon * kx * p.lat; });
      if (Math.abs(luas) * 111195 * 111195 / 2 < 1) return;   // titik segaris: bukan poligon
      c.forEach((p, i) => {
        if (hasil[p.pal]) return;
        const bp = azimut(p.lat, p.lon, c[(i + c.length - 1) % c.length].lat, c[(i + c.length - 1) % c.length].lon);
        const bn = azimut(p.lat, p.lon, c[(i + 1) % c.length].lat, c[(i + 1) % c.length].lon);
        const mulai = luas > 0 ? bp : bn, lebar = norm(luas > 0 ? bn - bp : bp - bn);
        hasil[p.pal] = { mulai, lebar, rencana: norm(mulai + lebar / 2 + 180) };
      });
    });
    titik.forEach(t => {
      if (!isFinite(t.arah) || t.arah === null || t.arah === '') return;
      const a = norm(+t.arah);
      if (hasil[t.pal]) hasil[t.pal].rencana = a;
      else hasil[t.pal] = { mulai: norm(a + 135), lebar: 90, rencana: a };
    });
    return hasil;
  }

  // arahKamera: kompas kamera saat memotret muka nomor. Arah nomor = arah kamera + 180.
  function nilaiArahNomor(zona, arahKamera, kelonggaran) {
    if (!zona || arahKamera === null || arahKamera === undefined || !isFinite(arahKamera)) return { arahNomor: null, sesuai: null, kode: null };
    const kel = isFinite(kelonggaran) ? kelonggaran : 15;
    const arahNomor = norm(+arahKamera + 180), rel = norm(arahNomor - zona.mulai);
    const masuk = zona.lebar > 2 * kel && rel > kel && rel < zona.lebar - kel;
    return { arahNomor, sesuai: !masuk, kode: masuk ? 'P08' : null };
  }

  // Bahan kode verifikasi di watermark: data foto yang tercetak. Hash dihitung pemanggil (SHA-256).
  function teksVerifikasi(f) {
    const r = (v, n) => (v === null || v === undefined || !isFinite(v) ? '-' : (+v).toFixed(n));
    return ['SUDESKA1', f.pal || '', r(f.lat, 6), r(f.lon, 6), f.waktu || 0, r(f.arahKamera, 0), r(f.jarak, 0), f.uid || ''].join('|');
  }
  // Kode 8 huruf (FNV-1a 32 bit). Bukan tanda tangan kriptografi: admin menghitung ulang dari data foto
  // untuk memastikan watermark cocok dengan data yang dikirim HP.
  function kodeVerifikasi(f) {
    let h = 0x811c9dc5;
    const t = teksVerifikasi(f);
    for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).toUpperCase().padStart(8, '0');
  }

  return { jarak, utmKeWgs, bacaCsvRencana, angkaGnss, bacaCsvGnss, bacaGeojsonGnss, cocokkanGnss, JAUH_GNSS, PelacakZona, nilaiFoto, statusTitik, ringkasProgres, buatPenyimpanan, kunciRoom,
    gabungProgres, titikKelompok, ringkasKelompok, keputusanAktif, tambahJejak, potongSetelahKunci,
    azimut, selisihSudut, zonaArahNomor, nilaiArahNomor, teksVerifikasi, kodeVerifikasi };
});
