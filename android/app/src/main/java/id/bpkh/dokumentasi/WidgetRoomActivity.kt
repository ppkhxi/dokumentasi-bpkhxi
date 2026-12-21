package id.bpkh.dokumentasi

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import id.bpkh.dokumentasi.ptt.PttConfig

/**
 * Atur room PTT tambahan di widget (maks. 3). Room aktif aplikasi tetap tampil di panel utama widget;
 * room di sini bisa langsung dipakai bicara dari widget tanpa pindah room di aplikasi.
 */
class WidgetRoomActivity : Activity() {
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun latar(w: Int, r: Int, garis: Int = 0) = GradientDrawable().apply {
        setColor(w); cornerRadius = dp(r).toFloat(); if (garis > 0) setStroke(dp(garis), 0xFFD7E6F5.toInt())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val isi = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(18), dp(20), dp(18)) }
        isi.addView(TextView(this).apply { text = "Room PTT di widget"; textSize = 18f; setTextColor(0xFF0F2A44.toInt()); setTypeface(typeface, Typeface.BOLD) })
        isi.addView(TextView(this).apply {
            text = "Tambahkan sampai 3 room lain. Dari widget, tekan BICARA di samping nama room untuk langsung bicara di room itu. " +
                "Room aktif sekarang: ${PttConfig.room(this@WidgetRoomActivity).ifBlank { "-" }}."
            textSize = 13f; setTextColor(0xFF64748B.toInt()); setPadding(0, dp(6), 0, dp(10))
        })
        val lama = PttConfig.roomWidget(this)
        val kolom = (0 until PttConfig.MAKS_ROOM_WIDGET).map { i ->
            EditText(this).apply {
                hint = "Nama room ${i + 1}"; setText(lama.getOrNull(i) ?: ""); setSingleLine()
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
                background = latar(0xFFF5F8FC.toInt(), 10, 1); setPadding(dp(12), dp(10), dp(12), dp(10))
            }.also { isi.addView(it, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) }) }
        }

        val dikenal = PttConfig.roomDikenal(this)
        if (dikenal.isNotEmpty()) {
            isi.addView(TextView(this).apply { text = "Room yang pernah dipakai (ketuk untuk mengisi)"; textSize = 12f; setTextColor(0xFF64748B.toInt()); setPadding(0, dp(14), 0, dp(4)) })
            val baris = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            dikenal.forEach { r ->
                baris.addView(TextView(this).apply {
                    text = r; textSize = 13f; setTextColor(0xFF0B63B8.toInt()); setTypeface(typeface, Typeface.BOLD)
                    background = latar(0xFFEEF4FB.toInt(), 14, 1); setPadding(dp(12), dp(8), dp(12), dp(8))
                    setOnClickListener {
                        val kosong = kolom.firstOrNull { it.text.isBlank() }
                        if (kosong != null) kosong.setText(r) else Toast.makeText(this@WidgetRoomActivity, "Ketiga kolom sudah terisi", Toast.LENGTH_SHORT).show()
                    }
                }, LinearLayout.LayoutParams(-2, -2).apply { rightMargin = dp(6) })
            }
            isi.addView(HorizontalScrollView(this).apply { addView(baris) })
        }

        val tombol = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.END; setPadding(0, dp(16), 0, 0) }
        fun btn(t: String, isi: Boolean, k: () -> Unit) = Button(this).apply {
            text = t; isAllCaps = false; stateListAnimator = null
            setTextColor(if (isi) Color.WHITE else 0xFF0F2A44.toInt())
            background = latar(if (isi) 0xFF0A56D0.toInt() else Color.WHITE, 12, if (isi) 0 else 1)
            setOnClickListener { k() }
        }
        tombol.addView(btn("Batal", false) { finish() })
        tombol.addView(btn("Simpan", true) {
            val daftar = kolom.map { it.text.toString() }
            if (daftar.any { PttConfig.rapikanRoom(it) == "LOKAL" }) {
                Toast.makeText(this, "Room LOKAL tidak punya kanal PTT", Toast.LENGTH_SHORT).show(); return@btn
            }
            PttConfig.simpanRoomWidget(this, daftar)
            WidgetCapture.refreshAll(this)
            Toast.makeText(this, "Room widget disimpan", Toast.LENGTH_SHORT).show()
            finish()
        }, LinearLayout.LayoutParams(-2, -2).apply { leftMargin = dp(8) })
        isi.addView(tombol)
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.WHITE); addView(isi) })
    }
}
