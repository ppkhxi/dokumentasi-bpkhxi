package id.bpkh.dokumentasi.ptt

import android.Manifest
import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import id.bpkh.dokumentasi.WidgetCapture
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/** Keadaan PTT untuk ditampilkan di layar. */
data class PttState(
    val running: Boolean = false,
    val connected: Boolean = false,
    val members: List<String> = emptyList(),
    val talker: String? = null,      // anggota lain yang sedang bicara
    val meTalking: Boolean = false,  // kita sedang ON AIR
    val waiting: Boolean = false,    // menunggu giliran dari server
    val message: String? = null,     // pesan status / galat terakhir
    val paused: Boolean = false,     // PTT dijeda sementara
    val vox: Boolean = false,        // bicara otomatis (VOX)
    val voxLevel: Int = 1,           // 0 rendah, 1 sedang, 2 tinggi
    val popupLock: Boolean = true    // popup di layar kunci
)

/**
 * Mesin PTT satu room: foreground service yang menjaga WebSocket ke relay,
 * merekam saat tombol ditahan, dan memutar suara anggota lain (juga saat layar terkunci).
 * Diturunkan dari PttService Raka PTT; tanpa room B dan peta, dengan setelan jeda,
 * VOX (bicara otomatis), dan popup jawaban di layar kunci.
 * Perubahan keadaan dilaporkan ke widget layar utama (WidgetCapture).
 */
class PttService : Service() {

