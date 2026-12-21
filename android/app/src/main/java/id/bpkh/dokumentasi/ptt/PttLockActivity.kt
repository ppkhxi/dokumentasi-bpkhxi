package id.bpkh.dokumentasi.ptt

import android.app.Activity
import android.app.KeyguardManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.WindowManager
import android.widget.TextView
import id.bpkh.dokumentasi.R

/**
 * Popup PTT di layar kunci. Hanya ditampilkan oleh PttService saat perangkat terkunci
 * dan layar mati/terkunci. Pengguna dapat langsung menahan tombol untuk menjawab.
 * Activity menutup sendiri bila perangkat dibuka (unlock), PTT dijeda/dihentikan,
 * atau tidak ada percakapan selama beberapa detik.
 */
class PttLockActivity : Activity() {

    companion object {
        private const val IDLE_TUTUP_MS = 8000L
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var vRoom: TextView
    private lateinit var vStatus: TextView
    private lateinit var vSub: TextView
    private lateinit var vTalk: TextView
    private var bisaBicara = false
    private var sedangTekan = false
    private var idleSejak = 0L
    private var selesai = false

    private val segarkan = object : Runnable {
        override fun run() {
            if (selesai) return
            perbarui()
            if (!selesai) handler.postDelayed(this, 160L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            )
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        window.statusBarColor = Color.parseColor("#061325")
        window.navigationBarColor = Color.parseColor("#061325")

        setContentView(R.layout.activity_ptt_lock)
        vRoom = findViewById(R.id.lockRoom)
        vStatus = findViewById(R.id.lockStatus)
        vSub = findViewById(R.id.lockSub)
        vTalk = findViewById(R.id.lockTalk)
        val tutup = findViewById<TextView>(R.id.lockClose)

        tutup.setOnClickListener { akhiri() }
        vTalk.setOnTouchListener { v, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    if (bisaBicara) {
                        sedangTekan = true
                        v.isPressed = true
                        try { PttService.pressTalk() } catch (_: Exception) { }
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (sedangTekan) {
                        sedangTekan = false
                        v.isPressed = false
                        try { PttService.releaseTalk() } catch (_: Exception) { }
                    }
                    true
                }
                else -> true
            }
        }
        handler.post(segarkan)
    }

    override fun onResume() {
        super.onResume()
        // Popup hanya untuk layar kunci: begitu perangkat dibuka, popup langsung ditutup.
        val kg = getSystemService(KeyguardManager::class.java)
        if (kg != null && !kg.isKeyguardLocked) akhiri()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        if (sedangTekan) {
            sedangTekan = false
            try { PttService.releaseTalk() } catch (_: Exception) { }
        }
        super.onDestroy()
    }

    private fun akhiri() {
        if (selesai) return
        selesai = true
        handler.removeCallbacksAndMessages(null)
        try { PttService.dismissLockPopup() } catch (_: Exception) { }
        finish()
    }

    private fun perbarui() {
        val s = PttService.state.value
        val kg = getSystemService(KeyguardManager::class.java)
        if (!s.running || s.paused || !s.popupLock || (kg != null && !kg.isKeyguardLocked)) {
            akhiri()
            return
        }

        vRoom.text = PttConfig.room(this).ifBlank { "ROOM" }

        var label = "BICARA"
        var latar = R.drawable.widget_bg_talk
        var warna = Color.WHITE
        var boleh = true
        var status = "Siap dijawab"
        var sub = "Tahan tombol untuk bicara"
        var aktif = false
        val talker = s.talker

        when {
            s.meTalking -> {
                status = "Anda sedang bicara"
                sub = "Lepas tombol untuk mengakhiri"
                label = "STOP"
                latar = R.drawable.widget_bg_talk_on
                aktif = true
            }
            s.waiting -> {
                status = "Menunggu giliran…"
                sub = "Menyiapkan mikrofon"
                label = "BATAL"
                latar = R.drawable.widget_bg_talk_wait
                warna = Color.parseColor("#3B2503")
                aktif = true
            }
            talker != null -> {
                status = "$talker sedang bicara"
                sub = "Tunggu selesai, lalu tahan tombol untuk menjawab"
                label = "TUNGGU"
                latar = R.drawable.widget_bg_talk_muted
                warna = Color.parseColor("#E2EAF4")
                boleh = false
                aktif = true
            }
            !s.connected -> {
                status = "Menyambung…"
                sub = s.message ?: "Menyambungkan ke kanal suara"
                label = "TUNGGU"
                latar = R.drawable.widget_bg_talk_muted
                warna = Color.parseColor("#E2EAF4")
                boleh = false
            }
        }

        if (aktif) idleSejak = 0L
        else {
            val now = System.currentTimeMillis()
            if (idleSejak == 0L) idleSejak = now
            else if (!sedangTekan && now - idleSejak > IDLE_TUTUP_MS) {
                akhiri()
                return
            }
        }

        bisaBicara = boleh
        vStatus.text = status
        vSub.text = sub
        vTalk.text = label
        vTalk.setTextColor(warna)
        vTalk.setBackgroundResource(latar)
        vTalk.alpha = if (boleh) 1f else 0.62f
        vTalk.isEnabled = boleh || aktif
    }
}
