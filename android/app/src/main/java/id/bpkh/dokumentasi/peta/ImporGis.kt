/*
 * dkpoint — pembaca data GIS untuk Peta Offline.
 *
 *  - GeoPackage (.gpkg)  : ekspor vektor dari ArcGIS Pro / QGIS. Banyak lapisan dalam satu file.
 *  - Shapefile (.zip)    : .shp + .dbf (+ .prj, .cpg). Boleh berisi beberapa shapefile.
 *  - Tile Package (.tpkx): peta dasar raster dari ArcGIS Pro (Create Tile Package, Web Mercator),
 *                          dikonversi sekali ke .mbtiles agar bisa dibaca MapLibre offline.
 *
 * Sistem koordinat: WGS84 geografis, UTM (WGS84/DGN95), TM-3 Indonesia, dan Web Mercator.
 * Datum DGN95 dianggap sama dengan WGS84 (selisih < 1 m).
 */
package id.bpkh.dokumentasi.peta

import android.database.sqlite.SQLiteDatabase
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.Charset
import java.util.zip.ZipFile
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.ln
import kotlin.math.roundToInt
import kotlin.math.sinh

/** Satu objek hasil impor. geom = [lon, lat]; poligon tanpa titik penutup. */
class FiturImpor(val jenis: String, val geom: MutableList<DoubleArray>, val attr: JSONObject)

/** Satu lapisan hasil impor (mis. satu tabel GeoPackage atau satu shapefile). */
class LapisanImpor(val nama: String, val fitur: List<FiturImpor>)

/* ============================================================
 * PROYEKSI
 * ============================================================ */

abstract class Proyeksi {
    abstract fun keLonLat(x: Double, y: Double): DoubleArray

    object Geografis : Proyeksi() { override fun keLonLat(x: Double, y: Double) = doubleArrayOf(x, y) }

    object WebMercator : Proyeksi() {
        private const val R = 6378137.0
        override fun keLonLat(x: Double, y: Double) = doubleArrayOf(Math.toDegrees(x / R), Math.toDegrees(atan(sinh(y / R))))
    }

    /** Transverse Mercator umum (UTM, TM-3). Satuan meter. */
    class Tm(val lon0: Double, val k0: Double, val fe: Double, val fn: Double, val lat0: Double = 0.0) : Proyeksi() {
        override fun keLonLat(x: Double, y: Double): DoubleArray {
            val ll = Geo.dariTm(x, y, lon0, k0, fe, fn, lat0)
            return doubleArrayOf(ll[1], ll[0])
        }
    }

    companion object {
        /** Dari kode EPSG (cadangan bila WKT tidak ada). */
        fun dariEpsg(kode: Int): Proyeksi? = when (kode) {
            4326, 4755, 4269, 4258 -> Geografis                       // WGS84, DGN95 geografis
            3857, 900913, 102100, 102113 -> WebMercator
            in 32601..32660 -> Tm((kode - 32601) * 6 - 177.0, 0.9996, 500000.0, 0.0)
            in 32701..32760 -> Tm((kode - 32701) * 6 - 177.0, 0.9996, 500000.0, 10000000.0)
            in 23830..23845 -> Tm(94.5 + 3 * (kode - 23830), 0.9999, 200000.0, 1500000.0)   // DGN95 / Indonesia TM-3
            in 23866..23872 -> Tm((kode - 23866 + 46) * 6 - 183.0, 0.9996, 500000.0, 0.0)    // DGN95 / UTM 46N–52N
            in 23877..23884 -> Tm((kode - 23877 + 47) * 6 - 183.0, 0.9996, 500000.0, 10000000.0) // DGN95 / UTM 47S–54S
            else -> null
        }

        /** Dari teks WKT (.prj atau gpkg_spatial_ref_sys.definition). */
        fun dariWkt(wkt: String?): Proyeksi? {
            if (wkt.isNullOrBlank()) return null
            val w = wkt.replace("\\s+".toRegex(), " ")
            if (!w.contains("PROJCS", true) && !w.contains("PROJCRS", true)) return if (w.contains("GEOGCS", true) || w.contains("GEOGCRS", true)) Geografis else null
            if (Regex("Mercator_Auxiliary_Sphere|Pseudo.Mercator|Popular_Visualisation|Popular Visualisation", RegexOption.IGNORE_CASE).containsMatchIn(w)) return WebMercator
            if (!Regex("Transverse.Mercator", RegexOption.IGNORE_CASE).containsMatchIn(w)) return null
            fun par(vararg nama: String): Double? {
                for (n in nama) {
                    Regex("PARAMETER\\[\"$n\",\\s*([-+0-9.eE]+)", RegexOption.IGNORE_CASE).find(w)?.let { return it.groupValues[1].toDouble() }
                }
                return null
            }
            val lon0 = par("central_meridian", "Longitude of natural origin") ?: return null
            val k0 = par("scale_factor", "Scale factor at natural origin") ?: 1.0
            val fe = par("false_easting", "False easting") ?: 0.0
            val fn = par("false_northing", "False northing") ?: 0.0
            val lat0 = par("latitude_of_origin", "Latitude of natural origin") ?: 0.0
            // satuan linear terakhir (mis. UNIT["Meter",1.0]); kaki dikonversi
            val unit = Regex("UNIT\\[\"[^\"]*\",\\s*([0-9.eE+-]+)").findAll(w).lastOrNull()?.groupValues?.get(1)?.toDoubleOrNull() ?: 1.0
            return if (abs(unit - 1.0) < 1e-9) Tm(lon0, k0, fe, fn, lat0)
            else object : Proyeksi() {
                val t = Tm(lon0, k0, fe * unit, fn * unit, lat0)
                override fun keLonLat(x: Double, y: Double) = t.keLonLat(x * unit, y * unit)
            }
        }
    }
}

