package id.bpkh.dokumentasi

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Base64
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import id.bpkh.dokumentasi.ptt.PttConfig
import id.bpkh.dokumentasi.ptt.PttService
import id.bpkh.dokumentasi.titik.GpsTitik
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : Activity() {

    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val kompasTitik by lazy { id.bpkh.dokumentasi.titik.KompasTitik(this) }
    private val gpsTitik by lazy {
        GpsTitik(this).also { g -> g.saatPosisi = { l -> kompasTitik.aturPosisi(l.latitude, l.longitude, l.altitude) } }
    }
    private var gpsTitikDiminta = false
    private val prefs: SharedPreferences by lazy { getSharedPreferences("dokumentasi", MODE_PRIVATE) }

    companion object {
        const val URL_APP = "https://dkpoint.pages.dev/"
        const val URL_APK = "https://dkpoint.pages.dev/dl/dkpoint.apk"
        const val URL_VERSI = "https://dkpoint.pages.dev/dl/versi.json"
        const val REQ_FILE = 1001
        const val REQ_IZIN = 1002
        const val REQ_VIDEO = 1003
        const val BATAS_VIDEO_MS = 4_000   // bawaan 4 detik
        const val BATAS_VIDEO_MIN = 2
        const val BATAS_VIDEO_MAX = 15
        const val EXTRA_AKSI = "aksi_widget"
        const val AKSI_VIDEO = "video"
        const val AKSI_FOTO = "foto"
        const val AKSI_PTT = "ptt"
        /** Dikirim menu peta native: setelah foto tersimpan, kembali ke peta native. */
        const val EXTRA_KEMBALI_PETA = "kembali_peta_native"
    }

    /** Satu klip video hasil kamera HP yang siap dibaca halaman web. */
    @Volatile private var berkasVideo: File? = null
    @Volatile private var statusVideo: String = "menunggu"   // menunggu | siap | batal
    private var aksiWidget: String? = null
    /** Batas waktu (ms) permintaan kembali ke peta native; 0 = tidak ada. */
    @Volatile private var kembaliPetaSampai = 0L
    private var halamanSiap = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Tanpa bilah judul "Dokumentasi": bilah status & navigasi menyatu dengan warna aplikasi
        try {
            window.statusBarColor = android.graphics.Color.parseColor("#F8FAFD")
            window.navigationBarColor = android.graphics.Color.parseColor("#F8FAFD")
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or
                (if (android.os.Build.VERSION.SDK_INT >= 26) android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)
        } catch (_: Exception) {}
        val p = getSharedPreferences("dokumentasi", MODE_PRIVATE)
        // Crash sebelumnya tidak lagi ditampilkan sebagai layar teks: aplikasi langsung dibuka normal,
        // catatan crash dipindah ke log (bisa dibaca lewat DokumentasiNative.logCrash()).
        val crash = p.getString("crash_terakhir", null)
        if (crash != null) {
            val log = (p.getString("crash_log", "") ?: "")
            val baru = ("[" + java.text.SimpleDateFormat("yyyy-MM-dd HH:mm", java.util.Locale.US).format(java.util.Date()) + "]\n" + crash + "\n\n" + log).take(20000)
            p.edit().remove("crash_terakhir").putString("crash_log", baru).commit()
            pulihDariCrash = true
        }
        bacaAksi(intent)
        aman { mulai() }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        // Tautan undangan dibuka saat aplikasi sudah berjalan: muat ulang halaman dengan parameter undangan.
        urlUndangan(intent)?.let { u -> if (::web.isInitialized) web.loadUrl(u) }
        bacaAksi(intent)
        jalankanAksiWidget()
    }

    private fun tampilkanError(e: Throwable) {
        tampilkanTeks("Error saat dibuka:\n\n" + e.stackTraceToString())
    }

    private fun tampilkanTeks(isi: String) {
        val tv = android.widget.TextView(this).apply {
            text = isi
            setTextIsSelectable(true)
            setPadding(32, 32, 32, 32)
        }
        setContentView(android.widget.ScrollView(this).apply { addView(tv) })
    }

    private inline fun aman(blok: () -> Unit) {
        try { blok() } catch (e: Throwable) { tampilkanError(e) }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun mulai() {

        web = WebView(this)
        setContentView(web)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            userAgentString = "${userAgentString} DokumentasiApp/1"
        }
        web.webViewClient = object : AsetWebClient(this) {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                halamanSiap = true
                jalankanAksiWidget()
                if (pulihDariCrash) { pulihDariCrash = false; kabar("Aplikasi dibuka ulang setelah tertutup mendadak") }
            }
        }
        web.addJavascriptInterface(jembatan, "DokumentasiNative")
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val butuhKamera = request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                val butuhAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                val boleh = (!butuhKamera || punyaIzin(Manifest.permission.CAMERA)) &&
                    (!butuhAudio || punyaIzin(Manifest.permission.RECORD_AUDIO))
                if (boleh) request.grant(request.resources) else request.deny()
            }

            override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback?) {
                callback?.invoke(origin, punyaIzin(Manifest.permission.ACCESS_FINE_LOCATION), false)
            }

            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    startActivityForResult(params!!.createIntent(), REQ_FILE)
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    false
                }
            }
        }

        mintaIzin()
        web.loadUrl(urlUndangan(intent) ?: URL_APP)
    }


    override fun onResume() {
        super.onResume()
        OverlayService.kirimPerintah(this, "SEMBUNYI")
        if (gpsTitikDiminta && punyaIzin(Manifest.permission.ACCESS_FINE_LOCATION)) { gpsTitik.mulai(); kompasTitik.mulai() }
        cekPembaruanWajib()
    }

    /* ---------- Pembaruan wajib: tiap aplikasi dibuka, cek versi di server ---------- */

    private val jembatan by lazy { JembatanApp() }
    private var dialogPembaruan: android.app.AlertDialog? = null
    private var cekTerakhir = 0L

    /**
     * Bila versi di server lebih baru, tampilkan peringatan yang tidak bisa ditutup sampai
     * pengguna memperbarui. Tanpa sinyal pemeriksaan dilewati, sehingga aplikasi tetap bisa
     * dipakai di lapangan.
     */
    private fun cekPembaruanWajib() {
        if (dialogPembaruan?.isShowing == true) return
        val kini = System.currentTimeMillis()
        if (kini - cekTerakhir < 60_000L) return
        cekTerakhir = kini
        Thread {
            val terpasang: Long = try { packageManager.getPackageInfo(packageName, 0).versionCode.toLong() } catch (_: Exception) { 0L }
            val j = try { JSONObject(unduhTeks(URL_VERSI)) } catch (_: Exception) { return@Thread }
            val terbaru = j.optLong("versionCode", -1L)
            if (terbaru <= terpasang) return@Thread
            val nama = j.optString("versionName", "")
            runOnUiThread { if (!isFinishing && !isDestroyed) tampilPembaruanWajib(nama) }
        }.start()
    }

    private fun tampilPembaruanWajib(versi: String) {
        if (dialogPembaruan?.isShowing == true) return
        val dp = resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()
        val isi = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL; setPadding(px(24), px(24), px(24), px(20))
        }
        isi.addView(android.widget.TextView(this).apply {
            text = "Yuk, perbarui DKPoint"; textSize = 21f; setTextColor(0xFF0F2A44.toInt())
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        })
        val keterangan = android.widget.TextView(this).apply {
            text = "Versi ${versi.ifBlank { "terbaru" }} sudah tersedia. Perbarui sekarang agar semua fitur dan perbaikan terbaru bisa dipakai, dan data tetap sinkron dengan tim."
            textSize = 15f; setTextColor(0xFF475569.toInt()); setLineSpacing(0f, 1.15f); setPadding(0, px(10), 0, px(20))
        }
        isi.addView(keterangan)
        val tombol = android.widget.Button(this).apply {
            text = "Update Sekarang"; isAllCaps = false; textSize = 16f; setTextColor(android.graphics.Color.WHITE)
            setTypeface(typeface, android.graphics.Typeface.BOLD); stateListAnimator = null
            background = android.graphics.drawable.GradientDrawable().apply { setColor(0xFF0A56D0.toInt()); cornerRadius = px(28).toFloat() }
            minHeight = px(52)
        }
        isi.addView(tombol, android.widget.LinearLayout.LayoutParams(-1, px(52)))
        val d = android.app.AlertDialog.Builder(this, android.R.style.Theme_Material_Light_Dialog_Alert)
            .setView(isi).setCancelable(false).create()
        d.setCanceledOnTouchOutside(false)
        tombol.setOnClickListener {
            keterangan.text = "Mengunduh pembaruan… Setelah selesai, tekan Pasang pada layar Android."
            tombol.text = "Mengunduh…"
            jembatan.perbaruiAplikasi(URL_APK)
            // dialog ditutup sesaat; bila pemasangan dibatalkan, akan muncul lagi saat aplikasi dibuka
            tombol.postDelayed({ if (d.isShowing) { tombol.text = "Update Sekarang" } }, 8000)
        }
        d.setOnDismissListener { dialogPembaruan = null }
        dialogPembaruan = d
        d.show()
    }

    override fun onPause() {
        super.onPause()
        gpsTitik.berhenti()
        kompasTitik.berhenti()
        OverlayService.kirimPerintah(this, "TAMPIL")
    }

    override fun onStart() {
        super.onStart()
        aman {
            // Tawarkan izin "tampil di atas aplikasi lain" sekali saja.
            if (!Settings.canDrawOverlays(this) && !prefs.getBoolean("sudah_tanya_overlay", false)) {
                prefs.edit().putBoolean("sudah_tanya_overlay", true).apply()
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
            } else if (Settings.canDrawOverlays(this) && bubbleAktif() && !OverlayService.jalan) {
                ContextCompat.startForegroundService(this, Intent(this, OverlayService::class.java))
            }
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE) {
            fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
            fileCallback = null
            return
        }
        if (requestCode == REQ_VIDEO) {
            val langsung = berkasVideo
            if (resultCode != RESULT_OK) {
                langsung?.delete()
                berkasVideo = null
                statusVideo = "batal"
                return
            }
            // EXTRA_OUTPUT: kamera menulis langsung ke cacheDir/video, jadi tidak
            // bergantung pada data.data yang bisa kosong di sebagian aplikasi kamera.
            if (langsung != null && langsung.exists() && langsung.length() > 0) {
                statusVideo = "siap"
                return
            }
            val uri = data?.data
            if (uri == null) { statusVideo = "batal"; return }
            Thread {
                try {
                    val dir = File(cacheDir, "video").apply { mkdirs() }
                    val tujuan = File(dir, "rekam_" + System.currentTimeMillis() + ".mp4")
                    contentResolver.openInputStream(uri)?.use { masuk ->
                        tujuan.outputStream().use { keluar -> masuk.copyTo(keluar) }
                    } ?: throw IllegalStateException("Tidak bisa membaca video")
                    berkasVideo = tujuan
                    statusVideo = "siap"
                } catch (e: Exception) {
                    statusVideo = "batal"
                }
            }.start()
        }
    }

    /** URL halaman dengan parameter undangan dari tautan https://dkpoint.pages.dev/?undangan=... atau dkpoint://... */
    private fun urlUndangan(i: Intent?): String? {
        val d = i?.data ?: return null
        val q = d.encodedQuery ?: return null
        if (!q.contains("undangan=") && !q.contains("room=")) return null
        return URL_APP + "?" + q
    }

    @Deprecated("Activity API")
    override fun onBackPressed() {
        if (::web.isInitialized && web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    /** true bila pembukaan ini menyusul crash; pesan singkat ditampilkan setelah halaman siap. */
    private var pulihDariCrash = false

    /** Aksi yang diminta widget layar utama (video/foto). */
    private fun bacaAksi(intent: Intent?) {
        aksiWidget = intent?.getStringExtra(EXTRA_AKSI)
        if (intent?.getBooleanExtra(EXTRA_KEMBALI_PETA, false) == true) {
            kembaliPetaSampai = System.currentTimeMillis() + 10 * 60_000L
            intent.removeExtra(EXTRA_KEMBALI_PETA)
        }
    }

    /** Jalankan aksi widget setelah halaman web selesai dimuat. */
    private fun jalankanAksiWidget() {
        val aksi = aksiWidget ?: return
        if (!halamanSiap || !::web.isInitialized) return
        aksiWidget = null
        val js = when (aksi) {
            AKSI_VIDEO -> "if(typeof rekamKameraHp==='function')rekamKameraHp()"
            AKSI_FOTO -> "if(typeof ke==='function')ke('kamera')"
            AKSI_PTT -> "if(typeof ke==='function')ke('ptt')"
            else -> return
        }
        web.postDelayed({
            try { web.evaluateJavascript(js, null) } catch (_: Exception) {}
        }, 600)
    }

    private fun bubbleAktif(): Boolean = prefs.getBoolean("bubble_aktif", true)

    private fun atur(aktif: Boolean) {
        prefs.edit().putBoolean("bubble_aktif", aktif).apply()
        if (aktif) {
            if (Settings.canDrawOverlays(this)) {
                ContextCompat.startForegroundService(this, Intent(this, OverlayService::class.java))
            } else {
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
            }
        } else {
            stopService(Intent(this, OverlayService::class.java))
        }
    }

    inner class JembatanApp {
        /** Catatan crash terakhir (untuk dikirim ke pengembang bila perlu). */
        @JavascriptInterface
        fun logCrash(): String = prefs.getString("crash_log", "") ?: ""

        /** Lapisan Titik Rencana untuk Peta Offline: {room, buffer, titik:[{pal,lat,lon,status}], jejak:[[ts,lat,lon]]}.
         *  Disimpan di prefs; PetaActivity menggambarnya untuk room yang sama dan memusatkan peta sekali. */
        @JavascriptInterface
        fun trSetLapisan(json: String) {
            if (json.length > 2_000_000) return
            prefs.edit().putString("tr_lapisan", json).putBoolean("tr_fokus", true).apply()
        }

        /** Buka menu peta native. Dipanggil dari web: DokumentasiNative.bukaPetaNative(S.room, S.nama) */
        @JavascriptInterface
        fun bukaPetaNative(room: String, petugas: String) {
            prefs.edit().putString("room_peta", room).putString("petugas_peta", petugas).apply()
            startActivity(Intent(this@MainActivity, id.bpkh.dokumentasi.peta.PetaActivity::class.java)
                .putExtra(id.bpkh.dokumentasi.peta.PetaActivity.EXTRA_ROOM, room)
                .putExtra(id.bpkh.dokumentasi.peta.PetaActivity.EXTRA_PETUGAS, petugas))
        }

        /** Berkas yang sedang disiapkan untuk lembar Bagikan bawaan Android. */
        private val antreBagikan = ArrayList<Uri>()

        /** Salinan cadangan foto ke Galeri HP (Pictures/dkpoint). */
        @JavascriptInterface
        fun simpanKeGaleri(nama: String, base64: String): Boolean {
            val ok = GaleriHp.simpan(this@MainActivity, nama, Base64.decode(base64, Base64.DEFAULT))
            // Foto diambil dari tombol Kamera di peta native: kembali ke peta setelah tersimpan.
            if (ok && System.currentTimeMillis() < kembaliPetaSampai) {
                kembaliPetaSampai = 0L
                runOnUiThread {
                    if (::web.isInitialized) web.postDelayed({
                        try {
                            startActivity(Intent(this@MainActivity, id.bpkh.dokumentasi.peta.PetaActivity::class.java)
                                .putExtra(id.bpkh.dokumentasi.peta.PetaActivity.EXTRA_ROOM, prefs.getString("room_peta", null))
                                .putExtra(id.bpkh.dokumentasi.peta.PetaActivity.EXTRA_PETUGAS, prefs.getString("petugas_peta", null)))
                        } catch (_: Exception) {}
                    }, 1500)
                }
            }
            return ok
        }

        @JavascriptInterface
        fun bagikanMulai() {
            antreBagikan.clear()
            val dir = File(cacheDir, "bagikan")
            dir.deleteRecursively()
            dir.mkdirs()
        }

        @JavascriptInterface
        fun bagikanTambah(nama: String, mime: String, base64: String): Boolean {
            return try {
                val dir = File(cacheDir, "bagikan").apply { mkdirs() }
                val aman = nama.replace(Regex("[^A-Za-z0-9._-]"), "_")
                val berkas = File(dir, aman)
                berkas.writeBytes(Base64.decode(base64, Base64.DEFAULT))
                antreBagikan.add(FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", berkas))
                true
            } catch (e: Exception) { false }
        }

        /** Buka lembar Bagikan Android (WhatsApp, Drive, Quick Share, dll.). */
        @JavascriptInterface
        fun bagikanBuka(mime: String, teks: String): Boolean {
            if (antreBagikan.isEmpty()) return false
            val uris = ArrayList(antreBagikan)
            runOnUiThread {
                val intent = if (uris.size == 1) {
                    Intent(Intent.ACTION_SEND).apply {
                        putExtra(Intent.EXTRA_STREAM, uris[0])
                    }
                } else {
                    Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                        putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                    }
                }
                intent.type = if (uris.size == 1) mime else "*/*"
                intent.putExtra(Intent.EXTRA_TEXT, teks)
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                val pilih = Intent.createChooser(intent, "Bagikan")
                pilih.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                try { startActivity(pilih) } catch (e: Exception) { }
            }
            return true
        }
        @JavascriptInterface
        fun setBubble(aktif: Boolean) {
            runOnUiThread { atur(aktif) }
        }

        @JavascriptInterface
        fun tutup() {}

        /** Buka tautan (misalnya unduhan APK) di peramban luar. */
        @JavascriptInterface
        fun bukaLink(url: String) {
            runOnUiThread {
                try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {}
            }
        }

        /**
         * Kirim teks undangan lewat WhatsApp. Tautan wa.me di dalam WebView berakhir
         * dengan whatsapp:// yang tidak dikenal WebView (ERR_UNKNOWN_URL_SCHEME),
         * jadi aplikasi WhatsApp dipanggil langsung dari sini.
         */
        @JavascriptInterface
        fun bukaWhatsApp(teks: String) {
            runOnUiThread {
                for (paket in arrayOf("com.whatsapp", "com.whatsapp.w4b")) {
                    val niat = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, teks)
                        setPackage(paket)
                    }
                    try {
                        startActivity(niat)
                        return@runOnUiThread
                    } catch (_: Exception) { }
                }
                // WhatsApp tidak terpasang: buka WhatsApp Web di peramban luar.
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/?text=" + Uri.encode(teks))))
                } catch (_: Exception) { }
            }
        }

        /**
         * Perbarui APK sekali ketuk: unduh di latar belakang, lalu buka pemasang Android.
         * Android tetap meminta satu konfirmasi "Pasang" dari pengguna; itu tidak bisa dilewati
         * untuk aplikasi di luar Play Store.
         */
        @JavascriptInterface
        fun perbaruiAplikasi(url: String) {
            kabar("Memeriksa pembaruan…")
            Thread {
                val tujuan = File(cacheDir, "apk/dkpoint.apk").apply { parentFile?.mkdirs() }
                val terpasang: Long = try {
                    packageManager.getPackageInfo(packageName, 0).versionCode.toLong()
                } catch (_: Exception) { 0L }

                // 1. Periksa versi di server lebih dulu (berkas kecil, bukan APK).
                val terbaru: Long = try {
                    JSONObject(unduhTeks(url.substringBefore('?').substringBeforeLast('/') + "/versi.json")).getLong("versionCode")
                } catch (_: Exception) { -1L }
                if (terbaru < 0) {
                    runOnUiThread { kabar("Tidak bisa memeriksa pembaruan. Periksa sinyal, lalu coba lagi.") }
                    return@Thread
                }
                if (terbaru <= terpasang) {
                    runOnUiThread { kabar("Aplikasi sudah versi terkini.") }
                    return@Thread
                }

                // 2. Pakai salinan yang sudah diunduh bila versinya sama; kalau tidak, unduh.
                //    URL diberi ?v=<versi> agar CDN tidak menyerahkan APK lama dari cache,
                //    lalu versi berkas dicek: harus versi terbaru, bukan versi perantara.
                fun versiBerkas(f: File) = (packageManager.getPackageArchiveInfo(f.path, 0)?.versionCode?.toLong() ?: -1L)
                val salinanSama = tujuan.exists() && versiBerkas(tujuan) >= terbaru
                if (!salinanSama) runOnUiThread { kabar("Mengunduh pembaruan…") }
                fun unduhApk(alamat: String): Boolean = try {
                    val conn = (URL(alamat).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 15000
                        readTimeout = 60000
                        instanceFollowRedirects = true
                        useCaches = false
                        setRequestProperty("Cache-Control", "no-cache")
                        setRequestProperty("Pragma", "no-cache")
                    }
                    try {
                        conn.inputStream.use { masuk -> tujuan.outputStream().use { masuk.copyTo(it) } }
                    } finally { conn.disconnect() }
                    true
                } catch (_: Exception) { false }
                var berkas: File? = if (salinanSama) tujuan else null
                if (berkas == null) {
                    for (cb in listOf("v=$terbaru", "v=$terbaru&t=${System.currentTimeMillis()}")) {
                        if (!unduhApk(url.substringBefore('?') + "?" + cb)) continue
                        if (versiBerkas(tujuan) >= terbaru) { berkas = tujuan; break }
                    }
                    if (berkas == null && tujuan.exists() && versiBerkas(tujuan) > terpasang) berkas = tujuan   // tetap lebih baru dari yang terpasang
                }

                runOnUiThread {
                    if (berkas == null) {
                        kabar("Unduhan gagal. Periksa sinyal, lalu coba lagi.")
                        return@runOnUiThread
                    }
                    if (!packageManager.canRequestPackageInstalls()) {
                        kabar("Izinkan DKPoint memasang aplikasi, lalu tekan Perbarui lagi.")
                        try {
                            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
                        } catch (_: Exception) {}
                        return@runOnUiThread
                    }
                    try {
                        val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", berkas)
                        startActivity(Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(uri, "application/vnd.android.package-archive")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                        })
                    } catch (_: Exception) {
                        kabar("Pemasang tidak bisa dibuka.")
                    }
                }
            }.start()
        }

        /**
         * Rekam satu klip video memakai aplikasi kamera bawaan HP (sensor & stabilizer asli,
         * tanpa encode ulang). Batas durasi dikirim sebagai petunjuk ke aplikasi kamera;
         * bawaan 4 detik, halaman web boleh meminta 2–15 detik lewat rekamVideoDetik().
         */
        @JavascriptInterface
        fun rekamVideo(): Boolean = rekamVideoDetik(BATAS_VIDEO_MS / 1000)

        @JavascriptInterface
        fun rekamVideoDetik(detik: Int): Boolean {
            val batasDetik = detik.coerceIn(BATAS_VIDEO_MIN, BATAS_VIDEO_MAX)
            berkasVideo?.delete()
            berkasVideo = null
            statusVideo = "menunggu"
            val dir = File(cacheDir, "video").apply { mkdirs() }
            val tujuan = File(dir, "rekam_" + System.currentTimeMillis() + ".mp4")
            var berhasil = false
            val selesai = java.util.concurrent.CountDownLatch(1)
            runOnUiThread {
                try {
                    val niat = Intent(android.provider.MediaStore.ACTION_VIDEO_CAPTURE).apply {
                        putExtra(android.provider.MediaStore.EXTRA_VIDEO_QUALITY, 1)
                        putExtra(android.provider.MediaStore.EXTRA_DURATION_LIMIT, batasDetik)
                        putExtra(
                            android.provider.MediaStore.EXTRA_OUTPUT,
                            FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", tujuan)
                        )
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                    }
                    startActivityForResult(niat, REQ_VIDEO)
                    berhasil = true
                } catch (e: Exception) {
                    statusVideo = "batal"
                } finally {
                    selesai.countDown()
                }
            }
            // Metode @JavascriptInterface berjalan di thread lain, jadi runOnUiThread hanya
            // menitipkan pekerjaan: tanpa menunggu di sini hasilnya selalu false walau kamera
            // sudah terbuka, dan halaman web berhenti memantau rekaman.
            try { selesai.await(3, java.util.concurrent.TimeUnit.SECONDS) } catch (_: InterruptedException) { }
            if (berhasil) berkasVideo = tujuan
            return berhasil
        }

        /** Status rekaman terakhir: menunggu | siap | batal, lengkap dengan ukuran berkas. */
        @JavascriptInterface
        fun statusRekam(): String {
            val f = berkasVideo
            return JSONObject().apply {
                put("status", statusVideo)
                put("nama", f?.name ?: "")
                put("ukuran", if (f != null && f.exists()) f.length() else 0L)
                put("mime", "video/mp4")
            }.toString()
        }

        /** Baca potongan berkas video dalam base64 (offset & panjang dalam byte). */
        @JavascriptInterface
        fun bacaRekam(offset: Int, panjang: Int): String {
            val f = berkasVideo ?: return ""
            if (!f.exists() || offset < 0 || panjang <= 0) return ""
            return try {
                java.io.RandomAccessFile(f, "r").use { raf ->
                    if (offset.toLong() >= raf.length()) return ""
                    val tersedia = minOf(panjang.toLong(), raf.length() - offset).toInt()
                    val buf = ByteArray(tersedia)
                    raf.seek(offset.toLong())
                    raf.readFully(buf)
                    Base64.encodeToString(buf, Base64.NO_WRAP)
                }
            } catch (e: Exception) { "" }
        }

        /** Hapus berkas klip sementara setelah halaman web menyalinnya ke penyimpanan aplikasi. */
        @JavascriptInterface
        fun hapusRekam() {
            berkasVideo?.delete()
            berkasVideo = null
            statusVideo = "menunggu"
        }

        /** Nama versi aplikasi yang terpasang, misalnya 3.9.39. */
        @JavascriptInterface
        fun mulaiTracking(): Boolean {
            if (!punyaIzin(Manifest.permission.ACCESS_FINE_LOCATION)) return false
            TrackingService.kirim(this@MainActivity, TrackingService.AKSI_MULAI)
            return true
        }

        /** GPS Titik Rencana: bacaan satelit tiap 1 detik selama layar titik terbuka. */
        @JavascriptInterface
        fun trGpsMulai(): Boolean {
            if (!punyaIzin(Manifest.permission.ACCESS_FINE_LOCATION)) return false
            gpsTitikDiminta = true
            val ok = java.util.concurrent.atomic.AtomicBoolean(false)
            val selesai = java.util.concurrent.CountDownLatch(1)
            runOnUiThread { ok.set(gpsTitik.mulai()); kompasTitik.mulai(); selesai.countDown() }
            try { selesai.await(1500, java.util.concurrent.TimeUnit.MILLISECONDS) } catch (_: InterruptedException) {}
            // Bila UI sibuk lebih dari 1,5 detik, GPS tetap dinyalakan; JS membaca hasilnya lewat trGpsBaca.
            return ok.get() || selesai.count > 0
        }

        @JavascriptInterface
        fun trGpsBaca(): String = gpsTitik.terakhir()

        @JavascriptInterface
        fun trGpsBerhenti() {
            gpsTitikDiminta = false
            runOnUiThread { gpsTitik.berhenti(); kompasTitik.berhenti() }
        }

        /** Kompas kamera (arah lensa belakang, utara sebenarnya) untuk penilaian arah nomor PAL. */
        @JavascriptInterface
        fun trKompasBaca(): String = kompasTitik.terakhir()

        @JavascriptInterface
        fun trKompasAda(): Boolean = kompasTitik.ada()

        @JavascriptInterface
        fun jedaTracking() { TrackingService.kirim(this@MainActivity, TrackingService.AKSI_JEDA) }

        @JavascriptInterface
        fun lanjutTracking() { TrackingService.kirim(this@MainActivity, TrackingService.AKSI_LANJUT) }

        @JavascriptInterface
        fun hentikanTracking() { TrackingService.kirim(this@MainActivity, TrackingService.AKSI_STOP) }

        @JavascriptInterface
        fun ambilTracking(dari: Int): String = TrackingService.baca(this@MainActivity, dari)

        @JavascriptInterface
        fun izinLatarBelakang(): Boolean =
            Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || punyaIzin(Manifest.permission.ACCESS_BACKGROUND_LOCATION)

        @JavascriptInterface
        fun versiAplikasi(): String = try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: ""
        } catch (_: Exception) { "" }

        /* ---------- Walkie-talkie (PTT) ---------- */
        @JavascriptInterface
        fun pttIzinMikrofon(): Boolean = punyaIzin(Manifest.permission.RECORD_AUDIO)

        @JavascriptInterface
        fun pttMintaIzinMikrofon() {
            runOnUiThread {
                requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_IZIN)
            }
        }

        /** Simpan nama room aktif agar widget menampilkan room yang benar. */
        @JavascriptInterface
        fun pttRoom(room: String) {
            try {
                PttConfig.saveRoom(this@MainActivity, room)
                WidgetCapture.refreshAll(this@MainActivity)
            } catch (_: Exception) {}
        }

        /** Sambungkan layanan PTT ke kanal room. Dipanggil saat aplikasi terlihat. */
        @JavascriptInterface
        fun pttMulai(server: String, code: String, nama: String): Boolean {
            if (!punyaIzin(Manifest.permission.RECORD_AUDIO)) {
                runOnUiThread {
                    requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_IZIN)
                }
                return false
            }
            return try {
                PttService.connect(this@MainActivity, server, code, nama)
                WidgetCapture.refreshAll(this@MainActivity)
                true
            } catch (e: Exception) { false }
        }

        @JavascriptInterface
        fun pttBerhenti() {
            try { PttService.disconnect(this@MainActivity) } catch (_: Exception) {}
        }

        @JavascriptInterface
        fun pttBicara(aktif: Boolean) {
            try {
                if (aktif) PttService.pressTalk() else PttService.releaseTalk()
            } catch (_: Exception) {}
        }

        @JavascriptInterface
        fun pttStatus(): String {
            val s = PttService.state.value
            return JSONObject().apply {
                put("running", s.running)
                put("connected", s.connected)
                put("members", JSONArray(s.members))
                put("talker", s.talker ?: JSONObject.NULL)
                put("meTalking", s.meTalking)
                put("waiting", s.waiting)
                put("message", s.message ?: JSONObject.NULL)
                put("paused", s.paused)
                put("vox", s.vox)
                put("voxLevel", s.voxLevel)
                put("popupLock", s.popupLock)
                put("room", PttConfig.room(this@MainActivity))
                put("fullscreen", popupLayarPenuhDiizinkan())
            }.toString()
        }

        /** Setelan PTT tersimpan: jeda, VOX, sensitivitas, popup layar kunci. */
        @JavascriptInterface
        fun pttSetelan(): String {
            return JSONObject().apply {
                put("paused", PttConfig.paused(this@MainActivity))
                put("vox", PttConfig.vox(this@MainActivity))
                put("voxLevel", PttConfig.voxLevel(this@MainActivity))
                put("popupLock", PttConfig.popupLock(this@MainActivity))
                put("fullscreen", popupLayarPenuhDiizinkan())
            }.toString()
        }

        /** Simpan setelan PTT dari halaman beranda. */
        @JavascriptInterface
        fun pttSetelanSimpan(json: String) {
            try {
                val j = JSONObject(json)
                PttService.saveSettings(
                    this@MainActivity,
                    j.optBoolean("paused", false),
                    j.optBoolean("vox", false),
                    j.optInt("voxLevel", 1),
                    j.optBoolean("popupLock", true)
                )
            } catch (_: Exception) { }
        }

        /** Buka pengaturan izin popup layar penuh (Android 14+) / notifikasi. */
        @JavascriptInterface
        fun pttMintaIzinPopup() {
            runOnUiThread {
                try {
                    if (Build.VERSION.SDK_INT >= 34) {
                        startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName")))
                    } else {
                        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
                    }
                } catch (_: Exception) { }
            }
        }
    }

    /** Tampilkan kabar singkat di halaman web (fungsi pesan()). */
    /** Unduh teks kecil (mis. versi.json) tanpa cache. Melempar exception bila gagal. */
    private fun unduhTeks(alamat: String): String {
        // Penanda waktu agar versi.json selalu segar dari server, bukan dari cache CDN.
        val segar = alamat + (if ('?' in alamat) "&" else "?") + "t=" + System.currentTimeMillis()
        val conn = (URL(segar).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10000
            readTimeout = 10000
            instanceFollowRedirects = true
            useCaches = false
        }
        try {
            return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally { conn.disconnect() }
    }

    private fun kabar(teks: String) {
        runOnUiThread {
            if (::web.isInitialized) web.evaluateJavascript("if(typeof pesan==='function')pesan(${JSONObject.quote(teks)})", null)
        }
    }

    private fun popupLayarPenuhDiizinkan(): Boolean {
        if (Build.VERSION.SDK_INT < 34) return true
        return try {
            getSystemService(NotificationManager::class.java)?.canUseFullScreenIntent() ?: true
        } catch (_: Exception) { true }
    }

    private fun punyaIzin(izin: String): Boolean =
        ContextCompat.checkSelfPermission(this, izin) == PackageManager.PERMISSION_GRANTED

    private fun mintaIzin() {
        val daftar = mutableListOf(Manifest.permission.CAMERA, Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) daftar.add(Manifest.permission.POST_NOTIFICATIONS)
        val belum = daftar.filter { !punyaIzin(it) }
        if (belum.isNotEmpty()) requestPermissions(belum.toTypedArray(), REQ_IZIN)
    }
}
