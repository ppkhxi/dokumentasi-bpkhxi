package id.bpkh.dokumentasi.ptt

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException

/** Pengaturan PTT (server, kode undangan, nama) + pembuat kode keluarga baru. */
object PttConfig {
    private const val PREFS = "ptt"
    const val ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ" // sama dengan server
    const val CODE_LEN = 12

    private fun p(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun save(ctx: Context, server: String, code: String, name: String) {
        p(ctx).edit()
            .putString("server", server.trim().trimEnd('/'))
            .putString("code", normalizeCode(code))
            .putString("name", name.filter { it >= ' ' }.trim().take(24))
            .apply()
        simpanKanal(ctx, room(ctx), server, code)   // room disimpan aplikasi lebih dulu (pttRoom)
    }

    fun server(ctx: Context) = p(ctx).getString("server", "").orEmpty()
    fun code(ctx: Context) = p(ctx).getString("code", "").orEmpty()
    fun name(ctx: Context) = p(ctx).getString("name", "").orEmpty()
    fun room(ctx: Context) = p(ctx).getString("room", "").orEmpty()

    fun paused(ctx: Context) = p(ctx).getBoolean("paused", false)
    fun vox(ctx: Context) = p(ctx).getBoolean("vox", false)
    fun voxLevel(ctx: Context) = p(ctx).getInt("vox_level", 1).coerceIn(0, 2)
    fun popupLock(ctx: Context) = p(ctx).getBoolean("popup_lock", true)

    fun saveSettings(ctx: Context, paused: Boolean, vox: Boolean, voxLevel: Int, popupLock: Boolean) {
        p(ctx).edit()
            .putBoolean("paused", paused)
            .putBoolean("vox", vox)
            .putInt("vox_level", voxLevel.coerceIn(0, 2))
            .putBoolean("popup_lock", popupLock)
            .apply()
    }

    /** Simpan nama room aktif untuk ditampilkan di widget layar utama. */
    fun saveRoom(ctx: Context, room: String) {
        val bersih = room.filter { it >= ' ' }.trim().replace(Regex("\\s+"), " ").uppercase().take(60)
        p(ctx).edit().putString("room", bersih).apply()
    }

    /* ---------- Room tambahan di widget (maks. 3) & tembolok kanal per room ---------- */

    const val MAKS_ROOM_WIDGET = 3
    private const val API_KANAL = "https://dkpoint.pages.dev/api/ptt"

    fun rapikanRoom(room: String) = room.filter { it >= ' ' }.trim().replace(Regex("\\s+"), " ").uppercase().take(60)

    /** Room tambahan yang dipasang pengguna di widget (tanpa room aktif). */
    fun roomWidget(ctx: Context): List<String> {
        val a = try { org.json.JSONArray(p(ctx).getString("room_widget", "[]")) } catch (e: Exception) { org.json.JSONArray() }
        return (0 until a.length()).map { a.optString(it) }.filter { it.isNotBlank() }.distinct().take(MAKS_ROOM_WIDGET)
    }

    fun simpanRoomWidget(ctx: Context, daftar: List<String>) {
        val bersih = daftar.map { rapikanRoom(it) }.filter { it.isNotEmpty() && it != "LOKAL" }.distinct().take(MAKS_ROOM_WIDGET)
        p(ctx).edit().putString("room_widget", org.json.JSONArray(bersih).toString()).apply()
    }

    /** Room yang pernah dipakai PTT (untuk saran saat menambah room di widget). */
    fun roomDikenal(ctx: Context): List<String> =
        p(ctx).all.keys.filter { it.startsWith("kanal_") }.map { it.removePrefix("kanal_") }.sorted()

    private fun simpanKanal(ctx: Context, room: String, server: String, code: String) {
        val r = rapikanRoom(room); val c = normalizeCode(code)
        if (r.isEmpty() || r == "LOKAL" || !isCodeValid(c)) return
        p(ctx).edit().putString("kanal_$r", JSONObject().put("relay", server.trim().trimEnd('/')).put("code", c).toString()).apply()
    }

    /** (relay, kode) kanal PTT sebuah room: dari tembolok, atau diminta ke server dkpoint. Jalankan di luar thread utama. */
    @Throws(IOException::class)
    fun kanalRoom(ctx: Context, room: String): Pair<String, String> {
        val r = rapikanRoom(room)
        if (r.isEmpty() || r == "LOKAL") throw IOException("Room LOKAL tidak punya kanal PTT")
        p(ctx).getString("kanal_$r", null)?.let { s ->
            try { val j = JSONObject(s); val c = normalizeCode(j.optString("code")); if (isCodeValid(c)) return j.optString("relay") to c } catch (_: Exception) {}
        }
        val body = JSONObject().put("room", r).toString().toRequestBody("application/json".toMediaType())
        OkHttpClient().newCall(Request.Builder().url(API_KANAL).post(body).build()).execute().use { resp ->
            val j = JSONObject(resp.body?.string().orEmpty().ifEmpty { "{}" })
            if (!resp.isSuccessful || !j.optBoolean("ok")) throw IOException(j.optString("pesan", "Gagal menyiapkan kanal PTT"))
            val c = normalizeCode(j.optString("kode", j.optString("code")))
            if (!isCodeValid(c)) throw IOException("Kode kanal PTT tidak valid")
            val relay = j.optString("relay", "wss://raka-ptt-relay.onrender.com").trim().trimEnd('/')
            simpanKanal(ctx, r, relay, c)
            return relay to c
        }
    }

    fun isComplete(ctx: Context) =
        server(ctx).let { it.startsWith("wss://") || it.startsWith("ws://") } &&
            isCodeValid(code(ctx)) && name(ctx).isNotEmpty()

    fun normalizeCode(raw: String) = raw.uppercase().filter { it.isLetterOrDigit() }
    fun isCodeValid(code: String) = code.length == CODE_LEN && code.all { it in ALPHABET }
    fun prettyCode(code: String) = code.chunked(4).joinToString("-")

    /**
     * Minta kode keluarga baru ke server (POST /family). Jalankan di luar thread utama.
     * [createKey] hanya perlu bila server memakai CREATE_KEY.
     */
    @Throws(IOException::class)
    fun createFamily(server: String, createKey: String = ""): String {
        val base = server.trim().trimEnd('/')
            .replaceFirst("wss://", "https://").replaceFirst("ws://", "http://")
        val body = JSONObject().put("key", createKey).toString()
            .toRequestBody("application/json".toMediaType())
        OkHttpClient().newCall(Request.Builder().url("$base/family").post(body).build()).execute().use { r ->
            val j = JSONObject(r.body?.string().orEmpty().ifEmpty { "{}" })
            if (!r.isSuccessful) throw IOException(j.optString("error", "HTTP ${r.code}"))
            return normalizeCode(j.getString("code"))
        }
    }
}
