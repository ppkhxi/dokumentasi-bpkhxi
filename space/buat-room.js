/* spacedkpoint: Buat room (biasa atau SUDESKA) dan undangan untuk petugas.
 * Room = folder di DKPOINT_DOKUMENTASI pada akun MEGA yang sedang masuk. Room SUDESKA diberi berkas _tipe.json.
 * Undangan memakai format yang sama dengan HP Host (www/js/mega-engine.js, buatUndangan): isi disegel
 * AES-GCM dengan kunci PBKDF2(kode 5 huruf + kunci tautan), jadi tautan tanpa kode tidak bisa dibuka.
 * Kata sandi hanya dipakai saat membuat undangan dan tidak disimpan di komputer ini. */
(function () {
  'use strict';
  const C = () => window.SpaceCtx;
  const $ = id => document.getElementById(id);
  const URL_APP = 'https://dkpoint.pages.dev/';
  const ALFABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const normal = n => String(n || '').replace(/[\\/:*?"<>|\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 40);
  const b64url = buf => { const a = new Uint8Array(buf); let s = ''; for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  async function kunciTurunan(kode, kunci) {
    const enc = new TextEncoder();
    const bahan = await crypto.subtle.importKey('raw', enc.encode(String(kode).toUpperCase() + '|' + String(kunci)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: enc.encode('dkpoint-undangan-v2'), iterations: 150000, hash: 'SHA-256' },
      bahan, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  // Undangan ringkas v3: ?u=<base64url([3][iv 12][kunci 9][AES-GCM(nama␟email␟sandi␟S)])>, dibaca www/js/mega-engine.js.
  // Kode 5 huruf tidak ada di tautan; QR memuat tautan + &k=KODE supaya sekali pindai langsung bergabung.
  async function buatUndangan(nama, email, sandi, sudeska) {
    const kode = Array.from(crypto.getRandomValues(new Uint8Array(5))).map(x => ALFABET[x % ALFABET.length]).join('');
    const kunciB = crypto.getRandomValues(new Uint8Array(9)), iv = crypto.getRandomValues(new Uint8Array(12));
    const isi = new TextEncoder().encode([nama, email, sandi, sudeska ? 'S' : ''].join('\u001f'));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await kunciTurunan(kode, b64url(kunciB)), isi));
    const buf = new Uint8Array(22 + ct.length);
    buf[0] = 3; buf.set(iv, 1); buf.set(kunciB, 13); buf.set(ct, 22);
    const link = URL_APP + '?u=' + b64url(buf);
    return { v: 3, room: nama, kode, link, linkQr: link + '&k=' + kode, sudeska: !!sudeska, dibuat: Date.now() };
  }
  // Undangan berisi kredensial: pastikan sandinya benar dulu, supaya petugas tidak menerima tautan yang gagal.
  async function periksaSandi(email, sandi) {
    const st = new mega.Storage({ email, password: sandi, keepalive: false });
    await Promise.race([st.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('MEGA tidak merespons dalam 45 detik')), 45000))]);
    try { st.close && st.close(); } catch (_) {}
  }

  // Buat folder room (+ _tipe.json untuk SUDESKA) dan, bila sandi diisi, undangan berkunci.
  // isi(folder) opsional untuk menulis berkas tambahan (mis. rencana SUDESKA) ke room baru.
  async function buat({ nama, sudeska, email, sandi, isi, harusBaru }) {
    const ctx = C();
    nama = normal(nama);
    if (!nama) throw new Error('Nama room wajib diisi.');
    if (sandi && !email) throw new Error('Isi email akun MEGA untuk membuat undangan.');
    const master = ctx.demo ? null : await ctx.pastikanMaster();
    const ada = master && (master.children || []).find(n => n.directory && n.name === nama);
    if (harusBaru && (ada || (ctx.demo && namaDemo.has(nama)))) throw new Error('Room ' + nama + ' sudah ada. Pakai nama lain.');
    let undangan = null;
    if (sandi) {
      if (!ctx.demo) await periksaSandi(email, sandi);
      undangan = await buatUndangan(nama, email, sandi, sudeska);
    }
    let folder = ada || null;
    if (!ctx.demo) {
      if (!folder) folder = await ctx.storage.mkdir({ name: nama, target: master });
      if (sudeska) await ctx.tulisJson(folder, '_tipe.json', { tipe: 'sudeska', dibuat: Date.now(), oleh: email || ctx.emailLogin || '' });
    } else namaDemo.add(nama);
    if (isi) await isi(folder);
    if (undangan) await simpanUndangan(folder, undangan);
    return { nama, undangan };
  }
  const namaDemo = new Set(), undanganDemo = new Map();
  // Undangan disimpan di folder room (_undangan.json) supaya tautan & QR tetap sama setiap kali dibuka.
  async function simpanUndangan(folder, u) {
    const ctx = C();
    if (ctx.demo || !folder) { undanganDemo.set(u.room, u); return; }
    await ctx.tulisJson(folder, '_undangan.json', u);
  }
  // Buat undangan baru untuk room yang sudah ada (menggantikan yang lama).
  async function undanganBaru(folder, nama, email, sandi, sudeska) {
    if (!sandi || !email) throw new Error('Isi email dan kata sandi MEGA untuk membuat undangan.');
    if (!C().demo) await periksaSandi(email, sandi);
    const u = await buatUndangan(normal(nama), email, sandi, sudeska);
    await simpanUndangan(folder, u);
    return u;
  }
  // Kartu tautan + QR (QR dibuat di perangkat, tidak lewat layanan lain).
  function kartuUndangan(u) {
    let qr = '';
    try { if (typeof qrcode === 'function') { const q = qrcode(0, 'M'); q.addData(u.linkQr); q.make(); qr = q.createSvgTag({ cellSize: 4, margin: 2 }); } } catch (_) {}
    const wa = 'https://wa.me/?text=' + encodeURIComponent('Undangan room ' + u.room + (u.sudeska ? ' (SUDESKA)' : '') + ' di aplikasi DKPoint:\n' + u.link + '\n\nKode 5 huruf dikirim terpisah.');
    return '<div class="brUndangan"><div class="brUndKiri">' +
      '<span class="kecil">Kode 5 huruf (kirim terpisah dari tautan)</span><b class="brKode">' + esc(u.kode) + '</b>' +
      '<span class="kecil">Tautan undangan</span><code>' + esc(u.link) + '</code>' +
      '<div class="brAksi kiri"><button type="button" class="tombol hantu kecil" data-salin="' + esc(u.link) + '">Salin tautan</button>' +
      '<button type="button" class="tombol hantu kecil" data-salin="' + esc(u.kode) + '">Salin kode</button>' +
      '<a class="tombol kecil" target="_blank" rel="noopener" href="' + esc(wa) + '">WhatsApp</a></div>' +
      '<span class="kecil">Dibuat ' + esc(new Date(u.dibuat).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })) + '</span></div>' +
      (qr ? '<div class="brQr">' + qr + '<button type="button" class="tombol hantu kecil" data-unduhqr="' + esc(u.room) + '">Unduh QR</button><span class="kecil">QR sudah memuat kode: bagikan hanya ke petugas</span></div>' : '') + '</div>';
  }
  function pasangAksiUndangan(akar) {
    akar.querySelectorAll('[data-salin]').forEach(b => b.onclick = async () => {
      try { await navigator.clipboard.writeText(b.dataset.salin); b.textContent = 'Tersalin'; } catch (_) { b.textContent = 'Salin manual'; }
    });
    akar.querySelectorAll('[data-unduhqr]').forEach(b => b.onclick = () => {
      const svg = b.parentNode.querySelector('svg'); if (!svg) return;
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas'); c.width = c.height = 1024;
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 1024, 1024); g.drawImage(img, 0, 0, 1024, 1024);
        const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = 'undangan_' + b.dataset.unduhqr.replace(/\s+/g, '_') + '.png';
        document.body.appendChild(a); a.click(); a.remove();
      };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    });
  }
  const pesanGalat = err => { const m = String((err && err.message) || err); return /EBLOCKED|ENOENT|-9\b|password|credentials|EEXPIRED|-16\b/i.test(m) ? 'Email atau kata sandi MEGA salah. Room belum dibuat.' : m; };

  function dialogEl() {
    let d = $('dialogRoom');
    if (d) return d;
    d = document.createElement('dialog');
    d.id = 'dialogRoom'; d.className = 'brD';
    document.body.appendChild(d);
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
    return d;
  }

  function buka(namaAwal) {
    const ctx = C(), d = dialogEl();
    const ada = new Set(((ctx.master && ctx.master.children) || []).filter(n => n.directory).map(n => n.name));
    d.innerHTML = '<form method="dialog" class="brIsi" id="brForm">' +
      '<div class="brKepala"><b>Buat room</b><button type="button" class="brTutup" aria-label="Tutup">×</button></div>' +
      '<label>Nama room<input id="brNama" maxlength="40" required placeholder="mis. SUDESKA BLOK A" value="' + esc(namaAwal || '') + '"></label>' +
      '<fieldset class="brJenis"><legend>Jenis room</legend>' +
      '<label><input type="radio" name="brJenis" value="biasa" checked> Room biasa <small>dokumentasi foto, video, peta</small></label>' +
      '<label><input type="radio" name="brJenis" value="sudeska"> Room SUDESKA <small>titik rencana; HP petugas memakai mode SUDESKA</small></label></fieldset>' +
      '<fieldset><legend>Undangan untuk petugas</legend>' +
      '<p class="kecil">Undangan dibuat dari akun MEGA ini. Kata sandi hanya dipakai sekarang untuk menyegel undangan dan tidak disimpan.</p>' +
      '<label>Email akun MEGA<input id="brEmail" type="email" autocomplete="username" value="' + esc(ctx.emailLogin) + '"></label>' +
      '<label>Kata sandi MEGA<input id="brSandi" type="password" autocomplete="current-password" placeholder="kosongkan bila belum mau membuat undangan"></label></fieldset>' +
      '<p class="brGalat" id="brGalat" role="alert"></p>' +
      '<div class="brAksi"><button type="button" class="tombol hantu" id="brBatal">Batal</button><button type="submit" class="tombol" id="brOk">Buat room</button></div></form>';
    d.querySelector('.brTutup').onclick = () => d.close();
    $('brBatal').onclick = () => d.close();
    const cekNama = () => { const n = normal($('brNama').value); $('brOk').textContent = n && ada.has(n) ? 'Buat undangan' : 'Buat room'; };
    $('brNama').oninput = cekNama; cekNama();
    $('brForm').onsubmit = async e => {
      e.preventDefault();
      const sudeska = d.querySelector('input[name=brJenis]:checked').value === 'sudeska';
      const galat = $('brGalat'); galat.textContent = '';
      const ok = $('brOk'); ok.disabled = true; ok.textContent = 'Membuat room…';
      try {
        const h = await buat({ nama: $('brNama').value, sudeska, email: $('brEmail').value.trim(), sandi: $('brSandi').value });
        $('brSandi').value = '';
        hasil(h.nama, sudeska, h.undangan);
        if (!ctx.demo) await ctx.muatData(true);
        ctx.pilihRoom(h.nama);
        if (sudeska) ctx.bukaTab('titik');
      } catch (err) {
        galat.textContent = 'Gagal: ' + pesanGalat(err);
        ok.disabled = false; cekNama();
      }
    };
    d.showModal();
    $('brNama').focus();
  }

  function hasil(nama, sudeska, u, teks) {
    const d = dialogEl();
    d.innerHTML = '<div class="brIsi"><div class="brKepala"><b>Room ' + esc(nama) + ' siap</b><button type="button" class="brTutup" aria-label="Tutup">×</button></div>' +
      '<p>' + esc(teks || (sudeska ? 'Room SUDESKA dibuat. Lanjutkan di tab SUDESKA: Setup project.' : 'Room dibuat di akun MEGA ini.')) + '</p>' +
      (u ? kartuUndangan(u) + '<p class="kecil">Tautan dan QR ini tersimpan di room dan tetap sama; lihat lagi kapan saja di tab SUDESKA (Pemantauan atau langkah Terbitkan).</p>'
        : '<p class="kecil">Undangan belum dibuat. Buka Buat room lagi dengan nama room ini dan isi kata sandi untuk membuat undangan.</p>') +
      '<div class="brAksi"><button class="tombol" id="brSelesai">Selesai</button></div></div>';
    d.querySelector('.brTutup').onclick = () => d.close();
    $('brSelesai').onclick = () => d.close();
    pasangAksiUndangan(d);
    if (!d.open) d.showModal();
  }

  function pasang() {
    const pil = $('fRoom');
    if (!pil || $('btnBuatRoom')) return;
    const b = document.createElement('button');
    b.id = 'btnBuatRoom'; b.type = 'button'; b.className = 'tombol hantu kecil'; b.textContent = '+ Room';
    b.title = 'Buat room baru atau undangan room';
    b.onclick = () => buka(C() && C().roomDipilih());
    pil.insertAdjacentElement('afterend', b);
  }
  window.BuatRoom = { buka, pasang, buat, hasil, normal, pesanGalat, kartuUndangan, pasangAksiUndangan, undanganBaru, undanganDemo, _buatUndangan: buatUndangan };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pasang); else pasang();
})();
