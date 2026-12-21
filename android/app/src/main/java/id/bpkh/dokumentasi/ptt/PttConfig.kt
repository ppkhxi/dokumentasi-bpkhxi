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
