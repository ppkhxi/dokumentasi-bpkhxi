package id.bpkh.dokumentasi.peta

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt

/**
 * UJI COBA (throwaway): layar uji zona titik rencana.
 * Menampilkan titik rencana terdekat, jarak, dan status "di zona" / "di luar zona"
 * dengan buffer yang bisa diganti, untuk dirasakan di lapangan sebelum menu Titik Rencana dirancang final.
 * Tidak menyimpan ceklist dan tidak mengirim apa pun; hanya mencatat log CSV yang bisa dibagikan.
 */
class ZonaActivity : Activity(), LocationListener, SensorEventListener {

    private data class Titik(val nama: String, val lat: Double, val lon: Double)
    private data class Fix(val lat: Double, val lon: Double, val akurasi: Float, val waktu: Long, val kecepatan: Float)

    private val ui = Handler(Looper.getMainLooper())
    private val fmtJam = SimpleDateFormat("HH:mm:ss", Locale("id"))
    private val fmtBerkas = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US)

    private var titik = mutableListOf<Titik>()
    private var buffer = 15
    private var halus = true
    private val riwayat = ArrayDeque<Fix>()
    private var fixTerakhir: Fix? = null
    private var mockTerakhir = false

    // Status zona dengan histeresis: masuk setelah N bacaan berturut di dalam buffer,
    // keluar setelah N bacaan berturut di luar buffer + margin.
    private var zonaAktif: String? = null
    private var calonMasuk: String? = null
    private var hitungMasuk = 0
    private var hitungKeluar = 0
    private val nStabil = 3
    private val marginKeluar = 5

    private var azimut = Float.NaN
    private var logFile: File? = null
    private var logWriter: FileWriter? = null
    private val kejadian = ArrayDeque<String>()
    private var jmlBacaan = 0
    private var jmlBerkedip = 0

    private lateinit var tStatus: TextView
    private lateinit var tStatusSub: TextView
    private lateinit var kartuStatus: LinearLayout
    private lateinit var tPanah: TextView
    private lateinit var tGps: TextView
    private lateinit var daftar: LinearLayout
    private lateinit var tKejadian: TextView
    private lateinit var barisBuffer: LinearLayout
    private lateinit var bHalus: Button

    private val hijau = Color.parseColor("#1A7F4B")
    private val abu = Color.parseColor("#4B5563")
    private val oranye = Color.parseColor("#B45309")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        muatTitik()
        bangunUi()
        mulaiLog()
        mintaIzin()
    }

    // ---------- UI ----------
    private fun dp(v: Int) = (v * resources.displayMetrics.density).roundToInt()

    private fun teks(s: String, ukuran: Float, warna: Int = Color.parseColor("#1F2933"), tebal: Boolean = false) =
        TextView(this).apply {
            text = s; textSize = ukuran; setTextColor(warna)
            if (tebal) typeface = Typeface.DEFAULT_BOLD
        }

    private fun tombol(label: String, aksi: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; textSize = 14f; minHeight = dp(48)
        setOnClickListener { aksi() }
    }

    private fun bangunUi() {
        val akar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(14), dp(14), dp(14))
            setBackgroundColor(Color.parseColor("#F5F7F6"))
        }
        akar.addView(teks("Uji zona titik rencana", 20f, tebal = true))
        akar.addView(teks("Uji coba lapangan. Tidak menyimpan ceklist, tidak mengirim data.", 12.5f, abu))

        val baris1 = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        baris1.addView(tombol("Impor CSV") { pilihCsv() }, LinearLayout.LayoutParams(0, -2, 1f))
        baris1.addView(tombol("Titik contoh") { buatContoh() }, LinearLayout.LayoutParams(0, -2, 1f))
        baris1.addView(tombol("Bagikan log") { bagikanLog() }, LinearLayout.LayoutParams(0, -2, 1f))
        akar.addView(baris1)

        barisBuffer = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        akar.addView(barisBuffer)
        bHalus = tombol("") { halus = !halus; perbaruiTombol(); catat("penghalus ${if (halus) "nyala" else "mati"}") }
        perbaruiTombol()

        kartuStatus = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
        }
        val kolom = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        tStatus = teks("Menunggu GPS…", 24f, Color.WHITE, true)
        tStatusSub = teks("", 15f, Color.WHITE)
        kolom.addView(tStatus); kolom.addView(tStatusSub)
        kartuStatus.addView(kolom, LinearLayout.LayoutParams(0, -2, 1f))
        tPanah = teks("", 40f, Color.WHITE, true).apply { gravity = Gravity.CENTER }
        kartuStatus.addView(tPanah, LinearLayout.LayoutParams(dp(64), dp(64)))
        akar.addView(kartuStatus, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
        warnaiKartu(abu)

        tGps = teks("", 13f, abu).apply { setPadding(0, dp(8), 0, dp(4)) }
        akar.addView(tGps)

        akar.addView(teks("Titik rencana (urut terdekat)", 14f, tebal = true).apply { setPadding(0, dp(8), 0, dp(4)) })
        daftar = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        akar.addView(daftar)

        akar.addView(teks("Kejadian", 14f, tebal = true).apply { setPadding(0, dp(12), 0, dp(4)) })
        tKejadian = teks("", 12.5f, abu)
        akar.addView(tKejadian)

        setContentView(ScrollView(this).apply { addView(akar) })
        isiDaftar(null)
    }

    private fun perbaruiTombol() {
        barisBuffer.removeAllViews()
        barisBuffer.addView(teks("Buffer ", 14f))
        for (b in listOf(10, 15, 20, 25)) {
            val bt = tombol(if (b == buffer) "[$b m]" else "$b m") {
                buffer = b; perbaruiTombol(); catat("buffer diganti $b m"); zonaAktif = null; hitungMasuk = 0; hitungKeluar = 0
                fixTerakhir?.let { proses(it) }
            }
            barisBuffer.addView(bt, LinearLayout.LayoutParams(0, -2, 1f))
        }
        bHalus.text = if (halus) "Penghalus GPS: nyala" else "Penghalus GPS: mati"
        (bHalus.parent as? LinearLayout)?.removeView(bHalus)
        barisBuffer.addView(bHalus, LinearLayout.LayoutParams(0, -2, 2f))
    }

    private fun warnaiKartu(w: Int) {
        kartuStatus.background = GradientDrawable().apply { cornerRadius = dp(14).toFloat(); setColor(w) }
    }

    // ---------- Izin & GPS ----------
    private fun mintaIzin() {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION), 41)
        } else mulaiGps()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 41 && grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) mulaiGps()
        else tStatus.text = "Izin lokasi ditolak"
    }

    private fun mulaiGps() {
        val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        try {
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, this, Looper.getMainLooper())
            catat("GPS dimulai")
        } catch (e: SecurityException) {
            tStatus.text = "Izin lokasi belum ada"
        } catch (e: Exception) {
            tStatus.text = "GPS tidak tersedia"
        }
    }

    override fun onResume() {
        super.onResume()
        val sm = getSystemService(Context.SENSOR_SERVICE) as SensorManager
        sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)?.let { sm.registerListener(this, it, SensorManager.SENSOR_DELAY_UI) }
    }

    override fun onPause() {
        super.onPause()
        (getSystemService(Context.SENSOR_SERVICE) as SensorManager).unregisterListener(this)
    }

    override fun onDestroy() {
        super.onDestroy()
        try { (getSystemService(Context.LOCATION_SERVICE) as LocationManager).removeUpdates(this) } catch (_: Exception) {}
        try { logWriter?.close() } catch (_: Exception) {}
    }

    override fun onSensorChanged(e: SensorEvent) {
        if (e.sensor.type != Sensor.TYPE_ROTATION_VECTOR) return
        val r = FloatArray(9); val o = FloatArray(3)
        SensorManager.getRotationMatrixFromVector(r, e.values)
        SensorManager.getOrientation(r, o)
        azimut = Math.toDegrees(o[0].toDouble()).toFloat()
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    @Deprecated("Deprecated in Java")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) { tStatus.text = "GPS dimatikan" }

    override fun onLocationChanged(loc: Location) {
        mockTerakhir = if (Build.VERSION.SDK_INT >= 31) loc.isMock else @Suppress("DEPRECATION") loc.isFromMockProvider
        val f = Fix(loc.latitude, loc.longitude, if (loc.hasAccuracy()) loc.accuracy else 99f, System.currentTimeMillis(),
            if (loc.hasSpeed()) loc.speed else 0f)
        riwayat.addLast(f)
        while (riwayat.size > 0 && f.waktu - riwayat.first().waktu > 10_000) riwayat.removeFirst()
        fixTerakhir = f
        proses(f)
    }

    /** Posisi halus: rata-rata berbobot 1/akurasi² dari bacaan 10 detik terakhir saat diam (kecepatan < 1 m/s). */
    private fun posisiHalus(f: Fix): DoubleArray {
        if (!halus || f.kecepatan >= 1f || riwayat.size < 2) return doubleArrayOf(f.lat, f.lon, f.akurasi.toDouble())
        var sw = 0.0; var sLat = 0.0; var sLon = 0.0; var minAcc = 999.0
        for (r in riwayat) {
            val w = 1.0 / (r.akurasi.toDouble().coerceAtLeast(1.0)).let { it * it }
            sw += w; sLat += r.lat * w; sLon += r.lon * w
            if (r.akurasi < minAcc) minAcc = r.akurasi.toDouble()
        }
        return doubleArrayOf(sLat / sw, sLon / sw, minAcc)
    }

    // ---------- Zona ----------
    private fun proses(f: Fix) {
        jmlBacaan++
        val p = posisiHalus(f)
        if (titik.isEmpty()) {
            tStatus.text = "Belum ada titik"
            tStatusSub.text = "Impor CSV atau buat titik contoh"
            tPanah.text = ""
            warnaiKartu(abu)
            tulisGps(f, p, null, Double.NaN)
            return
        }
        val urut = titik.map { it to Geo.jarak(p[0], p[1], it.lat, it.lon) }.sortedBy { it.second }
        val (dekat, d) = urut.first()
        val sebelum = zonaAktif

        if (zonaAktif == null) {
            if (d <= buffer) {
                if (calonMasuk == dekat.nama) hitungMasuk++ else { calonMasuk = dekat.nama; hitungMasuk = 1 }
                if (hitungMasuk >= nStabil) { zonaAktif = dekat.nama; hitungKeluar = 0 }
            } else { calonMasuk = null; hitungMasuk = 0 }
        } else {
            val aktif = titik.firstOrNull { it.nama == zonaAktif }
            val dAktif = if (aktif == null) Double.MAX_VALUE else Geo.jarak(p[0], p[1], aktif.lat, aktif.lon)
            if (dAktif > buffer + marginKeluar || (dekat.nama != zonaAktif && d <= buffer && d < dAktif - 3)) hitungKeluar++ else hitungKeluar = 0
            if (hitungKeluar >= nStabil) { zonaAktif = null; hitungKeluar = 0; calonMasuk = null; hitungMasuk = 0 }
        }

        if (sebelum != zonaAktif) {
            if (zonaAktif != null) { catat("MASUK zona $zonaAktif (jarak ${d.roundToInt()} m, ±${p[2].roundToInt()} m)"); getar() }
            else { catat("KELUAR zona $sebelum"); if (jmlBacaan > 0) jmlBerkedip++ }
        }

        val target = if (zonaAktif != null) titik.first { it.nama == zonaAktif } else dekat
        val dTarget = Geo.jarak(p[0], p[1], target.lat, target.lon)
        val arah = Geo.arah(p[0], p[1], target.lat, target.lon)
        if (zonaAktif != null) {
            tStatus.text = "DI ZONA ${target.nama}"
            tStatusSub.text = "${dTarget.roundToInt()} m dari titik · buffer $buffer m"
            warnaiKartu(hijau)
        } else {
            tStatus.text = "Menuju ${target.nama}"
            tStatusSub.text = "${dTarget.roundToInt()} m · ${mataAngin(arah)}" + if (hitungMasuk > 0) " · menstabilkan ($hitungMasuk/$nStabil)" else ""
            warnaiKartu(if (p[2] > buffer) oranye else abu)
        }
        tPanah.text = "↑"
        tPanah.rotation = if (azimut.isNaN()) arah.toFloat() else (arah - azimut).toFloat()
        tulisGps(f, p, target, dTarget)
        isiDaftar(urut)
        tulisLog(f, p, target.nama, dTarget, if (zonaAktif != null) "di_zona" else "luar")
    }

    private fun tulisGps(f: Fix, p: DoubleArray, t: Titik?, d: Double) {
        val umur = (System.currentTimeMillis() - f.waktu) / 1000
        val peringatan = when {
            mockTerakhir -> " · LOKASI TIRUAN"
            p[2] > buffer -> " · akurasi lebih besar dari buffer"
            else -> ""
        }
        tGps.text = "GPS ±${f.akurasi.roundToInt()} m" + (if (halus) " (halus ±${p[2].roundToInt()} m)" else "") +
            " · ${umur}s lalu · ${f.kecepatan.let { "%.1f".format(it) }} m/s$peringatan\n" +
            Geo.teksUtm(p[0], p[1]) + "  ·  bacaan $jmlBacaan · keluar-masuk $jmlBerkedip"
    }

    private fun isiDaftar(urut: List<Pair<Titik, Double>>?) {
        daftar.removeAllViews()
        val isi = urut ?: titik.map { it to Double.NaN }
        if (isi.isEmpty()) { daftar.addView(teks("Belum ada titik.", 13f, abu)); return }
        for ((t, d) in isi.take(12)) {
            val di = t.nama == zonaAktif
            val baris = teks("${t.nama}    " + (if (d.isNaN()) "-" else "${d.roundToInt()} m") + if (di) "    di zona" else "",
                15f, if (di) hijau else Color.parseColor("#1F2933"), di)
            baris.setPadding(dp(10), dp(10), dp(10), dp(10))
            baris.background = GradientDrawable().apply { cornerRadius = dp(8).toFloat(); setColor(Color.WHITE); setStroke(1, Color.parseColor("#E3E7EA")) }
            daftar.addView(baris, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(6) })
        }
    }

    private fun mataAngin(deg: Double): String {
        val a = ((deg % 360) + 360) % 360
        val n = listOf("utara", "timur laut", "timur", "tenggara", "selatan", "barat daya", "barat", "barat laut")
        return n[((a + 22.5) / 45).toInt() % 8]
    }

    private fun getar() {
        try {
            val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(250, VibrationEffect.DEFAULT_AMPLITUDE))
        } catch (_: Exception) {}
    }

    // ---------- Titik ----------
    private fun simpanTitik() {
        val a = JSONArray()
        for (t in titik) a.put(JSONObject().put("n", t.nama).put("la", t.lat).put("lo", t.lon))
        getSharedPreferences("uji_zona", MODE_PRIVATE).edit().putString("titik", a.toString()).apply()
    }

    private fun muatTitik() {
        val s = getSharedPreferences("uji_zona", MODE_PRIVATE).getString("titik", null) ?: return
        try {
            val a = JSONArray(s)
            titik = MutableList(a.length()) { i -> a.getJSONObject(i).let { Titik(it.getString("n"), it.getDouble("la"), it.getDouble("lo")) } }
        } catch (_: Exception) {}
    }

    /** Enam titik contoh di sekitar posisi sekarang, berjarak ±40 m, supaya bisa diuji di mana saja. */
    private fun buatContoh() {
        val f = fixTerakhir ?: run { Toast.makeText(this, "Tunggu GPS dulu", Toast.LENGTH_SHORT).show(); return }
        val off = listOf(0.0 to 0.0, 40.0 to 0.0, 80.0 to 20.0, 120.0 to 0.0, 160.0 to 30.0, 200.0 to 0.0)
        titik = off.mapIndexed { i, (timur, utara) ->
            val dLat = utara / 111_320.0
            val dLon = timur / (111_320.0 * cos(Math.toRadians(f.lat)))
            Titik("RB.${i + 1}", f.lat + dLat, f.lon + dLon)
        }.toMutableList()
        simpanTitik(); catat("titik contoh dibuat (6 titik, ±40 m ke arah timur)")
        zonaAktif = null; proses(f)
    }

    private fun pilihCsv() {
        val i = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
        startActivityForResult(i, 42)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 42 && resultCode == RESULT_OK) data?.data?.let { bacaCsv(it) }
    }

    private fun bacaCsv(uri: Uri) {
        val baris = try {
            contentResolver.openInputStream(uri)?.bufferedReader()?.readLines()?.filter { it.isNotBlank() } ?: emptyList()
        } catch (e: Exception) { emptyList() }
        if (baris.size < 2) { Toast.makeText(this, "CSV kosong atau tidak terbaca", Toast.LENGTH_LONG).show(); return }
        val pemisah = listOf(';', '\t', ',').maxByOrNull { c -> baris[0].count { it == c } } ?: ','
        val kepala = baris[0].split(pemisah).map { it.trim().trim('"').lowercase() }
        fun cari(vararg k: String) = kepala.indexOfFirst { h -> k.any { h == it } }.let { if (it >= 0) it else kepala.indexOfFirst { h -> k.any { h.contains(it) } } }
        val iNama = cari("pal", "nama", "titik", "kode", "no")
        val iY = cari("lat", "lintang", "y", "northing")
        val iX = cari("lon", "lng", "bujur", "x", "easting")
        if (iY < 0 || iX < 0) { Toast.makeText(this, "Kolom koordinat tidak ditemukan (lat/lon atau X/Y)", Toast.LENGTH_LONG).show(); return }
        val mentah = baris.drop(1).mapIndexedNotNull { idx, b ->
            val c = b.split(pemisah).map { it.trim().trim('"') }
            val x = c.getOrNull(iX)?.replace(',', '.')?.toDoubleOrNull()
            val y = c.getOrNull(iY)?.replace(',', '.')?.toDoubleOrNull()
            if (x == null || y == null) null else Triple(c.getOrNull(iNama)?.ifBlank { null } ?: "T${idx + 1}", x, y)
        }
        if (mentah.isEmpty()) { Toast.makeText(this, "Tidak ada baris koordinat yang valid", Toast.LENGTH_LONG).show(); return }
        if (abs(mentah[0].second) > 1000) {
            val zona = (46..54).toList()
            AlertDialog.Builder(this).setTitle("Koordinat UTM. Pilih zona (selatan)")
                .setItems(zona.map { "${it}S" }.toTypedArray()) { _, w ->
                    pakaiTitik(mentah.map { (n, x, y) -> val ll = Geo.dariUtm(x, y, zona[w], true); Titik(n, ll[0], ll[1]) }, "UTM ${zona[w]}S")
                }.show()
        } else pakaiTitik(mentah.map { (n, x, y) -> Titik(n, y, x) }, "lat/lon")
    }

    private fun pakaiTitik(t: List<Titik>, asal: String) {
        titik = t.toMutableList(); simpanTitik(); zonaAktif = null
        catat("impor ${t.size} titik ($asal)")
        Toast.makeText(this, "${t.size} titik dimuat", Toast.LENGTH_SHORT).show()
        fixTerakhir?.let { proses(it) } ?: isiDaftar(null)
    }

    // ---------- Log ----------
    private fun mulaiLog() {
        try {
            val dir = File(cacheDir, "bagikan").apply { mkdirs() }
            logFile = File(dir, "uji-zona-${fmtBerkas.format(Date())}.csv")
            logWriter = FileWriter(logFile!!, true).apply {
                write("waktu,lat,lon,akurasi_m,lat_halus,lon_halus,akurasi_halus_m,kecepatan_ms,mock,titik,jarak_m,buffer_m,status,kejadian\n")
                flush()
            }
        } catch (_: Exception) {}
    }

    private fun tulisLog(f: Fix, p: DoubleArray, nama: String, d: Double, status: String, ev: String = "") {
        try {
            logWriter?.apply {
                write(listOf(fmtJam.format(Date(f.waktu)), "%.7f".format(Locale.US, f.lat), "%.7f".format(Locale.US, f.lon),
                    "%.1f".format(Locale.US, f.akurasi), "%.7f".format(Locale.US, p[0]), "%.7f".format(Locale.US, p[1]),
                    "%.1f".format(Locale.US, p[2]), "%.1f".format(Locale.US, f.kecepatan), mockTerakhir.toString(), nama,
                    "%.1f".format(Locale.US, d), buffer.toString(), status, ev).joinToString(",") + "\n")
                flush()
            }
        } catch (_: Exception) {}
    }

    private fun catat(s: String) {
        val baris = "${fmtJam.format(Date())}  $s"
        kejadian.addFirst(baris)
        while (kejadian.size > 8) kejadian.removeLast()
        if (::tKejadian.isInitialized) tKejadian.text = kejadian.joinToString("\n")
        val f = fixTerakhir
        if (f != null) tulisLog(f, posisiHalus(f), zonaAktif ?: "", Double.NaN, if (zonaAktif != null) "di_zona" else "luar", s.replace(',', ';'))
    }

    private fun bagikanLog() {
        val f = logFile ?: return
        try { logWriter?.flush() } catch (_: Exception) {}
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", f)
        val i = Intent(Intent.ACTION_SEND).setType("text/csv").putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        startActivity(Intent.createChooser(i, "Bagikan log uji zona"))
    }
}
