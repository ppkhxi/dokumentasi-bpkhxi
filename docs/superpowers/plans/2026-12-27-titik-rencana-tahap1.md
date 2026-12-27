# Titik Rencana Tahap 1 (sisi petugas, offline) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Petugas bisa membuka Titik Rencana dari Beranda, melihat ceklist dan kartu "Anda di zona RB.x", memotret titik dengan kamera geotag yang ada, menerima kode peringatan P01–P04 / alasan baku, dan semuanya tersimpan offline di HP.

**Architecture:** Logika murni (jarak, UTM→WGS84, CSV, pelacak zona, penilaian foto, status titik) di `www/js/titik-rencana-logika.js` (UMD, diuji `node --test`). Layar dan perekatan ke kamera di `www/js/titik-rencana.js`. GPS diambil native (1 dtk, flag lokasi tiruan) lewat jembatan `DokumentasiNative`; bila jembatan tidak ada (PWA/iOS) dipakai `S.posisi` dari `navigator.geolocation`. Rencana diimpor lokal dari CSV untuk uji (sinkron dari room = tahap 2). Catatan penyimpangan dari spec 6.2: GPS tetap native, tetapi penghalus dan histeresis dihitung di JS (satu implementasi yang bisa diuji dan juga jalan di PWA/iOS); angka di kartu dan di rekaman foto tetap dari sumber yang sama (`TR.keadaan`).

**Tech Stack:** JavaScript klasik di WebView (tanpa bundler), IndexedDB, Kotlin (Android LocationManager), Node 22 `node:test`, Playwright untuk uji asap.

**Spec:** `docs/superpowers/specs/2026-12-27-titik-rencana-design.md`

## Global Constraints

- Buffer bawaan 15 m. Keterangan wajib bila jarak mentah ≥ 2× buffer.
- Jarak efektif = jarak − min(akurasi, buffer). P01 bila jarak efektif > buffer; P02 bila akurasi > buffer (menggantikan P01); P03 bila tanpa koordinat (keterangan wajib); P04 bila jarak mentah ke titik lain < ke titik dipilih.
- Kode tidak pernah membatalkan centang. Titik tercentang bila punya ≥1 foto.
- Zona: penghalus 1/akurasi² selama 10 dtk saat kecepatan < 1 m/dtk; masuk setelah 3 bacaan dalam buffer; keluar setelah 3 bacaan > buffer + 5 m, atau titik lain lebih dekat > 3 m selama 3 bacaan; bila bertumpuk utamakan titik belum difoto.
- Tombol Foto: bila bacaan < 5, "Tahan HP, mengunci posisi…" maks 10 dtk, lalu foto tetap diambil.
- Pita kuning hilang 8 dtk; setelah 2 kali gagal: sarankan diam 10 dtk atau beri keterangan.
- Alasan baku: Patok hilang, Patok tertimbun, Longsor / banjir, Akses ditolak, Tidak aman, Patok tidak ditemukan, Lainnya.
- Angka X/Y rencana tidak ditampilkan ke petugas. Tanpa panah kompas.
- P05 (jam HP vs waktu GPS), P06 (lokasi tiruan), P07 (hash ganda) dicatat di rekaman foto, tidak ditampilkan di HP.
- Foto Titik Rencana tidak terhapus oleh "hapus setelah kirim".
- Tanpa emoji di antarmuka. Teks antarmuka bahasa Indonesia.
- Hanya branch `titik-rencana`; versi APK berakhiran `-titik`. `main` tidak disentuh.

## Review Focus

- Rencana dengan 0 titik atau CSV rusak/kolom tak dikenal → pesan jelas, tidak ada layar kosong yang macet.
- GPS mati atau belum ada bacaan sama sekali → kartu menampilkan "Mencari GPS…", foto tetap bisa diambil dan mendapat P03.
- Dua titik berjarak < 2× buffer → kartu zona tidak berkedip bolak-balik; titik belum difoto diutamakan.
- Kamera dibuka dari Titik Rencana lalu petugas keluar tanpa memotret → mode titik dibersihkan, foto biasa berikutnya tidak ikut ditandai titik.
- Ganti room → layar menampilkan rencana room itu saja, progres room lain tidak tercampur.

