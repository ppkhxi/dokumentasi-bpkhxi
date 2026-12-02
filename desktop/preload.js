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
    '#dkPerbarui{position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;align-items:center;gap:8px;',
    'padding:9px 15px;border-radius:999px;border:1px solid #2a312b;background:rgba(24,29,25,.94);color:#e8ede9;',
    'font:600 12.5px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;',
    'box-shadow:0 6px 20px rgba(0,0,0,.45);backdrop-filter:blur(6px);transition:border-color .15s,color .15s}',
    '#dkPerbarui:hover{border-color:#22c55e}',
    '#dkPerbarui .titik{width:8px;height:8px;border-radius:50%;background:#8a958c;flex:0 0 auto}',
    '#dkPerbarui[data-ada="1"]{border-color:#22c55e;color:#86efac}',
    '#dkPerbarui[data-ada="1"] .titik{background:#22c55e;box-shadow:0 0 0 3px rgba(34,197,94,.18)}',
    '#dkPerbarui[data-sibuk="1"]{cursor:progress}',
    '#dkPerbarui[data-galat="1"]{border-color:#ef4444;color:#fca5a5}',
    '#dkPerbarui[data-galat="1"] .titik{background:#ef4444}'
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
  document.body.appendChild(tombol);

  let sibuk = false;
  let timer = null;
  let versiBaru = '';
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

  tombol.addEventListener('click', async () => {
    if (sibuk) return;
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
