# Menu Peta Native dkpoint

Kode: `app/src/main/java/id/bpkh/dokumentasi/peta/PetaActivity.kt`.

**Di branch `peta-native` langkah 1–6 di bawah SUDAH dipasang.** Font label ada di `app/src/peta/assets/glyphs`
(bukan `src/main/assets`, karena workflow build menghapus folder itu dan mengisinya dari `www/`).
Untuk uji coba, peta punya ikon sendiri **"Peta dkpoint"** di launcher HP. Build dari branch ini hanya diunggah
sebagai artifact GitHub Actions dan tidak menimpa `www/dl/dkpoint.apk` yang dipakai petugas.

## 1. Taruh file

```
android/app/src/main/java/id/bpkh/dokumentasi/peta/PetaActivity.kt
```

## 2. Dependensi (`android/app/build.gradle.kts`)

```kotlin
dependencies {
    // ... yang sudah ada ...
    implementation("org.maplibre.gl:android-sdk:12.3.1")
}
```

- Versi 12.3.1 sudah mendukung `pmtiles://` dan `mbtiles://` untuk file lokal.
- Jangan pakai 13.x. Versi itu butuh Kotlin 2.2, sedangkan proyek Anda memakai Kotlin 1.9.24.
- Jika Gradle mengeluh soal versi Kotlin, naikkan plugin Kotlin di `android/build.gradle.kts` ke `2.0.21`.

## 3. Manifest (`android/app/src/main/AndroidManifest.xml`)

Tambahkan izin ini, di samping izin yang sudah ada:

```xml
<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />
<uses-permission android:name="android.permission.ACCESS_MEDIA_LOCATION" />
```

Tambahkan juga activity ini di dalam `<application>`:

```xml
<activity
    android:name=".peta.PetaActivity"
    android:exported="false"
    android:configChanges="orientation|screenSize|keyboardHidden"
    android:theme="@android:style/Theme.Material.Light.NoActionBar" />
```

## 4. FileProvider (`res/xml/file_paths.xml`)

Tambahkan satu baris untuk foto yang diambil dari formulir atribut:

```xml
<files-path name="petafoto" path="peta-foto/" />
```

Ekspor GeoJSON/KML sudah memakai `cache/bagikan/` yang terdaftar di sana.

## 5. Font label offline (WAJIB, tanpa ini label tidak tampil)

MapLibre butuh file font (glyph) untuk menggambar label. Simpan file itu di dalam APK:

```bash
cd android/app/src/main/assets
mkdir -p glyphs/NotoSans-Medium
for r in 0-255 256-511 8192-8447; do
  curl -fsSL -o "glyphs/NotoSans-Medium/$r.pbf" \
    "https://raw.githubusercontent.com/protomaps/basemaps-assets/main/fonts/Noto%20Sans%20Medium/$r.pbf"
done
```

Tiga rentang ini cukup untuk huruf Latin, tanda baca, dan simbol "²" serta "·". Ukurannya sekitar 270 KB.
Commit folder `assets/glyphs` ke repo. Cara lainnya, jalankan perintah di atas sebagai langkah di GitHub Actions sebelum build.

## 6. Membuka peta dari dkpoint

**a. Tambahkan di `MainActivity.kt`, di dalam class `JembatanApp`:**

```kotlin
@JavascriptInterface
fun bukaPetaNative(room: String, petugas: String) {
    startActivity(Intent(this@MainActivity, id.bpkh.dokumentasi.peta.PetaActivity::class.java)
        .putExtra("room", room).putExtra("petugas", petugas))
}
```

**b. Di `www/index.html`, panggil fungsi itu dari tombol menu Sebaran Peta:**

```js
if (window.DokumentasiNative && DokumentasiNative.bukaPetaNative) {
  DokumentasiNative.bukaPetaNative(S.room || 'LOKAL', S.nama || 'Petugas');
} else {
  bukaPetaLama();   // versi Leaflet tetap ada sebagai cadangan selama uji coba
}
```

Opsional: tombol Kamera di peta membuka `MainActivity` dengan extra `buka=kamera`. Kalau extra itu dibaca di
`MainActivity.onNewIntent`, menu kamera bisa langsung terbuka.

## 7. Paket peta dasar offline

Paket disiapkan admin di komputer, lalu dibagikan sebagai file. Petugas memasangnya dari
Lapisan › Kelola paket peta › Tambah. File disalin ke memori aplikasi, jadi tetap bisa dipakai tanpa sinyal.

| Jenis | Cara membuat | Tampilan |
|---|---|---|
| Vektor OSM (`.pmtiles`) | `pmtiles extract https://build.protomaps.com/<tanggal>.pmtiles wilayah.pmtiles --bbox=110.0,-8.0,111.5,-6.5` | Gaya jalan, sungai, dan batas dibuat otomatis |
| Citra drone / ortofoto (`.mbtiles`) | `gdal_translate -of MBTILES orto.tif orto.mbtiles` lalu `gdaladdo -r average orto.mbtiles 2 4 8 16` | Raster |
| Peta kerja GeoTIFF besar | Sama dengan baris di atas | Raster |
| Gaya sendiri (`.json`) | Style MapLibre yang menunjuk ke `pmtiles://file:///...` | Sesuai style |

Unduh massal dari Google atau Esri melanggar ketentuan layanan mereka, jadi tidak dipakai.

## 8. Daftar uji di HP

1. Mode pesawat aktif: paket peta tetap tampil, dan titik GPS tampil dengan lingkaran akurasi.
2. Lapisan baru "Patok" (titik). Digitasi 3 patok, dan ketiganya masuk lapisan yang SAMA.
3. Label: tekan Label ON/OFF, ganti kolom label, lalu atur "Label tampil ≥ 1:10.000" dan perkecil peta.
4. Simbol: ubah kondisi salah satu patok menjadi "Rusak", maka warnanya berubah menjadi oranye.
5. Hak edit: ganti nama petugas, lalu ketuk patok milik orang lain. Tombol "Ubah…" tidak muncul dan tampil 🔒.
6. Edit bentuk poligon: pilih titik, pindahkan, sisipkan, hapus, urungkan, lalu simpan.
7. GeoPDF dari ArcGIS: bandingkan posisinya dengan titik GPS di lokasi yang diketahui, dan catat selisihnya.
8. Foto dari Kamera dkpoint muncul sebagai cluster ungu di room yang benar.
9. Ekspor GeoJSON, lalu buka di QGIS.

## 9. Yang belum ada (tahap berikutnya)

- Sinkron lapisan room antar anggota (MEGA atau backend). Saat ini data tersimpan di HP masing-masing.
- Berbagi antar room, GeoTIFF langsung, poligon berlubang, dan ekspor SHP.
- Rekam jejak masih berjalan selama menu peta terbuka. Untuk rekam di latar belakang, sambungkan nanti ke `TrackingService` yang sudah ada.
