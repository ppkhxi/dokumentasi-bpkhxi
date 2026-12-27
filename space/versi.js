/* Versi tampilan spacedkpoint. Naikkan setiap ada perubahan di folder space/ supaya pengguna bisa melihat
 * apakah halaman yang terbuka sudah yang terbaru. Halaman juga memeriksa berkas ini di server secara berkala
 * dan menawarkan "Muat ulang" bila versi di server lebih baru. */
window.VERSI_SPACE = { versi: '1.5.0', tanggal: '2026-12-27' };
(function () {
  'use strict';
  const V = window.VERSI_SPACE;
  const tgl = t => { try { return new Date(t + 'T00:00:00+07:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' }); } catch (_) { return t; } };
  const teks = 'v' + V.versi + ' · ' + tgl(V.tanggal);
  function pasang() {
    document.querySelectorAll('.merek-teks, .login-merek h1').forEach(el => {
      if (el.parentNode.querySelector('.versi-space')) return;
      const s = document.createElement('span');
      s.className = 'versi-space'; s.textContent = teks; s.title = 'Versi tampilan spacedkpoint ' + V.versi + ' (' + V.tanggal + ')';
      el.insertAdjacentElement('afterend', s);
    });
  }
  // Bandingkan dengan versi di server (tanpa cache); bila berbeda, tampilkan tombol muat ulang.
  async function periksa() {
    if (!/^https?:$/.test(location.protocol)) return;
    try {
      const r = await fetch('versi.js?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return;
      const m = /versi:\s*'([^']+)'/.exec(await r.text());
      if (!m || m[1] === V.versi) return;
      if (document.getElementById('versiBaru')) return;
      const b = document.createElement('button');
      b.id = 'versiBaru'; b.type = 'button'; b.className = 'versi-baru';
      b.textContent = 'Versi baru v' + m[1] + ' tersedia · Muat ulang';
      b.onclick = () => location.reload();
      document.body.appendChild(b);
    } catch (_) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pasang); else pasang();
  setTimeout(periksa, 5000);
  setInterval(() => { if (!document.hidden) periksa(); }, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) periksa(); });
})();
