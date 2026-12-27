package id.bpkh.dokumentasi.titik

import android.content.Context
import android.hardware.GeomagneticField
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import org.json.JSONObject
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Kompas kamera untuk penilaian arah nomor PAL (SUDESKA).
 * Arah = arah lensa kamera belakang terhadap utara sebenarnya, apa pun posisi HP (tegak atau miring).
 * Hanya menyala bersama GPS titik; dimatikan saat aplikasi di latar.
 */
class KompasTitik(ctx: Context) : SensorEventListener {
    private val sm = ctx.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val sensor: Sensor? = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
        ?: sm.getDefaultSensor(Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR)
    private val rot = FloatArray(9)
    @Volatile private var terakhir: String = ""
    @Volatile private var akurasiSensor = SensorManager.SENSOR_STATUS_UNRELIABLE
    private var sinR = 0.0
    private var cosR = 0.0
    private var adaNilai = false
    /** Deklinasi magnetik (derajat) dari posisi GPS terakhir; 0 sampai GPS ada. */
    @Volatile var deklinasi = 0f
    var aktif = false
        private set

    fun ada(): Boolean = sensor != null

    fun mulai(): Boolean {
        if (aktif) return true
        val s = sensor ?: return false
        aktif = sm.registerListener(this, s, SensorManager.SENSOR_DELAY_UI)
        return aktif
    }

    fun berhenti() {
        try { sm.unregisterListener(this) } catch (_: Exception) {}
        aktif = false
        adaNilai = false
    }

    fun terakhir(): String = terakhir

    fun aturPosisi(lat: Double, lon: Double, alt: Double) {
        try {
            deklinasi = GeomagneticField(lat.toFloat(), lon.toFloat(), alt.toFloat(), System.currentTimeMillis()).declination
        } catch (_: Exception) {}
    }

    override fun onSensorChanged(e: SensorEvent) {
        SensorManager.getRotationMatrixFromVector(rot, e.values)
        // Arah lensa kamera belakang = sumbu -Z perangkat, diubah ke koordinat dunia (x timur, y utara).
        val timur = -rot[2].toDouble()
        val utara = -rot[5].toDouble()
        val datar = sqrt(timur * timur + utara * utara)
        if (datar < 0.35) {
            // HP hampir menghadap lurus ke bawah/atas: arah lensa tidak bermakna.
            terakhir = JSONObject().put("arah", JSONObject.NULL).put("tegak", false)
                .put("akurasi", akurasiSensor).put("waktu", System.currentTimeMillis()).toString()
            return
        }
        val sudut = atan2(timur, utara)
        // Penghalus melingkar (EMA pada sin/cos) supaya angka tidak melompat.
        if (!adaNilai) { sinR = sin(sudut); cosR = cos(sudut); adaNilai = true }
        else { sinR = 0.8 * sinR + 0.2 * sin(sudut); cosR = 0.8 * cosR + 0.2 * cos(sudut) }
        var arah = Math.toDegrees(atan2(sinR, cosR)) + deklinasi
        arah = ((arah % 360) + 360) % 360
        terakhir = JSONObject().put("arah", arah).put("tegak", true)
            .put("akurasi", akurasiSensor).put("waktu", System.currentTimeMillis()).toString()
    }

    override fun onAccuracyChanged(s: Sensor?, akurasi: Int) { akurasiSensor = akurasi }
}
