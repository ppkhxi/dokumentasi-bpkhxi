/* spacedkpoint — jendela desktop (Electron).
 *
 * Berkas aplikasi dibaca dari space/ di dalam paket (resources/space) lewat
 * server lokal 127.0.0.1, jadi tidak ada aset yang diunduh ulang dari internet
 * selain pustaka pihak ketiga yang memang dari CDN (ffmpeg.wasm).
 */
'use strict';
const { app, BrowserWindow, Menu, Notification, powerSaveBlocker, shell, session, ipcMain, net, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createServer } = require('./server');

// Berkas kecil di repo publik: naikkan "versi" di sini setiap rilis desktop baru.
const URL_VERSI = 'https://raw.githubusercontent.com/ppkhxi/dokumentasi-bpkhxi/main/desktop/versi-desktop.json';

// Tampilan bawaan exe. Pembaruan tampilan (space-web) diunduh ke userData/space-web/<versi>
// dan dipakai bila lebih baru, sehingga perubahan spacedkpoint tidak perlu exe baru.
const AKAR_BAWAAN = app.isPackaged
  ? path.join(process.resourcesPath, 'space')
  : path.join(__dirname, '..', 'space');
let AKAR_WEB = AKAR_BAWAAN;
let webSiap = null;          // folder tampilan baru yang sudah diunduh tapi belum dipakai

const WARNA = '#F2F5FA';
let jendela = null;
let server = null;
let penjagaTidur = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (jendela) {
      if (jendela.isMinimized()) jendela.restore();
      jendela.focus();
    }
  });
}

app.setAppUserModelId('id.dkpoint.spacedkpoint');

/* ---------------- ukuran jendela terakhir ---------------- */
function berkasJendela() {
  return path.join(app.getPath('userData'), 'jendela.json');
}
function bacaUkuran() {
  try {
    const j = JSON.parse(fs.readFileSync(berkasJendela(), 'utf8'));
    if (j && j.lebar > 800 && j.tinggi > 500) return j;
  } catch (_) {}
  return { lebar: 1440, tinggi: 900 };
}
function simpanUkuran() {
  if (!jendela || jendela.isDestroyed()) return;
  try {
    const kotak = jendela.getNormalBounds();
    fs.writeFileSync(berkasJendela(), JSON.stringify({
      lebar: kotak.width, tinggi: kotak.height, x: kotak.x, y: kotak.y, maksimal: jendela.isMaximized()
    }));
  } catch (_) {}
}

