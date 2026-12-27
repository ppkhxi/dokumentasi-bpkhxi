package id.bpkh.dokumentasi.titik

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Looper
import org.json.JSONObject

/**
 * GPS untuk layar Titik Rencana: bacaan GPS satelit tiap 1 detik, dengan tanda lokasi tiruan.
 * Hanya menyala selama layar Titik Rencana / kamera titik terbuka; dimatikan saat aplikasi di latar.
 * Penghalus dan zona dihitung di sisi web (www/js/titik-rencana-logika.js).
 */
class GpsTitik(private val ctx: Context) : LocationListener {
    private val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    @Volatile private var terakhir: String = ""
    var aktif = false
        private set
    /** Dipanggil tiap bacaan baru (dipakai kompas untuk deklinasi magnetik). */
    var saatPosisi: ((Location) -> Unit)? = null

    @SuppressLint("MissingPermission")
    fun mulai(): Boolean {
        if (aktif) return true
        return try {
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, this, Looper.getMainLooper())
            aktif = true
            true
        } catch (e: Exception) { false }
    }

    fun berhenti() {
        try { lm.removeUpdates(this) } catch (_: Exception) {}
        aktif = false
    }

    fun terakhir(): String = terakhir

    override fun onLocationChanged(loc: Location) {
        val mock = if (Build.VERSION.SDK_INT >= 31) loc.isMock else @Suppress("DEPRECATION") loc.isFromMockProvider
        terakhir = JSONObject()
            .put("lat", loc.latitude).put("lon", loc.longitude)
            .put("akurasi", if (loc.hasAccuracy()) loc.accuracy.toDouble() else 99.0)
            .put("kecepatan", if (loc.hasSpeed()) loc.speed.toDouble() else 0.0)
            .put("waktu", System.currentTimeMillis())
            .put("waktuGps", loc.time)
            .put("mock", mock)
            .toString()
        try { saatPosisi?.invoke(loc) } catch (_: Exception) {}
    }

    @Deprecated("API lama")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) { terakhir = "" }
}