---

### Task 1: Logika dasar (jarak, UTM, CSV)

**Files:**
- Create: `www/js/titik-rencana-logika.js`
- Test: `tests/titik-rencana/logika-dasar.test.js`

**Interfaces:**
- Produces: `TRLogika.jarak(lat1, lon1, lat2, lon2) -> number` (meter, haversine R=6371008.8); `TRLogika.utmKeWgs(e, n, zona, selatan) -> {lat, lon}`; `TRLogika.bacaCsvRencana(teks, {zonaUtm, selatan}) -> {titik: [{pal, lat, lon, ket}], galat: [string]}`.
- Ekspor UMD: `module.exports` bila ada, selain itu `window.TRLogika`.

- [ ] **Step 1: Tulis uji gagal**

```js
const t = require('node:test'), assert = require('node:assert');
const L = require('../../www/js/titik-rencana-logika.js');
t.test('jarak 0,001 derajat lintang ≈ 111 m', () => {
  assert.ok(Math.abs(L.jarak(-7, 110, -7.001, 110) - 111.2) < 0.5);
});
t.test('UTM 49S ke WGS84', () => {
  const p = L.utmKeWgs(412310, 9212480, 49, true);
  assert.ok(Math.abs(p.lat - -7.1219) < 0.001 && Math.abs(p.lon - 110.2042) < 0.001);
});
t.test('CSV titik ; dengan X/Y UTM', () => {
  const r = L.bacaCsvRencana('PAL;X;Y;Keterangan\nRB.1;412310;9212480;Batas luar\n', { zonaUtm: 49, selatan: true });
  assert.equal(r.titik.length, 1); assert.equal(r.titik[0].pal, 'RB.1'); assert.equal(r.titik[0].ket, 'Batas luar');
});
t.test('CSV lat/lon koma', () => {
  const r = L.bacaCsvRencana('nama,lat,lon\nA,-7.1,110.2\n', {});
  assert.deepEqual([r.titik[0].lat, r.titik[0].lon], [-7.1, 110.2]);
});
t.test('CSV tanpa kolom koordinat memberi galat', () => {
  const r = L.bacaCsvRencana('nama,foo\nA,1\n', {});
  assert.equal(r.titik.length, 0); assert.ok(r.galat.length > 0);
});
t.test('PAL ganda memberi galat', () => {
  const r = L.bacaCsvRencana('pal,lat,lon\nA,-7,110\nA,-7.1,110\n', {});
  assert.ok(r.galat.some(g => /ganda/i.test(g)));
});
```

(Angka harapan UTM diverifikasi dengan rumus `Geo.dariUtm` di `android/.../peta/PetaActivity.kt`; sesuaikan tiga desimal bila berbeda, bukan rumusnya.)

- [ ] **Step 2: Jalankan, pastikan gagal** — `node --test tests/titik-rencana/` → FAIL (modul tidak ada).
- [ ] **Step 3: Implementasi** — alias kolom dan deteksi pemisah sama dengan `ZonaActivity.kt` (branch `uji-zona`): pemisah `;` tab `,`; nama `pal/nama/titik/kode/no`; lintang `lat/lintang/y/northing`; bujur `lon/lng/bujur/x/easting`; |nilai| > 1000 berarti UTM. Rumus UTM sama dengan `Geo.dariUtm`.
- [ ] **Step 4: Jalankan, pastikan lulus** — `node --test tests/titik-rencana/` → PASS.
- [ ] **Step 5: Commit** — `git add www/js/titik-rencana-logika.js tests/titik-rencana/logika-dasar.test.js && git commit -m "titik rencana: logika jarak, UTM, CSV"`

### Task 2: Pelacak zona

**Files:**
- Modify: `www/js/titik-rencana-logika.js`
- Test: `tests/titik-rencana/zona.test.js`

