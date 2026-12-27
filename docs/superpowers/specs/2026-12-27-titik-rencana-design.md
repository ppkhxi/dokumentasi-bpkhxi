# Rancangan: menu Titik Rencana (SUDESKA di dkpoint)

Tanggal: 27-12-2026 · Status: menunggu persetujuan pemilik produk
Mockup acuan: kanvas "Mockup menu SUDESKA" (claude.ai/artifact/2f7HMjEXJuEduhMFJajCZ1)
Hasil diskusi: HASIL-DISKUSI.md dan HASIL-DISKUSI-ULANG.md (folder diskusi-sudeska)

## 1. Maksud dan alasan
Instansi (BPKH Wilayah XI) membuat daftar titik rencana (patok/PAL) dan menugaskannya ke kelompok
(LMDH/KTH). Instansi perlu tahu, tanpa memeriksa satu per satu, **titik mana yang sudah benar-benar
dikunjungi dan difoto**. Koordinat hasil ukur tetap diambil terpisah dengan GNSS dan dianalisis
belakangan; menu ini hanya menilai pelaksanaan lapangan lewat foto geotag.

## 2. Tujuan
- Petugas: ceklist titik rencana di HP, kartu "Anda di zona RB.x", foto geotag per titik dengan
  peringatan otomatis berkode, alasan baku bila titik tak bisa difoto, tampilan Daftar/Peta. Semua
  jalan offline berhari-hari.
- Admin (spacedkpoint): setup project 5 langkah, pemantauan Peta/Tabel per kelompok, keputusan per
  titik, kunci untuk Berita Acara (BA).
- Data masuk saat petugas sinkron (biasanya sore); tidak realtime.

## 3. Bukan tujuan (versi ini)
- Menilai ketelitian koordinat terhadap toleransi skala peta (SUDESKA lama). Itu analisis GNSS terpisah.
- Pemantauan realtime, layanan GPS latar belakang.
- Pembagian titik per regu yang mengikat (kelompok mengatur regunya sendiri).
- Pencocokan otomatis berkas hasil ukur GNSS ke titik.
- Naskah BA DOCX/XLSX lengkap seperti SUDESKA (versi 1 cukup rekap + ekspor tabel).

## 4. Anti-tujuan (gagal walau "jalan")
- Petugas terhambat: foto ditolak atau titik tak bisa dicentang karena GPS kanopi.
- Peringatan membanjir sampai diabaikan.
- Foto hilang dari HP sebelum terkonfirmasi sampai di MEGA.
- Aplikasi lapangan berubah untuk semua petugas sebelum uji.
- Koordinat rencana dipakai untuk menuntun petugas "mengejar angka" (lihat 6.4: angka X/Y tidak tampil).

## 5. Batasan
- dkpoint = web app (www/index.html, IndexedDB) dibungkus APK native (Kotlin) + spacedkpoint (space/,
  web + exe). Penyimpanan cloud = MEGA per room; tidak ada server berbayar.
- Pola yang sudah ada dan dipakai ulang: Ceklist room (definisi dari host `def_<ROOM>`, progres per
  perangkat `prog_<ROOM>` → MegaEngine.simpanProgresCeklist / tarikProgresCeklist, lokal-dulu),
  kamera geotag + watermark + EXIF, antrian upload foto, jembatan JS ↔ native, Peta Offline (MapLibre
  native), logika zona Uji Zona (ZonaActivity.kt di branch uji-zona).
- Room project dibuat dari akun MEGA instansi; petugas tidak memegang kata sandinya.
- Rilis lewat branch terpisah + APK uji; main hanya setelah persetujuan.

## 6. Pendekatan
Dipertimbangkan:
- **A. Dibangun di dalam bagian yang sudah ada (DIPILIH pemilik).** Ceklist + kamera di web app,
  zona dari GPS native lewat jembatan, peta lewat Peta Offline, admin di spacedkpoint.
  Untung: memakai kamera dan sinkron yang sudah teruji. Rugi: menyentuh tiga tempat.
- B. Layar native terpisah dengan kamera sendiri. Ditolak: kamera geotag harus dibuat ulang dan
  berbeda dari yang dikenal petugas.

