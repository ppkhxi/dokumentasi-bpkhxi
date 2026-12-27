/*
 * dkpoint — Menu Peta Native (Sebaran Peta) — versi rancangan 1
 * ---------------------------------------------------------------
 * Satu file, ditaruh di:
 *   android/app/src/main/java/id/bpkh/dokumentasi/peta/PetaActivity.kt
 *
 * Isi:
 *   1. Peta dasar offline dari FILE (PMTiles / MBTiles / style.json), bukan cache browsing.
 *   2. Lapisan kerja: satu lapisan berisi BANYAK objek (titik/garis/poligon), disimpan di SQLite.
 *   3. Label per lapisan: ON/OFF jelas, pilih kolom label, label muncul mulai skala tertentu.
 *   4. Simbol per kategori (warna menurut kolom pilihan, mis. kondisi patok).
 *   5. Digitasi dengan tanda silang + snapping + GPS rata-rata, formulir atribut (kolom wajib, foto, ingat isian).
 *   6. Hak edit: hanya pembuat objek yang bisa mengubah/menghapus objeknya.
 *   7. Edit bentuk (pilih/pindah/sisip/hapus titik, urungkan).
 *   8. Foto geotag dkpoint (Pictures/dkpoint, EXIF GPS) tampil sebagai cluster, difilter per room.
 *   9. Peta kerja GeoPDF ArcGIS: baca BBox+LPTS+GPTS, potong ke bingkai peta, tempel 4 sudut (miring ikut).
 *      Gambar/PDF tanpa georeferensi: kalibrasi titik ikat >=3 dengan residual & RMSE.
 *  10. Ukur jarak/luas, rekam jejak, navigasi ke titik, koordinat UTM/DD, pencarian, ekspor GeoJSON/KML.
 *  11. Kualitas GNSS: status fix, akurasi, satelit per konstelasi, HDOP/VDOP, L5; disimpan di titik GPS.
 *  12. Tombol Kamera membuka Kamera X dkpoint dan kembali ke peta setelah foto tersimpan.
 *
 * Belum termasuk (tahap berikutnya): sinkron room/MEGA, berbagi antar room, GeoTIFF, edit lubang poligon.
 */
package id.bpkh.dokumentasi.peta

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PointF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.pdf.PdfRenderer
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.GnssStatus
import android.location.Location
import android.location.OnNmeaMessageListener
import android.location.LocationListener
import android.location.LocationManager
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.MediaStore
import android.text.InputType
import android.util.Size
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import com.google.gson.JsonObject
import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.geometry.LatLngQuad
import org.maplibre.android.location.LocationComponentActivationOptions
import org.maplibre.android.location.modes.CameraMode
import org.maplibre.android.location.modes.RenderMode
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.FillLayer
import org.maplibre.android.style.layers.Layer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.RasterLayer
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.layers.PropertyFactory as PF
import org.maplibre.android.style.sources.GeoJsonOptions
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.android.style.sources.ImageSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point
import org.maplibre.geojson.Polygon
import org.xmlpull.v1.XmlPullParser
import java.io.File
import java.io.InputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.regex.Pattern
import java.util.zip.Inflater
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/* ============================================================
 * 1. MODEL DATA
 * ============================================================ */

/** Definisi kolom atribut sebuah lapisan. tipe: teks | angka | pilihan | foto */
data class Kolom(
    val k: String, val nama: String, val tipe: String = "teks",
    val wajib: Boolean = false, val opsi: List<String> = emptyList()
) {
    fun json() = JSONObject().put("k", k).put("nama", nama).put("tipe", tipe)
        .put("wajib", wajib).put("opsi", JSONArray(opsi))

    companion object {
        fun dari(o: JSONObject) = Kolom(
            o.getString("k"), o.optString("nama", o.getString("k")), o.optString("tipe", "teks"),
            o.optBoolean("wajib"), o.optJSONArray("opsi")?.let { a -> List(a.length()) { a.getString(it) } } ?: emptyList()
        )
        fun daftarJson(l: List<Kolom>) = JSONArray().apply { l.forEach { put(it.json()) } }.toString()
        fun daftarDari(s: String?): List<Kolom> {
            if (s.isNullOrBlank()) return emptyList()
            val a = JSONArray(s); return List(a.length()) { dari(a.getJSONObject(it)) }
        }
    }
}

/** Satu lapisan kerja = satu "SHP": banyak objek dengan skema kolom yang sama. */
data class Lapisan(
    val id: Long, var nama: String, val jenis: String /* titik|garis|poligon */,
    val scope: String /* pribadi|room */, val room: String, val owner: String,
    var kolom: List<Kolom>, var tampil: Boolean = true, var label: Boolean = true,
    var labelField: String = "", var labelMinZoom: Float = 0f, var symField: String = "",
    var warna: Int = PRI,
    /** Simbologi lengkap (lihat Simbologi.kt). Kosong = warna tunggal / kategori lama. */
    var gaya: JSONObject = JSONObject()
)

/** Satu objek di dalam lapisan. geom = daftar [lon, lat]; poligon = cincin luar tanpa titik penutup. */
data class Objek(
    val uuid: String, val lapisanId: Long, var geom: MutableList<DoubleArray>, var attr: JSONObject,
    val dibuatOleh: String, val dibuatPada: Long, var diubahPada: Long
)

/** Peta kerja raster (GeoPDF/PDF/gambar). aff = affine piksel(u,v) -> UTM(E,N): E=a*u+b*v+c ; N=d*u+e*v+f */
data class PetaKerja(
    val id: Long, var nama: String, val file: String, val w: Int, val h: Int,
    var aff: DoubleArray, val zona: Int, val selatan: Boolean,
    var opasitas: Float = 0.85f, var tampil: Boolean = true,
    var ikat: JSONArray = JSONArray(), val sumber: String = "" /* "geopdf" | "manual" */
)

/** nama = DISPLAY_NAME; dkpoint menamai foto KODEROOM_IDUSER_NNN_lat_lon.jpg */
data class FotoGeo(val uri: Uri, val lat: Double, val lon: Double, val waktu: String, val room: String, val catatan: String, val nama: String = "")

const val PRI = 0xFF0A56D0.toInt()       // biru dkpoint, hanya untuk aksi utama
const val INK = 0xFF14213D.toInt()
const val T2 = 0xFF56627A.toInt()
const val GARIS = 0xFFE4E8EF.toInt()
const val OK = 0xFF1E8E3E.toInt()
const val WARN = 0xFFE37400.toInt()
const val BAD = 0xFFD93025.toInt()
const val EKOR_DETIK = 60                 // panjang jejak gerak memudar (detik)
const val TINGGI_LACI = 64                 // tinggi bilah menu bawah (dp), sama dengan navbar dkpoint
const val SNAP = 0xFFE91E63.toInt()
const val FOTO = 0xFF7B1FA2.toInt()
val PAL = intArrayOf(0xFF1E8E3E.toInt(), 0xFFE37400.toInt(), 0xFFD93025.toInt(), 0xFF7B1FA2.toInt(), 0xFF00838F.toInt(), 0xFF5D4037.toInt())

/* ============================================================
 * 2. DATABASE (SQLite)
 * ============================================================ */