**Interfaces:**
- Produces: `new TRLogika.PelacakZona(titik, {buffer}) `; `.masukkan(fix) -> keadaan`, fix = `{lat, lon, akurasi, kecepatan, waktu, mock}`; keadaan = `{diZona: bool, pal: string|null, jarak: number|null, menuju: {pal, jarak}|null, halus: {lat, lon, akurasi}|null, nBacaan: number, mock: bool, menstabilkan: number}`; `.aturSelesai(setPal)` (titik sudah difoto, untuk prioritas); `.reset()`.

- [ ] **Step 1: Tulis uji gagal** — dengan titik A di (0,0) dan B 50 m ke timur, buffer 15:
  - `masuk zona setelah 3 bacaan` : 2 bacaan di A → `diZona=false, menstabilkan=2`; bacaan ke-3 → `diZona=true, pal='A'`.
  - `tidak keluar di 17 m` : di zona A, 3 bacaan 17 m dari A → tetap `diZona=true` (margin 5 m).
  - `keluar di 21 m setelah 3 bacaan` → `diZona=false`.
  - `pindah ke B bila lebih dekat >3 m 3 kali` dengan buffer 30 dan titik tengah-agak-B.
  - `prioritas belum difoto` : A dan B 20 m terpisah, buffer 15, posisi di tengah, `aturSelesai(new Set(['A']))` → `pal='B'`.
  - `penghalus` : 10 bacaan diam berderau ±8 m di sekitar A → `halus.akurasi` < akurasi bacaan tunggal.
  - `menuju` : posisi 42 m dari A → `menuju={pal:'A', jarak≈42}`.
  - `mock diteruskan` : fix `mock:true` → keadaan `mock=true`.
- [ ] **Step 2: Jalankan, pastikan gagal.**
- [ ] **Step 3: Implementasi** — port `ZonaActivity.kt` (branch `uji-zona`, fungsi penghalus dan histeresis) ke JS, nilai dari Global Constraints. Jendela penghalus 10 dtk dihitung dari `fix.waktu`; diset ulang saat kecepatan ≥ 1 m/dtk.
- [ ] **Step 4: Jalankan, pastikan lulus.**
- [ ] **Step 5: Commit** — `git commit -m "titik rencana: pelacak zona"`

### Task 3: Penilaian foto dan status titik

**Files:**
- Modify: `www/js/titik-rencana-logika.js`
- Test: `tests/titik-rencana/nilai.test.js`

**Interfaces:**
- Produces:
  - `TRLogika.nilaiFoto({pos, palDipilih, titik, buffer}) -> {jarak: number|null, akurasi: number|null, kode: string[], wajibKet: bool, lebihDekat: {pal, jarak}|null}`; `pos` = `{lat, lon, akurasi}` atau `null`.
  - `TRLogika.statusTitik(progres, pal) -> {status: 'terfoto'|'beralasan'|'belum', jmlFoto, kode: string[], fotoUtama: id|null}`.
  - `TRLogika.ringkasProgres(rencana, progres) -> {selesai, total, persen}`.
  - Bentuk `progres` = `{id, room, kunjungan: {[pal]: {foto: [{id, waktu, kode: [], jarak, akurasi, ket}], alasan, alasanKet}}}`.
- [ ] **Step 1: Tulis uji gagal** — buffer 15, titik RB.4 dan RB.5 50 m terpisah:
  - jarak 4 akurasi 5 → `kode=[]`.
  - jarak 22 akurasi 6 → `kode=['P01']`, `wajibKet=false`.
  - jarak 22 akurasi 9 (efektif 13) → `kode=[]`.
  - jarak 12 akurasi 22 → `kode=['P02']` (tanpa P01).
  - jarak 35 akurasi 6 → `kode=['P01']`, `wajibKet=true`.
  - jarak 35 akurasi 40 → `kode=['P02']`, `wajibKet=true` (jarak mentah).
  - `pos=null` → `kode=['P03']`, `wajibKet=true`, `jarak=null`.
  - foto 41 m dari RB.4 dan 8 m dari RB.5 → `kode` berisi `'P04'`, `lebihDekat={pal:'RB.5', jarak≈8}`.
  - `statusTitik`: 1 foto berkode P01 → `status='terfoto'`, `kode=['P01']`; 0 foto + alasan → `'beralasan'`; foto utama = paling awal tanpa kode, bila semua berkode = paling awal.
  - `ringkasProgres`: 10 titik, 3 terfoto, 1 beralasan → `{selesai:3,total:10,persen:30}` (beralasan tidak dihitung selesai).