/* ============================================================
 * WKB (dipakai GeoPackage)
 * ============================================================ */

object Wkb {
    /** Baca satu geometri WKB (2D/Z/M/ZM, ISO maupun EWKB). Hasil: pasangan (jenis, titik) per bagian. */
    fun baca(buf: ByteBuffer, out: MutableList<Pair<String, MutableList<DoubleArray>>>) {
        buf.order(if (buf.get().toInt() == 0) ByteOrder.BIG_ENDIAN else ByteOrder.LITTLE_ENDIAN)
        val raw = buf.int
        var z = raw and 0x80000000.toInt() != 0
        var m = raw and 0x40000000 != 0
        var tipe = raw and 0xFFFF
        if (tipe >= 1000) { when (tipe / 1000) { 1 -> z = true; 2 -> m = true; 3 -> { z = true; m = true } }; tipe %= 1000 }
        val dim = 2 + (if (z) 1 else 0) + (if (m) 1 else 0)
        fun titik(): DoubleArray { val x = buf.double; val y = buf.double; repeat(dim - 2) { buf.double }; return doubleArrayOf(x, y) }
        fun deret(): MutableList<DoubleArray> { val n = buf.int; return MutableList(n) { titik() } }
        when (tipe) {
            1 -> { val p = titik(); if (!p[0].isNaN()) out += "titik" to mutableListOf(p) }
            2 -> out += "garis" to deret()
            3 -> { val nCincin = buf.int; for (r in 0 until nCincin) { val c = deret(); if (r == 0) out += "poligon" to buangPenutup(c) } }
            4, 5, 6, 7 -> { val n = buf.int; repeat(n) { baca(buf, out) } }
            else -> throw IllegalArgumentException("Tipe geometri WKB $tipe belum didukung")
        }
    }

    fun buangPenutup(c: MutableList<DoubleArray>): MutableList<DoubleArray> {
        if (c.size > 1 && c.first()[0] == c.last()[0] && c.first()[1] == c.last()[1]) c.removeAt(c.size - 1)
        return c
    }

    /** Blob geometri GeoPackage: header "GP" + envelope, lalu WKB. */
    fun bacaGpkg(blob: ByteArray): List<Pair<String, MutableList<DoubleArray>>> {
        if (blob.size < 8 || blob[0] != 'G'.code.toByte() || blob[1] != 'P'.code.toByte()) return emptyList()
        val flags = blob[3].toInt()
        if (flags and 0x10 != 0) return emptyList()                 // geometri kosong
        val env = intArrayOf(0, 32, 48, 48, 64, 0, 0, 0)[(flags shr 1) and 7]
        val out = mutableListOf<Pair<String, MutableList<DoubleArray>>>()
        baca(ByteBuffer.wrap(blob, 8 + env, blob.size - 8 - env).slice(), out)
        return out
    }
}