class DbPeta(ctx: Context) : SQLiteOpenHelper(ctx, "peta_native.db", null, 2) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE lapisan(id INTEGER PRIMARY KEY AUTOINCREMENT, nama TEXT, jenis TEXT, scope TEXT, room TEXT, owner TEXT, kolom TEXT, tampil INTEGER, label INTEGER, label_field TEXT, label_minzoom REAL, sym_field TEXT, warna INTEGER, gaya TEXT)")
        db.execSQL("CREATE TABLE objek(uuid TEXT PRIMARY KEY, lapisan_id INTEGER, geom TEXT, attr TEXT, dibuat_oleh TEXT, dibuat_pada INTEGER, diubah_pada INTEGER, dihapus INTEGER DEFAULT 0)")
        db.execSQL("CREATE INDEX ix_objek_lap ON objek(lapisan_id)")
        db.execSQL("CREATE TABLE petakerja(id INTEGER PRIMARY KEY AUTOINCREMENT, nama TEXT, file TEXT, w INTEGER, h INTEGER, aff TEXT, zona INTEGER, selatan INTEGER, opasitas REAL, tampil INTEGER, ikat TEXT, sumber TEXT, room TEXT)")
    }

    override fun onUpgrade(db: SQLiteDatabase, a: Int, b: Int) {
        if (a < 2) db.execSQL("ALTER TABLE lapisan ADD COLUMN gaya TEXT")
    }

    fun lapisan(room: String): MutableList<Lapisan> {
        val out = mutableListOf<Lapisan>()
        readableDatabase.rawQuery("SELECT * FROM lapisan WHERE room=? ORDER BY id", arrayOf(room)).use { c ->
            while (c.moveToNext()) out += Lapisan(
                c.getLong(0), c.getString(1), c.getString(2), c.getString(3), c.getString(4), c.getString(5),
                Kolom.daftarDari(c.getString(6)), c.getInt(7) == 1, c.getInt(8) == 1, c.getString(9) ?: "",
                c.getFloat(10), c.getString(11) ?: "", c.getInt(12),
                try { JSONObject(c.getString(c.getColumnIndexOrThrow("gaya")) ?: "{}") } catch (e: Exception) { JSONObject() }
            )
        }
        return out
    }

    fun simpanLapisan(l: Lapisan): Long {
        val v = ContentValues().apply {
            put("nama", l.nama); put("jenis", l.jenis); put("scope", l.scope); put("room", l.room); put("owner", l.owner)
            put("kolom", Kolom.daftarJson(l.kolom)); put("tampil", if (l.tampil) 1 else 0); put("label", if (l.label) 1 else 0)
            put("label_field", l.labelField); put("label_minzoom", l.labelMinZoom); put("sym_field", l.symField); put("warna", l.warna)
            put("gaya", l.gaya.toString())
        }
        return if (l.id > 0) { writableDatabase.update("lapisan", v, "id=?", arrayOf("${l.id}")); l.id }
        else writableDatabase.insert("lapisan", null, v)
    }

    fun hapusLapisan(id: Long) {
        writableDatabase.delete("objek", "lapisan_id=?", arrayOf("$id"))
        writableDatabase.delete("lapisan", "id=?", arrayOf("$id"))
    }

    fun objek(lapId: Long): MutableList<Objek> {
        val out = mutableListOf<Objek>()
        readableDatabase.rawQuery(
            "SELECT uuid,lapisan_id,geom,attr,dibuat_oleh,dibuat_pada,diubah_pada FROM objek WHERE lapisan_id=? AND dihapus=0 ORDER BY dibuat_pada",
            arrayOf("$lapId")
        ).use { c ->
            while (c.moveToNext()) out += Objek(
                c.getString(0), c.getLong(1), geomDari(c.getString(2)), JSONObject(c.getString(3) ?: "{}"),
                c.getString(4), c.getLong(5), c.getLong(6)
            )
        }
        return out
    }

    fun simpanObjek(o: Objek) {
        val v = ContentValues().apply {
            put("uuid", o.uuid); put("lapisan_id", o.lapisanId); put("geom", geomJson(o.geom)); put("attr", o.attr.toString())
            put("dibuat_oleh", o.dibuatOleh); put("dibuat_pada", o.dibuatPada); put("diubah_pada", o.diubahPada); put("dihapus", 0)
        }
        writableDatabase.insertWithOnConflict("objek", null, v, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun tandaiHapus(uuid: String, hapus: Boolean) {
        writableDatabase.update("objek", ContentValues().apply { put("dihapus", if (hapus) 1 else 0); put("diubah_pada", System.currentTimeMillis()) }, "uuid=?", arrayOf(uuid))
    }

    fun hapusPermanen(uuid: String) { writableDatabase.delete("objek", "uuid=?", arrayOf(uuid)) }

    fun petaKerja(room: String): MutableList<PetaKerja> {
        val out = mutableListOf<PetaKerja>()
        readableDatabase.rawQuery("SELECT id,nama,file,w,h,aff,zona,selatan,opasitas,tampil,ikat,sumber FROM petakerja WHERE room=? ORDER BY id", arrayOf(room)).use { c ->
            while (c.moveToNext()) {
                val a = JSONArray(c.getString(5))
                out += PetaKerja(
                    c.getLong(0), c.getString(1), c.getString(2), c.getInt(3), c.getInt(4), DoubleArray(6) { a.getDouble(it) },
                    c.getInt(6), c.getInt(7) == 1, c.getFloat(8), c.getInt(9) == 1, JSONArray(c.getString(10) ?: "[]"), c.getString(11) ?: ""
                )
            }
        }
        return out
    }

    fun simpanPetaKerja(p: PetaKerja, room: String): Long {
        val v = ContentValues().apply {
            put("nama", p.nama); put("file", p.file); put("w", p.w); put("h", p.h); put("aff", JSONArray(p.aff.toList()).toString())
            put("zona", p.zona); put("selatan", if (p.selatan) 1 else 0); put("opasitas", p.opasitas); put("tampil", if (p.tampil) 1 else 0)
            put("ikat", p.ikat.toString()); put("sumber", p.sumber); put("room", room)
        }
        return if (p.id > 0) { writableDatabase.update("petakerja", v, "id=?", arrayOf("${p.id}")); p.id }
        else writableDatabase.insert("petakerja", null, v)
    }

    fun hapusPetaKerja(id: Long) { writableDatabase.delete("petakerja", "id=?", arrayOf("$id")) }

    companion object {
        fun geomJson(g: List<DoubleArray>) = JSONArray().apply { g.forEach { put(JSONArray().put(it[0]).put(it[1])) } }.toString()
        fun geomDari(s: String?): MutableList<DoubleArray> {
            val a = JSONArray(s ?: "[]")
            return MutableList(a.length()) { val p = a.getJSONArray(it); doubleArrayOf(p.getDouble(0), p.getDouble(1)) }
        }
    }
}

/* ============================================================
 * 3. GEODESI: UTM WGS84, jarak, luas, affine
 * ============================================================ */

object Geo {
    private const val A = 6378137.0
    private const val F = 1 / 298.257223563
    private const val K0 = 0.9996
    private val E2 = F * (2 - F)
    private val EP2 = E2 / (1 - E2)

    fun zona(lon: Double) = (floor((lon + 180) / 6).toInt() + 1).coerceIn(1, 60)

    /** lat/lon -> (E, N) pada zona tertentu (selatan = false easting 10.000.000) */
    fun keUtm(lat: Double, lon: Double, zona: Int = zona(lon), selatan: Boolean = lat < 0): DoubleArray {
        val phi = Math.toRadians(lat)
        val lam0 = Math.toRadians((zona - 1) * 6 - 180 + 3.0)
        val n = A / sqrt(1 - E2 * sin(phi).pow(2))
        val t = tan(phi).pow(2)
        val c = EP2 * cos(phi).pow(2)
        val a = (Math.toRadians(lon) - lam0) * cos(phi)
        val e4 = E2 * E2; val e6 = e4 * E2
        val m = A * ((1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi - (3 * E2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * sin(2 * phi) +
                (15 * e4 / 256 + 45 * e6 / 1024) * sin(4 * phi) - (35 * e6 / 3072) * sin(6 * phi))
        val e = K0 * n * (a + (1 - t + c) * a.pow(3) / 6 + (5 - 18 * t + t * t + 72 * c - 58 * EP2) * a.pow(5) / 120) + 500000.0
        var nn = K0 * (m + n * tan(phi) * (a * a / 2 + (5 - t + 9 * c + 4 * c * c) * a.pow(4) / 24 +
                (61 - 58 * t + t * t + 600 * c - 330 * EP2) * a.pow(6) / 720))
        if (selatan) nn += 10000000.0
        return doubleArrayOf(e, nn)
    }

    /** (E, N) -> lat/lon */
    fun dariUtm(e: Double, n: Double, zona: Int, selatan: Boolean): DoubleArray =
        dariTm(e, n, (zona - 1) * 6 - 180 + 3.0, K0, 500000.0, if (selatan) 10000000.0 else 0.0)

    private fun busur(phi: Double): Double {
        val e4 = E2 * E2; val e6 = e4 * E2
        return A * ((1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi - (3 * E2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * sin(2 * phi) +
                (15 * e4 / 256 + 45 * e6 / 1024) * sin(4 * phi) - (35 * e6 / 3072) * sin(6 * phi))
    }

    /** Transverse Mercator umum (UTM, TM-3, dst.): (E, N) -> lat/lon. lon0/lat0 dalam derajat. */
    fun dariTm(e: Double, n: Double, lon0: Double, k0: Double, fe: Double, fn: Double, lat0: Double = 0.0): DoubleArray {
        val x = e - fe
        val y = n - fn + k0 * busur(Math.toRadians(lat0))
        val e4 = E2 * E2; val e6 = e4 * E2
        val mu = y / k0 / (A * (1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256))
        val e1 = (1 - sqrt(1 - E2)) / (1 + sqrt(1 - E2))
        val p1 = mu + (3 * e1 / 2 - 27 * e1.pow(3) / 32) * sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1.pow(4) / 32) * sin(4 * mu) +
                (151 * e1.pow(3) / 96) * sin(6 * mu) + (1097 * e1.pow(4) / 512) * sin(8 * mu)
        val n1 = A / sqrt(1 - E2 * sin(p1).pow(2))
        val t1 = tan(p1).pow(2)
        val c1 = EP2 * cos(p1).pow(2)
        val r1 = A * (1 - E2) / (1 - E2 * sin(p1).pow(2)).pow(1.5)
        val d = x / (n1 * k0)
        val lat = p1 - (n1 * tan(p1) / r1) * (d * d / 2 - (5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * d.pow(4) / 24 +
                (61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) * d.pow(6) / 720)
        val lon = Math.toRadians(lon0) +
                (d - (1 + 2 * t1 + c1) * d.pow(3) / 6 + (5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) * d.pow(5) / 120) / cos(p1)
        return doubleArrayOf(Math.toDegrees(lat), Math.toDegrees(lon))
    }

    fun teksUtm(lat: Double, lon: Double): String {
        val z = zona(lon); val u = keUtm(lat, lon, z)
        return "${z}${if (lat < 0) "S" else "N"} ${u[0].roundToInt()} ${u[1].roundToInt()}"
    }

    fun jarak(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val r = 6371008.8
        val dLat = Math.toRadians(lat2 - lat1); val dLon = Math.toRadians(lon2 - lon1)
        val h = sin(dLat / 2).pow(2) + cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLon / 2).pow(2)
        return 2 * r * Math.asin(sqrt(min(1.0, h)))
    }

    fun arah(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val p1 = Math.toRadians(lat1); val p2 = Math.toRadians(lat2); val dl = Math.toRadians(lon2 - lon1)
        val y = sin(dl) * cos(p2); val x = cos(p1) * sin(p2) - sin(p1) * cos(p2) * cos(dl)
        return (Math.toDegrees(atan2(y, x)) + 360) % 360
    }

    /** panjang garis (m). g = [lon,lat] */
    fun panjang(g: List<DoubleArray>, tutup: Boolean = false): Double {
        var s = 0.0
        for (i in 1 until g.size) s += jarak(g[i - 1][1], g[i - 1][0], g[i][1], g[i][0])
        if (tutup && g.size > 2) s += jarak(g.last()[1], g.last()[0], g[0][1], g[0][0])
        return s
    }

    /** luas poligon (m²) di proyeksi UTM zona centroid */
    fun luas(g: List<DoubleArray>): Double {
        if (g.size < 3) return 0.0
        val lon = g.sumOf { it[0] } / g.size; val lat = g.sumOf { it[1] } / g.size
        val z = zona(lon); val s = lat < 0
        val p = g.map { keUtm(it[1], it[0], z, s) }
        var a = 0.0
        for (i in p.indices) { val j = (i + 1) % p.size; a += p[i][0] * p[j][1] - p[j][0] * p[i][1] }
        return abs(a) / 2
    }

    fun teksJarak(m: Double) = if (m >= 1000) String.format(Locale.US, "%.2f km", m / 1000) else "${m.roundToInt()} m"
    fun teksLuas(m2: Double) = if (m2 >= 10000) String.format(Locale.US, "%.3f ha", m2 / 10000) else "${m2.roundToInt()} m²"

    /** Kuadrat terkecil affine: src (u,v) -> dst (x,y). Hasil [a,b,c,d,e,f]: x=a*u+b*v+c, y=d*u+e*v+f */
    fun fitAffine(src: List<DoubleArray>, dst: List<DoubleArray>): DoubleArray? {
        if (src.size < 3) return null
        val m = Array(3) { DoubleArray(3) }
        val bx = DoubleArray(3); val by = DoubleArray(3)
        for (i in src.indices) {
            val r = doubleArrayOf(src[i][0], src[i][1], 1.0)
            for (p in 0..2) { for (q in 0..2) m[p][q] += r[p] * r[q]; bx[p] += r[p] * dst[i][0]; by[p] += r[p] * dst[i][1] }
        }
        val x = solve3(m, bx) ?: return null
        val y = solve3(m, by) ?: return null
        return doubleArrayOf(x[0], x[1], x[2], y[0], y[1], y[2])
    }

    private fun solve3(m: Array<DoubleArray>, b: DoubleArray): DoubleArray? {
        val a = Array(3) { i -> doubleArrayOf(m[i][0], m[i][1], m[i][2], b[i]) }
        for (c in 0..2) {
            var p = c; for (r in c + 1..2) if (abs(a[r][c]) > abs(a[p][c])) p = r
            if (abs(a[p][c]) < 1e-12) return null
            val t = a[c]; a[c] = a[p]; a[p] = t
            for (r in 0..2) if (r != c) { val f = a[r][c] / a[c][c]; for (k in c..3) a[r][k] -= f * a[c][k] }
        }
        return DoubleArray(3) { a[it][3] / a[it][it] }
    }

    fun terapkan(aff: DoubleArray, u: Double, v: Double) = doubleArrayOf(aff[0] * u + aff[1] * v + aff[2], aff[3] * u + aff[4] * v + aff[5])

    fun balik(aff: DoubleArray, x: Double, y: Double): DoubleArray {
        val det = aff[0] * aff[4] - aff[1] * aff[3]
        val dx = x - aff[2]; val dy = y - aff[5]
        return doubleArrayOf((aff[4] * dx - aff[1] * dy) / det, (-aff[3] * dx + aff[0] * dy) / det)
    }
}

/* ============================================================
 * 4. GEOPDF (ISO 32000 / OGC — format ekspor ArcGIS)
 *    Akar masalah versi lama: seluruh halaman direnggangkan ke kotak lat/lon,
 *    BBox & LPTS diabaikan, kemiringan grid UTM hilang.
 * ============================================================ */

data class GeoRef(val bbox: DoubleArray /* x1,y1,x2,y2 pt */, val lpts: DoubleArray, val gpts: DoubleArray /* lat,lon,... */)

object GeoPdf {
    private val ANGKA = Pattern.compile("[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?")
    private val OBJ = Pattern.compile("(\\d+)\\s+\\d+\\s+obj\\b")
    private val REF = Pattern.compile("^\\s*(\\d+)\\s+\\d+\\s+R")

    fun angka(s: String): DoubleArray {
        val m = ANGKA.matcher(s); val out = ArrayList<Double>()
        while (m.find()) out += m.group().toDouble()
        return out.toDoubleArray()
    }

    private fun larik(teks: String, kunci: String): DoubleArray? {
        val i = teks.indexOf(kunci); if (i < 0) return null
        val a = teks.indexOf('[', i); val b = teks.indexOf(']', a)
        if (a < 0 || b < 0 || a - i > kunci.length + 3) return null
        return angka(teks.substring(a + 1, b))
    }

    /** Baca georeferensi dari byte PDF. Mendukung objek biasa dan Object Stream terkompresi (FlateDecode). */
    fun baca(bytes: ByteArray): GeoRef? {
        val s = String(bytes, Charsets.ISO_8859_1)
        val objek = HashMap<Int, String>()
        val m = OBJ.matcher(s)
        while (m.find()) {
            val akhir = s.indexOf("endobj", m.end()).let { if (it < 0) s.length else it }
            if (akhir - m.end() < 200_000) objek[m.group(1)!!.toInt()] = s.substring(m.end(), akhir)
        }
        // Object stream (ArcGIS sering menyimpan halaman & VP di sini)
        for ((_, t) in objek.toMap()) {
            if (!Regex("/Type\\s*/ObjStm").containsMatchIn(t)) continue
            val n = Regex("/N\\s+(\\d+)").find(t)?.groupValues?.get(1)?.toInt() ?: continue
            val first = Regex("/First\\s+(\\d+)").find(t)?.groupValues?.get(1)?.toInt() ?: continue
            val data = isiStream(t) ?: continue
            val kepala = angka(data.substring(0, min(first, data.length)))
            for (k in 0 until n) {
                if (2 * k + 1 >= kepala.size) break
                val no = kepala[2 * k].toInt(); val off = first + kepala[2 * k + 1].toInt()
                val sel = if (2 * k + 3 < kepala.size) first + kepala[2 * k + 3].toInt() else data.length
                if (off in 0..data.length && sel in off..data.length) objek[no] = data.substring(off, sel)
            }
        }
        var terbaik: GeoRef? = null; var luasTerbaik = 0.0
        for (t in objek.values) {
            var i = t.indexOf("/BBox")
            while (i >= 0) {
                val sesudah = t.indexOf("/BBox", i + 5).let { if (it < 0) t.length else it }
                val sebelum = t.lastIndexOf("/BBox", i - 1).let { if (it < 0) max(0, i - 2000) else it + 5 }
                val wilayah = t.substring(sebelum, sesudah)
                val bbox = larik(t.substring(i), "/BBox")
                val im = wilayah.indexOf("/Measure")
                if (bbox != null && bbox.size == 4 && im >= 0) {
                    val sisa = wilayah.substring(im + 8)
                    val ukur = REF.matcher(sisa).let { r -> if (r.find()) objek[r.group(1)!!.toInt()] else sisa }
                    val g = ukur?.let { larik(it, "/GPTS") }
                    if (g != null && g.size >= 6 && g.size % 2 == 0) {
                        val l = larik(ukur, "/LPTS") ?: doubleArrayOf(0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 0.0)
                        val luas = abs((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]))
                        if (l.size == g.size && luas > luasTerbaik) { luasTerbaik = luas; terbaik = GeoRef(bbox, l, urutLatLon(g)) }
                    }
                }
                i = t.indexOf("/BBox", i + 5)
            }
        }
        return terbaik
    }

    /** GPTS standar: lat,lon. Bila nilai pertama |>90| berarti tertukar (lon,lat). */
    private fun urutLatLon(g: DoubleArray): DoubleArray {
        var tukar = false
        for (k in g.indices step 2) if (abs(g[k]) > 90) tukar = true
        if (!tukar) return g
        return DoubleArray(g.size) { if (it % 2 == 0) g[it + 1] else g[it - 1] }
    }

    private fun isiStream(t: String): String? {
        val a = t.indexOf("stream"); if (a < 0) return null
        var mulai = a + 6
        if (mulai < t.length && t[mulai] == '\r') mulai++
        if (mulai < t.length && t[mulai] == '\n') mulai++
        val b = t.indexOf("endstream", mulai); if (b < 0) return null
        val raw = t.substring(mulai, b).toByteArray(Charsets.ISO_8859_1)
        if (!t.substring(0, a).contains("FlateDecode")) return String(raw, Charsets.ISO_8859_1)
        return try {
            val inf = Inflater(); inf.setInput(raw)
            val out = java.io.ByteArrayOutputStream(); val buf = ByteArray(65536)
            while (!inf.finished()) { val n = inf.inflate(buf); if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break; out.write(buf, 0, n) }
            inf.end(); String(out.toByteArray(), Charsets.ISO_8859_1)
        } catch (e: Exception) { null }
    }

    /**
     * Hitung affine piksel(gambar terpotong) -> UTM dari LPTS/GPTS.
     * w,h = ukuran bitmap hasil potong BBox. Mengembalikan (aff, zona, selatan, rmse meter).
     */
    fun affineDari(r: GeoRef, w: Int, h: Int): Triple<DoubleArray, Pair<Int, Boolean>, Double>? {
        val n = r.gpts.size / 2
        val latC = (0 until n).sumOf { r.gpts[2 * it] } / n
        val lonC = (0 until n).sumOf { r.gpts[2 * it + 1] } / n
        val z = Geo.zona(lonC); val sel = latC < 0
        val src = (0 until n).map { doubleArrayOf(r.lpts[2 * it] * w, (1 - r.lpts[2 * it + 1]) * h) }
        val dst = (0 until n).map { Geo.keUtm(r.gpts[2 * it], r.gpts[2 * it + 1], z, sel) }
        val aff = Geo.fitAffine(src, dst) ?: return null
        val rmse = sqrt(src.indices.sumOf { val p = Geo.terapkan(aff, src[it][0], src[it][1]); (p[0] - dst[it][0]).pow(2) + (p[1] - dst[it][1]).pow(2) } / n)
        return Triple(aff, z to sel, rmse)
    }

    /** Render halaman 1, dipotong ke BBox bila ada. Sisi terpanjang <= maks piksel. */
    fun render(file: File, r: GeoRef?, maks: Int = 3072): Bitmap {
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { pdf ->
                pdf.openPage(0).use { hal ->
                    val pw = hal.width.toDouble(); val ph = hal.height.toDouble()
                    var x1 = 0.0; var y1 = 0.0; var x2 = pw; var y2 = ph
                    if (r != null) { x1 = min(r.bbox[0], r.bbox[2]); x2 = max(r.bbox[0], r.bbox[2]); y1 = min(r.bbox[1], r.bbox[3]); y2 = max(r.bbox[1], r.bbox[3]) }
                    val bw = x2 - x1; val bh = y2 - y1
                    val sk = min(4.0, min(maks / bw, maks / bh))
                    val bmp = Bitmap.createBitmap(max(1, (bw * sk).roundToInt()), max(1, (bh * sk).roundToInt()), Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(Color.WHITE)
                    val mx = Matrix().apply { postTranslate(-x1.toFloat(), -(ph - y2).toFloat()); postScale(sk.toFloat(), sk.toFloat()) }
                    hal.render(bmp, null, mx, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    return bmp
                }
            }
        }
    }
}

/* ============================================================
 * 4b. KUALITAS GNSS (GPS internal HP; siap untuk receiver RTK eksternal)
 * ============================================================ */

class KualitasGnss {
    var waktuLokasi = 0L
    var akurasi = Float.NaN
    var akurasiV = Float.NaN
    var ggaQ = -1            // NMEA GGA: 0 tidak valid, 1 GPS, 2 DGPS/SBAS, 4 RTK Fix, 5 RTK Float, 6 estimasi
    var satGga = -1
    var hdop = Double.NaN; var vdop = Double.NaN; var pdop = Double.NaN
    var modeGsa = 0          // 1 tidak fix, 2 = 2D, 3 = 3D
    var satDipakai = 0; var satTerlihat = 0
    var l5 = false
    var perKonstelasi = sortedMapOf<String, IntArray>()           // nama -> [dipakai, terlihat]
    var sinyal = listOf<Triple<String, Float, Boolean>>()         // label, C/N0 dB-Hz, dipakai

    fun adaFix(now: Long = System.currentTimeMillis()) = now - waktuLokasi < 5000 && !akurasi.isNaN()

    fun status(now: Long = System.currentTimeMillis()): String = when {
        !adaFix(now) -> "Belum fix"
        ggaQ == 4 -> "RTK Fix"; ggaQ == 5 -> "RTK Float"; ggaQ == 2 -> "DGPS/SBAS"; ggaQ == 6 -> "Estimasi"
        else -> "Single"
    }

    fun dimensi() = if (modeGsa == 2) "2D" else "3D"

    /** 0 = baik, 1 = sedang, 2 = buruk/belum fix */
    fun tingkat(now: Long = System.currentTimeMillis()): Int = when {
        !adaFix(now) -> 2
        ggaQ == 4 || ggaQ == 5 -> 0
        akurasi <= 5f && (satDipakai == 0 || satDipakai >= 8) -> 0
        akurasi <= 15f -> 1
        else -> 2
    }

    fun ringkas(): String {
        if (!adaFix()) return "BELUM FIX · ${satDipakai}/${satTerlihat} sat"
        val ikon = arrayOf("BAIK", "SEDANG", "BURUK")[tingkat()]
        val h = if (hdop.isNaN()) "" else String.format(Locale.US, " · HDOP %.1f", hdop)
        return "$ikon · ${dimensi()} · ${status()} · ±${akurasi.roundToInt()} m · ${satDipakai}/${satTerlihat} sat$h"
    }

    companion object {
        fun namaKonstelasi(t: Int) = when (t) {
            GnssStatus.CONSTELLATION_GPS -> "GPS"; GnssStatus.CONSTELLATION_GLONASS -> "GLONASS"
            GnssStatus.CONSTELLATION_GALILEO -> "Galileo"; GnssStatus.CONSTELLATION_BEIDOU -> "BeiDou"
            GnssStatus.CONSTELLATION_QZSS -> "QZSS"; GnssStatus.CONSTELLATION_SBAS -> "SBAS"
            7 -> "NavIC"; else -> "Lain"
        }
    }
}

object Nmea {
    /** Baca kalimat GGA/GSA ke dalam k. Aman untuk talker GP/GN/GL/GA/GB. */
    fun baca(kalimat: String, k: KualitasGnss) {
        val t = kalimat.trim().substringBefore('*')
        if (t.length < 7 || t[0] != '$') return
        val f = t.split(',')
        when (t.substring(3, 6)) {
            "GGA" -> {
                f.getOrNull(6)?.toIntOrNull()?.let { k.ggaQ = it }
                f.getOrNull(7)?.toIntOrNull()?.let { k.satGga = it }
                f.getOrNull(8)?.toDoubleOrNull()?.let { k.hdop = it }
            }
            "GSA" -> {
                f.getOrNull(2)?.toIntOrNull()?.let { k.modeGsa = it }
                f.getOrNull(15)?.toDoubleOrNull()?.let { k.pdop = it }
                f.getOrNull(16)?.toDoubleOrNull()?.let { k.hdop = it }
                f.getOrNull(17)?.toDoubleOrNull()?.let { k.vdop = it }
            }
        }
    }
}

/* ============================================================
 * 5. ACTIVITY PETA
 * ============================================================ */

class PetaActivity : Activity() {

    companion object {
        const val EXTRA_ROOM = "room"           // kode room aktif dari dkpoint
        const val EXTRA_PETUGAS = "petugas"     // nama petugas yang login
        const val EXTRA_ROOMS = "rooms"         // ArrayList<String> semua room yang diikuti (opsional)
        private const val RQ_IZIN = 1; private const val RQ_PAKET = 2; private const val RQ_IMPOR = 3
        private const val RQ_PETAKERJA = 4; private const val RQ_FOTO = 5
        private const val SNAP_DP = 18
    }

    private enum class Mode { NORMAL, DIGIT, UKUR, EDIT, IKAT }

    private lateinit var db: DbPeta
    private lateinit var mapView: MapView
    private var map: MapLibreMap? = null
    private var gaya: Style? = null
    private val ui = Handler(Looper.getMainLooper())
    private val prefs by lazy { getSharedPreferences("peta_native", MODE_PRIVATE) }

    private var saya = ""
    private var room = ""
    private var rooms = mutableListOf<String>()

    private var lapisan = mutableListOf<Lapisan>()
    private val objek = HashMap<Long, MutableList<Objek>>()
    private var petaKerja = mutableListOf<PetaKerja>()
    private var foto = listOf<FotoGeo>()
    private var fotoTampil = true
    private var fotoHanyaRoom = true

    private var labelSemua = true
    private var snapAktif = true
    private var modeTerik = false
    private var mode = Mode.NORMAL

    // digitasi / ukur / edit
    private var lapDigit: Lapisan? = null
    private val draft = mutableListOf<DoubleArray>()
    private var objekEdit: Objek? = null
    private var vSel = -1
    private val riwayat = mutableListOf<List<DoubleArray>>()
    /** Ukur: titik pertama = posisi GPS saya, ikut bergerak saat berjalan. */
    private var ukurDariSaya = false
    private var titikSnap: DoubleArray? = null
    private val ingatIsian = HashMap<Long, JSONObject>()
    private var pkIkat: PetaKerja? = null

    // jejak & navigasi
    private var merekam = false
    private val jejak = mutableListOf<DoubleArray>()
    private var target: DoubleArray? = null
    private var namaTarget = ""
    private var sudahGetar = false
    private var arahHp = 0f
    private var lokasiTerakhir: Location? = null
    private val gnss = KualitasGnss()
    private lateinit var chipGnss: TextView

    // view
    private lateinit var silang: Silang
    private lateinit var barKoord: TextView
    private lateinit var pilStatus: TextView
    private lateinit var panelMode: LinearLayout
    private lateinit var infoMode: TextView
    private lateinit var tombolMode: LinearLayout
    private lateinit var navBawah: LinearLayout
    private lateinit var pilLabel: TextView
    private lateinit var tombolRoom: Button
    private lateinit var barUndo: LinearLayout
    private lateinit var teksUndo: TextView
    private lateinit var kartuNav: LinearLayout
    private lateinit var panahNav: View
    private lateinit var garisGnss: View
    private lateinit var laci: LinearLayout
    private lateinit var pegangan: TextView
    private var laciTersembunyi = false
    private lateinit var teksNav: TextView
    private lateinit var kolomApung: LinearLayout
    private var aksiUndo: (() -> Unit)? = null
    private var pendingFoto: ((String) -> Unit)? = null
    private var fileFotoBaru: File? = null

    /* ---------------- siklus hidup ---------------- */

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        MapLibre.getInstance(this)
        db = DbPeta(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        saya = intent.getStringExtra(EXTRA_PETUGAS) ?: prefs.getString("petugas", "") ?: ""
        room = intent.getStringExtra(EXTRA_ROOM) ?: prefs.getString("room", "") ?: ""
        rooms = (intent.getStringArrayListExtra(EXTRA_ROOMS) ?: arrayListOf()).toMutableList()
        prefs.getStringSet("rooms", emptySet())?.forEach { if (it !in rooms) rooms += it }
        if (room.isNotEmpty() && room !in rooms) rooms += room

        mapView = MapView(this)
        mapView.onCreate(savedInstanceState)
        setContentView(bangunUi())
        mapView.getMapAsync { m -> map = m; siapkanPeta(m) }

        if (saya.isEmpty() || room.isEmpty()) tanyaIdentitas() else simpanIdentitas()
        mintaIzin()
    }

    override fun onStart() { super.onStart(); mapView.onStart() }
    override fun onResume() { super.onResume(); mapView.onResume(); mulaiSensor(); mulaiGnss() }
    override fun onPause() { super.onPause(); mapView.onPause(); hentikanSensor(); hentikanGnss() }
    override fun onStop() { super.onStop(); mapView.onStop() }
    override fun onLowMemory() { super.onLowMemory(); mapView.onLowMemory() }
    override fun onDestroy() { super.onDestroy(); hentikanRekam(false); mapView.onDestroy() }
    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); mapView.onSaveInstanceState(outState) }

    @Deprecated("Activity API")
    override fun onBackPressed() {
        if (mode != Mode.NORMAL) { keluarMode(); return }
        @Suppress("DEPRECATION") super.onBackPressed()
    }

    private fun simpanIdentitas() {
        prefs.edit().putString("petugas", saya).putString("room", room).putStringSet("rooms", rooms.toSet()).apply()
    }

    private fun tanyaIdentitas() {
        val isi = kolomVertikal(16)
        val eNama = EditText(this).apply { hint = "Nama petugas"; setText(saya) }
        val eRoom = EditText(this).apply { hint = "Kode room"; setText(room); inputType = InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS }
        isi.addView(eNama); isi.addView(eRoom)
        val d = dialog().setTitle("Masuk peta").setView(isi).setCancelable(false).setPositiveButton("Masuk", null).create()
        d.setOnShowListener {
            d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                if (eNama.text.isBlank() || eRoom.text.isBlank()) { toast("Nama dan room wajib diisi"); return@setOnClickListener }
                saya = eNama.text.toString().trim(); gantiRoom(eRoom.text.toString().trim().uppercase()); d.dismiss()
            }
        }
        d.show()
    }

    /* ---------------- izin ---------------- */

    private fun mintaIzin() {
        val izin = mutableListOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33) izin += Manifest.permission.READ_MEDIA_IMAGES
        else izin += Manifest.permission.READ_EXTERNAL_STORAGE
        if (Build.VERSION.SDK_INT >= 29) izin += Manifest.permission.ACCESS_MEDIA_LOCATION
        val kurang = izin.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (kurang.isNotEmpty()) requestPermissions(kurang.toTypedArray(), RQ_IZIN)
    }

    private fun punyaLokasi() = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        aktifkanLokasi(); pindaiFoto(); hentikanGnss(); mulaiGnss()
    }

    /* ============================================================
     * UI (dibangun lewat kode, tanpa XML)
     * ============================================================ */

    private fun dp(v: Int) = (v * resources.displayMetrics.density).roundToInt()
    private fun latar(warna: Int, radius: Int = 14, garis: Int = 0, warnaGaris: Int = GARIS) = GradientDrawable().apply {
        setColor(warna); cornerRadius = dp(radius).toFloat(); if (garis > 0) setStroke(dp(garis), warnaGaris)
    }

    private fun teks(s: String, ukuran: Float = 14f, warna: Int = INK, tebal: Boolean = false) = TextView(this).apply {
        text = s; textSize = ukuran; setTextColor(warna); if (tebal) setTypeface(typeface, Typeface.BOLD)
    }

    /** Tombol minimal 48 dp (bisa ditekan dengan sarung tangan), selalu ada teks. */
    private fun tombol(s: String, warna: Int = PRI, isi: Boolean = false, klik: () -> Unit) = Button(this).apply {
        text = s; isAllCaps = false; textSize = if (modeTerik) 16f else 14f; minHeight = dp(48); minimumHeight = dp(48)
        setPadding(dp(14), 0, dp(14), 0); stateListAnimator = null
        setTextColor(if (isi) Color.WHITE else warna)
        background = latar(if (isi) warna else Color.WHITE, 12, if (isi) 0 else (if (modeTerik) 2 else 1), if (isi) warna else (if (modeTerik) INK else GARIS))
        setOnClickListener { klik() }
    }

    private fun kolomVertikal(pad: Int = 0) = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(pad), dp(pad / 2), dp(pad), dp(pad / 2)) }
    private fun baris() = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
    private fun lp(w: Int = ViewGroup.LayoutParams.WRAP_CONTENT, h: Int = ViewGroup.LayoutParams.WRAP_CONTENT, berat: Float = 0f, kiri: Int = 0, atas: Int = 0) =
        LinearLayout.LayoutParams(w, h, berat).apply { setMargins(dp(kiri), dp(atas), 0, 0) }

    private fun dialog() = AlertDialog.Builder(this, android.R.style.Theme_Material_Light_Dialog_Alert)
    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_SHORT).show()

    /** Lebar blok UI: penuh di HP tegak, dibatasi 520 dp di layar lebar/landscape agar tidak melar. */
    private fun lebarBlok(): Int = minOf(resources.displayMetrics.widthPixels - dp(28), dp(520))

    /** Item bilah bawah: teks saja (tanpa ikon), meniru navbar dkpoint. */
    private fun itemNav(judul: String, klik: () -> Unit) = TextView(this).apply {
        text = judul; textSize = 13f; setTextColor(INK); gravity = Gravity.CENTER
        setTypeface(typeface, Typeface.BOLD); isClickable = true; isFocusable = true
        background = android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf(0x220A56D0), null, latar(Color.WHITE, 14))
        setOnClickListener { klik() }
    }

    private fun bangunUi(): View {
        val akar = FrameLayout(this)
        akar.addView(mapView, FrameLayout.LayoutParams(-1, -1))

        silang = Silang(this).apply { alpha = 0.75f }                 // selalu tampil: penanda pusat peta
        akar.addView(silang, FrameLayout.LayoutParams(dp(64), dp(64), Gravity.CENTER))

        // ---- bilah atas: room + cari, lalu kartu info (GNSS + koordinat) ----
        val atas = kolomVertikal(0).apply { setPadding(0, dp(8), 0, 0) }
        val b1 = baris()
        tombolRoom = tombol("Room: ${room.ifEmpty { "-" }}", INK) { pilihRoom() }.apply { minHeight = dp(44); minimumHeight = dp(44); gravity = Gravity.START or Gravity.CENTER_VERTICAL }
        b1.addView(tombolRoom, lp(0, dp(44), 1f))
        b1.addView(tombol("Cari", INK) { bukaCari() }.apply { minHeight = dp(44); minimumHeight = dp(44) }, lp(-2, dp(44), kiri = 8))
        atas.addView(b1)

        val kartuInfo = baris().apply { background = latar(0xF2FFFFFF.toInt(), 12, 1); gravity = Gravity.TOP }
        garisGnss = View(this).apply { background = latar(T2, 2) }
        kartuInfo.addView(garisGnss, LinearLayout.LayoutParams(dp(4), -1).apply { setMargins(dp(6), dp(8), 0, dp(8)) })
        val isiInfo = kolomVertikal(0).apply { setPadding(dp(10), dp(6), dp(10), dp(6)) }
        chipGnss = teks("Menunggu GNSS…", 13f, INK, true).apply { setOnClickListener { bukaPanelGnss() } }
        isiInfo.addView(chipGnss)
        barKoord = teks("", 12f, T2).apply { typeface = Typeface.MONOSPACE }
        isiInfo.addView(barKoord, lp(-1, -2, atas = 2))
        kartuInfo.addView(isiInfo, lp(0, -2, 1f))
        kartuInfo.setOnClickListener { bukaPanelGnss() }
        atas.addView(kartuInfo, lp(-1, -2, atas = 6))

        pilStatus = teks("", 13f, Color.WHITE, true).apply { background = latar(INK, 20); setPadding(dp(14), dp(8), dp(14), dp(8)); visibility = View.GONE; gravity = Gravity.CENTER }
        pilStatus.setOnClickListener { if (merekam) hentikanRekam(true) }
        atas.addView(pilStatus, LinearLayout.LayoutParams(-2, -2).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = dp(6) })
        kartuNav = baris().apply { background = latar(0xF2FFFFFF.toInt(), 14, 1); setPadding(dp(12), dp(6), dp(12), dp(6)); visibility = View.GONE }
        panahNav = Panah(this)
        teksNav = teks("", 14f, INK, true)
        kartuNav.addView(panahNav, LinearLayout.LayoutParams(dp(36), dp(36))); kartuNav.addView(teksNav, lp(0, -2, 1f, kiri = 10))
        kartuNav.addView(tombol("Stop", BAD) { hentikanNavigasi() })
        atas.addView(kartuNav, lp(-1, -2, atas = 6))
        akar.addView(atas, FrameLayout.LayoutParams(lebarBlok(), -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL))

        // ---- tombol apung kanan: Utara & Lokasi (ringkas, di atas bilah bawah) ----
        kolomApung = kolomVertikal()
        fun apung(t: String, w: Int, k: () -> Unit) = tombol(t, w) { k() }.apply { minHeight = dp(44); minimumHeight = dp(44); minWidth = dp(84); minimumWidth = dp(84); textSize = 13f; elevation = dp(2).toFloat() }
        kolomApung.addView(apung("Utara", INK) { map?.animateCamera(CameraUpdateFactory.bearingTo(0.0)) })
        kolomApung.addView(apung("Lokasi", PRI) { keLokasiSaya() }, lp(atas = 8))
        akar.addView(kolomApung, FrameLayout.LayoutParams(-2, -2, Gravity.END or Gravity.BOTTOM).apply { setMargins(0, 0, dp(10), dp(TINGGI_LACI + 22)) })

        // ---- bar urungkan (5 detik) ----
        barUndo = baris().apply { background = latar(INK, 12); setPadding(dp(14), dp(4), dp(6), dp(4)); visibility = View.GONE }
        teksUndo = teks("", 14f, Color.WHITE)
        barUndo.addView(teksUndo, lp(0, -2, 1f))
        barUndo.addView(Button(this).apply {
            text = "Urungkan"; isAllCaps = false; setTextColor(0xFF8AB4F8.toInt()); background = null
            setOnClickListener { aksiUndo?.invoke(); aksiUndo = null; barUndo.visibility = View.GONE }
        })
        akar.addView(barUndo, FrameLayout.LayoutParams(lebarBlok(), -2, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { bottomMargin = dp(TINGGI_LACI + 22) })

        // ---- panel mode (digitasi/ukur/edit/ikat) di zona jempol ----
        panelMode = kolomVertikal(12).apply { background = latar(Color.WHITE, 18, 1); visibility = View.GONE; elevation = dp(4).toFloat() }
        infoMode = teks("", 14f, INK, true)
        panelMode.addView(infoMode)
        tombolMode = baris()
        panelMode.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(tombolMode) }, lp(-1, -2, atas = 8))
        akar.addView(panelMode, FrameLayout.LayoutParams(lebarBlok(), -2, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { bottomMargin = dp(12) })

        // ---- laci bawah: pegangan + bilah menu (bisa disembunyikan) ----
        laci = kolomVertikal(0).apply { gravity = Gravity.CENTER_HORIZONTAL }
        pegangan = teks("Sembunyikan menu", 12f, T2, true).apply {
            gravity = Gravity.CENTER; background = latar(0xF2FFFFFF.toInt(), 14, 1); setPadding(dp(16), dp(6), dp(16), dp(6))
            setOnClickListener { aturLaci(!laciTersembunyi, true) }
        }
        laci.addView(pegangan, LinearLayout.LayoutParams(-2, -2).apply { bottomMargin = dp(6) })
        navBawah = baris().apply { background = latar(Color.WHITE, 22, 1); setPadding(dp(6), dp(6), dp(6), dp(6)); elevation = dp(6).toFloat() }
        navBawah.addView(itemNav("Lapisan") { bukaPanelLapisan() }, lp(0, -1, 1f))
        navBawah.addView(itemNav("Alat") { bukaAlat() }, lp(0, -1, 1f, kiri = 2))
        navBawah.addView(tombol("Digitasi", PRI, true) { mulaiDigitasi() }.apply { textSize = 14f; setTypeface(typeface, Typeface.BOLD); elevation = dp(3).toFloat() },
            lp(0, -1, 1.25f, kiri = 4))
        pilLabel = itemNav("Label") { labelSemua = !labelSemua; perbaruiPilLabel(); lapisan.forEach { gambarLapisan(it) } }
        navBawah.addView(pilLabel, lp(0, -1, 1f, kiri = 4))
        navBawah.addView(itemNav("Kamera") { bukaKamera() }, lp(0, -1, 1f, kiri = 2))
        laci.addView(navBawah, LinearLayout.LayoutParams(-1, dp(TINGGI_LACI)))
        akar.addView(laci, FrameLayout.LayoutParams(lebarBlok(), -2, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { bottomMargin = dp(12) })
        perbaruiPilLabel()
        aturLaci(prefs.getBoolean("laci_tersembunyi", false), false)
        return akar
    }

    /** Sembunyikan / tampilkan bilah menu bawah. Pegangan tetap terlihat agar bisa dibuka lagi. */
    private fun aturLaci(sembunyi: Boolean, animasi: Boolean) {
        laciTersembunyi = sembunyi
        prefs.edit().putBoolean("laci_tersembunyi", sembunyi).apply()
        pegangan.text = if (sembunyi) "Tampilkan menu" else "Sembunyikan menu"
        val geser = (dp(TINGGI_LACI) + dp(6)).toFloat()
        val tY = if (sembunyi) geser else 0f
        val turunApung = if (sembunyi) geser else 0f
        if (animasi) {
            laci.animate().translationY(tY).setDuration(180).start()
            navBawah.animate().alpha(if (sembunyi) 0f else 1f).setDuration(180).start()
            kolomApung.animate().translationY(turunApung).setDuration(180).start()
        } else { laci.translationY = tY; navBawah.alpha = if (sembunyi) 0f else 1f; kolomApung.translationY = turunApung }
        navBawah.isEnabled = !sembunyi
        for (i in 0 until navBawah.childCount) navBawah.getChildAt(i).isEnabled = !sembunyi
    }

    private fun perbaruiPilLabel() {
        pilLabel.text = if (labelSemua) "Label\nON" else "Label\nOFF"
        pilLabel.setTextColor(if (labelSemua) OK else T2)
    }

    /** Panah arah navigasi, digambar (bukan karakter), menunjuk ke atas pada rotasi 0. */
    inner class Panah(ctx: Context) : View(ctx) {
        private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = PRI; style = Paint.Style.FILL }
        override fun onDraw(c: Canvas) {
            val w = width.toFloat(); val h = height.toFloat()
            val path = android.graphics.Path().apply {
                moveTo(w / 2, h * 0.08f); lineTo(w * 0.86f, h * 0.9f); lineTo(w / 2, h * 0.68f); lineTo(w * 0.14f, h * 0.9f); close()
            }
            c.drawPath(path, p)
        }
    }

    /** Tanda silang tengah: biru = bebas, merah muda = menempel (snap). */
    inner class Silang(ctx: Context) : View(ctx) {
        var nempel = false
        private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND }
        override fun onDraw(c: Canvas) {
            val cx = width / 2f; val cy = height / 2f; val r = width / 2f - dp(4)
            for ((w, col) in listOf(dp(5).toFloat() to Color.WHITE, dp(2).toFloat() to (if (nempel) SNAP else PRI))) {
                p.strokeWidth = w; p.color = col
                c.drawLine(cx - r, cy, cx - dp(6), cy, p); c.drawLine(cx + dp(6), cy, cx + r, cy, p)
                c.drawLine(cx, cy - r, cx, cy - dp(6), p); c.drawLine(cx, cy + dp(6), cx, cy + r, p)
                c.drawCircle(cx, cy, dp(if (nempel) 9 else 3).toFloat(), p)
            }
        }
    }

    /* ============================================================
     * PETA & GAYA (STYLE)
     * ============================================================ */

    private fun folderPaket() = File(filesDir, "peta-dasar").apply { mkdirs() }

    private fun paketAktif(): File? {
        val n = prefs.getString("paket", null)
        val f = n?.let { File(folderPaket(), it) }
        if (f != null && f.exists()) return f
        return folderPaket().listFiles()?.firstOrNull { it.name.endsWith(".pmtiles") || it.name.endsWith(".mbtiles") || it.name.endsWith(".json") }
    }

    /** true = vektor. PMTiles: byte 99 = tipe tile (1 = MVT). MBTiles: metadata format = pbf. */
    private fun paketVektor(f: File): Boolean = try {
        if (f.name.endsWith(".pmtiles")) f.inputStream().use { val h = ByteArray(127); it.read(h); h[99].toInt() == 1 }
        else SQLiteDatabase.openDatabase(f.absolutePath, null, SQLiteDatabase.OPEN_READONLY).use { d ->
            d.rawQuery("SELECT value FROM metadata WHERE name='format'", null).use { c -> c.moveToFirst() && c.getString(0) == "pbf" }
        }
    } catch (e: Exception) { false }

    private fun lapisJson(id: String, tipe: String, src: String?, srcLayer: String?, paint: JSONObject, layout: JSONObject? = null, minzoom: Int? = null) =
        JSONObject().apply {
            put("id", id); put("type", tipe); if (src != null) put("source", src); if (srcLayer != null) put("source-layer", srcLayer)
            put("paint", paint); if (layout != null) put("layout", layout); if (minzoom != null) put("minzoom", minzoom)
        }

    /** Membangun style JSON offline. Font label dibaca dari assets/glyphs (wajib disalin, lihat panduan). */
    private fun gayaJson(): String {
        val f = paketAktif()
        if (f != null && f.name.endsWith(".json")) {
            val s = JSONObject(f.readText())
            if (!s.has("glyphs")) s.put("glyphs", "asset://glyphs/{fontstack}/{range}.pbf")
            s.getJSONArray("layers").put(jangkar("jangkar-pk")).put(jangkar("jangkar-data"))
            return s.toString()
        }
        val sumber = JSONObject(); val lapis = JSONArray()
        lapis.put(lapisJson("latar", "background", null, null, JSONObject().put("background-color", "#eef1ea")))
        if (f != null) {
            val url = if (f.name.endsWith(".pmtiles")) "pmtiles://file://${f.absolutePath}" else "mbtiles://${f.absolutePath}"
            if (paketVektor(f)) {
                sumber.put("dasar", JSONObject().put("type", "vector").put("url", url))
                lapisVektor(lapis)
            } else {
                sumber.put("dasar", JSONObject().put("type", "raster").put("url", url).put("tileSize", 256))
                lapis.put(lapisJson("dasar", "raster", "dasar", null, JSONObject()))
            }
        }
        // peta dasar online di atas paket offline: tanpa sinyal tile gagal dimuat dan paket offline tetap terlihat
        DASAR_ONLINE[dasarOnline]?.let { d ->
            val tiles = JSONArray(); d.tiles.forEach { tiles.put(it) }
            sumber.put("online", JSONObject().put("type", "raster").put("tiles", tiles).put("tileSize", 256).put("maxzoom", d.maxZoom))
            lapis.put(lapisJson("online", "raster", "online", null, JSONObject()))
        }
        lapis.put(jangkar("jangkar-pk")).put(jangkar("jangkar-data"))
        return JSONObject().put("version", 8).put("glyphs", "asset://glyphs/{fontstack}/{range}.pbf")
            .put("sources", sumber).put("layers", lapis).toString()
    }

    /** Peta dasar online yang bisa dipilih. */
    private class DasarOnline(val nama: String, val tiles: List<String>, val maxZoom: Int, val atribusi: String)

    private val DASAR_ONLINE = linkedMapOf(
        "osm" to DasarOnline("OpenStreetMap", listOf("https://tile.openstreetmap.org/{z}/{x}/{y}.png"), 19, "© OpenStreetMap"),
        "gsat" to DasarOnline("Google Satelit", (0..3).map { "https://mt$it.google.com/vt/lyrs=s&x={x}&y={y}&z={z}" }, 20, "Citra © Google"),
        "ghib" to DasarOnline("Google Hybrid", (0..3).map { "https://mt$it.google.com/vt/lyrs=y&x={x}&y={y}&z={z}" }, 20, "Peta © Google")
    )

    private val dasarOnline: String get() = prefs.getString("dasar_online", "") ?: ""

    private fun pilihPetaDasar(selesai: () -> Unit = {}) {
        val kunci = listOf("") + DASAR_ONLINE.keys
        val nama = listOf("Paket offline saja") + DASAR_ONLINE.values.map { "${it.nama} (online)" }
        val label = nama.mapIndexed { i, n -> if (kunci[i] == dasarOnline) "$n  (dipakai)" else n }
        dialog().setTitle("Peta dasar").setItems(label.toTypedArray()) { _, i ->
            prefs.edit().putString("dasar_online", kunci[i]).apply(); muatGaya(); selesai()
            if (kunci[i].isNotEmpty()) toast("Peta online butuh sinyal. Tanpa sinyal, paket offline tetap tampil.")
        }.show()
    }

    private fun jangkar(id: String) = lapisJson(id, "background", null, null, JSONObject().put("background-color", "#000000"), JSONObject().put("visibility", "none"))

    /** Gaya sederhana untuk skema Protomaps (earth, roads, ...) dan OpenMapTiles (transportation, place, ...). */
    private fun lapisVektor(l: JSONArray) {
        fun fill(id: String, sl: String, warna: String, op: Double = 1.0, mz: Int? = null) =
            l.put(lapisJson(id, "fill", "dasar", sl, JSONObject().put("fill-color", warna).put("fill-opacity", op), null, mz))
        fun line(id: String, sl: String, warna: String, lebar: Any, dash: Boolean = false) =
            l.put(lapisJson(id, "line", "dasar", sl, JSONObject().put("line-color", warna).put("line-width", lebar).apply { if (dash) put("line-dasharray", JSONArray().put(3).put(2)) },
                JSONObject().put("line-cap", "round").put("line-join", "round")))
        fun lebarJalan(k: Double) = JSONArray("[\"interpolate\",[\"exponential\",1.6],[\"zoom\"],8,${0.4 * k},16,${6 * k}]")
        fill("pm-earth", "earth", "#f4f1ea")
        for (p in listOf("pm" to "landcover", "omt" to "landcover")) fill("${p.first}-lc", p.second, "#dbe8cf", 0.7)
        for (p in listOf("pm" to "landuse", "omt" to "landuse")) fill("${p.first}-lu", p.second, "#e6edd9", 0.6)
        line("omt-ww", "waterway", "#9cc3e6", 1.2)
        for (p in listOf("pm" to "water", "omt" to "water")) fill("${p.first}-air", p.second, "#a8cbe8")
        fill("pm-bang", "buildings", "#ddd6cc", 1.0, 14); fill("omt-bang", "building", "#ddd6cc", 1.0, 14)
        for (p in listOf("pm" to "roads", "omt" to "transportation")) { line("${p.first}-jl-c", p.second, "#cdc5b4", lebarJalan(1.4)); line("${p.first}-jl", p.second, "#ffffff", lebarJalan(1.0)) }
        for (p in listOf("pm" to "boundaries", "omt" to "boundary")) line("${p.first}-batas", p.second, "#8e7cc3", 1.2, true)
        for (p in listOf("pm" to "places", "omt" to "place")) l.put(lapisJson("${p.first}-tempat", "symbol", "dasar", p.second,
            JSONObject().put("text-color", "#333333").put("text-halo-color", "#ffffff").put("text-halo-width", 1.5),
            JSONObject().put("text-field", JSONArray("[\"get\",\"name\"]")).put("text-font", JSONArray().put("NotoSans-Medium")).put("text-size", 12)))
    }

    private fun siapkanPeta(m: MapLibreMap) {
        m.uiSettings.isRotateGesturesEnabled = true
        m.uiSettings.isTiltGesturesEnabled = false          // 3D tidak diperlukan
        m.uiSettings.isLogoEnabled = false                  // tanpa ikon di atas peta; atribusi data ada di Paket peta
        m.uiSettings.isAttributionEnabled = false
        m.uiSettings.isCompassEnabled = false               // diganti tombol Utara
        m.addOnCameraMoveListener { saatKameraGerak() }
        m.addOnCameraIdleListener { saatKameraGerak() }
        m.addOnMapClickListener { titik ->
            if (mode == Mode.UKUR) tambahTitikUkur(doubleArrayOf(titik.longitude, titik.latitude))
            else ketukPeta(m.projection.toScreenLocation(titik))
            true
        }
        muatGaya()
        val c = prefs.getString("kamera", null)?.split(",")
        if (c != null && c.size == 3) m.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(c[0].toDouble(), c[1].toDouble()), c[2].toDouble()))
        else m.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(-7.0, 110.4), 7.0))
        // Saat dibuka: langsung ke posisi berdiri. Pakai fix GPS terakhir yang masih segar, lalu fix baru pertama.
        m.addOnCameraMoveStartedListener { r -> if (r == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) sudahKeSaya = true }
        @Suppress("MissingPermission")
        val akhir = if (punyaLokasi()) try { (getSystemService(LOCATION_SERVICE) as LocationManager).getLastKnownLocation(LocationManager.GPS_PROVIDER) } catch (_: Exception) { null } else null
        if (akhir != null && System.currentTimeMillis() - akhir.time < 5 * 60_000 && akhir.accuracy <= 100) {
            m.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(akhir.latitude, akhir.longitude), max(m.cameraPosition.zoom, 16.0)))
        }
    }

    /** true setelah peta dipusatkan ke posisi saya (atau pengguna sudah menggeser peta sendiri). */
    private var sudahKeSaya = false

    private fun muatGaya() {
        val m = map ?: return
        m.setStyle(Style.Builder().fromJson(gayaJson())) { s -> gaya = s; pasangSemua(s) }
    }

    /** Dipanggil setiap style dimuat (awal / ganti paket / ganti room). */
    private fun pasangSemua(s: Style) {
        petaKerja.clear(); petaKerja += db.petaKerja(room)
        petaKerja.forEach { gambarPetaKerja(it) }
        lapisan = db.lapisan(room); objek.clear()
        lapisan.forEach { l ->                                   // Kondisi tidak lagi wajib + pilihan "Lainnya"
            var ubah = false
            l.kolom = l.kolom.map { k ->
                if (k.tipe == "pilihan" && k.nama.trim().equals("kondisi", true) && (k.wajib || "Lainnya" !in k.opsi)) {
                    ubah = true; k.copy(wajib = false, opsi = if ("Lainnya" in k.opsi) k.opsi else k.opsi + "Lainnya")
                } else k
            }
            if (ubah) db.simpanLapisan(l)
        }
        lapisan.forEach { objek[it.id] = db.objek(it.id); gambarLapisan(it) }

        // foto geotag (cluster)
        s.addSource(GeoJsonSource("foto", FeatureCollection.fromFeatures(emptyList<Feature>()),
            GeoJsonOptions().withCluster(true).withClusterRadius(48).withClusterMaxZoom(16)))
        s.addLayer(CircleLayer("foto-cl", "foto").withFilter(Expression.has("point_count")).withProperties(
            PF.circleColor(FOTO), PF.circleOpacity(0.9f), PF.circleStrokeColor(Color.WHITE), PF.circleStrokeWidth(2f),
            PF.circleRadius(Expression.step(Expression.get("point_count"), Expression.literal(14), Expression.stop(10, 18), Expression.stop(50, 24)))))
        s.addLayer(SymbolLayer("foto-cl-n", "foto").withFilter(Expression.has("point_count")).withProperties(
            PF.textField(Expression.toString(Expression.get("point_count"))), PF.textFont(arrayOf("NotoSans-Medium")),
            PF.textSize(13f), PF.textColor(Color.WHITE), PF.textAllowOverlap(true)))
        s.addLayer(CircleLayer("foto-pt", "foto").withFilter(Expression.not(Expression.has("point_count"))).withProperties(
            PF.circleColor(FOTO), PF.circleRadius(7f), PF.circleStrokeColor(Color.WHITE), PF.circleStrokeWidth(2.5f)))
        gambarFoto()

        // draft (digitasi/ukur/edit), jejak, garis navigasi
        s.addSource(GeoJsonSource("draft")); s.addSource(GeoJsonSource("jejak")); s.addSource(GeoJsonSource("nav"))
        s.addLayer(FillLayer("draft-fill", "draft").withFilter(Expression.eq(Expression.geometryType(), "Polygon")).withProperties(PF.fillColor(SNAP), PF.fillOpacity(0.15f)))
        s.addLayer(LineLayer("draft-line", "draft").withFilter(Expression.neq(Expression.geometryType(), "Point")).withProperties(PF.lineColor(SNAP), PF.lineWidth(3f), PF.lineDasharray(arrayOf(2f, 1.5f))))
        s.addLayer(CircleLayer("draft-pt", "draft").withFilter(Expression.eq(Expression.geometryType(), "Point")).withProperties(
            PF.circleColor(Expression.switchCase(Expression.eq(Expression.get("sel"), true), Expression.color(SNAP), Expression.color(Color.WHITE))),
            PF.circleRadius(Expression.switchCase(Expression.eq(Expression.get("sel"), true), Expression.literal(9f), Expression.literal(6f))),
            PF.circleStrokeColor(SNAP), PF.circleStrokeWidth(2.5f)))
        s.addSource(GeoJsonSource("draft-lbl"))
        s.addLayer(SymbolLayer("draft-lbl", "draft-lbl").withProperties(
            PF.textField(Expression.get("t")), PF.textFont(arrayOf("NotoSans-Medium")), PF.textSize(13f),
            PF.textColor(INK), PF.textHaloColor(Color.WHITE), PF.textHaloWidth(2.2f),
            PF.textOffset(Expression.switchCase(Expression.eq(Expression.get("v"), true), Expression.literal(arrayOf(0f, -1.3f)), Expression.literal(arrayOf(0f, 0f)))),
            PF.textAllowOverlap(true), PF.textIgnorePlacement(true)))
        s.addSource(GeoJsonSource("ekor"))                       // jejak gerak 60 detik terakhir, memudar
        s.addLayer(LineLayer("ekor-line", "ekor").withProperties(
            PF.lineColor(PRI), PF.lineWidth(4f), PF.lineCap(Property.LINE_CAP_ROUND), PF.lineJoin(Property.LINE_JOIN_ROUND),
            PF.lineOpacity(Expression.interpolate(Expression.linear(), Expression.get("umur"),
                Expression.stop(0, 0.85f), Expression.stop(EKOR_DETIK * 0.5, 0.5f), Expression.stop(EKOR_DETIK, 0f)))))
        s.addLayer(LineLayer("jejak-line", "jejak").withProperties(PF.lineColor(BAD), PF.lineWidth(4f), PF.lineCap(Property.LINE_CAP_ROUND)))
        s.addLayer(LineLayer("nav-line", "nav").withProperties(PF.lineColor(PRI), PF.lineWidth(2.5f), PF.lineDasharray(arrayOf(2f, 2f))))
        gambarDraft(); gambarJejak()
        gambarTitikRencana(s)
        aktifkanLokasi(); pindaiFoto(); saatKameraGerak()
    }

    /* ---------- Titik Rencana: lapisan dari layar ceklist dkpoint (lihat MainActivity.trSetLapisan) ---------- */
    private fun gambarTitikRencana(s: Style) {
        val pd = getSharedPreferences("dokumentasi", MODE_PRIVATE)
        val j = try { JSONObject(pd.getString("tr_lapisan", null) ?: return) } catch (e: Exception) { return }
        if (!j.optString("room").trim().equals(room.trim(), ignoreCase = true)) return
        val buffer = j.optDouble("buffer", 15.0)
        val titik = j.optJSONArray("titik") ?: JSONArray()
        val zona = ArrayList<Feature>(); val pt = ArrayList<Feature>(); val b = LatLngBounds.Builder()
        for (i in 0 until titik.length()) {
            val t = titik.getJSONObject(i)
            val lat = t.optDouble("lat"); val lon = t.optDouble("lon")
            if (lat.isNaN() || lon.isNaN()) continue
            val st = t.optString("status", "belum")
            val ring = (0..40).map { k ->
                val a = 2 * Math.PI * k / 40
                Point.fromLngLat(lon + buffer * Math.sin(a) / (111320.0 * Math.cos(Math.toRadians(lat))), lat + buffer * Math.cos(a) / 110574.0)
            }
            zona += Feature.fromGeometry(Polygon.fromLngLats(listOf(ring))).also { it.addStringProperty("status", st) }
            pt += Feature.fromGeometry(Point.fromLngLat(lon, lat)).also { it.addStringProperty("status", st); it.addStringProperty("pal", t.optString("pal")) }
            b.include(LatLng(lat, lon))
        }
        if (pt.isEmpty()) return
        val warna = Expression.match(Expression.get("status"), Expression.color(Color.parseColor("#8794A8")),
            Expression.stop("terfoto", Expression.color(Color.parseColor("#1A8A5F"))),
            Expression.stop("kode", Expression.color(Color.parseColor("#D97706"))),
            Expression.stop("beralasan", Expression.color(Color.parseColor("#1F66EE"))))
        val jj = j.optJSONArray("jejak") ?: JSONArray()
        val garis = (0 until jj.length()).mapNotNull { k -> jj.optJSONArray(k)?.let { Point.fromLngLat(it.optDouble(2), it.optDouble(1)) } }
        if (garis.size > 1) {
            s.addSource(GeoJsonSource("tr-jejak", Feature.fromGeometry(LineString.fromLngLats(garis))))
            s.addLayer(LineLayer("tr-jejak", "tr-jejak").withProperties(PF.lineColor(Color.parseColor("#1F66EE")), PF.lineWidth(2.5f), PF.lineDasharray(arrayOf(2f, 1.5f))))
        }
        s.addSource(GeoJsonSource("tr-zona", FeatureCollection.fromFeatures(zona)))
        s.addLayer(FillLayer("tr-zona-fill", "tr-zona").withProperties(PF.fillColor(warna), PF.fillOpacity(0.12f)))
        s.addLayer(LineLayer("tr-zona-line", "tr-zona").withProperties(PF.lineColor(warna), PF.lineWidth(1.5f)))
        s.addSource(GeoJsonSource("tr-titik", FeatureCollection.fromFeatures(pt)))
        s.addLayer(CircleLayer("tr-titik", "tr-titik").withProperties(PF.circleColor(warna), PF.circleRadius(5f), PF.circleStrokeColor(Color.WHITE), PF.circleStrokeWidth(2f)))
        s.addLayer(SymbolLayer("tr-label", "tr-titik").withProperties(PF.textField(Expression.get("pal")), PF.textFont(arrayOf("NotoSans-Medium")),
            PF.textSize(12f), PF.textOffset(arrayOf(0f, -1.3f)), PF.textColor(Color.parseColor("#0E1F35")), PF.textHaloColor(Color.WHITE), PF.textHaloWidth(1.5f), PF.textAllowOverlap(true)))
        if (pd.getBoolean("tr_fokus", false)) {
            pd.edit().putBoolean("tr_fokus", false).apply()
            val m = map ?: return
            try { if (pt.size > 1) m.moveCamera(CameraUpdateFactory.newLatLngBounds(b.build(), dp(60))) else m.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng((pt[0].geometry() as Point).latitude(), (pt[0].geometry() as Point).longitude()), 17.0)) } catch (_: Exception) {}
            sudahKeSaya = true   // jangan ditimpa pemusatan otomatis ke posisi saya
        }
    }

    @Suppress("MissingPermission")
    private fun aktifkanLokasi() {
        val m = map ?: return; val s = gaya ?: return
        if (!punyaLokasi() || !s.isFullyLoaded) return
        val lc = m.locationComponent
        // Titik biru diberi makan dari GPS yang sama dengan chip GNSS (bukan lokasi jaringan/Wi-Fi bawaan MapLibre)
        if (!lc.isLocationComponentActivated) lc.activateLocationComponent(
            LocationComponentActivationOptions.builder(this, s).useDefaultLocationEngine(false).build())
        lc.locationEngine = null
        lc.isLocationComponentEnabled = true
        lokasiTerakhir?.let { try { lc.forceLocationUpdate(it) } catch (_: Exception) {} }
        lc.renderMode = RenderMode.COMPASS                     // titik biru + arah + lingkaran akurasi
    }

    @Suppress("MissingPermission")
    private fun posisiSaya(): Location? {
        val m = map ?: return lokasiTerakhir
        return lokasiTerakhir ?: try { if (m.locationComponent.isLocationComponentActivated) m.locationComponent.lastKnownLocation else null } catch (e: Exception) { null }
    }

    private fun keLokasiSaya() {
        val m = map ?: return
        val l = posisiSaya() ?: run { toast("Menunggu sinyal GPS…"); return }
        m.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(l.latitude, l.longitude), max(m.cameraPosition.zoom, 16.0)))
        try { m.locationComponent.cameraMode = CameraMode.TRACKING } catch (_: Exception) {}
    }

    private fun pusat(): DoubleArray {
        val t = map?.cameraPosition?.target ?: return doubleArrayOf(0.0, 0.0)
        return doubleArrayOf(t.longitude, t.latitude)
    }

    /** Titik yang dipakai digitasi: hasil snap bila ada, jika tidak pusat silang. */
    private fun titikSilang() = titikSnap?.copyOf() ?: pusat()

    private fun saatKameraGerak() {
        val m = map ?: return
        val p = pusat()
        val lok = posisiSaya()
        val mpp = m.projection.getMetersPerPixelAtLatitude(p[1])
        val skala = (mpp * 160 / 0.0254).roundToInt()
        barKoord.text = String.format(Locale.US, "%.6f, %.6f   %s\n≈1:%,d%s", p[1], p[0], Geo.teksUtm(p[1], p[0]), skala,
            (if (lok != null) "   GPS ±${lok.accuracy.roundToInt()} m · pusat ${Geo.teksJarak(Geo.jarak(lok.latitude, lok.longitude, p[1], p[0]))} dari Anda" else "   GPS -") +
                (DASAR_ONLINE[dasarOnline]?.let { "\n${it.atribusi}" } ?: ""))
        // snapping hanya saat mode menggambar/mengukur/mengedit
        titikSnap = null
        if (snapAktif && (mode == Mode.DIGIT || mode == Mode.UKUR || mode == Mode.EDIT)) {
            val c = PointF(mapView.width / 2f, mapView.height / 2f); var terdekat = dp(SNAP_DP).toFloat()
            for (l in lapisan) if (l.tampil) for (o in objek[l.id].orEmpty()) {
                if (o === objekEdit) continue
                for (v in o.geom) {
                    val sp = m.projection.toScreenLocation(LatLng(v[1], v[0]))
                    val d = sqrt((sp.x - c.x).pow(2) + (sp.y - c.y).pow(2))
                    if (d < terdekat) { terdekat = d; titikSnap = v.copyOf() }
                }
            }
        }
        silang.nempel = titikSnap != null; silang.invalidate()
        if (mode != Mode.NORMAL) perbaruiInfoMode()
        prefs.edit().putString("kamera", "${p[1]},${p[0]},${m.cameraPosition.zoom}").apply()
    }

    /* ============================================================
     * LAPISAN KERJA: GAMBAR DI PETA
     * ============================================================ */

    private fun fitur(o: Objek, l: Lapisan): Feature? {
        val g = o.geom
        val geom = when (l.jenis) {
            "titik" -> if (g.isEmpty()) return null else Point.fromLngLat(g[0][0], g[0][1])
            "garis" -> if (g.size < 2) return null else LineString.fromLngLats(g.map { Point.fromLngLat(it[0], it[1]) })
            else -> if (g.size < 3) return null else Polygon.fromLngLats(listOf((g + listOf(g[0])).map { Point.fromLngLat(it[0], it[1]) }))
        }
        val p = JsonObject()
        o.attr.keys().forEach { k -> p.addProperty(k, o.attr.optString(k)) }
        p.addProperty("_uuid", o.uuid); p.addProperty("_lap", l.id); p.addProperty("_owner", o.dibuatOleh)
        return Feature.fromGeometry(geom, p)
    }

    /** Simbologi yang berlaku. Lapisan lama (symField + opsi formulir) diubah menjadi kategori. */
    private fun gayaEfektif(l: Lapisan): JSONObject {
        if (l.gaya.has("tipe")) return l.gaya
        val k = l.kolom.firstOrNull { it.k == l.symField && it.opsi.isNotEmpty() }
            ?: return JSONObject().put("tipe", "tunggal").put("warna", l.warna)
        val kat = JSONObject(); k.opsi.forEachIndexed { i, op -> kat.put(op, PAL[i % PAL.size]) }
        return JSONObject().put("tipe", "kategori").put("field", k.k).put("kat", kat).put("warna", l.warna)
    }

    private fun idLapis(l: Lapisan) = listOf("L${l.id}-fill", "L${l.id}-line", "L${l.id}-pt", "L${l.id}-lbl")

    private fun gambarLapisan(l: Lapisan) {
        val s = gaya ?: return
        val fc = FeatureCollection.fromFeatures(objek[l.id].orEmpty().mapNotNull { fitur(it, l) })
        val src = s.getSourceAs<GeoJsonSource>("src-L${l.id}")
        if (src == null) {
            s.addSource(GeoJsonSource("src-L${l.id}", fc))
            val sid = "src-L${l.id}"
            when (l.jenis) {
                "titik" -> s.addLayerBelow(CircleLayer("L${l.id}-pt", sid), "jangkar-data")
                "garis" -> s.addLayerBelow(LineLayer("L${l.id}-line", sid), "jangkar-data")
                else -> { s.addLayerBelow(FillLayer("L${l.id}-fill", sid), "jangkar-data"); s.addLayerBelow(LineLayer("L${l.id}-line", sid), "jangkar-data") }
            }
            s.addLayerBelow(SymbolLayer("L${l.id}-lbl", sid), "jangkar-data")
        } else src.setGeoJson(fc)

        val v = if (l.tampil) Property.VISIBLE else Property.NONE
        val g = gayaEfektif(l)
        val w = Simbologi.warna(g, l.warna)
        val tebal = Simbologi.lebar(g, l.jenis) + if (modeTerik) 1f else 0f
        s.getLayerAs<CircleLayer>("L${l.id}-pt")?.setProperties(PF.visibility(v), PF.circleColor(w), PF.circleRadius(Simbologi.ukuran(g) + if (modeTerik) 2f else 0f),
            PF.circleStrokeColor(if (g.optInt("tepi", 0) != 0) Expression.color(g.optInt("tepi")) else Expression.color(Color.WHITE)), PF.circleStrokeWidth(2.5f))
        s.getLayerAs<LineLayer>("L${l.id}-line")?.setProperties(PF.visibility(v),
            PF.lineColor(if (l.jenis == "poligon") Simbologi.tepi(g, w) else w), PF.lineWidth(tebal),
            PF.lineJoin(Property.LINE_JOIN_ROUND), PF.lineCap(Property.LINE_CAP_ROUND),
            PF.lineDasharray(if (Simbologi.putus(g)) arrayOf(3f, 2f) else arrayOf(1f, 0f)))
        s.getLayerAs<FillLayer>("L${l.id}-fill")?.setProperties(PF.visibility(v), PF.fillColor(w), PF.fillOpacity(Simbologi.isi(g)))

        val lbl = s.getLayerAs<SymbolLayer>("L${l.id}-lbl") ?: return
        val adaLabel = l.tampil && l.label && labelSemua && l.labelField.isNotEmpty()
        lbl.setProperties(
            PF.visibility(if (adaLabel) Property.VISIBLE else Property.NONE),
            PF.textField(Expression.toString(Expression.get(l.labelField.ifEmpty { "_uuid" }))),
            PF.textFont(arrayOf("NotoSans-Medium")), PF.textSize(if (modeTerik) 16f else 13f),
            PF.textColor(INK), PF.textHaloColor(Color.WHITE), PF.textHaloWidth(if (modeTerik) 2.5f else 1.8f),
            PF.symbolPlacement(if (l.jenis == "garis") Property.SYMBOL_PLACEMENT_LINE else Property.SYMBOL_PLACEMENT_POINT),
            PF.textAnchor(if (l.jenis == "titik") Property.TEXT_ANCHOR_TOP else Property.TEXT_ANCHOR_CENTER),
            PF.textOffset(if (l.jenis == "titik") arrayOf(0f, 0.9f) else arrayOf(0f, 0f)),
            PF.textOptional(true)
        )
        lbl.minZoom = l.labelMinZoom
    }

    private fun hapusGambarLapisan(l: Lapisan) {
        val s = gaya ?: return
        idLapis(l).forEach { s.removeLayer(it) }; s.removeSource("src-L${l.id}")
    }

    private fun gambarDraft() {
        val s = gaya ?: return
        val f = mutableListOf<Feature>()
        val bentuk = when (mode) { Mode.UKUR -> if (draft.size >= 3) "poligon" else "garis"; Mode.EDIT -> lapisan.firstOrNull { it.id == objekEdit?.lapisanId }?.jenis ?: "garis"; else -> lapDigit?.jenis ?: "garis" }
        val pts = draft.map { Point.fromLngLat(it[0], it[1]) }
        if (pts.size >= 2 && bentuk != "titik") f += Feature.fromGeometry(if (bentuk == "poligon" && pts.size >= 3) Polygon.fromLngLats(listOf(pts + listOf(pts[0]))) else LineString.fromLngLats(pts))
        pts.forEachIndexed { i, p -> f += Feature.fromGeometry(p).apply { addBooleanProperty("sel", i == vSel) } }
        s.getSourceAs<GeoJsonSource>("draft")?.setGeoJson(FeatureCollection.fromFeatures(f))
        val lbl = mutableListOf<Feature>()
        if (mode == Mode.UKUR) {
            draft.forEachIndexed { i, v ->
                lbl += Feature.fromGeometry(Point.fromLngLat(v[0], v[1])).apply { addStringProperty("t", namaTitikUkur(i)); addBooleanProperty("v", true) }
                if (i > 0) {
                    val a = draft[i - 1]
                    lbl += Feature.fromGeometry(Point.fromLngLat((a[0] + v[0]) / 2, (a[1] + v[1]) / 2)).apply {
                        addStringProperty("t", Geo.teksJarak(Geo.jarak(a[1], a[0], v[1], v[0]))); addBooleanProperty("v", false) }
                }
            }
        }
        s.getSourceAs<GeoJsonSource>("draft-lbl")?.setGeoJson(FeatureCollection.fromFeatures(lbl))
    }

    /** Nama titik ukur: "Saya", lalu A, B, C ... */
    private fun namaTitikUkur(i: Int): String {
        val k = if (ukurDariSaya) i - 1 else i
        if (k < 0) return "Saya"
        var n = k; var t = ""
        do { t = ('A' + n % 26) + t; n = n / 26 - 1 } while (n >= 0)
        return t
    }

    private fun gambarJejak() {
        val s = gaya ?: return
        val f = if (jejak.size >= 2) listOf(Feature.fromGeometry(LineString.fromLngLats(jejak.map { Point.fromLngLat(it[0], it[1]) }))) else emptyList()
        s.getSourceAs<GeoJsonSource>("jejak")?.setGeoJson(FeatureCollection.fromFeatures(f))
    }

    /* ============================================================
     * KETUK PETA: info objek / daftar objek bertumpuk / foto
     * ============================================================ */

    private fun ketukPeta(p: PointF) {
        if (mode != Mode.NORMAL) return                 // saat menggambar, tidak memilih objek
        val m = map ?: return
        val r = dp(12).toFloat()
        val ids = (lapisan.flatMap { idLapis(it).dropLast(1) } + listOf("foto-cl", "foto-pt")).toTypedArray()
        val hasil = m.queryRenderedFeatures(android.graphics.RectF(p.x - r, p.y - r, p.x + r, p.y + r), *ids)
        val cluster = hasil.firstOrNull { it.hasProperty("point_count") }
        if (cluster != null) {
            val g = cluster.geometry() as? Point ?: return
            m.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(g.latitude(), g.longitude()), m.cameraPosition.zoom + 2)); return
        }
        data class Kena(val judul: String, val aksi: () -> Unit)
        val kena = LinkedHashMap<String, Kena>()
        for (f in hasil) {
            if (f.hasProperty("_foto")) { val u = f.getStringProperty("_foto"); kena[u] = Kena("Foto ${f.getStringProperty("waktu")}") { infoFoto(u) }; continue }
            val uuid = if (f.hasProperty("_uuid")) f.getStringProperty("_uuid") else continue
            val l = lapisan.firstOrNull { it.id == f.getNumberProperty("_lap").toLong() } ?: continue
            val o = objek[l.id]?.firstOrNull { it.uuid == uuid } ?: continue
            kena[uuid] = Kena("${l.nama} · ${judulObjek(o, l)}") { infoObjek(o, l) }
        }
        when {
            kena.isEmpty() -> return
            kena.size == 1 -> kena.values.first().aksi()
            else -> {
                val daftar = kena.values.toList()
                dialog().setTitle("${daftar.size} objek di titik ini").setItems(daftar.map { it.judul }.toTypedArray()) { _, i -> daftar[i].aksi() }.show()
            }
        }
    }

    private fun judulObjek(o: Objek, l: Lapisan): String {
        val k = l.labelField.ifEmpty { l.kolom.firstOrNull()?.k ?: "" }
        return o.attr.optString(k).ifEmpty { "(tanpa nama)" }
    }

    private fun tgl(ms: Long) = SimpleDateFormat("dd MMM yyyy HH:mm", Locale.forLanguageTag("id")).format(Date(ms))

    private fun infoObjek(o: Objek, l: Lapisan) {
        val isi = kolomVertikal(16)
        for (k in l.kolom) {
            val nilai = o.attr.optString(k.k)
            if (k.tipe == "foto" && nilai.isNotEmpty() && File(nilai).exists()) {
                isi.addView(teks(k.nama, 12f, T2))
                isi.addView(ImageView(this).apply { setImageBitmap(muatGambarKecil(File(nilai), 900)); adjustViewBounds = true }, lp(-1, -2, atas = 4))
                continue
            }
            isi.addView(teks(k.nama, 12f, T2), lp(atas = 6))
            isi.addView(teks(nilai.ifEmpty { "-" }, 16f, INK, true))
        }
        val g = o.geom
        val ukuran = when (l.jenis) {
            "titik" -> "${String.format(Locale.US, "%.6f, %.6f", g[0][1], g[0][0])}\n${Geo.teksUtm(g[0][1], g[0][0])}"
            "garis" -> "Panjang ${Geo.teksJarak(Geo.panjang(g))}"
            else -> "Luas ${Geo.teksLuas(Geo.luas(g))} · Keliling ${Geo.teksJarak(Geo.panjang(g, true))}"
        }
        isi.addView(teks(ukuran, 13f, INK).apply { typeface = Typeface.MONOSPACE }, lp(atas = 12))
        val sumber = when (o.attr.optString("_sumber")) {
            "gps" -> "GPS rata-rata ${o.attr.optString("_n")}× · ±${o.attr.optString("_akurasi")} m · ${o.attr.optString("_status")} · ${o.attr.optString("_sat")} sat" +
                    o.attr.optString("_hdop").let { if (it.isEmpty()) "" else " · HDOP $it" }
            "silang" -> "Posisi dari tanda silang (digitasi di peta)"
            else -> ""
        }
        if (sumber.isNotEmpty()) isi.addView(teks(sumber, 12f, T2), lp(atas = 6))
        isi.addView(teks("Dibuat ${o.dibuatOleh} · ${tgl(o.dibuatPada)}" + if (o.diubahPada != o.dibuatPada) "\nDiubah ${tgl(o.diubahPada)}" else "", 12f, T2), lp(atas = 8))
        val milikSaya = o.dibuatOleh == saya
        if (!milikSaya) isi.addView(teks("Terkunci: hanya ${o.dibuatOleh} yang dapat mengubah objek ini.", 13f, WARN, true), lp(atas = 10))

        val b = dialog().setTitle("${l.nama} · ${judulObjek(o, l)}").setView(ScrollView(this).apply { addView(isi) })
            .setPositiveButton("Navigasi ke sini") { _, _ -> val c = pusatGeom(o.geom); mulaiNavigasi(c, judulObjek(o, l)) }
            .setNegativeButton("Tutup", null)
        if (milikSaya) b.setNeutralButton("Ubah…") { _, _ ->
            dialog().setItems(arrayOf("Edit atribut", "Edit bentuk", "Hapus")) { _, i ->
                when (i) {
                    0 -> formAtribut(l, o.attr) { baru -> o.attr.keys().forEach { if (it.startsWith("_")) baru.put(it, o.attr.get(it)) }; o.attr = baru; o.diubahPada = System.currentTimeMillis(); db.simpanObjek(o); gambarLapisan(l) }
                    1 -> mulaiEditBentuk(o, l)
                    2 -> { db.tandaiHapus(o.uuid, true); objek[l.id]?.remove(o); gambarLapisan(l)
                        tampilUndo("Objek dihapus") { db.tandaiHapus(o.uuid, false); objek[l.id]?.add(o); gambarLapisan(l) } }
                }
            }.show()
        }
        b.show()
    }

    private fun pusatGeom(g: List<DoubleArray>) = doubleArrayOf(g.sumOf { it[0] } / g.size, g.sumOf { it[1] } / g.size)

    private fun tampilUndo(pesan: String, undo: () -> Unit) {
        teksUndo.text = pesan; aksiUndo = undo; barUndo.visibility = View.VISIBLE
        ui.removeCallbacksAndMessages("undo")
        ui.postAtTime({ barUndo.visibility = View.GONE; aksiUndo = null }, "undo", android.os.SystemClock.uptimeMillis() + 5000)
    }

    /* ============================================================
     * FORMULIR ATRIBUT (kolom wajib, pilihan tombol besar, foto, ingat isian)
     * ============================================================ */

    private fun formAtribut(l: Lapisan, awal: JSONObject?, simpan: (JSONObject) -> Unit) {
        val isi = kolomVertikal(16)
        val pengambil = LinkedHashMap<Kolom, () -> String>()
        val labelKolom = HashMap<Kolom, TextView>()
        val dasar = awal ?: ingatIsian[l.id] ?: JSONObject()
        for (k in l.kolom) {
            val judul = teks(k.nama + if (k.wajib) " *" else "", 13f, T2, true)
            labelKolom[k] = judul; isi.addView(judul, lp(atas = 10))
            when (k.tipe) {
                "pilihan" -> {
                    val rg = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL }
                    var terpilih = -1                                     // ketuk lagi pilihan yang sama = kosongkan
                    k.opsi.forEachIndexed { i, op ->
                        rg.addView(RadioButton(this).apply {
                            id = View.generateViewId(); text = op; buttonDrawable = null; gravity = Gravity.CENTER; minHeight = dp(48)
                            setPadding(dp(16), 0, dp(16), 0); setTextColor(INK)
                            background = latar(Color.WHITE, 12, 2, PAL[i % PAL.size])
                            setOnCheckedChangeListener { v, c -> v.background = latar(if (c) PAL[i % PAL.size] else Color.WHITE, 12, 2, PAL[i % PAL.size]); (v as TextView).setTextColor(if (c) Color.WHITE else INK) }
                            isChecked = dasar.optString(k.k) == op
                            if (isChecked) terpilih = id
                            setOnClickListener { v -> if (terpilih == v.id) { rg.clearCheck(); terpilih = -1 } else terpilih = v.id }
                        }, RadioGroup.LayoutParams(-2, -2).apply { setMargins(0, 0, dp(8), 0) })
                    }
                    isi.addView(HorizontalScrollView(this).apply { addView(rg) })
                    pengambil[k] = { rg.findViewById<RadioButton>(rg.checkedRadioButtonId)?.text?.toString() ?: "" }
                }
                "foto" -> {
                    var jalur = dasar.optString(k.k)
                    val tb = tombol(if (jalur.isNotEmpty()) "Foto tersimpan — ambil ulang" else "Ambil foto", PRI) {}
                    tb.setOnClickListener { ambilFoto { p -> jalur = p; tb.text = "Foto tersimpan — ambil ulang" } }
                    isi.addView(tb, lp(-1, -2))
                    pengambil[k] = { jalur }
                }
                else -> {
                    val e = EditText(this).apply {
                        setText(dasar.optString(k.k)); minHeight = dp(48); textSize = 16f
                        inputType = if (k.tipe == "angka") InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL or InputType.TYPE_NUMBER_FLAG_SIGNED else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                    }
                    isi.addView(e, lp(-1, -2)); pengambil[k] = { e.text.toString().trim() }
                }
            }
        }
        val ingat = CheckBox(this).apply { text = "Ingat isian untuk objek berikutnya"; isChecked = ingatIsian.containsKey(l.id); visibility = if (awal == null) View.VISIBLE else View.GONE }
        isi.addView(ingat, lp(atas = 12))
        val d = dialog().setTitle(if (awal == null) "Objek baru · ${l.nama}" else "Edit atribut").setView(ScrollView(this).apply { addView(isi) })
            .setPositiveButton("Simpan", null).setNegativeButton("Batal", null).create()
        d.setOnShowListener {
            d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val hasil = JSONObject(); var kurang = 0
                for ((k, ambil) in pengambil) {
                    val v = ambil(); hasil.put(k.k, v)
                    val salah = k.wajib && v.isEmpty()
                    labelKolom[k]?.setTextColor(if (salah) BAD else T2); if (salah) kurang++
                }
                if (kurang > 0) { toast("$kurang kolom wajib belum diisi"); return@setOnClickListener }
                if (awal == null) { if (ingat.isChecked) ingatIsian[l.id] = JSONObject(hasil.toString()).apply { l.kolom.filter { it.tipe == "foto" }.forEach { remove(it.k) } } else ingatIsian.remove(l.id) }
                simpan(hasil); d.dismiss()
            }
        }
        d.show()
    }

    @Suppress("DEPRECATION")
    private fun ambilFoto(selesai: (String) -> Unit) {
        val f = File(File(filesDir, "peta-foto").apply { mkdirs() }, "${UUID.randomUUID()}.jpg")
        fileFotoBaru = f; pendingFoto = selesai
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", f)
        try {
            startActivityForResult(Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION), RQ_FOTO)
        } catch (e: Exception) { toast("Aplikasi kamera tidak tersedia") }
    }

    private fun muatGambarKecil(f: File, maks: Int): Bitmap? {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(f.absolutePath, o)
        var s = 1; while (max(o.outWidth, o.outHeight) / s > maks) s *= 2
        return BitmapFactory.decodeFile(f.absolutePath, BitmapFactory.Options().apply { inSampleSize = s })
    }

    /* ============================================================
     * DIGITASI: satu lapisan, banyak objek
     * ============================================================ */

    private fun lapisanBolehDiisi() = lapisan.filter { it.scope == "room" || it.owner == saya }

    private fun mulaiDigitasi() {
        val daftar = lapisanBolehDiisi()
        val nama = daftar.map { "${it.nama}  (${ikonJenis(it.jenis)}, ${objek[it.id]?.size ?: 0} objek)" } + "Lapisan baru…"
        dialog().setTitle("Digitasi ke lapisan").setItems(nama.toTypedArray()) { _, i ->
            if (i == daftar.size) buatLapisan { l -> masukModeDigit(l) } else masukModeDigit(daftar[i])
        }.show()
    }

    private fun ikonJenis(j: String) = when (j) { "titik" -> "titik"; "garis" -> "garis"; else -> "poligon" }

    private fun masukModeDigit(l: Lapisan) {
        if (!l.tampil) { l.tampil = true; db.simpanLapisan(l); gambarLapisan(l) }
        lapDigit = l; draft.clear(); riwayat.clear(); vSel = -1
        aturMode(Mode.DIGIT)
        val btn = mutableListOf<Button>()
        if (l.jenis == "titik") {
            btn += tombol("Tambah titik di silang", PRI, true) { simpanObjekBaru(l, mutableListOf(titikSilang()), JSONObject().put("_sumber", "silang")) }
            btn += tombol("GPS rata-rata", INK) { rataGps { p, meta -> simpanObjekBaru(l, mutableListOf(p), meta) } }
        } else {
            btn += tombol("Tambah titik", PRI, true) { riwayat += draft.map { it.copyOf() }; draft += titikSilang(); gambarDraft(); perbaruiInfoMode() }
            btn += tombol("Titik dari GPS", INK) { rataGps { p, _ -> riwayat += draft.map { it.copyOf() }; draft += p; gambarDraft(); perbaruiInfoMode() } }
            btn += tombol("Urungkan", INK) { urungkan() }
            btn += tombol("Simpan objek", OK, true) {
                val min = if (l.jenis == "garis") 2 else 3
                if (draft.size < min) toast("Minimal $min titik") else simpanObjekBaru(l, draft.map { it.copyOf() }.toMutableList())
            }
        }
        btn += tombol("Selesai", INK) { keluarMode() }
        isiTombolMode(btn)
    }

    private fun simpanObjekBaru(l: Lapisan, g: MutableList<DoubleArray>, meta: JSONObject? = null) {
        formAtribut(l, null) { attr ->
            meta?.keys()?.forEach { attr.put(it, meta.get(it)) }
            val now = System.currentTimeMillis()
            val o = Objek(UUID.randomUUID().toString(), l.id, g, attr, saya, now, now)
            db.simpanObjek(o); objek.getOrPut(l.id) { mutableListOf() }.add(o); gambarLapisan(l)
            draft.clear(); riwayat.clear(); gambarDraft(); perbaruiInfoMode()
            tampilUndo("Tersimpan di ${l.nama} (${objek[l.id]?.size} objek)") { db.hapusPermanen(o.uuid); objek[l.id]?.remove(o); gambarLapisan(l) }
        }
    }

    private fun urungkan() {
        if (riwayat.isEmpty()) return
        draft.clear(); draft += riwayat.removeAt(riwayat.size - 1); if (vSel >= draft.size) vSel = -1
        gambarDraft(); perbaruiInfoMode()
    }

    /** Rata-rata 5 pembacaan GPS (akurasi <= 30 m), batas waktu 40 detik. */
    @Suppress("MissingPermission")
    private fun rataGps(selesai: (DoubleArray, JSONObject) -> Unit) {
        if (!punyaLokasi()) { toast("Izin lokasi belum diberikan"); return }
        val lm = getSystemService(LOCATION_SERVICE) as LocationManager
        val kumpul = mutableListOf<Location>()
        pilStatus.visibility = View.VISIBLE; pilStatus.text = "Merata-rata GPS 0/5"
        lateinit var dengar: LocationListener
        val habis = Runnable { lm.removeUpdates(dengar); pilStatus.visibility = View.GONE; toast("GPS belum stabil, coba di tempat terbuka") }
        dengar = LocationListener { loc ->
            if (loc.accuracy > 30) return@LocationListener
            kumpul += loc; pilStatus.text = "Merata-rata GPS ${kumpul.size}/5 · ±${loc.accuracy.roundToInt()} m"
            if (kumpul.size >= 5) {
                lm.removeUpdates(dengar); ui.removeCallbacks(habis); pilStatus.visibility = if (merekam) View.VISIBLE else View.GONE
                if (merekam) perbaruiPilRekam()
                val p = doubleArrayOf(kumpul.sumOf { it.longitude } / kumpul.size, kumpul.sumOf { it.latitude } / kumpul.size)
                val akr = kumpul.sumOf { it.accuracy.toDouble() } / kumpul.size
                val meta = metaGps(akr, kumpul.size)
                if (akr > 15) dialog().setTitle("Akurasi GPS buruk").setMessage(String.format(Locale.US, "Rata-rata ±%.0f m (%s, %d satelit). Tetap pakai titik ini?", akr, gnss.status(), gnss.satDipakai))
                    .setPositiveButton("Tetap simpan") { _, _ -> selesai(p, meta) }.setNegativeButton("Ulangi nanti", null).show()
                else selesai(p, meta)
            }
        }
        lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, dengar, Looper.getMainLooper())
        ui.postDelayed(habis, 40_000)
    }

    /* ---------------- edit bentuk ---------------- */

    private fun mulaiEditBentuk(o: Objek, l: Lapisan) {
        if (o.dibuatOleh != saya) { toast("Hanya pembuat yang dapat mengedit"); return }
        objekEdit = o; lapDigit = l; draft.clear(); draft += o.geom.map { it.copyOf() }; riwayat.clear(); vSel = -1
        aturMode(Mode.EDIT)
        map?.animateCamera(CameraUpdateFactory.newLatLng(LatLng(draft[0][1], draft[0][0])))
        val btn = mutableListOf(
            tombol("Pilih titik", PRI, true) { pilihVertexTerdekat() },
            tombol("Pindah ke silang", INK) { if (vSel < 0) toast("Pilih titik dulu") else { riwayat += draft.map { it.copyOf() }; draft[vSel] = titikSilang(); gambarDraft() } },
        )
        if (l.jenis != "titik") {
            btn += tombol("Sisip titik", INK) { sisipVertex() }
            btn += tombol("Hapus titik", BAD) {
                val min = if (l.jenis == "garis") 2 else 3
                if (vSel < 0) toast("Pilih titik dulu") else if (draft.size <= min) toast("Minimal $min titik") else { riwayat += draft.map { it.copyOf() }; draft.removeAt(vSel); vSel = -1; gambarDraft(); perbaruiInfoMode() }
            }
        }
        btn += tombol("Urungkan", INK) { urungkan() }
        btn += tombol("Simpan", OK, true) {
            val lama = o.geom.map { it.copyOf() }.toMutableList()
            o.geom = draft.map { it.copyOf() }.toMutableList(); o.diubahPada = System.currentTimeMillis(); db.simpanObjek(o); gambarLapisan(l)
            keluarMode(); tampilUndo("Bentuk disimpan") { o.geom = lama; db.simpanObjek(o); gambarLapisan(l) }
        }
        btn += tombol("Batal", INK) { keluarMode() }
        isiTombolMode(btn)
    }

    private fun jarakLayar(v: DoubleArray): Float {
        val m = map ?: return Float.MAX_VALUE
        val sp = m.projection.toScreenLocation(LatLng(v[1], v[0]))
        return sqrt((sp.x - mapView.width / 2f).pow(2) + (sp.y - mapView.height / 2f).pow(2))
    }

    private fun pilihVertexTerdekat() {
        vSel = draft.indices.minByOrNull { jarakLayar(draft[it]) } ?: -1
        gambarDraft(); perbaruiInfoMode()
    }

    /** Sisipkan titik silang ke segmen terdekat. */
    private fun sisipVertex() {
        val m = map ?: return
        val c = PointF(mapView.width / 2f, mapView.height / 2f)
        val poligon = lapDigit?.jenis == "poligon"
        val nSeg = if (poligon) draft.size else draft.size - 1
        var terbaik = -1; var dMin = Float.MAX_VALUE
        for (i in 0 until nSeg) {
            val a = m.projection.toScreenLocation(LatLng(draft[i][1], draft[i][0]))
            val b = draft[(i + 1) % draft.size].let { m.projection.toScreenLocation(LatLng(it[1], it[0])) }
            val dx = b.x - a.x; val dy = b.y - a.y; val L = dx * dx + dy * dy
            val t = if (L == 0f) 0f else (((c.x - a.x) * dx + (c.y - a.y) * dy) / L).coerceIn(0f, 1f)
            val d = sqrt((a.x + t * dx - c.x).pow(2) + (a.y + t * dy - c.y).pow(2))
            if (d < dMin) { dMin = d; terbaik = i }
        }
        if (terbaik < 0) return
        riwayat += draft.map { it.copyOf() }
        draft.add(terbaik + 1, titikSilang()); vSel = terbaik + 1; gambarDraft(); perbaruiInfoMode()
    }

    /* ---------------- mode umum ---------------- */

    private fun aturMode(m: Mode) {
        mode = m
        val aktif = m != Mode.NORMAL
        silang.alpha = if (aktif) 1f else 0.75f
        panelMode.visibility = if (aktif) View.VISIBLE else View.GONE
        laci.visibility = if (aktif) View.GONE else View.VISIBLE         // sembunyikan tombol lain agar tidak tertekan
        kolomApung.visibility = if (aktif) View.GONE else View.VISIBLE
        pilStatus.visibility = if (aktif || merekam) View.VISIBLE else View.GONE
        if (!aktif && merekam) perbaruiPilRekam()
        saatKameraGerak(); gambarDraft()
    }

    private fun keluarMode() {
        draft.clear(); riwayat.clear(); vSel = -1; objekEdit = null; lapDigit = null; pkIkat = null; ukurDariSaya = false
        aturMode(Mode.NORMAL)
    }

    private fun isiTombolMode(b: List<Button>) {
        tombolMode.removeAllViews()
        b.forEachIndexed { i, t -> tombolMode.addView(t, lp(kiri = if (i == 0) 0 else 8)) }
        perbaruiInfoMode()
    }

    private fun perbaruiInfoMode() {
        val snap = if (titikSnap != null) "  · menempel" else ""
        when (mode) {
            Mode.DIGIT -> {
                val l = lapDigit ?: return
                pilStatus.text = "Digitasi · ${l.nama}"
                infoMode.text = when (l.jenis) {
                    "titik" -> "Arahkan silang ke lokasi, lalu tekan Tambah titik$snap"
                    "garis" -> "${draft.size} titik · ${Geo.teksJarak(Geo.panjang(draft))}$snap"
                    else -> "${draft.size} titik · ${Geo.teksLuas(Geo.luas(draft))}$snap"
                }
            }
            Mode.UKUR -> {
                pilStatus.text = if (ukurDariSaya) "Ukur dari posisi Anda" else "Mengukur"
                val seg = (1 until draft.size).map { i -> "${namaTitikUkur(i - 1)}–${namaTitikUkur(i)} ${Geo.teksJarak(Geo.jarak(draft[i - 1][1], draft[i - 1][0], draft[i][1], draft[i][0]))}" }
                val awal = when {
                    draft.isEmpty() -> "Ketuk peta untuk titik pertama (GPS belum ada)"
                    draft.size == 1 -> if (ukurDariSaya) "Ketuk peta: jarak dari Anda ke titik itu" else "Ketuk peta untuk titik berikutnya"
                    else -> seg.takeLast(3).joinToString(" · ") + (if (draft.size > 2) "\nTotal ${Geo.teksJarak(Geo.panjang(draft))}" else "")
                }
                infoMode.text = awal + (if (draft.size >= 3) " · Luas ${Geo.teksLuas(Geo.luas(draft))}" else "") + snap
            }
            Mode.EDIT -> { pilStatus.text = "Edit bentuk"; infoMode.text = "${draft.size} titik · ${if (vSel >= 0) "titik ${vSel + 1} dipilih" else "belum ada titik dipilih"}$snap" }
            Mode.IKAT -> { pilStatus.text = "Titik ikat · ${pkIkat?.nama}"; infoMode.text = "${pkIkat?.ikat?.length() ?: 0} titik ikat. Arahkan silang ke titik yang koordinatnya diketahui." }
            Mode.NORMAL -> {}
        }
    }

    /* ============================================================
     * UKUR
     * ============================================================ */

    private fun mulaiUkur() {
        draft.clear(); riwayat.clear()
        val lok = posisiSaya()
        ukurDariSaya = lok != null
        if (lok != null) draft += doubleArrayOf(lok.longitude, lok.latitude)
        aturMode(Mode.UKUR)
        if (lok == null) toast("GPS belum ada: titik pertama dari ketukan pertama")
        isiTombolMode(listOf(
            tombol("Tambah titik di silang", PRI, true) { tambahTitikUkur(titikSilang()) },
            tombol("Urungkan", INK) { urungkan() },
            tombol("Simpan ke lapisan", OK) { simpanUkur() },
            tombol("Ulang", INK) { mulaiUkur() },
            tombol("Tutup", INK) { keluarMode() }
        ))
    }

    /** Ketuk peta atau tombol Tambah titik: tambah titik ukur. */
    private fun tambahTitikUkur(p: DoubleArray) {
        riwayat += draft.map { it.copyOf() }; draft += p
        gambarDraft(); perbaruiInfoMode()
    }

    /** Dipanggil saat lokasi baru: titik "Saya" ikut bergerak. */
    private fun geserTitikSaya(loc: Location) {
        if (mode != Mode.UKUR || !ukurDariSaya || draft.isEmpty()) return
        draft[0] = doubleArrayOf(loc.longitude, loc.latitude)
        riwayat.forEach { r -> r.firstOrNull()?.let { it[0] = loc.longitude; it[1] = loc.latitude } }
        gambarDraft(); perbaruiInfoMode()
    }

    private fun simpanUkur() {
        val jenis = if (draft.size >= 3) listOf("poligon", "garis") else if (draft.size == 2) listOf("garis") else { toast("Minimal 2 titik"); return }
        val cocok = lapisanBolehDiisi().filter { it.jenis in jenis }
        if (cocok.isEmpty()) { toast("Buat dulu lapisan ${jenis.joinToString("/")}"); return }
        val g = draft.map { it.copyOf() }.toMutableList()
        dialog().setTitle("Simpan hasil ukur ke").setItems(cocok.map { "${it.nama} (${ikonJenis(it.jenis)})" }.toTypedArray()) { _, i -> simpanObjekBaru(cocok[i], g) }.show()
    }

    /* ============================================================
     * REKAM JEJAK
     * ============================================================ */

    private var dengarJejak: LocationListener? = null

    @Suppress("MissingPermission")
    private fun mulaiRekam() {
        if (!punyaLokasi()) { toast("Izin lokasi belum diberikan"); return }
        val lm = getSystemService(LOCATION_SERVICE) as LocationManager
        jejak.clear(); merekam = true
        val d = LocationListener { loc ->
            lokasiTerakhir = loc
            if (loc.accuracy > 25) return@LocationListener                    // buang titik buruk
            val p = doubleArrayOf(loc.longitude, loc.latitude)
            if (jejak.isNotEmpty() && Geo.jarak(jejak.last()[1], jejak.last()[0], p[1], p[0]) < 3) return@LocationListener
            jejak += p; gambarJejak(); perbaruiPilRekam(); perbaruiNavigasi()
        }
        dengarJejak = d
        lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 2000L, 0f, d, Looper.getMainLooper())
        pilStatus.visibility = View.VISIBLE; perbaruiPilRekam()
        toast("Rekam jejak dimulai. Layar tetap menyala selama menu peta terbuka.")
    }

    private fun perbaruiPilRekam() { if (mode == Mode.NORMAL) pilStatus.text = "Merekam ${Geo.teksJarak(Geo.panjang(jejak))} · ketuk untuk berhenti" }

    private fun hentikanRekam(tanyaSimpan: Boolean) {
        val d = dengarJejak ?: return
        (getSystemService(LOCATION_SERVICE) as LocationManager).removeUpdates(d)
        dengarJejak = null; merekam = false
        if (mode == Mode.NORMAL) pilStatus.visibility = View.GONE
        if (!tanyaSimpan) return
        if (jejak.size < 2) { jejak.clear(); gambarJejak(); return }
        val g = jejak.map { it.copyOf() }.toMutableList()
        val garis = lapisanBolehDiisi().filter { it.jenis == "garis" }
        val pilihan = garis.map { it.nama } + "Lapisan garis baru…" + "Buang jejak"
        dialog().setTitle("Jejak ${Geo.teksJarak(Geo.panjang(g))} — simpan ke").setItems(pilihan.toTypedArray()) { _, i ->
            when {
                i < garis.size -> simpanObjekBaru(garis[i], g)
                i == garis.size -> buatLapisan("garis") { l -> simpanObjekBaru(l, g) }
            }
            jejak.clear(); gambarJejak()
        }.show()
    }

    /* ============================================================
     * KUALITAS GNSS
     * ============================================================ */

    private var gnssJalan = false
    private val dengarLokGnss = LocationListener { loc ->
        gnss.waktuLokasi = System.currentTimeMillis(); gnss.akurasi = loc.accuracy
        val lama = lokasiTerakhir
        // Tolak lonjakan: fix buruk (>50 m) bila 15 detik terakhir ada fix yang jauh lebih baik
        if (lama != null && loc.accuracy > 50 && lama.accuracy < loc.accuracy / 2 && loc.time - lama.time < 15_000) return@LocationListener
        val stabil = stabilkan(loc)
        lokasiTerakhir = stabil
        try { map?.locationComponent?.takeIf { it.isLocationComponentActivated }?.forceLocationUpdate(stabil) } catch (_: Exception) {}
        tambahEkor(stabil)
        if (!sudahKeSaya && loc.accuracy <= 100) map?.let { m ->
            sudahKeSaya = true
            m.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(loc.latitude, loc.longitude), max(m.cameraPosition.zoom, 16.0)))
        }
        geserTitikSaya(loc)
        gnss.akurasiV = if (Build.VERSION.SDK_INT >= 26 && loc.hasVerticalAccuracy()) loc.verticalAccuracyMeters else Float.NaN
    }
    private val dengarStatus = object : GnssStatus.Callback() {
        override fun onSatelliteStatusChanged(st: GnssStatus) {
            var dipakai = 0; var l5 = false
            val per = sortedMapOf<String, IntArray>(); val sig = mutableListOf<Triple<String, Float, Boolean>>()
            for (i in 0 until st.satelliteCount) {
                val nama = KualitasGnss.namaKonstelasi(st.getConstellationType(i))
                val a = per.getOrPut(nama) { IntArray(2) }; a[1]++
                val u = st.usedInFix(i); if (u) { a[0]++; dipakai++ }
                if (st.hasCarrierFrequencyHz(i) && st.getCarrierFrequencyHz(i) < 1.3e9f) l5 = true   // L5/E5a ≈ 1176 MHz
                sig += Triple("${nama.take(3)} ${st.getSvid(i)}", st.getCn0DbHz(i), u)
            }
            gnss.satDipakai = dipakai; gnss.satTerlihat = st.satelliteCount; gnss.l5 = l5
            gnss.perKonstelasi = per; gnss.sinyal = sig.sortedByDescending { it.second }
        }
    }
    private val dengarNmea = OnNmeaMessageListener { pesan, _ -> Nmea.baca(pesan, gnss) }
    private val detakGnss = object : Runnable {
        override fun run() { perbaruiChipGnss(); gambarEkor(); ui.postDelayed(this, 1000) }
    }

    /*
     * Penstabil posisi: saat diam, fix GPS yang melompat-lompat di sekitar titik yang sama dirata-rata
     * (bobot 1/akurasi², bobot lama meluruh pelan), sehingga titik biru tenang dan makin tepat.
     * Saat bergerak (kecepatan ≥ 1 m/s atau loncatan jauh di luar radius akurasi), langsung ikut fix baru.
     */
    private var posStabil: Location? = null
    private var bobotStabil = 0.0

    private fun stabilkan(loc: Location): Location {
        val lama = posStabil
        val akurasi = max(loc.accuracy.toDouble(), 2.0)
        val wBaru = 1.0 / (akurasi * akurasi)
        val bergerak = loc.hasSpeed() && loc.speed >= 1.0f
        if (lama == null || bergerak || Geo.jarak(lama.latitude, lama.longitude, loc.latitude, loc.longitude) > max(akurasi, 5.0) * 1.5) {
            posStabil = Location(loc); bobotStabil = wBaru
            return Location(loc)
        }
        val wLama = bobotStabil * 0.92                           // fix lama perlahan kalah dengan yang baru
        val w = wLama + wBaru
        val hasil = Location(loc).apply {
            latitude = (lama.latitude * wLama + loc.latitude * wBaru) / w
            longitude = (lama.longitude * wLama + loc.longitude * wBaru) / w
            if (loc.hasAltitude() && lama.hasAltitude()) altitude = (lama.altitude * wLama + loc.altitude * wBaru) / w
            accuracy = max(1.0, sqrt(1.0 / w)).toFloat().coerceAtMost(loc.accuracy)
            speed = 0f
            if (lama.hasBearing()) bearing = lama.bearing
        }
        posStabil = hasil; bobotStabil = w
        return Location(hasil)
    }

    /* Jejak gerak memudar (ala AlpineQuest): titik GPS 60 detik terakhir, makin lama makin transparan, lalu hilang. */
    private val ekor = ArrayDeque<DoubleArray>()              // [lon, lat, waktu ms]

    private fun tambahEkor(loc: Location) {
        if (loc.accuracy > 30) return                              // titik kasar tidak digambar
        val t = System.currentTimeMillis()
        ekor.lastOrNull()?.let { if (Geo.jarak(it[1], it[0], loc.latitude, loc.longitude) < 1.5) return }
        ekor.addLast(doubleArrayOf(loc.longitude, loc.latitude, t.toDouble()))
        gambarEkor()
    }

    private fun gambarEkor() {
        val s = gaya ?: return
        val now = System.currentTimeMillis()
        while (ekor.isNotEmpty() && now - ekor.first()[2] > EKOR_DETIK * 1000) ekor.removeFirst()
        val f = mutableListOf<Feature>()
        val a = ekor.toList()
        for (i in 1 until a.size) {
            val g = LineString.fromLngLats(listOf(Point.fromLngLat(a[i - 1][0], a[i - 1][1]), Point.fromLngLat(a[i][0], a[i][1])))
            f += Feature.fromGeometry(g).apply { addNumberProperty("umur", (now - a[i - 1][2]) / 1000.0) }
        }
        try { s.getSourceAs<GeoJsonSource>("ekor")?.setGeoJson(FeatureCollection.fromFeatures(f)) } catch (_: Exception) {}
    }

    @Suppress("MissingPermission", "DEPRECATION")
    private fun mulaiGnss() {
        if (gnssJalan || !punyaLokasi()) return
        val lm = getSystemService(LOCATION_SERVICE) as LocationManager
        try {
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, dengarLokGnss, Looper.getMainLooper())
            if (Build.VERSION.SDK_INT >= 30) { lm.registerGnssStatusCallback(mainExecutor, dengarStatus); lm.addNmeaListener(mainExecutor, dengarNmea) }
            else { lm.registerGnssStatusCallback(dengarStatus, ui); lm.addNmeaListener(dengarNmea, ui) }
            gnssJalan = true; ui.post(detakGnss)
        } catch (e: Exception) { chipGnss.text = "GNSS tidak tersedia" }
    }

    private fun hentikanGnss() {
        if (!gnssJalan) return
        val lm = getSystemService(LOCATION_SERVICE) as LocationManager
        try { lm.removeUpdates(dengarLokGnss); lm.unregisterGnssStatusCallback(dengarStatus); lm.removeNmeaListener(dengarNmea) } catch (_: Exception) {}
        ui.removeCallbacks(detakGnss); gnssJalan = false
    }

    private fun perbaruiChipGnss() {
        chipGnss.text = gnss.ringkas()
        val w = intArrayOf(OK, WARN, BAD)[gnss.tingkat()]
        garisGnss.background = latar(w, 2)
    }

    private fun bukaPanelGnss() {
        val tv = teks("", 13f, INK).apply { typeface = Typeface.MONOSPACE }
        fun isi() {
            val g = gnss; val sb = StringBuilder()
            sb.append("Status      : ${g.status()} (${g.dimensi()})\n")
            sb.append("Akurasi H   : ${if (g.adaFix()) "±${g.akurasi.roundToInt()} m" else "-"}\n")
            sb.append("Akurasi V   : ${if (g.akurasiV.isNaN()) "-" else "±${g.akurasiV.roundToInt()} m"}\n")
            sb.append("Satelit     : ${g.satDipakai} dipakai / ${g.satTerlihat} terlihat\n")
            fun d(v: Double) = if (v.isNaN()) "-" else String.format(Locale.US, "%.1f", v)
            sb.append("HDOP/VDOP/PDOP: ${d(g.hdop)} / ${d(g.vdop)} / ${d(g.pdop)}\n")
            sb.append("Dual-frekuensi (L5/E5a): ${if (g.l5) "ya" else "tidak terdeteksi"}\n\n")
            sb.append("Konstelasi (dipakai/terlihat)\n")
            g.perKonstelasi.forEach { (n, a) -> sb.append(String.format(Locale.US, "  %-8s %2d / %2d\n", n, a[0], a[1])) }
            sb.append("\nKekuatan sinyal C/N0 (ya = dipakai)\n")
            g.sinyal.take(24).forEach { (n, c, u) ->
                val bar = "█".repeat((c / 4).roundToInt().coerceIn(0, 12))
                sb.append(String.format(Locale.US, "  %-10s %-12s %2.0f %s\n", n, bar, c, if (u) "ya" else ""))
            }
            sb.append("\nBaik: ±5 m & ≥8 sat · Sedang: ±5–15 m · Buruk: >15 m\nRTK Fix/Float tampil bila memakai receiver RTK eksternal.")
            tv.text = sb.toString()
        }
        isi()
        val segar = object : Runnable { override fun run() { isi(); ui.postDelayed(this, 1000) } }
        val d = dialog().setTitle("Kualitas GNSS").setView(ScrollView(this).apply { setPadding(dp(16), dp(8), dp(16), dp(8)); addView(tv) })
            .setPositiveButton("Tutup", null).create()
        d.setOnDismissListener { ui.removeCallbacks(segar) }
        d.show(); ui.postDelayed(segar, 1000)
    }

    /** Metadata kualitas posisi yang disimpan bersama objek (ikut diekspor). */
    private fun metaGps(akurasiRata: Double, n: Int) = JSONObject().put("_sumber", "gps")
        .put("_akurasi", String.format(Locale.US, "%.1f", akurasiRata)).put("_status", gnss.status())
        .put("_sat", gnss.satDipakai).put("_hdop", if (gnss.hdop.isNaN()) "" else String.format(Locale.US, "%.1f", gnss.hdop))
        .put("_n", n).put("_waktu_gps", System.currentTimeMillis())

    /* ============================================================
     * NAVIGASI KE TITIK (stake out)
     * ============================================================ */

    private var sensor: SensorManager? = null
    private val dengarSensor = object : SensorEventListener {
        private val rot = FloatArray(9); private val ori = FloatArray(3)
        override fun onSensorChanged(e: SensorEvent) {
            SensorManager.getRotationMatrixFromVector(rot, e.values); SensorManager.getOrientation(rot, ori)
            arahHp = ((Math.toDegrees(ori[0].toDouble()) + 360) % 360).toFloat(); perbaruiNavigasi()
        }
        override fun onAccuracyChanged(s: Sensor?, a: Int) {}
    }

    private fun mulaiSensor() {
        val sm = getSystemService(SENSOR_SERVICE) as SensorManager; sensor = sm
        sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)?.let { sm.registerListener(dengarSensor, it, SensorManager.SENSOR_DELAY_UI) }
    }

    private fun hentikanSensor() { sensor?.unregisterListener(dengarSensor) }

    private fun mulaiNavigasi(t: DoubleArray, nama: String) {
        target = t; namaTarget = nama; sudahGetar = false; kartuNav.visibility = View.VISIBLE; perbaruiNavigasi()
        keLokasiSaya()
    }

    private fun hentikanNavigasi() {
        target = null; kartuNav.visibility = View.GONE
        gaya?.getSourceAs<GeoJsonSource>("nav")?.setGeoJson(FeatureCollection.fromFeatures(emptyList<Feature>()))
    }

    private fun perbaruiNavigasi() {
        val t = target ?: return
        val l = posisiSaya() ?: run { teksNav.text = "$namaTarget\nMenunggu GPS…"; return }
        val d = Geo.jarak(l.latitude, l.longitude, t[1], t[0])
        val b = Geo.arah(l.latitude, l.longitude, t[1], t[0])
        panahNav.rotation = (b - arahHp).toFloat()             // panah digambar menunjuk ke atas
        teksNav.text = "$namaTarget\n${Geo.teksJarak(d)} · arah ${b.roundToInt()}° · ±${l.accuracy.roundToInt()} m"
        kartuNav.background = latar(if (d <= 5) 0xFFE6F4EA.toInt() else 0xF2FFFFFF.toInt(), 14, 1)
        if (d <= 5 && !sudahGetar) {
            sudahGetar = true
            @Suppress("DEPRECATION") val v = getSystemService(VIBRATOR_SERVICE) as Vibrator
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(400, VibrationEffect.DEFAULT_AMPLITUDE)) else { @Suppress("DEPRECATION") v.vibrate(400) }
            toast("Sudah dalam radius 5 m dari $namaTarget")
        }
        gaya?.getSourceAs<GeoJsonSource>("nav")?.setGeoJson(LineString.fromLngLats(listOf(Point.fromLngLat(l.longitude, l.latitude), Point.fromLngLat(t[0], t[1]))))
    }

    /* ============================================================
     * PANEL LAPISAN
     * ============================================================ */

    private var panel: AlertDialog? = null

    private fun bukaPanelLapisan() {
        panel?.dismiss()
        val isi = kolomVertikal(14)
        fun judul(s: String) = isi.addView(teks(s, 12f, T2, true), lp(atas = 14))

        judul("FOTO GEOTAG DKPOINT")
        val kf = kartu()
        val bf = baris()
        bf.addView(teks("Foto (${fotoSaring().size} dari ${foto.size})", 15f, INK, true), lp(0, -2, 1f))
        bf.addView(Switch(this).apply { isChecked = fotoTampil; setOnCheckedChangeListener { _, c -> fotoTampil = c; gambarFoto() } })
        kf.addView(bf)
        kf.addView(Switch(this).apply { text = "Hanya foto room $room"; isChecked = fotoHanyaRoom; setOnCheckedChangeListener { _, c -> fotoHanyaRoom = c; gambarFoto() } })
        isi.addView(kf, lp(-1, -2, atas = 4))

        judul("LAPISAN KERJA (ROOM $room)")
        if (lapisan.isEmpty()) isi.addView(teks("Belum ada lapisan. Tekan Lapisan baru atau Impor.", 13f, T2))
        for (l in lapisan) isi.addView(kartuLapisan(l), lp(-1, -2, atas = 6))
        val b2 = baris()
        b2.addView(tombol("Lapisan baru", PRI, true) { buatLapisan { bukaPanelLapisan() } }, lp(0, -2, 1f))
        b2.addView(tombol("⤓ Impor", PRI) { pilihFile(RQ_IMPOR, arrayOf("*/*")) }, lp(0, -2, 1f, kiri = 8))
        isi.addView(b2, lp(-1, -2, atas = 8))

        judul("PETA KERJA (PDF / GAMBAR)")
        for (p in petaKerja) isi.addView(kartuPetaKerja(p), lp(-1, -2, atas = 6))
        isi.addView(tombol("Tambah GeoPDF / gambar", PRI) { pilihFile(RQ_PETAKERJA, arrayOf("application/pdf", "image/*")) }, lp(-1, -2, atas = 6))

        judul("PETA DASAR OFFLINE")
        val pa = paketAktif()
        isi.addView(teks(pa?.let { "${it.name} · ${ukuranFile(it.length())}" } ?: "Belum ada paket. Peta dasar kosong.", 14f, INK), lp(atas = 4))
        isi.addView(tombol("Peta dasar: ${DASAR_ONLINE[dasarOnline]?.let { "${it.nama} (online)" } ?: "paket offline"}", INK) { panel?.dismiss(); pilihPetaDasar { bukaPanelLapisan() } }, lp(-1, -2, atas = 6))
        isi.addView(tombol("Kelola paket peta", PRI) { kelolaPaket() }, lp(-1, -2, atas = 6))

        panel = dialog().setTitle("Lapisan").setView(ScrollView(this).apply { addView(isi) }).setPositiveButton("Tutup", null).show()
    }

    private fun kartu() = kolomVertikal(12).apply { background = latar(Color.WHITE, 14, 1) }

    /** Tombol kecil (chip) untuk kartu lapisan: tinggi 32 dp, teks 12.5 sp. */
    private fun chipKecil(s: String, aktif: Boolean = false, warna: Int = OK, klik: () -> Unit) = TextView(this).apply {
        text = s; textSize = if (modeTerik) 14f else 12.5f; gravity = Gravity.CENTER; isSingleLine = true
        minHeight = dp(32); setPadding(dp(11), 0, dp(11), 0)
        setTextColor(if (aktif) Color.WHITE else INK); typeface = Typeface.create(Typeface.DEFAULT, if (aktif) Typeface.BOLD else Typeface.NORMAL)
        background = latar(if (aktif) warna else Color.WHITE, 16, if (aktif) 0 else 1, GARIS)
        isClickable = true; setOnClickListener { klik() }
    }

    private fun kartuLapisan(l: Lapisan): View {
        val k = kolomVertikal(10).apply { background = latar(Color.WHITE, 14, 1) }
        val b1 = baris()
        b1.addView(View(this).apply { background = latar(gayaEfektif(l).optInt("warna", l.warna), 6) }, LinearLayout.LayoutParams(dp(12), dp(12)))
        val tk = kolomVertikal()
        tk.addView(teks(l.nama + if (l.owner != saya) " (terkunci)" else "", 14.5f, INK, true))
        tk.addView(teks("${l.jenis} · ${objek[l.id]?.size ?: 0} objek · ${if (l.scope == "room") "room, oleh ${l.owner}" else "pribadi"}", 11.5f, T2))
        b1.addView(tk, lp(0, -2, 1f, kiri = 8))
        b1.addView(Switch(this).apply { isChecked = l.tampil; setOnCheckedChangeListener { _, c -> l.tampil = c; db.simpanLapisan(l); gambarLapisan(l) } })
        k.addView(b1)

        fun gantiKolom() = pilihKolom(l, "Kolom label", false) { f -> l.labelField = f; l.label = true; db.simpanLapisan(l); gambarLapisan(l); bukaPanelLapisan() }
        val skala = listOf(0f to "Selalu", 13f to "1:50.000", 14f to "1:25.000", 15f to "1:10.000", 16f to "1:5.000")
        val namaKolom = l.kolom.firstOrNull { it.k == l.labelField }?.nama ?: "pilih kolom"

        // Satu baris chip: Label ON/OFF · kolom · skala · Simbologi · Lainnya
        val chip = baris()
        fun tambah(v: View) = chip.addView(v, lp(kiri = if (chip.childCount == 0) 0 else 6))
        tambah(chipKecil(if (l.label) "Label ON" else "Label OFF", l.label) {
            if (l.labelField.isEmpty()) gantiKolom() else { l.label = !l.label; db.simpanLapisan(l); gambarLapisan(l); bukaPanelLapisan() }
        })
        tambah(chipKecil(namaKolom) { gantiKolom() })
        tambah(chipKecil("Skala: ${skala.firstOrNull { it.first == l.labelMinZoom }?.second ?: "z${l.labelMinZoom}"}") {
            dialog().setTitle("Label muncul mulai skala").setItems(skala.map { it.second }.toTypedArray()) { _, i -> l.labelMinZoom = skala[i].first; db.simpanLapisan(l); gambarLapisan(l); bukaPanelLapisan() }.show()
        })
        tambah(chipKecil("Simbologi") { bukaSimbologi(l) })
        tambah(chipKecil("Lainnya") {
            val menu = mutableListOf("Ke lokasi", "Ekspor"); if (l.owner == saya) menu += "Hapus lapisan"
            dialog().setTitle(l.nama).setItems(menu.toTypedArray()) { _, i ->
                when (menu[i]) {
                    "Ke lokasi" -> { zoomKe(objek[l.id].orEmpty().flatMap { it.geom }); panel?.dismiss() }
                    "Ekspor" -> ekspor(l)
                    else -> {
                        val lain = objek[l.id].orEmpty().count { it.dibuatOleh != saya }
                        if (lain > 0) toast("Ada $lain objek milik anggota lain. Lapisan tidak dapat dihapus.")
                        else dialog().setTitle("Hapus lapisan ${l.nama}?").setMessage("${objek[l.id]?.size ?: 0} objek ikut terhapus.").setPositiveButton("Hapus") { _, _ ->
                            hapusGambarLapisan(l); db.hapusLapisan(l.id); lapisan.remove(l); objek.remove(l.id); bukaPanelLapisan()
                        }.setNegativeButton("Batal", null).show()
                    }
                }
            }.show()
        })
        k.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(chip) }, lp(-1, -2, atas = 8))

        // legenda simbologi (ringkas)
        legenda(l)?.let { k.addView(it, lp(-1, -2, atas = 6)) }
        return k
    }

    private fun pilihKolom(l: Lapisan, judul: String, hanyaPilihan: Boolean, ok: (String) -> Unit) {
        val kol = l.kolom.filter { it.tipe != "foto" && (!hanyaPilihan || it.opsi.isNotEmpty()) }
        if (kol.isEmpty()) { toast("Lapisan ini belum punya kolom yang cocok"); return }
        dialog().setTitle(judul).setItems(kol.map { it.nama }.toTypedArray()) { _, i -> ok(kol[i].k) }.show()
    }

    /* ============================================================
     * SIMBOLOGI (satu warna, kategori, bertingkat, warna asli file)
     * ============================================================ */

    private fun nilaiKolom(l: Lapisan, f: String) = objek[l.id].orEmpty().map { it.attr.optString(f) }

    private fun adaWarnaAsli(l: Lapisan) = objek[l.id].orEmpty().any { it.attr.has("_warna") }

    private fun ringkasGaya(l: Lapisan): String {
        val g = gayaEfektif(l)
        val kol = l.kolom.firstOrNull { it.k == g.optString("field") }?.nama ?: g.optString("field")
        return when (Simbologi.tipe(g)) {
            "kategori" -> "kategori $kol"
            "bertingkat" -> "bertingkat $kol"
            "asli" -> "warna file"
            else -> "satu warna"
        }
    }

    /** Legenda kecil di kartu lapisan. */
    private fun legenda(l: Lapisan): View? {
        val g = gayaEfektif(l)
        val f = g.optString("field")
        val item = mutableListOf<Pair<Int, String>>()
        when (Simbologi.tipe(g)) {
            "kategori" -> {
                val kat = g.optJSONObject("kat") ?: return null
                val hitung = nilaiKolom(l, f).groupingBy { it }.eachCount()
                kat.keys().forEach { k -> item += kat.getInt(k) to "${k.ifEmpty { "(kosong)" }} (${hitung[k] ?: 0})" }
                val lain = hitung.filterKeys { !kat.has(it) }.values.sum()
                if (lain > 0) item += g.optInt("lain", Simbologi.ABU) to "lainnya ($lain)"
            }
            "bertingkat" -> {
                val kelas = g.optJSONArray("kelas") ?: return null
                val n = IntArray(kelas.length())
                nilaiKolom(l, f).mapNotNull { Simbologi.angka(it) }.forEach { n[Simbologi.indeksKelas(kelas, it)]++ }
                for (i in 0 until kelas.length()) { val k = kelas.getJSONObject(i)
                    item += k.getInt("warna") to "${Simbologi.teksAngka(k.getDouble("min"))}–${Simbologi.teksAngka(k.getDouble("max"))} (${n[i]})" }
            }
            else -> return null
        }
        val leg = baris()
        item.forEachIndexed { i, (w, t) ->
            leg.addView(View(this).apply { background = latar(w, 6) }, LinearLayout.LayoutParams(dp(10), dp(10)).apply { leftMargin = if (i == 0) 0 else dp(10) })
            leg.addView(teks(" $t", 12f, INK))
        }
        return HorizontalScrollView(this).apply { addView(leg) }
    }

    /** Pemilih warna: 16 kotak warna + kode hex. */
    private fun pilihWarna(judul: String, ok: (Int) -> Unit) {
        val wadah = kolomVertikal(16)
        var d: AlertDialog? = null
        Simbologi.PILIHAN.toList().chunked(4).forEach { brs ->
            val b = baris()
            brs.forEach { w ->
                b.addView(View(this).apply {
                    background = latar(w, 10, 1); minimumHeight = dp(48)
                    setOnClickListener { d?.dismiss(); ok(w) }
                }, lp(0, dp(48), 1f, kiri = 6, atas = 6))
            }
            wadah.addView(b)
        }
        val hex = EditText(this).apply { hint = "Kode warna, mis. #2E7D32"; setSingleLine() }
        wadah.addView(hex, lp(-1, -2, atas = 10))
        d = dialog().setTitle(judul).setView(wadah).setNegativeButton("Batal", null)
            .setPositiveButton("Pakai kode") { _, _ ->
                try { ok(Color.parseColor(hex.text.toString().trim().let { if (it.startsWith("#")) it else "#$it" })) } catch (e: Exception) { toast("Kode warna tidak valid") }
            }.show()
    }

    private fun penggeser(judul: String, min: Float, max: Float, nilai: Float, satuan: String, ubah: (Float) -> Unit): View {
        val k = kolomVertikal(0)
        val t = teks("", 12.5f, INK)
        fun tulis(v: Float) { t.text = "$judul: ${if (satuan == "%") "${(v * 100).roundToInt()}%" else "%.1f $satuan".format(Locale.US, v)}" }
        tulis(nilai)
        k.addView(t, lp(atas = 6))
        k.addView(SeekBar(this).apply {
            this.max = 100; progress = (((nilai - min) / (max - min)) * 100).roundToInt()
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar, p: Int, dariUser: Boolean) { val v = min + (max - min) * p / 100f; tulis(v); if (dariUser) ubah(v) }
                override fun onStartTrackingTouch(sb: SeekBar) {}
                override fun onStopTrackingTouch(sb: SeekBar) {}
            })
        }, lp(-1, dp(32)))
        return k
    }

    private fun kotakWarna(w: Int, klik: () -> Unit) = View(this).apply { background = latar(w, 8, 1); setOnClickListener { klik() } }

    private fun bukaSimbologi(l: Lapisan) {
        panel?.dismiss()
        val asal = JSONObject(l.gaya.toString())
        val g = JSONObject(gayaEfektif(l).toString())
        val akar = kolomVertikal(16)
        val detail = kolomVertikal(0)
        val pilihTipe = baris()
        akar.addView(teks("${l.nama} · ${ikonJenis(l.jenis)} · ${objek[l.id]?.size ?: 0} objek", 13f, T2))
        akar.addView(HorizontalScrollView(this).apply { addView(pilihTipe) }, lp(-1, -2, atas = 6))
        akar.addView(detail)

        fun terapkan() { l.gaya = g; gambarLapisan(l) }
        lateinit var bangun: () -> Unit

        fun kolomAngka() = l.kolom.filter { k -> val v = nilaiKolom(l, k.k).filter { it.isNotBlank() }; v.isNotEmpty() && v.count { Simbologi.angka(it) != null } * 10 >= v.size * 8 }
        fun kolomSemua() = l.kolom.filter { it.tipe != "foto" }

        fun isiKategori(f: String) { g.put("field", f).put("kat", Simbologi.buatKategori(nilaiKolom(l, f), g.optJSONObject("kat").takeIf { g.optString("field") == f })) }
        fun isiKelas() {
            val f = g.optString("field"); if (f.isEmpty()) return
            val ramp = Simbologi.RAMP[g.optString("ramp")] ?: Simbologi.RAMP.values.first()
            g.put("kelas", Simbologi.buatKelas(nilaiKolom(l, f).mapNotNull { Simbologi.angka(it) }, g.optInt("n", 5), g.optString("metode", "interval"), ramp))
        }

        bangun = {
            val tipe = Simbologi.tipe(g)
            pilihTipe.removeAllViews()
            val daftar = mutableListOf("tunggal" to "Satu warna", "kategori" to "Kategori", "bertingkat" to "Bertingkat")
            if (adaWarnaAsli(l)) daftar += "asli" to "Warna dari file"
            daftar.forEachIndexed { i, (t, n) ->
                pilihTipe.addView(chipKecil(n, t == tipe, PRI) {
                    g.put("tipe", t)
                    if (t == "kategori" && !g.has("kat")) (kolomSemua().firstOrNull { it.k == g.optString("field") } ?: kolomSemua().firstOrNull())?.let { isiKategori(it.k) }
                    if (t == "bertingkat") { if (kolomAngka().none { it.k == g.optString("field") }) kolomAngka().firstOrNull()?.let { g.put("field", it.k) }; isiKelas() }
                    terapkan(); bangun()
                }, lp(kiri = if (i == 0) 0 else 6))
            }
            detail.removeAllViews()
            when (tipe) {
                "tunggal" -> {
                    val b = baris()
                    b.addView(teks("Warna", 13f, INK), lp(0, -2, 1f))
                    b.addView(kotakWarna(g.optInt("warna", l.warna)) { pilihWarna("Warna lapisan") { w -> g.put("warna", w); l.warna = w; terapkan(); bangun() } }, LinearLayout.LayoutParams(dp(48), dp(28)))
                    detail.addView(b, lp(-1, -2, atas = 12))
                }
                "kategori" -> {
                    val f = g.optString("field")
                    val namaF = l.kolom.firstOrNull { it.k == f }?.nama ?: "pilih kolom"
                    detail.addView(chipKecil("Kolom: $namaF") {
                        val kol = kolomSemua(); if (kol.isEmpty()) { toast("Lapisan belum punya kolom"); return@chipKecil }
                        dialog().setTitle("Kategori menurut kolom").setItems(kol.map { it.nama }.toTypedArray()) { _, i -> isiKategori(kol[i].k); terapkan(); bangun() }.show()
                    }, lp(atas = 10))
                    val kat = g.optJSONObject("kat")
                    if (kat != null && f.isNotEmpty()) {
                        val hitung = nilaiKolom(l, f).groupingBy { it }.eachCount()
                        if (hitung.size > Simbologi.MAKS_KATEGORI) detail.addView(teks("${hitung.size} nilai berbeda; ${Simbologi.MAKS_KATEGORI} terbanyak diberi warna, sisanya \"lainnya\".", 12f, WARN), lp(atas = 6))
                        kat.keys().asSequence().toList().forEach { v ->
                            val b = baris()
                            b.addView(kotakWarna(kat.getInt(v)) { pilihWarna(v.ifEmpty { "(kosong)" }) { w -> kat.put(v, w); terapkan(); bangun() } }, LinearLayout.LayoutParams(dp(28), dp(22)))
                            b.addView(teks(v.ifEmpty { "(kosong)" }, 13f, INK), lp(0, -2, 1f, kiri = 10))
                            b.addView(teks("${hitung[v] ?: 0}", 13f, T2))
                            detail.addView(b, lp(-1, -2, atas = 6))
                        }
                        val b = baris()
                        b.addView(kotakWarna(g.optInt("lain", Simbologi.ABU)) { pilihWarna("Lainnya") { w -> g.put("lain", w); terapkan(); bangun() } }, LinearLayout.LayoutParams(dp(28), dp(22)))
                        b.addView(teks("lainnya", 13f, T2), lp(0, -2, 1f, kiri = 10))
                        detail.addView(b, lp(-1, -2, atas = 6))
                        detail.addView(chipKecil("Acak ulang warna") {
                            val acak = Simbologi.KATEGORI.toList().shuffled()
                            kat.keys().asSequence().toList().forEachIndexed { i, v -> kat.put(v, acak[i % acak.size]) }; terapkan(); bangun()
                        }, lp(atas = 8))
                    }
                }
                "bertingkat" -> {
                    val kol = kolomAngka()
                    if (kol.isEmpty()) detail.addView(teks("Tidak ada kolom berisi angka di lapisan ini.", 13f, WARN), lp(atas = 12))
                    else {
                        val namaF = l.kolom.firstOrNull { it.k == g.optString("field") }?.nama ?: "pilih kolom"
                        detail.addView(chipKecil("Kolom angka: $namaF") {
                            dialog().setTitle("Bertingkat menurut kolom").setItems(kol.map { it.nama }.toTypedArray()) { _, i -> g.put("field", kol[i].k); isiKelas(); terapkan(); bangun() }.show()
                        }, lp(atas = 10))
                        val b = baris()
                        b.addView(chipKecil("${g.optInt("n", 5)} kelas") {
                            val n = arrayOf(3, 4, 5, 6, 7)
                            dialog().setTitle("Jumlah kelas").setItems(n.map { "$it kelas" }.toTypedArray()) { _, i -> g.put("n", n[i]); isiKelas(); terapkan(); bangun() }.show()
                        }, lp())
                        b.addView(chipKecil(if (g.optString("metode") == "kuantil") "Kuantil" else "Interval sama") {
                            dialog().setTitle("Metode kelas").setItems(arrayOf("Interval sama", "Kuantil (jumlah objek sama)")) { _, i -> g.put("metode", if (i == 0) "interval" else "kuantil"); isiKelas(); terapkan(); bangun() }.show()
                        }, lp(kiri = 6))
                        detail.addView(b, lp(atas = 6))
                        val namaRamp = g.optString("ramp").ifEmpty { Simbologi.RAMP.keys.first() }
                        detail.addView(chipKecil("Gradasi: $namaRamp") {
                            val r = Simbologi.RAMP.keys.toTypedArray()
                            dialog().setTitle("Gradasi warna").setItems(r) { _, i -> g.put("ramp", r[i]); isiKelas(); terapkan(); bangun() }.show()
                        }, lp(atas = 6))
                        legenda(l)?.let { detail.addView(it, lp(-1, -2, atas = 8)) }
                    }
                }
                "asli" -> detail.addView(teks("Memakai warna yang tersimpan di file asal (gaya KML). Objek tanpa warna memakai warna lapisan.", 13f, T2), lp(atas = 12))
            }

            // tampilan umum sesuai jenis
            detail.addView(teks("TAMPILAN", 11.5f, T2, true), lp(atas = 14))
            when (l.jenis) {
                "titik" -> {
                    detail.addView(penggeser("Ukuran titik", 3f, 14f, Simbologi.ukuran(g), "px") { v -> g.put("ukuran", v.toDouble()); terapkan() })
                    val b = baris()
                    b.addView(teks("Warna tepi", 13f, INK), lp(0, -2, 1f))
                    b.addView(kotakWarna(g.optInt("tepi", 0).takeIf { it != 0 } ?: Color.WHITE) { pilihWarna("Warna tepi titik") { w -> g.put("tepi", w); terapkan(); bangun() } }, LinearLayout.LayoutParams(dp(48), dp(28)))
                    detail.addView(b, lp(-1, -2, atas = 6))
                }
                "garis" -> {
                    detail.addView(penggeser("Tebal garis", 1f, 10f, Simbologi.lebar(g, "garis"), "px") { v -> g.put("lebar", v.toDouble()); terapkan() })
                    detail.addView(Switch(this).apply { text = "Garis putus-putus"; isChecked = Simbologi.putus(g); setOnCheckedChangeListener { _, c -> g.put("putus", c); terapkan() } }, lp(-1, -2, atas = 6))
                }
                else -> {
                    detail.addView(penggeser("Transparansi isi", 0f, 1f, Simbologi.isi(g), "%") { v -> g.put("isi", v.toDouble()); terapkan() })
                    detail.addView(penggeser("Tebal tepi", 0.5f, 8f, Simbologi.lebar(g, "poligon"), "px") { v -> g.put("lebar", v.toDouble()); terapkan() })
                    val b = baris()
                    b.addView(teks("Warna tepi", 13f, INK), lp(0, -2, 1f))
                    if (g.optInt("tepi", 0) != 0) b.addView(chipKecil("Sama isi") { g.remove("tepi"); terapkan(); bangun() }, lp(kiri = 6))
                    b.addView(kotakWarna(g.optInt("tepi", 0).takeIf { it != 0 } ?: g.optInt("warna", l.warna)) { pilihWarna("Warna tepi poligon") { w -> g.put("tepi", w); terapkan(); bangun() } }, LinearLayout.LayoutParams(dp(48), dp(28)).apply { leftMargin = dp(6) })
                    detail.addView(b, lp(-1, -2, atas = 6))
                    detail.addView(Switch(this).apply { text = "Tepi putus-putus"; isChecked = Simbologi.putus(g); setOnCheckedChangeListener { _, c -> g.put("putus", c); terapkan() } }, lp(-1, -2, atas = 6))
                }
            }
        }
        bangun()

        val d = dialog().setTitle("Simbologi").setView(ScrollView(this).apply { addView(akar) })
            .setPositiveButton("Simpan") { _, _ -> l.gaya = g; if (Simbologi.tipe(g) != "kategori") l.symField = ""; db.simpanLapisan(l); gambarLapisan(l); bukaPanelLapisan() }
            .setNegativeButton("Batal") { _, _ -> l.gaya = asal; gambarLapisan(l); bukaPanelLapisan() }
            .setCancelable(false).show()
        // peta tetap terlihat di atas agar perubahan langsung tampak
        d.window?.let { w -> w.setGravity(Gravity.BOTTOM); w.setDimAmount(0.15f); w.setLayout(-1, (resources.displayMetrics.heightPixels * 0.58).toInt()) }
    }

    private fun zoomKe(g: List<DoubleArray>) {
        val m = map ?: return
        if (g.isEmpty()) { toast("Belum ada objek"); return }
        if (g.size == 1) { m.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(g[0][1], g[0][0]), 17.0)); return }
        val b = LatLngBounds.Builder(); g.forEach { b.include(LatLng(it[1], it[0])) }
        try { m.animateCamera(CameraUpdateFactory.newLatLngBounds(b.build(), dp(60))) } catch (e: Exception) { m.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(g[0][1], g[0][0]), 17.0)) }
    }

    /**
     * Buat lapisan baru. Kolom ditulis satu per baris:  nama | tipe | wajib | opsi1,opsi2
     * contoh:  Nomor patok | teks | wajib
     *          Kondisi | pilihan | | Baik,Rusak,Hilang,Lainnya
     *          Foto | foto
     */
    private fun buatLapisan(jenisTetap: String? = null, selesai: (Lapisan) -> Unit) {
        val isi = kolomVertikal(16)
        val eNama = EditText(this).apply { hint = "Nama lapisan, mis. Patok Batas" }
        isi.addView(eNama)
        val jenis = listOf("titik", "garis", "poligon")
        val rg = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL }
        jenis.forEachIndexed { i, j -> rg.addView(RadioButton(this).apply { id = 100 + i; text = j.replaceFirstChar { it.uppercase() }; isEnabled = jenisTetap == null || jenisTetap == j }) }
        rg.check(100 + jenis.indexOf(jenisTetap ?: "titik"))
        isi.addView(teks("Jenis geometri", 12f, T2, true), lp(atas = 10)); isi.addView(rg)
        val swRoom = Switch(this).apply { text = "Lapisan room (semua anggota bisa menambah objek)"; isChecked = true }
        isi.addView(swRoom, lp(atas = 10))
        isi.addView(teks("Kolom atribut — satu per baris:\nnama | tipe(teks/angka/pilihan/foto) | wajib | opsi1,opsi2", 12f, T2), lp(atas = 10))
        val eKolom = EditText(this).apply {
            setText("Nama | teks | wajib\nKondisi | pilihan | | Baik,Rusak,Hilang,Lainnya\nKeterangan | teks\nFoto | foto")
            minLines = 4; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE; typeface = Typeface.MONOSPACE; textSize = 13f
        }
        isi.addView(eKolom)
        val d = dialog().setTitle("Lapisan baru").setView(ScrollView(this).apply { addView(isi) }).setPositiveButton("Buat", null).setNegativeButton("Batal", null).create()
        d.setOnShowListener {
            d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val nama = eNama.text.toString().trim()
                if (nama.isEmpty()) { toast("Nama lapisan wajib diisi"); return@setOnClickListener }
                val kolom = eKolom.text.lines().mapNotNull { baris ->
                    val p = baris.split("|").map { it.trim() }
                    if (p[0].isEmpty()) null else Kolom(kunci(p[0]), p[0], p.getOrNull(1)?.lowercase()?.ifEmpty { "teks" } ?: "teks",
                        p.getOrNull(2)?.lowercase() == "wajib", p.getOrNull(3)?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() } ?: emptyList())
                }.distinctBy { it.k }
                val l = Lapisan(0, nama, jenis[rg.checkedRadioButtonId - 100], if (swRoom.isChecked) "room" else "pribadi", room, saya, kolom,
                    labelField = kolom.firstOrNull { it.tipe != "foto" }?.k ?: "",
                    symField = kolom.firstOrNull { it.tipe == "pilihan" }?.k ?: "", warna = PAL[lapisan.size % PAL.size])
                val baru = l.copy(id = db.simpanLapisan(l))
                lapisan += baru; objek[baru.id] = mutableListOf(); gambarLapisan(baru); d.dismiss(); selesai(baru)
            }
        }
        d.show()
    }

    private fun kunci(nama: String) = nama.lowercase(Locale.ROOT).replace(Regex("[^a-z0-9]+"), "_").trim('_').ifEmpty { "kolom" }

    /* ============================================================
     * FOTO GEOTAG dari Pictures/dkpoint (EXIF GPS)
     * ============================================================ */

    /** Sama dengan rumus kodeRoom di www/index.html: spasi -> _, buang selain [A-Za-z0-9_-], huruf besar. */
    private fun kodeRoom(r: String) = r.trim().replace(Regex("\\s+"), "_").replace(Regex("[^\\w-]"), "").uppercase(Locale.ROOT)

    /** Foto masuk room aktif bila EXIF menyebut room itu, atau nama berkas diawali KODEROOM_. */
    private fun fotoSaring(): List<FotoGeo> {
        if (!fotoHanyaRoom) return foto
        val k = kodeRoom(room) + "_"
        return foto.filter { if (it.room.isNotEmpty()) it.room.equals(room, true) else it.nama.uppercase(Locale.ROOT).startsWith(k) }
    }

    private fun gambarFoto() {
        val s = gaya ?: return
        val f = if (!fotoTampil) emptyList() else fotoSaring().map { fg ->
            Feature.fromGeometry(Point.fromLngLat(fg.lon, fg.lat)).apply { addStringProperty("_foto", fg.uri.toString()); addStringProperty("waktu", fg.waktu); addStringProperty("room", fg.room) }
        }
        s.getSourceAs<GeoJsonSource>("foto")?.setGeoJson(FeatureCollection.fromFeatures(f))
    }

    private fun pindaiFoto() {
        val izin = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_IMAGES else Manifest.permission.READ_EXTERNAL_STORAGE
        if (checkSelfPermission(izin) != PackageManager.PERMISSION_GRANTED) return
        thread {
            val hasil = mutableListOf<FotoGeo>()
            val kol = mutableListOf(MediaStore.Images.Media._ID, MediaStore.Images.Media.DISPLAY_NAME)
            val (sel, arg) = if (Build.VERSION.SDK_INT >= 29) "${MediaStore.Images.Media.RELATIVE_PATH} LIKE ?" to arrayOf("Pictures/dkpoint%")
            else (@Suppress("DEPRECATION") "${MediaStore.Images.Media.DATA} LIKE ?" to arrayOf("%/Pictures/dkpoint/%"))
            try {
                contentResolver.query(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, kol.toTypedArray(), sel, arg, "${MediaStore.Images.Media.DATE_ADDED} DESC")?.use { c ->
                    while (c.moveToNext() && hasil.size < 3000) {
                        var uri = Uri.withAppendedPath(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, c.getLong(0).toString())
                        if (Build.VERSION.SDK_INT >= 29 && checkSelfPermission(Manifest.permission.ACCESS_MEDIA_LOCATION) == PackageManager.PERMISSION_GRANTED)
                            uri = MediaStore.setRequireOriginal(uri)
                        try {
                            contentResolver.openInputStream(uri)?.use { ins -> bacaExif(ins, uri)?.let { hasil += it.copy(nama = c.getString(1) ?: "") } }
                        } catch (_: Exception) {}
                    }
                }
            } catch (_: Exception) {}
            ui.post { foto = hasil; gambarFoto() }
        }
    }

    /** Room dibaca dari UserComment: JSON {"room":"PATROLI-A"} atau teks "room=PATROLI-A". */
    private fun bacaExif(ins: InputStream, uri: Uri): FotoGeo? {
        val ex = ExifInterface(ins)
        val ll = FloatArray(2)
        @Suppress("DEPRECATION") if (!ex.getLatLong(ll)) return null
        val uc = ex.getAttribute(ExifInterface.TAG_USER_COMMENT) ?: ""
        val r = try { JSONObject(uc).optString("room") } catch (_: Exception) { Regex("room=([^;\\s]+)").find(uc)?.groupValues?.get(1) ?: "" }
        return FotoGeo(uri, ll[0].toDouble(), ll[1].toDouble(), ex.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL) ?: ex.getAttribute(ExifInterface.TAG_DATETIME) ?: "",
            r, ex.getAttribute(ExifInterface.TAG_IMAGE_DESCRIPTION) ?: "")
    }

    private fun infoFoto(u: String) {
        val fg = foto.firstOrNull { it.uri.toString() == u } ?: return
        val isi = kolomVertikal(12)
        val img = ImageView(this).apply { adjustViewBounds = true }
        isi.addView(img, lp(-1, -2))
        thread {
            val bmp = try {
                if (Build.VERSION.SDK_INT >= 29) contentResolver.loadThumbnail(fg.uri, Size(900, 900), null)
                else contentResolver.openInputStream(fg.uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = 4 }) }
            } catch (_: Exception) { null }
            ui.post { img.setImageBitmap(bmp) }
        }
        isi.addView(teks(fg.waktu, 13f, T2), lp(atas = 8))
        if (fg.catatan.isNotEmpty()) isi.addView(teks(fg.catatan, 14f, INK))
        isi.addView(teks(String.format(Locale.US, "%.6f, %.6f\n%s", fg.lat, fg.lon, Geo.teksUtm(fg.lat, fg.lon)) + if (fg.room.isNotEmpty()) "\nRoom ${fg.room}" else "", 13f, INK).apply { typeface = Typeface.MONOSPACE }, lp(atas = 6))
        dialog().setTitle("Foto geotag").setView(ScrollView(this).apply { addView(isi) })
            .setPositiveButton("Navigasi ke sini") { _, _ -> mulaiNavigasi(doubleArrayOf(fg.lon, fg.lat), "Foto ${fg.waktu}") }
            .setNeutralButton("Buka") { _, _ -> startActivity(Intent(Intent.ACTION_VIEW, fg.uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)) }
            .setNegativeButton("Tutup", null).show()
    }

    private fun bukaKamera() {
        // Kamera X dkpoint (watermark + EXIF) ada di MainActivity. "aksi_widget=foto" = aksi yang sama dengan widget
        // layar utama. "kembali_peta_native" meminta MainActivity membuka peta ini lagi setelah foto tersimpan.
        try {
            startActivity(Intent().setClassName(this, "id.bpkh.dokumentasi.MainActivity")
                .putExtra("aksi_widget", "foto").putExtra("kembali_peta_native", true)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        } catch (e: Exception) { toast("Kamera dkpoint tidak ditemukan") }
    }

    override fun onRestart() { super.onRestart(); pindaiFoto() }

    /* ============================================================
     * PETA KERJA: GeoPDF 4 sudut + kalibrasi titik ikat
     * ============================================================ */

    private fun quad(p: PetaKerja): LatLngQuad {
        fun sudut(u: Double, v: Double): LatLng { val e = Geo.terapkan(p.aff, u, v); val ll = Geo.dariUtm(e[0], e[1], p.zona, p.selatan); return LatLng(ll[0], ll[1]) }
        return LatLngQuad(sudut(0.0, 0.0), sudut(p.w.toDouble(), 0.0), sudut(p.w.toDouble(), p.h.toDouble()), sudut(0.0, p.h.toDouble()))
    }

    private fun gambarPetaKerja(p: PetaKerja) {
        val s = gaya ?: return
        val sid = "pk-${p.id}"
        val src = s.getSourceAs<ImageSource>(sid)
        if (src == null) {
            val bmp = BitmapFactory.decodeFile(p.file) ?: return
            s.addSource(ImageSource(sid, quad(p), bmp))
            s.addLayerBelow(RasterLayer("$sid-r", sid), "jangkar-pk")
        } else src.setCoordinates(quad(p))
        s.getLayer("$sid-r")?.setProperties(PF.rasterOpacity(p.opasitas), PF.visibility(if (p.tampil) Property.VISIBLE else Property.NONE))
    }

    private fun kartuPetaKerja(p: PetaKerja): View {
        val k = kartu()
        val b1 = baris()
        b1.addView(teks(p.nama, 15f, INK, true), lp(0, -2, 1f))
        b1.addView(Switch(this).apply { isChecked = p.tampil; setOnCheckedChangeListener { _, c -> p.tampil = c; db.simpanPetaKerja(p, room); gambarPetaKerja(p) } })
        k.addView(b1)
        val info = if (p.sumber == "geopdf") "Georeferensi GeoPDF · ${p.zona}${if (p.selatan) "S" else "N"}" else "Kalibrasi manual · ${p.ikat.length()} titik ikat"
        k.addView(teks(info, 12f, T2))
        k.addView(teks("Opasitas", 12f, T2), lp(atas = 6))
        k.addView(SeekBar(this).apply {
            max = 100; progress = (p.opasitas * 100).roundToInt()
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(s: SeekBar?, v: Int, u: Boolean) { p.opasitas = v / 100f; gaya?.getLayer("pk-${p.id}-r")?.setProperties(PF.rasterOpacity(p.opasitas)) }
                override fun onStartTrackingTouch(s: SeekBar?) {}
                override fun onStopTrackingTouch(s: SeekBar?) { db.simpanPetaKerja(p, room) }
            })
        })
        val b2 = baris()
        b2.addView(tombol("Ke lokasi", INK) {
            val q = quad(p); zoomKe(listOf(q.topLeft, q.topRight, q.bottomRight, q.bottomLeft).map { doubleArrayOf(it.longitude, it.latitude) }); panel?.dismiss()
        }, lp(0, -2, 1f))
        b2.addView(tombol("Titik ikat", INK) { panel?.dismiss(); mulaiIkat(p) }, lp(0, -2, 1f, kiri = 6))
        b2.addView(tombol("Hapus", BAD) {
            gaya?.removeLayer("pk-${p.id}-r"); gaya?.removeSource("pk-${p.id}"); File(p.file).delete(); db.hapusPetaKerja(p.id); petaKerja.remove(p); bukaPanelLapisan()
        }, lp(0, -2, 1f, kiri = 6))
        k.addView(b2, lp(-1, -2, atas = 6))
        return k
    }

    private fun tambahPetaKerja(uri: Uri) {
        val nama = namaFile(uri)
        val tunggu = dialog().setMessage("Memproses $nama…").setCancelable(false).show()
        thread {
            try {
                val dir = File(filesDir, "peta-kerja").apply { mkdirs() }
                val sumber = File(dir, "tmp-${System.currentTimeMillis()}")
                contentResolver.openInputStream(uri)!!.use { i -> sumber.outputStream().use { o -> i.copyTo(o) } }
                val pdf = sumber.inputStream().use { val h = ByteArray(5); it.read(h); String(h) == "%PDF-" }
                var ref: GeoRef? = null
                val bmp: Bitmap = if (pdf) {
                    ref = try { GeoPdf.baca(sumber.readBytes()) } catch (e: OutOfMemoryError) { null }
                    GeoPdf.render(sumber, ref)
                } else muatGambarKecil(sumber, 3072) ?: throw IllegalArgumentException("Format gambar tidak dikenali")
                sumber.delete()
                val png = File(dir, "${UUID.randomUUID()}.jpg")
                png.outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 90, it) }
                val hasilRef = ref?.let { GeoPdf.affineDari(it, bmp.width, bmp.height) }
                ui.post {
                    tunggu.dismiss()
                    val p: PetaKerja
                    if (hasilRef != null) {
                        val (aff, zs, rmse) = hasilRef
                        p = PetaKerja(0, nama, png.absolutePath, bmp.width, bmp.height, aff, zs.first, zs.second, sumber = "geopdf")
                        toast("GeoPDF terbaca: dipotong ke bingkai peta, 4 sudut, zona ${zs.first}${if (zs.second) "S" else "N"} (sisa ${String.format(Locale.US, "%.2f", rmse)} m)")
                    } else {
                        // tanpa georeferensi: taruh di tampilan saat ini, lalu kalibrasi titik ikat
                        val m = map!!; val vr = m.projection.visibleRegion
                        val c = pusat(); val z = Geo.zona(c[0]); val sel = c[1] < 0
                        val tl = Geo.keUtm(vr.farLeft!!.latitude, vr.farLeft!!.longitude, z, sel)
                        val tr = Geo.keUtm(vr.farRight!!.latitude, vr.farRight!!.longitude, z, sel)
                        val bl = Geo.keUtm(vr.nearLeft!!.latitude, vr.nearLeft!!.longitude, z, sel)
                        val sk = min((tr[0] - tl[0]) / bmp.width, (tl[1] - bl[1]) / bmp.height) * 0.8
                        val cu = Geo.keUtm(c[1], c[0], z, sel)
                        val aff = doubleArrayOf(sk, 0.0, cu[0] - sk * bmp.width / 2, 0.0, -sk, cu[1] + sk * bmp.height / 2)
                        p = PetaKerja(0, nama, png.absolutePath, bmp.width, bmp.height, aff, z, sel, sumber = "manual")
                        toast(if (pdf) "PDF tanpa georeferensi. Tambahkan minimal 3 titik ikat." else "Gambar ditaruh di tampilan. Tambahkan minimal 3 titik ikat.")
                    }
                    val baru = p.copy(id = db.simpanPetaKerja(p, room))
                    petaKerja += baru; gambarPetaKerja(baru)
                    val q = quad(baru); zoomKe(listOf(q.topLeft, q.topRight, q.bottomRight, q.bottomLeft).map { doubleArrayOf(it.longitude, it.latitude) })
                    if (baru.sumber == "manual") mulaiIkat(baru)
                }
            } catch (e: Exception) { ui.post { tunggu.dismiss(); toast("Gagal: ${e.message}") } }
        }
    }

    /** Titik ikat: arahkan silang ke titik pada gambar, masukkan koordinat sebenarnya (UTM atau lat,lon). */
    private fun mulaiIkat(p: PetaKerja) {
        pkIkat = p; aturMode(Mode.IKAT)
        isiTombolMode(listOf(
            tombol("Ambil titik di silang", PRI, true) { tambahTitikIkat(p) },
            tombol("Tabel & terapkan", OK) { tabelIkat(p) },
            tombol("Selesai", INK) { keluarMode() }
        ))
    }

    private fun tambahTitikIkat(p: PetaKerja) {
        val c = pusat(); val e = Geo.keUtm(c[1], c[0], p.zona, p.selatan)
        val uv = Geo.balik(p.aff, e[0], e[1])
        if (uv[0] < 0 || uv[1] < 0 || uv[0] > p.w || uv[1] > p.h) { toast("Silang berada di luar gambar"); return }
        val isi = kolomVertikal(16)
        isi.addView(teks("Koordinat sebenarnya titik ini. Contoh:\n${p.zona}${if (p.selatan) "S" else "N"} 712345 9212345\natau -6.912345, 107.612345", 13f, T2))
        val inp = EditText(this).apply { setText(""); hint = "UTM atau lat, lon" }
        isi.addView(inp)
        dialog().setTitle("Titik ikat ${p.ikat.length() + 1}").setView(isi).setPositiveButton("Tambah") { _, _ ->
            val ll = uraiKoordinat(inp.text.toString()) ?: run { toast("Format koordinat tidak dikenali"); return@setPositiveButton }
            val en = Geo.keUtm(ll[0], ll[1], p.zona, p.selatan)
            p.ikat.put(JSONObject().put("u", uv[0]).put("v", uv[1]).put("e", en[0]).put("n", en[1]).put("aktif", true))
            db.simpanPetaKerja(p, room); perbaruiInfoMode()
            if (p.ikat.length() >= 3) tabelIkat(p)
        }.setNegativeButton("Batal", null).show()
    }

    private fun tabelIkat(p: PetaKerja) {
        val n = p.ikat.length()
        if (n < 3) { toast("Minimal 3 titik ikat (sekarang $n)"); return }
        val akt = (0 until n).filter { p.ikat.getJSONObject(it).optBoolean("aktif", true) }
        if (akt.size < 3) { toast("Minimal 3 titik aktif"); return }
        val src = akt.map { p.ikat.getJSONObject(it).let { o -> doubleArrayOf(o.getDouble("u"), o.getDouble("v")) } }
        val dst = akt.map { p.ikat.getJSONObject(it).let { o -> doubleArrayOf(o.getDouble("e"), o.getDouble("n")) } }
        val aff = Geo.fitAffine(src, dst) ?: run { toast("Titik ikat segaris; sebar titik di sudut-sudut peta"); return }
        val isi = kolomVertikal(16)
        var jumlah = 0.0
        for (i in 0 until n) {
            val o = p.ikat.getJSONObject(i)
            val q = Geo.terapkan(aff, o.getDouble("u"), o.getDouble("v"))
            val r = sqrt((q[0] - o.getDouble("e")).pow(2) + (q[1] - o.getDouble("n")).pow(2))
            if (o.optBoolean("aktif", true)) jumlah += r * r
            isi.addView(CheckBox(this).apply {
                text = String.format(Locale.US, "Titik %d · residual %.1f m", i + 1, r) + if (r > 10) "  (besar)" else ""
                setTextColor(if (r > 10) BAD else INK); isChecked = o.optBoolean("aktif", true)
                setOnCheckedChangeListener { _, c -> o.put("aktif", c) }
            })
        }
        val rmse = sqrt(jumlah / akt.size)
        isi.addView(teks(String.format(Locale.US, "RMSE %.2f m (%d titik aktif)", rmse, akt.size), 15f, if (rmse > 10) BAD else OK, true), lp(atas = 10))
        isi.addView(teks("Matikan titik dengan residual besar lalu tekan Hitung ulang.", 12f, T2))
        dialog().setTitle("Titik ikat · ${p.nama}").setView(ScrollView(this).apply { addView(isi) })
            .setPositiveButton("Terapkan") { _, _ -> p.aff = aff; db.simpanPetaKerja(p, room); gambarPetaKerja(p); toast("Kalibrasi diterapkan") }
            .setNeutralButton("Hitung ulang") { _, _ -> db.simpanPetaKerja(p, room); tabelIkat(p) }
            .setNegativeButton("Tutup", null).show()
    }

    /* ============================================================
     * PAKET PETA DASAR OFFLINE
     * ============================================================ */

    private fun ukuranFile(b: Long) = if (b > 1 shl 30) String.format(Locale.US, "%.2f GB", b / 1073741824.0) else String.format(Locale.US, "%.1f MB", b / 1048576.0)

    private fun kelolaPaket() {
        panel?.dismiss()
        val file = folderPaket().listFiles()?.filter { !it.name.startsWith("tmp-") }?.sortedBy { it.name } ?: emptyList()
        val aktif = paketAktif()?.name
        val isi = kolomVertikal(14)
        if (file.isEmpty()) isi.addView(teks("Belum ada paket. Tambahkan file .pmtiles / .mbtiles yang disiapkan admin, atau Tile Package ArcGIS (.tpkx) yang otomatis dikonversi.", 13f, T2))
        var d: AlertDialog? = null
        for (f in file) {
            val k = kartu()
            k.addView(teks(f.name + (if (f.name == aktif) "  (dipakai)" else ""), 15f, if (f.name == aktif) OK else INK, true))
            k.addView(teks("${ukuranFile(f.length())} · ${tgl(f.lastModified())} · ${if (f.name.endsWith(".json")) "style" else if (paketVektor(f)) "vektor" else "raster"}", 12f, T2))
            val b = baris()
            b.addView(tombol("Pakai", PRI, f.name == aktif) { prefs.edit().putString("paket", f.name).apply(); d?.dismiss(); muatGaya() }, lp(0, -2, 1f))
            b.addView(tombol("Hapus", BAD) { f.delete(); if (f.name == aktif) prefs.edit().remove("paket").apply(); d?.dismiss(); muatGaya(); kelolaPaket() }, lp(0, -2, 1f, kiri = 6))
            k.addView(b, lp(-1, -2, atas = 6)); isi.addView(k, lp(-1, -2, atas = 6))
        }
        isi.addView(tombol("Tambah paket dari penyimpanan", PRI, true) { d?.dismiss(); pilihFile(RQ_PAKET, arrayOf("*/*")) }, lp(-1, -2, atas = 10))
        isi.addView(teks("Atribusi data: peta OSM © kontributor OpenStreetMap; peta lain sesuai sumber paketnya.", 11f, T2), lp(atas = 10))
        d = dialog().setTitle("Paket peta offline").setView(ScrollView(this).apply { addView(isi) }).setPositiveButton("Tutup", null).show()
    }

    private fun tambahPaket(uri: Uri) {
        val nama = namaFile(uri)
        val kecil = nama.lowercase()
        if (kecil.endsWith(".mpk") || kecil.endsWith(".mmpk") || kecil.endsWith(".vtpk")) { infoPaketArcgis(); return }
        val tpkx = kecil.endsWith(".tpkx")
        if (!(tpkx || kecil.endsWith(".pmtiles") || kecil.endsWith(".mbtiles") || kecil.endsWith(".json"))) { toast("Pilih file .pmtiles, .mbtiles, .tpkx, atau style .json"); return }
        val st = teks("Menyalin $nama…", 14f, INK)
        val tunggu = dialog().setView(kolomVertikal(20).apply { addView(st) }).setCancelable(false).show()
        thread {
            try {
                val tmp = File(folderPaket(), "tmp-$nama")
                var total = 0L
                contentResolver.openInputStream(uri)!!.use { i -> tmp.outputStream().use { o ->
                    val buf = ByteArray(1 shl 20); var n: Int
                    while (i.read(buf).also { n = it } > 0) { o.write(buf, 0, n); total += n; if (total % (16L shl 20) < (1 shl 20)) ui.post { st.text = "Menyalin $nama… ${ukuranFile(total)}" } }
                } }
                val hasil = if (tpkx) {
                    val mb = nama.substringBeforeLast('.') + ".mbtiles"
                    try { Tpkx.keMbtiles(tmp, File(folderPaket(), mb)) { t -> ui.post { st.text = t } } } finally { tmp.delete() }
                    mb
                } else { tmp.renameTo(File(folderPaket(), nama)); nama }
                ui.post { tunggu.dismiss(); prefs.edit().putString("paket", hasil).apply(); muatGaya(); toast("Paket $hasil siap dipakai offline") }
            } catch (e: Exception) { ui.post { tunggu.dismiss(); toast("Gagal menyalin: ${e.message}") } }
        }
    }

    /* ============================================================
     * IMPOR (GeoJSON, KML, KMZ, GeoPackage, Shapefile ZIP) & EKSPOR (GeoJSON, KML)
     * ============================================================ */

    private fun impor(uri: Uri) {
        val namaAsli = namaFile(uri)
        val nama = namaAsli.substringBeforeLast('.')
        val kecil = namaAsli.lowercase()
        if (kecil.endsWith(".mpk") || kecil.endsWith(".mmpk") || kecil.endsWith(".vtpk") || kecil.endsWith(".tpkx")) { infoPaketArcgis(); return }
        val st = teks("Membaca $namaAsli…", 14f, INK)
        val tunggu = dialog().setView(kolomVertikal(20).apply { addView(st) }).setCancelable(false).show()
        thread {
            val tmp = File(cacheDir, "impor-${System.currentTimeMillis()}")
            try {
                contentResolver.openInputStream(uri)!!.use { i -> tmp.outputStream().use { o -> i.copyTo(o, 1 shl 20) } }
                val kepala = ByteArray(400); val n = tmp.inputStream().use { it.read(kepala) }.coerceAtLeast(0)
                val awal = String(kepala, 0, n, Charsets.ISO_8859_1)
                val hasil: List<LapisanImpor> = when {
                    awal.startsWith("SQLite format 3") -> Gpkg.baca(tmp)
                    awal.startsWith("PK") -> java.util.zip.ZipFile(tmp).use { z ->
                        val e = z.entries().toList().filter { !it.isDirectory }
                        when {
                            e.any { it.name.endsWith(".shp", true) } -> Shp.baca(e.filter { x -> x.name.substringAfterLast('.').lowercase() in setOf("shp", "dbf", "prj", "cpg") }
                                .associate { x -> x.name.lowercase() to z.getInputStream(x).use { it.readBytes() } })
                            e.any { it.name.endsWith(".kml", true) } -> listOf(LapisanImpor(nama, z.getInputStream(e.first { it.name.endsWith(".kml", true) }).use { bacaKml(it) }))
                            e.any { it.name.endsWith(".gpkg", true) } -> {
                                val g = File(cacheDir, "impor-dalam.gpkg"); z.getInputStream(e.first { it.name.endsWith(".gpkg", true) }).use { i -> g.outputStream().use { i.copyTo(it) } }
                                try { Gpkg.baca(g) } finally { g.delete() }
                            }
                            e.any { it.name.endsWith("root.json", true) || it.name.endsWith(".mmap", true) } -> throw IllegalArgumentException("Ini paket peta ArcGIS. Tambahkan lewat Kelola paket peta (.tpkx) atau ekspor ke GeoPackage.")
                            else -> throw IllegalArgumentException("ZIP tidak berisi .shp, .kml, atau .gpkg")
                        }
                    }
                    awal.contains("<kml", true) -> listOf(LapisanImpor(nama, tmp.inputStream().use { bacaKml(it) }))
                    else -> listOf(LapisanImpor(nama, bacaGeoJson(JSONObject(tmp.readText()))))
                }
                ui.post {
                    tunggu.dismiss()
                    val isi = hasil.filter { it.fitur.isNotEmpty() }
                    if (isi.isEmpty()) toast("Tidak ada objek yang terbaca")
                    else {
                        val total = isi.sumOf { simpanImpor(if (hasil.size > 1) it.nama else nama, it.fitur) }
                        zoomKe(isi.flatMap { l -> l.fitur.flatMap { it.geom } })
                        toast("$total objek diimpor ke ${isi.size} lapisan")
                    }
                }
            } catch (e: Exception) { ui.post { tunggu.dismiss(); toast("Impor gagal: ${e.message}") } }
            finally { tmp.delete() }
        }
    }

    /** Paket ArcGIS tertutup (.mpk/.mmpk/.vtpk) tidak bisa dibaca langsung: beri petunjuk ekspor. */
    private fun infoPaketArcgis() {
        dialog().setTitle("Paket ArcGIS").setMessage(
            "Map Package (.mpk/.mmpk) dan Vector Tile Package (.vtpk) memakai format tertutup ArcGIS, jadi belum bisa dibuka langsung.\n\n" +
            "Dari ArcGIS Pro, ekspor seperti ini:\n" +
            "• Data vektor (titik, garis, poligon): Export Features / Feature Class to GeoPackage (.gpkg), atau Shapefile lalu ZIP. Impor lewat Lapisan › ⤓ Impor.\n" +
            "• Peta dasar / citra: Create Tile Package dengan format .tpkx (skema WGS84 Web Mercator). Tambahkan lewat Kelola paket peta.\n" +
            "• Layout peta: Export Layout ke GeoPDF, lalu Tambah GeoPDF.")
            .setPositiveButton("Mengerti", null).show()
    }

    private fun simpanImpor(nama: String, fitur: List<FiturImpor>): Int {
        val now = System.currentTimeMillis(); var total = 0
        for ((jenis, grup) in fitur.groupBy { it.jenis }) {
            val kunciKolom = LinkedHashSet<String>(); grup.forEach { f -> f.attr.keys().forEach { if (!it.startsWith("_")) kunciKolom += it } }
            val kolom = kunciKolom.map { Kolom(it, it) }
            val l0 = Lapisan(0, if (fitur.map { it.jenis }.distinct().size > 1) "$nama ($jenis)" else nama, jenis, "pribadi", room, saya, kolom,
                labelField = kolom.firstOrNull { it.k.equals("name", true) || it.k.equals("nama", true) }?.k ?: kolom.firstOrNull()?.k ?: "", warna = PAL[lapisan.size % PAL.size])
            val asli = grup.filter { it.attr.has("_warna") }
            if (asli.isNotEmpty()) {
                l0.gaya = JSONObject().put("tipe", "asli").put("warna", l0.warna)
                asli.mapNotNull { it.attr.optDouble("_isi", Double.NaN).takeIf { v -> !v.isNaN() } }.takeIf { it.isNotEmpty() }?.let { l0.gaya.put("isi", it.average().coerceAtLeast(0.05)) }
                asli.mapNotNull { it.attr.optDouble("_lebar", Double.NaN).takeIf { v -> !v.isNaN() } }.takeIf { it.isNotEmpty() }?.let { l0.gaya.put("lebar", it.average().coerceIn(1.0, 8.0)) }
            }
            val l = l0.copy(id = db.simpanLapisan(l0))
            val daftar = mutableListOf<Objek>()
            for (f in grup) { val o = Objek(UUID.randomUUID().toString(), l.id, f.geom, f.attr, saya, now, now); db.simpanObjek(o); daftar += o }
            lapisan += l; objek[l.id] = daftar; gambarLapisan(l); total += daftar.size
        }
        return total
    }

    private fun bacaGeoJson(j: JSONObject): List<FiturImpor> {
        val out = mutableListOf<FiturImpor>()
        val daftar = when (j.optString("type")) { "FeatureCollection" -> j.getJSONArray("features"); "Feature" -> JSONArray().put(j); else -> JSONArray().put(JSONObject().put("type", "Feature").put("geometry", j)) }
        for (i in 0 until daftar.length()) {
            val f = daftar.getJSONObject(i); val g = f.optJSONObject("geometry") ?: continue
            val attr = JSONObject(); f.optJSONObject("properties")?.let { p -> p.keys().forEach { k -> attr.put(k, p.opt(k)?.toString() ?: "") } }
            fun titik(a: JSONArray) = MutableList(a.length()) { val p = a.getJSONArray(it); doubleArrayOf(p.getDouble(0), p.getDouble(1)) }
            fun cincin(a: JSONArray) = titik(a.getJSONArray(0)).also { if (it.size > 1 && it.first().contentEquals(it.last())) it.removeAt(it.size - 1) }
            val c = g.optJSONArray("coordinates") ?: continue
            when (g.optString("type")) {
                "Point" -> out += FiturImpor("titik", mutableListOf(doubleArrayOf(c.getDouble(0), c.getDouble(1))), attr)
                "MultiPoint" -> titik(c).forEach { out += FiturImpor("titik", mutableListOf(it), JSONObject(attr.toString())) }
                "LineString" -> out += FiturImpor("garis", titik(c), attr)
                "MultiLineString" -> for (k in 0 until c.length()) out += FiturImpor("garis", titik(c.getJSONArray(k)), JSONObject(attr.toString()))
                "Polygon" -> out += FiturImpor("poligon", cincin(c), attr)
                "MultiPolygon" -> for (k in 0 until c.length()) out += FiturImpor("poligon", cincin(c.getJSONArray(k)), JSONObject(attr.toString()))
            }
        }
        return out
    }

    /** Gaya KML: warna garis, isi, dan ikon (format aabbggrr). */
    private class GayaKml(var garis: String? = null, var lebar: Float? = null, var isi: String? = null, var isiAlpha: Float? = null,
                          var adaIsi: Boolean = true, var adaTepi: Boolean = true, var ikon: String? = null)

    private fun bacaKml(ins: InputStream): List<FiturImpor> {
        val out = mutableListOf<FiturImpor>()
        val gaya = HashMap<String, GayaKml>(); val peta = HashMap<String, String>()     // StyleMap: id -> styleUrl normal
        val milik = mutableListOf<Pair<FiturImpor, Pair<String?, GayaKml?>>>()
        val x = android.util.Xml.newPullParser(); x.setInput(ins, null)
        var attr = JSONObject(); var tag = ""; var dataNama = ""; var dalamPlacemark = false; var dalamOuter = true; var tipe = ""
        var gayaKini: GayaKml? = null; var idGaya: String? = null; var sub = ""
        var idPeta: String? = null; var kunciPair = ""; var urlPair = ""
        var urlPm: String? = null; var gayaPm: GayaKml? = null; val awalPm = mutableListOf<FiturImpor>()
        while (x.next() != XmlPullParser.END_DOCUMENT) {
            when (x.eventType) {
                XmlPullParser.START_TAG -> {
                    tag = x.name
                    when (tag) {
                        "Placemark" -> { dalamPlacemark = true; attr = JSONObject(); urlPm = null; gayaPm = null; awalPm.clear() }
                        "Style" -> { gayaKini = GayaKml(); idGaya = x.getAttributeValue(null, "id") }
                        "StyleMap" -> idPeta = x.getAttributeValue(null, "id")
                        "LineStyle", "PolyStyle", "IconStyle", "LabelStyle", "BalloonStyle" -> sub = tag
                        "Data", "SimpleData" -> dataNama = x.getAttributeValue(null, "name") ?: ""
                        "Point" -> tipe = "titik"; "LineString" -> tipe = "garis"; "Polygon" -> tipe = "poligon"
                        "innerBoundaryIs" -> dalamOuter = false
                    }
                }
                XmlPullParser.END_TAG -> {
                    when (x.name) {
                        "Placemark" -> { dalamPlacemark = false; awalPm.forEach { milik += it to (urlPm to gayaPm) } }
                        "Style" -> { val gk = gayaKini; if (gk != null) { if (dalamPlacemark) gayaPm = gk else idGaya?.let { gaya[it] = gk } }; gayaKini = null }
                        "LineStyle", "PolyStyle", "IconStyle", "LabelStyle", "BalloonStyle" -> sub = ""
                        "Pair" -> { if (kunciPair == "normal" && idPeta != null) peta[idPeta] = urlPair; kunciPair = ""; urlPair = "" }
                        "StyleMap" -> idPeta = null
                        "innerBoundaryIs" -> dalamOuter = true
                    }
                    tag = ""
                }
                XmlPullParser.TEXT -> {
                    val t = x.text.trim(); if (t.isEmpty()) continue
                    val gk = gayaKini
                    if (gk != null) {
                        when {
                            tag == "color" && sub == "LineStyle" -> gk.garis = t
                            tag == "width" && sub == "LineStyle" -> gk.lebar = t.toFloatOrNull()
                            tag == "color" && sub == "PolyStyle" -> gk.isi = t
                            tag == "fill" && sub == "PolyStyle" -> gk.adaIsi = t != "0"
                            tag == "outline" && sub == "PolyStyle" -> gk.adaTepi = t != "0"
                            tag == "color" && sub == "IconStyle" -> gk.ikon = t
                        }
                        continue
                    }
                    if (idPeta != null && !dalamPlacemark) { if (tag == "key") kunciPair = t; if (tag == "styleUrl") urlPair = t; continue }
                    if (!dalamPlacemark) continue
                    when (tag) {
                        "styleUrl" -> urlPm = t
                        "name" -> attr.put("name", t); "description" -> attr.put("description", t)
                        "value", "SimpleData" -> if (dataNama.isNotEmpty()) attr.put(dataNama, t)
                        "coordinates" -> if (dalamOuter) {
                            val g = t.split(Regex("\\s+")).mapNotNull { s -> s.split(",").let { p -> if (p.size >= 2) doubleArrayOf(p[0].toDouble(), p[1].toDouble()) else null } }.toMutableList()
                            if (tipe == "poligon" && g.size > 1 && g.first().contentEquals(g.last())) g.removeAt(g.size - 1)
                            if (g.isNotEmpty()) { val f = FiturImpor(tipe.ifEmpty { "titik" }, if (tipe == "titik") mutableListOf(g[0]) else g, JSONObject(attr.toString())); out += f; awalPm += f }
                        }
                    }
                }
            }
        }
        // terapkan gaya ke atribut tersembunyi _warna / _tepi
        for ((f, sumber) in milik) {
            var gk = sumber.second
            if (gk == null) { var u = sumber.first?.removePrefix("#"); if (u != null && peta.containsKey(u)) u = peta[u]?.removePrefix("#"); gk = u?.let { gaya[it] } }
            gk ?: continue
            val warnaGaris = gk.garis?.let { Simbologi.dariKml(it) }
            when (f.jenis) {
                "titik" -> (gk.ikon ?: gk.garis)?.let { Simbologi.dariKml(it) }?.let { f.attr.put("_warna", it.first) }
                "garis" -> warnaGaris?.let { f.attr.put("_warna", it.first) }
                else -> {
                    val isi = gk.isi?.let { Simbologi.dariKml(it) }
                    (isi ?: warnaGaris)?.let { f.attr.put("_warna", it.first) }
                    if (gk.adaTepi) warnaGaris?.let { f.attr.put("_tepi", it.first) }
                    if (isi != null) f.attr.put("_isi", if (gk.adaIsi) isi.second.toDouble() else 0.0)
                }
            }
            gk.lebar?.let { f.attr.put("_lebar", it.toDouble()) }
        }
        return out
    }

    private fun ekspor(l: Lapisan) {
        dialog().setTitle("Ekspor ${l.nama}").setItems(arrayOf("GeoJSON (WGS84)", "KML (Google Earth)")) { _, i ->
            val dir = File(cacheDir, "bagikan").apply { mkdirs() }
            val daftar = objek[l.id].orEmpty()
            val f: File
            if (i == 0) {
                val fc = FeatureCollection.fromFeatures(daftar.mapNotNull { o -> fitur(o, l)?.also { it.removeProperty("_lap") } })
                f = File(dir, "${kunci(l.nama)}.geojson"); f.writeText(fc.toJson())
            } else {
                val sb = StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<kml xmlns=\"http://www.opengis.net/kml/2.2\"><Document><name>${xml(l.nama)}</name>\n")
                for (o in daftar) {
                    sb.append("<Placemark><name>${xml(judulObjek(o, l))}</name><ExtendedData>")
                    for (k in l.kolom) sb.append("<Data name=\"${xml(k.nama)}\"><value>${xml(o.attr.optString(k.k))}</value></Data>")
                    for (m in listOf("_sumber", "_akurasi", "_status", "_sat", "_hdop")) if (o.attr.has(m)) sb.append("<Data name=\"${m.drop(1)}\"><value>${xml(o.attr.optString(m))}</value></Data>")
                    sb.append("<Data name=\"dibuat_oleh\"><value>${xml(o.dibuatOleh)}</value></Data></ExtendedData>")
                    val c = o.geom.joinToString(" ") { "${it[0]},${it[1]}" }
                    sb.append(when (l.jenis) {
                        "titik" -> "<Point><coordinates>$c</coordinates></Point>"
                        "garis" -> "<LineString><coordinates>$c</coordinates></LineString>"
                        else -> "<Polygon><outerBoundaryIs><LinearRing><coordinates>$c ${o.geom[0][0]},${o.geom[0][1]}</coordinates></LinearRing></outerBoundaryIs></Polygon>"
                    }).append("</Placemark>\n")
                }
                f = File(dir, "${kunci(l.nama)}.kml"); f.writeText(sb.append("</Document></kml>").toString())
            }
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", f)
            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType(if (i == 0) "application/geo+json" else "application/vnd.google-earth.kml+xml")
                .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Bagikan ${f.name}"))
        }.show()
    }

    private fun xml(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    /* ============================================================
     * ALAT, CARI, ROOM
     * ============================================================ */

    private fun bukaAlat() {
        val item = listOf(
            "Ukur jarak & luas" to { mulaiUkur() },
            (if (merekam) "Hentikan rekam jejak" else "Rekam jejak GPS") to { if (merekam) hentikanRekam(true) else mulaiRekam() },
            "Navigasi ke koordinat" to { masukanKoordinat("Navigasi ke") { ll -> mulaiNavigasi(doubleArrayOf(ll[1], ll[0]), "Koordinat") } },
            "Cari objek / koordinat" to { bukaCari() },
            "Snapping: ${if (snapAktif) "ON" else "OFF"}" to { snapAktif = !snapAktif; toast("Snapping ${if (snapAktif) "ON" else "OFF"}") },
            "Mode terik matahari: ${if (modeTerik) "ON" else "OFF"}" to { modeTerik = !modeTerik; lapisan.forEach { gambarLapisan(it) }; toast("Mode terik ${if (modeTerik) "ON" else "OFF"}") },
            "Peta dasar online / offline" to { pilihPetaDasar() },
            "Paket peta offline" to { kelolaPaket() },
            "Muat ulang foto geotag" to { pindaiFoto(); toast("Memindai Pictures/dkpoint…") }
        )
        dialog().setTitle("Alat").setItems(item.map { it.first }.toTypedArray()) { _, i -> item[i].second() }.show()
    }

    /** "49S 712345 9212345" | "49 M 712345 9212345" | "-6.91, 107.61" -> [lat, lon] */
    private fun uraiKoordinat(s: String): DoubleArray? {
        val t = s.trim().replace(",", " , ").replace(Regex("\\s+"), " ")
        Regex("^(\\d{1,2}) ?([A-Za-z])? ([0-9.]+) ([0-9.]+)$").find(t.replace(" , ", " "))?.let { m ->
            val z = m.groupValues[1].toInt(); val h = m.groupValues[2].uppercase()
            val sel = h == "S" || (h.isNotEmpty() && h[0] in 'C'..'M')
            val e = m.groupValues[3].toDouble(); val n = m.groupValues[4].toDouble()
            if (z in 1..60 && e in 100000.0..900000.0) return Geo.dariUtm(e, n, z, sel)
        }
        val a = GeoPdf.angka(s)
        if (a.size == 2 && abs(a[0]) <= 90 && abs(a[1]) <= 180) return doubleArrayOf(a[0], a[1])
        return null
    }

    private fun masukanKoordinat(judul: String, ok: (DoubleArray) -> Unit) {
        val e = EditText(this).apply { hint = "49S 712345 9212345  atau  -6.91, 107.61" }
        dialog().setTitle(judul).setView(kolomVertikal(16).apply { addView(e) }).setPositiveButton("OK") { _, _ ->
            uraiKoordinat(e.text.toString())?.let(ok) ?: toast("Format koordinat tidak dikenali")
        }.setNegativeButton("Batal", null).show()
    }

    private fun bukaCari() {
        val e = EditText(this).apply { hint = "Nomor patok, nama, atau koordinat" }
        dialog().setTitle("Cari").setView(kolomVertikal(16).apply { addView(e) }).setPositiveButton("Cari") { _, _ ->
            val q = e.text.toString().trim(); if (q.isEmpty()) return@setPositiveButton
            uraiKoordinat(q)?.let { ll ->
                map?.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(ll[0], ll[1]), 17.0)); return@setPositiveButton
            }
            val hasil = mutableListOf<Pair<Lapisan, Objek>>()
            for (l in lapisan) for (o in objek[l.id].orEmpty()) if (o.attr.keys().asSequence().any { o.attr.optString(it).contains(q, true) }) hasil += l to o
            if (hasil.isEmpty()) { toast("Tidak ditemukan"); return@setPositiveButton }
            dialog().setTitle("${hasil.size} hasil").setItems(hasil.take(200).map { "${it.first.nama} · ${judulObjek(it.second, it.first)}" }.toTypedArray()) { _, i ->
                val (l, o) = hasil[i]; zoomKe(o.geom); infoObjek(o, l)
            }.show()
        }.setNegativeButton("Batal", null).show()
    }

    private fun pilihRoom() {
        val daftar = rooms.toList()
        dialog().setTitle("Pilih room").setItems((daftar.map { if (it == room) "$it  (aktif)" else it } + "Masukkan kode room…").toTypedArray()) { _, i ->
            if (i < daftar.size) gantiRoom(daftar[i]) else {
                val e = EditText(this).apply { hint = "Kode room"; inputType = InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS }
                dialog().setTitle("Kode room").setView(kolomVertikal(16).apply { addView(e) }).setPositiveButton("Masuk") { _, _ ->
                    if (e.text.isNotBlank()) gantiRoom(e.text.toString().trim().uppercase())
                }.show()
            }
        }.show()
    }

    private fun gantiRoom(r: String) {
        if (mode != Mode.NORMAL) keluarMode()
        room = r; if (r !in rooms) rooms += r
        simpanIdentitas(); tombolRoom.text = "Room: $r"; ingatIsian.clear()
        muatGaya()                     // lapisan & peta kerja dimuat ulang sesuai room
        gambarFoto()
    }

    /* ============================================================
     * FILE & HASIL ACTIVITY
     * ============================================================ */

    @Suppress("DEPRECATION")
    private fun pilihFile(rq: Int, mime: Array<String>) {
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, mime), rq)
    }

    private fun namaFile(uri: Uri): String {
        contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) return c.getString(0) }
        return uri.lastPathSegment ?: "file"
    }

    @Deprecated("Activity API")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == RQ_FOTO) {
            val f = fileFotoBaru
            if (resultCode == RESULT_OK && f != null && f.exists()) pendingFoto?.invoke(f.absolutePath)
            pendingFoto = null; return
        }
        val uri = data?.data ?: return
        if (resultCode != RESULT_OK) return
        when (requestCode) {
            RQ_PAKET -> tambahPaket(uri)
            RQ_IMPOR -> impor(uri)
            RQ_PETAKERJA -> tambahPetaKerja(uri)
        }
    }
}
