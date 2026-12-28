/* Titik Rencana (sisi petugas).
   Layar ceklist titik rencana + kartu zona + foto dari titik memakai kamera geotag dkpoint.
   Logika murni ada di js/titik-rencana-logika.js (TRLogika).
   Berkas di folder room MEGA: _tr_rencana.json (admin), _tr_keputusan.json (admin),
   _tr_progres_<ID HP>.json (tiap HP). Semua bekerja offline; sinkron saat ada sinyal. */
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
    gabungan: null,         // progres HP ini + HP lain sekelompok (hasil sinkron terakhir)
    lain: null,             // {hp:[progres HP lain], keputusan, tsTarik}
    sedangSinkron: false,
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
    TR.lain = (await simpan.ambilData('tr_lain_' + room())) || { id: 'tr_lain_' + room(), hp: [], keputusan: null, tsTarik: 0, titipan: [] };
    hitungGabungan();
    const B = (TR.rencana && TR.rencana.buffer_m) || 15;
    TR.pelacak = new L.PelacakZona(TR.rencana ? titikAktif() : [], { buffer: B });
    TR.pelacak.aturSelesai(selesaiSet());
  }
  function hitungGabungan() {
    const saya = Object.assign({}, TR.progres, { id: uid(), nama: S.nama || uid() });
    TR.gabungan = L.potongSetelahKunci(L.gabungProgres([saya].concat((TR.lain && TR.lain.hp || []).filter(h => h.id !== uid()))), TR.rencana && TR.rencana.terkunci);
  }
  // ID berkas progres HP ini: nama petugas + kode acak per pemasangan, agar dua HP bernama sama
  // atau HP yang dipasang ulang tidak saling menimpa berkas di Cloud.
  function uid() {
    let acak = localStorage.getItem('tr_hp_acak');
    if (!acak) { acak = Math.random().toString(36).slice(2, 7).toUpperCase(); localStorage.setItem('tr_hp_acak', acak); }
    const nama = String(S.nama || 'HP').trim().replace(/\s+/g, '_').replace(/[^\w-]/g, '').toUpperCase().slice(0, 24) || 'HP';
    return nama + '-' + acak;
  }
  const kunciKelompok = () => 'tr_kelompok_' + room();
  function kelompokSaya() {
    const daftar = (TR.rencana && TR.rencana.kelompok) || [];
    if (!daftar.length) return null;
    const id = localStorage.getItem(kunciKelompok());
    return daftar.find(k => k.id === id) || null;
  }
  function titikAktif() { const k = kelompokSaya(); return L.titikKelompok(TR.rencana, k ? k.id : ''); }
  const terkunci = () => !!(TR.rencana && TR.rencana.terkunci);
  const buffer = () => (TR.rencana && TR.rencana.buffer_m) || 15;
  function selesaiSet() {
    const s = new Set();
    if (TR.rencana) titikAktif().forEach(t => {
      const d = L.keputusanAktif(TR.lain && TR.lain.keputusan, TR.gabungan, t.pal);
      if (L.statusTitik(TR.gabungan, t.pal).status !== 'belum' && !(d && d.status === 'minta_ulang')) s.add(t.pal);
    });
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
    if (!(n && n.trKompasBaca)) mulaiKompasWeb();
    TR._poll = setInterval(bacaGps, 1000);
    bacaGps();
  }
  function hentikanPantau() {
    if (TR._poll) clearInterval(TR._poll);
    TR._poll = null;
    const n = N();
    if (TR._gpsNative && n && n.trGpsBerhenti) { try { n.trGpsBerhenti(); } catch (e) {} }
    TR._gpsNative = false;
    hentikanKompasWeb();
  }

  /* ---------- Kompas kamera (arah lensa belakang) ---------- */
  function bacaKompas() {
    const n = N();
    if (n && n.trKompasBaca) {
      let k; try { k = JSON.parse(n.trKompasBaca() || 'null'); } catch (e) { k = null; }
      if (!k || Date.now() - k.waktu > 2000) return null;
      return { arah: k.tegak && k.arah !== null ? k.arah : null, akurasi: k.akurasi, tegak: !!k.tegak };
    }
    const w = TR._kompasWeb;
    return w && Date.now() - w.waktu < 2000 ? w : null;
  }
  function saatOrientasi(e) {
    if (e.alpha === null || (e.type === 'deviceorientation' && !e.absolute && e.webkitCompassHeading === undefined)) return;
    const a = e.alpha * Math.PI / 180, b = (e.beta || 0) * Math.PI / 180, g = (e.gamma || 0) * Math.PI / 180;
    const timur = -(Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g));
    const utara = -(Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.sin(b) * Math.cos(g));
    const tegak = Math.hypot(timur, utara) >= 0.35;
    TR._kompasWeb = { arah: tegak ? (Math.atan2(timur, utara) * 180 / Math.PI + 360) % 360 : null, akurasi: 2, tegak, waktu: Date.now() };
  }
  function mulaiKompasWeb() {
    if (TR._kompasJalan) return;
    TR._kompasJalan = true;
    window.addEventListener('deviceorientationabsolute', saatOrientasi);
    window.addEventListener('deviceorientation', saatOrientasi);
  }
  function hentikanKompasWeb() {
    if (!TR._kompasJalan) return;
    TR._kompasJalan = false;
    window.removeEventListener('deviceorientationabsolute', saatOrientasi);
    window.removeEventListener('deviceorientation', saatOrientasi);
  }
  const kodeAktif = c => !(TR.rencana && Array.isArray(TR.rencana.kodeAktif)) || TR.rencana.kodeAktif.includes(c);
  const kelonggaranArah = () => (TR.rencana && isFinite(TR.rencana.kelonggaranArah) ? +TR.rencana.kelonggaranArah : 15);
  function zonaArah(pal) {
    if (!TR.rencana) return null;
    if (!TR._zonaArah || TR._zonaArahDari !== TR.rencana) { TR._zonaArah = L.zonaArahNomor(TR.rencana); TR._zonaArahDari = TR.rencana; }
    return TR._zonaArah[pal] || null;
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
    catatJejak(f);
    if (TR.keadaan.diZona && TR._diZonaSebelum !== TR.keadaan.pal && navigator.vibrate) { try { navigator.vibrate(35); } catch (e) {} }
    TR._diZonaSebelum = TR.keadaan.diZona ? TR.keadaan.pal : null;
    gambarZona();
  }

  // Jejak hari ini: satu titik per menit, disimpan bersama progres (ikut sinkron ke admin).
  async function catatJejak(f) {
    if (!TR.progres) return;
    const j = L.tambahJejak(TR.progres.jejak, f);
    if (j.length === (TR.progres.jejak || []).length) return;
    TR.progres.jejak = j;
    try { await simpan.simpanProgres(TR.progres); } catch (e) {}
  }

  /* ---------- Layar ---------- */
  async function bukaLayar() { ke('titik'); }

  async function saatMasuk() {
    await muat();
    if (TR.rencana && localStorage.getItem('tr_kelompok_tertunda')) { terapkanKelompokTertunda(); await muat(); }
    gambarSemua();
    if (TR.rencana) mulaiPantau();
    if (TR.rencana && (TR.rencana.kelompok || []).length && !kelompokSaya()) { pilihKelompok(); return; }
    sinkronLatar(2 * 60 * 1000);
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
        '<p>Rencana titik dikirim BPKH lewat room ' + esc(room()) + '. Tekan Sinkron saat ada sinyal untuk mengambilnya.</p>' +
        (TR.diagnosa ? '<p class="tr-diag">' + esc(TR.diagnosa) + '</p>' : '') +
        '<button class="tombol" id="trSinkronKosong">Sinkron</button>' +
        '<button class="tr-link" id="trImpor">Impor rencana uji (CSV)</button></div>';
      el('trImpor').onclick = pilihCsv;
      el('trSinkronKosong').onclick = async () => { await sinkron(true); if (!TR.rencana) gambarSemua(); };
      return;
    }
    const kel = kelompokSaya();
    const r = L.ringkasProgres({ titik: titikAktif() }, TR.gabungan);
    const target = kel && kel.target ? Math.min(kel.target, r.total) : r.total;
    root.innerHTML =
      (terkunci() ? '<div class="tr-kunci">Rencana dikunci untuk BA' + (TR.rencana.terkunci.catatan ? ': ' + esc(TR.rencana.terkunci.catatan) : '') + '. Foto titik tidak bisa ditambah.</div>' : '') +
      '<div class="tr-kepala"><div><b>' + esc(TR.rencana.project.nama || 'SUDESKA') + '</b><span>' + esc(kel ? kel.nama : room()) +
      ((TR.rencana.kelompok || []).length ? ' · <button class="tr-link-kecil" id="trGantiKel">ganti</button>' : '') + '</span></div>' +
      '<div class="tr-angka"><b>' + r.selesai + '</b> dari ' + target + ' titik</div></div>' +
      '<div class="tr-bar"><i style="width:' + Math.min(100, target ? Math.round(r.selesai * 100 / target) : 0) + '%"></i></div>' +
      '<div class="tr-sinkron"><span id="trSinkron"></span><button class="tr-link-kecil" id="trBukaSinkron">Sinkron</button></div>' +
      '<div id="trZona" class="tr-zona"></div>' + kartuGnss() +
      '<div class="tr-tab"><span>Ceklist titik</span><div class="tr-seg">' +
      '<button data-v="daftar" class="' + (TR.tampilan === 'daftar' ? 'aktif' : '') + '">Daftar</button>' +
      '<button data-v="peta" class="' + (TR.tampilan === 'peta' ? 'aktif' : '') + '">Peta</button></div></div>' +
      '<div id="trDaftar"></div>' +
      (TR.rencana.versi === 'lokal' ? '<button class="tr-link" id="trGanti">Ganti rencana uji (CSV)</button>' : '');
    root.querySelectorAll('.tr-seg button').forEach(b => b.onclick = () => { TR.tampilan = b.dataset.v; gambarSemua(); });
    if (el('trGanti')) el('trGanti').onclick = pilihCsv;
    if (el('trGantiKel')) el('trGantiKel').onclick = pilihKelompok;
    el('trBukaSinkron').onclick = layarSinkron;
    if (el('trGnss')) el('trGnss').onclick = pilihGnss;
    jumlahMenunggu().then(n => {
      const s = el('trSinkron'); if (!s) return;
      const ts = TR.progres.tsSync;
      s.textContent = (n ? n + ' foto menunggu sinkron · ' : '') + (ts ? 'Sinkron terakhir ' + kapanLalu(ts) : 'Belum pernah sinkron');
    });
    gambarDaftar();
    gambarZona();
  }

  function chip(st, pal) {
    const d = pal && L.keputusanAktif(TR.lain && TR.lain.keputusan, TR.gabungan, pal);
    if (d && d.status === 'minta_ulang') return '<span class="tr-chip ulang">Foto ulang diminta</span>';
    if (d && d.status === 'diterima') return '<span class="tr-chip ok">Alasan diterima</span>';
    if (d && d.status === 'wajar') return '<span class="tr-chip ok">Terfoto · wajar</span>';
    if (st.status === 'terfoto') return '<span class="tr-chip ' + (st.kode.length ? 'kode' : 'ok') + '">Terfoto' + (st.kode.length ? ' · ' + st.kode.join(', ') : '') + '</span>';
    if (st.status === 'beralasan') return '<span class="tr-chip alasan">Beralasan</span>';
    return '<span class="tr-chip belum">Belum</span>';
  }

  function gambarDaftar() {
    const box = el('trDaftar');
    if (!box) return;
    if (TR.tampilan === 'peta') { box.innerHTML = petaSkema(); box.querySelectorAll('[data-pal]').forEach(b => b.onclick = () => detail(b.dataset.pal)); return; }
    box.innerHTML = '<div class="tr-daftar">' + titikAktif().map(t => {
      const st = L.statusTitik(TR.gabungan, t.pal);
      const foto = ((TR.gabungan.kunjungan[t.pal] || {}).foto || []);
      const lainHp = foto.length && foto.every(f => f.hp !== uid()) ? ' · difoto ' + foto[0].oleh : '';
      return '<button class="tr-baris" data-pal="' + esc(t.pal) + '"><span class="tr-cek ' + st.status + '"></span>' +
        '<span class="tr-nama"><b>' + esc(t.pal) + '</b><small>' + esc((t.ket || '') + (st.jmlFoto > 1 ? ' · ' + st.jmlFoto + ' foto' : '') + lainHp + teksGnss(t)) + '</small></span>' + chip(st, t.pal) + '</button>';
    }).join('') + '</div>';
    box.querySelectorAll('[data-pal]').forEach(b => b.onclick = () => detail(b.dataset.pal));
  }

  // Skema titik tanpa peta dasar: proyeksi sederhana ke kotak 340x260.
  function petaSkema() {
    const t = titikAktif(), h = TR.keadaan && TR.keadaan.halus;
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
      const st = L.statusTitik(TR.gabungan, p.pal), [x, y] = xy(p.lon, p.lat);
      const warna = st.status === 'terfoto' ? (st.kode.length ? '#D97706' : '#1A8A5F') : st.status === 'beralasan' ? '#1F66EE' : '#8794A8';
      const diSini = TR.keadaan && TR.keadaan.diZona && TR.keadaan.pal === p.pal;
      s += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + rz.toFixed(1) + '" fill="' + warna + '22" stroke="' + warna + '" stroke-width="' + (diSini ? 3 : 1.2) + '"' + (st.status === 'belum' ? ' stroke-dasharray="4 3"' : '') + '/>' +
        '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="3.5" fill="' + warna + '"/>' +
        '<text x="' + (x + 7).toFixed(1) + '" y="' + (y - 7).toFixed(1) + '" font-size="11" fill="#0E1F35">' + esc(p.pal) + '</text>';
    });
    if (h) { const [x, y] = xy(h.lon, h.lat); s += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="6" fill="#1F66EE" stroke="#fff" stroke-width="2"/>'; }
    s += '</svg>';
    t.forEach(p => { const [x, y] = xy(p.lon, p.lat); s += '<button class="tr-titik-peta" data-pal="' + esc(p.pal) + '" style="left:' + (x / 3.4).toFixed(2) + '%;top:' + (y / 2.6).toFixed(2) + '%" aria-label="' + esc(p.pal) + '"></button>'; });
    const jejak = (TR.progres.jejak || []).filter(j => j[0] > Date.now() - 18 * 3600e3);
    if (jejak.length > 1) s = s.replace('</svg>', '<polyline fill="none" stroke="#1F66EE" stroke-width="2" stroke-dasharray="5 4" points="' +
      jejak.map(j => xy(j[2], j[1]).map(v => v.toFixed(1)).join(',')).join(' ') + '"/></svg>');
    const N0 = N();
    const tombolOffline = N0 && N0.bukaPetaNative ? '<button class="tombol sekunder" id="trPetaOffline">Buka di Peta Offline</button>' : '';
    setTimeout(() => { const b = el('trPetaOffline'); if (b) b.onclick = bukaPetaOffline; }, 0);
    return s + '</div>' + tombolOffline + '<div class="tr-legenda"><span class="ok">Terfoto</span><span class="kode">Ada kode</span><span class="alasan">Beralasan</span><span class="belum">Belum</span></div>';
  }

  function miniZona(k) {
    // Skema 120x120: titik tujuan di tengah, lingkaran zona, posisi petugas pada arah sebenarnya.
    const t = TR.rencana.titik.find(x => x.pal === k.menuju.pal), h = k.halus;
    if (!t || !h) return '';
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
        (terkunci() ? '' : '<button class="tombol" id="trFotoZona">Foto ' + esc(k.pal) + '</button>');
      if (el('trFotoZona')) el('trFotoZona').onclick = () => fotoTitik(k.pal);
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
    const st = L.statusTitik(TR.gabungan, pal);
    const k = TR.gabungan.kunjungan[pal] || { foto: [] };
    const d = L.keputusanAktif(TR.lain && TR.lain.keputusan, TR.gabungan, pal);
    const daftarFoto = (k.foto || []).slice().sort((a, b) => a.waktu - b.waktu).map(f =>
      '<li>' + esc(fmtWaktu(f.waktu)) + (f.hp !== uid() ? ' · ' + esc(f.oleh) : '') + (f.kode && f.kode.length ? ' · ' + esc(f.kode.join(', ')) : '') +
      (f.jarak != null ? ' · ' + Math.round(f.jarak) + ' m' : '') +
      (f.arahNomor != null ? ' · nomor ' + f.arahNomor + '° ' + (f.arahSesuai ? 'sesuai' : 'ke dalam') : '') +
      (f.ket ? ' · ' + esc(f.ket) : '') + '</li>').join('');
    const za = kodeAktif('P08') ? zonaArah(pal) : null;
    const gn = (TR.gabungan.gnss || {})[pal];
    const teksArah = za ? '<p class="tr-arah-ket">Arah nomor rencana ' + Math.round(za.rencana) + '° · tidak sesuai bila menghadap ' +
      Math.round(za.mulai) + '°–' + Math.round((za.mulai + za.lebar) % 360) + '° (ke dalam poligon)</p>' : '';
    const kotakKep = d ? '<div class="tr-keputusan">' + (d.status === 'minta_ulang' ? '<b>Admin meminta foto ulang</b>' : d.status === 'diterima' ? '<b>Alasan diterima admin</b>' : '<b>Ditandai wajar oleh admin</b>') +
      (d.catatan ? '<p>' + esc(d.catatan) + '</p>' : '') + (d.tenggat ? '<small>Tenggat ' + esc(d.tenggat) + '</small>' : '') + '</div>' : '';
    dialog('<h3>' + esc(pal) + '</h3><p>' + esc(t.ket || '') + '</p>' + chip(st, pal) + teksArah + kotakKep +
      (st.alasan ? '<p>Alasan: ' + esc(st.alasan) + (k.alasanKet ? ' (' + esc(k.alasanKet) + ')' : '') + '</p>' : '') +
      (daftarFoto ? '<ul class="tr-foto-list">' + daftarFoto + '</ul>' : '') +
      (gn ? '<div class="tr-gnss-detail' + (jarakGnss(t, gn) > L.JAUH_GNSS ? ' jauh' : '') + '"><b>Koordinat GNSS</b><p>' + gn.lat.toFixed(8) + ', ' + gn.lon.toFixed(8) + '</p><small>' +
        fmtJarak(jarakGnss(t, gn)) + ' dari rencana' + (gn.akurasi != null ? ' · akurasi ' + String(gn.akurasi).replace('.', ',') + ' m' : '') + (gn.berkas ? ' · ' + esc(gn.berkas) : '') + (gn.hp !== uid() ? ' · dari ' + esc(gn.oleh) : '') + '</small>' +
        (gn.hp === uid() && !terkunci() ? '<button class="tr-link-kecil" id="trGnssHapus">Hapus koordinat ini</button>' : '') + '</div>' : '') +
      '<div class="tr-aksi"><button class="tombol" id="trDetFoto">' + (st.jmlFoto ? 'Tambah foto' : 'Foto') + '</button>' +
      '<button class="tombol sekunder" id="trDetAlasan">Tidak bisa difoto</button>' +
      '<button class="tombol sekunder" onclick="tutupDialog()">Tutup</button></div>');
    el('trDetFoto').onclick = () => { tutupDialog(); fotoTitik(pal); };
    el('trDetAlasan').onclick = () => { tutupDialog(); layarAlasan(pal, 'tidak'); };
    if (el('trGnssHapus')) el('trGnssHapus').onclick = async () => { tutupDialog(); TR.progres = await simpan.hapusGnss(room(), pal); kembaliKeLayar('Koordinat GNSS ' + pal + ' dihapus'); };
    if (terkunci()) { el('trDetFoto').disabled = true; el('trDetAlasan').disabled = true; }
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
    if (terkunci()) { pesan('Rencana sudah dikunci untuk BA'); return; }
    TR.aktif = { pal };
    TR._siap = null;
    const k = TR.keadaan;
    if (!k || k.nBacaan < 5) await kunciPosisi();
    TR._lewatiBersihkan = true;
    ke('kamera');
    TR._lewatiBersihkan = false;
  }

  /* Mode SUDESKA: tombol kamera biasa (menu bawah, tombol melayang, peta) membuka kamera SUDESKA.
     Titiknya dipilih dari posisi: titik yang zonanya sedang dimasuki, atau titik tujuan terdekat
     (penilaian P01/P04 tetap berjalan seperti memotret dari ceklist). Tanpa GPS: buka ceklist. */
  function cegatKamera() {
    if (TR.aktif || TR._lewatiBersihkan || TR._cegat) return false;
    if (!document.body.classList.contains('tema-sudeska')) return false;
    TR._cegat = true;
    (async () => {
      try {
        if (!TR.rencana || !TR.pelacak) await muat();
        if (!TR.rencana || !TR.rencana.titik.length) { TR._cegat = false; TR._lewatiBersihkan = true; ke('kamera'); TR._lewatiBersihkan = false; return; }
        if (terkunci()) { pesan('Rencana sudah dikunci untuk BA'); ke('titik'); return; }
        if (!TR._poll) mulaiPantau();
        const k0 = TR.keadaan;
        if (!k0 || k0.nBacaan < 5) await kunciPosisi();
        const k = TR.keadaan;
        const pal = k && (k.diZona ? k.pal : (k.menuju && k.menuju.pal));
        if (!pal) { pesan('Posisi GPS belum terbaca. Pilih titik di ceklist.'); ke('titik'); return; }
        await fotoTitik(pal);
      } finally { TR._cegat = false; }
    })();
    return true;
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

  // Penilaian saat rana ditekan. Watermark dan rekaman memakai potret yang sama, jadi isinya selalu cocok.
  function siapkanFoto() {
    if (!TR.aktif || !TR.rencana) return null;
    const pal = TR.aktif.pal;
    if (TR._siap && TR._siap.pal === pal && Date.now() - TR._siap.waktu < 2000) return TR._siap;
    const k = TR.keadaan, h = k && k.halus, f = TR._fix;
    // Posisi dihaluskan, tetapi akurasi untuk P02 dan jarak efektif memakai bacaan mentah terakhir.
    const segar = f && Date.now() - f.waktu <= BASI_MS;
    const pos = h && segar ? { lat: h.lat, lon: h.lon, akurasi: f.akurasi } : null;
    const n = L.nilaiFoto({ pos, palDipilih: pal, titik: TR.rencana.titik, buffer: buffer() });
    const kompas = bacaKompas(), zona = zonaArah(pal);
    const arah = kodeAktif('P08') ? L.nilaiArahNomor(zona, kompas ? kompas.arah : null, kelonggaranArah()) : { arahNomor: null, sesuai: null, kode: null };
    if (arah.kode) n.kode = n.kode.concat('P08');
    const waktu = Date.now();
    const titik = TR.rencana.titik.find(t => t.pal === pal) || null;
    const siap = {
      pal, waktu, pos, nilai: n, titik, zona, kompas, arah,
      arahKamera: kompas && kompas.arah !== null ? Math.round(kompas.arah) : null,
      arahDariTitik: pos && titik ? L.azimut(titik.lat, titik.lon, pos.lat, pos.lon) : null
    };
    siap.kode = L.kodeVerifikasi({ pal, lat: pos && pos.lat, lon: pos && pos.lon, waktu, arahKamera: siap.arahKamera, jarak: n.jarak, uid: uid() });
    TR._siap = siap;
    return siap;
  }

  // Dipanggil simpanLangsung() sebelum simpanFoto: menambah data titik ke rekaman foto biasa.
  async function lengkapiRekaman(rec) {
    if (!TR.aktif || !TR.rencana) return rec;
    // Potret yang dipakai watermark foto ini; dihitung baru hanya bila watermark tidak tergambar.
    const sp = TR._siap && TR._siap.pal === TR.aktif.pal ? TR._siap : siapkanFoto(), n = sp.nilai, pos = sp.pos, k = TR.keadaan, f = TR._fix;
    TR._siap = null;
    Object.assign(rec, {
      titik: sp.pal, trKode: n.kode, trJarak: n.jarak, trAkurasi: n.akurasi, trWajibKet: n.wajibKet,
      trLebihDekat: n.lebihDekat, trLat: pos ? pos.lat : null, trLon: pos ? pos.lon : null,
      trBacaan: k ? k.nBacaan : 0, trMock: !!(k && k.mock),
      trJamSelisih: f && f.waktuGps ? Math.round((f.waktu - f.waktuGps) / 1000) : null,
      trArahKamera: sp.arahKamera, trArahNomor: sp.arah.arahNomor === null ? null : Math.round(sp.arah.arahNomor),
      trArahSesuai: sp.arah.sesuai, trKompasAkurasi: sp.kompas ? sp.kompas.akurasi : null,
      trVerifikasi: sp.kode, trWaktuVerif: sp.waktu, trUid: uid(),
      trHash: await sha256(rec.dataUrl || ''), trPertahankan: true
    });
    return rec;
  }

  /* ---------- Watermark SUDESKA ----------
     Pita atas: identitas titik, zona posisi (dengan gambar zona), koordinat, waktu.
     Pita bawah: kompas arah (zona dalam poligon, arah kamera, arah nomor), hasil penilaian, kode verifikasi.
     Pita tembus pandang: foto tetap terlihat di bawah tulisan, sebagai tanda pita menyatu dengan foto. */
  function gambarWatermark(ctx, W, H, rot) {
    const sp = siapkanFoto();
    if (!sp) return false;
    ctx.save();
    let fw = W, fh = H;
    if (rot === 90) { ctx.translate(0, H); ctx.rotate(-Math.PI / 2); fw = H; fh = W; }
    else if (rot === -90) { ctx.translate(W, 0); ctx.rotate(Math.PI / 2); fw = H; fh = W; }
    const u = Math.min(fw, fh) / 600, R = d => d * Math.PI / 180;
    const fnt = (b, px) => (b ? 'bold ' : '') + Math.round(px * u) + 'px Roboto, sans-serif';
    const TA = 118 * u, BA = 172 * u, x0 = 18 * u;
    const mata = a => ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'][Math.round(a / 45) % 8];
    const B = buffer(), n = sp.nilai, diZona = n.jarak !== null && !n.kode.includes('P01') && !n.kode.includes('P02');
    const proj = (TR.rencana.project && TR.rencana.project.nama) || 'SUDESKA';
    const kel = kelompokSaya();
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.fillRect(0, 0, fw, TA); ctx.fillRect(0, fh - BA, fw, BA);
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 2 * u;

    // Pita atas
    const lebarTeks = fw - 190 * u;
    const pas = (t, w) => { let x = t; while (x.length > 4 && ctx.measureText(x).width > w) x = x.slice(0, -2); return x === t ? t : x + '…'; };
    ctx.fillStyle = '#fff'; ctx.font = fnt(true, 24);
    ctx.fillText(pas(sp.pal + ' · ' + proj, lebarTeks), x0, 32 * u);
    ctx.font = fnt(true, 19); ctx.fillStyle = diZona ? '#7be0a6' : '#ffb38a';
    const tZona = n.jarak === null ? 'Posisi GPS belum terkunci (P03)'
      : (diZona ? 'Di zona ' : 'Luar zona ') + sp.pal + (n.kode.includes('P02') ? ' (P02 GPS lemah)' : n.kode.includes('P01') ? ' (P01)' : '') +
        ' · ' + Math.round(n.jarak) + ' m dari titik rencana (zona ' + B + ' m)';
    ctx.fillText(pas(tZona, lebarTeks), x0, 60 * u);
    ctx.fillStyle = '#e8eef0'; ctx.font = fnt(false, 17);
    const koord = sp.pos ? sp.pos.lat.toFixed(6) + ', ' + sp.pos.lon.toFixed(6) + ' · GPS ±' + Math.round(sp.pos.akurasi) + ' m' : 'Tanpa koordinat';
    const tgl = new Date(sp.waktu), p2 = v => String(v).padStart(2, '0');
    ctx.fillText(pas(koord + ' · ' + p2(tgl.getDate()) + '/' + p2(tgl.getMonth() + 1) + '/' + tgl.getFullYear() + ' ' +
      p2(tgl.getHours()) + '.' + p2(tgl.getMinutes()) + '.' + p2(tgl.getSeconds()), lebarTeks), x0, 86 * u);
    ctx.fillText(pas([kel ? kel.nama : '', S.nama || '', S.kantor || ''].filter(Boolean).join(' · '), lebarTeks), x0, 108 * u);

    // Gambar zona: lingkaran zona, + titik rencana, bulatan posisi foto
    const zx = fw - 80 * u, zy = TA / 2, Rz = 44 * u;
    ctx.shadowBlur = 0;
    ctx.fillStyle = diZona ? 'rgba(123,224,166,.28)' : 'rgba(255,255,255,.12)';
    ctx.beginPath(); ctx.arc(zx, zy, Rz, 0, Math.PI * 2); ctx.fill();
    ctx.setLineDash([5 * u, 4 * u]); ctx.strokeStyle = diZona ? '#7be0a6' : 'rgba(255,255,255,.85)'; ctx.lineWidth = 2 * u; ctx.stroke(); ctx.setLineDash([]);
    ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.moveTo(zx - 6 * u, zy); ctx.lineTo(zx + 6 * u, zy); ctx.moveTo(zx, zy - 6 * u); ctx.lineTo(zx, zy + 6 * u); ctx.stroke();
    if (n.jarak !== null && sp.arahDariTitik !== null) {
      const d = Math.min(n.jarak * Rz / B, Rz + 22 * u), a = R(sp.arahDariTitik);
      const fx = zx + Math.sin(a) * d, fy = zy - Math.cos(a) * d;
      ctx.setLineDash([3 * u, 3 * u]); ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1.5 * u;
      ctx.beginPath(); ctx.moveTo(zx, zy); ctx.lineTo(fx, fy); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = diZona ? '#7be0a6' : '#ffb38a'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * u;
      ctx.beginPath(); ctx.arc(fx, fy, 6 * u, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.font = fnt(false, 11); ctx.textAlign = 'center';
    ctx.fillText('zona ' + B + ' m', zx, zy + Rz - 6 * u);
    ctx.textAlign = 'left';

    // Pita bawah: kompas arah
    const ar = sp.arah, cx = 92 * u, cy = fh - BA / 2, Rk = 64 * u;
    ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.beginPath(); ctx.arc(cx, cy, Rk, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.5 * u; ctx.stroke();
    for (let k = 0; k < 360; k += 30) {
      const a = R(k), r1 = k % 90 ? Rk - 6 * u : Rk - 12 * u;
      ctx.beginPath(); ctx.moveTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1); ctx.lineTo(cx + Math.sin(a) * Rk, cy - Math.cos(a) * Rk); ctx.stroke();
    }
    ctx.fillStyle = '#fff'; ctx.font = fnt(true, 15); ctx.textAlign = 'center'; ctx.fillText('U', cx, cy - Rk + 27 * u);
    if (sp.zona) {
      ctx.fillStyle = 'rgba(212,56,31,.55)'; ctx.beginPath(); ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, Rk - 2 * u, R(sp.zona.mulai - 90), R(sp.zona.mulai + sp.zona.lebar - 90)); ctx.closePath(); ctx.fill();
    }
    const panah = (deg, warna, pj, tebal) => {
      const a = R(deg), ex = cx + Math.sin(a) * pj, ey = cy - Math.cos(a) * pj;
      ctx.strokeStyle = warna; ctx.fillStyle = warna; ctx.lineWidth = tebal;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(ex, ey); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(ex + Math.sin(a) * 8 * u, ey - Math.cos(a) * 8 * u);
      ctx.lineTo(ex + Math.sin(a + 2.4) * 10 * u, ey - Math.cos(a + 2.4) * 10 * u);
      ctx.lineTo(ex + Math.sin(a - 2.4) * 10 * u, ey - Math.cos(a - 2.4) * 10 * u); ctx.closePath(); ctx.fill();
    };
    if (sp.arahKamera !== null) panah(sp.arahKamera, '#6fa8ff', Rk - 22 * u, 3 * u);
    if (ar.arahNomor !== null) panah(ar.arahNomor, ar.sesuai ? '#7be0a6' : '#ff7a5c', Rk - 10 * u, 5 * u);
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx, cy, 4 * u, 0, Math.PI * 2); ctx.fill();

    const xt = 176 * u, lebarB = fw - xt - x0;
    ctx.textAlign = 'left'; ctx.shadowBlur = 2 * u;
    ctx.font = fnt(true, 28);
    ctx.fillStyle = ar.sesuai === null ? '#e8eef0' : ar.sesuai ? '#7be0a6' : '#ff7a5c';
    ctx.fillText(pas(ar.sesuai === null ? (sp.zona ? 'Arah nomor belum terbaca (kompas)' : 'Arah nomor tidak dinilai')
      : ar.sesuai ? 'Nomor PAL sesuai (menghadap ke luar)' : 'Nomor PAL tidak sesuai · P08', lebarB), xt, fh - BA + 42 * u);
    ctx.font = fnt(true, 19); ctx.fillStyle = '#fff';
    ctx.fillText(pas((ar.arahNomor !== null ? 'Arah nomor ' + Math.round(ar.arahNomor) + '° ' + mata(ar.arahNomor) + '   ·   ' : '') +
      (sp.arahKamera !== null ? 'arah kamera ' + sp.arahKamera + '° ' + mata(sp.arahKamera) : 'kompas tidak terbaca') +
      (sp.kompas && sp.kompas.akurasi !== null && sp.kompas.akurasi < 2 ? ' · kompas perlu kalibrasi' : ''), lebarB), xt, fh - BA + 76 * u);
    ctx.font = fnt(false, 17); ctx.fillStyle = '#e8eef0';
    if (sp.zona) ctx.fillText(pas('Zona dalam poligon ' + Math.round(sp.zona.mulai) + '°–' + Math.round((sp.zona.mulai + sp.zona.lebar) % 360) +
      '° (merah) · arah rencana ' + Math.round(sp.zona.rencana) + '° ' + mata(sp.zona.rencana), lebarB), xt, fh - BA + 104 * u);
    ctx.font = fnt(false, 15); ctx.fillStyle = 'rgba(255,255,255,.8)';
    ctx.fillText(pas('dkpoint ' + (typeof VERSI !== 'undefined' ? VERSI : '') + ' · SUDESKA · kode verifikasi ' + sp.kode, lebarB), xt, fh - BA + 136 * u);
    ctx.restore();
    return true;
  }

  // Dipanggil simpanLangsung() setelah foto tersimpan.
  async function setelahFoto(rec) {
    const pal = rec.titik;
    TR.aktif = null;
    const foto = { id: rec.id, waktu: rec.ts, kode: rec.trKode.slice(), jarak: rec.trJarak, akurasi: rec.trAkurasi, ket: '',
      lat: rec.trLat, lon: rec.trLon, lebihDekat: rec.trLebihDekat || null, ketWajib: !!rec.trWajibKet,
      mock: !!rec.trMock, jamSelisih: rec.trJamSelisih, hash: rec.trHash || '',
      arahKamera: rec.trArahKamera, arahNomor: rec.trArahNomor, arahSesuai: rec.trArahSesuai,
      verifikasi: rec.trVerifikasi || '', waktuVerif: rec.trWaktuVerif || null, uid: rec.trUid || '',
      palVerif: pal, jarakVerif: rec.trJarakVerif != null ? rec.trJarakVerif : rec.trJarak };
    if (terkunci()) { ke('titik'); pesan('Rencana sudah dikunci untuk BA. Foto tersimpan di Galeri, tidak dihitung untuk ' + pal + '.'); return; }
    TR.progres = await simpan.catatFoto(room(), pal, foto);
    hitungGabungan();
    if (TR.pelacak) TR.pelacak.aturSelesai(selesaiSet());
    const luar = foto.kode.includes('P01') || foto.kode.includes('P02');
    TR.gagalBeruntun[pal] = luar ? (TR.gagalBeruntun[pal] || 0) + 1 : 0;

    if (rec.trWajibKet) { ke('titik'); layarAlasan(pal, 'wajib', foto); return; }
    if (foto.kode.includes('P04')) { ke('titik'); lembarP04(pal, foto, foto.lebihDekat); return; }
    ke('titik');
    if (luar) pitaKuning(pal, foto);
    else if (foto.kode.includes('P08')) pesan(pal + ' tercentang, tetapi nomor PAL menghadap ke dalam poligon (P08). Periksa pemasangan nomor.');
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
        : { kode: foto.kode.filter(c => c !== 'P04' && c !== 'P08'), jarak: lain.jarak, wajibKet: false };
      // Arah nomor dinilai ulang terhadap zona titik baru.
      const ar = kodeAktif('P08') ? L.nilaiArahNomor(zonaArah(lain.pal), foto.arahKamera, kelonggaranArah()) : { arahNomor: null, sesuai: null, kode: null };
      n.kode = n.kode.filter(c => c !== 'P08').concat(ar.kode ? ['P08'] : []);
      TR.progres = await simpan.perbaruiFoto(room(), lain.pal, foto.id, { kode: n.kode, jarak: n.jarak, dipindah: pal, lebihDekat: n.lebihDekat || null,
        arahNomor: ar.arahNomor === null ? null : Math.round(ar.arahNomor), arahSesuai: ar.sesuai });
      TR._pindah[foto.id] = { titik: lain.pal, trKode: n.kode, trJarak: n.jarak, trDipindahDari: pal, trArahSesuai: ar.sesuai, trJarakVerif: foto.jarakVerif };
      try {
        const semua = await ambilSemua(), r = semua.find(x => x.id === foto.id);
        if (r) { Object.assign(r, TR._pindah[foto.id]); await simpanFoto(r); }
      } catch (e) {}
      hitungGabungan();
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
    hitungGabungan();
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

  /* ---------- Koordinat hasil GNSS ---------- */
  // Berkas dari alat ukur (CSV, SHP dalam ZIP, GeoJSON, KML, KMZ, GPX) dibaca di HP, tanpa internet.
  // Hasilnya ikut berkas progres HP ini (kolom gnss) dan terkirim saat sinkron.
  const jarakGnss = (t, g) => L.jarak(t.lat, t.lon, g.lat, g.lon);
  const fmtJarak = m => (m < 100 ? m.toFixed(2).replace('.', ',') : Math.round(m).toLocaleString('id-ID')) + ' m';
  function teksGnss(t) { const g = (TR.gabungan.gnss || {})[t.pal]; return g ? ' · GNSS ' + fmtJarak(jarakGnss(t, g)) : ''; }
  function kartuGnss() {
    const T = titikAktif(), G = TR.gabungan.gnss || {}, ada = T.filter(t => G[t.pal]), jauh = ada.filter(t => jarakGnss(t, G[t.pal]) > L.JAUH_GNSS).length;
    return '<div class="tr-gnss"><div><b>Koordinat GNSS</b><small>' + (ada.length ? ada.length + ' dari ' + T.length + ' titik' + (jauh ? ' · ' + jauh + ' lebih dari ' + L.JAUH_GNSS + ' m dari rencana' : '') : 'Dari CSV, SHP, GeoJSON, KML, atau GPX') +
      '</small></div>' + (terkunci() ? '' : '<button class="tombol sekunder" id="trGnss">Masukkan data</button>') + '</div>';
  }
  function kmlKeGnss(teks) {
    const d = new DOMParser().parseFromString(teks, 'text/xml');
    if (d.getElementsByTagName('parsererror').length) throw new Error('Berkas KML atau GPX rusak.');
    const isi = (e, n) => { const x = e.getElementsByTagNameNS('*', n)[0]; return x ? x.textContent.trim() : ''; }, hasil = [];
    for (const w of d.getElementsByTagNameNS('*', 'wpt')) hasil.push({ x: +w.getAttribute('lon'), y: +w.getAttribute('lat'), p: { name: isi(w, 'name') } });
    for (const m of d.getElementsByTagNameNS('*', 'Placemark')) for (const q of m.getElementsByTagNameNS('*', 'Point')) {
      const c = isi(q, 'coordinates').split(','), p = { name: isi(m, 'name') };
      for (const s of m.getElementsByTagNameNS('*', 'SimpleData')) p[s.getAttribute('name')] = s.textContent.trim();
      for (const s of m.getElementsByTagNameNS('*', 'Data')) p[s.getAttribute('name')] = isi(s, 'value');
      hasil.push({ x: parseFloat(c[0]), y: parseFloat(c[1]), p });
    }
    return hasil;
  }
  // KMZ = ZIP berisi satu KML.
  async function kmlDariKmz(buf) {
    const v = new DataView(buf); let e = buf.byteLength - 22;
    while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('Berkas KMZ rusak.');
    let p = v.getUint32(e + 16, true);
    for (let n = v.getUint16(e + 10, true); n--;) {
      const a = v.getUint16(p + 28, true), nama = new TextDecoder().decode(new Uint8Array(buf, p + 46, a));
      if (/\.kml$/i.test(nama)) {
        const o = v.getUint32(p + 42, true), i = o + 30 + v.getUint16(o + 26, true) + v.getUint16(o + 28, true), b = new Uint8Array(buf, i, v.getUint32(p + 20, true));
        if (!v.getUint16(p + 10, true)) return new TextDecoder().decode(b);
        return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      }
      p += 46 + a + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    throw new Error('Tidak ada KML di dalam KMZ itu.');
  }
  async function bacaBerkasGnss(files) {
    const ext = f => ((f.name.match(/\.([^.]+)$/) || [, ''])[1]).toLowerCase(), hasil = [];
    const cari = (f, e) => files.find(x => ext(x) === e && x.name.replace(/\.[^.]+$/, '').toLowerCase() === f.name.replace(/\.[^.]+$/, '').toLowerCase());
    for (const f of files) {
      const e = ext(f);
      if (['dbf', 'prj', 'shx', 'cpg', 'sbn', 'sbx', 'xml', 'qmd'].includes(e)) {
        if (e === 'dbf' && !cari(f, 'shp')) throw new Error('Pilih juga berkas .shp, atau pakai satu ZIP berisi SHP.');
        continue;
      }
      if (e === 'zip' || e === 'shp') {
        await muatShpJs();
        const b = x => (x ? x.arrayBuffer() : undefined), dbf = cari(f, 'dbf'), prj = cari(f, 'prj');
        let gj;
        try { gj = e === 'zip' ? await shp(await f.arrayBuffer()) : await shp({ shp: await b(f), dbf: await b(dbf), prj: prj ? await prj.text() : undefined }); }
        catch (x) { throw new Error('SHP di ' + f.name + ' tidak terbaca.'); }
        hasil.push(...L.bacaGeojsonGnss(gj));
      } else if (e === 'geojson' || e === 'json') {
        let gj; try { gj = JSON.parse(await f.text()); } catch (x) { throw new Error('GeoJSON ' + f.name + ' rusak.'); }
        hasil.push(...L.bacaGeojsonGnss(gj));
      } else if (e === 'kml' || e === 'gpx') hasil.push(...kmlKeGnss(await f.text()));
      else if (e === 'kmz') hasil.push(...kmlKeGnss(await kmlDariKmz(await f.arrayBuffer())));
      else if (e === 'csv' || e === 'txt') hasil.push(...L.bacaCsvGnss(await f.text()));
      else throw new Error('Format ' + (e || 'berkas ini') + ' belum didukung. Pakai CSV, ZIP berisi SHP, GeoJSON, KML, KMZ, atau GPX.');
    }
    return hasil;
  }
  function pilihGnss() {
    // Tanpa filter jenis: pemilih berkas Android sering menyembunyikan .shp, .gpx, dan .geojson.
    const inp = document.createElement('input');
    inp.type = 'file'; inp.multiple = true; inp.id = 'trGnssBerkas'; inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.oncancel = () => inp.remove();
    inp.onchange = async () => {
      const files = Array.from(inp.files || []); inp.remove();
      if (!files.length) return;
      const R = room();
      let r;
      try { r = L.cocokkanGnss(await bacaBerkasGnss(files), titikAktif()); }
      catch (e) { dialog('<h3>Data GNSS tidak masuk</h3><p>' + esc(e.message || String(e)) + '</p><button class="tombol" onclick="tutupDialog()">Mengerti</button>'); return; }
      const G = TR.gabungan.gnss || {}, ganti = r.hasil.filter(h => G[h.pal]).length, lain = [...new Set(r.lain)], J = r.hasil.map(h => h.jarak);
      const daftar = (x, n) => x.slice(0, n).map(esc).join(', ') + (x.length > n ? ', …' : '');
      dialog('<h3>Masukkan koordinat GNSS?</h3><p>' + esc(files.map(f => f.name).join(', ')) + '</p><ul class="tr-foto-list"><li><b>' + r.hasil.length + ' dari ' + titikAktif().length + ' titik</b> cocok dengan rencana</li>' +
        '<li>Selisih terbesar ' + fmtJarak(Math.max(...J)) + '</li>' + (r.zona ? '<li>Dibaca sebagai UTM ' + r.zona + '</li>' : '') +
        (r.jauh.length ? '<li class="tr-jauh">' + r.jauh.length + ' titik lebih dari ' + L.JAUH_GNSS + ' m dari rencana: ' + daftar(r.jauh, 5) + '</li>' : '') +
        (ganti ? '<li>' + ganti + ' titik sudah punya koordinat dan akan diganti</li>' : '') + (r.ganda ? '<li>' + r.ganda + ' titik berulang, dipakai yang terakhir</li>' : '') +
        (lain.length ? '<li>' + r.lain.length + ' titik tidak ada di rencana: ' + daftar(lain, 5) + '</li>' : '') +
        '</ul><div class="tr-aksi"><button class="tombol" id="trGnssSimpan">Simpan</button><button class="tombol sekunder" onclick="tutupDialog()">Batal</button></div>');
      el('trGnssSimpan').onclick = async () => {
        tutupDialog();
        if (room() !== R) { pesan('Room sudah berganti. Masukkan lagi datanya.'); return; }
        if (terkunci()) { pesan('Rencana sudah dikunci untuk BA'); return; }
        TR.progres = await simpan.catatGnss(R, r.hasil, files[0].name);
        kembaliKeLayar(r.hasil.length + ' koordinat GNSS tersimpan. Terkirim saat sinkron.');
        sinkronLatar(0);
      };
    };
    inp.click();
  }

  /* ---------- Perpindahan layar ---------- */
  // Petunjuk langsung di kamera: arah nomor PAL dibaca dari kompas sebelum rana ditekan.
  function chipKamera(tampil) {
    let c = el('trKamChip');
    if (TR._chipIv) { clearInterval(TR._chipIv); TR._chipIv = null; }
    if (!tampil) { if (c) c.hidden = true; return; }
    if (!c) {
      c = document.createElement('div'); c.id = 'trKamChip'; c.className = 'tr-kam-chip'; c.setAttribute('aria-live', 'polite');
      (el('scKamera') || document.body).appendChild(c);
    }
    c.hidden = false;
    const isi = () => {
      if (!TR.aktif) { c.hidden = true; return; }
      const zona = zonaArah(TR.aktif.pal), k = bacaKompas();
      if (!zona || !kodeAktif('P08')) { c.innerHTML = '<b>' + esc(TR.aktif.pal) + '</b> · arah nomor tidak dinilai'; c.className = 'tr-kam-chip'; return; }
      if (!k || k.arah === null) { c.innerHTML = '<b>' + esc(TR.aktif.pal) + '</b> · tegakkan HP menghadap muka nomor'; c.className = 'tr-kam-chip'; return; }
      const n = L.nilaiArahNomor(zona, k.arah, kelonggaranArah());
      c.className = 'tr-kam-chip ' + (n.sesuai ? 'ok' : 'p08');
      c.innerHTML = '<b>' + esc(TR.aktif.pal) + '</b> · nomor ' + Math.round(n.arahNomor) + '° · ' + (n.sesuai ? 'menghadap ke luar' : 'ke dalam poligon (P08)') +
        (k.akurasi !== null && k.akurasi < 2 ? ' · kalibrasi kompas: gerakkan HP membentuk angka 8' : '');
    };
    isi(); TR._chipIv = setInterval(isi, 400);
  }

  function saatPindahLayar(nama) {
    chipKamera(nama === 'kamera' && !!TR.aktif);
    if (nama === 'titik') { saatMasuk(); return; }
    if (nama === 'beranda') { perbaruiKartu(); sinkronLatar(10 * 60 * 1000).then(perbaruiKartu); }
    if (nama === 'kamera') return;                       // GPS tetap jalan saat memotret titik
    if (TR.aktif && !TR._lewatiBersihkan) TR.aktif = null; // kamera ditutup tanpa memotret
    hentikanPantau();
  }

  /* ---------- Kelompok ---------- */
  function pilihKelompok() {
    const daftar = (TR.rencana && TR.rencana.kelompok) || [];
    if (!daftar.length) return;
    const kini = localStorage.getItem(kunciKelompok());
    dialog('<h3>Pilih kelompok Anda</h3><p>Progres dan target dihitung per kelompok. Pilih sesuai penugasan BPKH.</p><div class="tr-alasan">' +
      daftar.map((k, i) => '<label><input type="radio" name="trKel" value="' + esc(k.id) + '"' + ((kini ? k.id === kini : i === 0) ? ' checked' : '') + '> ' +
        esc(k.nama) + ' <small>(' + L.titikKelompok(TR.rencana, k.id).length + ' titik)</small></label>').join('') +
      '</div><div class="tr-aksi"><button class="tombol" id="trKelOk">Pakai</button></div>');
    el('trKelOk').onclick = async () => {
      const v = (document.querySelector('input[name=trKel]:checked') || {}).value;
      if (!v) return;
      localStorage.setItem(kunciKelompok(), v);
      tutupDialog();
      await saatMasuk();
      sinkron(false);   // kirim ulang progres dengan kelompok yang baru dipilih
    };
  }
  // Tautan undangan dari BPKH bisa membawa ?kelompok=<id>; disimpan untuk room yang sedang dibuka.
  (function () {
    try {
      const q = new URLSearchParams(location.search), k = q.get('kelompok');
      if (k) localStorage.setItem('tr_kelompok_tertunda', k.slice(0, 40));
    } catch (e) {}
  })();
  function terapkanKelompokTertunda() {
    const k = localStorage.getItem('tr_kelompok_tertunda');
    if (!k || !TR.rencana || !(TR.rencana.kelompok || []).some(x => x.id === k)) return;
    localStorage.setItem(kunciKelompok(), k);
    localStorage.removeItem('tr_kelompok_tertunda');
  }

  /* ---------- Sinkron ---------- */
  function kapanLalu(ts) {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return 'baru saja';
    if (m < 60) return m + ' menit lalu';
    const j = Math.round(m / 60);
    if (j < 24) return j + ' jam lalu';
    return Math.round(j / 24) + ' hari lalu';
  }
  const adaCloud = () => typeof MegaEngine !== 'undefined' && MegaEngine.unggahJsonRoom && MegaEngine.bisaUpload && MegaEngine.bisaUpload(S.room || '');

  async function sinkronLatar(jeda) {
    if (!navigator.onLine || !adaCloud() || TR.sedangSinkron) return false;
    const terakhir = +(localStorage.getItem('tr_sinkron_coba_' + room()) || 0);
    if (Date.now() - terakhir < jeda) return false;
    return sinkron(false);
  }

  // Ambil rencana + keputusan + progres HP lain, kirim progres HP ini dan titipan.
  async function sinkron(tampilkan) {
    if (TR.sedangSinkron) return false;
    if (!adaCloud()) { if (tampilkan) pesan('Belum terhubung ke Cloud room ini'); return false; }
    if (!navigator.onLine) { if (tampilkan) pesan('Tidak ada sinyal. Data tetap tersimpan di HP.'); return false; }
    TR.sedangSinkron = true;
    localStorage.setItem('tr_sinkron_coba_' + room(), String(Date.now()));
    if (tampilkan) pesan('Sinkron SUDESKA…');
    const R = room();
    try {
      const rc = await MegaEngine.tarikJsonRoom(R, '_tr_rencana.json', !!tampilkan);
      if (!(rc && Array.isArray(rc.titik) && rc.titik.length) && !(await simpan.ambilRencana(R)) && MegaEngine.diagnosaRoom) {
        try { TR.diagnosa = await MegaEngine.diagnosaRoom(R); } catch (e) { TR.diagnosa = ''; }
      } else TR.diagnosa = '';
      if (rc && Array.isArray(rc.titik) && rc.titik.length) {
        const lokal = await simpan.ambilRencana(R);
        if (!lokal || lokal.versi !== rc.versi || JSON.stringify(lokal.terkunci || null) !== JSON.stringify(rc.terkunci || null)) await simpan.simpanRencana(R, rc);
      }
      TR.rencana = await simpan.ambilRencana(R);
      terapkanKelompokTertunda();
      const kel = kelompokSaya();
      const p = await simpan.ambilProgres(R);
      const ts = Date.now();
      const kirim = { v: 1, id: uid(), nama: S.nama || uid(), kelompok: kel ? kel.id : '', room: R, tsSync: ts,
        versiRencana: TR.rencana ? TR.rencana.versi : null, versiApp: (typeof VERSI !== 'undefined' ? VERSI : ''), kunjungan: p.kunjungan, gnss: p.gnss || {}, log: p.log || [], jejak: p.jejak || [] };
      const snap = JSON.stringify([p.kunjungan, p.gnss || {}, (p.log || []).length]);
      await MegaEngine.unggahJsonRoom(R, '_tr_progres_' + uid() + '.json', kirim);
      // Baca ulang: foto/alasan/jejak yang tercatat selama unggah tidak boleh tertimpa salinan lama.
      const p2 = await simpan.ambilProgres(R);
      p2.tsSync = ts;
      p2.perluSync = JSON.stringify([p2.kunjungan, p2.gnss || {}, (p2.log || []).length]) !== snap;
      await simpan.simpanProgres(p2);
      if (window.LAYAR_NAMA === 'titik') TR.progres = p2;
      const semua = await MegaEngine.tarikJsonRoomPola(R, /^_tr_progres_.+\.json$/);
      const lain = (await simpan.ambilData('tr_lain_' + R)) || { id: 'tr_lain_' + R, hp: [], titipan: [] };
      lain.hp = semua.map(x => x.isi).filter(x => x && x.id && x.id !== uid());
      // Titipan dari HP lain: unggah atas nama HP aslinya bila lebih baru dari yang ada di Cloud.
      const sisa = [];
      for (const t of (lain.titipan || [])) {
        try {
          // Pastikan isi Cloud benar-benar terbaca; galat unduh = jangan unggah (bisa menimpa data yang lebih baru).
          const diCloud = MegaEngine.tarikJsonRoomKetat ? await MegaEngine.tarikJsonRoomKetat(R, '_tr_progres_' + t.id + '.json') : lain.hp.find(h => h.id === t.id);
          if (diCloud && (diCloud.tsSync || 0) >= (t.tsSync || 0)) continue;
          await MegaEngine.unggahJsonRoom(R, '_tr_progres_' + t.id + '.json', t);
          lain.hp = lain.hp.filter(h => h.id !== t.id).concat([t]);
        } catch (e) { sisa.push(t); }
      }
      lain.titipan = sisa;
      lain.keputusan = await MegaEngine.tarikJsonRoom(R, '_tr_keputusan.json');
      lain.tsTarik = Date.now();
      await simpan.simpanData(lain);
      if (window.LAYAR_NAMA === 'titik') await saatMasuk();
      if (tampilkan) pesan('Sinkron SUDESKA selesai');
      return true;
    } catch (e) {
      console.warn('Sinkron Titik Rencana:', e);
      TR.diagnosa = 'Sinkron gagal: ' + (e.message || e);
      if (tampilkan) pesan('Sinkron gagal: ' + (e.message || e) + '. Data tetap tersimpan di HP.');
      if (window.LAYAR_NAMA === 'titik' && !TR.rencana) gambarSemua();
      return false;
    } finally { TR.sedangSinkron = false; }
  }

  async function layarSinkron() {
    const n = await jumlahMenunggu();
    const ts = TR.progres && TR.progres.tsSync;
    const hp = (TR.lain && TR.lain.hp || []).filter(h => !kelompokSaya() || h.kelompok === kelompokSaya().id);
    dialog('<h3>Sinkron SUDESKA</h3>' +
      '<p>' + (ts ? 'Sinkron terakhir ' + esc(kapanLalu(ts)) : 'Belum pernah sinkron') + (n ? ' · ' + n + ' foto menunggu' : '') + '</p>' +
      (hp.length ? '<p class="tr-kecil">HP lain di kelompok: ' + hp.map(h => esc(h.nama) + ' (' + esc(h.tsSync ? kapanLalu(h.tsSync) : '-') + ')').join(', ') + '</p>' : '') +
      ((TR.lain && TR.lain.titipan || []).length ? '<p class="tr-kecil">' + TR.lain.titipan.length + ' titipan menunggu dikirim</p>' : '') +
      '<div class="tr-aksi"><button class="tombol" id="trKirim">Kirim sekarang</button>' +
      '<button class="tombol sekunder" id="trTitip">Titipkan ke HP lain yang bersinyal</button>' +
      '<button class="tombol sekunder" id="trTerima">Terima titipan dari HP lain</button>' +
      '<button class="tombol sekunder" onclick="tutupDialog()">Tutup</button></div>');
    el('trKirim').onclick = async () => { tutupDialog(); await sinkron(true); };
    el('trTitip').onclick = () => { tutupDialog(); titipkan(); };
    el('trTerima').onclick = () => { tutupDialog(); terimaTitipan(); };
  }

  // Paket titipan = isi berkas progres HP ini (ID tetap), dibawa HP lain yang punya sinyal.
  async function titipkan() {
    const p = await simpan.ambilProgres(room()), kel = kelompokSaya();
    const isi = { v: 1, id: uid(), nama: S.nama || uid(), kelompok: kel ? kel.id : '', room: room(), tsSync: Date.now(), titipan: true,
      versiRencana: TR.rencana ? TR.rencana.versi : null, kunjungan: p.kunjungan, gnss: p.gnss || {}, log: p.log || [], jejak: p.jejak || [] };
    const nama = 'titipan_' + room() + '_' + uid() + '.json';
    const berkas = new File([JSON.stringify(isi)], nama, { type: 'application/json' });
    const ok = typeof bagikanBerkas === 'function' && await bagikanBerkas([berkas], 'Titipan SUDESKA');
    if (!ok) { const a = document.createElement('a'); a.href = URL.createObjectURL(berkas); a.download = nama; document.body.appendChild(a); a.click(); a.remove(); }
    pesan('Paket titipan dibuat. Kirim ke HP lain (Bluetooth/WhatsApp), lalu di HP itu pilih Terima titipan.');
  }
  function terimaTitipan() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      let isi; try { isi = JSON.parse(await f.text()); } catch (e) { pesan('Berkas titipan tidak terbaca'); return; }
      if (!isi || !isi.id || !isi.kunjungan || L.kunciRoom(isi.room) !== room()) { pesan('Titipan bukan untuk room ' + room()); return; }
      if (isi.id === uid()) { pesan('Ini titipan dari HP Anda sendiri'); return; }
      const lain = (await simpan.ambilData('tr_lain_' + room())) || { id: 'tr_lain_' + room(), hp: [], titipan: [] };
      lain.titipan = (lain.titipan || []).filter(t => t.id !== isi.id).concat([isi]);
      lain.hp = (lain.hp || []).filter(h => h.id !== isi.id || (h.tsSync || 0) > (isi.tsSync || 0));
      if (!lain.hp.some(h => h.id === isi.id)) lain.hp.push(isi);
      await simpan.simpanData(lain);
      await saatMasuk();
      pesan('Titipan dari ' + (isi.nama || isi.id) + ' diterima. Terkirim saat sinkron berikutnya.');
      sinkron(false);
    };
    inp.click();
  }

  /* ---------- Kartu Beranda: tampil bila room punya rencana ---------- */
  /* ---------- Mode SUDESKA ----------
     Room SUDESKA = room yang punya rencana SUDESKA, atau yang diikuti lewat undangan SUDESKA (?tipe=sudeska).
     Di room itu aplikasi memakai nuansa putih-kuning-merah dan, sekali per sesi per room, langsung membuka ceklist.
     Menu lain tetap bisa dibuka seperti biasa. */
  const kunciSudeska = () => 'tr_sudeska_' + room();
  (function () {
    try { if (new URLSearchParams(location.search).get('tipe') === 'sudeska') localStorage.setItem('tr_tipe_tertunda', 'sudeska'); } catch (e) {}
  })();
  function terapkanTema(on) {
    document.body.classList.toggle('tema-sudeska', on);
    const m = document.querySelector('meta[name=theme-color]');
    if (m) { if (!m.dataset.asli) m.dataset.asli = m.content; m.content = on ? '#FFF8E1' : m.dataset.asli; }
    const pita = el('pitaSudeska');
    if (pita) pita.querySelector('span').textContent = 'Mode SUDESKA · ' + (S.room || '');
  }
  async function modeSudeska() {
    if (!S.room || room() === 'LOKAL') return false;
    if (localStorage.getItem('tr_tipe_tertunda') === 'sudeska') {
      localStorage.setItem(kunciSudeska(), '1'); localStorage.removeItem('tr_tipe_tertunda');
    }
    let ada = false;
    try { ada = !!(await simpan.ambilRencana(room())); } catch (e) {}
    if (ada) localStorage.setItem(kunciSudeska(), '1');
    return ada || localStorage.getItem(kunciSudeska()) === '1';
  }
  // Room tanpa rencana di HP (baru bergabung): ambil rencana langsung, tanpa menunggu tombol Sinkron.
  // Diulang paling cepat 20 detik bila belum berhasil; setelah ada rencana ikut jadwal biasa (10 menit).
  async function tarikRencanaAwal() {
    if (!S.room || room() === 'LOKAL' || TR._tarikAwal) return;
    let ada = false;
    try { ada = !!(await simpan.ambilRencana(room())); } catch (e) {}
    if (ada) return;
    TR._tarikAwal = true;
    try { if (await sinkronLatar(20 * 1000)) await perbaruiKartu(); } finally { TR._tarikAwal = false; }
  }
  window.addEventListener('online', () => { tarikRencanaAwal(); sinkronLatar(60 * 1000); });

  async function perbaruiKartu() {
    const b = el('btnTitikRencana'); if (!b) return;
    if (!TR._tarikAwal) setTimeout(tarikRencanaAwal, 300);
    const sudeska = await modeSudeska();
    terapkanTema(sudeska);
    if (sudeska || localStorage.getItem('tr_uji') === '1') b.style.removeProperty('display');
    else b.style.setProperty('display', 'none', 'important');
    // Mode a: masuk ke room SUDESKA langsung membuka ceklist, sekali per sesi per room.
    const sekali = 'tr_dibuka_' + room();
    if (sudeska && window.LAYAR_NAMA === 'beranda' && !sessionStorage.getItem(sekali)) {
      sessionStorage.setItem(sekali, '1');
      ke('titik');
    }
  }

  /* ---------- Peta Offline: lapisan titik rencana ---------- */
  function bukaPetaOffline() {
    const n = N(); if (!n || !n.bukaPetaNative) return;
    const fitur = titikAktif().map(t => {
      const st = L.statusTitik(TR.gabungan, t.pal);
      return { pal: t.pal, lat: t.lat, lon: t.lon, status: st.status === 'terfoto' && st.kode.length ? 'kode' : st.status };
    });
    const isi = { room: room(), buffer: buffer(), titik: fitur, jejak: (TR.progres.jejak || []).filter(j => j[0] > Date.now() - 18 * 3600e3) };
    try { if (n.trSetLapisan) n.trSetLapisan(JSON.stringify(isi)); } catch (e) {}
    try { n.bukaPetaNative(S.room || 'LOKAL', S.nama || 'Petugas'); } catch (e) { pesan('Peta Offline gagal dibuka'); }
  }

  async function dataTitikTerbaru(id) {
    return TR._pindah[id] || {};
  }

  Object.assign(TR, { cegatKamera, tarikRencanaAwal, modeSudeska, terapkanTema, gambarWatermark, siapkanFoto, bacaKompas, zonaArah, sinkron, sinkronLatar, perbaruiKartu, pilihKelompok, dataTitikTerbaru, bukaLayar, mulaiPantau, hentikanPantau, fotoTitik, lengkapiRekaman, setelahFoto, saatPindahLayar, gambarSemua });
})();