- [ ] **Step 2: Jalankan, pastikan gagal.**
- [ ] **Step 3: Implementasi** sesuai Global Constraints.
- [ ] **Step 4: Jalankan, pastikan lulus.**
- [ ] **Step 5: Commit** — `git commit -m "titik rencana: penilaian foto dan status"`

### Task 4: GPS native untuk Titik Rencana + CI

**Files:**
- Create: `android/app/src/main/java/id/bpkh/dokumentasi/titik/GpsTitik.kt`
- Modify: `android/app/src/main/java/id/bpkh/dokumentasi/MainActivity.kt` (jembatan + onPause/onResume)
- Modify: `.github/workflows/android.yml` (branch `titik-rencana`, akhiran `-titik`, langkah `node --test tests/titik-rencana/` sebelum build)

**Interfaces:**
- Produces (JS, di `window.DokumentasiNative`): `trGpsMulai(): Boolean`, `trGpsBaca(): String` (JSON `{lat, lon, akurasi, kecepatan, waktu, waktuGps, mock}` atau `""`), `trGpsBerhenti()`.
- `GpsTitik(context)`: `mulai()`, `berhenti()`, `terakhir(): String`; GPS_PROVIDER 1000 ms 0 m; `mock` = `isMock` (API ≥ 31) atau `isFromMockProvider`; `waktu` = `System.currentTimeMillis()`, `waktuGps` = `Location.time` (untuk P05).
- MainActivity memanggil `berhenti()` di `onPause` dan menyalakan lagi di `onResume` hanya bila sebelumnya aktif.

- [ ] **Step 1: Implementasi** `GpsTitik.kt` dan tiga metode `@JavascriptInterface` (izin lokasi sudah diminta aplikasi; bila belum ada izin, `trGpsMulai` mengembalikan `false`).
- [ ] **Step 2: Workflow** — tambahkan `titik-rencana` ke daftar branch, sufiks versi `-titik` (pola baris `uji-zona`), dan langkah Node sebelum Gradle.
- [ ] **Step 3: Push dan pantau** — `git push origin titik-rencana`; `gh run watch <id> --exit-status` → semua langkah sukses, artefak `dkpoint-apk` ada, langkah salin ke main dilewati.
- [ ] **Step 4: Commit** (sebelum push) — `git commit -m "titik rencana: GPS native dan CI"`

### Task 5: Penyimpanan rencana dan progres

**Files:**
- Modify: `www/index.html` (fungsi `buka()`: versi DB 4 → 5, store `titik_rencana` keyPath `id`)
- Create: `www/js/titik-rencana.js` (bagian penyimpanan)
- Test: `tests/titik-rencana/simpan.test.js` (memakai `fake-indexeddb` sebagai devDependency di `tests/package.json`)

