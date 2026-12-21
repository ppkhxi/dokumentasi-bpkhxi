/*
 * dkpoint — simbologi lapisan Peta Offline.
 *
 * Disimpan per lapisan sebagai JSON (kolom `gaya` di tabel lapisan):
 *   tipe   : "tunggal" | "kategori" | "bertingkat" | "asli"
 *   field  : kolom yang dipakai kategori / bertingkat
 *   warna  : warna tunggal (int ARGB)
 *   kat    : { "nilai": warna, ... }            (kategori)
 *   kelas  : [ { "min": a, "max": b, "warna": w }, ... ]   (bertingkat, urut naik)
 *   ramp, metode, n : pengaturan bertingkat
 *   isi    : transparansi isi poligon 0..1
 *   tepi   : warna tepi poligon (0 = sama dengan isi)
 *   lebar  : tebal garis / tepi (dp)
 *   ukuran : jari-jari titik (dp)
 *   putus  : garis putus-putus
 *
 * "asli" = warna yang dibawa file impor (gaya KML, nanti .lyrx), disimpan
 * di atribut tersembunyi _warna (garis/titik/isi) dan _tepi.
 */
package id.bpkh.dokumentasi.peta

import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.android.style.expressions.Expression
import kotlin.math.max
import kotlin.math.min

object Simbologi {
    /** 16 warna pilihan: jelas di bawah matahari dan saling berbeda. */
    val PILIHAN = intArrayOf(
        0xFF0A56D0.toInt(), 0xFF1E8E3E.toInt(), 0xFFE37400.toInt(), 0xFFD93025.toInt(),
        0xFF7B1FA2.toInt(), 0xFF00838F.toInt(), 0xFF5D4037.toInt(), 0xFFF9AB00.toInt(),
        0xFFE91E63.toInt(), 0xFF3949AB.toInt(), 0xFF7CB342.toInt(), 0xFF00ACC1.toInt(),
        0xFF8D6E63.toInt(), 0xFF546E7A.toInt(), 0xFF212121.toInt(), 0xFFFFFFFF.toInt()
    )

    /** Warna kategori berurutan (tanpa putih/hitam). */
    val KATEGORI = intArrayOf(
        0xFF1E8E3E.toInt(), 0xFFE37400.toInt(), 0xFFD93025.toInt(), 0xFF0A56D0.toInt(), 0xFF7B1FA2.toInt(),
        0xFF00838F.toInt(), 0xFFF9AB00.toInt(), 0xFFE91E63.toInt(), 0xFF5D4037.toInt(), 0xFF3949AB.toInt(),
        0xFF7CB342.toInt(), 0xFF00ACC1.toInt(), 0xFF8D6E63.toInt(), 0xFF546E7A.toInt(), 0xFFC0CA33.toInt()
    )

    /** Gradasi warna untuk bertingkat: nama -> (warna awal, warna akhir). */
    val RAMP = linkedMapOf(
        "Hijau ke Merah" to intArrayOf(0xFF1A9850.toInt(), 0xFFFEE08B.toInt(), 0xFFD73027.toInt()),
        "Kuning ke Merah" to intArrayOf(0xFFFFFFB2.toInt(), 0xFFFD8D3C.toInt(), 0xFFBD0026.toInt()),
        "Biru muda ke Biru tua" to intArrayOf(0xFFDEEBF7.toInt(), 0xFF6BAED6.toInt(), 0xFF08306B.toInt()),
        "Hijau muda ke Hijau tua" to intArrayOf(0xFFE5F5E0.toInt(), 0xFF74C476.toInt(), 0xFF00441B.toInt()),
        "Coklat ke Hijau" to intArrayOf(0xFF8C510A.toInt(), 0xFFF6E8C3.toInt(), 0xFF01665E.toInt())
    )

    const val MAKS_KATEGORI = 60
    const val ABU = 0xFF9E9E9E.toInt()

    fun tipe(g: JSONObject) = g.optString("tipe", "tunggal")

    /* ---------------- warna untuk MapLibre ---------------- */

    /** Ekspresi warna utama (titik, garis, isi poligon). */
    fun warna(g: JSONObject, cadangan: Int): Expression {
        val tunggal = g.optInt("warna", cadangan)
        val f = g.optString("field")
        return when (tipe(g)) {
            "kategori" -> {
                val kat = g.optJSONObject("kat") ?: return Expression.color(tunggal)
                if (f.isEmpty() || kat.length() == 0) return Expression.color(tunggal)
                val args = mutableListOf(Expression.toString(Expression.get(f)))
                kat.keys().forEach { k -> args += Expression.literal(k); args += Expression.color(kat.getInt(k)) }
                args += Expression.color(g.optInt("lain", ABU))
                Expression.match(*args.toTypedArray())
            }
            "bertingkat" -> {
                val kelas = g.optJSONArray("kelas") ?: return Expression.color(tunggal)
                if (f.isEmpty() || kelas.length() == 0) return Expression.color(tunggal)
                val stops = (1 until kelas.length()).map { i ->
                    val k = kelas.getJSONObject(i); Expression.stop(k.getDouble("min"), Expression.color(k.getInt("warna")))
                }
                val angka = Expression.raw(JSONArray().put("to-number").put(JSONArray().put("get").put(f)).put(kelas.getJSONObject(0).getDouble("min") - 1).toString())   // teks bukan angka -> kelas pertama
                Expression.step(angka, Expression.color(kelas.getJSONObject(0).getInt("warna")), *stops.toTypedArray())
            }
            "asli" -> Expression.switchCase(Expression.has("_warna"), Expression.toColor(Expression.get("_warna")), Expression.color(tunggal))
            else -> Expression.color(tunggal)
        }
    }