/* ---------------- jendela ---------------- */
function buatJendela(url) {
  const u = bacaUkuran();
  jendela = new BrowserWindow({
    width: u.lebar,
    height: u.tinggi,
    x: u.x,
    y: u.y,
    minWidth: 1040,
    minHeight: 680,
    backgroundColor: WARNA,
    title: 'spacedkpoint — DKPoint',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // Render ffmpeg.wasm tetap jalan walau jendela tidak difokuskan.
      backgroundThrottling: false
    }
  });

  if (u.maksimal) jendela.maximize();
  jendela.once('ready-to-show', () => jendela.show());
  jendela.on('close', simpanUkuran);
  jendela.on('closed', () => { jendela = null; });

  jendela.webContents.setWindowOpenHandler(({ url: tujuan }) => {
    if (/^https?:\/\//i.test(tujuan)) shell.openExternal(tujuan);
    return { action: 'deny' };
  });
  jendela.webContents.on('will-navigate', (e, tujuan) => {
    if (new URL(tujuan).origin !== new URL(url).origin) {
      e.preventDefault();
      if (/^https?:\/\//i.test(tujuan)) shell.openExternal(tujuan);
    }
  });

  jendela.loadURL(url);
}

/* ---------------- pembaruan ---------------- */
function bandingVersi(a, b) {
  const pa = String(a || '0').split(/[.+-]/).map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0').split(/[.+-]/).map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

async function muatManifest() {
  const res = await net.fetch(URL_VERSI + '?t=' + Date.now(), { cache: 'no-store' });
  if (!res.ok) throw new Error('Manifest versi tidak ditemukan (HTTP ' + res.status + ')');
  const j = await res.json();
  if (!j || !j.versi || !j.url) throw new Error('Manifest versi tidak lengkap');
  return j;
}

async function unduhPembaruan(m) {
  const res = await net.fetch(m.url, { redirect: 'follow' });
  if (!res.ok) throw new Error('Gagal mengunduh pembaruan (HTTP ' + res.status + ')');
  const total = Number(res.headers.get('content-length') || 0);
  const tujuan = path.join(os.tmpdir(), 'spacedkpoint-' + m.versi + '.zip');
  const keluar = fs.createWriteStream(tujuan);
  let terunduh = 0;
  let terakhir = 0;
  for await (const potong of res.body) {
    keluar.write(Buffer.from(potong));
    terunduh += potong.length;
    if (jendela && Date.now() - terakhir > 250) {
      terakhir = Date.now();
      jendela.webContents.send('update:progres', { terunduh, total });
    }
  }
  await new Promise((selesai, gagal) => { keluar.on('error', gagal); keluar.end(selesai); });

  if (m.sha256) {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(tujuan)).digest('hex');
    if (sha.toLowerCase() !== String(m.sha256).toLowerCase()) {
      try { fs.unlinkSync(tujuan); } catch (_) {}
      throw new Error('Berkas pembaruan tidak cocok dengan SHA-256 di manifest');
    }
  }
  return tujuan;
}

// Skrip kecil yang menunggu proses ini keluar, menimpa berkas di folder aplikasi, lalu membukanya lagi.
function tulisSkripUpdate(zip) {
  const exe = app.getPath('exe');
  const folder = path.dirname(exe);
  const nama = path.basename(exe);
  const pid = process.pid;
  const skrip = path.join(os.tmpdir(), 'spacedkpoint-update.cmd');
  const baris = [
    '@echo off',
    'setlocal',
    ':tunggu',
    'tasklist /FI "PID eq ' + pid + '" 2>nul | findstr /C:"' + pid + '" >nul',
    'if not errorlevel 1 (',
    '  timeout /t 1 /nobreak >nul',
    '  goto tunggu',
    ')',
    'cd /d "' + folder + '"',
    'tar -xf "' + zip + '" -C "' + folder + '"',
    'start "" "' + path.join(folder, nama) + '"',
    'del "%~f0"'
  ];
  fs.writeFileSync(skrip, baris.join('\r\n') + '\r\n', 'utf8');
  return skrip;
}

/* ---------------- pembaruan tampilan (space-web, kecil) ---------------- */
const folderWeb = () => path.join(app.getPath('userData'), 'space-web');
function versiWeb(folder) {
  try { return Number(JSON.parse(fs.readFileSync(path.join(folder, 'versi-space.json'), 'utf8')).versi) || 0; } catch (_) { return 0; }
}
function pilihAkarWeb() {
  let terbaik = AKAR_BAWAAN, vTerbaik = versiWeb(AKAR_BAWAAN);
  try {
    for (const nama of fs.readdirSync(folderWeb())) {
      const f = path.join(folderWeb(), nama);
      if (/\.tmp$/.test(nama) || !fs.existsSync(path.join(f, 'index.html'))) continue;
      const v = versiWeb(f);
      if (v > vTerbaik) { terbaik = f; vTerbaik = v; }
    }
  } catch (_) {}
  return terbaik;
}
function bersihkanWebLama(simpan) {
  try {
    for (const nama of fs.readdirSync(folderWeb())) {
      const f = path.join(folderWeb(), nama);
      if (!simpan.includes(f)) fs.rmSync(f, { recursive: true, force: true });
    }
  } catch (_) {}
}
let sedangCekWeb = null;
function cekWeb() {
  if (!app.isPackaged) return Promise.resolve(null);
  if (sedangCekWeb) return sedangCekWeb;
  sedangCekWeb = (async () => {
    const m = await muatManifest();
    const s = m.space;
    if (!s || !s.url || !s.sha256 || !(Number(s.versi) > versiWeb(webSiap || AKAR_WEB))) return null;
    const res = await net.fetch(s.url, { redirect: 'follow' });
    if (!res.ok) throw new Error('Gagal mengunduh tampilan baru (HTTP ' + res.status + ')');
    const buf = Buffer.from(await res.arrayBuffer());
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha.toLowerCase() !== String(s.sha256).toLowerCase()) throw new Error('Berkas tampilan baru rusak (SHA-256 tidak cocok)');
    const JSZip = require(path.join(AKAR_BAWAAN, 'js', 'jszip.min.js'));
    const zip = await JSZip.loadAsync(buf);
    const tujuan = path.join(folderWeb(), String(Number(s.versi)));
    const sementara = tujuan + '.tmp';
    fs.rmSync(sementara, { recursive: true, force: true });
    for (const e of Object.values(zip.files)) {
      const nama = e.name.replace(/\\/g, '/');
      if (e.dir || nama.split('/').includes('..') || path.isAbsolute(nama)) continue;
      const f = path.join(sementara, nama);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, await e.async('nodebuffer'));
    }
    if (!fs.existsSync(path.join(sementara, 'index.html')) || versiWeb(sementara) !== Number(s.versi)) throw new Error('Isi tampilan baru tidak lengkap');
    fs.rmSync(tujuan, { recursive: true, force: true });
    fs.renameSync(sementara, tujuan);
    return tujuan;
  })().finally(() => { sedangCekWeb = null; });
  return sedangCekWeb;
}
function pakaiWeb(folder) {
  AKAR_WEB = folder;
  webSiap = null;
  bersihkanWebLama([folder]);
}

