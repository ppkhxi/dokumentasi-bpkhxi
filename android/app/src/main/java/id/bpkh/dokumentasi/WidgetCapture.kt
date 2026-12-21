package id.bpkh.dokumentasi

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.widget.RemoteViews
import id.bpkh.dokumentasi.ptt.PttConfig
import id.bpkh.dokumentasi.ptt.PttService
import id.bpkh.dokumentasi.ptt.PttState

/**
 * Widget layar utama DKPoint: Walkie-Talkie per room, Capture Video, Capture Foto, dan portal spacedkpoint.
 *
 * Tombol PTT di widget:
 *  - Saat layanan PTT aktif: sekali ketuk mulai bicara, ketuk lagi berhenti (atau batalkan giliran).
 *  - Saat layanan belum aktif: membuka layar Walkie-Talkie di aplikasi.
 *  - Bagian status/room juga membuka layar Walkie-Talkie.
 * Status widget diperbarui otomatis oleh PttService setiap keadaan PTT berubah.
 */
class WidgetCapture : AppWidgetProvider() {

    companion object {
        const val ACTION_PTT = "id.bpkh.dokumentasi.action.WIDGET_PTT"
        const val ACTION_PINDAH = "id.bpkh.dokumentasi.action.WIDGET_PINDAH_ROOM"
        const val EXTRA_ROOM = "room"
        private const val REQ_ATUR = 105
        private const val REQ_PINDAH = 300
        private val ID_BARIS = intArrayOf(R.id.wvR1, R.id.wvR2, R.id.wvR3)
        private val ID_NAMA = intArrayOf(R.id.wvR1Nama, R.id.wvR2Nama, R.id.wvR3Nama)
        private val ID_DOT = intArrayOf(R.id.wvR1Dot, R.id.wvR2Dot, R.id.wvR3Dot)
        private val ID_STATUS = intArrayOf(R.id.wvR1Status, R.id.wvR2Status, R.id.wvR3Status)

        /** Room yang sedang disiapkan kanalnya dari widget (untuk status "Menyambung…" di barisnya). */
        @Volatile var roomPindah: String? = null

        /** Pesan singkat di widget saat pindah room (mis. galat jaringan). */
        @Volatile var pesanPindah: String? = null
        private const val REQ_VIDEO = 101
        private const val REQ_FOTO = 102
        private const val REQ_PORTAL = 103
        private const val REQ_OPEN_PTT = 104
        private const val REQ_TOGGLE_PTT = 201

        /** Perbarui semua widget di layar utama dengan keadaan PTT terbaru. */
        fun refreshAll(ctx: Context, state: PttState = PttService.state.value) {
            try {
                val mgr = AppWidgetManager.getInstance(ctx)
                val ids = mgr.getAppWidgetIds(ComponentName(ctx, WidgetCapture::class.java))
                if (ids.isEmpty()) return
                val app = ctx.applicationContext
                ids.forEach { id -> mgr.updateAppWidget(id, tampilan(app, state)) }
            } catch (_: Exception) { }
        }

        private fun bendera(): Int = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        private fun bukaPtt(ctx: Context): PendingIntent {
            val niat = Intent(ctx, MainActivity::class.java).apply {
                putExtra(MainActivity.EXTRA_AKSI, MainActivity.AKSI_PTT)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            return PendingIntent.getActivity(ctx, REQ_OPEN_PTT, niat, bendera())
        }

        private fun tampilan(ctx: Context, state: PttState): RemoteViews {
            val rv = RemoteViews(ctx.packageName, R.layout.widget_capture)

            // Room aktif (disimpan saat layanan PTT dimulai dari aplikasi).
            val room = PttConfig.room(ctx)
            rv.setTextViewText(R.id.wvRoom, if (room.isBlank()) "Belum ada room" else room)
            rv.setTextViewText(R.id.wvPttNama, if (room.isBlank()) "WALKIE-TALKIE" else "ROOM ${PttConfig.rapikanRoom(room)} · AKTIF")

            // Aksi cepat.
            rv.setOnClickPendingIntent(R.id.wvVideo, aksi(ctx, MainActivity.AKSI_VIDEO, REQ_VIDEO))
            rv.setOnClickPendingIntent(R.id.wvFoto, aksi(ctx, MainActivity.AKSI_FOTO, REQ_FOTO))
            val portal = PendingIntent.getActivity(
                ctx, REQ_PORTAL,
                Intent(Intent.ACTION_VIEW, Uri.parse("https://spacedkpoint.pages.dev"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                bendera()
            )
            rv.setOnClickPendingIntent(R.id.wvPortal, portal)

            // Status PTT.
            val buka = bukaPtt(ctx)
            rv.setOnClickPendingIntent(R.id.wvPttBuka, buka)
            rv.setOnClickPendingIntent(R.id.wvRoom, buka)

            var status = "PTT belum aktif"
            var sub = "Ketuk untuk membuka Walkie-Talkie"
            var label = "BUKA"
            var latar = R.drawable.widget_bg_talk
            var titik = R.drawable.widget_dot_gray
            var warnaTeks = Color.WHITE
            val talker = state.talker

            when {
                state.running && state.paused -> {
                    status = "PTT dijeda"
                    sub = "Buka aplikasi untuk melanjutkan"
                    label = "BUKA"
                    latar = R.drawable.widget_bg_talk_muted
                    titik = R.drawable.widget_dot_amber
                    warnaTeks = Color.parseColor("#E2EAF4")
                }
                state.meTalking -> {
                    status = "Anda sedang bicara"
                    sub = "Ketuk STOP untuk mengakhiri"
                    label = "STOP"
                    latar = R.drawable.widget_bg_talk_on
                    titik = R.drawable.widget_dot_red
                }
                state.waiting -> {
                    status = "Menunggu giliran…"
                    sub = "Menyiapkan mikrofon"
                    label = "BATAL"
                    latar = R.drawable.widget_bg_talk_wait
                    titik = R.drawable.widget_dot_amber
                    warnaTeks = Color.parseColor("#3B2503")
                }
                state.running && state.connected && talker != null -> {
                    status = "$talker sedang bicara"
                    sub = "Tunggu sampai selesai"
                    label = "TUNGGU"
                    latar = R.drawable.widget_bg_talk_muted
                    titik = R.drawable.widget_dot_amber
                    warnaTeks = Color.parseColor("#E2EAF4")
                }
                !state.running -> {
                    val pesan = state.message?.takeIf { it.isNotBlank() }
                    if (pesan != null) sub = pesan
                }
                !state.connected -> {
                    val pesan = state.message?.takeIf { it.isNotBlank() }
                    status = "Menyambung…"
                    sub = if (pesan != null && !pesan.startsWith("Menyambung")) pesan else "Menyambungkan ke kanal suara"
                    label = "BUKA"
                    latar = R.drawable.widget_bg_talk_muted
                    titik = R.drawable.widget_dot_amber
                    warnaTeks = Color.parseColor("#E2EAF4")
                }
                else -> {
                    val jumlah = state.members.size.coerceAtLeast(1)
                    status = "SIAP · $jumlah online"
                    sub = if (state.vox) "VOX aktif · bicara otomatis" else "Ketuk BICARA untuk mulai"
                    label = "BICARA"
                    latar = R.drawable.widget_bg_talk
                    titik = R.drawable.widget_dot_green
                }
            }

            rv.setImageViewResource(R.id.wvPttDot, titik)
            rv.setTextViewText(R.id.wvPttStatus, status)
            rv.setTextViewText(R.id.wvPttSub, sub)
            rv.setTextViewText(R.id.wvPtt, label)
            rv.setTextColor(R.id.wvPtt, warnaTeks)
            rv.setInt(R.id.wvPtt, "setBackgroundResource", latar)

            // Tombol bicara: kendalikan layanan yang sudah berjalan, atau buka aplikasi bila belum aktif/dijeda.
            val tombol = if (state.running && !state.paused) {
                val niat = Intent(ctx, WidgetCapture::class.java).setAction(ACTION_PTT)
                PendingIntent.getBroadcast(ctx, REQ_TOGGLE_PTT, niat, bendera())
            } else {
                buka
            }
            rv.setOnClickPendingIntent(R.id.wvPtt, tombol)
            pesanPindah?.let { rv.setTextViewText(R.id.wvPttSub, it) }

            // Room PTT lain (maks. 3): ketuk BICARA = pindah kanal lalu langsung bicara.
            val atur = PendingIntent.getActivity(ctx, REQ_ATUR,
                Intent(ctx, WidgetRoomActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK), bendera())
            rv.setOnClickPendingIntent(R.id.wvTambahRoom, atur)
            // Petak room: urutan tetap; ketuk petak = bicara di room itu (pindah kanal bila perlu).
            val aktif = PttConfig.rapikanRoom(room)
            val lain = PttConfig.roomWidget(ctx)
            rv.setTextViewText(R.id.wvTambahTeks, if (lain.isEmpty()) "Tambah room" else "Atur room")
            val jalan = state.running && !state.paused
            for (i in 0 until 3) {
                val r = lain.getOrNull(i)
                if (r == null) {
                    rv.setTextViewText(ID_NAMA[i], "Slot kosong")
                    rv.setTextViewText(ID_STATUS[i], "Ketuk untuk menambah")
                    rv.setImageViewResource(ID_DOT[i], R.drawable.widget_dot_gray)
                    rv.setInt(ID_BARIS[i], "setBackgroundResource", R.drawable.widget_bg_tile_add)
                    rv.setTextColor(ID_NAMA[i], Color.parseColor("#94A3B8"))
                    rv.setTextColor(ID_STATUS[i], Color.parseColor("#94A3B8"))
                    rv.setOnClickPendingIntent(ID_BARIS[i], atur)
                    continue
                }
                val iniAktif = r == aktif
                val disiapkan = roomPindah == r
                val bicara = iniAktif && (state.meTalking || state.waiting)
                rv.setTextViewText(ID_NAMA[i], r)
                rv.setTextViewText(ID_STATUS[i], when {
                    !jalan -> "Buka aplikasi dulu"
                    disiapkan -> "Menyambung…"
                    bicara -> "Bicara · ketuk untuk STOP"
                    iniAktif -> "Aktif · ketuk untuk bicara"
                    else -> "Ketuk untuk bicara"
                })
                rv.setImageViewResource(ID_DOT[i], when {
                    disiapkan -> R.drawable.widget_dot_amber
                    bicara -> R.drawable.widget_dot_red
                    iniAktif && jalan -> R.drawable.widget_dot_green
                    else -> R.drawable.widget_dot_gray
                })
                rv.setInt(ID_BARIS[i], "setBackgroundResource", when {
                    bicara -> R.drawable.widget_bg_tile_on
                    iniAktif -> R.drawable.widget_bg_btn_navy
                    else -> R.drawable.widget_bg_btn_soft
                })
                val gelap = bicara || iniAktif
                rv.setTextColor(ID_NAMA[i], if (gelap) Color.WHITE else Color.parseColor("#0F2A44"))
                rv.setTextColor(ID_STATUS[i], if (gelap) Color.parseColor("#D6E6F5") else Color.parseColor("#64748B"))
                val niat = when {
                    !jalan -> buka
                    iniAktif -> PendingIntent.getBroadcast(ctx, REQ_TOGGLE_PTT, Intent(ctx, WidgetCapture::class.java).setAction(ACTION_PTT), bendera())
                    else -> PendingIntent.getBroadcast(ctx, REQ_PINDAH + i,
                        Intent(ctx, WidgetCapture::class.java).setAction(ACTION_PINDAH).putExtra(EXTRA_ROOM, r), bendera())
                }
                rv.setOnClickPendingIntent(ID_BARIS[i], niat)
            }
            return rv
        }

        private fun aksi(ctx: Context, aksi: String, kode: Int): PendingIntent {
            val niat = Intent(ctx, MainActivity::class.java).apply {
                putExtra(MainActivity.EXTRA_AKSI, aksi)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            return PendingIntent.getActivity(ctx, kode, niat, bendera())
        }
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val state = PttService.state.value
        ids.forEach { id -> manager.updateAppWidget(id, tampilan(context.applicationContext, state)) }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_PTT) {
            val s = PttService.state.value
            if (s.running && !s.paused) {
                try {
                    if (s.meTalking || s.waiting) PttService.releaseTalk() else PttService.pressTalk()
                } catch (_: Exception) { }
            } else {
                // Layanan sudah berhenti sejak widget digambar: buka layar Walkie-Talkie.
                try {
                    context.startActivity(Intent(context, MainActivity::class.java).apply {
                        putExtra(MainActivity.EXTRA_AKSI, MainActivity.AKSI_PTT)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    })
                } catch (_: Exception) { }
            }
            refreshAll(context, PttService.state.value)
        }
        if (intent.action == ACTION_PINDAH) {
            val room = intent.getStringExtra(EXTRA_ROOM).orEmpty()
            if (room.isBlank()) return
            val app = context.applicationContext
            val tunda = goAsync()
            pesanPindah = "Menyiapkan kanal $room…"
            roomPindah = PttConfig.rapikanRoom(room)
            refreshAll(app)
            Thread {
                try {
                    val (relay, kode) = PttConfig.kanalRoom(app, room)
                    pesanPindah = null
                    // room aktif sebelumnya masuk ke daftar widget agar bisa kembali dengan satu ketukan
                    // Urutan daftar tidak diubah. Room asal ditambahkan di akhir bila masih ada slot.
                    val sebelum = PttConfig.rapikanRoom(PttConfig.room(app))
                    val daftar = PttConfig.roomWidget(app)
                    if (sebelum.isNotEmpty() && sebelum != "LOKAL" && sebelum !in daftar && daftar.size < 3)
                        PttConfig.simpanRoomWidget(app, daftar + sebelum)
                    if (!PttService.pindahKanal(app, room, relay, kode, bicara = true)) {
                        pesanPindah = "PTT belum aktif. Buka aplikasi dulu."
                    }
                } catch (e: Exception) {
                    pesanPindah = "Gagal pindah ke $room: ${e.message ?: "jaringan"}"
                } finally {
                    roomPindah = null
                    refreshAll(app)
                    tunda.finish()
                }
            }.start()
        }
    }
}
