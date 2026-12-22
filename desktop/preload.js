/* Tombol "Perbarui" di pojok kanan bawah — hanya ada di versi desktop.
 *
 * Halaman space/ sendiri tidak diubah: tombol ini disuntikkan preload setelah
 * DOM siap, lalu berbicara dengan proses utama lewat IPC.
 */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dkpointDesktop', {
  versi: () => ipcRenderer.invoke('update:versi'),
  cek: () => ipcRenderer.invoke('update:cek'),
  pasang: () => ipcRenderer.invoke('update:pasang'),
  terapkanWeb: () => ipcRenderer.invoke('update:web-terapkan'),
  onWebSiap: (fn) => { ipcRenderer.on('update:web-siap', () => { try { fn(); } catch (_) {} }); },
  onProgres: (fn) => {
    const dengar = (_e, data) => { try { fn(data); } catch (_) {} };
    ipcRenderer.on('update:progres', dengar);
    return () => ipcRenderer.removeListener('update:progres', dengar);
  }
});

function pasangTombol() {
  if (document.getElementById('dkPerbarui') || !window.dkpointDesktop) return;

  const gaya = document.createElement('style');
  gaya.textContent = [
    '#dkPerbarui{position:fixed;right:18px;bottom:18px;z-index:2147483000;display:flex;align-items:center;gap:8px;',
    'padding:9px 15px;border-radius:999px;border:1px solid #DDE6F0;background:rgba(255,255,255,.95);color:#0B1F36;',
    'font:650 12.5px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;',
    'box-shadow:0 8px 24px rgba(15,42,68,.16);backdrop-filter:blur(8px);transition:border-color .15s,color .15s,background .15s}',
    '#dkPerbarui:hover{border-color:#0A84FF;color:#006FE0;background:#fff}',
    '#dkPerbarui .titik{width:8px;height:8px;border-radius:50%;background:#94A3B8;flex:0 0 auto}',
    '#dkPerbarui[data-ada="1"]{border-color:#0A84FF;color:#006FE0;background:#EAF6FE}',
    '#dkPerbarui[data-ada="1"] .titik{background:#0A84FF;box-shadow:0 0 0 3px rgba(10,132,255,.18)}',
    '#dkPerbarui[data-sibuk="1"]{cursor:progress}',
    '#dkPerbarui[data-galat="1"]{border-color:#DC2626;color:#B91C1C;background:#FEF2F2}',
    '#dkPerbarui[data-galat="1"] .titik{background:#DC2626}',
    // Di header (sebelah Muat ulang): ukuran sama dengan tombol header lain.
    '#dkPerbarui.di-header{position:static;padding:6px 11px;border-radius:10px;font-size:11.5px;box-shadow:none;backdrop-filter:none;background:#fff}'
  ].join('');
  document.head.appendChild(gaya);

  const tombol = document.createElement('button');
  tombol.id = 'dkPerbarui';
  tombol.type = 'button';
  tombol.title = 'Periksa pembaruan spacedkpoint';
  const titik = document.createElement('span');
  titik.className = 'titik';
  const label = document.createElement('span');
  label.textContent = 'Perbarui';
  tombol.append(titik, label);
  // Taruh di header, sebelah tombol Muat ulang; sebelum login (header tersembunyi) tetap di pojok kanan bawah.
  const muat = document.getElementById('btnMuat');
  const letakkan = () => {
    const app = document.getElementById('app');
    const diHeader = muat && app && !app.hidden;
    if (diHeader && tombol.parentNode !== muat.parentNode) { muat.parentNode.insertBefore(tombol, muat); tombol.classList.add('di-header'); }
    else if (!diHeader && tombol.parentNode !== document.body) { document.body.appendChild(tombol); tombol.classList.remove('di-header'); }
  };
  letakkan();
  const app = document.getElementById('app');
  if (app) new MutationObserver(letakkan).observe(app, { attributes: true, attributeFilter: ['hidden'] });

  let sibuk = false;
  let timer = null;
  let versiBaru = '';
  let sudahDitawarkan = false;
  const tulis = (teks) => { label.textContent = teks; };
  const reset = (teks, jeda) => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!sibuk) { tombol.dataset.ada = '0'; tombol.dataset.galat = '0'; tulis(teks); } }, jeda || 4000);
  };

  window.dkpointDesktop.versi().then(v => { tombol.title = 'spacedkpoint ' + v + ' — klik untuk memeriksa pembaruan'; }).catch(() => {});
  window.dkpointDesktop.onProgres(d => {
    if (!d || !d.total) { tulis('Mengunduh…'); return; }
    tulis('Mengunduh ' + Math.min(100, Math.round((d.terunduh / d.total) * 100)) + '%');
  });

  async function periksa(diam) {
    if (sibuk) return;
    sibuk = true;
    tombol.dataset.sibuk = '1';
    tombol.dataset.galat = '0';
    if (!diam) tulis('Memeriksa…');
    try {
      const h = await window.dkpointDesktop.cek();
      if (h.galat) {
        tombol.dataset.galat = '1';
        tulis('Gagal memeriksa');
        reset('Perbarui', 5000);
      } else if (h.ada) {
        tombol.dataset.ada = '1';
        versiBaru = h.versi;
        tulis('Perbarui ke ' + h.versi);
        // Saat aplikasi dibuka: langsung tawarkan pembaruan (sekali per sesi), seperti APK.
        if (diam && !sudahDitawarkan) { sudahDitawarkan = true; setTimeout(() => tombol.click(), 400); }
      } else if (h.web) {
        tandaiWeb();
      } else if (!diam) {
        tulis('Sudah versi terbaru');
        reset('Perbarui', 4000);
      }
    } catch (e) {
      tombol.dataset.galat = '1';
      tulis('Gagal memeriksa');
      reset('Perbarui', 5000);
    } finally {
      sibuk = false;
      tombol.dataset.sibuk = '0';
    }
  }

  // Tampilan baru (pembaruan kecil) sudah diunduh di latar: tawarkan muat ulang.
  let webSiap = false;
  const tandaiWeb = () => { if (tombol.dataset.ada === '1') return; webSiap = true; tombol.dataset.ada = '1'; tulis('Muat tampilan baru'); };
  window.dkpointDesktop.onWebSiap(tandaiWeb);

  tombol.addEventListener('click', async () => {
    if (sibuk) return;
    if (webSiap && !versiBaru) {
      tulis('Memuat tampilan baru…');
      try { await window.dkpointDesktop.terapkanWeb(); } catch (_) { tombol.dataset.galat = '1'; tulis('Gagal memuat'); reset('Perbarui', 5000); }
      return;
    }
    const sudahAda = tombol.dataset.ada === '1';
    if (!sudahAda) { await periksa(false); return; }
    sibuk = true;
    tombol.dataset.sibuk = '1';
    tulis('Menyiapkan…');
    try {
      const h = await window.dkpointDesktop.pasang();
      if (h && h.batal) { tulis(versiBaru ? 'Perbarui ke ' + versiBaru : 'Perbarui'); }
      else if (h && h.galat) { tombol.dataset.galat = '1'; tulis('Gagal memperbarui'); reset('Perbarui', 6000); }
      else if (h && h.mulai) { tulis('Menutup untuk memperbarui…'); }
      else if (h && h.manual) { tulis('Berkas pembaruan dibuka'); reset('Perbarui', 5000); }
    } catch (e) {
      tombol.dataset.galat = '1';
      tulis('Gagal memperbarui');
      reset('Perbarui', 6000);
    } finally {
      sibuk = false;
      tombol.dataset.sibuk = '0';
    }
  });

  // Cek diam-diam sekali setelah aplikasi siap, supaya tombol langsung menandai versi baru.
  setTimeout(() => periksa(true), 2500);
}

if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', pasangTombol);
else pasangTombol();