    companion object {
        const val ACTION_CONNECT = "ptt.action.CONNECT"
        const val ACTION_DISCONNECT = "ptt.action.DISCONNECT"
        private const val CHANNEL_ID = "ptt"
        private const val NOTIF_ID = 2207
        private const val CHANNEL_LOK = "ptt_layar_kunci"
        private const val NOTIF_LOK = 2208
        private const val REQ_LOK = 22

        private val _state = MutableStateFlow(PttState())
        val state: StateFlow<PttState> = _state.asStateFlow()

        @Volatile private var instance: PttService? = null

        /** Simpan pengaturan lalu sambungkan. Panggil saat aplikasi terbuka (aturan Android 14). */
        fun connect(ctx: Context, server: String, code: String, name: String) {
            PttConfig.save(ctx, server, code, name)
            ContextCompat.startForegroundService(ctx, Intent(ctx, PttService::class.java).setAction(ACTION_CONNECT))
            WidgetCapture.refreshAll(ctx)
        }

        fun disconnect(ctx: Context) {
            if (instance == null) return
            ctx.startService(Intent(ctx, PttService::class.java).setAction(ACTION_DISCONNECT))
        }

        /**
         * Pindah ke kanal room lain tanpa mematikan layanan (dipakai widget multi-room).
         * bicara = true: langsung minta giliran bicara begitu tersambung.
         * Mengembalikan false bila layanan belum berjalan.
         */
        fun pindahKanal(ctx: Context, room: String, server: String, code: String, bicara: Boolean): Boolean {
            val inst = instance ?: return false
            PttConfig.saveRoom(ctx, room)
            PttConfig.save(ctx, server, code, PttConfig.name(ctx))
            inst.main.post { inst.sambungUlang(bicara) }
            WidgetCapture.refreshAll(ctx)
            return true
        }

        /** Tombol bicara ditekan. */
        fun pressTalk() { instance?.requestTalk() }

        /** Tombol bicara dilepas. */
        fun releaseTalk() { instance?.endTalk() }

        /** Tutup popup layar kunci (mis. pengguna menekan Tutup atau perangkat dibuka). */
        fun dismissLockPopup() {
            val inst = instance ?: return
            inst.main.post { inst.batalPopupLayar() }
        }

        /** Simpan setelan PTT (jeda, VOX, popup layar kunci) lalu terapkan bila layanan aktif. */
        fun saveSettings(ctx: Context, paused: Boolean, vox: Boolean, voxLevel: Int, popupLock: Boolean) {
            PttConfig.saveSettings(ctx, paused, vox, voxLevel, popupLock)
            _state.update {
                it.copy(paused = paused, vox = vox, voxLevel = voxLevel.coerceIn(0, 2), popupLock = popupLock)
            }
            val inst = instance
            if (inst != null) inst.main.post { inst.applySettings() } else WidgetCapture.refreshAll(ctx)
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val http = OkHttpClient.Builder()
        .pingInterval(45, TimeUnit.SECONDS) // hemat baterai
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    @Volatile private var ws: WebSocket? = null
    @Volatile private var bicaraSetelahSambung = false
    private var retryDelayMs = 2000L
    private var userStopped = false
    private var wakeLock: PowerManager.WakeLock? = null
    private var tones: ToneGenerator? = null

    // Setelan PTT
    @Volatile private var pausedNow = false
    @Volatile private var voxNow = false
    @Volatile private var voxLevelNow = 1
    @Volatile private var popupNow = true
    @Volatile private var popupShown = false

    // VOX (bicara otomatis)
    @Volatile private var voxRunning = false
    @Volatile private var voxTalking = false
    private var voxThread: Thread? = null

    // Rekam
    @Volatile private var wantTalk = false
    @Volatile private var recording = false
    private var recordThread: Thread? = null

    // Putar
    private val queue = LinkedBlockingQueue<ShortArray>(1600) // ±64 detik suara
    private val audioSignal = Semaphore(0)
    @Volatile private var playing = true
    @Volatile private var receiving = false
    private var playThread: Thread? = null
    private val voxRestart = Runnable {
        if (voxNow && !pausedNow && _state.value.connected && !voxTalking && !recording) startVoxMonitor()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        bacaSetelan()
        tones = try { ToneGenerator(AudioManager.STREAM_MUSIC, 70) } catch (e: Exception) { null }
        startPlayback()
        // Widget layar utama mengikuti setiap perubahan keadaan PTT.
        scope.launch { state.collect { WidgetCapture.refreshAll(applicationContext, it) } }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_DISCONNECT) { shutdown(); return START_NOT_STICKY }
        if (!goForeground()) { stopSelf(); return START_NOT_STICKY }
        if (!PttConfig.isComplete(this)) {
            _state.update { it.copy(message = "Isi alamat server, kode, dan nama dulu") }
            shutdown()
            return START_NOT_STICKY
        }
        userStopped = false
        bacaSetelan()
        if (ws == null) {
            _state.value = PttState(
                running = true, message = "Menyambung…",
                paused = pausedNow, vox = voxNow, voxLevel = voxLevelNow, popupLock = popupNow
            )
            openSocket()
        } else {
            _state.update { it.copy(paused = pausedNow, vox = voxNow, voxLevel = voxLevelNow, popupLock = popupNow) }
            applySettings()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        shutdown()
        stopVoxMonitor()
        scope.cancel()
        playing = false
        playThread?.interrupt()
        tones?.release(); tones = null
        instance = null
        WidgetCapture.refreshAll(applicationContext, _state.value)
        super.onDestroy()
    }

    // ---------- Foreground & notifikasi ----------

    private fun goForeground(): Boolean {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            _state.update { it.copy(message = "Izin mikrofon dibutuhkan") }
            return false
        }
        val type = when {
            Build.VERSION.SDK_INT >= 30 ->
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            Build.VERSION.SDK_INT >= 29 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            else -> 0
        }
        return try {
            ServiceCompat.startForeground(this, NOTIF_ID, buildNotification("Menyambung…"), type)
            true
        } catch (e: Exception) {
            // Android 14: layanan mikrofon hanya boleh dimulai saat aplikasi terlihat
            _state.update { it.copy(message = "Buka aplikasi dulu untuk menyalakan PTT") }
            false
        }
    }

    private fun buildNotification(text: String): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL_ID) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL_ID, "Walkie-talkie", NotificationManager.IMPORTANCE_LOW))
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val launch = packageManager.getLaunchIntentForPackage(packageName) ?: Intent()
        val open = PendingIntent.getActivity(this, 1, launch, flags)
        val stop = PendingIntent.getService(this, 2, Intent(this, PttService::class.java).setAction(ACTION_DISCONNECT), flags)
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Walkie-talkie")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(0, "Putuskan", stop)
            .build()
    }

    private fun notifyStatus(text: String) {
        if (!_state.value.running) return
        try { getSystemService(NotificationManager::class.java).notify(NOTIF_ID, buildNotification(text)) }
        catch (e: SecurityException) { /* izin notifikasi ditolak */ }
    }

    private fun idleStatus() = when {
        pausedNow -> "PTT dijeda"
        !_state.value.connected -> "Tidak ada sinyal"
        voxNow -> "Tersambung · VOX aktif"
        else -> "Tersambung"
    }

    /** CPU ditahan bangun hanya selama ada suara (bicara/mendengar). */
    @Synchronized
    private fun audioAwake(on: Boolean) {
        if (on) {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            val wl = wakeLock ?: pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DKPoint:ptt")
                .apply { setReferenceCounted(false) }.also { wakeLock = it }
            wl.acquire(10 * 60_000L)
        } else if (!recording && !receiving) {
            wakeLock?.let { if (it.isHeld) it.release() }
        }
    }

    // ---------- WebSocket ----------

    private fun openSocket() {
        fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
        val url = "${PttConfig.server(this)}/?code=${enc(PttConfig.code(this))}&name=${enc(PttConfig.name(this))}"
        ws?.cancel()
        ws = try {
            http.newWebSocket(Request.Builder().url(url).build(), Listener())
        } catch (e: IllegalArgumentException) {
            _state.update { it.copy(message = "Alamat server salah") }
            main.post { shutdown() }
            null
        }
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (webSocket !== ws) return
            retryDelayMs = 2000L
            _state.update { it.copy(connected = true, message = null) }
            notifyStatus(idleStatus())
            if (bicaraSetelahSambung) { bicaraSetelahSambung = false; main.postDelayed({ requestTalk() }, 400) }
            main.post { startVoxMonitor() }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (webSocket !== ws) return
            val m = try { JSONObject(text) } catch (e: Exception) { return }
            when (m.optString("t")) {
                "members" -> {
                    val arr = m.optJSONArray("names")
                    val names = (0 until (arr?.length() ?: 0)).map { arr!!.optString(it) }
                    _state.update { it.copy(members = names) }
                }
                "talk" -> {
                    val name = m.optString("name")
                    _state.update { it.copy(talker = name) }
                    if (!pausedNow) {
                        beep(ToneGenerator.TONE_PROP_BEEP)
                        notifyStatus("$name sedang bicara")
                        if (popupNow) main.post { tampilPopupLayar(name) }
                    }
                }
                "idle" -> {
                    val ada = _state.value.talker != null
                    _state.update { it.copy(talker = null) }
                    main.post { batalPopupLayar() }
                    if (!pausedNow) {
                        if (ada) beep(ToneGenerator.TONE_PROP_ACK)
                        notifyStatus(idleStatus())
                    }
                }
                "granted" -> {
                    // Tombol sudah dilepas sebelum izin datang: langsung kembalikan giliran
                    if (wantTalk && !pausedNow) {
                        startRecording()
                        _state.update { it.copy(waiting = false) }
                    } else {
                        wantTalk = false
                        voxTalking = false
                        sendJson("end")
                        _state.update { it.copy(waiting = false) }
                    }
                }
                "busy" -> {
                    wantTalk = false
                    val voxTadi = voxTalking
                    voxTalking = false
                    if (!pausedNow) beep(ToneGenerator.TONE_PROP_NACK)
                    _state.update { it.copy(waiting = false, message = "${m.optString("name")} sedang bicara") }
                    if (voxTadi) main.post { jadwalkanVox(500L) }
                }
                // "usage" dan "loc" boleh diabaikan bila tidak dipakai
            }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (webSocket !== ws || pausedNow) return
            val pcm = ImaAdpcm.decode(bytes.toByteArray()) ?: return
            if (!queue.offer(pcm)) { queue.poll(); queue.offer(pcm) }
            audioSignal.release()
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            onDropped(webSocket, code, reason)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = onDropped(webSocket, code, reason)

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
            onDropped(webSocket, -1, t.message ?: "")
    }

    private fun onDropped(socket: WebSocket, code: Int, reason: String) {
        if (socket !== ws) return
        ws = null
        wantTalk = false
        voxTalking = false
        stopVoxMonitor()
        stopRecording(sendEnd = false)
        main.post { batalPopupLayar() }
        _state.update { it.copy(connected = false, talker = null, members = emptyList(), waiting = false) }
        if (userStopped) return
        if (code in 4000..4999) {
            // Ditolak server: jangan coba lagi
            val msg = when (code) {
                4004 -> "Kode undangan tidak valid"
                4003 -> "Kode undangan sudah dicabut"
                4029 -> "Terlalu banyak percobaan, tunggu 10 menit"
                else -> "Ditolak server: $reason"
            }
            _state.update { it.copy(message = msg) }
            main.post { shutdown() }
            return
        }
        val delay = retryDelayMs
        retryDelayMs = (retryDelayMs * 2).coerceAtMost(60_000L)
        _state.update { it.copy(message = "Menyambung ulang dalam ${delay / 1000} detik…") }
        notifyStatus("Tidak ada sinyal")
        main.postDelayed({ if (!userStopped && ws == null) openSocket() }, delay)
    }

    /** Tutup kanal lama lalu buka kanal sesuai PttConfig (room baru). */
    private fun sambungUlang(bicara: Boolean) {
        if (userStopped) return
        wantTalk = false
        voxTalking = false
        stopVoxMonitor()
        batalPopupLayar()
        stopRecording(sendEnd = true)
        val lama = ws
        ws = null                       // onDropped untuk soket lama diabaikan
        lama?.close(1000, null)
        retryDelayMs = 2000L
        bicaraSetelahSambung = bicara
        queue.clear()
        _state.update { it.copy(connected = false, talker = null, members = emptyList(), waiting = false, meTalking = false, message = "Pindah ke ${PttConfig.room(this)}…") }
        notifyStatus("Pindah ke ${PttConfig.room(this)}")
        openSocket()
    }

    private fun sendJson(type: String) {
        ws?.send(JSONObject().put("t", type).toString())
    }

    private fun shutdown() {
        userStopped = true
        main.removeCallbacksAndMessages(null)
        wantTalk = false
        voxTalking = false
        stopVoxMonitor()
        batalPopupLayar()
        stopRecording(sendEnd = true)
        ws?.close(1000, null)
        ws = null
        queue.clear()
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        val prev = _state.value
        // Pesan galat (mis. kode salah) tetap ditampilkan; setelan tidak direset.
        _state.value = PttState(
            message = prev.message.takeIf { !prev.connected && it != "Menyambung…" },
            paused = pausedNow, vox = voxNow, voxLevel = voxLevelNow, popupLock = popupNow
        )
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    // ---------- Bicara ----------

    private fun requestTalk() {
        val s = _state.value
        if (pausedNow) {
            beep(ToneGenerator.TONE_PROP_NACK)
            voxTalking = false
            _state.update { it.copy(message = "PTT sedang dijeda") }
            return
        }
        if (!s.connected) {
            beep(ToneGenerator.TONE_PROP_NACK)
            voxTalking = false
            _state.update { it.copy(message = "Belum tersambung") }
            return
        }
        if (s.talker != null) {
            beep(ToneGenerator.TONE_PROP_NACK)
            val voxTadi = voxTalking
            voxTalking = false
            _state.update { it.copy(message = "${s.talker} sedang bicara") }
            if (voxTadi) main.post { jadwalkanVox(450L) }
            return
        }
        if (wantTalk) return
        wantTalk = true
        _state.update { it.copy(waiting = true, message = null) }
        sendJson("start") // rekaman dimulai saat server menjawab "granted"
    }

    private fun endTalk() {
        if (!wantTalk) return
        wantTalk = false
        val voxTadi = voxTalking
        voxTalking = false
        if (recording) {
            stopRecording(sendEnd = true)
            if (voxTadi && voxNow && !pausedNow) jadwalkanVox(380L)
        } else {
            _state.update { it.copy(waiting = false) }
            if (voxTadi) jadwalkanVox(350L)
        }
        // Dilepas sebelum "granted": jawaban "granted" nanti langsung dibalas "end"
    }

    @SuppressLint("MissingPermission")
    private fun startRecording() {
        if (recording) return
        recording = true
        audioAwake(true)
        beep(ToneGenerator.TONE_PROP_BEEP)
        _state.update { it.copy(meTalking = true) }
        notifyStatus("Anda sedang bicara")
        recordThread = Thread({
            val minBuf = AudioRecord.getMinBufferSize(ImaAdpcm.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val rec = try {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_COMMUNICATION, // peredam gema & bising bawaan HP
                    ImaAdpcm.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minBuf, ImaAdpcm.FRAME_SAMPLES * 2 * 4)
                )
            } catch (e: Exception) { null }
            if (rec == null || rec.state != AudioRecord.STATE_INITIALIZED) {
                rec?.release()
                _state.update { it.copy(message = "Mikrofon dipakai aplikasi lain") }
                main.post { wantTalk = false; stopRecording(sendEnd = true) }
                return@Thread
            }
            val enc = ImaAdpcm.Encoder()
            val frame = ShortArray(ImaAdpcm.FRAME_SAMPLES)
            val voxMode = voxTalking
            val batas = thresholdVox()
            var heningSejak = 0L
            rec.startRecording()
            try {
                while (recording) {
                    var got = 0
                    while (got < frame.size && recording) {
                        val n = rec.read(frame, got, frame.size - got)
                        if (n <= 0) break
                        got += n
                    }
                    if (got < frame.size) break
                    if (voxMode) {
                        var jumlah = 0.0
                        for (v in frame) jumlah += v.toDouble() * v.toDouble()
                        val rms = kotlin.math.sqrt(jumlah / frame.size)
                        if (rms > batas * 0.65) heningSejak = 0L
                        else if (heningSejak == 0L) heningSejak = SystemClock.elapsedRealtime()
                        else if (SystemClock.elapsedRealtime() - heningSejak > 850L) {
                            main.post {
                                if (voxTalking && recording) {
                                    wantTalk = false
                                    stopRecording(sendEnd = true)
                                }
                            }
                            break
                        }
                    }
                    ws?.send(enc.encode(frame).toByteString())
                }
            } finally {
                rec.stop()
                rec.release()
            }
        }, "ptt-record").also { it.start() }
    }

    private fun stopRecording(sendEnd: Boolean) {
        val was = recording
        val voxTadi = voxTalking
        recording = false
        voxTalking = false
        recordThread?.join(300)
        recordThread = null
        if (was) {
            if (sendEnd) sendJson("end")
            beep(ToneGenerator.TONE_PROP_ACK)
        }
        _state.update { it.copy(meTalking = false, waiting = false) }
        audioAwake(false)
        audioSignal.release() // suara yang tertampung selama bicara boleh diputar
        if (was) notifyStatus(idleStatus())
        if (voxTadi && voxNow && !pausedNow) jadwalkanVox(380L)
    }

    // ---------- Setelan & VOX (bicara otomatis) ----------

    private fun bacaSetelan() {
        pausedNow = PttConfig.paused(this)
        voxNow = PttConfig.vox(this)
        voxLevelNow = PttConfig.voxLevel(this)
        popupNow = PttConfig.popupLock(this)
    }

    /** Terapkan perubahan setelan dari halaman beranda. Dipanggil di thread utama. */
    private fun applySettings() {
        bacaSetelan()
        _state.update { it.copy(paused = pausedNow, vox = voxNow, voxLevel = voxLevelNow, popupLock = popupNow) }
        if (pausedNow) {
            main.removeCallbacks(voxRestart)
            stopVoxMonitor()
            voxTalking = false
            if (wantTalk || recording) {
                wantTalk = false
                stopRecording(sendEnd = true)
            }
            queue.clear()
            audioSignal.release()
            batalPopupLayar()
        } else if (!voxNow && voxTalking) {
            main.removeCallbacks(voxRestart)
            wantTalk = false
            voxTalking = false
            if (recording) stopRecording(sendEnd = true)
            else {
                sendJson("end")
                _state.update { it.copy(waiting = false) }
            }
            stopVoxMonitor()
        }
        if (_state.value.running) notifyStatus(idleStatus())
        if (voxNow && !pausedNow && _state.value.connected && !voxTalking && !recording) {
            startVoxMonitor()
        } else if ((!voxNow || pausedNow) && !voxTalking) {
            stopVoxMonitor()
        }
        WidgetCapture.refreshAll(applicationContext, _state.value)
    }

    private fun thresholdVox(): Double = when (voxLevelNow) {
        0 -> 2800.0   // rendah: perlu suara lebih keras
        2 -> 900.0    // tinggi: lebih peka
        else -> 1600.0
    }

    private fun startVoxMonitor() {
        if (userStopped || !_state.value.running) return
        if (!voxNow || pausedNow || !_state.value.connected) return
        if (voxThread != null || recording || voxTalking) return
        voxRunning = true
        voxThread = Thread({ voxLoop() }, "ptt-vox").also { it.start() }
    }

    private fun stopVoxMonitor() {
        voxRunning = false
        val t = voxThread ?: return
        voxThread = null
        if (t !== Thread.currentThread()) {
            t.interrupt()
            try { t.join(240) } catch (_: InterruptedException) { }
        }
    }

    private fun jadwalkanVox(delayMs: Long) {
        if (userStopped || !_state.value.running) return
        if (!voxNow || pausedNow || !_state.value.connected) return
        main.removeCallbacks(voxRestart)
        main.postDelayed(voxRestart, delayMs)
    }

    /** Memantau mikrofon saat VOX aktif; begitu ada suara, minta giliran ke server. */
    @SuppressLint("MissingPermission")
    private fun voxLoop() {
        val minBuf = AudioRecord.getMinBufferSize(ImaAdpcm.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                ImaAdpcm.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuf, ImaAdpcm.FRAME_SAMPLES * 2 * 4)
            )
        } catch (e: Exception) { null }
        if (rec == null || rec.state != AudioRecord.STATE_INITIALIZED) {
            rec?.release()
            voxRunning = false
            main.post {
                voxThread = null
                _state.update { it.copy(message = "VOX: mikrofon tidak tersedia") }
                if (voxNow && !pausedNow) jadwalkanVox(2000L)
            }
            return
        }
        val frame = ShortArray(ImaAdpcm.FRAME_SAMPLES)
        var suaraBeruntun = 0
        try {
            rec.startRecording()
            while (voxRunning && !pausedNow) {
                if (!voxNow || recording || voxTalking) break
                if (!_state.value.connected) break
                var got = 0
                while (got < frame.size && voxRunning) {
                    val n = rec.read(frame, got, frame.size - got)
                    if (n <= 0) break
                    got += n
                }
                if (got < frame.size) break
                if (_state.value.talker != null || _state.value.waiting) { suaraBeruntun = 0; continue }
                var jumlah = 0.0
                for (v in frame) jumlah += v.toDouble() * v.toDouble()
                val rms = kotlin.math.sqrt(jumlah / frame.size)
                if (rms > thresholdVox()) {
                    suaraBeruntun++
                    if (suaraBeruntun >= 2) {
                        voxRunning = false
                        main.post {
                            voxThread = null
                            if (voxNow && !pausedNow && _state.value.connected && _state.value.talker == null && !voxTalking) {
                                voxTalking = true
                                requestTalk()
                                if (!_state.value.waiting) {
                                    voxTalking = false
                                    jadwalkanVox(350L)
                                }
                            } else {
                                jadwalkanVox(220L)
                            }
                        }
                        break
                    }
                } else suaraBeruntun = 0
            }
        } catch (e: Exception) {
            // mikrofon dilepas atau layanan berhenti
        } finally {
            try { rec.stop() } catch (_: Exception) { }
            rec.release()
            voxRunning = false
        }
    }

    // ---------- Popup layar kunci ----------

    private fun pastikanChannelLok() {
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL_LOK) == null) {
                val ch = NotificationChannel(CHANNEL_LOK, "PTT layar kunci", NotificationManager.IMPORTANCE_HIGH)
                ch.setSound(null, null)
                ch.enableVibration(false)
                ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                nm.createNotificationChannel(ch)
            }
        }
    }

    /** Tampilkan popup PTT hanya bila perangkat sedang di layar kunci. */
    private fun tampilPopupLayar(nama: String) {
        if (!_state.value.running || pausedNow || !popupNow) return
        val kg = getSystemService(KeyguardManager::class.java) ?: return
        if (!kg.isKeyguardLocked) return
        val nm = getSystemService(NotificationManager::class.java) ?: return
        pastikanChannelLok()
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val niat = Intent(this, PttLockActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        val pi = PendingIntent.getActivity(this, REQ_LOK, niat, flags)
        val notif = NotificationCompat.Builder(this, CHANNEL_LOK)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("$nama sedang bicara")
            .setContentText("Ketuk untuk menjawab lewat Walkie-Talkie")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(pi)
            .setFullScreenIntent(pi, true)
            .setOngoing(false)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .build()
        val bisaLayarPenuh = Build.VERSION.SDK_INT < 34 || (try { nm.canUseFullScreenIntent() } catch (_: Exception) { false })
        val notifAktif = try { nm.areNotificationsEnabled() } catch (_: Exception) { true }
        try {
            if (notifAktif) nm.notify(NOTIF_LOK, notif)
        } catch (_: SecurityException) { }
        // Cadangan bila notifikasi/full-screen intent belum diizinkan (Android 14+).
        if ((!notifAktif || !bisaLayarPenuh) && Settings.canDrawOverlays(this)) {
            try { startActivity(niat) } catch (_: Exception) { }
        }
        popupShown = true
    }

    private fun batalPopupLayar() {
        popupShown = false
        try { getSystemService(NotificationManager::class.java)?.cancel(NOTIF_LOK) } catch (_: Exception) { }
    }

    // ---------- Putar suara masuk ----------

    private fun startPlayback() {
        playThread = Thread({
            val minBuf = AudioTrack.getMinBufferSize(ImaAdpcm.SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA) // lewat speaker, ikut volume media
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setSampleRate(ImaAdpcm.SAMPLE_RATE)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(maxOf(minBuf, ImaAdpcm.FRAME_SAMPLES * 2 * 4))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
            var idle = true
            var quietPolls = 0
            fun goIdle() {
                idle = true
                track.pause(); track.flush()
                receiving = false
                audioAwake(false)
            }
            try {
                while (playing) {
                    // Selama kita bicara, suara masuk ditampung (tidak bocor ke mikrofon)
                    if (recording) {
                        if (!idle) goIdle()
                        audioSignal.tryAcquire(300, TimeUnit.MILLISECONDS)
                        continue
                    }
                    val pcm = queue.poll()
                    if (pcm == null) {
                        audioSignal.tryAcquire(if (idle) 2000L else 200L, TimeUnit.MILLISECONDS)
                        audioSignal.drainPermits()
                        if (!idle && ++quietPolls >= 5) goIdle() // sepi ±1 detik
                        continue
                    }
                    quietPolls = 0
                    if (idle) {
                        receiving = true
                        audioAwake(true)
                        track.play()
                        Thread.sleep(120) // penyangga kecil untuk sinyal seluler
                        idle = false
                    }
                    kuatkan(pcm)
                    track.write(pcm, 0, pcm.size)
                }
            } catch (e: InterruptedException) {
                // layanan berhenti
            } finally {
                track.stop()
                track.release()
            }
        }, "ptt-play").also { it.start() }
    }

    // ---------- Penguat suara otomatis (AGC) ----------
    // Level mikrofon tiap HP pengirim berbeda-beda; suara masuk dinaikkan ke level sasaran
    // (maks. 8x), turun cepat bila keras, naik pelan bila pelan, dan dibatasi lembut agar tidak pecah.
    private var agcGain = 2.5f

    private fun kuatkan(pcm: ShortArray) {
        var jml = 0.0
        for (v in pcm) jml += v.toDouble() * v
        val rms = kotlin.math.sqrt(jml / pcm.size).toFloat()
        if (rms > 200f) { // abaikan hening/desis supaya bising tidak ikut dikuatkan
            val mau = (6500f / rms).coerceIn(1f, 8f)
            agcGain += (mau - agcGain) * (if (mau < agcGain) 0.5f else 0.12f)
        }
        val g = agcGain
        for (i in pcm.indices) {
            val y = pcm[i] * g
            val a = kotlin.math.abs(y)
            val out = if (a <= 24000f) y else kotlin.math.sign(y) * minOf(32600f, 24000f + (a - 24000f) * 0.25f)
            pcm[i] = out.toInt().toShort()
        }
    }

    private fun beep(tone: Int) {
        if (pausedNow) return
        try { tones?.startTone(tone, 120) } catch (e: Exception) { }
    }
}
