/* spacedkpoint — kelola tabel, galeri, dan peta DKPoint dari desktop.
 * Login memakai akun MEGA yang sama dengan di HP. Tidak ada server: browser berbicara
 * langsung ke MEGA. Struktur data (dibuat oleh aplikasi HP):
 *   DKPOINT_DOKUMENTASI / <ROOM> / <PETUGAS> / ROOM_USER_NNN_LAT_LON.jpg
 *                                             / _indeks.json   (no, koordinat, catatan, waktu, thumbnail; diperbarui HP & space)
 *   DKPOINT_DOKUMENTASI / _peta / *.kml        (lapisan vektor, ditulis space)
 *                               / raster_*.jpg|png + raster_*.json  (lapisan raster + posisi/bounds, ditulis space)
 * Edit tabel di space MENIMPA berkas foto (EXIF GPS + deskripsi, dan nama berkas) serta _indeks.json.
 */
(function () {
  'use strict';
  // Pembacaan GeoPDF mencoba mengurai bagian PDF yang bukan zlib; galatnya tidak berpengaruh pada hasil.
  window.addEventListener('unhandledrejection', e => { if (/compressed data/i.test(String(e.reason && e.reason.message))) e.preventDefault(); });
  const FOLDER_MASTER = 'DKPOINT_DOKUMENTASI';
  const KUNCI_SESI = 'space_sesi_v1';
  // Di aplikasi desktop (Electron) tombol unduh diganti tombol Perbarui bawaan aplikasi.
  if (/Electron/i.test(navigator.userAgent)) {
    ['btnDesktop', 'linkDesktop'].forEach(id => { const b = document.getElementById(id); if (b) b.hidden = true; });
  }
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const S = {
    storage: null, demo: false, master: null,
    rows: [], folders: new Map(),            // folders: kunci "ROOM/PETUGAS" -> {node, edit:{}}
    f: { room: '', petugas: '', q: '' }, urut: { k: 'ts', turun: true },
    tab: 'tabel', sedangEdit: null, kml: [], raster: [], geser: null, blobFoto: new Map(),
    idxCache: new Map(), lengkap: new Map(), baruKey: new Set(), memuat: false, terakhir: null
  };

  /* ---------------- util ---------------- */
  function status(teks, galat) { const e = $('status'); e.textContent = teks || ''; e.className = 'status' + (galat ? ' galat' : ''); }
  function waktu(ts) { return ts ? new Date(ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '–'; }
  function angka(v) { return v == null || v === '' || !isFinite(v) ? '' : Number(v).toFixed(5); }
  async function pool(daftar, n, fn) {
    const antre = daftar.slice();
    await Promise.all(Array.from({ length: Math.min(n, antre.length) }, async () => { while (antre.length) await fn(antre.shift()); }));
  }
  async function bacaJson(node) { return JSON.parse(new TextDecoder().decode(await node.downloadBuffer())); }
  async function tulisJson(folder, nama, obj) {
    const lama = (folder.children || []).find(x => !x.directory && x.name === nama);
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    const aksi = folder.upload({ name: nama, size: bytes.byteLength }, bytes);
    await new Promise((res, rej) => { aksi.on('error', rej); aksi.complete.then(res).catch(rej); });
    if (lama) { try { await lama.delete(true); } catch (_) {} }
  }
  function pesanMega(err) {
    const m = String((err && err.message) || err || '');
    if (/-9\b|ENOENT|-8\b|EKEY|incorrect|Wrong/i.test(m)) return 'Email atau kata sandi salah.';
    if (/-26|EMFAREQUIRED|2FA|second factor/i.test(m)) return 'Akun ini memakai 2FA. Isi kode 6 digit.';
    if (/-16|EBLOCKED/i.test(m)) return 'Akun diblokir oleh MEGA.';
    if (/-3\b|EAGAIN|-4\b|EOVERQUOTA|timeout/i.test(m)) return 'MEGA sedang sibuk atau pembatasan sementara. Coba lagi sebentar lagi.';
    return 'Gagal terhubung ke MEGA: ' + m;
  }

  /* ---------------- login & sesi ---------------- */
  function simpanSesi(st, ingat) {
    try {
      const j = st.toJSON(); j.options = {};              // jangan simpan email/kata sandi
      (ingat ? localStorage : sessionStorage).setItem(KUNCI_SESI, JSON.stringify(j));
    } catch (_) {}
  }
  function hapusSesi() { try { localStorage.removeItem(KUNCI_SESI); sessionStorage.removeItem(KUNCI_SESI); } catch (_) {} }

  async function pulihkanSesi() {
    let mentah = null;
    try { mentah = sessionStorage.getItem(KUNCI_SESI) || localStorage.getItem(KUNCI_SESI); } catch (_) {}
    if (!mentah) return false;
    try {
      const st = mega.Storage.fromJSON(JSON.parse(mentah));
      await st.reload();
      S.storage = st; return true;
    } catch (e) { hapusSesi(); return false; }
  }

  $('formLogin').addEventListener('submit', async ev => {
    ev.preventDefault();
    const btn = $('btnMasuk'); $('galatLogin').textContent = '';
    btn.disabled = true; btn.textContent = 'Menghubungkan…';
    try {
      const opsi = { email: $('email').value.trim(), password: $('sandi').value, keepalive: false };
      if ($('kode').value.trim()) opsi.secondFactorCode = $('kode').value.trim();
      if (typeof mega === 'undefined' || !mega.Storage) throw new Error('Pustaka MEGA gagal dimuat (js/megajs.umd.js).');
      const st = new mega.Storage(opsi);
      await Promise.race([st.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout: MEGA tidak merespons dalam 45 detik')), 45000))]);
      S.storage = st;
      S.emailLogin = opsi.email;
      simpanSesi(st, $('ingat').checked);
      $('sandi').value = '';
      await bukaApp(opsi.email);
    } catch (e) {
      console.error('Login MEGA gagal:', e);
      const m = pesanMega(e) + (e && e.message ? '  [rincian: ' + String(e.message).slice(0, 160) + ']' : '');
      $('galatLogin').textContent = m;
      if (/2FA/.test(m)) { $('barisKode').hidden = false; $('kode').focus(); }
    } finally { btn.disabled = false; btn.textContent = 'Masuk'; }
  });

  $('btnKeluar').onclick = () => { hapusSesi(); location.reload(); };
  $('btnMuat').onclick = () => muatData(true);
  $('linkDemo').onclick = e => { e.preventDefault(); location.search = '?demo'; };

  async function bukaApp(label) {
    $('login').hidden = true; $('app').hidden = false;
    const namaTampil = S.demo ? 'Mode demo' : (label || (S.storage && S.storage.name) || 'Akun MEGA');
    $('infoAkun').textContent = namaTampil;
    const avatar = document.querySelector('.akun-avatar');
    if (avatar) avatar.textContent = S.demo ? 'DE' : namaTampil.trim().slice(0, 2).toUpperCase();
    await muatData(false);
  }

  /* ---------------- muat data ---------------- */
  function uraiNama(nama) {
    const b = nama.replace(/\.jpe?g$/i, '').split('_'); let lat = null, lon = null, no = null;
    if (b.length >= 5) {
      const la = parseFloat(b[b.length - 2]), lo = parseFloat(b[b.length - 1]);
      if (isFinite(la) && isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180) { lat = la; lon = lo; no = parseInt(b[b.length - 3], 10) || null; }
    } else if (b.length >= 3) no = parseInt(b[b.length - 1], 10) || null;
    return { lat, lon, no };
  }

  async function muatData(paksa, diam) {
    if (S.memuat) return;
    S.memuat = true;
    if (!diam) status('Membaca folder MEGA…');
    try {
      const sebelum = new Set(S.rows.map(r => r.key));
      if (S.demo) { demoData(); }
      else {
        if (paksa) { try { await S.storage.reload(true); } catch (_) { await S.storage.reload(); } }
        S.master = S.storage.find(FOLDER_MASTER);
        if (!S.master) { S.rows = []; status('Folder ' + FOLDER_MASTER + ' belum ada di akun ini. Unggah foto dari HP dulu.'); isiFilter(); render(); return; }
        await bacaFolder();
      }
      let baru = 0;
      if (diam && sebelum.size) S.rows.forEach(r => { if (!sebelum.has(r.key)) { S.baruKey.add(r.key); r.baru = true; baru++; } });
      S.terakhir = Date.now();
      $('terakhir').textContent = 'Diperbarui ' + new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
      isiFilter(); render();
      if (!diam) status(S.rows.length + ' foto dimuat dari ' + new Set(S.rows.map(r => r.petugas)).size + ' petugas.');
      else if (baru) status(baru + ' foto baru dari anggota.');
      if (S.tab === 'peta') pastikanPeta();
    } catch (e) { status('Gagal membaca MEGA: ' + (e.message || e), true); }
    finally { S.memuat = false; }
  }

  // Segarkan otomatis: anggota yang mengunggah muncul di sini tanpa menarik data.
  setInterval(() => { if (!S.demo && S.storage && !document.hidden && !S.sedangEdit && !$('app').hidden) muatData(true, true); }, 90000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !S.demo && S.storage && !S.sedangEdit && S.terakhir && Date.now() - S.terakhir > 45000) muatData(true, true);
  });

  async function bacaFolder() {
    const rows = []; S.folders = new Map();
    const unit = [];
    (S.master.children || []).filter(n => n.directory && !n.name.startsWith('_')).forEach(room => {
      unit.push({ room: room.name, petugas: '', node: room });
      (room.children || []).filter(n => n.directory).forEach(p => unit.push({ room: room.name, petugas: p.name, node: p }));
    });
    await pool(unit, 4, async u => {
      const anak = u.node.children || [];
      const jpg = anak.filter(n => !n.directory && /\.jpe?g$/i.test(n.name));
      if (!jpg.length) return;
      const nodeIdx = anak.find(n => !n.directory && n.name === '_indeks.json');
      let idx = {}; const edit = {}; const kf = u.room + '/' + u.petugas;
      if (nodeIdx) {
        const c = S.idxCache.get(kf);
        if (c && c.id === nodeIdx.nodeId) idx = c.idx;                       // indeks tidak berubah: pakai cache
        else { try { (await bacaJson(nodeIdx)).foto.forEach(x => idx[x.f] = x); S.idxCache.set(kf, { id: nodeIdx.nodeId, idx }); } catch (_) {} }
      }
      S.folders.set(u.room + '/' + u.petugas, { node: u.node, edit });
      jpg.forEach(n => {
        const i = idx[n.name], p = uraiNama(n.name), e = edit[n.name] || {};
        const asli = { no: i ? i.no : p.no, lat: i ? i.lat : p.lat, lon: i ? i.lon : p.lon, catatan: i ? i.c : '' };
        rows.push({
          key: u.room + '/' + u.petugas + '/' + n.name, f: n.name, room: u.room,
          petugas: u.petugas || (i && i.nm) || '(tanpa folder)', folder: u.room + '/' + u.petugas,
          no: e.no != null ? e.no : asli.no, lat: e.lat !== undefined ? e.lat : asli.lat,
          lon: e.lon !== undefined ? e.lon : asli.lon, catatan: e.c !== undefined ? e.c : asli.catatan,
          ts: (i && i.ts) || (n.timestamp ? n.timestamp * 1000 : 0), th: i ? i.th : '', node: n,
          diedit: Object.keys(e).length > 0, asli
        });
        const row = rows[rows.length - 1];
        const L = S.lengkap.get(row.key); if (L && !row.th) Object.assign(row, L);   // hasil pelengkapan yang belum tertulis ke indeks
        if (S.baruKey.has(row.key)) row.baru = true;
      });
    });
    S.rows = rows;
  }

  /* ---------------- pelengkapan foto tanpa indeks (APK lama) ---------------- */
  // Membaca teks EXIF (ImageDescription, DateTime) dari JPEG.
  function bacaExifTeks(u8) {
    const hasil = {};
    try {
      if (u8[0] !== 0xFF || u8[1] !== 0xD8) return hasil;
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); let pos = 2;
      while (pos + 4 < u8.length && u8[pos] === 0xFF) {
        const mk = u8[pos + 1], len = dv.getUint16(pos + 2);
        if (mk === 0xDA) break;
        if (mk === 0xE1 && u8[pos + 4] === 0x45 && u8[pos + 5] === 0x78) {
          const t = pos + 10, le = u8[t] === 0x49, ifd = dv.getUint32(t + 4, le), n = dv.getUint16(t + ifd, le);
          for (let i = 0; i < n; i++) {
            const e = t + ifd + 2 + i * 12, tag = dv.getUint16(e, le), tipe = dv.getUint16(e + 2, le), cnt = dv.getUint32(e + 4, le);
            if (tipe !== 2 || (tag !== 0x010E && tag !== 0x0132)) continue;
            const off = cnt <= 4 ? e + 8 : t + dv.getUint32(e + 8, le);
            const teks = new TextDecoder('utf-8').decode(u8.subarray(off, off + Math.max(0, cnt - 1)));
            if (tag === 0x010E) hasil.desc = teks; else hasil.dt = teks;
          }
          break;
        }
        pos += 2 + len;
      }
    } catch (_) {}
    return hasil;
  }
  function tsDariExif(dt) {
    const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(dt || ''); if (!m) return 0;
    const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+07:00`); return isFinite(t) ? t : 0;   // jam perangkat (WIB)
  }
  async function bikinThumb(u8) {
    const bmp = await createImageBitmap(new Blob([u8], { type: 'image/jpeg' }));
    const k = Math.min(1, 240 / Math.max(bmp.width, bmp.height)); const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
    return c.toDataURL('image/jpeg', 0.6);
  }

  const antreLengkap = []; let lengkapJalan = 0; const sedangLengkap = new Set(); const tertundaIndeks = new Map(); let timerIndeks = null, timerRender = null;
  function antreLengkapi(r) {
    if (S.demo || !r.node || r.th || sedangLengkap.has(r.key)) return;
    sedangLengkap.add(r.key); antreLengkap.push(r); jalankanLengkap();
  }
  async function jalankanLengkap() {
    while (lengkapJalan < 3 && antreLengkap.length) {
      const r = antreLengkap.shift(); lengkapJalan++;
      (async () => {
        try {
          const u8 = new Uint8Array(await r.node.downloadBuffer());
          const ex = bacaExifTeks(u8), th = await bikinThumb(u8);
          const desc = ex.desc && ex.desc !== 'Dokumentasi dkpoint' ? ex.desc : '';
          const upd = { th }; if (!r.catatan && desc) upd.catatan = desc; const t = tsDariExif(ex.dt); if (t) upd.ts = t;
          Object.assign(r, upd); S.lengkap.set(r.key, upd);
          const kf = r.folder; if (!tertundaIndeks.has(kf)) tertundaIndeks.set(kf, []);
          tertundaIndeks.get(kf).push({ f: r.f, no: r.no, lat: r.lat, lon: r.lon, ts: r.ts, c: r.catatan || '', nm: r.petugas, th });
          clearTimeout(timerIndeks); timerIndeks = setTimeout(tulisIndeksLengkap, 8000);
          clearTimeout(timerRender); timerRender = setTimeout(() => { if (!S.sedangEdit && (S.tab === 'tabel' || S.tab === 'galeri')) render(); }, 500);
        } catch (_) { /* dicoba lagi pada pemuatan berikutnya */ }
        finally { lengkapJalan--; sedangLengkap.delete(r.key); jalankanLengkap(); }
      })();
    }
  }
  // Simpan hasil pelengkapan ke _indeks.json supaya perangkat lain (dan HP) tidak mengulang unduhan.
  async function tulisIndeksLengkap() {
    for (const [kf, entri] of Array.from(tertundaIndeks)) {
      tertundaIndeks.delete(kf);
      try {
        const fol = S.folders.get(kf); if (!fol) continue;
        const nodeIdx = (fol.node.children || []).find(n => !n.directory && n.name === '_indeks.json');
        let daftar = []; if (nodeIdx) daftar = (await bacaJson(nodeIdx)).foto || [];
        const ada = new Set(daftar.map(x => x.f));
        entri.forEach(e => { if (!ada.has(e.f)) daftar.push(e); });          // tidak menimpa entri milik HP
        await tulisJson(fol.node, '_indeks.json', { v: 1, foto: daftar });
        S.idxCache.delete(kf);
      } catch (e) { console.warn('Indeks hasil pelengkapan gagal ditulis:', e); }
    }
  }
  const pengamat = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(en => {
    if (!en.isIntersecting) return; pengamat.unobserve(en.target);
    const r = S.rows.find(x => x.key === en.target.dataset.lazy); if (r) antreLengkapi(r);
  }), { rootMargin: '200px' }) : null;
  function amatiLazy() { if (pengamat) document.querySelectorAll('[data-lazy]').forEach(el => pengamat.observe(el)); }

  /* ---------------- filter, urut, tampilan ---------------- */
  function isiFilter() {
    // Sertakan folder room dari MEGA meski belum ada foto di dalamnya.
    const dariCloud = !S.demo && S.master
      ? (S.master.children || []).filter(n => n.directory && n.name && !n.name.startsWith('_')).map(n => n.name)
      : [];
    const rooms = [...new Set(dariCloud.concat(S.rows.map(r => r.room)))].sort();
    const pil = $('fRoom'); const v = S.f.room;
    pil.innerHTML = '<option value="">Semua room</option>' + rooms.map(r => `<option ${r === v ? 'selected' : ''}>${esc(r)}</option>`).join('');
    isiPetugas();
  }
  function isiPetugas() {
    const daftar = [...new Set(S.rows.filter(r => !S.f.room || r.room === S.f.room).map(r => r.petugas))].sort();
    const v = S.f.petugas;
    $('fPetugas').innerHTML = '<option value="">Semua petugas</option>' + daftar.map(p => `<option ${p === v ? 'selected' : ''}>${esc(p)}</option>`).join('');
  }
  $('fRoom').onchange = e => {
    S.f.room = e.target.value; S.f.petugas = ''; isiPetugas(); render();
    if (typeof petaSiap !== 'undefined' && petaSiap && S.tab === 'peta') muatUlangLapisanPeta();
    if (S.tab === 'ceklist') muatCeklistSpace();
    if (S.tab === 'titik' && window.TitikRencanaAdmin) window.TitikRencanaAdmin.muat();
  };
  $('fPetugas').onchange = e => { S.f.petugas = e.target.value; render(); };
  $('fCari').oninput = e => { S.f.q = e.target.value.trim().toLowerCase(); render(); };

  function tersaring() {
    const { room, petugas, q } = S.f; const { k, turun } = S.urut;
    const out = S.rows.filter(r => (!room || r.room === room) && (!petugas || r.petugas === petugas) &&
      (!q || [r.catatan, r.petugas, r.room, r.no, r.f].join(' ').toLowerCase().includes(q)));
    out.sort((a, b) => {
      const x = a[k], y = b[k]; const sx = x == null ? '' : x, sy = y == null ? '' : y;
      const c = typeof sx === 'number' && typeof sy === 'number' ? sx - sy : String(sx).localeCompare(String(sy), 'id', { numeric: true });
      return turun ? -c : c;
    });
    return out;
  }

  document.querySelectorAll('#tab button').forEach(b => b.onclick = () => {
    if (S.tab !== b.dataset.v) status('');
    S.tab = b.dataset.v;
    document.querySelectorAll('#tab button').forEach(x => x.classList.toggle('pilih', x === b));
    ['tabel', 'galeri', 'peta', 'ceklist', 'video', 'titik'].forEach(v => $('v' + v[0].toUpperCase() + v.slice(1)).hidden = v !== S.tab);
    document.body.classList.toggle('mode-studio', S.tab === 'video');
    if (S.tab === 'ceklist') muatCeklistSpace();
    else if (S.tab === 'titik') { if (window.TitikRencanaAdmin) window.TitikRencanaAdmin.muat(); }
    else { render(); if (S.tab === 'peta' && typeof petaSiap !== 'undefined' && petaSiap) muatUlangLapisanPeta(); }
  });

  function render() {
    if (S.tab === 'tabel') renderTabel();
    else if (S.tab === 'galeri') renderGaleri();
    else if (S.tab === 'video') { if (window.StudioVideo) window.StudioVideo.tampilkan(); }
    else pastikanPeta();
  }

  /* ---------------- tabel ---------------- */
  function renderTabel() {
    const data = tersaring();
    $('jumlah').textContent = data.length + ' dari ' + S.rows.length + ' foto';
    document.querySelectorAll('#tabel th').forEach(th => {
      th.classList.toggle('urut', th.dataset.k === S.urut.k);
      th.classList.toggle('turun', th.dataset.k === S.urut.k && S.urut.turun);
    });
    $('tabel').querySelector('tbody').innerHTML = data.slice(0, 1500).map(r => {
      if (S.sedangEdit === r.key) {
        return `<tr class="diedit-baris" data-key="${esc(r.key)}">
          <td><input data-f="no" value="${esc(r.no == null ? '' : r.no)}" size="4"></td>
          <td>${esc(r.room)}</td><td>${esc(r.petugas)}</td>
          <td><input data-f="lat" value="${esc(r.lat == null ? '' : r.lat)}"></td>
          <td><input data-f="lon" value="${esc(r.lon == null ? '' : r.lon)}"></td>
          <td>${esc(waktu(r.ts))}</td>
          <td class="catatan"><input data-f="catatan" maxlength="250" value="${esc(r.catatan)}"></td>
          <td>${r.th ? `<img class="th" src="${r.th}" alt="">` : ''}</td>
          <td><button data-aksi="simpan" class="utama">Simpan</button> <button data-aksi="batal">Batal</button></td></tr>`;
      }
      const d = r.diedit ? ' class="diedit"' : '';
      return `<tr data-key="${esc(r.key)}"><td${d}>${r.baru ? '<span class="lencana">baru</span> ' : ''}${esc(r.no == null ? '' : r.no)}</td><td>${esc(r.room)}</td><td>${esc(r.petugas)}</td>
        <td>${angka(r.lat)}</td><td>${angka(r.lon)}</td><td>${esc(waktu(r.ts))}</td>
        <td class="catatan">${esc(r.catatan)}</td>
        <td>${r.th ? `<img class="th" data-aksi="foto" src="${r.th}" alt="">` : `<button data-aksi="foto" data-lazy="${esc(r.key)}">Lihat</button>`}</td>
        <td><button data-aksi="edit">Edit</button></td></tr>`;
    }).join('') || '<tr><td colspan="9" class="kecil">Belum ada data.</td></tr>';
    if (data.length > 1500) status('Menampilkan 1500 baris pertama; persempit dengan filter.');
    amatiLazy();
  }
  $('tabel').querySelector('thead').onclick = e => {
    const th = e.target.closest('th[data-k]'); if (!th) return;
    S.urut = { k: th.dataset.k, turun: S.urut.k === th.dataset.k ? !S.urut.turun : false };
    renderTabel();
  };
  $('tabel').querySelector('tbody').onclick = async e => {
    const el = e.target.closest('[data-aksi]'); const tr = e.target.closest('tr[data-key]'); if (!el || !tr) return;
    const r = S.rows.find(x => x.key === tr.dataset.key); if (!r) return;
    const aksi = el.dataset.aksi;
    if (aksi === 'foto') bukaFoto(r);
    else if (aksi === 'edit') { S.sedangEdit = r.key; renderTabel(); }
    else if (aksi === 'batal') { S.sedangEdit = null; renderTabel(); }
    else if (aksi === 'simpan') await simpanEdit(r, tr);
  };

  /* Nama berkas baru: ROOM_USER_NNN_LAT_LON.jpg (pola yang sama dengan unggahan HP). */
  function namaBerkasBaru(nama, no, lat, lon) {
    if (nama.includes('__')) return nama;                       // format lama: nama dibiarkan
    const b = nama.replace(/\.jpe?g$/i, '').split('_'); let awalan;
    const adaKoord = b.length >= 5 && isFinite(parseFloat(b[b.length - 2])) && isFinite(parseFloat(b[b.length - 1]));
    if (adaKoord) awalan = b.slice(0, b.length - 3).join('_');
    else if (b.length >= 3 && /^\d+$/.test(b[b.length - 1])) awalan = b.slice(0, b.length - 1).join('_');
    else return nama;
    const nn = String(no == null ? 1 : no).padStart(3, '0');
    const k = lat != null && lon != null ? '_' + Number(lat).toFixed(5) + '_' + Number(lon).toFixed(5) : '';
    return awalan + '_' + nn + k + '.jpg';
  }
  async function unggahNode(folder, nama, bytes) {
    const aksi = folder.upload({ name: nama, size: bytes.byteLength }, bytes);
    return new Promise((res, rej) => { aksi.on('error', rej); aksi.complete.then(res).catch(rej); });
  }

  async function simpanEdit(r, tr) {
    const val = f => tr.querySelector(`[data-f="${f}"]`).value.trim();
    const num = (t, lo, hi) => { if (t === '') return null; const v = Number(t.replace(',', '.')); return isFinite(v) && v >= lo && v <= hi ? v : NaN; };
    const no = num(val('no'), 0, 99999), lat = num(val('lat'), -90, 90), lon = num(val('lon'), -180, 180), cat = val('catatan').slice(0, 250);
    if ([no, lat, lon].some(Number.isNaN)) { status('Nilai tidak valid. Nomor harus angka; latitude -90..90; longitude -180..180.', true); return; }
    if ((lat == null) !== (lon == null)) { status('Isi latitude dan longitude bersama-sama, atau kosongkan keduanya.', true); return; }
    if (no === r.no && lat === r.lat && lon === r.lon && cat === (r.catatan || '')) { S.sedangEdit = null; renderTabel(); return; }
    if (!S.demo && !confirm('Perubahan ini MENIMPA berkas foto asli di MEGA (EXIF dan nama berkas) dan tidak bisa dikembalikan.\n\nCatatan: tulisan watermark di dalam gambar tidak ikut berubah.\n\nLanjutkan?')) return;
    status('Menyimpan ke foto di MEGA…');
    try {
      const nama = namaBerkasBaru(r.f, no, lat, lon);
      if (!S.demo) {
        const fol = S.folders.get(r.folder).node;
        if (nama !== r.f && (fol.children || []).some(n => n.name === nama)) throw new Error('Sudah ada berkas bernama ' + nama + ' di folder ini.');
        let bytes = new Uint8Array(await r.node.downloadBuffer());
        if (lat != null && lon != null) bytes = window.ExifGps.sematkan(bytes, { lat, lon, ts: r.ts || Date.now(), deskripsi: cat || 'Dokumentasi dkpoint' });
        const nodeBaru = await unggahNode(fol, nama, bytes);          // unggah dulu, baru hapus yang lama
        try { await r.node.delete(true); } catch (_) {}
        // perbarui _indeks.json di folder petugas
        const nodeIdx = (fol.children || []).find(n => !n.directory && n.name === '_indeks.json');
        let daftar = []; if (nodeIdx) { try { daftar = (await bacaJson(nodeIdx)).foto || []; } catch (_) {} }
        const lama = daftar.find(x => x.f === r.f) || { ts: r.ts, nm: r.petugas, th: r.th || '' };
        daftar = daftar.filter(x => x.f !== r.f && x.f !== nama);
        daftar.push(Object.assign({}, lama, { f: nama, no, lat, lon, c: cat }));
        await tulisJson(fol, '_indeks.json', { v: 1, foto: daftar });
        r.node = nodeBaru;
      }
      r.f = nama; r.key = r.folder + '/' + nama;
      r.no = no; r.lat = lat; r.lon = lon; r.catatan = cat;
      S.blobFoto.delete(r.key);
      S.sedangEdit = null; renderTabel(); status('Tersimpan di berkas foto.');
    } catch (err) { status('Gagal menyimpan ke MEGA: ' + (err.message || err), true); }
  }

  /* ---------------- unduh ---------------- */
  function unduh(nama, isi, tipe) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([isi], { type: tipe })); a.download = nama;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  $('btnCsv').onclick = () => {
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const baris = [['No', 'Room', 'Petugas', 'Latitude', 'Longitude', 'Waktu', 'Catatan', 'Berkas'].map(q).join(',')];
    tersaring().forEach(r => baris.push([r.no, r.room, r.petugas, r.lat, r.lon, waktu(r.ts), r.catatan, r.f].map(q).join(',')));
    unduh('dkpoint-tabel.csv', '﻿' + baris.join('\r\n'), 'text/csv;charset=utf-8');
  };
  $('btnKml').onclick = () => {
    const pm = tersaring().filter(r => r.lat != null && r.lon != null).map(r =>
      `<Placemark><name>${esc(r.room + ' ' + (r.no == null ? '' : r.no))}</name><description>${esc(r.catatan)}</description><Point><coordinates>${r.lon},${r.lat},0</coordinates></Point></Placemark>`).join('');
    unduh('dkpoint-titik.kml', `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>DKPoint</name>${pm}</Document></kml>`, 'application/vnd.google-earth.kml+xml');
  };

  /* ---------------- ekspor PDF / Word ---------------- */
  // Rekap tabel + lembar dokumentasi (foto dan keterangannya) dalam satu berkas.
  const KOLOM_EKSPOR = [
    { judul: 'No', lebar: 26 }, { judul: 'Room', lebar: 92 }, { judul: 'Petugas', lebar: 78 },
    { judul: 'Waktu', lebar: 92 }, { judul: 'Koordinat', lebar: 110 }, { judul: 'Catatan', lebar: 165 }
  ];
  function stempelBerkas() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }
  // Foto dikecilkan dulu supaya PDF/Word tidak membengkak (foto asli bisa >3 MB).
  async function jpegRingkas(r) {
    let blob = null;
    if (S.demo) { if (!r.th) return null; blob = await (await fetch(r.th)).blob(); }
    else if (r.node) blob = new Blob([await r.node.downloadBuffer()], { type: 'image/jpeg' });
    if (!blob) return null;
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
    const keluaran = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
    if (!keluaran) return null;
    return { jpeg: new Uint8Array(await keluaran.arrayBuffer()), w: c.width, h: c.height };
  }
  async function eksporDokumen(format) {
    const data = tersaring();
    if (!data.length) { status('Tidak ada data untuk diekspor.', true); return; }
    if (!window.EksporDkpoint) { status('Modul ekspor belum termuat. Muat ulang halaman.', true); return; }
    const mode = format === 'docx' ? 'Word' : 'PDF';
    if (!confirm('Ekspor ' + data.length + ' baris ke ' + mode + '?\n\n' + (S.demo
      ? 'Mode demo: foto contoh ikut disertakan.'
      : 'Rekap tabel dan lembar dokumentasi berisi foto; foto diunduh dari MEGA satu per satu.'))) return;
    status('Menyiapkan ' + mode + '…');
    const foto = [];
    let dilewati = 0, i = 0;
    for (const r of data) {
      i++;
      if (i % 4 === 1) status('Mengambil foto ' + i + '/' + data.length + '…');
      try {
        const j = await jpegRingkas(r);
        if (!j) { dilewati++; continue; }
        foto.push({
          jpeg: j.jpeg, w: j.w, h: j.h,
          judul: (r.no == null ? '–' : r.no) + ' · ' + r.room + ' · ' + r.petugas,
          rincian: waktu(r.ts) + ' · ' + (angka(r.lat) || '–') + ', ' + (angka(r.lon) || '–'),
          catatan: r.catatan || ''
        });
      } catch (_) { dilewati++; }
    }
    const dok = {
      judul: 'REKAP DOKUMENTASI DKPOINT',
      sub: (S.f.room || 'Semua room') + ' · ' + (S.f.petugas || 'Semua petugas'),
      meta: data.length + ' foto · dicetak ' + new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }),
      kolom: KOLOM_EKSPOR,
      baris: data.map(r => [r.no == null ? '' : r.no, r.room, r.petugas, waktu(r.ts),
        (angka(r.lat) || '–') + ', ' + (angka(r.lon) || '–'), r.catatan || '']),
      foto
    };
    try {
      const isi = format === 'docx' ? window.EksporDkpoint.docx(dok) : window.EksporDkpoint.pdf(dok);
      const nama = 'dkpoint-rekap-' + (S.f.room || 'semua-room').replace(/[^\w]+/g, '-').toLowerCase() + '-' + stempelBerkas() + '.' + format;
      unduh(nama, isi, format === 'docx'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'application/pdf');
      status('Ekspor ' + mode + ': ' + data.length + ' baris, ' + foto.length + ' foto' + (dilewati ? ', ' + dilewati + ' foto dilewati' : '') + '.');
    } catch (e) { status('Ekspor gagal: ' + (e.message || e), true); }
  }
  ['btnPdf', 'btnPdfGaleri'].forEach(id => { const b = $(id); if (b) b.onclick = () => eksporDokumen('pdf'); });
  ['btnWord', 'btnWordGaleri'].forEach(id => { const b = $(id); if (b) b.onclick = () => eksporDokumen('docx'); });

  /* ---------------- galeri & foto ---------------- */
  function renderGaleri() {
    const data = tersaring().slice(0, 600);
    if ($('jumlahGaleri')) $('jumlahGaleri').textContent = data.length + ' dari ' + S.rows.length + ' foto';
    $('grid').innerHTML = data.map(r => `<div class="sel" data-key="${esc(r.key)}" ${r.th ? '' : `data-lazy="${esc(r.key)}"`}>
      <div class="gbr">${r.th ? `<img src="${r.th}" alt="" loading="lazy">` : 'Tanpa thumbnail'}</div>
      <div class="ket"><b>${esc(r.room)} · ${esc(r.no == null ? '–' : r.no)}</b><span>${esc(r.petugas)}</span><span>${esc(r.catatan || '')}</span></div></div>`).join('') || '<p class="kecil">Belum ada foto.</p>';
    amatiLazy();
  }
  $('grid').onclick = e => { const s = e.target.closest('.sel'); if (!s) return; const r = S.rows.find(x => x.key === s.dataset.key); if (r) bukaFoto(r); };

  async function bukaFoto(r) {
    $('lightbox').hidden = false;
    $('lbJudul').textContent = r.room + ' · ' + (r.no == null ? '–' : r.no);
    $('lbRincian').innerHTML = [['Petugas', r.petugas], ['Koordinat', angka(r.lat) + ', ' + angka(r.lon)], ['Waktu', waktu(r.ts)], ['Catatan', r.catatan || '–'], ['Berkas', r.f]]
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
    const img = $('lbGambar'); img.removeAttribute('src'); img.src = r.th || ''; $('lbMuat').hidden = false;
    $('lbUnduh').removeAttribute('href'); $('lbUnduh').download = r.f;
    try {
      let url = S.blobFoto.get(r.key);
      if (!url && !S.demo) { url = URL.createObjectURL(new Blob([await r.node.downloadBuffer()], { type: 'image/jpeg' })); S.blobFoto.set(r.key, url); }
      if (url) { img.src = url; $('lbUnduh').href = url; }
    } catch (_) { $('lbMuat').textContent = 'Foto penuh tidak bisa diunduh.'; return; }
    $('lbMuat').hidden = true; $('lbMuat').textContent = 'Mengunduh foto…';
  }
  const tutupFoto = () => { $('lightbox').hidden = true; };
  $('lbTutup').onclick = tutupFoto;
  $('lightbox').onclick = e => { if (e.target === $('lightbox')) tutupFoto(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') tutupFoto(); });

  /* ---------------- peta (MapLibre, sama dengan Peta Offline APK; lihat peta-space.js) ---------------- */
  let petaUi = null, petaSiap = false;
  function pastikanPeta() {
    if (!window.maplibregl || !window.PetaSpace) { status('Pustaka peta gagal dimuat. Muat ulang halaman.', true); return; }
    if (!petaUi) {
      petaUi = window.PetaSpace({ S, $, esc, status, pool, bacaJson, unggahNode, tersaring, roomDipilih, folderRoomNode, folderPeta,
        DEMO_KML, bukaFotoKey: k => { const r = S.rows.find(x => x.key === k); if (r) bukaFoto(r); } });
      petaSiap = true;
    }
    petaUi.tampil();
  }
  // Room yang sedang dipilih di dropdown header (data KML/ceklist melekat ke room ini)
  function roomDipilih() { return ((S.f && S.f.room) || '').trim().toUpperCase(); }
  async function folderRoomNode(buatJika) {
    const room = roomDipilih();
    if (!room || !S.master) return null;
    let fr = (S.master.children || []).find(n => n.directory && n.name === room);
    if (!fr && buatJika) fr = await S.storage.mkdir({ name: room, target: S.master });
    return fr;
  }
  async function folderPeta() {   // PER-ROOM: <ROOM>/_peta (butuh room terpilih)
    const fr = await folderRoomNode(true);
    if (!fr) { status('Pilih Room dulu di dropdown atas — data melekat ke room yang dipilih.', true); throw new Error('Room belum dipilih'); }
    let f = (fr.children || []).find(n => n.directory && n.name === '_peta');
    if (!f) f = await S.storage.mkdir({ name: '_peta', target: fr });
    return f;
  }
  async function muatUlangLapisanPeta() { if (petaUi) await petaUi.muatUlang(); }

  /* ---------------- mode demo (tanpa MEGA) ---------------- */
  const DEMO_KML = '<kml><Document><Placemark><name>Batas contoh</name><Polygon><outerBoundaryIs><LinearRing><coordinates>110.30,-7.70 110.50,-7.70 110.50,-7.90 110.30,-7.90 110.30,-7.70</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>';
  function thumbPalsu(n) {
    const c = document.createElement('canvas'); c.width = 240; c.height = 180; const g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 240, 180); gr.addColorStop(0, `hsl(${(n * 47) % 360},40%,30%)`); gr.addColorStop(1, `hsl(${(n * 47 + 60) % 360},45%,18%)`);
    g.fillStyle = gr; g.fillRect(0, 0, 240, 180); g.fillStyle = '#fff8'; g.font = '40px sans-serif'; g.fillText('#' + n, 20, 100);
    return c.toDataURL('image/jpeg', .6);
  }
  function demoData() {
    S.rows = []; S.folders = new Map();
    const petugas = ['IQBAL', 'DEWI', 'BAGAS'], rooms = ['PATOK-A', 'PATOK-B'];
    rooms.forEach((room, ri) => petugas.forEach((p, pi) => {
      S.folders.set(room + '/' + p, { node: null, edit: {} });
      for (let i = 1; i <= 6; i++) {
        const n = ri * 100 + pi * 10 + i;
        S.rows.push({ key: `${room}/${p}/${n}`, f: `${room}_${p}_${String(i).padStart(3, '0')}.jpg`, room, petugas: p, folder: room + '/' + p,
          no: i, lat: -7.8 + ri * .05 + pi * .02 + i * .004, lon: 110.4 + pi * .03 + i * .006, catatan: i % 2 ? 'Patok batas ' + n : '',
          ts: Date.now() - n * 3600e3, th: thumbPalsu(n), node: null, diedit: false,
          asli: { no: i, lat: -7.8 + ri * .05 + pi * .02 + i * .004, lon: 110.4 + pi * .03 + i * .006, catatan: i % 2 ? 'Patok batas ' + n : '' } });
      }
    }));
  }

  /* ---------------- CEKLIST LOKASI (global, dibagikan ke semua anggota) ---------------- */
  async function muatCeklistSpace() {
    const wrap = $('isiCeklist'); if (!wrap) return;
    if (!S.storage) { wrap.innerHTML = '<p class="kecil">Login MEGA dulu.</p>'; return; }
    const room = roomDipilih();
    if (!room) { wrap.innerHTML = '<p class="kecil">Pilih <b>Room</b> dulu di dropdown atas — ceklist melekat ke room yang dipilih.</p>'; return; }
    wrap.innerHTML = '<p class="kecil">Memuat ceklist…</p>';
    let def = null, peserta = [];
    try {
      const fr = await folderRoomNode(false);
      if (fr) {
        const berkas = (fr.children || []).find(x => !x.directory && x.name === '_ceklist.json');
        if (berkas) def = JSON.parse(new TextDecoder().decode(await berkas.downloadBuffer()));
        const files = (fr.children || []).filter(x => !x.directory && /^_ceklist_.+\.json$/i.test(x.name));
        for (const f of files) { try { const j = JSON.parse(new TextDecoder().decode(await f.downloadBuffer())); if (j && j.userId) peserta.push(j); } catch (_) {} }
        // Gabungkan anggota yang SUDAH GABUNG (via QR/kode) walau belum ada progres
        const fa = (fr.children || []).filter(x => !x.directory && /^_anggota_.+\.json$/i.test(x.name));
        for (const f of fa) { try { const j = JSON.parse(new TextDecoder().decode(await f.downloadBuffer())); if (j && j.userId && !peserta.find(p => p.userId === j.userId)) peserta.push({ userId: j.userId, nama: j.nama || j.userId, selesai: [] }); } catch (_) {} }
      }
    } catch (_) {}
    window._ckItems = def ? (def.items || []) : [];
    const adaDef = def && def.items && def.items.length;
    if (adaDef && !window._ckEdit) renderCekAdminView(wrap, def, room, peserta);
    else renderCekFormSpace(wrap, def, room, !!adaDef);
  }

  // Tampilan ADMIN: daftar dgn checkbox (admin ikut menceklist) + progres tim
  function renderCekAdminView(wrap, def, room, peserta) {
    const doneBy = {};
    peserta.forEach(a => (a.selesai || []).forEach(s => { const n = Number(s.no); (doneBy[n] = doneBy[n] || []).push(a.nama || a.userId); }));
    const admin = peserta.find(a => a.userId === 'ADMIN');
    const adminSel = new Set(((admin && admin.selesai) || []).map(s => Number(s.no)));
    const total = def.items.length;
    const doneSet = new Set(); peserta.forEach(a => (a.selesai || []).forEach(s => doneSet.add(Number(s.no))));
    const persen = total ? Math.round(doneSet.size / total * 100) : 0;
    const baris = def.items.map(it => {
      const pelaku = doneBy[it.no] || []; const sudah = pelaku.length > 0; const saya = adminSel.has(Number(it.no));
      const terkunci = sudah && !saya;   // dikerjakan orang lain -> tidak bisa dobel ceklist
      return '<label class="ckItem' + (sudah ? ' selesai' : '') + (terkunci ? ' terkunci' : '') + '">' +
        '<input type="checkbox" ' + (sudah ? 'checked' : '') + (terkunci ? ' disabled' : '') + ' data-no="' + it.no + '" class="ckAdminItem">' +
        '<span class="ckNo">' + it.no + '</span>' +
        '<span class="ckNama">' + esc(it.nama) + (pelaku.length ? '<small>Dicentang ' + esc(pelaku.join(', ')) + '</small>' : '') + '</span></label>';
    }).join('');
    wrap.innerHTML =
      '<div class="ckKepala"><div><h2>Ceklist — Room ' + esc(room) + '</h2></div>' +
        '<button id="ckEdit" class="tombol hantu">Edit daftar</button></div>' +
      '<div class="ckRingkasan"><div class="ckRingkasAtas"><b>' + esc(def.judul || 'Ceklist') + '</b>' +
        '<span class="ckPersen">' + doneSet.size + '/' + total + ' · ' + persen + '%</span></div>' +
        '<div class="ckBar"><i style="width:' + persen + '%"></i></div>' +
        '<p class="kecil">Centang di sini dicatat sebagai <b>Admin</b> dan ikut tampil di peta HP anggota.</p></div>' +
      '<div class="ckDaftar">' + baris + '</div>' +
      '<div class="ckTim"><h3>Progres tim</h3><div id="ckProgres" class="ckProgres"></div></div>';
    $('ckEdit').onclick = () => { window._ckEdit = true; muatCeklistSpace(); };
    wrap.querySelectorAll('.ckAdminItem').forEach(cb => cb.onchange = () => toggleCeklistAdmin(+cb.dataset.no, cb.checked));
    const el = $('ckProgres');
    el.innerHTML = peserta.length ? peserta.map(a => {
      const n = (a.selesai || []).length, pct = total ? Math.round(n / total * 100) : 0;
      const nama = a.nama || a.userId || 'Anggota';
      return '<div class="ckAnggota"><span class="ckAvatar">' + esc(String(nama).trim().slice(0, 2).toUpperCase()) + '</span>' +
        '<span class="ckAnggotaNama">' + esc(nama) + '</span><span class="ckAnggotaNilai">' + n + '/' + total + '</span>' +
        '<div class="ckMiniBar"><i style="width:' + pct + '%"></i></div></div>';
    }).join('') : '<p class="kecil" style="margin:0">Belum ada progres.</p>';
  }

  // Form BUAT/EDIT daftar
  function renderCekFormSpace(wrap, def, room, adaDef) {
    const opsiKml = (S.kml || []).map((k, i) => `<option value="${i}">${esc(k.nama)}</option>`).join('');
    wrap.innerHTML =
      '<div class="ckKepala"><div><h2>Ceklist Lokasi — Room ' + esc(room) + '</h2></div></div>' +
      '<p class="ckIntro">Daftar dibagikan ke anggota <b>room ' + esc(room) + '</b>. Admin dan anggota bisa menandai lokasi yang sudah dikerjakan; statusnya muncul di peta HP.</p>' +
      '<div class="ckFormKartu">' +
        '<label class="ckLabel" for="ckJudul">Judul</label>' +
        '<input id="ckJudul" value="' + esc(def ? def.judul : '') + '" placeholder="Contoh: Survei Patok Blok A">' +
        '<div class="ckFormBaris">' +
          '<label class="ckLabel" for="ckDariKml">Ambil dari KML</label>' +
          '<select id="ckDariKml"><option value="">— pilih lapisan —</option>' + opsiKml + '</select>' +
          '<button id="ckBtnDariKml" type="button" class="tombol hantu">Ambil fitur</button>' +
          '<span id="ckInfoGeo" class="kecil ckInfo"></span>' +
        '</div>' +
        '<label class="ckLabel" for="ckItems">Daftar lokasi (1 baris = 1 lokasi)</label>' +
        '<textarea id="ckItems" rows="10" placeholder="Patok 001 - Dusun Ciasih&#10;Patok 002 - Tepi Sungai">' + esc(def ? (def.items || []).map(it => it.nama).join('\n') : '') + '</textarea>' +
        '<div class="ckAksi">' +
          '<button id="ckSimpan" class="tombol utama">Simpan &amp; bagikan ke anggota</button>' +
          (adaDef ? '<button id="ckBatal" class="tombol hantu">Batal</button>' : '') +
        '</div>' +
      '</div>';
    $('ckBtnDariKml').onclick = async () => {
      const sel = $('ckDariKml'); const i = +sel.value;
      if (sel.value === '' || !S.kml[i]) { status('Pilih lapisan dulu.', true); return; }
      const fitur = petaUi ? await petaUi.fiturLapisan(i) : [];
      if (!fitur.length) { status('Tidak ada fitur di lapisan ini.', true); return; }
      window._ckItems = fitur;
      $('ckItems').value = fitur.map(f => f.nama).join('\n');
      $('ckInfoGeo').textContent = fitur.length + ' fitur spasial siap (muncul di peta HP).';
    };
    $('ckSimpan').onclick = simpanCeklistSpace;
    if ($('ckBatal')) $('ckBatal').onclick = () => { window._ckEdit = false; muatCeklistSpace(); };
  }

  async function simpanCeklistSpace() {
    const room = roomDipilih();
    if (!room) { status('Pilih Room dulu di dropdown atas.', true); return; }
    const judul = ($('ckJudul').value || '').trim() || 'Ceklist Lokasi';
    const teks = $('ckItems').value || '';
    const impor = window._ckItems || [];
    const items = teks.split('\n').map(s => s.trim()).filter(Boolean).map((nama, i) => {
      const o = { no: i + 1, nama };
      if (impor[i] && impor[i].latlngs) { o.tipe = impor[i].tipe; o.latlngs = impor[i].latlngs; }
      return o;
    });
    if (!items.length) { status('Daftar lokasi kosong.', true); return; }
    status('Menyimpan ceklist ke MEGA…');
    try {
      const fr = await folderRoomNode(true);
      await tulisJson(fr, '_ceklist.json', { v: 1, judul, diperbarui: Date.now(), oleh: ((S.storage && S.storage.email) || 'admin'), items });
      status('Ceklist room ' + room + ' tersimpan & dibagikan (' + items.length + ' lokasi).');
      window._ckEdit = false;
      muatCeklistSpace();
    } catch (e) { status('Gagal menyimpan: ' + (e.message || e), true); }
  }

  // Admin menceklist/batal satu lokasi → progres admin (_ceklist_ADMIN.json)
  async function toggleCeklistAdmin(no, checked) {
    const room = roomDipilih(); if (!room) return;
    try {
      const fr = await folderRoomNode(true);
      let prog = { v: 1, userId: 'ADMIN', nama: 'Admin', diperbarui: Date.now(), selesai: [] };
      const lama = (fr.children || []).find(x => !x.directory && x.name === '_ceklist_ADMIN.json');
      if (lama) { try { prog = JSON.parse(new TextDecoder().decode(await lama.downloadBuffer())); } catch (_) {} }
      const set = new Map((prog.selesai || []).map(s => [Number(s.no), s]));
      if (checked) { if (!set.has(Number(no))) set.set(Number(no), { no: Number(no), ts: Date.now() }); } else set.delete(Number(no));
      prog.userId = 'ADMIN'; prog.nama = 'Admin'; prog.selesai = Array.from(set.values()); prog.diperbarui = Date.now();
      await tulisJson(fr, '_ceklist_ADMIN.json', prog);
      status('Centang admin tersimpan.');
      muatCeklistSpace();
    } catch (e) { status('Gagal menyimpan centang: ' + (e.message || e), true); }
  }

  // Muat ulang panel ceklist dari MEGA tanpa memuat ulang seluruh dashboard.
  const ckMuatUlang = $('ckMuatUlang');
  if (ckMuatUlang) ckMuatUlang.onclick = async () => {
    if ($('ckItems') && !confirm('Muat ulang ceklist? Perubahan yang belum disimpan akan hilang.')) return;
    window._ckEdit = false;
    ckMuatUlang.disabled = true;
    try { await muatCeklistSpace(); }
    finally { ckMuatUlang.disabled = false; }
  };

  /* ---------------- API untuk modul lain (Studio Video) ---------------- */
  window.SpaceCtx = {
    get storage() { return S.storage; },
    get master() { return S.master; },
    get demo() { return S.demo; },
    get rows() { return S.rows; },
    get emailLogin() { return S.emailLogin || ''; },
    status, unduh, unggahNode, tulisJson, esc, waktu, roomDipilih,
    muatData: paksa => muatData(paksa),
    // Dipakai Buat room: pastikan folder master ada.
    async pastikanMaster() {
      if (S.master) return S.master;
      S.master = S.storage.find(FOLDER_MASTER) || await S.storage.mkdir(FOLDER_MASTER);
      return S.master;
    },
    pilihRoom(nama) {
      S.f.room = nama; isiFilter();
      const pil = $('fRoom'); if (![...pil.options].some(o => o.value === nama)) pil.add(new Option(nama, nama));
      pil.value = nama; render();
    },
    bukaTab(v) { const b = document.querySelector('#tab button[data-v="' + v + '"]'); if (b) b.click(); }
  };

  /* ---------------- mulai ---------------- */
  (async function mulai() {
    if (/[?&]demo\b/.test(location.search)) { S.demo = true; window.__uji = { bacaExifTeks, tsDariExif, bikinThumb }; await bukaApp('Mode demo'); return; }
    if (await pulihkanSesi()) await bukaApp();
  })();
})();