/* ============================================================
 * GEOPACKAGE
 * ============================================================ */

object Gpkg {
    fun baca(file: File): List<LapisanImpor> {
        val hasil = mutableListOf<LapisanImpor>()
        SQLiteDatabase.openDatabase(file.absolutePath, null, SQLiteDatabase.OPEN_READONLY).use { db ->
            data class Kol(val tabel: String, val kolom: String, val srs: Int, val nama: String)
            val daftar = mutableListOf<Kol>()
            db.rawQuery("SELECT g.table_name, g.column_name, g.srs_id, COALESCE(c.identifier, g.table_name) FROM gpkg_geometry_columns g LEFT JOIN gpkg_contents c ON c.table_name = g.table_name", null).use { c ->
                while (c.moveToNext()) daftar += Kol(c.getString(0), c.getString(1), c.getInt(2), c.getString(3))
            }
            for (k in daftar) {
                val proy = proyeksiSrs(db, k.srs) ?: throw IllegalArgumentException("Sistem koordinat lapisan ${k.nama} (srs ${k.srs}) belum didukung. Ekspor ulang ke WGS84 atau UTM.")
                val fitur = mutableListOf<FiturImpor>()
                db.rawQuery("SELECT * FROM \"${k.tabel.replace("\"", "\"\"")}\"", null).use { c ->
                    val iGeom = c.getColumnIndex(k.kolom)
                    while (c.moveToNext()) {
                        val blob = c.getBlob(iGeom) ?: continue
                        val attr = JSONObject()
                        for (i in 0 until c.columnCount) {
                            if (i == iGeom || c.getType(i) == android.database.Cursor.FIELD_TYPE_BLOB) continue
                            attr.put(c.getColumnName(i), c.getString(i) ?: "")
                        }
                        val bagian = try { Wkb.bacaGpkg(blob) } catch (e: Exception) { emptyList() }
                        for ((jenis, pts) in bagian) {
                            val ll = pts.mapTo(mutableListOf()) { proy.keLonLat(it[0], it[1]) }
                            if (ll.isNotEmpty()) fitur += FiturImpor(jenis, ll, if (bagian.size > 1) JSONObject(attr.toString()) else attr)
                        }
                    }
                }
                hasil += LapisanImpor(k.nama, fitur)
            }
        }
        return hasil
    }

    private fun proyeksiSrs(db: SQLiteDatabase, srs: Int): Proyeksi? {
        if (srs == 4326) return Proyeksi.Geografis
        db.rawQuery("SELECT organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys WHERE srs_id=?", arrayOf("$srs")).use { c ->
            if (!c.moveToFirst()) return Proyeksi.dariEpsg(srs)
            return Proyeksi.dariWkt(c.getString(2)) ?: Proyeksi.dariEpsg(c.getInt(1)) ?: Proyeksi.dariEpsg(srs)
        }
    }
}

/* ============================================================
 * SHAPEFILE
 * ============================================================ */

object Shp {
    /** isi = nama berkas (huruf kecil) -> byte. Mengembalikan satu LapisanImpor per .shp. */
    fun baca(isi: Map<String, ByteArray>): List<LapisanImpor> {
        val hasil = mutableListOf<LapisanImpor>()
        for (namaShp in isi.keys.filter { it.endsWith(".shp") }.sorted()) {
            val dasar = namaShp.removeSuffix(".shp")
            val prj = isi["$dasar.prj"]?.let { String(it, Charsets.ISO_8859_1) }
            val proy = if (prj == null) Proyeksi.Geografis else Proyeksi.dariWkt(prj)
                ?: throw IllegalArgumentException("Sistem koordinat ${dasar.substringAfterLast('/')}.prj belum didukung. Ekspor ulang ke WGS84 atau UTM.")
            val cs = isi["$dasar.cpg"]?.let { String(it).trim() }
            val atribut = isi["$dasar.dbf"]?.let { bacaDbf(it, cs) } ?: emptyList()
            val fitur = mutableListOf<FiturImpor>()
            bacaShp(isi.getValue(namaShp)).forEachIndexed { i, bagian ->
                val attr = atribut.getOrNull(i) ?: JSONObject()
                for ((jenis, pts) in bagian) fitur += FiturImpor(jenis, pts.mapTo(mutableListOf()) { proy.keLonLat(it[0], it[1]) }, if (bagian.size > 1) JSONObject(attr.toString()) else attr)
            }
            hasil += LapisanImpor(dasar.substringAfterLast('/'), fitur)
        }
        return hasil
    }