### 6.1 Data
- Rencana (ditulis admin, satu per project/room): `{v, versi, project:{nama, surat, lokasi, zonaUtm,
  mulai, tenggat}, buffer_m, kodeAktif:[P01..P04], alasan:[...], kelompok:[{id, nama, jenis, ketua,
  titik:[pal...]}], titik:[{pal, lat, lon, ket}] , terbit:ts, terkunci:{versi, ts}|null}`.
  Koordinat rencana disimpan lat/lon WGS84 (dikonversi dari UTM saat impor).
- Progres (ditulis tiap HP, tidak pernah menimpa HP lain): `progresTR_<idperangkat>`:
  `{idPerangkat, nama, kelompok, versiRencana, kunjungan:[{pal, foto:[{id, waktu, lat, lon,
  akurasi, jarak_m, posisiHalus:true, jmlBacaan, kode:[...], ket, alasan, hash, mock, kompres}],
  alasan, alasanKet}], jejak:[ringkasan per menit], tsSync}`.
- Keputusan admin: `keputusanTR.json`: per pal `{status: diterima|minta_ulang|wajar, catatan, oleh, ts,
  tenggat}` + riwayat.

### 6.2 Zona (HP)
- Native: GPS 1 dtk saat layar Titik Rencana/kamera terbuka; berhenti saat aplikasi di latar.
- Penghalus: rata-rata berbobot 1/akurasi² selama 10 dtk saat kecepatan < 1 m/dtk.
- Histeresis: masuk zona setelah 3 bacaan dalam buffer; keluar setelah 3 bacaan di luar buffer + 5 m,
  atau titik lain lebih dekat > 3 m selama 3 bacaan. Bila zona bertumpuk, utamakan titik belum difoto.
- Getar sekali saat masuk zona.
- Web membaca `zonaSaatIni()` dari jembatan: `{pal, jarak, akurasi, halus:{lat,lon,akurasi}, n, mock}`.

### 6.3 Capture dan kode
- Tombol Foto: bila bacaan < 5, tampil "Tahan HP, mengunci posisi…" maks 10 dtk, lalu foto tetap diambil.
- Titik tercentang begitu ada foto (di mana pun diambil). Kode tidak membatalkan centang.
- Jarak efektif = jarak − min(akurasi, buffer).
  - P01 Di luar zona: jarak efektif > buffer.
  - P02 GPS lemah: akurasi > buffer (menggantikan P01 untuk foto itu).
  - P03 Tanpa geotag: tidak ada koordinat. Keterangan wajib.
  - P04 Lebih dekat ke titik lain: jarak mentah ke titik lain < ke titik dipilih. Tawarkan pindah; pindah
    hanya bila petugas mengetuk, tercatat.
  - Keterangan wajib bila jarak mentah ≥ 2× buffer.
  - Dicatat sejak awal, tampil di admin saja (versi 1): P05 jam HP vs waktu GPS, P06 lokasi tiruan
    (isMock), P07 foto ganda (hash sama di dua titik).
- Tampilan peringatan: pita kuning di bawah kamera (Foto ulang · Keterangan · Selesai), hilang 8 dtk;
  lembar penuh hanya untuk keterangan wajib dan P03. Setelah 2 kali gagal, sarankan diam 10 dtk atau
  beri keterangan.
- Semua upaya disimpan. Foto utama = foto paling awal tanpa kode (bila semua berkode: paling awal).
  Upaya lain dikirim terkompres + hash file asli; file asli tetap di HP sampai BA dikunci.
- Alasan baku: Patok hilang, Patok tertimbun, Longsor/banjir, Akses ditolak, Tidak aman, Patok tidak
  ditemukan, Lainnya.

### 6.4 Layar petugas
- Kartu Beranda "Titik Rencana" (hanya bila room punya rencana).
- Header: kelompok, progres x/target, "N foto menunggu sinkron" / "Sinkron terakhir N hari lalu".
- Kartu zona: hijau "Anda di zona RB.x · jarak · Foto RB.x"; di luar zona: peta mini + jarak besar ke
  titik belum selesai terdekat. Tanpa panah kompas. Angka X/Y rencana tidak ditampilkan.
