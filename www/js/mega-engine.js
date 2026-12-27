/**
 * ============================================================================
 * MEGA ENGINE — dkpoint (Versi Optimal & Aman)
 * Menangani komunikasi antara PWA dan MEGA Cloud:
 *  1. Login & info akun MEGA (kuota, email)
 *  2. Pengelolaan Multi-Room Berbasis Hak Akses Ketat:
 *     - Hanya Host yang bisa Buat Room, Share Link, Hapus Room, dan Tarik Rekap.
 *     - Anggota hanya bisa Gabung, Upload tanpa login, dan Keluar dari Room.
 *  3. Token Undangan Ringkas & Aman (Masking XOR URL-Safe)
 *  4. Session Caching (Upload beruntun cepat tanpa re-login berulang)
 *  5. Timeout & Error Handling Khusus Sinyal Lapangan
 * ============================================================================
 */

(function(window) {
  'use strict';

  const KUNCI_STORAGE = {
    AUTH: 'dkpoint_mega_auth',
    ROOMS: 'dkpoint_mega_rooms',
    ROOM_AKTIF: 'dkpoint_mega_room_aktif',
    REGISTRI: 'dkpoint_rooms_registri'
  };

  const _ls = window.localStorage || (typeof localStorage !== 'undefined' ? localStorage : null);

  const FOLDER_MASTER_NAMA = 'DKPOINT_DOKUMENTASI';
  const APP_SALT = [0x50, 0x50, 0x54, 0x50, 0x4B, 0x48, 0x5F, 0x44, 0x4B, 0x50, 0x31, 0x31]; // 'PPTPKH_DKP11'

  let _storageInstance = null;
  let _sedangLogin = false;
  let _folderMaster = null;

  // Antrean entri indeks (_indeks.json per folder petugas) yang ditulis sekali per sesi unggah.
  const _indeksTertunda = [];

  // Thumbnail kecil (sisi terpanjang 240 px) untuk galeri di spacedkpoint.
  function bikinThumb(dataUrl) {
    return new Promise(res => {
      const im = new Image();
      im.onload = () => {
        const k = Math.min(1, 240 / Math.max(im.width, im.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(im.width * k));
        c.height = Math.max(1, Math.round(im.height * k));
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.6));
      };
      im.onerror = () => res('');
      im.src = dataUrl;
    });
  }

  // Cache sesi upload anggota agar tidak re-login setiap foto
  const _guestStorageMap = new Map();
  const _targetFolderCache = new Map();
  // Pasangan kode+tautan undangan per room, hanya selama aplikasi terbuka.
  const _undanganSesi = new Map();

  // Kumpulkan berkas foto dari folder room: berkas langsung di room (format lama)
  // dan berkas di subfolder per petugas (format baru).
  /* Identitas petugas dari nama berkas. Kunci hitungan anggota = ID pengguna
     (bagian [USER] pada nama berkas), bukan nama tampilan dan bukan per foto.
     Koordinat di ujung nama dilewati supaya tidak ikut terbaca sebagai nama. */
  function uraiPetugasDariBerkas(name) {
    const dasar = name.replace(/\.jpg$/i, '');
    if (dasar.includes('__')) {
      const b = dasar.split('__');
      const nama = (b.length >= 5 ? b[4] : (b[b.length - 1] || '')).replace(/_/g, ' ').trim() || 'Petugas';
      return { id: nama.toUpperCase().replace(/\s+/g, '_'), nama };
    }
    const b = dasar.split('_');
    let bagian = b.length >= 3 ? b.slice(1, b.length - 1) : [b[1] || 'Petugas'];
    if (b.length >= 5) {
      const lat = parseFloat(b[b.length - 2]), lon = parseFloat(b[b.length - 1]);
      if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        bagian = b.slice(1, b.length - 3);
      }
    }
    const nama = bagian.join(' ').trim() || 'Petugas';
    return { id: (bagian.join('_') || 'PETUGAS').toUpperCase(), nama };
  }

  function kumpulkanBerkasRoom(folderRoom) {
    const hasil = [];
    (folderRoom.children || []).forEach(item => {
      if (item.children) item.children.forEach(f => hasil.push(f));
      else hasil.push(item);
    });
    return hasil;
  }

  function withTimeout(promise, ms, pesanTimeout) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(pesanTimeout || `Operasi timeout (${Math.round(ms/1000)}s)`)), ms);
    });
    return Promise.race([
      Promise.resolve(promise).then(res => { clearTimeout(timer); return res; }),
      timeoutPromise
    ]);
  }

  function petakanErrorMega(err) {
    const msg = String(err && (err.message || err)).toLowerCase();
    if (msg.includes('etoomany') || msg.includes('-17') || msg.includes('quota') || msg.includes('space')) {
      return 'Penyimpanan MEGA Host penuh (melebihi batas kuota)';
    }
    if (msg.includes('blocked') || msg.includes('-16')) {
      return 'Akun MEGA Host terblokir atau dibatasi sementara oleh MEGA';
    }
    if (msg.includes('enoent') || msg.includes('-9')) {
      return 'Folder room atau akun tidak ditemukan di akun MEGA Host';
    }
    if (msg.includes('csp') || msg.includes('content security policy') || msg.includes('violates')) {
      return 'Koneksi diblokir oleh proteksi keamanan browser (CSP)';
    }
    if (msg.includes('eagain') || msg.includes('-3') || msg.includes('network') || msg.includes('failed to fetch')) {
      return 'Koneksi ke server MEGA terputus atau sinyal tidak stabil';
    }
    if (msg.includes('timeout')) {
      return 'Waktu unggah habis (timeout sinyal lemah)';
    }
    return (err && err.message) ? err.message : 'Gagal mengunggah foto ke Cloud MEGA';
  }

  function xorMask(str) {
    const utf8 = unescape(encodeURIComponent(str));
    let res = '';
    for (let i = 0; i < utf8.length; i++) {
      res += String.fromCharCode(utf8.charCodeAt(i) ^ APP_SALT[i % APP_SALT.length]);
    }
    return btoa(res).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function xorUnmask(str) {
    let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const raw = atob(b64);
    let res = '';
    for (let i = 0; i < raw.length; i++) {
      res += String.fromCharCode(raw.charCodeAt(i) ^ APP_SALT[i % APP_SALT.length]);
    }
    return decodeURIComponent(escape(res));
  }

  /* ------------------------------------------------------------------
     UNDANGAN v2 — kode 5 huruf + kunci acak 128-bit di tautan.
     Isi undangan (email & sandi Host) disegel AES-GCM dengan kunci turunan
     PBKDF2(kode + kunci). Tautan yang diteruskan tanpa kode 5 huruf tidak
     bisa dibuka, dan sandi tidak lagi bisa dibaca dari tautan/QR.
     Undangan format lama (DKP-...) tetap dibaca agar yang sudah beredar jalan.
     ------------------------------------------------------------------ */
  const ALFABET_KODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // tanpa I, O, 0, 1

  function normalisasiNamaRoom(nama) {
    return String(nama || '')
      .replace(/[\\/:*?"<>|\u0000-\u001F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim().toUpperCase().slice(0, 40);
  }

  function kodeUndanganAcak() {
    const b = crypto.getRandomValues(new Uint8Array(5));
    return Array.from(b).map(x => ALFABET_KODE[x % ALFABET_KODE.length]).join('');
  }

  function b64urlDari(buf) {
    const a = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function bufDariB64url(str) {
    let b = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    const s = atob(b);
    const a = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  }

  async function kunciTurunanUndangan(kode, kunci) {
    if (!window.crypto || !crypto.subtle) throw new Error('Perangkat ini tidak mendukung enkripsi undangan');
    const enc = new TextEncoder();
    const bahan = await crypto.subtle.importKey('raw', enc.encode(String(kode).toUpperCase() + '|' + String(kunci)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: enc.encode('dkpoint-undangan-v2'), iterations: 150000, hash: 'SHA-256' },
      bahan, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  }

  async function segelUndangan(data, kode, kunci) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const k = await kunciTurunanUndangan(kode, kunci);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify(data)));
    return 'v2.' + b64urlDari(iv) + '.' + b64urlDari(ct);
  }

  async function bukaSegelUndangan(token, kode, kunci) {
    const bagian = String(token || '').split('.');
    if (bagian.length !== 3 || bagian[0] !== 'v2') throw new Error('Format undangan tidak dikenal');
    if (!kode) throw new Error('Undangan ini perlu kode 5 huruf dari ketua regu');
    if (!kunci) throw new Error('Tautan undangan tidak lengkap (kunci hilang)');
    const k = await kunciTurunanUndangan(kode, kunci);
    let pt;
    try {
      pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bufDariB64url(bagian[1]) }, k, bufDariB64url(bagian[2]));
    } catch (e) {
      throw new Error('Kode 5 huruf salah atau tautan undangan tidak cocok');
    }
    return JSON.parse(new TextDecoder().decode(pt));
  }

  /* Undangan ringkas v3 (dibuat spacedkpoint): satu parameter ?u=<base64url> berisi
     [3][iv 12 byte][kunci 9 byte][AES-GCM("nama␟email␟sandi␟S")], kunci turunan sama dengan v2:
     PBKDF2(kode 5 huruf + kunci). Tanpa kode, isi tidak bisa dibuka. "S" = room SUDESKA. */
  async function bukaUndanganV3(isi, kode) {
    if (!kode) throw new Error('Undangan ini perlu kode 5 huruf dari ketua regu');
    let b;
    try { b = bufDariB64url(isi); } catch (e) { throw new Error('Tautan undangan tidak lengkap'); }
    if (b.length < 1 + 12 + 9 + 17 || b[0] !== 3) throw new Error('Tautan undangan tidak lengkap');
    const k = await kunciTurunanUndangan(kode, b64urlDari(b.slice(13, 22)));
    let pt;
    try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(1, 13) }, k, b.slice(22)); }
    catch (e) { throw new Error('Kode 5 huruf salah atau tautan undangan tidak cocok'); }
    const f = new TextDecoder().decode(pt).split('\u001f');
    return { v: 3, n: f[0] || '', e: f[1] || '', p: f[2] || '', s: f[3] === 'S' };
  }

  /* Membaca tiket: objek room, token v3/v2 (butuh kode), atau format lama. */
  async function bongkarTiket(raw, kode, kunci) {
    if (!raw) throw new Error('Data undangan kosong');
    if (typeof raw === 'object') return raw;
    raw = String(raw).trim();

    if (raw.startsWith('DKP3.')) return bukaUndanganV3(raw.slice(5), kode);
    if (raw.startsWith('DKP2-')) return bukaSegelUndangan(raw.slice(5), kode, kunci);
    if (raw.startsWith('v2.')) return bukaSegelUndangan(raw, kode, kunci);
    if (raw.startsWith('DKP-')) raw = raw.slice(4);

    // Format lama (XOR/base64). Hanya untuk undangan yang sudah beredar.
    try {
      const unmasked = xorUnmask(raw);
      const data = JSON.parse(unmasked);
      if (data && (data.n || data.e)) return data;
    } catch(e) {}

    try {
      const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
      const data = JSON.parse(decodeURIComponent(escape(atob(b64))));
      if (data && (data.n || data.e || data.tk)) return data;
    } catch(e) {}

    try {
      const data = JSON.parse(decodeURIComponent(atob(raw)));
      if (data && (data.n || data.e || data.tk)) return data;
    } catch(e) {}

    throw new Error('Kode undangan tidak valid atau rusak');
  }

  /* Kredensial Host dari room/tiket. Untuk undangan v2, kode & kunci ikut room. */
  async function dapatkanStorageHost(roomAtauTiket, kode, kunci) {
    const adalahRoom = roomAtauTiket && typeof roomAtauTiket === 'object';
    const tiket = adalahRoom ? roomAtauTiket.authTicket : roomAtauTiket;
    const kodePakai = adalahRoom ? roomAtauTiket.kodeUndangan : kode;
    const kunciPakai = adalahRoom ? roomAtauTiket.kunciUndangan : kunci;
    const cacheKey = String(tiket) + '|' + String(kodePakai || '');

    if (_guestStorageMap.has(cacheKey)) {
      const cached = _guestStorageMap.get(cacheKey);
      if (cached && cached.status === 'ready') return cached;
      _guestStorageMap.delete(cacheKey);
    }
    const kred = await bongkarTiket(tiket, kodePakai, kunciPakai);
    const email = kred.e || kred.email;
    const password = kred.p || kred.password;
    if (!email || !password) throw new Error('Kredensial Host dalam tiket tidak lengkap');

    const storageHost = new mega.Storage({ email, password });
    try {
      await withTimeout(storageHost.ready, 45000, 'Gagal menghubungkan sesi ke akun Host MEGA (timeout koneksi 45s).');
      _guestStorageMap.set(cacheKey, storageHost);
      return storageHost;
    } catch (err) {
      _guestStorageMap.delete(cacheKey);
      throw new Error(petakanErrorMega(err));
    }
  }

  function simpanKredensial(email, password) {
    try {
      const b = btoa(unescape(encodeURIComponent(JSON.stringify({ email, password, ts: Date.now() }))));
      if (_ls) _ls.setItem(KUNCI_STORAGE.AUTH, b);
    } catch(e) {
      console.error('Gagal menyimpan kredensial:', e);
    }
  }

  function bacaKredensial() {
    try {
      if (!_ls) return null;
      const b = _ls.getItem(KUNCI_STORAGE.AUTH);
      if (!b) return null;
      return JSON.parse(decodeURIComponent(escape(atob(b))));
    } catch(e) {
      return null;
    }
  }

  function hapusKredensial() {
    if (_ls) _ls.removeItem(KUNCI_STORAGE.AUTH);
    _storageInstance = null;
    _folderMaster = null;
    _guestStorageMap.clear();
    _targetFolderCache.clear();
    _undanganSesi.clear();
  }

  function dataUrlKeUint8Array(dataUrl) {
    if (!dataUrl) throw new Error('Data gambar kosong atau tidak ditemukan');
    if (dataUrl instanceof Uint8Array) return dataUrl;
    if (typeof dataUrl !== 'string') throw new Error('Format data gambar tidak didukung');
    const bagian = dataUrl.split(',');
    if (bagian.length < 2) throw new Error('Format DataURL gambar tidak valid (tidak ada pemisah base64)');
    const binary = atob(bagian[1]);
    const p = binary.length;
    const bytes = new Uint8Array(p);
    for (let i = 0; i < p; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  const MegaEngine = {
    punyaSesi() {
      return !!bacaKredensial();
    },

    getEmail() {
      const k = bacaKredensial();
      return k ? k.email : '';
    },

    async login(email, password) {
      if (typeof mega === 'undefined' || !mega.Storage) {
        throw new Error('Pustaka MEGA belum siap dimuat');
      }

      _sedangLogin = true;
      try {
        const storage = new mega.Storage({ email, password });
        await withTimeout(storage.ready, 30000, 'Gagal login ke MEGA (koneksi timeout).');
        _storageInstance = storage;
        simpanKredensial(email, password);
        _undanganSesi.clear();   // undangan lama memakai kredensial sebelumnya
        return { ok: true, email: storage.email };
      } catch (err) {
        _storageInstance = null;
        throw new Error(petakanErrorMega(err));
      } finally {
        _sedangLogin = false;
      }
    },

    async pastikanTerhubung() {
      if (_storageInstance) return _storageInstance;
      const k = bacaKredensial();
      if (!k) throw new Error('Belum login akun MEGA');
      await this.login(k.email, k.password);
      return _storageInstance;
    },

    async getInfoAkun() {
      await this.pastikanTerhubung();
      if (!_storageInstance) throw new Error('MEGA belum terhubung');

      try {
        const info = await withTimeout(_storageInstance.getAccountInfo(), 15000, 'Gagal mengambil info akun');
        const digunakan = info.spaceUsed || 0;
        const total = info.spaceTotal || (20 * 1024 * 1024 * 1024);
        return {
          email: _storageInstance.email,
          digunakanBytes: digunakan,
          totalBytes: total,
          persen: total > 0 ? ((digunakan / total) * 100).toFixed(1) : '0',
          digunakanMB: (digunakan / (1024 * 1024)).toFixed(1),
          digunakanGB: (digunakan / (1024 * 1024 * 1024)).toFixed(2),
          totalGB: (total / (1024 * 1024 * 1024)).toFixed(0)
        };
      } catch (e) {
        return {
          email: this.getEmail(),
          digunakanGB: '?',
          totalGB: '?',
          persen: '0'
        };
      }
    },

    logout() {
      hapusKredensial();
    },

    async dapatkanFolderMaster(instanceStorage) {
      const st = instanceStorage || _storageInstance;
      if (!st) throw new Error('Storage belum siap');
      if (!instanceStorage && _folderMaster) return _folderMaster;

      const ada = st.find(FOLDER_MASTER_NAMA);
      if (ada) {
        if (!instanceStorage) _folderMaster = ada;
        return ada;
      }
      const baru = await st.mkdir(FOLDER_MASTER_NAMA);
      if (!instanceStorage) _folderMaster = baru;
      return baru;
    },

    // -------------------------------------------------------------
    // PENGELOLAAN ROOM & HAK AKSES
    // -------------------------------------------------------------

    /* Daftar room = room aktif + REGISTRI permanen perangkat. Room yang pernah diterima perangkat ini
       tidak hilang karena login berganti nama / keluar; hanya hilang bila pengguna menghapus atau keluar dari room. */
    _bacaRegistri() {
      try {
        const raw = _ls && _ls.getItem(KUNCI_STORAGE.REGISTRI);
        const r = raw ? JSON.parse(raw) : [];
        return Array.isArray(r) ? r : [];
      } catch (e) { return []; }
    },

    ambilSemuaRoom() {
      let list = [];
      try {
        const raw = _ls ? _ls.getItem(KUNCI_STORAGE.ROOMS) : null;
        const j = raw ? JSON.parse(raw) : [];
        if (Array.isArray(j)) list = j;
      } catch (e) { list = []; }
      const ada = new Set(list.map(r => String(r.nama || '').trim().toUpperCase()));
      this._bacaRegistri().forEach(r => {
        const k = String(r.nama || '').trim().toUpperCase();
        if (k && !ada.has(k)) { list.push(r); ada.add(k); }
      });
      return list;
    },

    simpanSemuaRoom(rooms) {
      if (!_ls) return;
      _ls.setItem(KUNCI_STORAGE.ROOMS, JSON.stringify(rooms));
      // Catat ke registri (gabungan, tidak pernah mengurangi)
      const reg = this._bacaRegistri();
      const idx = new Map(reg.map(r => [String(r.nama || '').trim().toUpperCase(), r]));
      (rooms || []).forEach(r => {
        const k = String(r.nama || '').trim().toUpperCase();
        if (!k || r.id === 'room_lokal') return;
        idx.set(k, r);
      });
      _ls.setItem(KUNCI_STORAGE.REGISTRI, JSON.stringify(Array.from(idx.values())));
    },

    _lupakanDiRegistri(idAtauNama) {
      if (!_ls) return;
      const t = String(idAtauNama || '').trim().toUpperCase();
      const reg = this._bacaRegistri().filter(r => r.id !== idAtauNama && String(r.nama || '').trim().toUpperCase() !== t);
      _ls.setItem(KUNCI_STORAGE.REGISTRI, JSON.stringify(reg));
    },

    getRoomAktif() {
      if (!_ls) return null;
      const aktif = _ls.getItem(KUNCI_STORAGE.ROOM_AKTIF);
      const semua = this.ambilSemuaRoom();
      if (aktif) {
        const ada = semua.find(r => r.id === aktif || r.nama === aktif);
        if (ada) return ada;
      }
      return semua.length > 0 ? semua[0] : null;
    },

    setRoomAktif(idAtauNama) {
      if (_ls) _ls.setItem(KUNCI_STORAGE.ROOM_AKTIF, idAtauNama);
    },

    // Nama folder room yang ada di akun MEGA ini (untuk memulihkan daftar room di perangkat baru/bersih)
    async daftarRoomDiCloud() {
      await this.pastikanTerhubung();
      const master = await this.dapatkanFolderMaster();
      return (master.children || [])
        .filter(c => c.directory && c.name && !String(c.name).startsWith('_'))
        .map(c => String(c.name));
    },

    // HANYA Host yang boleh membuat room
    async buatRoom(namaRoom) {
      const bersih = normalisasiNamaRoom(namaRoom);
      if (!bersih) throw new Error('Nama room tidak boleh kosong');

      await this.pastikanTerhubung();
      const folderMaster = await this.dapatkanFolderMaster();

      let folderRoom = folderMaster.find(bersih);
      if (!folderRoom) {
        folderRoom = await _storageInstance.mkdir({
          name: bersih,
          target: folderMaster
        });
      }

      const idRoom = 'room_' + Date.now();
      const objekRoom = {
        id: idRoom,
        nama: bersih,
        tipe: 'host', // PEMBUAT ROOM
        hostEmail: this.getEmail(),
        dibuat: Date.now()
      };

      const list = this.ambilSemuaRoom().filter(r => (r.nama || '').trim().toUpperCase() !== bersih);
      list.unshift(objekRoom);
      this.simpanSemuaRoom(list);
      this.setRoomAktif(objekRoom.id);

      return objekRoom;
    },

    /* Undangan v2: kode 5 huruf + tautan berkunci. Isi (email & sandi Host)
       disegel, jadi tautan saja tanpa kode tidak bisa dibuka. */
    async buatUndangan(namaAtauIdRoom) {
      const target = (namaAtauIdRoom || '').trim().toUpperCase();
      const r = this.ambilSemuaRoom().find(x => (x.nama || '').trim().toUpperCase() === target || x.id === target);
      if (!r) throw new Error('Room tidak ditemukan');
      if (r.tipe !== 'host') throw new Error('Hanya Pembuat Room (Host) yang memiliki hak membagikan undangan!');

      const kred = bacaKredensial();
      if (!kred) throw new Error('Kredensial Host tidak ditemukan. Login ulang ke MEGA.');

      // Pakai pasangan kode+tautan yang sama selama aplikasi terbuka supaya Host
      // tidak tertukar ketika menutup lalu membuka lagi dialog undangan. Cache
      // hanya di memori; tidak ada kredensial tambahan yang ditulis ke HP.
      const kunciCache = (r.id || r.nama) + '|' + (kred.email || '');
      const tersimpan = _undanganSesi.get(kunciCache);
      if (tersimpan && tersimpan.room === r.nama) return { ...tersimpan.hasil };

      const kode = kodeUndanganAcak();
      const kunci = b64urlDari(crypto.getRandomValues(new Uint8Array(16)));
      const isi = await segelUndangan({ v: 2, n: r.nama, e: kred.email, p: kred.password, t: Date.now() }, kode, kunci);
      const token = 'DKP2-' + isi;
      const dasar = location.origin + location.pathname;
      const link = dasar + '?undangan=' + encodeURIComponent(token) + '&kunci=' + encodeURIComponent(kunci);
      const hasil = { kode, kunci, token, link, linkQr: link + '&kode=' + encodeURIComponent(kode) };
      _undanganSesi.set(kunciCache, { room: r.nama, hasil });
      return { ...hasil };
    },

    normalisasiNamaRoom(nama) { return normalisasiNamaRoom(nama); },
    _bukaUndanganV3: bukaUndanganV3,

    // Anggota regu bergabung via link/QR undangan + kode 5 huruf
    async gabungRoom(inputUndangan, kodeAwal) {
      let raw = (inputUndangan || '').trim();
      if (!raw) throw new Error('Kode atau link undangan tidak boleh kosong');
      let kode = String(kodeAwal || '').trim().toUpperCase();
      let kunci = '';

      // Undangan ringkas v3: ...?u=<isi>[&k=KODE]
      const m3 = /[?&#]u=([A-Za-z0-9_-]+)/.exec(raw);
      if (m3 && !raw.includes('undangan=')) {
        const mk = /[?&#]k=([A-Za-z0-9]+)/.exec(raw);
        raw = 'DKP3.' + m3[1];
        kode = (mk ? mk[1] : kode).trim().toUpperCase();
      } else if (raw.includes('undangan=')) {
        try {
          const u = new URL(raw, location.origin);
          raw = u.searchParams.get('undangan') || raw;
          kunci = u.searchParams.get('kunci') || '';
          kode = (u.searchParams.get('kode') || kode).trim().toUpperCase();
        } catch(e) {
          const ambil = nama => {
            const m = new RegExp('[?&]' + nama + '=([^&]+)').exec(raw);
            return m ? decodeURIComponent(m[1]) : '';
          };
          raw = ambil('undangan') || raw;
          kunci = kunci || ambil('kunci');
          kode = kode || ambil('kode').toUpperCase();
        }
      }

      raw = decodeURIComponent(raw).trim();
      const data = await bongkarTiket(raw, kode, kunci);
      if (!data || !data.n) throw new Error('Format undangan tidak lengkap');

      const namaRoom = normalisasiNamaRoom(data.n);
      if (!namaRoom) throw new Error('Nama room pada undangan tidak valid');
      if (data.s) { try { localStorage.setItem('tr_tipe_tertunda', 'sudeska'); } catch (_) {} }
      let hostEmail = data.e || data.h || '';
      let tiketAuth = raw;

      const objekRoom = {
        id: 'room_join_' + Date.now(),
        nama: namaRoom,
        tipe: 'member', // ANGGOTA (Bukan Host)
        hostEmail: hostEmail,
        authTicket: tiketAuth,
        kodeUndangan: kode,
        kunciUndangan: kunci,
        dibuat: Date.now()
      };

      // Verifikasi awal ke akun Host. Kode salah harus ditolak, tetapi gangguan
      // sinyal tidak boleh menghalangi anggota menyimpan undangan.
      try {
        await dapatkanStorageHost(objekRoom);
      } catch(testErr) {
        if (/kode|sandi|tidak cocok|tidak valid|tidak lengkap/i.test(testErr.message || '')) throw testErr;
        console.warn('Verifikasi awal akun Host:', testErr);
      }

      const list = this.ambilSemuaRoom().filter(r => (r.nama || '').trim().toUpperCase() !== namaRoom);
      list.unshift(objekRoom);
      this.simpanSemuaRoom(list);
      this.setRoomAktif(objekRoom.id);

      return objekRoom;
    },

    // HANYA Host yang berhak menghapus room; Anggota hanya 'keluar' dari room
    hapusRoom(idAtauNama) {
      let list = this.ambilSemuaRoom();
      const target = list.find(r => r.id === idAtauNama || r.nama === idAtauNama);
      if (!target) return;

      list = list.filter(r => r.id !== idAtauNama && r.nama !== idAtauNama);
      this.simpanSemuaRoom(list);
      this._lupakanDiRegistri(target.nama);
      this._lupakanDiRegistri(idAtauNama);
      _undanganSesi.clear();   // undangan room yang dihapus tidak dipakai lagi
      const aktif = this.getRoomAktif();
      if (aktif && (aktif.id === idAtauNama || aktif.nama === idAtauNama)) {
        this.setRoomAktif(list.length > 0 ? list[0].id : '');
      }
    },

    // Cek apakah room tertentu punya otorisasi upload ke Cloud miliknya sendiri.
    // Room lokal tidak pernah diunggah; room host lain hanya lewat tiket undangan.
    bisaUpload(namaAtauIdRoom) {
      const target = (namaAtauIdRoom || '').trim().toUpperCase();
      const list = this.ambilSemuaRoom();
      const r = (target ? list.find(x => (x.nama || '').trim().toUpperCase() === target || x.id === target) : null) || this.getRoomAktif();
      if (!r) return false;
      if (r.tipe === 'local' || String(r.nama || '').trim().toUpperCase() === 'LOKAL') return false;
      if (r.authTicket) return true;
      if (!this.punyaSesi()) return false;
      if (r.tipe === 'host') return !r.hostEmail || r.hostEmail === this.getEmail();
      return false;
    },

    // -------------------------------------------------------------
    // PENGUNGGAHAN FOTO (Mendukung Anggota Tanpa Akun MEGA Sendiri)
    // -------------------------------------------------------------

    async unggahFoto(foto) {
      const namaFotoRoom = (foto.room || '').trim().toUpperCase();
      const listRoom = this.ambilSemuaRoom();
      const roomAktif = listRoom.find(r => (r.nama || '').trim().toUpperCase() === namaFotoRoom || r.id === foto.room) || this.getRoomAktif();
      const namaRoom = (namaFotoRoom || (roomAktif ? roomAktif.nama : 'UMUM')).toUpperCase();

      let storageUntukUpload = null;

      // PENTING: untuk room yang diikuti via undangan (punya authTicket), data HARUS
      // masuk ke akun HOST room — bukan akun MEGA pribadi perangkat. Kalau tidak,
      // upload anggota mendarat di akun pribadinya & admin room tidak melihatnya.
      if (roomAktif && roomAktif.authTicket) {
        storageUntukUpload = await dapatkanStorageHost(roomAktif);
      }
      // Room milik sendiri (host) / tanpa tiket: pakai sesi MEGA perangkat ini.
      else if (this.punyaSesi()) {
        await this.pastikanTerhubung();
        storageUntukUpload = _storageInstance;
      }

      if (!storageUntukUpload) {
        throw new Error('Belum terhubung ke Cloud. Minta link undangan dari Host atau login akun MEGA di Setelan.');
      }

      // Format nama berkas cerdas: [KODE_ROOM]_[ID_USER]_[NO_URUT]_[LAT]_[LON].jpg
      let namaBerkas = foto.namaBerkas;
      if (!namaBerkas) {
        const idUser = (foto.userId || foto.nama || 'USER').trim().replace(/\s+/g, '_').replace(/[^\w-]/g, '').toUpperCase();
        const noUrutStr = String(foto.noUrut || 1).padStart(3, '0');
        let koordStr = '';
        if (foto.lat != null && foto.lon != null) {
          koordStr = `_${Number(foto.lat).toFixed(5)}_${Number(foto.lon).toFixed(5)}`;
        }
        namaBerkas = `${namaRoom}_${idUser}_${noUrutStr}${koordStr}.jpg`;
      }

      const bytes = dataUrlKeUint8Array(foto.dataUrl);

      // Caching folder room agar tidak re-query setiap foto
      const master = await this.dapatkanFolderMaster(storageUntukUpload);
      let storageCache = _targetFolderCache.get(storageUntukUpload);
      if (!storageCache) {
        storageCache = new Map();
        _targetFolderCache.set(storageUntukUpload, storageCache);
      }

      let targetFolder = storageCache.get(namaRoom);
      if (!targetFolder) {
        targetFolder = master.find(namaRoom);
        if (!targetFolder) {
          targetFolder = await storageUntukUpload.mkdir({ name: namaRoom, target: master });
        }
        if (targetFolder) storageCache.set(namaRoom, targetFolder);
      }

      if (!targetFolder) {
        throw new Error('Gagal menyiapkan folder room di akun MEGA');
      }

      // Subfolder per petugas di dalam folder room
      const namaFolderUser = (foto.userId || foto.nama || 'USER').trim().replace(/\s+/g, '_').replace(/[^\w-]/g, '').toUpperCase() || 'USER';
      const kunciFolderUser = 'user:' + namaRoom + '/' + namaFolderUser;
      let userFolder = storageCache.get(kunciFolderUser);
      if (!userFolder) {
        userFolder = targetFolder.find(namaFolderUser);
        if (!userFolder) {
          userFolder = await storageUntukUpload.mkdir({ name: namaFolderUser, target: targetFolder });
        }
        if (userFolder) storageCache.set(kunciFolderUser, userFolder);
      }
      if (!userFolder) {
        throw new Error('Gagal menyiapkan folder petugas di akun MEGA');
      }

      // --- ANTI-DUPLIKAT ---
      // Sebelum mengunggah, periksa apakah berkas dengan nama yang sama sudah ada
      // di folder petugas. Bila ukurannya sama (toleransi kecil karena pembulatan),
      // foto dianggap SUDAH terkirim: tidak diunggah ulang. Ini mencegah duplikat
      // akibat retry, jam ganda, unggahan ganda, maupun nomor urut yang dipakai ulang.
      let namaFinal = namaBerkas;
      const sudahAda = (userFolder.children || []).find(x => !x.directory && x.name === namaBerkas);
      if (sudahAda) {
        const ukuranLama = Number(sudahAda.size || 0);
        const ukuranBaru = bytes.byteLength;
        // Hanya ukuran yang SAMA PERSIS yang dianggap kiriman ulang. Toleransi
        // 2% dulu bisa membuang foto petugas lain yang namanya kebetulan sama.
        if (ukuranLama === ukuranBaru) {
          let linkLama = `https://mega.nz/#${sudahAda.nodeId || ''}`;
          if (typeof sudahAda.link === 'function') {
            try { linkLama = await withTimeout(sudahAda.link(), 2000, linkLama); } catch (e) {}
          }
          return {
            ok: true,
            dilewati: true,
            namaBerkas: namaBerkas,
            linkDrive: linkLama,
            ukuran: ukuranLama || ukuranBaru
          };
        }
        // Nama sama tetapi isi berbeda (nomor urut dipakai ulang untuk foto lain):
        // beri akhiran unik agar foto lama tidak tertimpa / tercampur.
        namaFinal = namaBerkas.replace(/\.(\w+)$/, '_' + String(Date.now()).slice(-6) + '.$1');
      }

      // Upload file ke folder target dengan penanganan error stream langsung
      let uploadAction;
      try {
        uploadAction = userFolder.upload({
          name: namaFinal,
          size: bytes.byteLength
        }, bytes);
      } catch (syncErr) {
        throw new Error(petakanErrorMega(syncErr));
      }

      let uploadedFile;
      try {
        const uploadPromise = new Promise((resolve, reject) => {
          uploadAction.on('error', err => reject(err));
          uploadAction.complete.then(resolve).catch(reject);
        });

        uploadedFile = await withTimeout(
          uploadPromise,
          60000,
          'Unggahan foto timeout (60s) — periksa koneksi internet.'
        );
      } catch(upErr) {
        throw new Error(petakanErrorMega(upErr));
      }

      // Catat ke indeks petugas (ditulis per sesi lewat tulisIndeks()).
      try {
        const th = await bikinThumb(foto.dataUrl);
        _indeksTertunda.push({
          folder: userFolder,
          entri: {
            f: namaFinal,
            no: foto.noUrut || 1,
            lat: foto.lat != null ? Number(foto.lat) : null,
            lon: foto.lon != null ? Number(foto.lon) : null,
            ts: foto.ts || Date.now(),
            c: foto.catatan || '',
            nm: foto.nama || namaFolderUser,
            th
          }
        });
      } catch (e) { /* indeks opsional; foto sudah terunggah */ }

      // Link publik instan: nodeId fallback cepat agar antrean tidak tertahan
      let linkPublik = `https://mega.nz/#${(uploadedFile && uploadedFile.nodeId) ? uploadedFile.nodeId : ''}`;
      if (uploadedFile && typeof uploadedFile.link === 'function') {
        try {
          linkPublik = await withTimeout(uploadedFile.link(), 2000, linkPublik);
        } catch(e) {}
      }

      return {
        ok: true,
        namaBerkas: namaFinal,
        linkDrive: linkPublik,
        ukuran: bytes.byteLength
      };
    },

    // Tulis _indeks.json di tiap folder petugas (gabung dengan isi lama). Aman dipanggil
    // berulang; entri yang gagal ditulis dikembalikan ke antrean untuk dicoba lagi.
    async tulisIndeks() {
      const antre = _indeksTertunda.splice(0);
      if (!antre.length) return;
      const kelompok = new Map();
      antre.forEach(a => {
        if (!kelompok.has(a.folder)) kelompok.set(a.folder, []);
        kelompok.get(a.folder).push(a.entri);
      });
      for (const [folder, entri] of kelompok) {
        try {
          const lama = (folder.children || []).find(x => !x.directory && x.name === '_indeks.json');
          let isi = [];
          if (lama) {
            const buf = await withTimeout(lama.downloadBuffer(), 30000, 'Indeks lama tidak terbaca');
            const j = JSON.parse(new TextDecoder().decode(buf));
            if (Array.isArray(j.foto)) isi = j.foto;
          }
          const peta = new Map(isi.map(x => [x.f, x]));
          entri.forEach(e => peta.set(e.f, e));
          const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, foto: Array.from(peta.values()) }));
          const aksi = folder.upload({ name: '_indeks.json', size: bytes.byteLength }, bytes);
          await withTimeout(new Promise((res, rej) => {
            aksi.on('error', rej);
            aksi.complete.then(res).catch(rej);
          }), 60000, 'Indeks timeout');
          if (lama) { try { await lama.delete(true); } catch (e) {} }
        } catch (e) {
          console.warn('Indeks petugas gagal ditulis, dicoba lagi nanti:', e);
          entri.forEach(en => _indeksTertunda.push({ folder, entri: en }));
        }
      }
    },

    // -------------------------------------------------------------
    // VIDEO KEGIATAN (klip maks 10 detik) → <ROOM>/VIDEO/<PETUGAS>/ + indeks
    // -------------------------------------------------------------

    // Tulis/gabung _video.json di folder VIDEO room agar admin (spacedkpoint)
    // dapat membaca daftar klip tanpa memindai subfolder.
    async _tulisIndeksVideo(folderVideo, entri) {
      try {
        const lama = (folderVideo.children || []).find(x => !x.directory && x.name === '_video.json');
        let isi = [];
        if (lama) {
          try {
            const buf = await withTimeout(lama.downloadBuffer(), 30000, 'Indeks video lama tidak terbaca');
            const j = JSON.parse(new TextDecoder().decode(buf));
            if (Array.isArray(j.video)) isi = j.video;
          } catch (e) {}
        }
        const peta = new Map(isi.map(x => [x.f, x]));
        peta.set(entri.f, entri);
        const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, video: Array.from(peta.values()) }));
        const aksi = folderVideo.upload({ name: '_video.json', size: bytes.byteLength }, bytes);
        await withTimeout(new Promise((res, rej) => { aksi.on('error', rej); aksi.complete.then(res).catch(rej); }), 60000, 'Indeks video timeout');
        if (lama) { try { await lama.delete(true); } catch (e) {} }
      } catch (e) {
        // Indeks opsional: klip sudah terunggah walau indeks gagal.
        console.warn('Indeks video gagal ditulis:', e);
      }
    },

    async unggahVideo(klip) {
      const nama = (klip.room || '').trim().toUpperCase() || 'UMUM';
      const { storage } = await this._storageRoom(nama);
      if (!storage) throw new Error('Belum terhubung ke Cloud room. Login MEGA / pakai undangan Host.');
      if (!klip || !klip.blob) throw new Error('Berkas video tidak ada');

      const master = await this.dapatkanFolderMaster(storage);
      let folderRoom = master.find(nama);
      if (!folderRoom) folderRoom = await storage.mkdir({ name: nama, target: master });
      if (!folderRoom) throw new Error('Folder room tidak tersedia di MEGA');

      let folderVideo = folderRoom.find('VIDEO');
      if (!folderVideo) folderVideo = await storage.mkdir({ name: 'VIDEO', target: folderRoom });
      if (!folderVideo) throw new Error('Folder VIDEO tidak bisa dibuat di MEGA');

      const idUser = (klip.namaPetugas || klip.userId || 'USER').trim().replace(/\s+/g, '_').replace(/[^\w-]/g, '').toUpperCase() || 'USER';
      let folderUser = folderVideo.find(idUser);
      if (!folderUser) folderUser = await storage.mkdir({ name: idUser, target: folderVideo });
      if (!folderUser) throw new Error('Folder petugas video tidak bisa dibuat');

      const bytes = new Uint8Array(await klip.blob.arrayBuffer());
      const namaBerkas = klip.nama || `${nama}_${idUser}_${Date.now()}.mp4`;
      const aksi = folderUser.upload({ name: namaBerkas, size: bytes.byteLength }, bytes);
      try {
        await withTimeout(new Promise((res, rej) => {
          aksi.on('error', rej);
          aksi.complete.then(res).catch(rej);
        }), 180000, 'Unggahan video timeout (3 menit) — periksa koneksi internet.');
      } catch (e) {
        throw new Error(petakanErrorMega(e));
      }

      await this._tulisIndeksVideo(folderVideo, {
        f: namaBerkas,
        u: idUser,
        ts: klip.ts || Date.now(),
        d: Math.round(klip.durasi || 0),
        uk: bytes.byteLength,
        lat: klip.lat != null ? Number(klip.lat) : null,
        lon: klip.lon != null ? Number(klip.lon) : null,
        room: nama
      });

      return { ok: true, namaBerkas, ukuran: bytes.byteLength };
    },

    // -------------------------------------------------------------
    // DATA SPASIAL ROOM (KML dibagikan Host → tampil otomatis di Anggota)
    // Disimpan sebagai _spasial.json di folder room. Read-only bagi anggota.
    // -------------------------------------------------------------

    // Resolusi storage untuk sebuah room: sesi sendiri (host) atau tiket undangan (anggota)
    async _storageRoom(namaRoom) {
      const nama = (namaRoom || '').trim().toUpperCase();
      const roomAktif = this.ambilSemuaRoom().find(r => (r.nama || '').trim().toUpperCase() === nama) || this.getRoomAktif();
      // Prioritaskan tiket room (undangan) agar data masuk ke akun HOST room, bukan akun pribadi.
      if (roomAktif && roomAktif.authTicket) { return { storage: await dapatkanStorageHost(roomAktif), roomAktif }; }
      if (this.punyaSesi()) { await this.pastikanTerhubung(); return { storage: _storageInstance, roomAktif }; }
      return { storage: null, roomAktif };
    },

    // Host mengunggah kumpulan lapisan KML ke folder room (teks KML kecil, 1 berkas)
    async unggahSpasial(namaRoom, daftarLapisan) {
      const nama = (namaRoom || '').trim().toUpperCase();
      if (!nama) throw new Error('Nama room kosong');
      const { storage } = await this._storageRoom(nama);
      if (!storage) throw new Error('Belum terhubung ke Cloud room. Login MEGA / pakai undangan Host.');

      const master = await this.dapatkanFolderMaster(storage);
      let folderRoom = master.find(nama);
      if (!folderRoom) folderRoom = await storage.mkdir({ name: nama, target: master });
      if (!folderRoom) throw new Error('Folder room tidak tersedia di MEGA');

      const lapisan = [];
      const namaRasterBaru = [];
      for (const l of (daftarLapisan || [])) {
        if (l && l.tipe === 'raster') {
          // Raster dibagikan sebagai berkas gambar di folder room, bukan teks.
          if (!l.dataUrl) continue;
          const idAman = String(l.id || ('rast_' + Date.now())).replace(/[^\w.-]/g, '_');
          const namaBerkas = '_raster_' + idAman + '.jpg';
          const bytes = dataUrlKeUint8Array(l.dataUrl);
          const lamaR = (folderRoom.children || []).find(x => !x.directory && x.name === namaBerkas);
          const aksiR = folderRoom.upload({ name: namaBerkas, size: bytes.byteLength }, bytes);
          await withTimeout(new Promise((res, rej) => { aksiR.on('error', rej); aksiR.complete.then(res).catch(rej); }), 120000, 'Unggah raster timeout');
          if (lamaR) { try { await lamaR.delete(true); } catch (e) {} }
          namaRasterBaru.push(namaBerkas);
          lapisan.push({
            id: l.id, tipe: 'raster', nama: l.nama || 'Peta Raster',
            namaBerkas, bounds: l.bounds || null,
            opasitas: l.opasitas != null ? Number(l.opasitas) : 0.75,
            zIndex: l.zIndex || 1, ts: l.ts || Date.now()
          });
        } else if (l && l.kmlText) {
          lapisan.push({
            id: l.id, nama: l.nama, warna: l.warna || '#2E7D32',
            labelCol: l.labelCol || 'name', kmlText: l.kmlText, ts: l.ts || Date.now()
          });
        }
      }
      // Berkas raster yang sudah tidak dibagikan dibuang agar folder room tidak menumpuk.
      for (const f of (folderRoom.children || [])) {
        if (!f.directory && /^_raster_/.test(f.name) && namaRasterBaru.indexOf(f.name) === -1) {
          try { await f.delete(true); } catch (e) {}
        }
      }

      const bundel = {
        v: 2,
        diperbarui: Date.now(),
        oleh: this.getEmail() || 'host',
        lapisan
      };
      const bytes = new TextEncoder().encode(JSON.stringify(bundel));
      const lama = (folderRoom.children || []).find(x => !x.directory && x.name === '_spasial.json');
      const aksi = folderRoom.upload({ name: '_spasial.json', size: bytes.byteLength }, bytes);
      await withTimeout(new Promise((res, rej) => { aksi.on('error', rej); aksi.complete.then(res).catch(rej); }), 60000, 'Unggah spasial timeout');
      if (lama) { try { await lama.delete(true); } catch (e) {} }
      return { ok: true, jumlah: bundel.lapisan.length };
    },

    // Tarik KML bersama yang ditulis admin via desktop (space) ke folder GLOBAL
    // DKPOINT_DOKUMENTASI/_peta/*.kml. Tampil untuk semua anggota yang punya akses MEGA room.
    async tarikPetaBersama(namaRoom) {
      const nama = (namaRoom || '').trim().toUpperCase();
      if (!nama) return [];
      const { storage } = await this._storageRoom(nama);
      if (!storage) return [];
      const master = await this.dapatkanFolderMaster(storage);
      const folderRoom = master.find(nama);
      if (!folderRoom || !folderRoom.children) return [];
      const folderPeta = folderRoom.children.find(n => n.directory && n.name === '_peta');  // PER-ROOM: <ROOM>/_peta
      if (!folderPeta || !folderPeta.children) return [];
      const files = folderPeta.children.filter(x => !x.directory && /\.(kml|geojson)$/i.test(x.name));
      const hasil = [];
      for (const f of files) {
        try {
          const buf = await withTimeout(f.downloadBuffer(), 30000, 'Tarik KML admin timeout');
          const teks = new TextDecoder().decode(buf);
          if (teks && (teks.includes('<kml') || teks.includes('FeatureCollection'))) {
            hasil.push({ id: f.name, nama: f.name.replace(/\.(kml|geojson)$/i, ''), kmlText: teks });
          }
        } catch (e) { /* lewati berkas rusak */ }
      }
      return hasil;
    },

    // Host/Anggota menarik lapisan KML yang dibagikan di room (return array, [] bila kosong)
    async tarikSpasial(namaRoom) {
      const nama = (namaRoom || '').trim().toUpperCase();
      if (!nama) return [];
      const { storage } = await this._storageRoom(nama);
      if (!storage) return [];
      const master = await this.dapatkanFolderMaster(storage);
      const folderRoom = master.find(nama);
      if (!folderRoom || !folderRoom.children) return [];
      const berkas = folderRoom.children.find(x => !x.directory && x.name === '_spasial.json');
      if (!berkas) return [];
      try {
        const buf = await withTimeout(berkas.downloadBuffer(), 30000, 'Tarik spasial timeout');
        const j = JSON.parse(new TextDecoder().decode(buf));
        const daftar = Array.isArray(j.lapisan) ? j.lapisan : [];
        const keDataUrl = (bytes) => {
          let bin = '';
          const potong = 0x8000;
          for (let i = 0; i < bytes.length; i += potong) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + potong));
          }
          return 'data:image/jpeg;base64,' + btoa(bin);
        };
        // Raster: unduh berkas gambar dari folder room lalu jadikan data URL.
        for (const l of daftar) {
          if (!l || l.tipe !== 'raster' || !l.namaBerkas) continue;
          const f = (folderRoom.children || []).find(x => !x.directory && x.name === l.namaBerkas);
          if (!f) continue;
          try {
            const b = await withTimeout(f.downloadBuffer(), 120000, 'Tarik raster timeout');
            l.dataUrl = keDataUrl(new Uint8Array(b));
          } catch (e) { console.warn('Gagal menarik raster room:', e); }
        }
        return daftar;
      } catch (e) { console.warn('Gagal menarik spasial room:', e); return []; }
    },

    // -------------------------------------------------------------
    // CEKLIST LOKASI ROOM (Host buat daftar, anggota ceklist bersama)
    // Definisi: _ceklist.json  ·  Progres per-anggota: _ceklist_<USERID>.json
    // -------------------------------------------------------------

    async unggahCeklistDef(namaRoom, def) {
      const nama = (namaRoom || '').trim().toUpperCase();
      if (!nama) throw new Error('Nama room kosong');
      const { storage } = await this._storageRoom(nama);
      if (!storage) throw new Error('Belum terhubung ke Cloud. Login MEGA / pakai undangan Host.');
      const master = await this.dapatkanFolderMaster(storage);
      let folderRoom = master.find(nama);   // PER-ROOM: <ROOM>/_ceklist.json
      if (!folderRoom) folderRoom = await storage.mkdir({ name: nama, target: master });
      if (!folderRoom) throw new Error('Folder room tidak tersedia di MEGA');
      const payload = {
        v: 1, judul: (def && def.judul) || 'Ceklist Lokasi',
        diperbarui: Date.now(), oleh: this.getEmail() || 'host',
        items: ((def && def.items) || []).map((it, i) => {
          const o = { no: it.no != null ? it.no : i + 1, nama: String(it.nama || '').slice(0, 200) };
          if (it.tipe && it.latlngs) { o.tipe = it.tipe; o.latlngs = it.latlngs; }  // geometri untuk status di peta
          return o;
        })
      };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      const lama = (folderRoom.children || []).find(x => !x.directory && x.name === '_ceklist.json');
      const aksi = folderRoom.upload({ name: '_ceklist.json', size: bytes.byteLength }, bytes);
      await withTimeout(new Promise((res, rej) => { aksi.on('error', rej); aksi.complete.then(res).catch(rej); }), 60000, 'Unggah ceklist timeout');
      if (lama) { try { await lama.delete(true); } catch (e) {} }
      return { ok: true, jumlah: payload.items.length };
    },

    async tarikCeklistDef(namaRoom) {
      const nama = (namaRoom || '').trim().toUpperCase();
      if (!nama) return null;
      const { storage } = await this._storageRoom(nama);
      if (!storage) return null;
      const master = await this.dapatkanFolderMaster(storage);
      const folderRoom = master.find(nama);   // PER-ROOM
      if (!folderRoom || !folderRoom.children) return null;
      const berkas = folderRoom.children.find(x => !x.directory && x.name === '_ceklist.json');
      if (!berkas) return null;
      try {
        const buf = await withTimeout(berkas.downloadBuffer(), 30000, 'Tarik ceklist timeout');
        return JSON.parse(new TextDecoder().decode(buf));
      } catch (e) { console.warn('tarikCeklistDef:', e); return null; }
    },

    async simpanProgresCeklist(namaRoom, userId, nama, selesai) {
      const room = (namaRoom || '').trim().toUpperCase();
      if (!room) throw new Error('Nama room kosong');
      const uid = String(userId || 'USER').trim().replace(/\s+/g, '_').replace(/[^\w-]/g, '').toUpperCase() || 'USER';
      const { storage } = await this._storageRoom(room);
      if (!storage) throw new Error('Belum terhubung ke Cloud.');
      const master = await this.dapatkanFolderMaster(storage);
      let folderRoom = master.find(room);   // PER-ROOM
      if (!folderRoom) folderRoom = await storage.mkdir({ name: room, target: master });
      const payload = {
        v: 1, userId: uid, nama: nama || uid, diperbarui: Date.now(),
        selesai: (selesai || []).map(s => ({ no: Number(s.no), ts: s.ts || Date.now() }))
      };
      const fn = '_ceklist_' + uid + '.json';
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      const lama = (folderRoom.children || []).find(x => !x.directory && x.name === fn);
      const aksi = folderRoom.upload({ name: fn, size: bytes.byteLength }, bytes);
      await withTimeout(new Promise((res, rej) => { aksi.on('error', rej); aksi.complete.then(res).catch(rej); }), 60000, 'Unggah progres timeout');
      if (lama) { try { await lama.delete(true); } catch (e) {} }
      return { ok: true };
    },

    async tarikProgresCeklist(namaRoom) {
      const room = (namaRoom || '').trim().toUpperCase();
      if (!room) return [];
      const { storage } = await this._storageRoom(room);
      if (!storage) return [];
      const master = await this.dapatkanFolderMaster(storage);
      const folderRoom = master.find(room);   // PER-ROOM
      if (!folderRoom || !folderRoom.children) return [];
      const files = folderRoom.children.filter(x => !x.directory && /^_ceklist_.+\.json$/i.test(x.name));
      const hasil = [];
      for (const f of files) {
        try {
          const buf = await withTimeout(f.downloadBuffer(), 30000, 'Tarik progres timeout');
          const j = JSON.parse(new TextDecoder().decode(buf));
          if (j && j.userId) hasil.push({ userId: j.userId, nama: j.nama || j.userId, selesai: Array.isArray(j.selesai) ? j.selesai : [] });
        } catch (e) { /* lewati file rusak */ }
      }
      return hasil;
    },

    // -------------------------------------------------------------
    // BERKAS JSON ROOM UMUM (dipakai Titik Rencana: _tr_rencana.json, _tr_keputusan.json,
    // _tr_progres_<ID>.json). Satu berkas ditimpa utuh; berkas lama dihapus setelah unggah sukses.
    // -------------------------------------------------------------
    // Daftar berkas MEGA di HP bisa basi (koneksi pembaruan putus saat aplikasi di latar).
    // Muat ulang dari server, paling sering sekali per 15 detik per akun.
    async _segarkanStorage(storage) {
      if (!storage || typeof storage.reload !== 'function') return false;
      const t = storage.__tsSegar || 0;
      if (Date.now() - t < 15000) return false;
      storage.__tsSegar = Date.now();
      try { await withTimeout(new Promise((res, rej) => storage.reload(true, e => e ? rej(e) : res())), 45000, 'Muat ulang daftar berkas MEGA timeout'); return true; }
      catch (e) { console.warn('Segarkan storage:', e); return false; }
    },

    async _folderRoomJson(namaRoom, buat, segarkan) {
      const room = (namaRoom || '').trim().toUpperCase();
      if (!room) return null;
      const { storage } = await this._storageRoom(room);
      if (!storage) return null;
      if (segarkan) await this._segarkanStorage(storage);
      const master = await this.dapatkanFolderMaster(storage);
      let fr = master.find(room);
      if (!fr && !buat && !segarkan && await this._segarkanStorage(storage)) {
        const m2 = await this.dapatkanFolderMaster(storage);
        fr = m2.find(room);
      }
      if (!fr && buat) fr = await storage.mkdir({ name: room, target: master });
      return fr || null;
    },

    async unggahJsonRoom(namaRoom, namaBerkas, obj) {
      if (!/^_[\w.-]+\.json$/.test(namaBerkas)) throw new Error('Nama berkas tidak sah');
      const fr = await this._folderRoomJson(namaRoom, true);
      if (!fr) throw new Error('Belum terhubung ke Cloud.');
      const bytes = new TextEncoder().encode(JSON.stringify(obj));
      const lama = (fr.children || []).find(x => !x.directory && x.name === namaBerkas);
      const aksi = fr.upload({ name: namaBerkas, size: bytes.byteLength }, bytes);
      await withTimeout(new Promise((res, rej) => { aksi.on('error', rej); aksi.complete.then(res).catch(rej); }), 60000, 'Unggah ' + namaBerkas + ' timeout');
      if (lama) { try { await lama.delete(true); } catch (e) {} }
      return { ok: true };
    },

    async tarikJsonRoom(namaRoom, namaBerkas, segarkan) {
      let fr = await this._folderRoomJson(namaRoom, false, segarkan);
      if (!fr || !fr.children) return null;
      let f = fr.children.find(x => !x.directory && x.name === namaBerkas);
      if (!f && !segarkan) {   // berkas baru dari admin belum terlihat: muat ulang sekali
        fr = await this._folderRoomJson(namaRoom, false, true);
        f = fr && fr.children && fr.children.find(x => !x.directory && x.name === namaBerkas);
      }
      if (!f) return null;
      try { return JSON.parse(new TextDecoder().decode(await withTimeout(f.downloadBuffer(), 30000, 'Tarik ' + namaBerkas + ' timeout'))); }
      catch (e) { console.warn('tarikJsonRoom:', namaBerkas, e); return null; }
    },

    // Seperti tarikJsonRoom, tetapi galat unduh dilempar (null hanya bila berkas memang tidak ada).
    // Keterangan untuk layar SUDESKA saat rencana tidak ditemukan.
    async diagnosaRoom(namaRoom) {
      const room = (namaRoom || '').trim().toUpperCase();
      const { storage, roomAktif } = await this._storageRoom(room);
      if (!storage) return 'HP ini belum terhubung ke akun MEGA pemilik room (gabung lewat undangan).';
      const master = await this.dapatkanFolderMaster(storage);
      const fr = master.find(room);
      const akun = (roomAktif && roomAktif.hostEmail) || this.getEmail() || 'akun ini';
      if (!fr) return 'Folder room ' + room + ' tidak ditemukan di MEGA ' + akun + '.';
      const ada = (fr.children || []).filter(x => !x.directory && /^_tr_/.test(x.name)).map(x => x.name);
      return ada.length ? 'Berkas di room: ' + ada.join(', ') + '.' : 'Folder room ada di MEGA ' + akun + ', tetapi rencana SUDESKA belum diterbitkan ke room ini.';
    },

    async tarikJsonRoomKetat(namaRoom, namaBerkas) {
      const fr = await this._folderRoomJson(namaRoom, false);
      if (!fr || !fr.children) throw new Error('Folder room tidak terbaca');
      const f = fr.children.find(x => !x.directory && x.name === namaBerkas);
      if (!f) return null;
      return JSON.parse(new TextDecoder().decode(await withTimeout(f.downloadBuffer(), 30000, 'Tarik ' + namaBerkas + ' timeout')));
    },

    async tarikJsonRoomPola(namaRoom, pola) {
      const fr = await this._folderRoomJson(namaRoom, false);
      if (!fr || !fr.children) return [];
      const hasil = [];
      for (const f of fr.children.filter(x => !x.directory && pola.test(x.name))) {
        try { hasil.push({ nama: f.name, isi: JSON.parse(new TextDecoder().decode(await withTimeout(f.downloadBuffer(), 30000, 'Tarik ' + f.name + ' timeout'))) }); }
        catch (e) { /* lewati berkas rusak */ }
      }
      return hasil;
    },

    // Registrasi anggota: ditulis saat login/sync agar admin melihat yang sudah
    // GABUNG room (via QR/kode) walau belum mengunggah foto. Berkas: _anggota_<UID>.json
    async daftarkanAnggota(namaRoom, userId, nama) {
      const room = (namaRoom || '').trim().toUpperCase();
      if (!room) return;
      const uid = String(userId || nama || 'USER').trim().replace(/\s+/g, '_').replace(/[^\w-]/g, '').toUpperCase() || 'USER';
      const { storage } = await this._storageRoom(room);
      if (!storage) return;
      const master = await this.dapatkanFolderMaster(storage);
      let folderRoom = master.find(room);
      if (!folderRoom) folderRoom = await storage.mkdir({ name: room, target: master });
      if (!folderRoom) return;
      const fn = '_anggota_' + uid + '.json';
      let bergabung = Date.now();
      const lama = (folderRoom.children || []).find(x => !x.directory && x.name === fn);
      if (lama) {
        try {
          const j = JSON.parse(new TextDecoder().decode(await lama.downloadBuffer()));
          bergabung = j.bergabung || bergabung;
          // Hemat kuota: lewati bila nama sama & baru diperbarui < 6 jam lalu
          if (j.nama === (nama || uid) && (Date.now() - (j.terakhir || 0) < 6 * 3600e3)) return;
        } catch (_) {}
      }
      const payload = { v: 1, userId: uid, nama: nama || uid, bergabung, terakhir: Date.now() };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      const aksi = folderRoom.upload({ name: fn, size: bytes.byteLength }, bytes);
      await withTimeout(new Promise((res, rej) => { aksi.on('error', rej); aksi.complete.then(res).catch(rej); }), 60000, 'Daftar anggota timeout');
      if (lama) { try { await lama.delete(true); } catch (_) {} }
    },

    // Baca anggota yang sudah terdaftar (gabung) di room
    async tarikDaftarAnggota(namaRoom) {
      const room = (namaRoom || '').trim().toUpperCase();
      if (!room) return [];
      const { storage } = await this._storageRoom(room);
      if (!storage) return [];
      const master = await this.dapatkanFolderMaster(storage);
      const folderRoom = master.find(room);
      if (!folderRoom || !folderRoom.children) return [];
      const files = folderRoom.children.filter(x => !x.directory && /^_anggota_.+\.json$/i.test(x.name));
      const out = [];
      for (const f of files) {
        try {
          const j = JSON.parse(new TextDecoder().decode(await f.downloadBuffer()));
          if (j && j.userId) out.push({ userId: j.userId, nama: j.nama || j.userId, bergabung: j.bergabung, terakhir: j.terakhir });
        } catch (_) {}
      }
      return out;
    },

    // -------------------------------------------------------------
    // FITUR HOST: REKAP TIM & DAFTAR ANGGOTA DARI CLOUD MEGA
    // -------------------------------------------------------------

    // Membaca daftar anggota regu yang sudah menyetorkan foto ke room Host
    async ambilDaftarAnggota(namaRoom) {
      await this.pastikanTerhubung();
      const master = await this.dapatkanFolderMaster();
      const folderRoom = master.find(namaRoom.toUpperCase());
      if (!folderRoom || !folderRoom.children) return [];

      const stats = {};
      kumpulkanBerkasRoom(folderRoom).forEach(file => {
        if (!file.name || !file.name.endsWith('.jpg')) return;
        const { id, nama } = uraiPetugasDariBerkas(file.name);
        if (!stats[id]) {
          stats[id] = { id, nama, jumlahFoto: 0, terakhirTs: 0 };
        }
        stats[id].jumlahFoto++;
        const ts = file.timestamp ? file.timestamp * 1000 : Date.now();
        if (ts > stats[id].terakhirTs) stats[id].terakhirTs = ts;
      });

      return Object.values(stats).sort((a, b) => b.jumlahFoto - a.jumlahFoto);
    },

    // Membaca statistik seluruh pengguna/petugas dari seluruh room di folder master MEGA
    async ambilSemuaPengguna() {
      await this.pastikanTerhubung();
      const master = await this.dapatkanFolderMaster();
      if (!master || !master.children) return { totalPengguna: 0, totalFoto: 0, daftar: [] };

      const stats = {};
      let totalFoto = 0;

      master.children.forEach(item => {
        if (!item.children) return;
        const namaRoom = item.name;

        kumpulkanBerkasRoom(item).forEach(file => {
          if (!file.name || !file.name.endsWith('.jpg')) return;
          totalFoto++;
          const { id, nama } = uraiPetugasDariBerkas(file.name);

          if (!stats[id]) {
            stats[id] = {
              nama,
              rooms: new Set(),
              jumlahFoto: 0,
              terakhirTs: 0
            };
          }

          stats[id].rooms.add(namaRoom);
          stats[id].jumlahFoto++;
          const ts = file.timestamp ? file.timestamp * 1000 : (file.mtime ? new Date(file.mtime).getTime() : Date.now());
          if (ts > stats[id].terakhirTs) stats[id].terakhirTs = ts;
        });
      });

      const daftar = Object.values(stats).map(s => ({
        nama: s.nama,
        rooms: Array.from(s.rooms).join(', '),
        jumlahFoto: s.jumlahFoto,
        terakhirTs: s.terakhirTs,
        terakhirAktif: s.terakhirTs ? new Date(s.terakhirTs).toLocaleString('id-ID') : '—'
      })).sort((a, b) => b.jumlahFoto - a.jumlahFoto);

      return {
        totalPengguna: daftar.length,
        totalFoto,
        daftar
      };
    },

    // Host menarik seluruh berkas foto anggota dari folder MEGA ke memori/rekapan
    async tarikFotoRoom(namaRoom) {
      await this.pastikanTerhubung();
      const master = await this.dapatkanFolderMaster();
      const folderRoom = master.find(namaRoom.toUpperCase());
      if (!folderRoom || !folderRoom.children) return [];

      const hasil = [];
      kumpulkanBerkasRoom(folderRoom).forEach(file => {
        if (!file.name || !file.name.endsWith('.jpg')) return;
        let lat = null, lon = null;
        let namaPetugas = 'Petugas';
        let noUrut = null;

        const namaBersih = file.name.replace(/\.jpg$/i, '');
        if (file.name.includes('__')) {
          // Format lama: [ROOM]__[TS]__[LAT]__[LON]__[PETUGAS]
          const bagian = namaBersih.split('__');
          if (bagian.length >= 5) {
            lat = parseFloat(bagian[2]);
            lon = parseFloat(bagian[3]);
            namaPetugas = bagian[4].replace(/_/g, ' ');
          } else {
            namaPetugas = bagian[bagian.length - 1].replace(/_/g, ' ');
          }
        } else {
          // Format cerdas baru: [ROOM]_[USER]_[NOURUT]_[LAT]_[LON] atau [ROOM]_[USER]_[NOURUT]
          const bagian = namaBersih.split('_');
          if (bagian.length >= 5) {
            const pLat = parseFloat(bagian[bagian.length - 2]);
            const pLon = parseFloat(bagian[bagian.length - 1]);
            if (!isNaN(pLat) && !isNaN(pLon) && pLat >= -90 && pLat <= 90 && pLon >= -180 && pLon <= 180) {
              lat = pLat;
              lon = pLon;
              noUrut = parseInt(bagian[bagian.length - 3], 10) || null;
              namaPetugas = bagian.slice(1, bagian.length - 3).join(' ') || 'Petugas';
            }
          }
          if (lat === null) {
            if (bagian.length >= 3) {
              noUrut = parseInt(bagian[bagian.length - 1], 10) || null;
              namaPetugas = bagian.slice(1, bagian.length - 1).join(' ') || 'Petugas';
            } else {
              namaPetugas = bagian[1] || 'Petugas';
            }
          }
        }

        // Tangkap identifier unik secara tangguh (nodeId, h, atau downloadId)
        const nodeIdentifier = file.nodeId || file.h || (Array.isArray(file.downloadId) ? file.downloadId[1] : file.downloadId) || '';
        const idDeterministik = 'MEGA_' + (nodeIdentifier || file.name.replace(/[^\w-]/g, '_'));

        hasil.push({
          id: idDeterministik,
          nodeId: nodeIdentifier,
          namaBerkas: file.name,
          nama: namaPetugas,
          noUrut: noUrut,
          room: namaRoom.toUpperCase(),
          ts: file.timestamp ? file.timestamp * 1000 : Date.now(),
          lat: isNaN(lat) ? null : lat,
          lon: isNaN(lon) ? null : lon,
          ukuran: file.size || 0,
          linkDrive: `https://mega.nz/#${nodeIdentifier}`,
          status: 'terkirim',
          fileObj: file
        });
      });

      return hasil;
    },

    // Unduh berkas fisik foto dari MEGA ke format Base64 DataURL dan Blob
    async unduhFotoDataUrl(fileObj, timeoutMs = 45000) {
      if (!fileObj || typeof fileObj.downloadBuffer !== 'function') {
        throw new Error('Objek berkas MEGA tidak valid untuk diunduh');
      }
      const buffer = await withTimeout(
        fileObj.downloadBuffer(),
        timeoutMs,
        'Waktu unduh foto dari Cloud MEGA habis (timeout sinyal).'
      );
      const blob = new Blob([buffer], { type: 'image/jpeg' });
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve({ dataUrl: fr.result, blob, size: blob.size });
        fr.onerror = () => reject(new Error('Gagal membaca data gambar hasil unduh'));
        fr.readAsDataURL(blob);
      });
    }
  };

  window.MegaEngine = MegaEngine;
})(window);