function pasangPembaruan() {
  ipcMain.handle('update:web-terapkan', async () => {
    if (!webSiap) return { ok: false };
    pakaiWeb(webSiap);
    await session.defaultSession.clearCache();
    if (jendela) jendela.webContents.reloadIgnoringCache();
    return { ok: true };
  });

  ipcMain.handle('update:versi', () => app.getVersion());
  // Versi exe dan versi tampilan yang sedang dipakai (ditampilkan di header).
  ipcMain.handle('update:info', () => ({ exe: app.getVersion(), web: versiWeb(AKAR_WEB), webBawaan: AKAR_WEB === AKAR_BAWAAN }));

  ipcMain.handle('update:cek', async () => {
    const sekarang = app.getVersion();
    if (!app.isPackaged) return { ada: false, versi: sekarang, sekarang, dev: true };
    try {
      const m = await muatManifest();
      return {
        ada: bandingVersi(m.versi, sekarang) > 0,
        versi: m.versi,
        sekarang,
        catatan: m.catatan || '',
        web: !!webSiap
      };
    } catch (e) {
      return { galat: e.message || String(e), sekarang };
    }
  });

  ipcMain.handle('update:pasang', async () => {
    if (!app.isPackaged) return { galat: 'Pembaruan hanya tersedia pada versi .exe.' };
    try {
      const m = await muatManifest();
      if (bandingVersi(m.versi, app.getVersion()) <= 0) return { ada: false };
      const jawab = await dialog.showMessageBox(jendela, {
        type: 'question',
        buttons: ['Perbarui sekarang', 'Nanti'],
        defaultId: 0,
        cancelId: 1,
        title: 'Pembaruan spacedkpoint',
        message: 'spacedkpoint ' + m.versi + ' tersedia.',
        detail: (m.catatan ? m.catatan + '\n\n' : '') +
          'Aplikasi akan ditutup, berkas di folder ini diperbarui, lalu dibuka lagi otomatis.'
      });
      if (jawab.response !== 0) return { batal: true };

      const zip = await unduhPembaruan(m);
      if (process.platform !== 'win32') {
        shell.showItemInFolder(zip);
        return { manual: true };
      }
      const skrip = tulisSkripUpdate(zip);
      spawn('cmd.exe', ['/c', skrip], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      setTimeout(() => app.quit(), 300);
      return { mulai: true };
    } catch (e) {
      return { galat: e.message || String(e) };
    }
  });
}

/* ---------------- unduhan (hasil render) ---------------- */
function pantauUnduhan() {
  session.defaultSession.on('will-download', (_e, item) => {
    item.once('done', (_ev, status) => {
      if (status !== 'completed') return;
      const tujuan = item.getSavePath();
      if (!Notification.isSupported()) return;
      new Notification({
        title: 'Video selesai disimpan',
        body: path.basename(tujuan) + '\n' + path.dirname(tujuan)
      }).show();
    });
  });
}

/* ---------------- menu ---------------- */
function pasangMenu() {
  const cetak = !app.isPackaged;
  const template = [
    {
      label: 'Aplikasi',
      submenu: [
        { role: 'reload', label: 'Muat ulang' },
        { role: 'zoomIn', label: 'Perbesar' },
        { role: 'zoomOut', label: 'Perkecil' },
        { role: 'resetZoom', label: 'Ukuran normal' },
        { type: 'separator' },
        { role: 'quit', label: 'Keluar' }
      ]
    },
    {
      label: 'Bantuan',
      submenu: [
        { role: 'about', label: 'Tentang spacedkpoint' },
        ...(cetak ? [{ role: 'toggleDevTools', label: 'Alat pengembang' }] : [])
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  if (!fs.existsSync(path.join(AKAR_WEB, 'index.html'))) {
    app.quit();
    return;
  }
  AKAR_WEB = pilihAkarWeb();
  if (AKAR_WEB !== AKAR_BAWAAN) bersihkanWebLama([AKAR_WEB]);
  server = createServer(() => AKAR_WEB);
  // Pembaruan tampilan: tunggu paling lama 5 detik sebelum jendela dibuka; kalau lebih lama,
  // lanjut di latar dan tombol Perbarui menawarkan "Muat tampilan baru".
  const cek = cekWeb().catch(() => null);
  let dibuka = false;
  const tunggu = Promise.race([cek, new Promise(r => setTimeout(r, 5000))]);
  cek.then(f => {
    if (!f) return;
    if (!dibuka) { pakaiWeb(f); return; }          // selesai sebelum jendela dibuka: langsung dipakai
    webSiap = f;                                    // selesai belakangan: tawarkan lewat tombol
    if (jendela) jendela.webContents.send('update:web-siap');
  });
  tunggu.then(() => { dibuka = true; }).then(() => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    pasangMenu();
    pantauUnduhan();
    pasangPembaruan();
    penjagaTidur = powerSaveBlocker.start('prevent-app-suspension');
    buatJendela('http://127.0.0.1:' + port + '/');
  }));
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  if (penjagaTidur !== null && powerSaveBlocker.isStarted(penjagaTidur)) powerSaveBlocker.stop(penjagaTidur);
  if (server) server.close();
});