- Daftar | Peta. Peta membuka Peta Offline native dengan lapisan titik (warna status, lingkaran zona),
  posisi, dan jejak hari ini.
- Layar Sinkron: kirim sekarang; titipkan paket data ke HP lain (berkas asli HP pengirim, ID tetap).

### 6.5 Admin (spacedkpoint)
- Setup: data project → impor CSV/SHP (pemetaan kolom, UTM→WGS84, pratinjau peta, cek titik ganda dan
  titik < 2× buffer) → kelompok & target → aturan (buffer 10/15/20, kode aktif) → terbitkan (kode
  undangan per kelompok). Perubahan setelah terbit = versi baru, tercatat.
- Pemantauan: Peta/Tabel, saringan, detail titik (foto, jarak, kode, riwayat upaya), Terima alasan /
  Minta foto ulang (alasan + tenggat, ke semua HP kelompok) / Tandai wajar, target per kelompok +
  sinkron terakhir tiap HP, jejak kelompok (sinkron terakhir).
- Kunci untuk BA: tidak bisa bila ada kelompok belum sinkron, kecuali admin memberi catatan yang ikut
  tercetak. Rekap per kelompok + legenda kode + parameter (buffer, versi aplikasi). Ekspor tabel.

## 7. Bagian "bagaimana" yang sudah diputuskan pemilik
- Pendekatan A; tiga tahap; tiap tahap APK uji di branch terpisah.
- Buffer bawaan 15 m, bisa diubah admin; final menunggu uji lapangan Uji Zona.
- Penugasan ke kelompok; target per kelompok; sinkron sore; peringatan otomatis ke petugas.
- Usulan yang dipakai (belum dibantah): foto ulang dikompres + hash; P06 hanya admin di versi 1.

## 8. Tahapan
1. Petugas offline: rencana dibaca dari room (atau impor lokal untuk uji), ceklist, kartu zona, capture
   + kode + pita + alasan, simpan IndexedDB. APK uji.
2. Sinkron progres/foto/keputusan via MegaEngine + layar Sinkron; spacedkpoint Setup + Pemantauan (Tabel).
3. Peta Offline lapisan titik + jejak; peta admin; Kunci BA + rekap + ekspor.

## 9. Diserahkan ke pembangun
Nama berkas dan fungsi, skema IndexedDB, format berkas di MEGA (mengikuti pola ceklist yang ada),
cara jembatan zona ke web, kompresi foto, tata letak persis mengikuti mockup.

## 10. Keputusan pembangun (dari pemeriksaan rancangan; boleh dikoreksi pemilik)
- Foto Titik Rencana masuk ke alur foto room yang sudah ada (Galeri, Tabel, antrian upload,
  spacedkpoint) dengan metadata tambahan `titik`, `kode`, `jarak_m`, `akurasi`, `hash`. Di spacedkpoint
  tampil sekali, dengan saringan "Titik Rencana". Pengaturan "hapus setelah kirim" tidak berlaku untuk
  foto Titik Rencana: file asli tetap di HP sampai BA dikunci, dan baru boleh dihapus setelah upload
  terkonfirmasi.
- Peta mini di kartu zona berupa skema (titik, lingkaran zona, posisi) tanpa peta dasar. Peta lengkap
  dengan peta dasar offline lewat tombol Peta (Peta Offline native).
- Logika zona diambil dari ZonaActivity.kt ke kelas native bersama; layar Uji Zona tidak ikut ke APK
  Titik Rencana dan tetap hanya di branch uji-zona.

## 11. Jawaban pemilik atas pemeriksaan rancangan
- Satu room project untuk semua kelompok. Kode undangan per kelompok membawa nama kelompok; progres
  dihitung per kelompok dari kode itu. Konsekuensi yang diterima: anggota room secara teknis dapat
  mengunduh data kelompok lain. Undangan per kelompok dibuat dari spacedkpoint (Setup langkah 5).
- "Minta foto ulang" tidak membatalkan centang dan tidak menurunkan progres. Titik mendapat tanda
  "Foto ulang diminta" + alasan + tenggat; tanda hilang saat foto baru masuk, lalu admin meninjau lagi.