    /** Satu entri per record (urutan sama dengan .dbf). */
    fun bacaShp(b: ByteArray): List<List<Pair<String, MutableList<DoubleArray>>>> {
        val out = mutableListOf<List<Pair<String, MutableList<DoubleArray>>>>()
        var pos = 100
        while (pos + 8 <= b.size) {
            val panjang = ByteBuffer.wrap(b, pos + 4, 4).order(ByteOrder.BIG_ENDIAN).int * 2
            val r = ByteBuffer.wrap(b, pos + 8, panjang).order(ByteOrder.LITTLE_ENDIAN)
            pos += 8 + panjang
            val bagian = mutableListOf<Pair<String, MutableList<DoubleArray>>>()
            val tipe = r.int
            when (tipe) {
                0 -> {}
                1, 11, 21 -> bagian += "titik" to mutableListOf(doubleArrayOf(r.double, r.double))
                8, 18, 28 -> { r.position(r.position() + 32); val n = r.int; repeat(n) { bagian += "titik" to mutableListOf(doubleArrayOf(r.double, r.double)) } }
                3, 13, 23, 5, 15, 25 -> {
                    r.position(r.position() + 32)
                    val nPart = r.int; val nPt = r.int
                    val awal = IntArray(nPart) { r.int }
                    val pts = Array(nPt) { doubleArrayOf(r.double, r.double) }
                    val poligon = tipe % 10 == 5
                    val cincin = (0 until nPart).map { k -> pts.copyOfRange(awal[k], if (k + 1 < nPart) awal[k + 1] else nPt).toMutableList() }
                    if (!poligon) cincin.forEach { bagian += "garis" to it }
                    else {
                        // cincin luar searah jarum jam (luas bertanda negatif); lubang diabaikan
                        val luar = cincin.filter { luasBertanda(it) < 0 }.ifEmpty { cincin }
                        luar.forEach { bagian += "poligon" to Wkb.buangPenutup(it) }
                    }
                }
                else -> {}
            }
            out += bagian
        }
        return out
    }

    private fun luasBertanda(c: List<DoubleArray>): Double {
        var a = 0.0
        for (i in c.indices) { val j = (i + 1) % c.size; a += c[i][0] * c[j][1] - c[j][0] * c[i][1] }
        return a / 2
    }

    fun bacaDbf(b: ByteArray, cpg: String?): List<JSONObject> {
        val bb = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN)
        val nRec = bb.getInt(4); val hLen = bb.getShort(8).toInt() and 0xFFFF; val rLen = bb.getShort(10).toInt() and 0xFFFF
        data class Kol(val nama: String, val len: Int)
        val kol = mutableListOf<Kol>()
        var p = 32
        while (p + 32 <= hLen && b[p] != 0x0D.toByte()) {
            val n = String(b, p, 11, Charsets.ISO_8859_1).substringBefore('\u0000').trim()
            kol += Kol(n, b[p + 16].toInt() and 0xFF); p += 32
        }
        val cs: Charset = when {
            cpg != null && cpg.contains("UTF", true) -> Charsets.UTF_8
            cpg != null -> try { Charset.forName(if (cpg.all { it.isDigit() }) "windows-$cpg" else cpg) } catch (_: Exception) { Charsets.ISO_8859_1 }
            else -> Charsets.UTF_8
        }
        val out = mutableListOf<JSONObject>()
        for (i in 0 until nRec) {
            var q = hLen + i * rLen
            if (q + rLen > b.size) break
            q += 1                                                    // penanda hapus
            val o = JSONObject()
            for (k in kol) { o.put(k.nama, String(b, q, k.len, cs).trim()); q += k.len }
            out += o
        }
        return out
    }
}

/* ============================================================
 * TILE PACKAGE ArcGIS (.tpkx, compact cache V2) -> MBTiles
 * ============================================================ */

