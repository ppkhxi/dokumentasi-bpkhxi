/* spacedkpoint — Titik Rencana (admin BPKH).
 * Setup: data project, impor titik/poligon (CSV/SHP/GeoJSON/KML), aturan, terbitkan. Admin tidak membagi titik ke kelompok.
 * Pemantauan: peta/tabel, detail titik, keputusan, target per kelompok, Kunci untuk BA, rekap, ekspor.
 * Berkas di folder room MEGA (sama dengan HP):
 *   _tr_rencana.json     rencana (ditulis di sini)
 *   _tr_keputusan.json   keputusan admin per titik (ditulis di sini)
 *   _tr_progres_<ID>.json progres tiap HP (ditulis HP, dibaca di sini)
 * Logika penilaian sama dengan HP: js/titik-rencana-logika.js (salinan dari www/js, diuji sama). */
(function () {
  'use strict';
  const L = window.TRLogika;
  const C = () => window.SpaceCtx;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ALASAN = ['Patok hilang', 'Patok tertimbun', 'Longsor / banjir', 'Akses ditolak', 'Tidak aman', 'Patok tidak ditemukan', 'Lainnya'];
  const KODE = { P01: 'Di luar zona', P02: 'GPS lemah', P03: 'Tanpa geotag', P04: 'Lebih dekat ke titik lain', P08: 'Arah nomor PAL ke dalam poligon' };
  const ARAH8 = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
  const teksArah = d => d == null || !isFinite(d) ? '-' : Math.round(((d % 360) + 360) % 360) + '° ' + ARAH8[Math.round((((d % 360) + 360) % 360) / 45) % 8];
  // Status penomoran PAL dari foto utama (atau foto terakhir yang punya arah).
  function arahFoto(s) {
    const ada = s.foto.filter(f => f.arahSesuai != null);
    return ada.find(f => f.id === s.fotoUtama) || ada.sort((a, b) => b.waktu - a.waktu)[0] || null;
  }
  const teksNomor = f => !f ? '-' : f.arahSesuai ? 'Sesuai' : 'Tidak sesuai (P08)';
  function zonaRencana() { return A._zonaUntuk === A.rencana ? A._zona : (A._zonaUntuk = A.rencana, A._zona = L.zonaArahNomor(A.rencana)); }

  const WARNA_KEL = ['#0A84FF', '#7C3AED', '#0891B2', '#DB2777', '#65A30D', '#EA580C'];

  const A = {
    mode: 'pantau', tampil: 'peta', saring: 'semua', pilih: null, jejak: true,
    rencana: null, keputusan: null, hp: [], gabungan: { kunjungan: {} },
    draf: null, langkah: 1, demo: new Map()
  };

  /* ---------- akses berkas room ---------- */
  async function folderRoom(buat) {
    const ctx = C(), room = ctx.roomDipilih();
    if (!room || !ctx.master) return null;
    let fr = (ctx.master.children || []).find(n => n.directory && n.name === room);
    if (!fr && buat) fr = await ctx.storage.mkdir({ name: room, target: ctx.master });
    return fr || null;
  }
  async function baca(nama) {
    if (C().demo) return A.demo.has(nama) ? JSON.parse(A.demo.get(nama)) : null;
    const fr = await folderRoom(false);
    const f = fr && (fr.children || []).find(x => !x.directory && x.name === nama);
    if (!f) return null;
    try { return JSON.parse(new TextDecoder().decode(await f.downloadBuffer())); } catch (e) { return null; }
  }
  async function bacaPola(pola) {
    if (C().demo) return [...A.demo.keys()].filter(k => pola.test(k)).map(k => JSON.parse(A.demo.get(k)));
    const fr = await folderRoom(false);
    const hasil = [];
    for (const f of ((fr && fr.children) || []).filter(x => !x.directory && pola.test(x.name))) {
      try { hasil.push(JSON.parse(new TextDecoder().decode(await f.downloadBuffer()))); } catch (e) {}
    }
    return hasil;
  }
  // Undangan room tersimpan (_undangan.json, ditulis buat-room.js) supaya tautan & QR tidak dibuat ulang.
  async function bacaUndangan() {
    const ctx = C();
    if (ctx.demo) return (window.BuatRoom && window.BuatRoom.undanganDemo.get(ctx.roomDipilih())) || null;
    try { const u = await baca('_undangan.json'); return u && u.link && u.kode ? u : null; } catch (_) { return null; }
  }
  // Kotak undangan: tampilkan yang tersimpan; buat baru hanya bila diminta (butuh kata sandi MEGA).
  function kotakUndangan() {
    const u = A.undangan, BR = window.BuatRoom;
    if (!BR) return '';
    return '<div class="trA-kartu" id="trAKotakUnd"><h3>Undangan petugas</h3>' +
      (u ? BR.kartuUndangan(u) : '<p class="kecil">Room ini belum punya undangan tersimpan.</p>') +
      '<details' + (u ? '' : ' open') + ' class="trA-undBaru"><summary class="kecil">' + (u ? 'Buat undangan baru (kode dan QR baru)' : 'Buat undangan') + '</summary>' +
      '<div class="trA-form">' + isian('Email akun MEGA', 'trAUEmail', C().emailLogin, '', 'email') +
      '<label>Kata sandi MEGA<input id="trAUSandi" type="password" autocomplete="current-password"></label></div>' +
      '<p class="trA-merah kecil" id="trAUGalat"></p><button type="button" class="tombol hantu" id="trAUBuat">' + (u ? 'Buat undangan baru' : 'Buat undangan') + '</button></details></div>';
  }
  function pasangKotakUndangan() {
    const box = $('trAKotakUnd'); if (!box || !window.BuatRoom) return;
    window.BuatRoom.pasangAksiUndangan(box);
    $('trAUBuat').onclick = async () => {
      const b = $('trAUBuat'), g = $('trAUGalat'); g.textContent = '';
      if (A.undangan && !confirm('Buat undangan baru dengan kode dan QR baru? Tautan lama tetap bisa dipakai selama kata sandi MEGA tidak diganti; untuk mematikannya, ganti kata sandi MEGA lalu buat undangan baru.')) return;
      b.disabled = true; b.textContent = 'Membuat…';
      try {
        const fr = C().demo ? null : await folderRoom(true);
        A.undangan = await window.BuatRoom.undanganBaru(fr, C().roomDipilih(), nilai('trAUEmail'), $('trAUSandi').value, true);
        gambar();
      } catch (e) { g.textContent = 'Gagal: ' + window.BuatRoom.pesanGalat(e); b.disabled = false; b.textContent = 'Buat undangan'; }
    };
  }
  async function tulis(nama, obj) {
    if (C().demo) { A.demo.set(nama, JSON.stringify(obj)); return; }
    const fr = await folderRoom(true);
    await C().tulisJson(fr, nama, obj);
  }
  const oleh = () => (C().storage && C().storage.email) || 'admin';

  /* ---------- muat ---------- */
  async function muat() {
    const w = $('isiTitik'); if (!w) return;
    const ctx = C();
    if (!ctx.storage && !ctx.demo) { w.innerHTML = '<p class="kecil">Login MEGA dulu.</p>'; return; }
    if (!ctx.roomDipilih() && !A.baru) {
      w.innerHTML = '<div class="trA-kartu trA-awal"><h3>Project SUDESKA</h3><p>Setiap project baru dibuat sebagai <b>room SUDESKA baru</b> dengan tautan undangannya sendiri. Untuk memantau project yang sudah ada, pilih room-nya di dropdown atas.</p>' +
        '<button class="tombol utama" id="trABaru">Buat project baru</button></div>';
      $('trABaru').onclick = projectBaru;
      return;
    }
    if (A.baru) { gambar(); return; }
    // Pindah room: buang draf setup room sebelumnya supaya tidak terbit ke room yang salah.
    if (A.roomMuat !== ctx.roomDipilih()) { A.roomMuat = ctx.roomDipilih(); A.draf = null; A.pilih = null; A.mode = 'pantau'; A.langkah = 1; A.saring = 'semua'; }
    w.innerHTML = '<p class="kecil">Memuat titik rencana…</p>';
    if (ctx.demo && !A.demo.size) isiDemo();
    A.rencana = await baca('_tr_rencana.json');
    A.keputusan = (await baca('_tr_keputusan.json')) || { v: 1, titik: {} };
    if (!A.keputusan.titik || typeof A.keputusan.titik !== 'object') A.keputusan.titik = {};
    A.hp = (await bacaPola(/^_tr_progres_.+\.json$/)).filter(h => h && h.id);
    A.undangan = await bacaUndangan();
    hitungGabungan();
    if (!A.rencana) {
      // Room tanpa rencana: tampilkan ajakan membuat project baru (room baru), bukan menerbitkan ke room ini.
      w.innerHTML = '<div class="trA-kartu trA-awal"><h3>Room ' + esc(ctx.roomDipilih()) + ' belum punya rencana SUDESKA</h3><p>Project SUDESKA dibuat sebagai room baru beserta tautan undangannya sendiri.</p>' +
        '<button class="tombol utama" id="trABaru">Buat project baru</button></div>';
      $('trABaru').onclick = projectBaru;
      return;
    }
    gambar();
  }

  // Foto/alasan setelah waktu kunci BA tidak dihitung (rekap tidak berubah setelah dicetak).
  function hitungGabungan() {
    const g = L.gabungProgres(A.hp);
    A.gabunganPenuh = g;
    A.gabungan = L.potongSetelahKunci(g, A.rencana && A.rencana.terkunci);
  }
  function setelahKunci() {
    const k = A.rencana && A.rencana.terkunci; if (!k) return 0;
    let n = 0;
    Object.values(A.gabunganPenuh.kunjungan).forEach(g => (g.foto || []).forEach(f => { if ((f.waktu || 0) > k.ts) n++; }));
    return n;
  }

  // Project baru selalu menjadi room SUDESKA baru (dibuat saat Terbitkan), bukan ditulis ke room yang sedang dipilih.
  function projectBaru() {
    A.baru = true; A.mode = 'setup'; A.draf = null; A.rencana = null; A.pilih = null; A.langkah = 1;
    A.keputusan = { v: 1, titik: {} }; A.hp = []; hitungGabungan();
    gambar();
  }
  function gambar() {
    const w = $('isiTitik'); if (!w) return;
    const room = C().roomDipilih();
    if (A.baru) {
      w.innerHTML = '<div class="trA-kepala"><div class="trA-seg"><button class="pilih">Project baru</button></div>' +
        '<span class="kecil">Room SUDESKA baru dibuat saat diterbitkan</span>' +
        '<button class="tombol hantu kecil" id="trABatalBaru">Batal</button></div><div id="trAIsi"></div>';
      $('trABatalBaru').onclick = () => { A.baru = false; A.draf = null; A.roomMuat = null; muat(); };
      gambarSetup();
      return;
    }
    if (!A.rencana && A.mode === 'setup' && !A.draf) { projectBaru(); return; }
    w.innerHTML = '<div class="trA-kepala"><div class="trA-seg">' +
      '<button data-m="pantau" class="' + (A.mode === 'pantau' ? 'pilih' : '') + '"' + (A.rencana ? '' : ' disabled') + '>Pemantauan</button>' +
      '<button data-m="setup" class="' + (A.mode === 'setup' ? 'pilih' : '') + '">Ubah rencana</button></div>' +
      '<span class="kecil">Room ' + esc(room) + (A.rencana ? ' · versi rencana ' + esc(tgl(A.rencana.versi)) : ' · belum ada rencana') + '</span>' +
      '<button class="tombol hantu kecil" id="trAProjectBaru">+ Project baru</button></div>' +
      '<div id="trAIsi"></div>';
    w.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { A.mode = b.dataset.m; if (A.mode === 'setup') A.draf = null; gambar(); });
    $('trAProjectBaru').onclick = projectBaru;
    if (A.mode === 'setup') gambarSetup(); else gambarPantau();
  }
  const tgl = ts => ts ? new Date(+ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '-';

  /* =================== SETUP =================== */
  function drafAwal() {
    if (A.draf) return A.draf;
    const r = A.baru ? null : A.rencana;
    A.draf = r ? JSON.parse(JSON.stringify(r)) : {
      v: 1, project: { nama: '', surat: '', lokasi: '', zonaUtm: 49, mulai: '', tenggat: '' }, buffer_m: 15,
      kodeAktif: ['P01', 'P02', 'P03', 'P04', 'P08'], kelonggaranArah: 15, alasan: ALASAN.slice(), kelompok: [], titik: []
    };
    A.draf.kelompok = [];   // pembagian kelompok tidak diatur admin: semua titik untuk semua HP di room
    A.langkah = r ? 2 : 1;
    return A.draf;
  }

  function gambarSetup() {
    const d = drafAwal(), box = $('trAIsi');
    const langkah = ['Data project', 'Impor titik', 'Aturan', 'Terbitkan'];
    box.innerHTML = '<ol class="trA-langkah">' + langkah.map((n, i) =>
      '<li><button data-l="' + (i + 1) + '" class="' + (A.langkah === i + 1 ? 'pilih' : '') + '">' + (i + 1) + '. ' + n + '</button></li>').join('') + '</ol>' +
      '<div class="trA-kartu" id="trALangkah"></div>' +
      '<div class="trA-nav"><button class="tombol hantu" id="trASebelum"' + (A.langkah === 1 ? ' disabled' : '') + '>Sebelumnya</button>' +
      (A.langkah < langkah.length ? '<button class="tombol utama" id="trABerikut">Berikutnya</button>' : '') + '</div>';
    box.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { simpanForm(); A.langkah = +b.dataset.l; gambarSetup(); });
    $('trASebelum').onclick = () => { simpanForm(); A.langkah--; gambarSetup(); };
    if ($('trABerikut')) $('trABerikut').onclick = () => { simpanForm(); A.langkah++; gambarSetup(); };
    [null, langkah1, langkah2, langkah4, langkah5][A.langkah](d, $('trALangkah'));
  }
  let simpanForm = () => {};

  function langkah1(d, w) {
    const p = d.project;
    w.innerHTML = '<h3>Data project</h3><div class="trA-form">' +
      isian('Nama project', 'pNama', p.nama, 'Contoh: Rekonstruksi batas Blok A') +
      isian('Nomor surat tugas', 'pSurat', p.surat) + isian('Lokasi', 'pLokasi', p.lokasi) +
      '<label>Zona UTM (untuk koordinat X/Y)<select id="pZona">' + ZONA_UTM.map(z => '<option value="' + z + '"' + (kodeZona(p) === z ? ' selected' : '') + '>' + z + (z.endsWith('U') ? ' (utara khatulistiwa)' : ' (selatan khatulistiwa)') + '</option>').join('') + '</select></label>' +
      isian('Mulai', 'pMulai', p.mulai, '', 'date') + isian('Tenggat', 'pTenggat', p.tenggat, '', 'date') + '</div>' +
      '<p class="kecil">Room dibuat dari akun MEGA instansi; petugas bergabung lewat undangan, tanpa memegang kata sandi.</p>';
    simpanForm = () => { const z = uraiKodeZona(nilai('pZona')) || { zona: 49, selatan: true };
      Object.assign(p, { nama: nilai('pNama'), surat: nilai('pSurat'), lokasi: nilai('pLokasi'), zonaUtm: z.zona, selatan: z.selatan, mulai: nilai('pMulai'), tenggat: nilai('pTenggat') }); };
    w.querySelectorAll('input,select').forEach(e => e.addEventListener('change', () => simpanForm()));
  }
  // Zona UTM Indonesia 46-54, belahan utara (U) atau selatan (S).
  const ZONA_UTM = [46, 47, 48, 49, 50, 51, 52, 53, 54].flatMap(z => [z + 'S', z + 'U']);
  const kodeZona = p => (p.zonaUtm || 49) + (p.selatan === false ? 'U' : 'S');
  function uraiKodeZona(k) { const m = /^(\d{1,2})\s*([SUN])$/i.exec(String(k || '').trim()); return m ? { zona: +m[1], selatan: m[2].toUpperCase() === 'S' } : null; }
  // Zona dari teks proyeksi: .prj ArcGIS (WGS_1984_UTM_Zone_50S), nama CRS GeoJSON, atau EPSG 326xx (utara) / 327xx (selatan).
  function zonaDariProyeksi(teks) {
    const t = String(teks || '');
    let m = /UTM[_ ]?zone[_ ]?(\d{1,2})\s*([NS])?/i.exec(t);
    if (m) return { zona: +m[1], selatan: m[2] ? m[2].toUpperCase() === 'S' : /south|selatan/i.test(t) };
    m = /EPSG:{1,2}(32[67])(\d{2})\b/i.exec(t) || /\b(32[67])(\d{2})\b/.exec(t);
    if (m) return { zona: +m[2], selatan: m[1] === '327' };
    return null;
  }
  // Ubah koordinat terproyeksi (meter UTM) ke WGS84; koordinat derajat dibiarkan.
  function keWgs(c, z) {
    if (Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90) return c;
    const ll = L.utmKeWgs(c[0], c[1], z.zona, z.selatan);
    return [ll.lon, ll.lat];
  }
  const isian = (lbl, id, v, ph, tipe) => '<label>' + esc(lbl) + '<input id="' + id + '" type="' + (tipe || 'text') + '" value="' + esc(v || '') + '" placeholder="' + esc(ph || '') + '"></label>';
  const nilai = id => { const e = $(id); return e ? e.value.trim() : ''; };

  function periksaTitik(d) {
    const pesan = [], B = d.buffer_m || 15, lihat = {};
    d.titik.forEach(t => { if (lihat[t.pal]) pesan.push('Nama titik ganda: ' + t.pal); lihat[t.pal] = 1; });
    const dekat = new Set();
    for (let i = 0; i < d.titik.length; i++) for (let j = i + 1; j < d.titik.length; j++) {
      const a = d.titik[i], b = d.titik[j], m = L.jarak(a.lat, a.lon, b.lat, b.lon);
      if (m < 2 * B) { dekat.add(a.pal); dekat.add(b.pal); pesan.push(a.pal + ' dan ' + b.pal + ' hanya ' + Math.round(m) + ' m (zona bisa bertumpuk)'); }
    }
    return { pesan, dekat };
  }

  function langkah2(d, w) {
    const cek = periksaTitik(d), zonaD = L.zonaArahNomor(d);
    w.innerHTML = '<h3>Impor titik rencana</h3>' +
      '<p class="kecil">CSV (kolom PAL/nama, X/Y atau lat/lon, keterangan), Shapefile dalam ZIP, GeoJSON, atau KML. Berkas spasial boleh berisi <b>titik dan poligon</b>: poligon menjadi batas untuk menilai arah nomor PAL (nomor harus menghadap ke luar poligon). Sudut poligon dicocokkan ke titik terdekat (sampai 5 m); poligon tanpa titik membuat titik dari sudutnya. Tanpa poligon, urutan titik dianggap keliling batas. Koordinat X/Y (meter) dibaca dengan zona dari berkas .prj/CRS bila ada, selain itu zona ' + esc(kodeZona(d.project)) + ' dari langkah 1.</p>' +
      '<div class="trA-baris"><input type="file" id="trAFile" accept=".csv,.txt,.zip,.geojson,.json,.kml"><span class="kecil" id="trAInfo">' + d.titik.length + ' titik · ' + (Array.isArray(d.poligon) ? d.poligon.length + ' poligon' : 'batas dari urutan titik') + '</span></div>' +
      (d.titik.length ? '<div class="trA-dua"><div>' + petaSvg(d.titik, { buffer: d.buffer_m, dekat: cek.dekat, rencana: d }) + '</div><div class="trA-gulir"><table class="trA-tabel"><thead><tr><th>PAL</th><th>Lintang</th><th>Bujur</th><th>Arah nomor</th><th>Keterangan</th></tr></thead><tbody>' +
        d.titik.map(t => { const z = zonaD[t.pal]; return '<tr class="' + (cek.dekat.has(t.pal) ? 'trA-dekat' : '') + '"><td>' + esc(t.pal) + '</td><td>' + t.lat.toFixed(6) + '</td><td>' + t.lon.toFixed(6) + '</td><td>' + (z ? teksArah(z.rencana) : '<span class="kecil">tidak dinilai</span>') + '</td><td>' + esc(t.ket || '') +
          (cek.dekat.has(t.pal) ? ' <span class="trA-chip kode">Terlalu dekat</span>' : '') + '</td></tr>'; }).join('') + '</tbody></table></div></div>' : '') +
      (cek.pesan.length ? '<div class="trA-peringatan">' + cek.pesan.slice(0, 12).map(esc).join('<br>') + '</div>' : '') +
      (A.rencana ? '<p class="kecil">Mengganti titik setelah terbit membuat versi rencana baru. Progres yang sudah ada tetap tersimpan per nama titik.</p>' : '');
    $('trAFile').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      let r;
      const zProj = { zona: d.project.zonaUtm || 49, selatan: d.project.selatan !== false };
      if (/\.zip$/i.test(f.name)) r = await bacaShp(f, zProj);
      else if (/\.(geojson|json)$/i.test(f.name)) {
        try { const gj = JSON.parse(await f.text()); r = dariGeojson(gj, zonaDariProyeksi(JSON.stringify((gj && gj.crs) || '')) || zProj); }
        catch (er) { r = { titik: [], galat: ['GeoJSON tidak terbaca: ' + er.message] }; }
      }
      else if (/\.kml$/i.test(f.name)) r = dariGeojson(kmlKeGeojson(await f.text()), zProj);
      else r = L.bacaCsvRencana(await f.text(), { zonaUtm: zProj.zona, selatan: zProj.selatan });
      if (!r.titik.length) { C().status((r.galat || ['Tidak ada titik terbaca']).join(' '), true); return; }
      d.titik = r.titik;
      if (r.poligon) d.poligon = r.poligon; else delete d.poligon;
      if (r.galat && r.galat.length) C().status(r.galat.slice(0, 3).join(' · '), true);
      C().status(r.titik.length + ' titik terbaca' + (r.galat.length ? ' · ' + r.galat.length + ' peringatan' : ''));
      gambarSetup();
    };
    simpanForm = () => {};
  }
  // Shapefile ZIP: zona dibaca dari .prj (mis. WGS_1984_UTM_Zone_50S); bila pembaca SHP sudah memproyeksikan ke derajat,
  // koordinat dipakai apa adanya. Tanpa .prj, koordinat meter memakai zona dari langkah 1.
  async function bacaShp(f, zProj) {
    if (!window.shp) return { titik: [], galat: ['Pembaca Shapefile tidak tersedia'] };
    try {
      const buf = await f.arrayBuffer();
      let z = null;
      if (window.JSZip) {
        try {
          const zip = await window.JSZip.loadAsync(buf);
          const prj = Object.keys(zip.files).filter(n => /\.prj$/i.test(n));
          for (const n of prj) { z = zonaDariProyeksi(await zip.file(n).async('string')); if (z) break; }
        } catch (_) {}
      }
      let gj = await window.shp(buf);
      if (Array.isArray(gj)) gj = { features: gj.flatMap(x => x.features || []) };
      return dariGeojson(gj, z || zProj);
    } catch (e) { return { titik: [], galat: ['Shapefile tidak terbaca: ' + (e.message || e)] }; }
  }
  // KML -> GeoJSON sederhana (titik dan poligon; atribut dari name/ExtendedData).
  function kmlKeGeojson(teks) {
    const doc = new DOMParser().parseFromString(teks, 'text/xml'), fitur = [];
    const koord = el => (el ? el.textContent.trim().split(/\s+/) : []).map(c => c.split(',').map(Number)).filter(a => a.length >= 2 && isFinite(a[0]) && isFinite(a[1])).map(a => [a[0], a[1]]);
    doc.querySelectorAll('Placemark').forEach(pm => {
      const pr = {}, nm = pm.querySelector(':scope > name'); if (nm) pr.name = nm.textContent.trim();
      pm.querySelectorAll('ExtendedData Data').forEach(d => { const v = d.querySelector('value'); if (d.getAttribute('name')) pr[d.getAttribute('name')] = v ? v.textContent : ''; });
      pm.querySelectorAll('ExtendedData SimpleData').forEach(d => { if (d.getAttribute('name')) pr[d.getAttribute('name')] = d.textContent; });
      pm.querySelectorAll('Point').forEach(p => { const c = koord(p.querySelector('coordinates'))[0]; if (c) fitur.push({ properties: pr, geometry: { type: 'Point', coordinates: c } }); });
      pm.querySelectorAll('Polygon').forEach(p => { const c = koord(p.querySelector('outerBoundaryIs coordinates')); if (c.length >= 3) fitur.push({ properties: pr, geometry: { type: 'Polygon', coordinates: [c] } }); });
    });
    return { features: fitur };
  }
  // GeoJSON -> { titik, poligon, galat }. Titik: Point/MultiPoint. Poligon: cincin luar tiap Polygon/MultiPolygon;
  // sudutnya dicocokkan ke titik terdekat (<= 5 m). Tanpa titik, sudut poligon dijadikan titik bernama <nama>.<n>.
  function dariGeojson(gj, zona) {
    const titik = [], galat = [], cincin = [];
    const z = zona || { zona: 49, selatan: true };
    const kunci = (pr, n) => Object.keys(pr || {}).find(x => n.includes(x.toLowerCase()));
    const nilaiProp = (pr, ...n) => { const k = kunci(pr, n); return k ? pr[k] : ''; };
    (gj && gj.features || []).forEach((ft, i) => {
      const g = ft && ft.geometry, pr = (ft && ft.properties) || {}; if (!g) return;
      const nama = String(nilaiProp(pr, 'pal', 'nama', 'name', 'titik', 'kode', 'no', 'nomor') || '').trim();
      const ket = String(nilaiProp(pr, 'ket', 'keterangan', 'deskripsi', 'description') || '');
      const ka = kunci(pr, ['arah', 'arah_nomor', 'azimut']), arah = ka && pr[ka] !== '' ? Number(pr[ka]) : NaN;
      const pt = (c0, n) => { const c = keWgs(c0 || [], z); if (isFinite(c[0]) && isFinite(c[1])) titik.push(Object.assign({ pal: n, lon: +c[0], lat: +c[1], ket }, isFinite(arah) ? { arah } : {})); };
      if (g.type === 'Point') pt(g.coordinates, nama || 'T' + (i + 1));
      else if (g.type === 'MultiPoint') g.coordinates.forEach((c, j) => pt(c, (nama || 'T' + (i + 1)) + '.' + (j + 1)));
      else if (g.type === 'Polygon') cincin.push({ nama: nama || 'Poligon ' + (cincin.length + 1), c: (g.coordinates[0] || []).map(c => keWgs(c, z)) });
      else if (g.type === 'MultiPolygon') g.coordinates.forEach((p, j) => cincin.push({ nama: (nama || 'Poligon ' + (cincin.length + 1)) + (g.coordinates.length > 1 ? '-' + (j + 1) : ''), c: (p[0] || []).map(c => keWgs(c, z)) }));
    });
    if (!titik.length && !cincin.length) return { titik, galat: ['Berkas tidak berisi titik atau poligon.'] };
    if (!cincin.length) return { titik, galat };
    const poligon = [], dariSudut = !titik.length;
    cincin.forEach(r => {
      const c = r.c.slice();
      if (c.length > 1 && c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1]) c.pop();
      const pal = [];
      c.forEach((k, j) => {
        if (dariSudut) { const n = r.nama.replace(/\s+/g, '') + '.' + (j + 1); titik.push({ pal: n, lon: +k[0], lat: +k[1], ket: '' }); pal.push(n); return; }
        let best = null, bm = Infinity;
        titik.forEach(t => { const m = L.jarak(t.lat, t.lon, k[1], k[0]); if (m < bm) { bm = m; best = t; } });
        if (best && bm <= 5) { if (pal[pal.length - 1] !== best.pal) pal.push(best.pal); }
        else galat.push(r.nama + ': sudut ke-' + (j + 1) + ' tidak punya titik dalam 5 m (diabaikan)');
      });
      if (pal.length > 1 && pal[0] === pal[pal.length - 1]) pal.pop();
      if (pal.length >= 3) poligon.push(pal); else galat.push(r.nama + ': kurang dari 3 titik cocok, tidak dipakai untuk menilai arah');
    });
    return { titik, poligon, galat };
  }

  function langkah4(d, w) {
    w.innerHTML = '<h3>Aturan lapangan</h3>' +
      '<p>Titik dianggap dikerjakan bila punya foto geotag. Koordinat diukur terpisah dengan GNSS.</p>' +
      '<label class="trA-label">Buffer zona</label><div class="trA-seg">' + [10, 15, 20].map(b =>
        '<button data-b="' + b + '" class="' + (+d.buffer_m === b ? 'pilih' : '') + '">' + b + ' m</button>').join('') + '</div>' +
      '<p class="kecil">Keterangan wajib bila foto berjarak dari ' + (2 * d.buffer_m) + ' m (2× buffer). Nilai akhir buffer menunggu hasil uji lapangan.</p>' +
      '<label class="trA-label">Kode peringatan aktif</label>' +
      Object.keys(KODE).map(k => '<label class="trA-cek"><input type="checkbox" data-kode="' + k + '"' + (d.kodeAktif.includes(k) ? ' checked' : '') + '> ' + k + ' · ' + KODE[k] + '</label>').join('') +
      '<label class="trA-label">Kelonggaran arah nomor PAL (P08)</label><div class="trA-baris"><input id="trALonggar" type="number" min="0" max="60" step="5" value="' + (d.kelonggaranArah != null ? d.kelonggaranArah : 15) + '" style="width:80px"> <span class="kecil">derajat di tepi zona dalam. Nomor menyamping atau ke luar poligon dinilai sesuai; hanya yang menghadap ke dalam poligon diberi P08.</span></div>' +
      '<p class="kecil">P05 (jam HP), P06 (lokasi tiruan), P07 (foto ganda) selalu dicatat dan hanya tampil di sini.</p>' +
      '<label class="trA-label">Alasan baku "tidak bisa difoto"</label><p class="kecil">' + esc(d.alasan.join(' · ')) + '</p>';
    w.querySelectorAll('[data-b]').forEach(b => b.onclick = () => { d.buffer_m = +b.dataset.b; gambarSetup(); });
    simpanForm = () => {
      d.kodeAktif = [...w.querySelectorAll('[data-kode]')].filter(c => c.checked).map(c => c.dataset.kode);
      const lg = Number($('trALonggar').value); d.kelonggaranArah = isFinite(lg) ? Math.max(0, Math.min(60, lg)) : 15;
    };
  }

  function langkah5(d, w) {
    const masalah = [];
    if (!d.project.nama) masalah.push('Nama project kosong (langkah 1).');
    if (!d.titik.length) masalah.push('Belum ada titik (langkah 2).');
    const r = A.rencana, ctx = C();
    if (A.baru) {
      if (!d.namaRoom) d.namaRoom = window.BuatRoom ? window.BuatRoom.normal(d.project.nama) : (d.project.nama || '').toUpperCase();
      w.innerHTML = '<h3>Terbitkan sebagai room SUDESKA baru</h3>' +
        '<table class="trA-ringkas"><tr><td>Project</td><td>' + esc(d.project.nama || '-') + '</td></tr><tr><td>Titik</td><td>' + d.titik.length + '</td></tr>' +
        '<tr><td>Poligon batas</td><td>' + (Array.isArray(d.poligon) ? d.poligon.length : 'dari urutan titik') + '</td></tr><tr><td>Buffer</td><td>' + d.buffer_m + ' m</td></tr></table>' +
        '<div class="trA-form">' + isian('Nama room baru', 'trANamaRoom', d.namaRoom, 'mis. SUDESKA BLOK A') +
        isian('Email akun MEGA', 'trAEmail', ctx.emailLogin, '', 'email') +
        '<label>Kata sandi MEGA<input id="trASandi" type="password" autocomplete="current-password" placeholder="untuk menyegel tautan undangan"></label></div>' +
        '<p class="kecil">Room dibuat di akun MEGA ini, rencana langsung tersimpan di dalamnya, lalu tautan undangan + kode 5 huruf dibuat untuk dibagikan ke petugas. Kata sandi tidak disimpan.</p>' +
        (masalah.length ? '<div class="trA-peringatan">' + masalah.map(esc).join('<br>') + '</div>' : '') +
        '<p class="trA-merah kecil" id="trAGalatTerbit"></p>' +
        '<button class="tombol utama" id="trATerbit"' + (masalah.length ? ' disabled' : '') + '>Buat room &amp; terbitkan</button>';
      simpanForm = () => { d.namaRoom = nilai('trANamaRoom'); };
      $('trANamaRoom').onchange = simpanForm;
      $('trATerbit').onclick = terbitkanBaru;
      return;
    }
    w.innerHTML = '<h3>Terbitkan versi baru di room ini</h3>' +
      '<table class="trA-ringkas"><tr><td>Project</td><td>' + esc(d.project.nama || '-') + '</td></tr><tr><td>Titik</td><td>' + d.titik.length + '</td></tr>' +
      '<tr><td>Poligon batas</td><td>' + (Array.isArray(d.poligon) ? d.poligon.length : 'dari urutan titik') + '</td></tr><tr><td>Penugasan</td><td>semua titik untuk semua HP di room</td></tr>' +
      '<tr><td>Buffer</td><td>' + d.buffer_m + ' m</td></tr><tr><td>Versi</td><td>' + (r ? 'baru (sebelumnya ' + esc(tgl(r.versi)) + ')' : 'pertama') + '</td></tr></table>' +
      (masalah.length ? '<div class="trA-peringatan">' + masalah.map(esc).join('<br>') + '</div>' : '') +
      (r && r.terkunci ? '<div class="trA-peringatan">Rencana sedang dikunci untuk BA. Buka kunci dulu di Pemantauan.</div>' : '') +
      '<button class="tombol utama" id="trATerbit"' + (masalah.length || (r && r.terkunci) ? ' disabled' : '') + '>Terbitkan rencana</button>' +
      ((r && (r.kelompok || []).length) ? '<div id="trAUndangan">' + undanganKelompok(r) + '</div>' : '') + kotakUndangan();
    $('trATerbit').onclick = terbitkan;
    pasangUndangan(); pasangKotakUndangan();
    simpanForm = () => {};
  }

  function rencanaTerbit(d, r) {
    const versi = Date.now();
    const riwayat = ((r && r.riwayat) || []).concat([{ versi, ts: versi, oleh: oleh(), titik: d.titik.length, buffer: d.buffer_m }]);
    const x = Object.assign({}, d, { v: 1, versi, terbit: versi, oleh: oleh(), riwayat, terkunci: null, kelompok: [] });
    delete x.namaRoom;
    return x;
  }
  async function terbitkanBaru() {
    const d = A.draf, ctx = C(), galat = $('trAGalatTerbit'), b = $('trATerbit');
    d.namaRoom = nilai('trANamaRoom');
    const email = nilai('trAEmail'), sandi = $('trASandi').value;
    galat.textContent = '';
    if (!window.BuatRoom) { galat.textContent = 'Modul Buat room tidak termuat.'; return; }
    if (!sandi && !confirm('Kata sandi kosong: room dan rencana dibuat tanpa tautan undangan. Lanjutkan?')) return;
    const baru = rencanaTerbit(d, null);
    b.disabled = true; b.textContent = 'Membuat room…';
    try {
      const h = await window.BuatRoom.buat({ nama: d.namaRoom, sudeska: true, email, sandi, harusBaru: true,
        isi: async folder => {
          if (ctx.demo) { A.demo.clear(); A.demo.set('_tr_rencana.json', JSON.stringify(baru)); return; }
          await ctx.tulisJson(folder, '_tr_rencana.json', baru);
        } });
      $('trASandi').value = '';
      A.baru = false; A.draf = null; A.mode = 'pantau'; A.roomMuat = null; A.saring = 'semua'; A.undangan = h.undangan || null;
      if (!ctx.demo) await ctx.muatData(true);
      ctx.pilihRoom(h.nama);
      window.BuatRoom.hasil(h.nama, true, h.undangan, 'Rencana ' + (baru.project.nama || '') + ' (' + baru.titik.length + ' titik) terbit di room SUDESKA baru ini. Bagikan tautan dan kode ke petugas; HP mengambil rencana saat sinkron.');
      await muat();
    } catch (e) {
      galat.textContent = 'Gagal: ' + window.BuatRoom.pesanGalat(e);
      b.disabled = false; b.innerHTML = 'Buat room &amp; terbitkan';
    }
  }
  async function terbitkan() {
    const d = A.draf, r = A.rencana;
    const baru = rencanaTerbit(d, r);
    C().status('Menerbitkan rencana ke MEGA…');
    try {
      await tulis('_tr_rencana.json', baru);
      A.rencana = baru; A.draf = null;
      C().status('Rencana terbit (' + baru.titik.length + ' titik). HP petugas mengambilnya saat sinkron.');
      A.mode = 'setup'; A.langkah = 4; drafAwal(); A.langkah = 4; gambar();
    } catch (e) { C().status('Gagal menerbitkan: ' + (e.message || e), true); }
  }

  // Tautan per kelompok = tautan undangan room (dibuat di HP Host) + &kelompok=<id>.
  function undanganKelompok(r) {
    if (!r || !(r.kelompok || []).length) return r ? '<p class="kecil">Semua petugas memakai undangan room yang sama.</p>' : '';
    return '<h4>Undangan per kelompok</h4><p class="kecil">Tempel tautan undangan room dari HP Host (menu Room, Bagikan undangan). Tautan tiap kelompok membawa nama kelompoknya, jadi HP petugas langsung masuk ke kelompok itu.</p>' +
      '<input id="trALinkRoom" placeholder="https://dkpoint.pages.dev/?undangan=…" value="' + esc(sessionStorage.getItem('trA_link') || '') + '">' +
      '<div id="trALinkKel"></div>';
  }
  function pasangUndangan() {
    const inp = $('trALinkRoom'); if (!inp) return;
    const isi = () => {
      const dasar = inp.value.trim(); sessionStorage.setItem('trA_link', dasar);
      const box = $('trALinkKel');
      if (!/undangan=/.test(dasar)) { box.innerHTML = ''; return; }
      box.innerHTML = A.rencana.kelompok.map(k => {
        const link = dasar + (dasar.includes('?') ? '&' : '?') + 'kelompok=' + encodeURIComponent(k.id);
        const wa = 'https://wa.me/?text=' + encodeURIComponent('Undangan SUDESKA ' + (A.rencana.project.nama || '') + ' untuk ' + k.nama + ': ' + link);
        return '<div class="trA-undangan"><b>' + esc(k.nama) + '</b><code>' + esc(link) + '</code><button class="tombol hantu kecil" data-salin="' + esc(link) + '">Salin tautan</button>' +
          '<a class="tombol hantu kecil" target="_blank" rel="noopener" href="' + esc(wa) + '">Kirim lewat WhatsApp</a></div>';
      }).join('');
      box.querySelectorAll('[data-salin]').forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.salin); C().status('Tautan disalin'); } catch (e) {} });
    };
    inp.oninput = isi; isi();
  }

  /* =================== PEMANTAUAN =================== */
  function statusTitik(pal) {
    const st = L.statusTitik(A.gabungan, pal), d = L.keputusanAktif(A.keputusan, A.gabungan, pal);
    const foto = (A.gabungan.kunjungan[pal] || {}).foto || [];
    const kodeAdmin = [];
    foto.forEach(f => { if (f.mock) kodeAdmin.push('P06'); });
    return Object.assign(st, { keputusan: d, foto, kodeAdmin: [...new Set(kodeAdmin)] });
  }
  const kelOf = pal => (A.rencana.kelompok || []).find(k => (k.titik || []).includes(pal));
  function lolos(t) {
    const s = statusTitik(t.pal);
    switch (A.saring) {
      case 'belum': return s.status === 'belum';
      case 'terfoto': return s.status === 'terfoto';
      case 'alasan': return s.status === 'beralasan';
      case 'kode': return s.kode.length > 0;
      case 'ulang': return s.keputusan && s.keputusan.status === 'minta_ulang';
      default: return true;
    }
  }

  function gambarPantau() {
    const r = A.rencana, box = $('trAIsi');
    const s = { total: r.titik.length, terfoto: 0, belum: 0, alasan: 0, kode: 0 };
    r.titik.forEach(t => { const x = statusTitik(t.pal); if (x.status === 'terfoto') s.terfoto++; else if (x.status === 'beralasan') s.alasan++; else s.belum++; if (x.kode.length) s.kode++; });
    const kel = L.ringkasKelompok(r, A.gabungan, A.hp);
    const tanpaSinkron = kel.filter(k => !k.sinkronTerakhir);
    const petugas = A.hp.map((h, i) => ({ nama: h.nama || h.id, warna: WARNA_KEL[i % WARNA_KEL.length], tsSync: h.tsSync || null,
      titik: Object.keys(h.kunjungan || {}).filter(p => ((h.kunjungan[p] || {}).foto || []).length).length,
      alasan: Object.keys(h.kunjungan || {}).filter(p => (h.kunjungan[p] || {}).alasan).length }));
    box.innerHTML =
      (r.terkunci ? '<div class="trA-kunci">Dikunci untuk BA ' + esc(tgl(r.terkunci.ts)) + ' oleh ' + esc(r.terkunci.oleh) + (r.terkunci.catatan ? ' · Catatan: ' + esc(r.terkunci.catatan) : '') +
        (setelahKunci() ? ' · ' + setelahKunci() + ' foto masuk setelah kunci, tidak dihitung' : '') +
        ' <button class="tombol hantu kecil" id="trABukaKunci">Buka kunci</button></div>' : '') +
      '<div class="trA-aturan">Penilaian: foto geotag · Buffer zona ' + r.buffer_m + ' m · Koordinat dari GNSS terpisah · Data masuk saat sinkron HP</div>' +
      '<div class="trA-stat">' + [['Titik rencana', s.total], ['Terfoto', s.terfoto], ['Belum', s.belum], ['Dengan alasan', s.alasan], ['Ada kode', s.kode]].map(x => '<div><b>' + x[1] + '</b><span>' + x[0] + '</span></div>').join('') + '</div>' +
      '<div class="trA-dua2"><div>' +
        '<div class="trA-baris"><div class="trA-seg">' + ['peta', 'tabel'].map(v => '<button data-t="' + v + '" class="' + (A.tampil === v ? 'pilih' : '') + '">' + (v === 'peta' ? 'Peta' : 'Tabel') + '</button>').join('') + '</div>' +
        '<div class="trA-saring">' + [['semua', 'Semua'], ['belum', 'Belum'], ['terfoto', 'Terfoto'], ['alasan', 'Alasan'], ['kode', 'Ada kode'], ['ulang', 'Foto ulang']].map(x =>
          '<button data-s="' + x[0] + '" class="' + (A.saring === x[0] ? 'pilih' : '') + '">' + x[1] + '</button>').join('') + '</div></div>' +
        '<div id="trATampil"></div></div>' +
        '<div><div id="trADetail" class="trA-kartu"><p class="kecil">Klik titik di peta atau baris tabel untuk melihat foto, kode, dan memberi keputusan.</p></div>' +
        (kel.length ? '<div class="trA-kartu"><h3>Target per kelompok</h3>' + kel.map((k, i) => {
          const pct = k.target ? Math.min(100, Math.round(k.selesai * 100 / k.target)) : 0;
          return '<div class="trA-kel"><div><b><i style="background:' + WARNA_KEL[i % WARNA_KEL.length] + '"></i>' + esc(k.nama) + '</b><span>' + k.selesai + '/' + k.target + '</span></div>' +
            '<div class="trA-bar"><i style="width:' + pct + '%"></i></div><small>' + (k.sinkronTerakhir ? 'Sinkron terakhir ' + esc(tgl(k.sinkronTerakhir)) : 'Belum sinkron') +
            (k.hp.length ? ' · ' + k.hp.map(h => esc(h.nama)).join(', ') : '') + (k.beralasan ? ' · ' + k.beralasan + ' beralasan' : '') + '</small></div>';
        }).join('') + '</div>' :
          '<div class="trA-kartu"><h3>Progres per petugas</h3>' + (petugas.length ? petugas.map(h =>
            '<div class="trA-kel"><div><b><i style="background:' + h.warna + '"></i>' + esc(h.nama) + '</b><span>' + h.titik + ' titik</span></div>' +
            '<small>' + (h.tsSync ? 'Sinkron terakhir ' + esc(tgl(h.tsSync)) : 'Belum sinkron') + (h.alasan ? ' · ' + h.alasan + ' beralasan' : '') + '</small></div>').join('')
            : '<p class="kecil">Belum ada HP yang sinkron.</p>') + '</div>') +
        kotakUndangan() +
        '<div class="trA-kartu"><h3>Berita acara</h3>' +
          (r.terkunci ? '' : '<button class="tombol utama" id="trAKunci">Kunci untuk BA</button>') +
          (tanpaSinkron.length && !r.terkunci ? '<p class="kecil">Belum sinkron: ' + esc(tanpaSinkron.map(k => k.nama).join(', ')) + '. Mengunci butuh catatan.</p>' : '') +
          '<div class="trA-baris"><button class="tombol hantu" id="trARekap">Rekap BA (cetak)</button><button class="tombol hantu" id="trACsv">Ekspor tabel (CSV)</button><button class="tombol hantu" id="trAMuat">Muat ulang</button></div></div>' +
      '</div></div>';
    box.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { A.tampil = b.dataset.t; gambarPantau(); });
    box.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { A.saring = b.dataset.s; gambarPantau(); });
    if ($('trAKunci')) $('trAKunci').onclick = () => kunci(tanpaSinkron);
    if ($('trABukaKunci')) $('trABukaKunci').onclick = bukaKunci;
    $('trARekap').onclick = rekap;
    $('trACsv').onclick = eksporCsv;
    $('trAMuat').onclick = muat;
    pasangKotakUndangan();
    gambarTampil();
    if (A.pilih) detail(A.pilih);
  }

  function gambarTampil() {
    const w = $('trATampil'), daftar = A.rencana.titik.filter(lolos), adaKelT = (A.rencana.kelompok || []).length > 0;
    if (A.tampil === 'tabel') {
      w.innerHTML = '<div class="trA-gulir"><table class="trA-tabel"><thead><tr><th>PAL</th>' + (adaKelT ? '<th>Kelompok</th>' : '') + '<th>Status</th><th>Kode</th><th>Jarak foto</th><th>Nomor PAL</th><th>Foto</th><th>Oleh</th><th>Keputusan</th></tr></thead><tbody>' +
        daftar.map(t => {
          const s = statusTitik(t.pal), k = kelOf(t.pal), f0 = s.foto.find(f => f.id === s.fotoUtama), fa = arahFoto(s);
          return '<tr data-pal="' + esc(t.pal) + '" class="' + (A.pilih === t.pal ? 'pilih' : '') + '"><td><b>' + esc(t.pal) + '</b></td>' + (adaKelT ? '<td>' + esc(k ? k.nama : '-') + '</td>' : '') + '<td>' + chip(s) + '</td>' +
            '<td>' + esc(s.kode.concat(s.kodeAdmin).join(', ') || '-') + '</td><td>' + (f0 && f0.jarak != null ? Math.round(f0.jarak) + ' m' : '-') + '</td>' +
            '<td class="' + (fa ? (fa.arahSesuai ? 'trA-ok' : 'trA-merah') : '') + '">' + esc(teksNomor(fa)) + '</td><td>' + s.jmlFoto + '</td>' +
            '<td>' + esc([...new Set(s.foto.map(f => f.oleh))].join(', ') || s.alasan && (A.gabungan.kunjungan[t.pal] || {}).alasanOleh || '-') + '</td><td>' + esc(teksKeputusan(s.keputusan)) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
      w.querySelectorAll('[data-pal]').forEach(tr => tr.onclick = () => { A.pilih = tr.dataset.pal; gambarTampil(); detail(A.pilih); });
      return;
    }
    const adaKel = (A.rencana.kelompok || []).length;
    const jejak = !A.jejak ? [] : adaKel ? A.rencana.kelompok.map((k, i) => ({ warna: WARNA_KEL[i % WARNA_KEL.length], garis: A.hp.filter(h => h.kelompok === k.id).map(h => h.jejak || []) }))
      : A.hp.map((h, i) => ({ warna: WARNA_KEL[i % WARNA_KEL.length], garis: [h.jejak || []] }));
    w.innerHTML = petaSvg(A.rencana.titik, { buffer: A.rencana.buffer_m, status: statusTitik, jejak, pilih: A.pilih, tampil: new Set(daftar.map(t => t.pal)), klik: true, rencana: A.rencana }) +
      '<div class="trA-legenda"><span class="ok">Terfoto</span><span class="kode">Ada kode</span><span class="alasan">Beralasan</span><span class="belum">Belum</span><span class="ulang">Foto ulang diminta</span><span class="arah">Panah: arah nomor rencana</span>' +
      '<label><input type="checkbox" id="trAJejak"' + (A.jejak ? ' checked' : '') + '> Jejak ' + (adaKel ? 'kelompok' : 'petugas') + ' (sinkron terakhir)</label></div>';
    $('trAJejak').onchange = e => { A.jejak = e.target.checked; gambarTampil(); };
    w.querySelectorAll('[data-pal]').forEach(b => b.onclick = () => { A.pilih = b.dataset.pal; gambarTampil(); detail(A.pilih); });
  }
  function chip(s) {
    if (s.keputusan && s.keputusan.status === 'minta_ulang') return '<span class="trA-chip ulang">Foto ulang diminta</span>';
    if (s.status === 'terfoto') return '<span class="trA-chip ' + (s.kode.length ? 'kode' : 'ok') + '">Terfoto</span>';
    if (s.status === 'beralasan') return '<span class="trA-chip alasan">Alasan</span>';
    return '<span class="trA-chip belum">Belum</span>';
  }
  const teksKeputusan = d => !d ? '-' : d.status === 'minta_ulang' ? 'Foto ulang diminta' + (d.tenggat ? ' (tenggat ' + d.tenggat + ')' : '') : d.status === 'diterima' ? 'Alasan diterima' : 'Ditandai wajar';
  function warnaStatus(s) {
    if (s.keputusan && s.keputusan.status === 'minta_ulang') return '#DC2626';
    if (s.status === 'terfoto') return s.kode.length ? '#D97706' : '#16A34A';
    return s.status === 'beralasan' ? '#0A84FF' : '#8794A8';
  }

  // Peta skema SVG: titik + lingkaran zona + foto di luar zona + jejak. Dipakai Setup dan Pemantauan.
  function petaSvg(titik, o) {
    const W = 640, H = 440;
    if (!titik.length) return '';
    const semua = titik.map(t => [t.lon, t.lat]);
    (o.jejak || []).forEach(k => k.garis.forEach(g => g.forEach(j => semua.push([j[2], j[1]]))));
    const xs = semua.map(a => a[0]), ys = semua.map(a => a[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const mx = 111320 * Math.cos(cy * Math.PI / 180), my = 110574, ruang = 2 * (o.buffer || 15) + 20;
    const sk = Math.min(W / ((Math.max(...xs) - Math.min(...xs)) * mx + 2 * ruang), H / ((Math.max(...ys) - Math.min(...ys)) * my + 2 * ruang));
    const xy = (lon, lat) => [W / 2 + (lon - cx) * mx * sk, H / 2 - (lat - cy) * my * sk];
    const rz = Math.max(5, (o.buffer || 15) * sk);
    let s = '<svg class="trA-peta" viewBox="0 0 ' + W + ' ' + H + '">';
    // Batas poligon dan panah arah nomor rencana (ke luar poligon).
    let zona = {};
    if (o.rencana) {
      const per = {}; titik.forEach(t => { per[t.pal] = t; });
      const cincin = Array.isArray(o.rencana.poligon) ? o.rencana.poligon : (titik.length >= 3 ? [titik.map(t => t.pal)] : []);
      cincin.forEach(c => {
        const p = (c || []).map(n => per[n]).filter(Boolean);
        if (p.length >= 3) s += '<polygon fill="#C6282810" stroke="#C62828" stroke-width="1.4" stroke-dasharray="7 4" points="' + p.map(t => xy(t.lon, t.lat).map(v => v.toFixed(1)).join(',')).join(' ') + '"/>';
      });
      try { zona = L.zonaArahNomor(o.rencana); } catch (_) { zona = {}; }
    }
    (o.jejak || []).forEach(k => k.garis.forEach(g => { if (g.length > 1) s += '<polyline fill="none" stroke="' + k.warna + '" stroke-width="2" stroke-dasharray="6 4" opacity=".75" points="' + g.map(j => xy(j[2], j[1]).map(v => v.toFixed(1)).join(',')).join(' ') + '"/>'; }));
    titik.forEach(t => {
      const [x, y] = xy(t.lon, t.lat);
      const st = o.status ? o.status(t.pal) : null;
      const warna = st ? warnaStatus(st) : (o.dekat && o.dekat.has(t.pal) ? '#D97706' : '#0A84FF');
      const redup = o.tampil && !o.tampil.has(t.pal) ? ' opacity=".25"' : '';
      if (st) st.foto.forEach(f => {
        if (f.lat == null || !f.kode || !(f.kode.includes('P01') || f.kode.includes('P04'))) return;
        const [fx, fy] = xy(f.lon, f.lat);
        s += '<line x1="' + x.toFixed(1) + '" y1="' + y.toFixed(1) + '" x2="' + fx.toFixed(1) + '" y2="' + fy.toFixed(1) + '" stroke="#D97706" stroke-dasharray="3 3"' + redup + '/><circle cx="' + fx.toFixed(1) + '" cy="' + fy.toFixed(1) + '" r="3.5" fill="#D97706"' + redup + '/>';
      });
      const z = zona[t.pal];
      if (z) {
        const r0 = Math.max(16, rz + 6), r1 = r0 + 18, ra = z.rencana * Math.PI / 180;
        const ax = x + Math.sin(ra) * r1, ay = y - Math.cos(ra) * r1, bx = x + Math.sin(ra) * r0, by = y - Math.cos(ra) * r0;
        const k1 = ra + 2.6, k2 = ra - 2.6;
        s += '<g' + redup + ' class="trA-arah"><line x1="' + bx.toFixed(1) + '" y1="' + by.toFixed(1) + '" x2="' + ax.toFixed(1) + '" y2="' + ay.toFixed(1) + '" stroke="#C62828" stroke-width="2"/>' +
          '<polygon fill="#C62828" points="' + [[ax, ay], [ax + Math.sin(k1) * 7, ay - Math.cos(k1) * 7], [ax + Math.sin(k2) * 7, ay - Math.cos(k2) * 7]].map(q => q.map(v => v.toFixed(1)).join(',')).join(' ') + '"/></g>';
      }
      s += '<g' + redup + '><circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + rz.toFixed(1) + '" fill="' + warna + '1f" stroke="' + warna + '" stroke-width="' + (o.pilih === t.pal ? 3 : 1.3) + '"' + (st && st.status === 'belum' ? ' stroke-dasharray="4 3"' : '') + '/>' +
        '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="3" fill="' + warna + '"/><text x="' + (x + 6).toFixed(1) + '" y="' + (y - 6).toFixed(1) + '" font-size="11" fill="#0B1F36">' + esc(t.pal) + '</text>' +
        (o.klik ? '<circle data-pal="' + esc(t.pal) + '" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + Math.max(12, rz).toFixed(1) + '" fill="transparent" style="cursor:pointer"><title>' + esc(t.pal) + '</title></circle>' : '') + '</g>';
    });
    return s + '</svg>';
  }

  function cariFotoBaris(f) {
    const rows = (C().rows || []).filter(r => r.room === C().roomDipilih() && r.ts && Math.abs(r.ts - f.waktu) < 3000);
    const nama = String(f.oleh || '').trim().toLowerCase();
    return rows.find(r => String(r.petugas || '').trim().toLowerCase() === nama) || (rows.length === 1 ? rows[0] : null);
  }

  function detail(pal) {
    const w = $('trADetail'); if (!w) return;
    const t = A.rencana.titik.find(x => x.pal === pal); if (!t) return;
    const s = statusTitik(pal), k = kelOf(pal), kj = A.gabungan.kunjungan[pal] || {};
    const d = A.keputusan.titik[pal];
    const foto = s.foto.slice().sort((a, b) => a.waktu - b.waktu).map(f => {
      const r = cariFotoBaris(f);
      return '<div class="trA-foto">' + (r && r.th ? '<img src="' + esc(r.th) + '" alt="">' : '<span class="trA-tanpa">foto</span>') +
        '<div><b>' + esc(tgl(f.waktu)) + '</b><small>' + esc(f.oleh) + (f.jarak != null ? ' · ' + Math.round(f.jarak) + ' m dari titik' : '') + (f.akurasi != null ? ' · GPS ±' + Math.round(f.akurasi) + ' m' : '') + '</small>' +
        ((f.kode || []).length ? '<small>' + f.kode.map(c => esc(c + ' ' + (KODE[c] || ''))).join(' · ') + '</small>' : '') +
        (f.arahSesuai != null ? '<small class="' + (f.arahSesuai ? 'trA-ok' : 'trA-merah') + '">Nomor PAL ' + (f.arahSesuai ? 'sesuai' : 'tidak sesuai (P08)') + ' · terbaca ' + esc(teksArah(f.arahNomor)) + ' · kamera ' + esc(teksArah(f.arahKamera)) + '</small>' : (f.arahKamera === null ? '<small>Arah nomor tidak dinilai (kompas tidak tersedia)</small>' : '')) +
        (f.verifikasi ? '<small>Kode verifikasi ' + esc(f.verifikasi) + (cekVerif(f, pal) ? ' · cocok dengan data' : ' · <span class="trA-merah">tidak cocok dengan data</span>') + '</small>' : '') +
        (f.mock ? '<small class="trA-merah">P06 lokasi tiruan terdeteksi</small>' : '') +
        (f.dipindah ? '<small>Dipindah dari ' + esc(f.dipindah) + '</small>' : '') + (f.ket ? '<small>Keterangan: ' + esc(f.ket) + '</small>' : '') + '</div></div>';
    }).join('');
    const kunci = !!A.rencana.terkunci;
    const z = zonaRencana()[pal];
    w.innerHTML = '<h3>' + esc(pal) + ' ' + chip(s) + '</h3><p class="kecil">' + esc(t.ket || '') + ' · ' + esc(k ? k.nama : 'tanpa kelompok') + '</p>' +
      '<p class="kecil">' + (z ? 'Arah nomor rencana ' + esc(teksArah(z.rencana)) + ' · zona tidak sesuai (ke dalam poligon) ' + esc(teksArah(z.mulai)) + ' sampai ' + esc(teksArah(z.mulai + z.lebar)) : 'Arah nomor tidak dinilai untuk titik ini.') + '</p>' +
      (kj.alasan ? '<p><b>Alasan:</b> ' + esc(kj.alasan) + (kj.alasanKet ? ' (' + esc(kj.alasanKet) + ')' : '') + ' · ' + esc(kj.alasanOleh || '') + '</p>' : '') +
      (foto || '<p class="kecil">Belum ada foto.</p>') +
      (d ? '<p class="kecil">Keputusan: ' + esc(teksKeputusan(d)) + (d.catatan ? ' · ' + esc(d.catatan) : '') + ' · ' + esc(tgl(d.ts)) + '</p>' : '') +
      (kunci ? '' : '<div class="trA-baris">' +
        (kj.alasan ? '<button class="tombol hantu" data-kp="diterima">Terima alasan</button>' : '') +
        '<button class="tombol hantu" data-kp="minta_ulang">Minta foto ulang</button>' +
        (s.kode.length ? '<button class="tombol hantu" data-kp="wajar">Tandai wajar</button>' : '') +
        (d ? '<button class="tombol hantu" data-kp="hapus">Hapus keputusan</button>' : '') + '</div>') +
      ((d && d.riwayat && d.riwayat.length) ? '<details><summary class="kecil">Riwayat keputusan</summary>' + d.riwayat.map(x => '<p class="kecil">' + esc(tgl(x.ts)) + ' · ' + esc(teksKeputusan(x)) + (x.catatan ? ' · ' + esc(x.catatan) : '') + '</p>').join('') + '</details>' : '');
    w.querySelectorAll('[data-kp]').forEach(b => b.onclick = () => putuskan(pal, b.dataset.kp));
  }

  async function putuskan(pal, status) {
    let catatan = '', tenggat = '';
    if (status === 'minta_ulang') {
      catatan = prompt('Alasan meminta foto ulang ' + pal + ' (dikirim ke semua HP kelompok):', '');
      if (catatan === null) return;
      tenggat = prompt('Tenggat (YYYY-MM-DD, boleh kosong):', '') || '';
    } else if (status !== 'hapus') {
      catatan = prompt('Catatan (boleh kosong):', '');
      if (catatan === null) return;
    }
    const kp = A.keputusan, lama = kp.titik[pal];
    const riwayat = ((lama && lama.riwayat) || []).concat(lama ? [{ status: lama.status, catatan: lama.catatan, ts: lama.ts, oleh: lama.oleh, tenggat: lama.tenggat }] : []);
    if (status === 'hapus') { kp.titik[pal] = undefined; delete kp.titik[pal]; }
    else kp.titik[pal] = { status, catatan: (catatan || '').trim(), tenggat: tenggat.trim(), oleh: oleh(), ts: Date.now(), riwayat };
    kp.diubah = Date.now();
    C().status('Menyimpan keputusan…');
    try { await tulis('_tr_keputusan.json', kp); C().status('Keputusan ' + pal + ' tersimpan. HP menerimanya saat sinkron.'); gambarPantau(); }
    catch (e) { C().status('Gagal menyimpan keputusan: ' + (e.message || e), true); }
  }

  async function kunci(tanpaSinkron) {
    let catatan = '';
    if (tanpaSinkron.length) {
      catatan = prompt('Kelompok belum sinkron: ' + tanpaSinkron.map(k => k.nama).join(', ') + '.\nCatatan ini ikut tercetak di BA. Tulis catatan untuk tetap mengunci:', '');
      if (!catatan || !catatan.trim()) { C().status('Kunci dibatalkan: catatan wajib bila ada kelompok belum sinkron.', true); return; }
    } else if (!confirm('Kunci rencana untuk BA? HP tidak bisa menambah foto titik setelah sinkron.')) return;
    const r = Object.assign({}, A.rencana, { terkunci: { ts: Date.now(), oleh: oleh(), catatan: (catatan || '').trim() } });
    try { await tulis('_tr_rencana.json', r); A.rencana = r; hitungGabungan(); C().status('Rencana dikunci untuk BA.'); gambarPantau(); }
    catch (e) { C().status('Gagal mengunci: ' + (e.message || e), true); }
  }
  async function bukaKunci() {
    if (!confirm('Buka kunci BA? Petugas bisa menambah foto lagi.')) return;
    const r = Object.assign({}, A.rencana, { terkunci: null });
    try { await tulis('_tr_rencana.json', r); A.rencana = r; hitungGabungan(); C().status('Kunci dibuka.'); gambarPantau(); }
    catch (e) { C().status('Gagal membuka kunci: ' + (e.message || e), true); }
  }

  function barisEkspor() {
    return A.rencana.titik.map(t => {
      const s = statusTitik(t.pal), k = kelOf(t.pal), kj = A.gabungan.kunjungan[t.pal] || {}, f0 = s.foto.find(f => f.id === s.fotoUtama), fa = arahFoto(s), z = zonaRencana()[t.pal];
      return { _kel: k ? k.id : '', PAL: t.pal, Kelompok: k ? k.nama : '', Status: s.status === 'terfoto' ? 'Terfoto' : s.status === 'beralasan' ? 'Beralasan' : 'Belum',
        Kode: s.kode.concat(s.kodeAdmin).join(' '), Jarak_m: f0 && f0.jarak != null ? Math.round(f0.jarak) : '', Akurasi_m: f0 && f0.akurasi != null ? Math.round(f0.akurasi) : '',
        Jumlah_foto: s.jmlFoto, Waktu_foto: f0 ? tgl(f0.waktu) : '', Oleh: [...new Set(s.foto.map(f => f.oleh))].join(' / '),
        Arah_rencana: z ? Math.round(z.rencana) : '', Arah_nomor_lapangan: fa && fa.arahNomor != null ? Math.round(fa.arahNomor) : '', Penomoran: fa ? (fa.arahSesuai ? 'Sesuai' : 'Tidak sesuai') : '',
        Kode_verifikasi: f0 && f0.verifikasi ? f0.verifikasi : '',
        Alasan: kj.alasan ? kj.alasan + (kj.alasanKet ? ': ' + kj.alasanKet : '') : '', Keterangan: f0 && f0.ket ? f0.ket : '', Keputusan: s.keputusan ? teksKeputusan(s.keputusan) : '' };
    });
  }
  // Kode verifikasi dihitung ulang dari data foto (sama dengan HP); tidak cocok berarti data berubah setelah foto diambil.
  function cekVerif(f, pal) {
    return L.kodeVerifikasi({ pal: f.palVerif || pal, lat: f.lat, lon: f.lon, waktu: f.waktuVerif || f.waktu, arahKamera: f.arahKamera, jarak: f.jarakVerif != null ? f.jarakVerif : f.jarak, uid: f.uid }) === f.verifikasi;
  }
  function eksporCsv() {
    const b = barisEkspor(), kol = Object.keys(b[0] || { PAL: '' }).filter(k => k !== '_kel');
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const teks = '\uFEFF' + kol.join(';') + '\n' + b.map(r => kol.map(k => q(r[k])).join(';')).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([teks], { type: 'text/csv' }));
    a.download = 'titik-rencana_' + C().roomDipilih() + '.csv'; document.body.appendChild(a); a.click(); a.remove();
  }

  function rekap() {
    const r = A.rencana, kel = L.ringkasKelompok(r, A.gabungan, A.hp), b = barisEkspor();
    const kelompokan = (r.kelompok && r.kelompok.length ? r.kelompok : [{ id: '', nama: 'Semua titik' }]).map(k => ({ k, baris: b.filter(x => !k.id || x._kel === k.id) }));
    const versiApp = [...new Set(A.hp.map(h => h.versiApp).filter(Boolean))].join(', ') || '-';
    const html = '<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Rekap SUDESKA ' + esc(r.project.nama) + '</title><style>' +
      'body{font:12px/1.45 system-ui,Arial,sans-serif;color:#111;margin:24px}h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:18px 0 6px}' +
      'table{border-collapse:collapse;width:100%;margin-bottom:8px}th,td{border:1px solid #999;padding:3px 5px;text-align:left;vertical-align:top}th{background:#eee}' +
      '.meta td{border:0;padding:1px 8px 1px 0}.kecil{color:#555;font-size:11px}@media print{button{display:none}}</style></head><body>' +
      '<button onclick="print()">Cetak / simpan PDF</button>' +
      '<h1>Rekap SUDESKA</h1><table class="meta"><tr><td>Project</td><td>' + esc(r.project.nama) + '</td></tr><tr><td>Surat tugas</td><td>' + esc(r.project.surat || '-') + '</td></tr>' +
      '<tr><td>Lokasi</td><td>' + esc(r.project.lokasi || '-') + '</td></tr><tr><td>Room</td><td>' + esc(C().roomDipilih()) + '</td></tr>' +
      '<tr><td>Versi rencana</td><td>' + esc(tgl(r.versi)) + '</td></tr><tr><td>Buffer zona</td><td>' + r.buffer_m + ' m (keterangan wajib dari ' + 2 * r.buffer_m + ' m)</td></tr>' +
      '<tr><td>Versi aplikasi HP</td><td>' + esc(versiApp) + '</td></tr>' +
      '<tr><td>Status kunci</td><td>' + (r.terkunci ? 'Dikunci ' + esc(tgl(r.terkunci.ts)) + ' oleh ' + esc(r.terkunci.oleh) + (r.terkunci.catatan ? '. Catatan: ' + esc(r.terkunci.catatan) : '') : 'Belum dikunci') + '</td></tr>' +
      '<tr><td>Dicetak</td><td>' + esc(tgl(Date.now())) + '</td></tr></table>' +
      '<h2>Ringkasan per kelompok</h2><table><tr><th>Kelompok</th><th>Target</th><th>Terfoto</th><th>Beralasan</th><th>Ada kode</th><th>Sinkron terakhir</th></tr>' +
      (kel.length ? kel.map(k => '<tr><td>' + esc(k.nama) + '</td><td>' + k.target + '</td><td>' + k.selesai + '</td><td>' + k.beralasan + '</td><td>' + k.berkode + '</td><td>' + esc(k.sinkronTerakhir ? tgl(k.sinkronTerakhir) : 'Belum sinkron') + '</td></tr>').join('') :
        '<tr><td>Semua</td><td>' + b.length + '</td><td>' + b.filter(x => x.Status === 'Terfoto').length + '</td><td>' + b.filter(x => x.Status === 'Beralasan').length + '</td><td>' + b.filter(x => x.Kode).length + '</td><td>-</td></tr>') + '</table>' +
      kelompokan.map(g => '<h2>' + esc(g.k.nama) + '</h2><table><tr><th>PAL</th><th>Status</th><th>Kode</th><th>Jarak</th><th>Penomoran PAL</th><th>Foto</th><th>Waktu</th><th>Oleh</th><th>Alasan / keterangan</th><th>Keputusan admin</th></tr>' +
        g.baris.map(x => '<tr><td>' + esc(x.PAL) + '</td><td>' + esc(x.Status) + '</td><td>' + esc(x.Kode || '-') + '</td><td>' + esc(x.Jarak_m !== '' ? x.Jarak_m + ' m' : '-') + '</td><td>' + esc(x.Penomoran ? x.Penomoran + (x.Arah_nomor_lapangan !== '' ? ' (' + x.Arah_nomor_lapangan + '°, rencana ' + x.Arah_rencana + '°)' : '') : '-') + '</td><td>' + x.Jumlah_foto + '</td><td>' + esc(x.Waktu_foto || '-') + '</td><td>' + esc(x.Oleh || '-') + '</td><td>' + esc([x.Alasan, x.Keterangan].filter(Boolean).join('; ') || '-') + '</td><td>' + esc(x.Keputusan || '-') + '</td></tr>').join('') + '</table>').join('') +
      '<h2>Legenda kode</h2><p class="kecil">P01 foto di luar zona ' + r.buffer_m + ' m · P02 akurasi GPS lebih besar dari buffer · P03 foto tanpa geotag · P04 foto lebih dekat ke titik lain · P06 lokasi tiruan terdeteksi (hanya admin) · P08 nomor PAL menghadap ke dalam poligon (kelonggaran ' + (r.kelonggaranArah != null ? r.kelonggaranArah : 15) + '°; arah nomor = arah kamera + 180°). Kode tidak membatalkan centang; titik dihitung selesai bila punya foto geotag. Koordinat titik diukur terpisah dengan GNSS.</p>' +
      '</body></html>';
    const w = window.open('', '_blank');
    if (!w) { C().status('Jendela rekap diblokir browser. Izinkan pop-up.', true); return; }
    w.document.open(); w.document.write(html); w.document.close();
  }

  /* ---------- demo (spacedkpoint?demo) ---------- */
  function isiDemo() {
    const lat0 = -7.85, lon0 = 110.42, M = 111194.93;
    const titik = Array.from({ length: 10 }, (_, i) => ({ pal: 'RB.' + (i + 1), lat: lat0 + (i % 5) * 120 / M, lon: lon0 + Math.floor(i / 5) * 160 / M, ket: i % 3 ? 'Patok batas' : 'Belokan' }));
    titik[6].lat = titik[5].lat + 22 / M; titik[6].lon = titik[5].lon;
    const versi = Date.now() - 3 * 864e5;
    A.demo.set('_tr_rencana.json', JSON.stringify({ v: 1, versi, terbit: versi, oleh: 'demo', project: { nama: 'Rekonstruksi batas Blok A', surat: 'ST.12/BPKH/2026', lokasi: 'Desa Contoh', zonaUtm: 49 },
      buffer_m: 15, kodeAktif: ['P01', 'P02', 'P03', 'P04', 'P08'], kelonggaranArah: 15, alasan: ALASAN, titik,
      poligon: [['RB.1', 'RB.2', 'RB.3', 'RB.4', 'RB.5', 'RB.10', 'RB.9', 'RB.8', 'RB.7', 'RB.6']],
      kelompok: [], riwayat: [] }));
    const jejak = titik.slice(0, 4).map((t, i) => [versi + i * 6e5, t.lat - 8 / M, t.lon - 6 / M]);
    A.demo.set('_tr_progres_DEWI.json', JSON.stringify({ id: 'DEWI', nama: 'Dewi', tsSync: Date.now() - 36e5, versiApp: '4.26.0', jejak, kunjungan: {
      'RB.1': { foto: [{ id: 'F1', waktu: versi + 1e5, kode: [], jarak: 4, akurasi: 5, arahKamera: 40, arahNomor: 220, arahSesuai: true }] },
      'RB.2': { foto: [{ id: 'F2', waktu: versi + 7e5, kode: ['P01'], jarak: 28, akurasi: 6, lat: titik[1].lat + 28 / M, lon: titik[1].lon }] },
      'RB.3': { foto: [], alasan: 'Patok hilang', alasanKet: 'tidak ada bekas galian', alasanWaktu: versi + 9e5 },
      'RB.4': { foto: [{ id: 'F4', waktu: versi + 12e5, kode: ['P08'], jarak: 6, akurasi: 4, arahKamera: 270, arahNomor: 90, arahSesuai: false }] } } }));
    A.demo.set('_tr_keputusan.json', JSON.stringify({ v: 1, titik: { 'RB.4': { status: 'minta_ulang', catatan: 'Foto buram', tenggat: '2026-12-31', ts: versi + 13e5, oleh: 'demo', riwayat: [] } } }));
  }

  window.TitikRencanaAdmin = { muat };
})();
