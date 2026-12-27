// Uji asap arah nomor PAL dan watermark SUDESKA di Chromium. Jalankan: node tests/titik-rencana/arah.smoke.js
// GPS dan kompas native dipalsukan lewat window.DokumentasiNative. Menyimpan watermark ke TANGKAP_WM bila diisi.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const AKAR = path.join(__dirname, '../../www');
const TIPE = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const ORIENTASI = +(process.env.ORIENTASI || 0);
const M = 111194.93, LAT0 = -7.1, LON0 = 110.2;
const di = (x, y) => ({ lat: LAT0 + y / M, lon: LON0 + x / M });
// Persegi 100 m berlawanan jarum jam: A kiri bawah. Zona dalam di A = 0..90, arah rencana 225.
const KOTAK = [['A', 0, 0], ['B', 100, 0], ['C', 100, 100], ['D', 0, 100]].map(([pal, x, y]) => Object.assign({ pal, ket: '' }, di(x, y)));
let gagal = 0;
const cek = (ok, teks) => { console.log((ok ? 'ok   ' : 'GAGAL') + ' ' + teks); if (!ok) gagal++; };

(async () => {
  const server = http.createServer((q, r) => {
    const p = path.join(AKAR, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!p.startsWith(AKAR) || !fs.existsSync(p)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'Content-Type': TIPE[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(r);
  }).listen(8794);
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const galat = [];
  p.on('pageerror', e => galat.push(e.message));
  p.on('dialog', d => d.accept());
  await p.addInitScript(([g]) => {
    localStorage.setItem('bpkh_nama', 'Dewi'); localStorage.setItem('bpkh_room', 'ARAH'); localStorage.setItem('tr_uji', '1');
    let t = 0;
    window.__gps = g; window.__kompas = 45;
    window.DokumentasiNative = {
      trGpsMulai: () => true, trGpsBerhenti: () => {},
      trGpsBaca: () => JSON.stringify(Object.assign({ kecepatan: 0, waktu: (t = Math.max(t + 1, Date.now())), waktuGps: t, mock: false }, window.__gps)),
      trKompasBaca: () => JSON.stringify({ arah: window.__kompas, tegak: true, akurasi: 3, waktu: Date.now() })
    };
  }, [Object.assign({ akurasi: 4 }, di(-3, -3))]);
  await p.goto('http://127.0.0.1:8794/index.html');
  await p.waitForTimeout(1500);
  await p.evaluate(async (titik) => {
    await TR.simpanRencana('ARAH', { v: 1, versi: 1, project: { nama: 'Uji Arah' }, buffer_m: 15, kodeAktif: ['P01', 'P02', 'P03', 'P04', 'P08'], titik });
    ke('titik');
  }, KOTAK);
  await p.waitForTimeout(4000);

  const ambil = pal => p.evaluate(async pal => (await ambilSemua()).filter(f => f.titik === pal).sort((a, b) => b.ts - a.ts)[0], pal);
  const potret = async (kompas) => {
    await p.evaluate(k => { window.__kompas = k; }, kompas);
    await p.evaluate(() => TR.fotoTitik('A'));
    await p.evaluate(o => { S.orientasi = o; }, ORIENTASI);
    await p.waitForTimeout(1200);
    const chip = await p.evaluate(() => (document.getElementById('trKamChip') || {}).innerText || '');
    await p.evaluate(() => fotoSimulasi());
    await p.waitForTimeout(1800);
    return chip;
  };

  // Kamera menghadap 45 (ke dalam) = nomor menghadap 225 (ke luar): sesuai.
  let chip = await potret(45);
  cek(/menghadap ke luar/.test(chip), 'petunjuk kamera: menghadap ke luar (' + chip + ')');
  let rec = await ambil('A');
  cek(rec && rec.trArahNomor === 225 && rec.trArahSesuai === true && !rec.trKode.includes('P08'), 'nomor ke luar: sesuai, tanpa P08');
  const kodeUlang = await p.evaluate(r => TRLogika.kodeVerifikasi({ pal: r.titik, lat: r.trLat, lon: r.trLon, waktu: r.trWaktuVerif, arahKamera: r.trArahKamera, jarak: r.trJarak, uid: r.trUid }), rec);
  cek(rec.trVerifikasi && rec.trVerifikasi === kodeUlang, 'kode verifikasi bisa dihitung ulang dari data: ' + rec.trVerifikasi);
  if (process.env.TANGKAP_WM) fs.writeFileSync(process.env.TANGKAP_WM + '-ok.jpg', Buffer.from(rec.dataUrl.split(',')[1], 'base64'));

  // Kamera menghadap 225 (ke luar) = nomor menghadap 45 (ke dalam): P08.
  chip = await potret(225);
  cek(/P08/.test(chip), 'petunjuk kamera: P08 (' + chip + ')');
  rec = await ambil('A');
  cek(rec && rec.trArahNomor === 45 && rec.trArahSesuai === false && rec.trKode.includes('P08'), 'nomor ke dalam: P08');
  const st = await p.evaluate(() => TRLogika.statusTitik(TR.progres, 'A'));
  cek(st.status === 'terfoto' && st.kode.includes('P08'), 'titik tetap tercentang dengan kode P08');
  if (process.env.TANGKAP_WM) fs.writeFileSync(process.env.TANGKAP_WM + '-p08.jpg', Buffer.from(rec.dataUrl.split(',')[1], 'base64'));

  // Nomor menyamping (kamera 135 = nomor 315): sesuai.
  await potret(135);
  rec = await ambil('A');
  cek(rec && rec.trArahSesuai === true, 'nomor menyamping: sesuai');

  // Kompas tidak terbaca: tidak dinilai, tanpa P08.
  await p.evaluate(() => { window.DokumentasiNative.trKompasBaca = () => ''; });
  await potret(0);
  rec = await ambil('A');
  cek(rec && rec.trArahSesuai === null && !rec.trKode.includes('P08'), 'tanpa kompas: arah tidak dinilai');

  // Mode SUDESKA: room berencana memakai tema putih-kuning-merah dan langsung membuka ceklist sekali per sesi.
  await p.evaluate(() => { sessionStorage.clear(); ke('beranda'); });
  await p.waitForTimeout(1500);
  cek(await p.evaluate(() => window.LAYAR_NAMA === 'titik' && document.body.classList.contains('tema-sudeska')), 'room SUDESKA: tema aktif dan ceklist langsung terbuka');
  if (process.env.TANGKAP_WM) await p.screenshot({ path: process.env.TANGKAP_WM + '-titik.png' });
  await p.evaluate(() => ke('beranda'));
  await p.waitForTimeout(1200);
  cek(await p.evaluate(() => window.LAYAR_NAMA === 'beranda'), 'beranda tetap bisa dibuka (tidak terkunci)');
  if (process.env.TANGKAP_WM) await p.screenshot({ path: process.env.TANGKAP_WM + '-beranda.png' });
  await p.evaluate(() => { S.room = 'LAIN'; localStorage.setItem('bpkh_room', 'LAIN'); ke('beranda'); });
  await p.waitForTimeout(1200);
  cek(await p.evaluate(() => !document.body.classList.contains('tema-sudeska')), 'room biasa: tema kembali normal');

  cek(galat.length === 0, 'tanpa galat halaman' + (galat.length ? ': ' + galat.join(' | ') : ''));
  await b.close(); server.close();
  console.log(gagal ? gagal + ' pemeriksaan gagal' : 'semua lulus');
  process.exit(gagal ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
