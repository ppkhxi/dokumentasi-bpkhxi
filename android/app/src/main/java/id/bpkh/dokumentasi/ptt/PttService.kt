package id.bpkh.dokumentasi.ptt

import android.Manifest
import android.annotation.SuppressLint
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
    val message: String? = null      // pesan status / galat terakhir
)

/**
 * Mesin PTT satu room: foreground service yang menjaga WebSocket ke relay,
 * merekam saat tombol ditahan, dan memutar suara anggota lain (juga saat layar terkunci).
 * Diturunkan dari PttService Raka PTT, tanpa room B, VOX, dan peta.
 * Perubahan keadaan dilaporkan ke widget layar utama (WidgetCapture).
 */
class PttService : Service() {

    companion object {
        const val ACTION_CONNECT = "ptt.action.CONNECT"
        const val ACTION_DISCONNECT = "ptt.action.DISCONNECT"
        private const val CHANNEL_ID = "ptt"
        private const val NOTIF_ID = 2207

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

        /** Tombol bicara ditekan. */
        fun pressTalk() { instance?.requestTalk() }

        /** Tombol bicara dilepas. */
        fun releaseTalk() { instance?.endTalk() }
    }

    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val http = OkHttpClient.Builder()
        .pingInterval(45, TimeUnit.SECONDS) // hemat baterai
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    @Volatile private var ws: WebSocket? = null
    private var retryDelayMs = 2000L
    private var userStopped = false
    private var wakeLock: PowerManager.WakeLock? = null
    private var tones: ToneGenerator? = null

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

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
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
        if (ws == null) {
            _state.value = PttState(running = true, message = "Menyambung…")
            openSocket()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        shutdown()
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

    private fun idleStatus() = if (_state.value.connected) "Tersambung" else "Tidak ada sinyal"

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
                    beep(ToneGenerator.TONE_PROP_BEEP)
                    _state.update { it.copy(talker = name) }
                    notifyStatus("$name sedang bicara")
                }
                "idle" -> {
                    if (_state.value.talker != null) beep(ToneGenerator.TONE_PROP_ACK)
                    _state.update { it.copy(talker = null) }
                    notifyStatus(idleStatus())
                }
                "granted" -> {
                    // Tombol sudah dilepas sebelum izin datang: langsung kembalikan giliran
                    if (wantTalk) startRecording() else sendJson("end")
                    _state.update { it.copy(waiting = false) }
                }
                "busy" -> {
                    wantTalk = false
                    beep(ToneGenerator.TONE_PROP_NACK)
                    _state.update { it.copy(waiting = false, message = "${m.optString("name")} sedang bicara") }
                }
                // "usage" dan "loc" boleh diabaikan bila tidak dipakai
            }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (webSocket !== ws) return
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
        stopRecording(sendEnd = false)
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

    private fun sendJson(type: String) {
        ws?.send(JSONObject().put("t", type).toString())
    }

    private fun shutdown() {
        userStopped = true
        main.removeCallbacksAndMessages(null)
        wantTalk = false
        stopRecording(sendEnd = true)
        ws?.close(1000, null)
        ws = null
        queue.clear()
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        val prev = _state.value
        // Pesan galat (mis. kode salah) tetap ditampilkan
        _state.value = PttState(message = prev.message.takeIf { !prev.connected && it != "Menyambung…" })
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    // ---------- Bicara ----------

    private fun requestTalk() {
        val s = _state.value
        if (!s.connected) {
            beep(ToneGenerator.TONE_PROP_NACK)
            _state.update { it.copy(message = "Belum tersambung") }
            return
        }
        if (s.talker != null) {
            beep(ToneGenerator.TONE_PROP_NACK)
            _state.update { it.copy(message = "${s.talker} sedang bicara") }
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
        if (recording) stopRecording(sendEnd = true)
        else _state.update { it.copy(waiting = false) }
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
        recording = false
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

    private fun beep(tone: Int) {
        try { tones?.startTone(tone, 120) } catch (e: Exception) { }
    }
}