**Interfaces:**
- Produces (di `window.TR`): `TR.ambilRencana(room) -> rencana|null`, `TR.simpanRencana(room, rencana)`, `TR.ambilProgres(room) -> progres` (selalu objek, kosong bila belum ada), `TR.catatFoto(room, pal, foto)`, `TR.catatAlasan(room, pal, alasan, ket)`, `TR.pindahFoto(room, idFoto, dariPal, kePal)` (menambah entri `log` `{ts, aksi:'pindah', dari, ke}`).
- Kunci: `rencana_<ROOM>`, `progres_<ROOM>`, ROOM = `S.room` huruf besar dipangkas, `LOKAL` bila kosong.
- Bentuk `rencana` (sesuai spec 6.1, tahap 1 cukup): `{v:1, versi:'lokal', project:{nama}, buffer_m:15, titik:[{pal, lat, lon, ket}]}`.
- [ ] **Step 1: Tulis uji gagal** — simpan/ambil rencana per room; `catatFoto` dua kali → dua foto di pal yang sama; progres room A tidak terlihat di room B; `pindahFoto` memindahkan dan mencatat log.
- [ ] **Step 2: Jalankan, pastikan gagal.**
- [ ] **Step 3: Implementasi** memakai `buka()` yang sama; store dibuat di `onupgradeneeded` versi 5 tanpa menyentuh store lama.
- [ ] **Step 4: Jalankan, pastikan lulus** — `cd tests && npm i && node --test titik-rencana/`.
- [ ] **Step 5: Commit** — `git commit -m "titik rencana: penyimpanan offline"`

### Task 6: Layar Titik Rencana (Beranda, ceklist, kartu zona)

**Files:**
- Modify: `www/index.html` (kartu `menu-kartu data-menu="titik"` di grid Beranda; `<section id="scTitik" class="screen">`; `SCREEN.titik='scTitik'`, `JUDUL.titik='Titik Rencana'`; `<script src="js/titik-rencana-logika.js">` dan `js/titik-rencana.js`)
- Modify: `www/sw.js` (dua berkas baru di daftar cache)
- Modify: `www/js/titik-rencana.js`
- Test: `tests/titik-rencana/layar.smoke.js` (Playwright, `python3 -m http.server` di `www/`)

**Interfaces:**
- Consumes: Task 1–5.
- Produces: `TR.bukaLayar()`, `TR.mulaiPantau()` / `TR.hentikanPantau()` (poll `trGpsBaca` tiap 1000 ms, atau `S.posisi` tanpa jembatan; berhenti saat keluar layar), `TR.keadaan` (keadaan terakhir pelacak).
- Tampilan mengikuti mockup artboard "Petugas: zona titik dan ceklist":
  - Header: project, "x dari y titik", progres, "N foto menunggu sinkron".
  - Kartu zona hijau "Anda di zona RB.x" + jarak + "zona 15 m · GPS ±n m" + tombol "Foto RB.x"; label P02 bila akurasi > buffer; di luar zona: skema mini (SVG titik, lingkaran zona, posisi) + "Menuju RB.x" + jarak besar; tanpa GPS: "Mencari GPS…".
  - Ceklist: kotak centang, nama titik, keterangan, chip Terfoto / Terfoto · Pxx / Beralasan / Belum. Ketuk → lembar detail: "Foto" / "Tambah foto", "Tidak bisa difoto".
  - Tanpa rencana: pesan "Belum ada rencana untuk room ini" + tombol "Impor rencana uji (CSV)" (input file, `TRLogika.bacaCsvRencana`, zona UTM dipilih dari 46S–54S bila kolom UTM).
  - Getar 35 ms saat masuk zona (sekali per masuk).
- [ ] **Step 1: Tulis uji asap gagal** — buka `index.html` (lewati login seperti uji spacedkpoint sebelumnya: set `localStorage` nama/room), suntik `DokumentasiNative.trGpsBaca` palsu; impor CSV 3 titik; harapkan teks "Anda di zona RB.1" setelah 3 bacaan di RB.1, chip "Belum" ×3, tanpa galat konsol.
- [ ] **Step 2: Jalankan, pastikan gagal** — `node tests/titik-rencana/layar.smoke.js` → FAIL.
- [ ] **Step 3: Implementasi** markup dan pengikatan di `titik-rencana.js` (DOM biasa; pakai kelas yang ada di `www/css/baru.css` bila cocok, gaya baru ditambahkan ke berkas itu juga).
- [ ] **Step 4: Jalankan, pastikan lulus.**
- [ ] **Step 5: Commit** — `git commit -m "titik rencana: layar ceklist dan kartu zona"`

### Task 7: Capture dari titik (kunci posisi, kode, pita, P04, alasan)

