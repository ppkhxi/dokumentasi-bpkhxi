/* Studio Video — gabungkan klip Video Kegiatan (maks 10 detik) menjadi satu video
 * utuh dengan teks, backsound, dan pilihan rasio. Render memakai ffmpeg.wasm
 * (single-thread, tanpa SharedArrayBuffer) sehingga berjalan di hosting statis.
 *
 * Alur render:
 *   1) tiap klip dipotong (trim), diskalakan ke rasio, teks klip dibakar  -> pN.mp4
 *   2) concat demuxer menyambung semua pN.mp4 tanpa encode ulang         -> gabung.mp4
 *   3) judul pembuka/penutup + backsound dicampur pada hasil akhir       -> hasil.mp4
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const ctx = () => window.SpaceCtx || {};
  const status = (t, g) => { const c = ctx(); if (c.status) c.status(t, g); else if (t) console.log(t); };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const angka = v => (isFinite(v) && v > 0 ? v : 0).toFixed(1).replace(/\.0$/, '');
  const detik = v => {
    v = Math.max(0, Number(v) || 0);
    return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(Math.floor(v % 60)).padStart(2, '0');
  };
  const tglJam = ts => ts ? new Date(ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '–';

  const BARU = { trimAwal: 0, trimAkhir: 0, teks: '', posisi: 'bawah', warna: '#ffffff' };
  const ST = {
    cloud: null, muat: false, pilih: [], terpilih: null, backsound: null, voiceover: null,
    ff: null, memuatFF: null, log: [], renderJalan: false,
    pratinjau: null, lokal: [], autoIsi: false,
    putar: false, pos: 0, idx: -1, geserIdx: null, temp: [],
    stokFolder: null, stokIndeks: {}
  };

  /* ---------------- util ---------------- */
  function skrip(url) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = url; s.async = true;
      s.onload = res; s.onerror = () => rej(new Error('Gagal memuat ' + url));
      document.head.appendChild(s);
    });
  }
  async function blobUrl(url, tipe) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Gagal mengunduh ' + url + ' (' + r.status + ')');
    return URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: tipe }));
  }
  function ukuranTeks(b) {
    if (!b) return '0 MB';
    return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  }

  /* ---------------- daftar klip dari MEGA ---------------- */
  async function muatDaftar() {
    const c = ctx();
    ST.cloud = [];
    if (!c.storage || !c.master) { ST.muat = true; renderDaftar(); return; }
    status('Membaca folder VIDEO tiap room…');
    const rooms = (c.master.children || []).filter(n => n.directory && !n.name.startsWith('_'));
    for (const room of rooms) {
      const fv = (room.children || []).find(n => n.directory && n.name === 'VIDEO');
      if (!fv) continue;
      let idx = {};
      const nodeIdx = (fv.children || []).find(n => !n.directory && n.name === '_video.json');
      if (nodeIdx) {
        try {
          const j = JSON.parse(new TextDecoder().decode(await nodeIdx.downloadBuffer()));
          (j.video || []).forEach(x => { if (x && x.f) idx[x.f] = x; });
        } catch (_) { /* indeks opsional */ }
      }
      (fv.children || []).filter(n => n.directory && n.name !== 'HASIL').forEach(p => {
        (p.children || []).filter(n => !n.directory && /\.(mp4|m4v|mov|webm)$/i.test(n.name)).forEach(n => {
          const i = idx[n.name] || {};
          ST.cloud.push({
            id: 'c:' + room.name + '/' + p.name + '/' + n.name,
            room: room.name, petugas: p.name, nama: n.name, node: n, sumber: 'cloud',
            ukuran: Number(n.size || i.uk || 0), durasi: Number(i.d || 0),
            ts: Number(i.ts || (n.timestamp ? n.timestamp * 1000 : 0)),
            ket: bacaKetLokal()['c:' + room.name + '/' + p.name + '/' + n.name] || ''
          });
        });
      });
    }
    await muatStok(c);
    ST.cloud.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    ST.muat = true;
    renderDaftar();
    status(ST.cloud.length ? ST.cloud.length + ' klip video di cloud.' : 'Belum ada klip video di cloud. Rekam dari aplikasi HP lalu muat ulang.');
    // Timeline diisi sekali secara otomatis: semua klip tiap room, urut room lalu waktu.
    if (!ST.pilih.length) isiOtomatis();
  }

  /* ---------------- stok video (folder _STOK_VIDEO di MEGA, dipakai Generator) ---------------- */
  const FOLDER_STOK = '_STOK_VIDEO', BERKAS_STOK = '_stok.json';
  const kunciKetLokal = 'stv_ket_v1';
  const ketDariNama = n => String(n || '').replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
  function bacaKetLokal() { try { return JSON.parse(localStorage.getItem(kunciKetLokal) || '{}'); } catch (_) { return {}; } }
  async function muatStok(c) {
    ST.stokFolder = (c.master.children || []).find(n => n.directory && n.name === FOLDER_STOK) || null;
    ST.stokIndeks = {};
    if (!ST.stokFolder) return;
    const ni = (ST.stokFolder.children || []).find(n => !n.directory && n.name === BERKAS_STOK);
    if (ni) { try { ST.stokIndeks = JSON.parse(new TextDecoder().decode(await ni.downloadBuffer())).klip || {}; } catch (_) {} }
    const tambah = (n, kategori, jalur) => {
      const i = ST.stokIndeks[jalur] || {};
      ST.cloud.push({
        id: 's:' + jalur, room: 'STOK', petugas: kategori || 'Stok', nama: n.name, node: n, sumber: 'stok', jalurStok: jalur,
        ukuran: Number(n.size || 0), durasi: Number(i.d || 0), ket: i.ket || ketDariNama(n.name),
        ts: n.timestamp ? n.timestamp * 1000 : 0
      });
    };
    const video = n => !n.directory && /\.(mp4|m4v|mov|webm)$/i.test(n.name);
    (ST.stokFolder.children || []).filter(video).forEach(n => tambah(n, '', n.name));
    (ST.stokFolder.children || []).filter(n => n.directory).forEach(d =>
      (d.children || []).filter(video).forEach(n => tambah(n, d.name, d.name + '/' + n.name)));
  }
  let tundaStok = null;
  function simpanIndeksStok() {
    const c = ctx();
    if (!ST.stokFolder || c.demo) return;
    clearTimeout(tundaStok);
    tundaStok = setTimeout(async () => {
      try {
        const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, diperbarui: Date.now(), klip: ST.stokIndeks }));
        const lama = (ST.stokFolder.children || []).find(n => !n.directory && n.name === BERKAS_STOK);
        await c.unggahNode(ST.stokFolder, BERKAS_STOK, bytes);
        if (lama) { try { await lama.delete(true); } catch (_) {} }
      } catch (e) { status('Keterangan stok tidak tersimpan ke MEGA: ' + (e.message || e), true); }
    }, 1200);
  }
  // Keterangan klip (isi video) dipakai agen untuk mencocokkan adegan cerita.
  function simpanKet(id, ket) {
    const k = semuaMediaEDL().find(x => x.id === id); if (!k) return;
    k.ket = String(ket || '').trim().slice(0, 200);
    if (k.sumber === 'stok') {
      ST.stokIndeks[k.jalurStok] = Object.assign({}, ST.stokIndeks[k.jalurStok], { ket: k.ket, d: Number(k.durasi) || undefined });
      simpanIndeksStok();
    } else {
      const m = bacaKetLokal(); m[k.sumber === 'lokal' ? k.nama + ':' + k.ukuran : k.id] = k.ket;
      try { localStorage.setItem(kunciKetLokal, JSON.stringify(m)); } catch (_) {}
    }
  }
  function catatDurasiStok(k) {
    if (k && k.sumber === 'stok' && k.durasi && !(ST.stokIndeks[k.jalurStok] || {}).d) {
      ST.stokIndeks[k.jalurStok] = Object.assign({}, ST.stokIndeks[k.jalurStok], { d: Math.round(k.durasi * 100) / 100 });
      simpanIndeksStok();
    }
  }
  // Klip lokal disalin ke folder stok di MEGA supaya bisa dipakai lagi dari komputer lain.
  async function unggahKeStok(id, kategori) {
    const c = ctx();
    const k = (ST.lokal || []).find(x => x.id === id);
    if (!k) throw new Error('Klip lokal tidak ditemukan.');
    if (c.demo || !c.storage) throw new Error('Login MEGA dulu.');
    if (!ST.stokFolder) ST.stokFolder = await c.storage.mkdir({ name: FOLDER_STOK, target: c.master });
    let tujuan = ST.stokFolder;
    const kat = String(kategori || '').trim().replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);
    if (kat) tujuan = (ST.stokFolder.children || []).find(n => n.directory && n.name === kat) || await c.storage.mkdir({ name: kat, target: ST.stokFolder });
    status('Mengunggah ' + k.nama + ' ke stok MEGA…');
    const node = await c.unggahNode(tujuan, k.nama, new Uint8Array(await k.file.arrayBuffer()));
    const jalur = (kat ? kat + '/' : '') + k.nama;
    ST.stokIndeks[jalur] = { ket: k.ket || ketDariNama(k.nama), d: Number(k.durasi) || undefined };
    simpanIndeksStok();
    ST.cloud.push(Object.assign({}, k, { id: 's:' + jalur, room: 'STOK', petugas: kat || 'Stok', node, file: null, sumber: 'stok', jalurStok: jalur }));
    ST.lokal = ST.lokal.filter(x => x !== k);
    renderDaftar();
    status(k.nama + ' tersimpan di stok MEGA.');
  }

  function perbaruiBarPratinjau() {
    const nama = $('stPratinjauNama'), tombol = $('stTambahKlip');
    const k = ST.pratinjau;
    const sudah = !!(k && ST.pilih.some(p => p.id === k.id));
    if (nama) nama.textContent = k ? (k.nama + ' · ' + detik(k.durasi) + ' · ' + ukuranTeks(k.ukuran)) : 'Pilih media untuk pratinjau';
    if (tombol) {
      tombol.disabled = !k || sudah;
      tombol.textContent = sudah ? 'Sudah di timeline' : '+ Tambah ke timeline';
    }
  }

  function renderDaftar() {
    const box = $('stDaftarKlip'); if (!box) return;
    const c = ctx();
    const lokal = ST.lokal || [];
    if (window.GeneratorVideo) window.GeneratorVideo.segarkan();
    const jumlah = $('stJumlah');
    if (jumlah) jumlah.textContent = ((ST.cloud || []).length + lokal.length) ? ((ST.cloud || []).length + lokal.length) + ' media' : '';
    perbaruiBarPratinjau();
    if ((!ST.cloud || !ST.cloud.length) && !lokal.length) {
      box.innerHTML = '<p class="kecil" style="margin:0">' + (c.demo ? 'Mode demo: tambahkan video dari komputer.' : 'Belum ada klip di folder VIDEO room.') + '</p>';
      return;
    }
    const kelasklip = k => 'stKlip' +
      (ST.pilih.some(p => p.id === k.id) ? ' dipakai' : '') +
      (ST.pratinjau && ST.pratinjau.id === k.id ? ' pratinjau' : '');
    const isiKlip = (k, ket) => '<span class="stNama">' + esc(k.nama) + '</span>' +
      '<span class="kecil">' + esc(ket) + '</span>' +
      (ST.pilih.some(p => p.id === k.id) ? '<span class="stCek">✓</span>' : '');
    const kepalaGrup = (judul, n, atribut) => '<div class="stGrupKepala"><b>' + esc(judul) + ' <span class="kecil">' + n + ' klip</span></b>' +
      '<button type="button" class="stTambahGrup" ' + atribut + ' title="Tambahkan semua klip grup ini ke timeline">+ Semua</button></div>';
    const grupLokal = lokal.length
      ? '<div class="stGrup">' + kepalaGrup('Lokal', lokal.length, 'data-grup-lokal="1"') +
        lokal.map(k => '<button class="' + kelasklip(k) + '" data-lokal="' + esc(k.id) + '">' +
          isiKlip(k, 'Lokal · ' + detik(k.durasi) + ' · ' + ukuranTeks(k.ukuran)) + '</button>').join('') + '</div>'
      : '';
    const per = new Map();
    (ST.cloud || []).forEach(k => { if (!per.has(k.room)) per.set(k.room, []); per.get(k.room).push(k); });
    box.innerHTML = grupLokal + Array.from(per).map(([room, list]) =>
      '<div class="stGrup">' + kepalaGrup(room === 'STOK' ? 'Stok video' : room, list.length, 'data-grup-room="' + esc(room) + '"') +
      list.map(k => '<button class="' + kelasklip(k) + '" data-id="' + esc(k.id) + '" title="' + esc(tglJam(k.ts)) + '">' +
          isiKlip(k, k.petugas + ' · ' + detik(k.durasi) + ' · ' + ukuranTeks(k.ukuran)) + '</button>').join('') + '</div>').join('');
    box.querySelectorAll('.stKlip[data-id]').forEach(b => b.onclick = () => {
      const k = ST.cloud.find(x => x.id === b.dataset.id);
      if (k) pratinjauMedia(k);
    });
    box.querySelectorAll('.stKlip[data-lokal]').forEach(b => b.onclick = () => {
      const k = (ST.lokal || []).find(x => x.id === b.dataset.lokal);
      if (k) pratinjauMedia(k);
    });
    box.querySelectorAll('.stTambahGrup[data-grup-room]').forEach(b => b.onclick = ev => {
      ev.preventDefault(); ev.stopPropagation();
      const room = b.dataset.grupRoom;
      tambahBanyak(urutWaktu((ST.cloud || []).filter(k => k.room === room)), room);
    });
    box.querySelectorAll('.stTambahGrup[data-grup-lokal]').forEach(b => b.onclick = ev => {
      ev.preventDefault(); ev.stopPropagation();
      tambahBanyak(urutWaktu(ST.lokal || []), 'lokal');
    });
  }

  /* ---------------- berkas lokal ---------------- */
  function tambahLokal(files) {
    const baru = [];
    Array.from(files || []).forEach(f => {
      const k = {
        id: 'l:' + f.name + ':' + f.size + ':' + (f.lastModified || 0),
        room: 'LOKAL', petugas: 'Lokal', nama: f.name, file: f, sumber: 'lokal',
        ukuran: f.size, durasi: 0, ts: f.lastModified || Date.now(),
        ket: bacaKetLokal()[f.name + ':' + f.size] || ketDariNama(f.name)
      };
      Object.assign(k, BARU);
      const ada = ST.lokal.find(x => x.id === k.id);
      if (ada) { baru.push(ada); return; }
      ST.lokal.push(k);
      baru.push(k);
    });
    renderDaftar();
    if (baru[0]) pratinjauMedia(baru[0]);
    // Baca durasi semua berkas lokal supaya label pratinjau dan timeline langsung benar.
    Promise.all(baru.map(k => pastikanDurasi(k))).then(() => { renderDaftar(); renderPlaylist(); }).catch(() => {});
  }

  /* ---------------- pratinjau media sebelum masuk timeline ---------------- */
  async function pratinjauMedia(k) {
    if (!k) return;
    jedaSequence();
    ST.pratinjau = k;
    renderDaftar();
    status('Memuat pratinjau ' + k.nama + '…');
    try {
      const url = await siapkanUrl(k);
      const v = $('stVideo');
      if (v.dataset.klip !== k.id) {
        v.dataset.klip = k.id;
        v.src = url;
        await new Promise(res => {
          const selesai = () => { v.removeEventListener('loadedmetadata', selesai); res(); };
          v.addEventListener('loadedmetadata', selesai);
          setTimeout(res, 5000);
        });
      }
      if (!(Number(k.durasi) > 0) && isFinite(v.duration) && v.duration > 0) k.durasi = v.duration;
      try { v.currentTime = 0; } catch (_) {}
      tampilTeksPratinjau(null);
      await v.play().catch(() => {});
      buatThumb(k).then(() => { if (ST.pratinjau === k) renderDaftar(); });
      if (!$('gvGen') || $('gvGen').hidden) status('Pratinjau ' + k.nama + ' · ' + detik(k.durasi) + ' — tekan Tambah ke timeline untuk memakai klip ini.');
    } catch (e) {
      status('Pratinjau gagal: ' + (e.message || e), true);
    }
    renderDaftar();
  }

  async function tambahKeTimeline() {
    const k = ST.pratinjau;
    if (!k) { status('Pilih media dulu di daftar kiri.', true); return; }
    if (ST.pilih.some(p => p.id === k.id)) { status('Klip ini sudah ada di urutan.'); return; }
    if (!(Number(k.durasi) > 0)) await pastikanDurasi(k);
    // Salin tanpa buffer isi: ffmpeg memindahkan buffer saat render, jadi tiap render
    // memakai salinan baru (lihat bytesKlip). URL pratinjau dipakai ulang agar hemat unduhan.
    const klip = Object.assign({}, k, BARU, { trimAkhir: k.durasi || 0, isi: null });
    ST.pilih.push(klip);
    ST.terpilih = klip;
    ST.idx = ST.pilih.length - 1;
    ST.pos = posisiMulai(ST.idx);
    renderPlaylist(); renderDaftar(); perbaruiWaktu();
    status('Ditambahkan ke timeline: ' + k.nama + ' (' + ST.pilih.length + ' klip).');
  }

  /* ---------------- tambah massal & urutan otomatis ---------------- */
  const MAKS_KLIP = 30;
  function urutWaktu(list) {
    return (list || []).slice().sort((a, b) =>
      ((Number(a.ts) || 0) - (Number(b.ts) || 0)) || String(a.nama || '').localeCompare(String(b.nama || '')));
  }

  // Menambahkan banyak klip sekali jalan: lewati yang sudah ada, hormati batas render.
  async function tambahBanyak(list, label) {
    const sumber = (list || []).filter(k => k && k.id);
    if (!sumber.length) { status('Belum ada klip' + (label ? ' di ' + label : '') + '.', true); return; }
    const sisa = MAKS_KLIP - ST.pilih.length;
    if (sisa <= 0) { status('Timeline sudah penuh (' + MAKS_KLIP + ' klip). Keluarkan beberapa klip dulu.', true); return; }
    const antre = sumber.filter(k => !ST.pilih.some(p => p.id === k.id)).slice(0, sisa);
    if (!antre.length) { status('Semua klip' + (label ? ' ' + label : '') + ' sudah ada di timeline.'); return; }
    status('Menambahkan ' + antre.length + ' klip' + (label ? ' dari ' + label : '') + '…');
    const awal = ST.pilih.length;
    for (const k of antre) {
      if (!(Number(k.durasi) > 0)) await pastikanDurasi(k);
      // Salinan baru tanpa buffer isi, sama seperti tambahKeTimeline().
      ST.pilih.push(Object.assign({}, k, BARU, { trimAkhir: k.durasi || 0, isi: null }));
    }
    ST.terpilih = ST.pilih[awal] || ST.pilih[0];
    ST.idx = idxTerpilih();
    ST.pos = ST.idx >= 0 ? posisiMulai(ST.idx) : 0;
    renderPlaylist(); renderDaftar(); perbaruiWaktu();
    const sisaKlip = sumber.filter(k => !ST.pilih.some(p => p.id === k.id)).length;
    status(antre.length + ' klip ditambahkan' + (label ? ' dari ' + label : '') + ' — timeline ' + ST.pilih.length +
      ' klip · ' + detik(totalDurasi()) + '.' +
      (sisaKlip ? ' ' + sisaKlip + ' klip belum masuk karena batas ' + MAKS_KLIP + ' klip per render.' : ''));
  }

  // Isi timeline pertama kali: seluruh klip cloud, dikelompokkan per room lalu urut waktu.
  async function isiOtomatis() {
    if (ST.autoIsi || ST.pilih.length) return;
    ST.autoIsi = true;
    const rooms = Array.from(new Set((ST.cloud || []).filter(k => k.sumber !== 'stok').map(k => k.room))).sort((a, b) => String(a).localeCompare(String(b)));
    if (!rooms.length) return;
    const urut = [];
    rooms.forEach(r => urutWaktu((ST.cloud || []).filter(k => k.room === r)).forEach(k => urut.push(k)));
    await tambahBanyak(urut, 'semua room');
  }

  // Mengurutkan ulang timeline yang sudah ada tanpa mengubah potongan/teks klip.
  function urutkanTimeline(mode) {
    if (!ST.pilih.length) return;
    const kunci = k => ({ ts: Number(k.ts) || 0, room: String(k.room || ''), nama: String(k.nama || '') });
    ST.pilih.sort((a, b) => {
      const A = kunci(a), B = kunci(b);
      if (mode === 'baru') return B.ts - A.ts || A.nama.localeCompare(B.nama);
      if (mode === 'lama') return A.ts - B.ts || A.nama.localeCompare(B.nama);
      if (mode === 'nama') return A.nama.localeCompare(B.nama) || A.ts - B.ts;
      return A.room.localeCompare(B.room) || A.ts - B.ts || A.nama.localeCompare(B.nama);
    });
    ST.idx = idxTerpilih();
    ST.pos = ST.idx >= 0 ? posisiMulai(ST.idx) : 0;
    renderPlaylist(); perbaruiWaktu();
    status('Timeline diurutkan ulang (' + ST.pilih.length + ' klip).');
  }

  /* ---------------- urutan & pratinjau ---------------- */
  const PX_DETIK = 72;
  function durasiKlip(k) { return Math.max(0, (Number(k.trimAkhir) || Number(k.durasi) || 0) - (Number(k.trimAwal) || 0)); }
  function totalDurasi() { return ST.pilih.reduce((a, k) => a + durasiKlip(k), 0); }
  function lebarKlip(d) { return Math.max(72, Math.min(380, Math.round((Number(d) || 1) * PX_DETIK))); }
  function posisiMulai(i) { let a = 0; for (let j = 0; j < i; j++) a += durasiKlip(ST.pilih[j]); return a; }
  function idxTerpilih() { return ST.pilih.indexOf(ST.terpilih); }
  function klipPada(t) {
    let a = 0;
    for (let i = 0; i < ST.pilih.length; i++) {
      const k = ST.pilih[i], d = durasiKlip(k);
      if (t < a + d - 1e-6 || i === ST.pilih.length - 1) {
        return { i, k, mulai: a, dur: d, lokal: (Number(k.trimAwal) || 0) + Math.max(0, Math.min(d, t - a)) };
      }
      a += d;
    }
    return null;
  }
  function perbaruiWaktu() {
    const total = totalDurasi();
    const r = $('stSeqRange');
    if (!r) return;
    r.max = total.toFixed(2);
    r.value = Math.min(total, Math.max(0, ST.pos)).toFixed(2);
    $('stSeqWaktu').textContent = detik(ST.pos) + ' / ' + detik(total);
    perbaruiPlayhead();
  }
  // Garis pemutar di timeline mengikuti posisi waktu pada lebar klip yang tampil.
  function perbaruiPlayhead() {
    const ph = $('stPlayhead'); if (!ph) return;
    const tl = $('stTimeline'), area = $('stTrackArea');
    const pos = Math.max(0, Number(ST.pos) || 0);
    let x = 4, acc = 0;
    for (let i = 0; i < ST.pilih.length; i++) {
      const d = durasiKlip(ST.pilih[i]), w = lebarKlip(d);
      if (pos <= acc + d + 1e-6 || i === ST.pilih.length - 1) {
        x += Math.max(0, Math.min(w, (pos - acc) * (w / (d || 1))));
        break;
      }
      acc += d;
      x += w + 5;
    }
    if (tl) x -= (tl.scrollLeft || 0);
    if (area) x = Math.max(0, Math.min((area.clientWidth || 0) - 2, x));
    ph.style.transform = 'translateX(' + x + 'px)';
  }
  function renderPlaylist() {
    const box = $('stTimeline'); if (!box) return;
    if (!ST.pilih.length) {
      box.innerHTML = '<p class="kecil" style="margin:0">Urutan masih kosong. Pilih media di kiri untuk pratinjau, lalu tekan Tambah ke timeline.</p>';
      $('stTotal').textContent = '0 klip';
      perbaruiWaktu();
      return;
    }
    box.innerHTML = ST.pilih.map((k, i) => {
      const d = durasiKlip(k) || Number(k.durasi) || 0;
      return '<div class="stKlipTL' + (k === ST.terpilih ? ' pilih' : '') + (ST.putar && ST.idx === i ? ' aktif' : '') + '" data-i="' + i + '" draggable="true" style="width:' + lebarKlip(d) + 'px" title="' + esc(k.nama) + (k.narasi ? ' — ' + esc(k.narasi) : '') + '">' +
        (k.thumb ? '<img src="' + esc(k.thumb) + '" alt="" draggable="false">' : '<div class="stTanpaThumb">Klip</div>') +
        '<span class="stDur">' + detik(d) + '</span>' +
        '<span class="stHandle kiri" data-h="awal" title="Tarik untuk memotong awal"></span>' +
        '<span class="stHandle kanan" data-h="akhir" title="Tarik untuk memotong akhir"></span>' +
        '<span class="stInfoTL"><b>' + (i + 1) + '. ' + esc(k.nama) + '</b><span>' + esc(k.teks ? k.teks.slice(0, 24) : (k.room || 'LOKAL')) + '</span></span>' +
        '<span class="stAksiTL">' +
          '<button data-a="kiri" title="Geser ke kiri"' + (i === 0 ? ' disabled' : '') + '>←</button>' +
          '<button data-a="kanan" title="Geser ke kanan"' + (i === ST.pilih.length - 1 ? ' disabled' : '') + '>→</button>' +
          '<button data-a="buang" title="Keluarkan">✕</button></span></div>';
    }).join('');
    const total = totalDurasi();
    $('stTotal').textContent = ST.pilih.length + ' klip · ' + detik(total) + ' · ' + ukuranTeks(ST.pilih.reduce((a, k) => a + (k.ukuran || 0), 0));
    perbaruiWaktu();
  }
  function gantiUrutan(from, to) {
    if (from == null || to == null || from === to || from < 0 || to < 0 || from >= ST.pilih.length || to >= ST.pilih.length) return;
    const [x] = ST.pilih.splice(from, 1);
    ST.pilih.splice(to, 0, x);
    ST.terpilih = x;
    ST.idx = ST.pilih.indexOf(x);
    ST.pos = posisiMulai(ST.idx);
    renderPlaylist(); renderDaftar(); sinkronForm();
  }
  function pilihKlip(i) {
    const k = ST.pilih[i]; if (!k) return;
    jedaSequence();
    ST.terpilih = k; ST.idx = i;
    ST.pos = posisiMulai(i);
    sinkronForm(); renderPlaylist(); renderDaftar(); perbaruiWaktu();
    tampilkanKlip({ i, k, mulai: ST.pos, dur: durasiKlip(k), lokal: Number(k.trimAwal) || 0 }, true);
  }
  function pecahDiPosisi() {
    if (!ST.pilih.length) { status('Tambahkan klip dulu.', true); return; }
    let p = ST.putar ? klipPada(ST.pos) : null;
    if (!p && ST.terpilih) p = { i: idxTerpilih(), k: ST.terpilih, lokal: $('stVideo').currentTime || 0 };
    if (!p || p.i < 0) { status('Pilih klip yang ingin dipecah.', true); return; }
    const k = p.k, a = Number(k.trimAwal) || 0, b = Number(k.trimAkhir) || Number(k.durasi) || 0, lokal = Number(p.lokal) || 0;
    if (lokal - a < 0.3 || b - lokal < 0.3) { status('Posisi pemutar terlalu dekat ujung klip (minimal 0,3 detik).', true); return; }
    const baru = Object.assign({}, k, { id: k.id + '-p' + Date.now(), trimAwal: lokal, trimAkhir: b, teks: '', thumb: k.thumb });
    k.trimAkhir = lokal;
    ST.pilih.splice(p.i + 1, 0, baru);
    jedaSequence();
    ST.terpilih = k; ST.idx = p.i; ST.pos = posisiMulai(p.i);
    renderPlaylist(); renderDaftar(); sinkronForm(); perbaruiWaktu();
    status('Klip dipecah di ' + detik(lokal) + '.');
  }
  async function putarJeda() {
    if (ST.putar) { jedaSequence(); return; }
    if (ST.renderJalan) return;
    if (!ST.pilih.length) { status('Tambahkan klip dulu.', true); return; }
    status('Menyiapkan klip…');
    for (const k of ST.pilih) await pastikanDurasi(k);
    renderPlaylist();
    let mulai = ST.pos;
    const i = idxTerpilih();
    if (i >= 0) {
      const v = $('stVideo'), lokal = Number(v.currentTime) || 0;
      if (v.dataset.klip === ST.terpilih.id && lokal > 0) {
        mulai = posisiMulai(i) + Math.max(0, lokal - (Number(ST.terpilih.trimAwal) || 0));
      }
    }
    mainkanDari(mulai >= totalDurasi() - 0.05 ? 0 : mulai);
  }
  function buangTerpilih() {
    const i = idxTerpilih();
    if (i < 0) { status('Pilih klip yang ingin dikeluarkan.', true); return; }
    jedaSequence();
    const [x] = ST.pilih.splice(i, 1);
    ST.terpilih = ST.pilih[Math.min(i, ST.pilih.length - 1)] || null;
    ST.idx = ST.terpilih ? idxTerpilih() : -1;
    ST.pos = ST.terpilih ? posisiMulai(ST.idx) : 0;
    renderPlaylist(); renderDaftar(); sinkronForm(); perbaruiWaktu();
    if (ST.terpilih) {
      const p = klipPada(ST.pos);
      if (p) tampilkanKlip(p, false);
    } else {
      $('stTotal').textContent = '0 klip';
      $('stVideo').removeAttribute('src');
      $('stVideo').removeAttribute('data-klip');
      tampilTeksPratinjau(null);
    }
    status('Klip dikeluarkan: ' + x.nama);
  }
  function langkahFrame(arah) {
    if (!ST.pilih.length) return;
    jedaSequence();
    let t = ST.pos;
    const i = idxTerpilih();
    if (i >= 0) {
      const v = $('stVideo'), lokal = Number(v.currentTime) || 0;
      if (v.dataset.klip === ST.terpilih.id && lokal > 0) {
        t = posisiMulai(i) + Math.max(0, lokal - (Number(ST.terpilih.trimAwal) || 0));
      }
    }
    t = Math.max(0, Math.min(totalDurasi(), t + arah / 30));
    ST.pos = t;
    perbaruiWaktu();
    const p = klipPada(t);
    if (p) tampilkanKlip(p, false);
  }

  let seqToken = 0;
  function jedaSequence() {
    const v = $('stVideo');
    const sedang = ST.putar;
    ST.putar = false;
    seqToken++;   // batalkan pemuatan klip yang masih berjalan
    if (v) v.pause();
    if (sedang) { $('stPutar').textContent = '▶'; renderPlaylist(); }
  }
  async function siapkanUrl(k) {
    if (k.url) return k.url;
    const bytes = await bytesKlip(k);
    k.url = URL.createObjectURL(new Blob([bytes], { type: /\.webm$/i.test(k.nama) ? 'video/webm' : 'video/mp4' }));
    return k.url;
  }
  async function buatThumb(k) {
    if (!k || k.thumb || k.thumbJalan) return;
    k.thumbJalan = true;
    try {
      await siapkanUrl(k);
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = k.url;
      await new Promise(res => { v.onloadeddata = res; v.onerror = res; setTimeout(res, 4000); });
      const target = Math.max(0, Math.min((Number(k.trimAwal) || 0) + 0.12, (v.duration || 1) - 0.1));
      await new Promise(res => { v.onseeked = res; try { v.currentTime = target; } catch (_) { res(); } setTimeout(res, 2500); });
      const c = document.createElement('canvas'); c.width = 160; c.height = 90;
      const g = c.getContext('2d');
      const vw = v.videoWidth || 160, vh = v.videoHeight || 90;
      const skala = Math.max(160 / vw, 90 / vh);
      g.drawImage(v, (160 - vw * skala) / 2, (90 - vh * skala) / 2, vw * skala, vh * skala);
      k.thumb = c.toDataURL('image/jpeg', 0.62);
    } catch (_) { /* thumbnail opsional */ }
    k.thumbJalan = false;
  }
  async function tampilkanKlip(p, autoplay) {
    const token = ++seqToken;
    const k = p.k;
    ST.idx = p.i; ST.terpilih = k;
    sinkronForm();
    try {
      const url = await siapkanUrl(k);
      if (token !== seqToken) return false;
      const v = $('stVideo');
      if (v.dataset.klip !== k.id) {
        v.dataset.klip = k.id;
        v.src = url;
        await new Promise(res => {
          const selesai = () => { v.removeEventListener('loadedmetadata', selesai); res(); };
          v.addEventListener('loadedmetadata', selesai);
          setTimeout(res, 4000);
        });
        if (token !== seqToken) return false;
      }
      if (isFinite(v.duration) && v.duration > 0) {
        if (!k.durasi) k.durasi = v.duration;
        if (!k.trimAkhir || k.trimAkhir > k.durasi) k.trimAkhir = k.durasi;
        sinkronForm(); renderPlaylist(); perbaruiWaktu();
      }
      try { v.currentTime = Math.max(0, Math.min(p.lokal, (v.duration || p.lokal || 0) - 0.03)); } catch (_) {}
      tampilTeksPratinjau(k);
      renderPlaylist();
      buatThumb(k).then(() => { if (ST.terpilih === k) renderPlaylist(); });
      if (autoplay) await v.play().catch(() => {});
      return true;
    } catch (e) {
      status('Klip tidak bisa diputar: ' + (e.message || e), true);
      return false;
    }
  }
  async function mainkanDari(t) {
    const total = totalDurasi();
    if (!total) return;
    if (t >= total - 0.05) t = 0;
    const p = klipPada(t);
    if (!p) return;
    ST.putar = true;
    $('stPutar').textContent = '⏸';
    ST.pos = t;
    perbaruiWaktu();
    const ok = await tampilkanKlip(p, true);
    if (!ok) jedaSequence();
  }

  async function bytesKlip(k) {
    // Salinan baru setiap kali: ffmpeg.wasm memindahkan (detach) buffer ke worker,
    // jadi buffer yang sama tidak bisa dipakai untuk render kedua.
    if (!k.isi) {
      if (k.file) k.isi = await k.file.arrayBuffer();
      else if (k.node) {
        status('Mengunduh ' + k.nama + '…');
        const buf = await k.node.downloadBuffer();
        k.isi = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      } else throw new Error('Berkas ' + k.nama + ' tidak tersedia');
    }
    return new Uint8Array(k.isi.slice(0));
  }

  // Durasi dibaca dari berkas bila belum diketahui (klip lokal / indeks lama tanpa durasi).
  async function pastikanDurasi(k) {
    if (k.durasi) return k.durasi;
    try {
      if (!k.url) {
        const bytes = await bytesKlip(k);
        k.url = URL.createObjectURL(new Blob([bytes], { type: /\.webm$/i.test(k.nama) ? 'video/webm' : 'video/mp4' }));
      }
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.src = k.url;
      await new Promise(res => { v.onloadedmetadata = res; v.onerror = res; setTimeout(res, 5000); });
      k.durasi = isFinite(v.duration) && v.duration > 0 ? v.duration : 10;
    } catch (_) { k.durasi = 10; }
    if (!k.trimAkhir || k.trimAkhir > k.durasi) k.trimAkhir = k.durasi;
    catatDurasiStok(k);
    return k.durasi;
  }

  function tampilTeksPratinjau(k) {
    const t = $('stTeksPratinjau');
    t.textContent = k && k.teks ? k.teks : '';
    t.className = 'stTeksPratinjau ' + ((k && k.posisi) || 'bawah');
    t.style.color = (k && k.warna) || '#ffffff';
    t.style.display = k && k.teks ? 'block' : 'none';
  }

  // Tidak ada lagi formulir properti klip: potongan diatur dengan menarik tepi klip
  // di timeline, teks/narasi datang dari Agen AI atau EDL.
  function sinkronForm() {
    const k = ST.terpilih;
    $('stNamaKlip').textContent = k ? (k.nama + ' · ' + detik(k.durasi)) : 'Belum ada klip terpilih';
    tampilTeksPratinjau(k || null);
  }

  function bacaForm() {
    if (!ST.terpilih) return;
    tampilTeksPratinjau(ST.terpilih);
    renderPlaylist(); renderDaftar();
    const i = idxTerpilih();
    if (i >= 0) ST.pos = posisiMulai(i);
    perbaruiWaktu();
  }

  /* ---------------- ffmpeg.wasm ---------------- */
  // ffmpeg.wasm 0.12 + core single-thread (tanpa SharedArrayBuffer, aman tanpa COOP/COEP).
  // Worker bawaan build UMD berada di chunk CDN terpisah; karena worker lintas-origin
  // ditolak browser, chunk itu diunduh dan dijadikan blob URL lokal saat diperlukan.
  const URL_FF = 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js';
  // classWorkerURL memaksa worker bertipe modul, jadi inti ffmpeg harus versi ESM.
  const URL_CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.js';
  const URL_WASM = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.wasm';
  const URL_WORKER = 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd/814.ffmpeg.js';

  async function siapkanFF() {
    if (ST.ff) return ST.ff;
    if (ST.memuatFF) return ST.memuatFF;
    ST.memuatFF = (async () => {
      progres('Menyiapkan mesin render… (unduhan ±32 MB, sekali saja)');
      if (!window.FFmpegWASM || !window.FFmpegWASM.FFmpeg) await skrip(URL_FF);
      if (!window.FFmpegWASM || !window.FFmpegWASM.FFmpeg) throw new Error('Pustaka ffmpeg.wasm gagal dimuat dari CDN');
      const buat = () => {
        const inst = new window.FFmpegWASM.FFmpeg();
        ST.log = [];
        inst.on('log', ({ message }) => {
          ST.log.push(message);
          if (ST.log.length > 600) ST.log.shift();
          uraiKemajuan(message);
        });
        return inst;
      };
      let ff = buat();
      try {
        const worker = await blobUrl(URL_WORKER, 'text/javascript');
        await ff.load({ coreURL: URL_CORE, wasmURL: URL_WASM, classWorkerURL: worker });
      } catch (e) {
        const m = /Script at '([^']+)'/.exec(String((e && e.message) || e));
        progres('Menyiapkan ulang mesin render…');
        ff = buat();
        const worker = await blobUrl(m ? m[1] : URL_WORKER, 'text/javascript');
        await ff.load({ coreURL: URL_CORE, wasmURL: URL_WASM, classWorkerURL: worker });
      }
      ST.ff = ff;
      progres('');
      return ff;
    })();
    try { return await ST.memuatFF; }
    catch (e) { ST.memuatFF = null; throw e; }
  }

  let targetProgres = 0, capaianProgres = 0;
  function progres(t, galat) {
    const el = $('stProgres'); if (!el) return;
    el.textContent = t || '';
    el.className = 'stProgres' + (galat ? ' galat' : '');
  }
  function uraiKemajuan(m) {
    const c = /time=(\d+):(\d+):(\d+\.?\d*)/.exec(m || '');
    if (!c || !targetProgres) return;
    capaianProgres = (+c[1]) * 3600 + (+c[2]) * 60 + (+c[3]);
    const persen = Math.min(99, Math.round((capaianProgres / targetProgres) * 100));
    progres('Merender… ' + persen + '% (' + detik(capaianProgres) + ' / ' + detik(targetProgres) + ')');
  }

  /* ---------------- perintah filter ---------------- */
  const RASIO = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350] };
  function ukuranRasio() {
    const r = $('stRasio').value || '16:9';
    const [W, H] = RASIO[r] || RASIO['16:9'];
    return { W, H };
  }
  function posisiY(pos, H) {
    if (pos === 'atas') return 'h*0.08';
    if (pos === 'tengah') return '(h-text_h)/2';
    return 'h-text_h-h*0.08';
  }
  function warnaFF(hex) { return '0x' + String(hex || '#ffffff').replace('#', '').toUpperCase(); }
  function drawtext({ file, fontsize, pos, warna, H, dari, sampai }) {
    return 'drawtext=fontfile=font.ttf:textfile=' + file +
      ':fontcolor=' + warnaFF(warna) + ':fontsize=' + fontsize +
      ':box=1:boxcolor=black@0.45:boxborderw=' + Math.round(fontsize * 0.35) +
      ':line_spacing=' + Math.round(fontsize * 0.18) +
      ':x=(w-text_w)/2:y=' + posisiY(pos, H) +
      ':enable=\'between(t,' + dari.toFixed(3) + ',' + sampai.toFixed(3) + ')\'';
  }

  async function punyaAudio(ff, nama) {
    ST.log = [];
    try { await ff.exec(['-hide_banner', '-i', nama]); } catch (_) { /* keluar bukan nol: wajar */ }
    return ST.log.some(l => /Stream #\d+:\d+.*Audio:/.test(l));
  }

  /* ---------------- render ---------------- */
  async function renderSekali(ff, pakaiMusik) {
    const { W, H } = ukuranRasio();
    const total = totalDurasi();
    const judul = $('stJudul').value.trim();
    const penutup = $('stPenutup').value.trim();
    const nilaiVol = (id, cadangan) => { const v = Number($(id).value); return (isFinite(v) ? v : cadangan) / 100; };
    const volKlip = nilaiVol('stVolKlip', 100);
    const volMusik = nilaiVol('stVol', 35);
    const args = ['-y'];
    const graf = [];
    let inputIdx = 0;

    const font = await fetch('js/Roboto-Regular.ttf');
    if (!font.ok) throw new Error('Font teks tidak ditemukan (js/Roboto-Regular.ttf)');
    await ff.writeFile('font.ttf', new Uint8Array(await font.arrayBuffer()));
    ST.temp.push('font.ttf');

    for (let i = 0; i < ST.pilih.length; i++) {
      const k = ST.pilih[i];
      const D = Math.max(0.3, durasiKlip(k));
      const bytes = await bytesKlip(k);
      const ext = /\.webm$/i.test(k.nama) ? '.webm' : '.mp4';
      const masuk = 'in' + i + ext;
      await ff.writeFile(masuk, bytes);
      ST.temp.push(masuk);
      args.push('-ss', String(Number(k.trimAwal) || 0), '-t', String(D), '-i', masuk);
      const vIdx = inputIdx++;
      let aIdx;
      if (await punyaAudio(ff, masuk)) {
        aIdx = vIdx;              // audio menempel pada berkas yang sama
      } else {
        args.push('-f', 'lavfi', '-t', String(D), '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
        aIdx = inputIdx++;        // input terpisah untuk audio senyap
      }
      let vf = '[' + vIdx + ':v]scale=' + W + ':' + H + ':force_original_aspect_ratio=increase,crop=' + W + ':' + H + ',setsar=1,fps=30,format=yuv420p,setpts=PTS-STARTPTS';
      if (k.teks) {
        const tf = 'teks' + i + '.txt';
        await ff.writeFile(tf, new TextEncoder().encode(k.teks));
        ST.temp.push(tf);
        vf += ',' + drawtext({ file: tf, fontsize: Math.round(W * 0.038), pos: k.posisi, warna: k.warna, H, dari: 0, sampai: D });
      }
      vf += '[v' + i + ']';
      graf.push(vf);
      graf.push('[' + aIdx + ':a]volume=' + volKlip.toFixed(2) + ',aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,atrim=0:' + D + '[a' + i + ']');
    }

    graf.push(ST.pilih.map((_, i) => '[v' + i + '][a' + i + ']').join('') + 'concat=n=' + ST.pilih.length + ':v=1:a=1[gabungv][gabunga]');
    let vout = 'gabungv', aout = 'gabunga';
    if (judul) {
      await ff.writeFile('judul.txt', new TextEncoder().encode(judul));
      ST.temp.push('judul.txt');
      graf.push('[gabungv]' + drawtext({ file: 'judul.txt', fontsize: Math.round(W * 0.05), pos: 'atas', warna: '#ffffff', H, dari: 0, sampai: Math.min(4, Math.max(1.5, total * 0.25)) }) + '[vjudul]');
      vout = 'vjudul';
    }
    if (penutup) {
      await ff.writeFile('penutup.txt', new TextEncoder().encode(penutup));
      ST.temp.push('penutup.txt');
      const mulai = Math.max(0, total - Math.min(4.5, Math.max(2, total * 0.25)));
      graf.push('[' + vout + ']' + drawtext({ file: 'penutup.txt', fontsize: Math.round(W * 0.042), pos: 'bawah', warna: '#ffffff', H, dari: mulai, sampai: total }) + '[vpenutup]');
      vout = 'vpenutup';
    }
    const fa = [];
    if (pakaiMusik && ST.backsound) {
      const ekst = (/\.(\w+)$/.exec(ST.backsound.name) || [, 'mp3'])[1].toLowerCase();
      const mf = 'musik.' + ekst;
      await ff.writeFile(mf, new Uint8Array(await ST.backsound.arrayBuffer()));
      ST.temp.push(mf);
      args.push('-stream_loop', '-1', '-i', mf);
      const mIdx = inputIdx++;
      graf.push('[' + mIdx + ':a]volume=' + volMusik.toFixed(2) + ',afade=t=in:st=0:d=1.2,afade=t=out:st=' + Math.max(0, total - 2).toFixed(2) + ':d=2[musik]');
      fa.push('musik');
    }
    if (ST.voiceover) {
      const ekst = (/\.(\w+)$/.exec(ST.voiceover.name) || [, 'mp3'])[1].toLowerCase();
      const vf = 'voiceover.' + ekst;
      await ff.writeFile(vf, new Uint8Array(await ST.voiceover.arrayBuffer()));
      ST.temp.push(vf);
      args.push('-i', vf);
      const vIdx = inputIdx++;
      const volVo = nilaiVol('stVolVoiceover', 100);
      graf.push('[' + vIdx + ':a]volume=' + volVo.toFixed(2) + ',aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,atrim=0:' + total.toFixed(3) + '[voiceover]');
      fa.push('voiceover');
    }

    if (fa.length) {
      const inputLabels = ['gabunga'].concat(fa).map(x => '[' + x + ']').join('');
      graf.push(inputLabels + 'amix=inputs=' + (fa.length + 1) + ':duration=first:dropout_transition=3[aout]');
      aout = 'aout';
    }

    args.push('-filter_complex', graf.join(';'), '-map', '[' + vout + ']', '-map', '[' + aout + ']',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-t', String(total), 'hasil.mp4');
    ST.temp.push('hasil.mp4');
    const kode = await ff.exec(args);
    if (kode !== 0) {
      console.error('ffmpeg gagal:', ST.log.slice(-12));
      throw new Error('Render gagal (kode ' + kode + '). Coba kurangi jumlah klip atau backsound.');
    }
  }

  async function render() {
    if (ST.renderJalan) return;
    if (!ST.pilih.length) { status('Tambahkan klip dulu sebelum menggabungkan.', true); return; }
    if (ST.pilih.length > 30) { status('Maksimal 30 klip per render. Bagi menjadi beberapa video.', true); return; }
    ST.renderJalan = true;
    $('stRender').disabled = true;
    jedaSequence();
    const c = ctx();
    ST.temp = [];
    let ff = null;
    let hasilNama = '';
    try {
      ff = await siapkanFF();
      for (const k of ST.pilih) await pastikanDurasi(k);
      renderPlaylist();
      targetProgres = totalDurasi();
      capaianProgres = 0;
      progres('Merender ' + ST.pilih.length + ' klip dalam satu proses…');
      const musikAwal = !!ST.backsound;
      try {
        await renderSekali(ff, musikAwal);
      } catch (e) {
        if (musikAwal) {
          progres('Backsound gagal diproses — mencoba tanpa backsound…');
          for (const n of ST.temp) await ff.deleteFile(n).catch(() => {});
          ST.temp = [];
          await renderSekali(ff, false);
        } else throw e;
      }

      const data = await ff.readFile('hasil.mp4');
      const blob = new Blob([data.buffer ? data : new Uint8Array(data)], { type: 'video/mp4' });
      const cap = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const room = (ctx().roomDipilih ? ctx().roomDipilih() : '') || 'UMUM';
      hasilNama = 'GABUNGAN_' + room.replace(/[^\w-]/g, '') + '_' + cap + '.mp4';
      if (ctx().unduh) ctx().unduh(hasilNama, blob, 'video/mp4');
      else {
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = hasilNama; a.click();
      }

      if ($('stSimpanCloud').checked && !ctx().demo) {
        try {
          progres('Menyimpan hasil ke cloud…');
          const roomNode = (ctx().master.children || []).find(n => n.directory && n.name === room);
          let fv = roomNode && (roomNode.children || []).find(n => n.directory && n.name === 'VIDEO');
          if (!fv && roomNode) fv = await ctx().storage.mkdir({ name: 'VIDEO', target: roomNode });
          let fh = fv && (fv.children || []).find(n => n.directory && n.name === 'HASIL');
          if (!fh && fv) fh = await ctx().storage.mkdir({ name: 'HASIL', target: fv });
          if (fh) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const lama = (fh.children || []).find(n => !n.directory && n.name === hasilNama);
            await ctx().unggahNode(fh, hasilNama, bytes);
            if (lama) { try { await lama.delete(true); } catch (_) {} }
          }
        } catch (e) { status('Video jadi, tetapi gagal disimpan ke cloud: ' + (e.message || e), true); }
      }
      progres('Selesai: ' + hasilNama + ' (' + ukuranTeks(blob.size) + ', ' + detik(totalDurasi()) + ')');
      status('Video selesai dibuat: ' + hasilNama);
    } catch (e) {
      console.error('Render video gagal:', e);
      progres('Gagal: ' + (e.message || e), true);
      status('Render video gagal: ' + (e.message || e), true);
    } finally {
      if (ff) for (const n of ST.temp) await ff.deleteFile(n).catch(() => {});
      ST.temp = [];
      ST.renderJalan = false;
      $('stRender').disabled = false;
    }
  }

  /* ---------------- pemasangan kendali ---------------- */
  function pasangTimeline() {
    const box = $('stTimeline'); if (!box) return;
    let baruGeser = 0;
    box.addEventListener('scroll', perbaruiPlayhead);

    box.addEventListener('click', e => {
      const el = e.target.closest('.stKlipTL'); if (!el) return;
      const i = +el.dataset.i; const k = ST.pilih[i]; if (!k) return;
      const b = e.target.closest('button[data-a]');
      if (b) {
        e.preventDefault(); e.stopPropagation();
        if (b.dataset.a === 'buang') {
          const [x] = ST.pilih.splice(i, 1);
          if (ST.terpilih === x) { ST.terpilih = ST.pilih[Math.min(i, ST.pilih.length - 1)] || null; ST.idx = idxTerpilih(); }
          renderPlaylist(); renderDaftar();
          if (ST.terpilih) { sinkronForm(); ST.pos = posisiMulai(idxTerpilih()); perbaruiWaktu(); }
          else { $('stTotal').textContent = '0 klip'; tampilTeksPratinjau(null); }
        } else {
          gantiUrutan(i, b.dataset.a === 'kiri' ? i - 1 : i + 1);
        }
        return;
      }
      if (e.target.closest('.stHandle')) return;
      if (Date.now() - baruGeser < 350) return;
      pilihKlip(i);
    });

    let geser = null;
    box.addEventListener('pointerdown', e => {
      const h = e.target.closest('.stHandle'); if (!h) return;
      const el = h.closest('.stKlipTL'); if (!el) return;
      const i = +el.dataset.i; const k = ST.pilih[i]; if (!k) return;
      e.preventDefault();
      if (ST.putar) { ST.putar = false; $('stPutar').textContent = '▶'; $('stVideo').pause(); }
      ST.terpilih = k; ST.idx = i; sinkronForm();
      box.querySelectorAll('.stKlipTL.pilih').forEach(x => x.classList.remove('pilih'));
      el.classList.add('pilih');
      try { h.setPointerCapture(e.pointerId); } catch (_) {}
      geser = { i, sisi: h.dataset.h, x0: e.clientX, a0: Number(k.trimAwal) || 0, b0: Number(k.trimAkhir) || Number(k.durasi) || 0, el, k };
      ST.pos = posisiMulai(i); perbaruiWaktu();
    });
    box.addEventListener('pointermove', e => {
      if (!geser) return;
      const k = geser.k;
      const dt = (e.clientX - geser.x0) / PX_DETIK;
      if (geser.sisi === 'awal') {
        k.trimAwal = Math.round(Math.max(0, Math.min(geser.b0 - 0.3, geser.a0 + dt)) * 10) / 10;
      } else {
        const maks = Number(k.durasi) || geser.b0;
        k.trimAkhir = Math.round(Math.min(maks, Math.max(geser.a0 + 0.3, geser.b0 + dt)) * 10) / 10;
      }
      const d = durasiKlip(k);
      geser.el.style.width = lebarKlip(d) + 'px';
      const durEl = geser.el.querySelector('.stDur'); if (durEl) durEl.textContent = detik(d);
      ST.pos = posisiMulai(geser.i);
      $('stSeqRange').max = totalDurasi().toFixed(2);
      perbaruiWaktu();
    });
    const akhiriGeser = () => {
      if (!geser) return;
      const k = geser.k;
      geser = null;
      baruGeser = Date.now();
      const a = Math.max(0, Number(k.trimAwal) || 0);
      const b = Math.min(Number(k.durasi) || Number(k.trimAkhir) || 0, Number(k.trimAkhir) || 0);
      k.trimAwal = Math.min(a, Math.max(0, b - 0.3));
      k.trimAkhir = Math.max(k.trimAwal + 0.3, b);
      bacaForm();
    };
    box.addEventListener('pointerup', akhiriGeser);
    box.addEventListener('pointercancel', akhiriGeser);

    box.addEventListener('dragstart', e => {
      const el = e.target.closest('.stKlipTL'); if (!el) return;
      ST.geserIdx = +el.dataset.i;
      try { e.dataTransfer.setData('text/plain', String(ST.geserIdx)); e.dataTransfer.effectAllowed = 'move'; } catch (_) {}
      el.classList.add('geser');
    });
    box.addEventListener('dragover', e => {
      if (ST.geserIdx == null) return;
      const el = e.target.closest('.stKlipTL'); if (!el) return;
      e.preventDefault();
      box.querySelectorAll('.stKlipTL.masuk').forEach(x => x.classList.remove('masuk'));
      el.classList.add('masuk');
    });
    box.addEventListener('drop', e => {
      const el = e.target.closest('.stKlipTL'); if (!el || ST.geserIdx == null) return;
      e.preventDefault();
      const from = ST.geserIdx, to = +el.dataset.i;
      ST.geserIdx = null;
      gantiUrutan(from, to);
    });
    box.addEventListener('dragend', () => {
      ST.geserIdx = null;
      box.querySelectorAll('.geser,.masuk').forEach(x => x.classList.remove('geser', 'masuk'));
    });
  }

  function diKolomTeks(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
    if (el.tagName !== 'INPUT') return false;
    return ['text', 'search', 'email', 'password', 'url', 'tel', 'number', 'date', 'time', 'datetime-local', 'month', 'week'].includes((el.type || 'text').toLowerCase());
  }
  function pasangShortcut() {
    document.addEventListener('keydown', e => {
      if (!$('app') || $('app').hidden || !$('vVideo') || $('vVideo').hidden) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (diKolomTeks(e.target)) return;
      if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); putarJeda(); }
      else if (e.key === 's' || e.key === 'S') { e.preventDefault(); pecahDiPosisi(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); buangTerpilih(); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.target === $('stSeqRange')) e.target.blur();   // cegah slider ikut melangkah 0,05 dtk
        langkahFrame(e.key === 'ArrowLeft' ? -1 : 1);
      }
    });
  }

  // Panel ekspor tampil sebagai dialog supaya kanvas tetap lapang.
  function pasangDialog() {
    const buka = id => { const d = $(id); if (d && !d.open) d.showModal(); };
    const tutup = d => { if (d && d.open) d.close(); };
    const bEkspor = $('stBukaEkspor');
    if (bEkspor) bEkspor.onclick = () => buka('dialogEkspor');
    document.querySelectorAll('#vVideo [data-tutup]').forEach(b => {
      b.onclick = () => tutup(b.closest('dialog'));
    });
    document.querySelectorAll('#vVideo dialog.ccDialog').forEach(d => {
      // Klik latar gelap di luar dialog menutupnya.
      d.addEventListener('click', e => {
        if (e.target !== d) return;
        const r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
      });
    });
  }

  function pasang() {
    $('stFile').onchange = e => {
      const f = Array.from(e.target.files || []);   // salin dulu: mengosongkan input ikut mengosongkan FileList
      e.target.value = '';
      tambahLokal(f);
    };
    $('stMuatUlang').onclick = async () => { ST.muat = false; await muatDaftar(); renderDaftar(); };
    $('stTambahKlip').onclick = tambahKeTimeline;
    $('stAudio').onchange = e => {
      ST.backsound = e.target.files[0] || null;
      $('stNamaAudio').textContent = ST.backsound ? ST.backsound.name + ' · ' + ukuranTeks(ST.backsound.size) : 'Belum ada backsound';
    };
    $('stHapusAudio').onclick = () => { ST.backsound = null; $('stAudio').value = ''; $('stNamaAudio').textContent = 'Belum ada backsound'; };
    $('stVoiceover').onchange = e => {
      ST.voiceover = e.target.files[0] || null;
      $('stNamaVoiceover').textContent = ST.voiceover ? ST.voiceover.name + ' · ' + ukuranTeks(ST.voiceover.size) : 'Belum ada voiceover';
    };
    $('stHapusVoiceover').onclick = () => { ST.voiceover = null; $('stVoiceover').value = ''; $('stNamaVoiceover').textContent = 'Belum ada voiceover'; };
    $('stVolVoiceover').oninput = () => { $('stVolVoiceoverNilai').textContent = $('stVolVoiceover').value + '%'; };
    $('stVolVoiceoverNilai').textContent = $('stVolVoiceover').value + '%';
    $('stBacakan').onclick = () => {
      const teks = ($('stNarasi').value || '').trim();
      if (!teks) { status('Tulis narasi dulu.', true); return; }
      try {
        if (window.speechSynthesis) {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(teks);
          u.lang = 'id-ID';
          u.rate = 1;
          window.speechSynthesis.speak(u);
          status('Membacakan narasi dengan suara browser.');
        } else {
          status('Browser ini tidak mendukung pembacaan suara.', true);
        }
      } catch (e) { status('Gagal membacakan: ' + (e.message || e), true); }
    };
    $('stSalinNarasi').onclick = async () => {
      const teks = ($('stNarasi').value || '').trim();
      if (!teks) { status('Tidak ada teks narasi.', true); return; }
      try {
        await navigator.clipboard.writeText(teks);
        status('Teks narasi disalin.');
      } catch (_) {
        const ta = $('stNarasi'); ta.select(); document.execCommand('copy');
        status('Teks narasi disalin.');
      }
    };
    $('stPutar').onclick = putarJeda;
    $('stSeqRange').oninput = () => {
      jedaSequence();
      ST.pos = Number($('stSeqRange').value) || 0;
      perbaruiWaktu();
      const p = klipPada(ST.pos); if (p) tampilkanKlip(p, false);
    };
    $('stPecah').onclick = pecahDiPosisi;
    $('stRasio').onchange = () => {
      const { W, H } = ukuranRasio();
      $('stPratinjau').style.aspectRatio = W + ' / ' + H;
    };
    $('stVideo').ontimeupdate = () => {
      const v = $('stVideo');
      if (ST.putar) {
        const p = klipPada(ST.pos);
        if (!p) return;
        if (v.currentTime >= (Number(p.k.trimAkhir) || 0) - 0.06) {
          const total = totalDurasi();
          const next = p.mulai + p.dur + 0.001;
          v.pause();
          if (next >= total - 0.05) {
            ST.putar = false; $('stPutar').textContent = '▶';
            ST.pos = total; perbaruiWaktu(); renderPlaylist();
          } else {
            mainkanDari(next);
          }
          return;
        }
        ST.pos = p.mulai + Math.max(0, v.currentTime - (Number(p.k.trimAwal) || 0));
        perbaruiWaktu();
      } else if (ST.terpilih) {
        const k = ST.terpilih;
        if (k.trimAkhir && v.currentTime >= k.trimAkhir) { v.pause(); v.currentTime = k.trimAwal || 0; }
      }
    };
    $('stVideo').onended = () => {
      if (!ST.putar) return;
      const p = klipPada(ST.pos); if (!p) return;
      const next = p.mulai + p.dur + 0.001;
      if (next >= totalDurasi() - 0.05) { ST.putar = false; $('stPutar').textContent = '▶'; perbaruiWaktu(); renderPlaylist(); }
      else mainkanDari(next);
    };
    $('stRender').onclick = render;
    const tambahSemua = $('stTambahSemua');
    if (tambahSemua) tambahSemua.onclick = () => {
      const rooms = Array.from(new Set((ST.cloud || []).filter(k => k.sumber !== 'stok').map(k => k.room))).sort((a, b) => String(a).localeCompare(String(b)));
      const urut = [];
      rooms.forEach(r => urutWaktu((ST.cloud || []).filter(k => k.room === r)).forEach(k => urut.push(k)));
      urutWaktu(ST.lokal || []).forEach(k => urut.push(k));
      tambahBanyak(urut, 'semua room');
    };
    const urutEl = $('stUrutkan');
    if (urutEl) urutEl.onchange = () => urutkanTimeline(urutEl.value);
    $('stVol').oninput = () => { $('stVolNilai').textContent = $('stVol').value + '%'; };
    $('stVolKlip').oninput = () => { $('stVolKlipNilai').textContent = $('stVolKlip').value + '%'; };
    $('stVolNilai').textContent = $('stVol').value + '%';
    $('stVolKlipNilai').textContent = $('stVolKlip').value + '%';
    pasangTimeline();
    pasangShortcut();
    pasangDialog();
  }

  /* ---------------- EDL (Edit Decision List) ---------------- */
  // Kontrak ada di edl-schema.json dan divalidasi edl.js. Fungsi di bawah
  // menjembatani kontrak itu dengan state timeline tanpa mengekspos ST.
  const teksEDL = v => String(v == null ? '' : v).trim();
  const bulatEDL = v => Math.round((Number(v) || 0) * 1000) / 1000;

  function semuaMediaEDL() {
    const peta = new Map();
    (ST.cloud || []).forEach(k => { if (k && k.id) peta.set(k.id, k); });
    (ST.lokal || []).forEach(k => { if (k && k.id && !peta.has(k.id)) peta.set(k.id, k); });
    (ST.pilih || []).forEach(k => { if (k && k.id && !peta.has(k.id)) peta.set(k.id, k); });
    return Array.from(peta.values());
  }

  async function katalogEDL() {
    if (!ST.muat) await muatDaftar();
    const media = semuaMediaEDL();
    return {
      versi: 'dkpoint-katalog/1',
      room: (ctx().roomDipilih ? ctx().roomDipilih() : '') || '',
      jumlah: media.length,
      klip: media.map(k => ({
        id: k.id,
        nama: k.nama || '',
        room: k.room || 'LOKAL',
        petugas: k.petugas || 'Lokal',
        durasi: Number(k.durasi) || 0,
        ukuran: Number(k.ukuran) || 0,
        ts: (k.ts === undefined ? null : k.ts),
        sumber: k.sumber || (k.node ? 'cloud' : 'lokal'),
        ket: k.ket || '',
        kategori: k.sumber === 'stok' ? (k.petugas || '') : ''
      }))
    };
  }

  function edlSekarang() {
    const nilai = id => { const el = $(id); return el ? el.value : ''; };
    return {
      versi: window.EDL.VERSI,
      dibuat: new Date().toISOString(),
      sumber: 'studio-video',
      keluaran: {
        rasio: nilai('stRasio') || '16:9',
        judul: teksEDL(nilai('stJudul')),
        penutup: teksEDL(nilai('stPenutup'))
      },
      urutan: ST.pilih.map((k, i) => ({
        id: 'sc-' + (i + 1),
        klip: {
          id: k.id,
          nama: k.nama || '',
          room: k.room || 'LOKAL',
          petugas: k.petugas || 'Lokal',
          ...(Number(k.durasi) > 0 ? { durasi: bulatEDL(k.durasi) } : {}),
          ts: (k.ts === undefined ? null : k.ts)
        },
        masuk: bulatEDL(k.trimAwal),
        keluar: bulatEDL(Number(k.trimAkhir) || Number(k.durasi) || 0),
        teks: teksEDL(k.teks),
        posisiTeks: k.posisi || 'bawah',
        warnaTeks: k.warna || '#ffffff',
        ...(String(k.narasi || '').trim() ? { narasi: String(k.narasi).trim().slice(0, 500) } : {})
      }))
    };
  }

  async function terapkanEDL(edl) {
    if (ST.renderJalan) {
      return { ok: false, galat: [{ path: '', pesan: 'Tunggu render selesai sebelum menerapkan EDL.' }] };
    }
    if (!window.EDL || typeof window.EDL.validasi !== 'function') {
      return { ok: false, galat: [{ path: '', pesan: 'Validator EDL belum termuat. Muat ulang halaman.' }] };
    }
    const cek = window.EDL.validasi(edl);
    if (!cek.ok) return { ok: false, galat: cek.galat };
    if (!ST.muat) await muatDaftar();

    const media = semuaMediaEDL();
    const hasil = [];
    const galat = [];
    for (let i = 0; i < cek.edl.urutan.length; i++) {
      const adegan = cek.edl.urutan[i];
      let k = media.find(x => x.id === adegan.klip.id);
      if (!k && adegan.klip.nama) {
        const calon = media.filter(x => x.nama === adegan.klip.nama);
        if (calon.length === 1) k = calon[0];
      }
      if (!k) {
        galat.push({ path: 'urutan[' + i + '].klip.id', pesan: 'Media "' + adegan.klip.id + '" tidak ditemukan. Muat ulang daftar atau pakai ID dari katalog.' });
        continue;
      }
      if (!(Number(k.durasi) > 0)) await pastikanDurasi(k);
      const durasi = Number(k.durasi) || 0;
      if (!(durasi > 0)) {
        galat.push({ path: 'urutan[' + i + ']', pesan: 'Durasi media "' + k.nama + '" tidak terbaca.' });
        continue;
      }
      if (adegan.masuk >= durasi - 0.01 || adegan.keluar > durasi + 0.05) {
        galat.push({ path: 'urutan[' + i + ']', pesan: 'Potongan ' + adegan.masuk + '–' + adegan.keluar + ' detik di luar durasi "' + k.nama + '" (' + bulatEDL(durasi) + ' detik).' });
        continue;
      }
      hasil.push(Object.assign({}, k, BARU, {
        trimAwal: adegan.masuk,
        trimAkhir: adegan.keluar,
        teks: adegan.teks || '',
        posisi: adegan.posisiTeks || 'bawah',
        warna: adegan.warnaTeks || '#ffffff',
        narasi: adegan.narasi || '',
        edlId: adegan.id
      }));
    }
    if (galat.length) return { ok: false, galat };
    if (!hasil.length) return { ok: false, galat: [{ path: 'urutan', pesan: 'EDL tidak berisi adegan yang bisa diterapkan.' }] };

    // Baru ubah timeline setelah semua adegan lolos validasi.
    jedaSequence();
    ST.pilih = hasil;
    ST.terpilih = hasil[0];
    ST.idx = 0;
    ST.pos = 0;
    ST.pratinjau = null;
    if ($('stRasio')) $('stRasio').value = cek.edl.keluaran.rasio;
    if ($('stJudul')) $('stJudul').value = cek.edl.keluaran.judul || '';
    if ($('stPenutup')) $('stPenutup').value = cek.edl.keluaran.penutup || '';
    const { W, H } = ukuranRasio();
    $('stPratinjau').style.aspectRatio = W + ' / ' + H;
    renderPlaylist(); renderDaftar(); sinkronForm(); perbaruiWaktu();
    const p = klipPada(0);
    if (p) tampilkanKlip(p, false);
    status('EDL diterapkan: ' + hasil.length + ' adegan · ' + detik(totalDurasi()));
    return {
      ok: true,
      jumlah: hasil.length,
      totalDetik: bulatEDL(totalDurasi()),
      urutan: hasil.map((k, i) => ({ id: cek.edl.urutan[i].id, nama: k.nama, masuk: k.trimAwal, keluar: k.trimAkhir, teks: k.teks }))
    };
  }

  async function skemaEDL() {
    const r = await fetch('edl-schema.json', { cache: 'no-store' });
    if (!r.ok) throw new Error('Skema EDL tidak ditemukan (' + r.status + ').');
    const tipe = r.headers.get('content-type') || '';
    if (!/json/i.test(tipe)) throw new Error('Alamat skema EDL tidak mengembalikan JSON.');
    return r.json();
  }

  /* ---------------- API untuk app.js ---------------- */
  window.StudioVideo = {
    async tampilkan() {
      if (!ST.muat) await muatDaftar();
      renderDaftar(); renderPlaylist(); sinkronForm();
      if (window.GeneratorVideo) window.GeneratorVideo.segarkan();
      const { W, H } = ukuranRasio();
      $('stPratinjau').style.aspectRatio = W + ' / ' + H;
      perbaruiWaktu();
    },
    muatUlang: async () => { ST.muat = false; await muatDaftar(); },
    // dipakai Generator Video
    media: () => semuaMediaEDL(),
    durasi: async id => { const k = semuaMediaEDL().find(x => x.id === id); return k ? pastikanDurasi(k) : 0; },
    url: async id => { const k = semuaMediaEDL().find(x => x.id === id); if (!k) throw new Error('Klip tidak ditemukan'); return siapkanUrl(k); },
    thumb: async id => { const k = semuaMediaEDL().find(x => x.id === id); if (!k) return ''; await buatThumb(k); return k.thumb || ''; },
    simpanKet,
    unggahKeStok,
    adaStokMega: () => !!ST.stokFolder,
    render: () => render(),
    sedangRender: () => ST.renderJalan,
    edl: {
      versi: window.EDL ? window.EDL.VERSI : 'dkpoint-edl/1',
      skema: skemaEDL,
      contoh: () => (window.EDL ? window.EDL.contoh() : null),
      katalog: katalogEDL,
      ambil: edlSekarang,
      validasi: edl => (window.EDL ? window.EDL.validasi(edl) : { ok: false, galat: [{ path: '', pesan: 'Validator EDL belum termuat.' }], edl: null }),
      terapkan: terapkanEDL
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pasang);
  else pasang();
})();
