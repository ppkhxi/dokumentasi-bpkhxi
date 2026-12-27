/* Titik Rencana (tahap 1, sisi petugas, offline).
   Layar ceklist titik rencana + kartu zona + foto dari titik memakai kamera geotag dkpoint.
   Logika murni ada di js/titik-rencana-logika.js (TRLogika). Rencana diimpor lokal dari CSV
   untuk uji; sinkron dari room menyusul di tahap 2. */
(function () {
  'use strict';
  const L = window.TRLogika;
  const N = () => window.DokumentasiNative;
  const ALASAN = ['Patok hilang', 'Patok tertimbun', 'Longsor / banjir', 'Akses ditolak', 'Tidak aman', 'Patok tidak ditemukan', 'Lainnya'];
  const simpan = L.buatPenyimpanan({ ambil: id => ambilCeklist(id), simpan: rec => simpanCeklist(rec) });
  const el = id => document.getElementById(id);
  const room = () => L.kunciRoom(S.room);

  const TR = window.TR = {
    aktif: null,            // {pal} selama kamera dibuka dari Titik Rencana
    keadaan: null,          // keadaan terakhir pelacak zona
    rencana: null, progres: null, pelacak: null,
    tampilan: 'daftar',
    gagalBeruntun: {},      // pal -> jumlah foto berkode P01/P02 berturut
    _pindah: {},            // id foto -> data titik setelah dipindah (dipakai sinkron agar tidak tertimpa)
    _poll: null, _gpsNative: false, _waktuTerakhir: 0, _diZonaSebelum: null, _lewatiBersihkan: false
  };
  Object.assign(TR, simpan);

  /* ---------- Data ---------- */
  async function muat() {
    TR.keadaan = null; TR._fix = null; TR._waktuTerakhir = 0; TR._posTerakhir = null;
    TR.rencana = await simpan.ambilRencana(room());
    TR.progres = await simpan.ambilProgres(room());
    const B = (TR.rencana && TR.rencana.buffer_m) || 15;
    TR.pelacak = new L.PelacakZona(TR.rencana ? TR.rencana.titik : [], { buffer: B });
    TR.pelacak.aturSelesai(selesaiSet());
  }
  const buffer = () => (TR.rencana && TR.rencana.buffer_m) || 15;
  function selesaiSet() {
    const s = new Set();
    if (TR.rencana) TR.rencana.titik.forEach(t => { if (L.statusTitik(TR.progres, t.pal).status !== 'belum') s.add(t.pal); });
    return s;
  }
  async function jumlahMenunggu() {
    try { return (await ambilSemua()).filter(f => f.titik && L.kunciRoom(f.room) === room() && f.status !== 'terkirim').length; }
    catch (e) { return 0; }
  }

  /* ---------- GPS ---------- */
  function mulaiPantau() {
    hentikanPantau();
    const n = N();
    TR._gpsNative = !!(n && n.trGpsMulai && n.trGpsMulai());
    TR._poll = setInterval(bacaGps, 1000);
    bacaGps();
  }
  function hentikanPantau() {
    if (TR._poll) clearInterval(TR._poll);
    TR._poll = null;
    const n = N();
    if (TR._gpsNative && n && n.trGpsBerhenti) { try { n.trGpsBerhenti(); } catch (e) {} }
    TR._gpsNative = false;
  }
  function bacaFix() {
    const n = N();
    if (TR._gpsNative && n && n.trGpsBaca) {
      let s = ''; try { s = n.trGpsBaca(); } catch (e) {}
      if (!s) return null;
      let f; try { f = JSON.parse(s); } catch (e) { return null; }
      return Date.now() - f.waktu > BASI_MS ? null : f;   // fix lama (kanopi, GPS hilang) = tidak ada fix
    }
    // Tanpa jembatan native (PWA/iOS): satu objek S.posisi = satu bacaan; jangan dihitung berulang.
    const p = S.posisi;
    if (!p || p.lat == null || p.tersimpan) return null;
    if (p !== TR._posTerakhir) { TR._posTerakhir = p; TR._posWaktu = Date.now(); }
    if (Date.now() - TR._posWaktu > BASI_MS) return null;
    return { lat: p.lat, lon: p.lon, akurasi: p.akurasi || 99, kecepatan: 0, waktu: TR._posWaktu, waktuGps: null, mock: false };
  }
  const BASI_MS = 5000;
  function bacaGps() {
    if (!TR.pelacak) return;
    const f = bacaFix();
    if (!f) { TR.keadaan = null; TR._fix = null; gambarZona(); return; }
    if (f.waktu === TR._waktuTerakhir) return;
    TR._waktuTerakhir = f.waktu;
    TR._fix = f;
    TR.keadaan = TR.pelacak.masukkan(f);
    if (TR.keadaan.diZona && TR._diZonaSebelum !== TR.keadaan.pal && navigator.vibrate) { try { navigator.vibrate(35); } catch (e) {} }
    TR._diZonaSebelum = TR.keadaan.diZona ? TR.keadaan.pal : null;
    gambarZona();
  }

  /* ---------- Layar ---------- */
  async function bukaLayar() { ke('titik'); }

  async function saatMasuk() {
    await muat();
    gambarSemua();
    if (TR.rencana) mulaiPantau();
    // Keterangan wajib yang belum diisi (dialog tertutup lewat tombol kembali) diminta lagi.
    if (TR.rencana && !document.getElementById('dialog').classList.contains('tampil')) {
      for (const t of TR.rencana.titik) {
        const f = ((TR.progres.kunjungan[t.pal] || {}).foto || []).find(x => x.ketWajib && !x.ket);
        if (f) { layarAlasan(t.pal, 'wajib', f); break; }
      }
    }
  }

  function gambarSemua() {
    const root = el('trIsi');
    if (!root) return;
    if (!TR.rencana || !TR.rencana.titik.length) {
      root.innerHTML = '<div class="tr-kosong"><b>Belum ada rencana untuk room ini</b>' +
        '<p>Rencana titik dikirim BPKH lewat room. Untuk uji coba, impor daftar titik dari CSV (kolom PAL, X/Y atau lat/lon, keterangan).</p>' +
        '<button class="tombol" id="trImpor">Impor rencana uji (CSV)</button></div>';
      el('trImpor').onclick = pilihCsv;
      return;
    }
    const r = L.ringkasProgres(TR.rencana, TR.progres);
    root.innerHTML =
      '<div class="tr-kepala"><div><b>' + esc(TR.rencana.project.nama || 'Titik Rencana') + '</b><span>' + esc(room()) + '</span></div>' +
      '<div class="tr-angka"><b>' + r.selesai + '</b> dari ' + r.total + ' titik</div></div>' +
      '<div class="tr-bar"><i style="width:' + r.persen + '%"></i></div>' +
      '<div class="tr-sinkron" id="trSinkron"></div>' +
      '<div id="trZona" class="tr-zona"></div>' +
      '<div class="tr-tab"><span>Ceklist titik</span><div class="tr-seg">' +
      '<button data-v="daftar" class="' + (TR.tampilan === 'daftar' ? 'aktif' : '') + '">Daftar</button>' +
      '<button data-v="peta" class="' + (TR.tampilan === 'peta' ? 'aktif' : '') + '">Peta</button></div></div>' +
      '<div id="trDaftar"></div>' +
      '<button class="tr-link" id="trGanti">Ganti rencana uji (CSV)</button>';
    root.querySelectorAll('.tr-seg button').forEach(b => b.onclick = () => { TR.tampilan = b.dataset.v; gambarSemua(); });
    el('trGanti').onclick = pilihCsv;
    jumlahMenunggu().then(n => { const s = el('trSinkron'); if (s) s.textContent = n ? n + ' foto menunggu sinkron' : 'Semua foto titik sudah terkirim atau belum ada foto'; });
    gambarDaftar();
    gambarZona();
  }

  function chip(st) {
    if (st.status === 'terfoto') return '<span class="tr-chip ' + (st.kode.length ? 'kode' : 'ok') + '">Terfoto' + (st.kode.length ? ' · ' + st.kode.join(', ') : '') + '</span>';
    if (st.status === 'beralasan') return '<span class="tr-chip alasan">Beralasan</span>';
    return '<span class="tr-chip belum">Belum</span>';
  }

  function gambarDaftar() {
    const box = el('trDaftar');
    if (!box) return;
    if (TR.tampilan === 'peta') { box.innerHTML = petaSkema(); box.querySelectorAll('[data-pal]').forEach(b => b.onclick = () => detail(b.dataset.pal)); return; }
    box.innerHTML = '<div class="tr-daftar">' + TR.rencana.titik.map(t => {
      const st = L.statusTitik(TR.progres, t.pal);
      return '<button class="tr-baris" data-pal="' + esc(t.pal) + '"><span class="tr-cek ' + st.status + '"></span>' +
        '<span class="tr-nama"><b>' + esc(t.pal) + '</b><small>' + esc(t.ket || '') + (st.jmlFoto > 1 ? ' · ' + st.jmlFoto + ' foto' : '') + '</small></span>' + chip(st) + '</button>';
    }).join('') + '</div>';
    box.querySelectorAll('[data-pal]').forEach(b => b.onclick = () => detail(b.dataset.pal));
  }

  // Skema titik tanpa peta dasar: proyeksi sederhana ke kotak 340x260.
  function petaSkema() {
    const t = TR.rencana.titik, h = TR.keadaan && TR.keadaan.halus;
    const semua = t.map(p => [p.lon, p.lat]).concat(h ? [[h.lon, h.lat]] : []);
    const xs = semua.map(a => a[0]), ys = semua.map(a => a[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const mx = 111320 * Math.cos(cy * Math.PI / 180), my = 110574;
    const lebarM = (Math.max(...xs) - Math.min(...xs)) * mx, tinggiM = (Math.max(...ys) - Math.min(...ys)) * my;
    const ruang = 2 * buffer() + 20; // sisakan tempat untuk lingkaran zona dan label di tepi
    const sk = Math.min(340 / (lebarM + ruang * 2), 260 / (tinggiM + ruang * 2));
    const xy = (lon, lat) => [170 + (lon - cx) * mx * sk, 130 - (lat - cy) * my * sk];
    const rz = Math.max(6, buffer() * sk);
    let s = '<div class="tr-peta"><svg viewBox="0 0 340 260">';
    t.forEach(p => {
      const st = L.statusTitik(TR.progres, p.pal), [x, y] = xy(p.lon, p.lat);
      const warna = st.status === 'terfoto' ? (st.kode.length ? '#D97706' : '#1A8A5F') : st.status === 'beralasan' ? '#1F66EE' : '#8794A8';
      const diSini = TR.keadaan && TR.keadaan.diZona && TR.keadaan.pal === p.pal;
      s += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + rz.toFixed(1) + '" fill="' + warna + '22" stroke="' + warna + '" stroke-width="' + (diSini ? 3 : 1.2) + '"' + (st.status === 'belum' ? ' stroke-dasharray="4 3"' : '') + '/>' +
        '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="3.5" fill="' + warna + '"/>' +
        '<text x="' + (x + 7).toFixed(1) + '" y="' + (y - 7).toFixed(1) + '" font-size="11" fill="#0E1F35">' + esc(p.pal) + '</text>';
    });
    if (h) { const [x, y] = xy(h.lon, h.lat); s += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="6" fill="#1F66EE" stroke="#fff" stroke-width="2"/>'; }
    s += '</svg>';
    t.forEach(p => { const [x, y] = xy(p.lon, p.lat); s += '<button class="tr-titik-peta" data-pal="' + esc(p.pal) + '" style="left:' + (x / 3.4).toFixed(2) + '%;top:' + (y / 2.6).toFixed(2) + '%" aria-label="' + esc(p.pal) + '"></button>'; });
    return s + '</div><div class="tr-legenda"><span class="ok">Terfoto</span><span class="kode">Ada kode</span><span class="alasan">Beralasan</span><span class="belum">Belum</span></div>';
  }

  function miniZona(k) {
    // Skema 120x120: titik tujuan di tengah, lingkaran zona, posisi petugas pada arah sebenarnya.
    const t = TR.rencana.titik.find(x => x.pal === k.menuju.pal), h = k.halus;
    const d = Math.max(1, k.menuju.jarak), skala = 46 / Math.max(d, buffer() * 1.5);
    const dx = (h.lon - t.lon) * 111320 * Math.cos(t.lat * Math.PI / 180), dy = (h.lat - t.lat) * 110574;
    const px = 60 + dx * skala, py = 60 - dy * skala;
    return '<svg viewBox="0 0 120 120" class="tr-mini"><circle cx="60" cy="60" r="' + (buffer() * skala).toFixed(1) + '" fill="#1A8A5F18" stroke="#1A8A5F" stroke-dasharray="4 3"/>' +
      '<circle cx="60" cy="60" r="4" fill="#1A8A5F"/><line x1="' + px.toFixed(1) + '" y1="' + py.toFixed(1) + '" x2="60" y2="60" stroke="#1F66EE" stroke-dasharray="3 3"/>' +
      '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="5.5" fill="#1F66EE" stroke="#fff" stroke-width="2"/></svg>';
  }

  function gambarZona() {
    const z = el('trZona');
    if (!z || !TR.rencana) return;
    const k = TR.keadaan, B = buffer();
    if (!k) {
      z.className = 'tr-zona abu';
      z.innerHTML = '<b>Mencari GPS…</b><small>Pastikan lokasi HP menyala dan berada di tempat terbuka.</small>';
      return;
    }
    const acc = Math.round(k.akurasi || 0);
    const p02 = (k.akurasi || 99) > B ? '<span class="tr-kode">P02 GPS lemah</span>' : '';
    if (k.diZona) {
      z.className = 'tr-zona hijau';
      z.innerHTML = '<div class="tr-zona-teks"><small>Anda di zona</small><b>Anda di zona ' + esc(k.pal) + '</b>' +
        '<small>' + Math.round(k.jarak) + ' m dari titik · zona ' + B + ' m · GPS ±' + acc + ' m</small>' + p02 + '</div>' +
        '<button class="tombol" id="trFotoZona">Foto ' + esc(k.pal) + '</button>';
      el('trFotoZona').onclick = () => fotoTitik(k.pal);
    } else {
      z.className = 'tr-zona abu';
      z.innerHTML = miniZona(k) + '<div class="tr-zona-teks"><small>Menuju ' + esc(k.menuju.pal) + '</small>' +
        '<b class="tr-besar">' + Math.round(k.menuju.jarak) + ' m</b>' +
        '<small>zona ' + B + ' m · GPS ±' + acc + ' m' + (k.menstabilkan ? ' · menstabilkan ' + k.menstabilkan + '/3' : '') + '</small>' + p02 + '</div>';
    }
    if (TR.tampilan === 'peta') gambarDaftar();
  }

  /* ---------- Lembar detail titik ---------- */
  function detail(pal) {
    const t = TR.rencana.titik.find(x => x.pal === pal);
    const st = L.statusTitik(TR.progres, pal);
    const k = TR.progres.kunjungan[pal] || { foto: [] };
    const daftarFoto = (k.foto || []).slice().sort((a, b) => a.waktu - b.waktu).map(f =>
      '<li>' + esc(fmtWaktu(f.waktu)) + (f.kode && f.kode.length ? ' · ' + esc(f.kode.join(', ')) : '') +
      (f.jarak != null ? ' · ' + Math.round(f.jarak) + ' m' : '') + (f.ket ? ' · ' + esc(f.ket) : '') + '</li>').join('');
    dialog('<h3>' + esc(pal) + '</h3><p>' + esc(t.ket || '') + '</p>' + chip(st) +
      (st.alasan ? '<p>Alasan: ' + esc(st.alasan) + (k.alasanKet ? ' (' + esc(k.alasanKet) + ')' : '') + '</p>' : '') +
      (daftarFoto ? '<ul class="tr-foto-list">' + daftarFoto + '</ul>' : '') +
      '<div class="tr-aksi"><button class="tombol" id="trDetFoto">' + (st.jmlFoto ? 'Tambah foto' : 'Foto') + '</button>' +
      '<button class="tombol sekunder" id="trDetAlasan">Tidak bisa difoto</button>' +
      '<button class="tombol sekunder" onclick="tutupDialog()">Tutup</button></div>');
    el('trDetFoto').onclick = () => { tutupDialog(); fotoTitik(pal); };
    el('trDetAlasan').onclick = () => { tutupDialog(); layarAlasan(pal, 'tidak'); };
  }

  /* ---------- Alasan / keterangan ---------- */
  // mode 'tidak' = titik tidak bisa difoto; mode 'wajib' = keterangan wajib untuk foto (jarak >= 2x buffer atau P03)
  function layarAlasan(pal, mode, foto) {
    const judul = mode === 'tidak' ? 'Tidak bisa memotret ' + pal : 'Keterangan wajib untuk ' + pal;
    const sebab = mode === 'tidak' ? 'Pilih alasan. Titik tidak dihitung selesai, admin akan memeriksa.'
      : foto && foto.kode.includes('P03') ? 'Foto tersimpan tanpa koordinat (P03). Titik tetap tercentang. Beri keterangan.'
      : 'Foto diambil ' + Math.round(foto.jarak) + ' m dari ' + pal + ' (zona ' + buffer() + ' m). Titik tetap tercentang. Beri keterangan.';
    dialog('<h3>' + esc(judul) + '</h3><p>' + esc(sebab) + '</p><div class="tr-alasan">' +
      ALASAN.concat(mode === 'wajib' ? ['GPS melompat / kanopi lebat'] : []).map((a, i) =>
        '<label><input type="radio" name="trAlasan" value="' + esc(a) + '"' + (i === 0 ? ' checked' : '') + '> ' + esc(a) + '</label>').join('') +
      '</div><textarea id="trAlasanKet" rows="2" maxlength="200" placeholder="Keterangan tambahan (wajib bila memilih Lainnya)"></textarea>' +
      '<div class="tr-aksi"><button class="tombol" id="trAlasanSimpan">Simpan</button>' +
      (mode === 'tidak' ? '<button class="tombol sekunder" onclick="tutupDialog()">Batal</button>' : '') + '</div>');
    el('trAlasanSimpan').onclick = async () => {
      const a = (document.querySelector('input[name=trAlasan]:checked') || {}).value || 'Lainnya';
      const ket = el('trAlasanKet').value.trim();
      if (a === 'Lainnya' && !ket) { pesan('Tulis keterangan untuk alasan Lainnya'); return; }
      tutupDialog();
      if (mode === 'tidak') TR.progres = await simpan.catatAlasan(room(), pal, a, ket);
      else TR.progres = await simpan.perbaruiFoto(room(), pal, foto.id, { ket: a + (ket ? ': ' + ket : ''), ketWajib: false });
      kembaliKeLayar(mode === 'tidak' ? pal + ': alasan tersimpan' : 'Keterangan tersimpan');
      if (mode === 'wajib' && foto.kode.includes('P04') && foto.lebihDekat && !foto.dipindah) lembarP04(pal, foto, foto.lebihDekat);
    };
  }

  /* ---------- Foto dari titik ---------- */
  async function fotoTitik(pal) {
    TR.aktif = { pal };
    const k = TR.keadaan;
    if (!k || k.nBacaan < 5) await kunciPosisi();
    TR._lewatiBersihkan = true;
    ke('kamera');
    TR._lewatiBersihkan = false;
  }

  function kunciPosisi() {
    return new Promise(res => {
      const mulai = Date.now();
      dialog('<h3>Tahan HP, mengunci posisi…</h3><p id="trKunci">Bacaan GPS 0/5 · maks 10 detik</p>');
      const iv = setInterval(() => {
        const n = TR.keadaan ? Math.min(5, TR.keadaan.nBacaan) : 0;
        const p = el('trKunci'); if (p) p.textContent = 'Bacaan GPS ' + n + '/5 · maks 10 detik';
        if (n >= 5 || Date.now() - mulai > 10000) { clearInterval(iv); tutupDialog(); res(); }
      }, 300);
    });
  }

  async function sha256(teks) {
    try {
      const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(teks));
      return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
  }

  // Dipanggil simpanLangsung() sebelum simpanFoto: menambah data titik ke rekaman foto biasa.
  async function lengkapiRekaman(rec) {
    if (!TR.aktif || !TR.rencana) return rec;
    const k = TR.keadaan, h = k && k.halus, f = TR._fix;
    // Posisi dihaluskan, tetapi akurasi untuk P02 dan jarak efektif memakai bacaan mentah terakhir.
    const segar = f && Date.now() - f.waktu <= BASI_MS;
    const pos = h && segar ? { lat: h.lat, lon: h.lon, akurasi: f.akurasi } : null;
    const n = L.nilaiFoto({ pos, palDipilih: TR.aktif.pal, titik: TR.rencana.titik, buffer: buffer() });
    Object.assign(rec, {
      titik: TR.aktif.pal, trKode: n.kode, trJarak: n.jarak, trAkurasi: n.akurasi, trWajibKet: n.wajibKet,
      trLebihDekat: n.lebihDekat, trLat: pos ? pos.lat : null, trLon: pos ? pos.lon : null,
      trBacaan: k ? k.nBacaan : 0, trMock: !!(k && k.mock),
      trJamSelisih: f && f.waktuGps ? Math.round((f.waktu - f.waktuGps) / 1000) : null,
      trHash: await sha256(rec.dataUrl || ''), trPertahankan: true
    });
    return rec;
  }

  // Dipanggil simpanLangsung() setelah foto tersimpan.
  async function setelahFoto(rec) {
    const pal = rec.titik;
    TR.aktif = null;
    const foto = { id: rec.id, waktu: rec.ts, kode: rec.trKode.slice(), jarak: rec.trJarak, akurasi: rec.trAkurasi, ket: '',
      lat: rec.trLat, lon: rec.trLon, lebihDekat: rec.trLebihDekat || null, ketWajib: !!rec.trWajibKet };
    TR.progres = await simpan.catatFoto(room(), pal, foto);
    if (TR.pelacak) TR.pelacak.aturSelesai(selesaiSet());
    const luar = foto.kode.includes('P01') || foto.kode.includes('P02');
    TR.gagalBeruntun[pal] = luar ? (TR.gagalBeruntun[pal] || 0) + 1 : 0;

    if (rec.trWajibKet) { ke('titik'); layarAlasan(pal, 'wajib', foto); return; }
    if (foto.kode.includes('P04')) { ke('titik'); lembarP04(pal, foto, foto.lebihDekat); return; }
    ke('titik');
    if (luar) pitaKuning(pal, foto);
    else pesan(pal + ' tercentang. Menunggu sinkron.');
  }

  function lembarP04(pal, foto, lain) {
    dialog('<h3>Lokasi foto lebih dekat ke ' + esc(lain.pal) + '</h3><p>' + esc(lain.pal) + ' ' + Math.round(lain.jarak) + ' m, ' +
      esc(pal) + ' ' + Math.round(foto.jarak) + ' m. Pindahkan foto ini ke ' + esc(lain.pal) + '?</p>' +
      '<div class="tr-aksi"><button class="tombol" id="trPindah">Pindahkan ke ' + esc(lain.pal) + '</button>' +
      '<button class="tombol sekunder" id="trTetap">Tetap ' + esc(pal) + ' (kode P04)</button></div>');
    el('trPindah').onclick = async () => {
      tutupDialog();
      TR.progres = await simpan.pindahFoto(room(), foto.id, pal, lain.pal);
      // Nilai ulang terhadap titik baru (P01/P02/P04 bisa tetap berlaku).
      const n = foto.lat != null
        ? L.nilaiFoto({ pos: { lat: foto.lat, lon: foto.lon, akurasi: foto.akurasi }, palDipilih: lain.pal, titik: TR.rencana.titik, buffer: buffer() })
        : { kode: foto.kode.filter(c => c !== 'P04'), jarak: lain.jarak, wajibKet: false };
      TR.progres = await simpan.perbaruiFoto(room(), lain.pal, foto.id, { kode: n.kode, jarak: n.jarak, dipindah: pal, lebihDekat: n.lebihDekat || null });
      TR._pindah[foto.id] = { titik: lain.pal, trKode: n.kode, trJarak: n.jarak, trDipindahDari: pal };
      try {
        const semua = await ambilSemua(), r = semua.find(x => x.id === foto.id);
        if (r) { Object.assign(r, TR._pindah[foto.id]); await simpanFoto(r); }
      } catch (e) {}
      if (TR.pelacak) TR.pelacak.aturSelesai(selesaiSet());
      kembaliKeLayar('Foto dipindah ke ' + lain.pal);
    };
    el('trTetap').onclick = () => { tutupDialog(); kembaliKeLayar(pal + ' tercentang (P04). Menunggu sinkron.'); };
  }

  function pitaKuning(pal, foto) {
    const lama = el('trPita'); if (lama) lama.remove();
    const p02 = foto.kode.includes('P02');
    const dua = (TR.gagalBeruntun[pal] || 0) >= 2;
    const teks = dua ? 'Sudah 2 kali di luar zona. Diam 10 detik lalu foto, atau beri keterangan.'
      : p02 ? 'P02 · GPS lemah (±' + Math.round(foto.akurasi) + ' m). ' + pal + ' tetap tercentang.'
      : 'P01 · Foto diambil ' + Math.round(foto.jarak) + ' m dari ' + pal + ' (zona ' + buffer() + ' m). Titik tetap tercentang.';
    const d = document.createElement('div');
    d.id = 'trPita'; d.className = 'tr-pita';
    d.innerHTML = '<p>' + esc(teks) + '</p><div><button class="tombol" data-a="ulang">Foto ulang</button>' +
      '<button class="tr-pita-kecil" data-a="ket">Keterangan</button><button class="tr-pita-kecil" data-a="selesai">Selesai</button></div>';
    document.body.appendChild(d);
    const tutup = () => { clearTimeout(d._t); d.remove(); };
    d._t = setTimeout(tutup, 8000);
    d.querySelector('[data-a=ulang]').onclick = () => { tutup(); fotoTitik(pal); };
    d.querySelector('[data-a=ket]').onclick = () => { tutup(); layarAlasan(pal, 'wajib', foto); };
    d.querySelector('[data-a=selesai]').onclick = tutup;
  }

  function kembaliKeLayar(teks) {
    if (window.LAYAR_NAMA !== 'titik') ke('titik'); else gambarSemua();
    if (teks) pesan(teks);
  }

  /* ---------- Impor CSV uji ---------- */
  function pilihCsv() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.csv,.txt,text/csv,text/plain';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const teks = await f.text();
      let r = L.bacaCsvRencana(teks, {});
      if (r.perluZona) {
        const zona = await pilihZona();
        if (!zona) return;
        r = L.bacaCsvRencana(teks, { zonaUtm: zona, selatan: true });
      }
      if (!r.titik.length) { dialog('<h3>Rencana tidak terbaca</h3><p>' + r.galat.map(esc).join('<br>') + '</p><button class="tombol" onclick="tutupDialog()">Mengerti</button>'); return; }
      const nama = f.name.replace(/\.[^.]+$/, '');
      await simpan.simpanRencana(room(), { v: 1, versi: 'lokal', project: { nama }, buffer_m: 15, titik: r.titik });
      await saatMasuk();
      pesan(r.titik.length + ' titik diimpor' + (r.galat.length ? ' · ' + r.galat.length + ' peringatan' : ''));
      if (r.galat.length) dialog('<h3>Peringatan impor</h3><p>' + r.galat.slice(0, 8).map(esc).join('<br>') + '</p><button class="tombol" onclick="tutupDialog()">Mengerti</button>');
    };
    inp.click();
  }
  function pilihZona() {
    return new Promise(res => {
      dialog('<h3>Koordinat UTM</h3><p>Pilih zona UTM (belahan selatan).</p><select id="trZonaUtm">' +
        [46, 47, 48, 49, 50, 51, 52, 53, 54].map(z => '<option value="' + z + '"' + (z === 49 ? ' selected' : '') + '>' + z + 'S</option>').join('') +
        '</select><div class="tr-aksi"><button class="tombol" id="trZonaOk">Pakai</button><button class="tombol sekunder" id="trZonaBatal">Batal</button></div>');
      el('trZonaOk').onclick = () => { const z = +el('trZonaUtm').value; tutupDialog(); res(z); };
      el('trZonaBatal').onclick = () => { tutupDialog(); res(null); };
    });
  }

  /* ---------- Perpindahan layar ---------- */
  function saatPindahLayar(nama) {
    if (nama === 'titik') { saatMasuk(); return; }
    if (nama === 'kamera') return;                       // GPS tetap jalan saat memotret titik
    if (TR.aktif && !TR._lewatiBersihkan) TR.aktif = null; // kamera ditutup tanpa memotret
    hentikanPantau();
  }

  async function dataTitikTerbaru(id) {
    return TR._pindah[id] || {};
  }

  Object.assign(TR, { dataTitikTerbaru, bukaLayar, mulaiPantau, hentikanPantau, fotoTitik, lengkapiRekaman, setelahFoto, saatPindahLayar, gambarSemua });
})();