object Tpkx {
    /**
     * Konversi .tpkx ke .mbtiles. Hanya skema tile Web Mercator (WKID 3857/102100),
     * yaitu bawaan "Create Tile Package" ArcGIS Pro untuk peta dasar.
     */
    fun keMbtiles(tpkx: File, tujuan: File, kabar: (String) -> Unit) {
        ZipFile(tpkx).use { zip ->
            val entri = zip.entries().toList()
            val root = entri.firstOrNull { it.name.endsWith("root.json", true) } ?: throw IllegalArgumentException("root.json tidak ada; bukan Tile Package (.tpkx) ArcGIS")
            val j = JSONObject(zip.getInputStream(root).bufferedReader().readText())
            val ti = j.optJSONObject("tileInfo") ?: j
            val sr = ti.optJSONObject("spatialReference")
            val wkid = sr?.optInt("latestWkid", sr.optInt("wkid")) ?: 0
            if (wkid != 3857 && wkid != 102100 && wkid != 102113) throw IllegalArgumentException("Tile Package memakai WKID $wkid. Buat ulang dengan skema WGS84 Web Mercator (Auxiliary Sphere).")
            val format = ti.optString("format", "PNG").lowercase()
            // level ArcGIS -> zoom Web Mercator dari resolusi
            val lods = ti.optJSONArray("lods")
            val zoomLevel = HashMap<Int, Int>()
            if (lods != null) for (i in 0 until lods.length()) {
                val l = lods.getJSONObject(i)
                zoomLevel[l.getInt("level")] = (ln(156543.03392804097 / l.getDouble("resolution")) / ln(2.0)).roundToInt()
            }
            val bundle = entri.filter { it.name.endsWith(".bundle", true) }
            if (bundle.isEmpty()) throw IllegalArgumentException("Tidak ada tile (.bundle) di dalam paket")
            tujuan.delete()
            val db = SQLiteDatabase.openOrCreateDatabase(tujuan, null)
            try {
                db.execSQL("CREATE TABLE metadata (name TEXT, value TEXT)")
                db.execSQL("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)")
                var zMin = 99; var zMax = 0; var jumlah = 0L
                val tmp = File(tujuan.parentFile, "tmp-bundle")
                val pola = Regex("L(\\d+)/R([0-9a-fA-F]+)C([0-9a-fA-F]+)\\.bundle$")
                db.beginTransaction()
                for ((nb, e) in bundle.withIndex()) {
                    val m = pola.find(e.name) ?: continue
                    val lv = m.groupValues[1].toInt()
                    val z = zoomLevel[lv] ?: lv
                    val r0 = m.groupValues[2].toInt(16); val c0 = m.groupValues[3].toInt(16)
                    zip.getInputStream(e).use { i -> tmp.outputStream().use { o -> i.copyTo(o) } }
                    RandomAccessFile(tmp, "r").use { raf ->
                        val idx = ByteArray(128 * 128 * 8); raf.seek(64); raf.readFully(idx)
                        val ib = ByteBuffer.wrap(idx).order(ByteOrder.LITTLE_ENDIAN)
                        for (k in 0 until 128 * 128) {
                            val v = ib.getLong(k * 8)
                            val off = v and 0xFFFFFFFFFFL; val size = (v ushr 40).toInt()
                            if (size <= 0) continue
                            val data = ByteArray(size); raf.seek(off); raf.readFully(data)
                            val row = r0 + k / 128; val col = c0 + k % 128
                            val st = db.compileStatement("INSERT INTO tiles VALUES (?,?,?,?)")
                            st.bindLong(1, z.toLong()); st.bindLong(2, col.toLong()); st.bindLong(3, ((1L shl z) - 1 - row)); st.bindBlob(4, data)
                            st.executeInsert(); st.close()
                            jumlah++; if (z < zMin) zMin = z; if (z > zMax) zMax = z
                        }
                    }
                    kabar("Mengonversi tile ${nb + 1}/${bundle.size} · $jumlah tile")
                }
                tmp.delete()
                db.execSQL("CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row)")
                val fmt = if (format.contains("jp")) "jpg" else "png"
                for ((k, v) in listOf("name" to tpkx.nameWithoutExtension, "type" to "baselayer", "format" to fmt,
                        "minzoom" to "$zMin", "maxzoom" to "$zMax")) db.execSQL("INSERT INTO metadata VALUES (?,?)", arrayOf(k, v))
                db.setTransactionSuccessful()
            } finally { db.endTransaction(); db.close() }
        }
    }
}