**Files:**
- Modify: `www/index.html` (fungsi jepret kamera foto dan `jepretGanda`: sebelum `simpanFoto`, panggil `TR.lengkapiRekaman(rec)`; `gambarWatermark`: bila `TR.aktif`, baris "Titik RB.x · Di zona / Di luar zona"; baris `if(S.hapusSetelahKirim)` di `sinkron`: lewati bila `f.titik`)
- Modify: `www/js/titik-rencana.js`, `www/css/baru.css`
- Modify: `tests/titik-rencana/layar.smoke.js`

**Interfaces:**
- Consumes: `TRLogika.nilaiFoto`, `TR.catatFoto`, `TR.pindahFoto`, `TR.catatAlasan`, `TR.keadaan`.
- Produces: `TR.fotoTitik(pal)` (set `TR.aktif={pal}`, tunggu kunci posisi, buka `ke('kamera')`), `TR.lengkapiRekaman(rec)` (menambah `rec.titik`, `rec.trKode`, `rec.trJarak`, `rec.trAkurasi`, `rec.trMock`, `rec.trJamSelisih` = waktu − waktuGps detik, `rec.trHash` = SHA-256 hex dataUrl via `crypto.subtle`, `rec.trPertahankan=true`), `TR.selesaiTitik()` (bersihkan `TR.aktif`; dipanggil saat kamera ditutup).
- Perilaku:
  - Kunci posisi: overlay "Tahan HP, mengunci posisi… Bacaan GPS n/5 · maks 10 detik"; lanjut saat `nBacaan ≥ 5` atau 10 dtk.
  - Setelah simpan: tanpa kode → kembali ke layar Titik Rencana + toast "RB.x tercentang. Menunggu sinkron."; P01/P02 → pita kuning (Foto ulang · Keterangan · Selesai), hilang 8 dtk; gagal ke-2 berturut di titik sama → pita "Sudah 2 kali di luar zona. Diam 10 detik lalu foto, atau beri keterangan."; P04 → lembar "Pindahkan ke RB.y" / "Tetap RB.x (kode P04)"; `wajibKet` atau P03 → layar keterangan wajib (alasan baku, tidak bisa dibatalkan).
  - "Tidak bisa difoto" → layar alasan baku → `TR.catatAlasan`.
  - P05/P06/P07 hanya disimpan di rekaman (`trJamSelisih`, `trMock`, `trHash`), tanpa teks di HP.
- [ ] **Step 1: Perluas uji asap gagal** — dengan kamera palsu Chromium (`--use-fake-device-for-media-stream`), foto di zona → kembali ke ceklist dan chip RB.1 "Terfoto"; GPS palsu 22 m → pita "P01"; 35 m → layar keterangan wajib; kamera dibuka lalu ditutup tanpa foto, lalu foto biasa dari menu Foto → `rec.titik` kosong.
- [ ] **Step 2: Jalankan, pastikan gagal.**
- [ ] **Step 3: Implementasi.**
- [ ] **Step 4: Jalankan uji asap + `node --test tests/titik-rencana/`, pastikan lulus.**
- [ ] **Step 5: Commit, push, build** — `git commit -m "titik rencana: capture dari titik"`; push; `gh run watch` → APK `x.y.z-titik` sukses. Laporkan tautan unduhan APK uji ke pemilik.

## Catatan pelaksanaan

- Task 5: rencana dan progres disimpan di store IndexedDB `ceklist` yang sudah ada (kunci `tr_rencana_<ROOM>`, `tr_progres_<ROOM>`), bukan store baru versi 5. Store itu hanya dibaca per id, jadi tidak perlu migrasi database di HP petugas. Uji memakai adapter memori, tanpa `fake-indexeddb`.
- APK memuat tampilan web dari alamat server, bukan dari aset. Build uji branch `titik-rencana` mengganti `URL_APP` ke pratinjau Cloudflare `https://titik-rencana.dkpoint.pages.dev/` supaya layar baru terlihat tanpa menyentuh `main`.
- Beranda: kartu menu dibuat satu baris agar Beranda tetap satu layar.