    /** Warna tepi poligon / garis tepi titik. */
    fun tepi(g: JSONObject, utama: Expression): Expression {
        val t = g.optInt("tepi", 0)
        if (tipe(g) == "asli") return Expression.switchCase(Expression.has("_tepi"), Expression.toColor(Expression.get("_tepi")), if (t != 0) Expression.color(t) else utama)
        return if (t != 0) Expression.color(t) else utama
    }

    fun isi(g: JSONObject) = g.optDouble("isi", 0.25).toFloat().coerceIn(0f, 1f)
    fun lebar(g: JSONObject, jenis: String) = g.optDouble("lebar", if (jenis == "garis") 3.5 else 2.0).toFloat()
    fun ukuran(g: JSONObject) = g.optDouble("ukuran", 7.0).toFloat()
    fun putus(g: JSONObject) = g.optBoolean("putus", false)

    /* ---------------- membuat kategori & kelas ---------------- */

    /** Nilai unik kolom (urut terbanyak dulu), maksimal MAKS_KATEGORI. */
    fun nilaiUnik(nilai: List<String>): List<Pair<String, Int>> =
        nilai.groupingBy { it }.eachCount().entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
            .take(MAKS_KATEGORI).map { it.key to it.value }

    /** Isi peta kategori; warna yang sudah dipilih pengguna dipertahankan. */
    fun buatKategori(nilai: List<String>, lama: JSONObject?): JSONObject {
        val o = JSONObject()
        nilaiUnik(nilai).forEachIndexed { i, (v, _) -> o.put(v, lama?.takeIf { it.has(v) }?.getInt(v) ?: KATEGORI[i % KATEGORI.size]) }
        return o
    }

    fun angka(s: String): Double? = s.trim().replace(',', '.').toDoubleOrNull()

    /** Kelas bertingkat. metode: "interval" (interval sama) atau "kuantil". */
    fun buatKelas(nilai: List<Double>, n: Int, metode: String, ramp: IntArray): JSONArray {
        val a = nilai.filter { !it.isNaN() && !it.isInfinite() }.sorted()
        val out = JSONArray()
        if (a.isEmpty()) return out
        val lo = a.first(); val hi = a.last()
        val batas = mutableListOf(lo)
        if (hi == lo) { batas += hi }
        else if (metode == "kuantil") {
            for (i in 1 until n) batas += a[min(a.size - 1, (a.size * i) / n)]
            batas += hi
        } else {
            for (i in 1 until n) batas += lo + (hi - lo) * i / n
            batas += hi
        }
        val unik = batas.distinct()
        val jumlah = max(1, unik.size - 1)
        for (i in 0 until jumlah) {
            val t = if (jumlah == 1) 0.0 else i.toDouble() / (jumlah - 1)
            out.put(JSONObject().put("min", unik[i]).put("max", unik.getOrElse(i + 1) { unik[i] }).put("warna", gradasi(ramp, t)))
        }
        return out
    }

    /** Warna di posisi t (0..1) sepanjang ramp beberapa titik. */
    fun gradasi(r: IntArray, t: Double): Int {
        if (r.size == 1) return r[0]
        val x = t.coerceIn(0.0, 1.0) * (r.size - 1)
        val i = min(r.size - 2, x.toInt()); val f = x - i
        fun ch(c: Int, s: Int) = (c shr s) and 0xFF
        fun mix(s: Int) = (ch(r[i], s) + (ch(r[i + 1], s) - ch(r[i], s)) * f).toInt().coerceIn(0, 255)
        return (0xFF shl 24) or (mix(16) shl 16) or (mix(8) shl 8) or mix(0)
    }

    /** Kelas yang memuat nilai v (untuk legenda/hitungan). */
    fun indeksKelas(kelas: JSONArray, v: Double): Int {
        var idx = 0
        for (i in 0 until kelas.length()) if (v >= kelas.getJSONObject(i).getDouble("min")) idx = i
        return idx
    }

    fun teksAngka(d: Double): String = if (d == Math.rint(d) && kotlin.math.abs(d) < 1e12) d.toLong().toString() else "%.2f".format(java.util.Locale.US, d)

    /* ---------------- warna KML ---------------- */

    /** KML memakai aabbggrr. Hasil "#RRGGBB" (alpha dibuang; transparansi isi dipisah). */
    fun dariKml(s: String): Pair<String, Float>? {
        val h = s.trim().removePrefix("#")
        if (h.length != 8 || !h.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) return null
        val a = h.substring(0, 2).toInt(16) / 255f
        return "#${h.substring(6, 8)}${h.substring(4, 6)}${h.substring(2, 4)}".uppercase() to a
    }

    fun hex(c: Int) = String.format("#%06X", c and 0xFFFFFF)
}
