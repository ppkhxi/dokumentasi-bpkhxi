// Uji asap layar Titik Rencana di Chromium (Playwright). Jalankan: node tests/titik-rencana/layar.smoke.js
// Menyajikan www/ di port 8791, GPS native dipalsukan lewat window.DokumentasiNative.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const AKAR = path.join(__dirname, '../../www');
const TIPE = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const M = 111194.93, LAT0 = -7.1, LON0 = 110.2;
const utara = m => LAT0 + m / M;
const CSV = 'PAL,lat,lon,Keterangan\nRB.1,' + LAT0 + ',' + LON0 + ',Batas luar\nRB.2,' + utara(50) + ',' + LON0 + ',Belokan\nRB.3,' + utara(100) + ',' + LON0 + ',Sungai\n';
let gagal = 0;
const DIR = process.env.TANGKAP_DIR;
const foto = (pg, n) => DIR ? pg.screenshot({ path: path.join(DIR, n + '.png') }) : null;
const cek = (ok, teks) => { console.log((ok ? 'ok   ' : 'GAGAL') + ' ' + teks); if (!ok) gagal++; };

(async () => {
  const server = http.createServer((q, r) => {
    const p = path.join(AKAR, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!p.startsWith(AKAR) || !fs.existsSync(p)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'Content-Type': TIPE[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(r);
  }).listen(8791);
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, geolocation: { latitude: LAT0, longitude: LON0, accuracy: 5 }, permissions: ['geolocation'], serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const galat = [];
  p.on('pageerror', e => galat.push(e.message));
  p.on('dialog', d => d.accept());
  await p.addInitScript(([lat0]) => {
    localStorage.setItem('bpkh_nama', 'Dewi'); localStorage.setItem('bpkh_room', 'UJI');
    let t = 0;
    window.__gps = { lat: lat0, lon: 110.2, akurasi: 4 };
    window.DokumentasiNative = {
      trGpsMulai: () => true, trGpsBerhenti: () => {},
      trGpsBaca: () => JSON.stringify(Object.assign({ kecepatan: 1.5, waktu: (t = Math.max(t + 1, Date.now())), waktuGps: t, mock: false }, window.__gps))
    };
  }, [LAT0]);
  await p.goto('http://127.0.0.1:8791/index.html');
  await p.waitForTimeout(1500);
  const setGps = m => p.evaluate(([lat]) => { window.__gps = { lat, lon: 110.2, akurasi: 4 }; }, [utara(m)]);
  const teks = () => p.evaluate(() => document.getElementById('scTitik').innerText);

  await foto(p, 'tr-beranda-awal');
  await p.evaluate(() => ke('beranda'));
  await p.waitForTimeout(500);
  await foto(p, 'tr-beranda');
  await p.evaluate(() => ke('titik'));
  await p.waitForTimeout(500);
  cek((await teks()).includes('Belum ada rencana'), 'tanpa rencana: pesan dan tombol impor');
  const [pemilih] = await Promise.all([p.waitForEvent('filechooser'), p.click('#trImpor')]);
  await pemilih.setFiles({ name: 'uji-3-titik.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await p.waitForTimeout(4500);
  let t = await teks();
  cek(t.includes('Anda di zona RB.1'), 'kartu zona: Anda di zona RB.1');
  cek((t.match(/Belum/g) || []).length === 3, 'ceklist: 3 titik Belum');
  await foto(p, 'tr-zona');

  // Foto di zona RB.1
  await p.click('#trFotoZona');
  await p.waitForTimeout(800);
  cek(await p.evaluate(() => window.LAYAR_NAMA === 'kamera' && TR.aktif && TR.aktif.pal === 'RB.1'), 'kamera terbuka untuk RB.1');
  await p.evaluate(() => fotoSimulasi());
  await p.waitForTimeout(1500);
  t = await teks();
  cek(await p.evaluate(() => window.LAYAR_NAMA) === 'titik', 'kembali ke Titik Rencana setelah foto');
  cek(/RB\.1[\s\S]*?Terfoto/.test(t), 'RB.1 Terfoto');
  const rec = await p.evaluate(async () => (await ambilSemua()).find(f => f.titik === 'RB.1'));
  cek(rec && Array.isArray(rec.trKode) && rec.trKode.length === 0 && rec.trPertahankan && rec.trHash.length === 64, 'rekaman foto berisi data titik, tanpa kode, hash');

  // P01: 22 m dari RB.2 (arah RB.1, tetap lebih dekat ke RB.2)
  await setGps(28); await p.waitForTimeout(3500);
  await p.evaluate(() => TR.fotoTitik('RB.2'));
  await p.waitForTimeout(800);
  await p.evaluate(() => fotoSimulasi());
  await p.waitForTimeout(1500);
  const pita = await p.evaluate(() => { const d = document.getElementById('trPita'); return d ? d.innerText : ''; });
  cek(pita.includes('P01'), 'pita kuning P01 muncul');
  await foto(p, 'tr-pita');
  cek(/RB\.2[\s\S]*?Terfoto · P01/.test(await teks()), 'RB.2 tetap tercentang dengan P01');

  // Keterangan wajib: 35 m dari RB.3
  await setGps(135); await p.waitForTimeout(3500);
  await p.evaluate(() => TR.fotoTitik('RB.3'));
  await p.waitForTimeout(800);
  await p.evaluate(() => fotoSimulasi());
  await p.waitForTimeout(1500);
  const dlg = await p.evaluate(() => document.getElementById('dialogIsi').innerText);
  cek(dlg.includes('Keterangan wajib untuk RB.3'), 'layar keterangan wajib muncul di 35 m');
  await p.click('#trAlasanSimpan');
  await p.waitForTimeout(600);
  const ket = await p.evaluate(async () => (await TR.ambilProgres('UJI')).kunjungan['RB.3'].foto[0].ket);
  cek(!!ket, 'keterangan tersimpan: ' + ket);

  // Keterangan wajib lalu P04: 42 m dari RB.1, 8 m dari RB.2
  await setGps(42); await p.waitForTimeout(3500);
  await p.evaluate(() => TR.fotoTitik('RB.1'));
  await p.waitForTimeout(800);
  await p.evaluate(() => fotoSimulasi());
  await p.waitForTimeout(1500);
  cek((await p.evaluate(() => document.getElementById('dialogIsi').innerText)).includes('Keterangan wajib untuk RB.1'), 'P04 + wajib: keterangan diminta dulu');
  await p.click('#trAlasanSimpan');
  await p.waitForTimeout(600);
  cek((await p.evaluate(() => document.getElementById('dialogIsi').innerText)).includes('lebih dekat ke RB.2'), 'lalu lembar P04 muncul');
  await p.click('#trPindah');
  await p.waitForTimeout(800);
  const pin = await p.evaluate(async () => { const g = await TR.ambilProgres('UJI'); const f = g.kunjungan['RB.2'].foto.find(x => x.dipindah === 'RB.1'); return f ? f.kode.join(',') : null; });
  cek(pin === '', 'foto pindah ke RB.2 dan dinilai ulang tanpa kode: ' + pin);

  // Kamera dibuka dari titik lalu ditutup tanpa foto: foto biasa berikutnya tidak bertanda titik
  await p.evaluate(() => TR.fotoTitik('RB.2'));
  await p.waitForTimeout(800);
  await p.evaluate(() => ke('beranda'));
  cek(await p.evaluate(() => TR.aktif === null), 'mode titik dibersihkan saat kamera ditutup');
  await p.evaluate(() => { ke('kamera'); return fotoSimulasi(); });
  await p.waitForTimeout(1200);
  const biasa = await p.evaluate(async () => (await ambilSemua()).sort((a, b) => b.ts - a.ts)[0]);
  cek(biasa && !biasa.titik, 'foto biasa tidak ditandai titik');

  // Ganti room: rencana room lain tidak tercampur
  await p.evaluate(() => { S.room = 'LAIN'; ke('titik'); });
  await p.waitForTimeout(600);
  cek((await teks()).includes('Belum ada rencana'), 'room lain: rencana tidak tercampur');

  await p.evaluate(() => { S.room = 'UJI'; TR.tampilan = 'peta'; ke('titik'); });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: process.env.TANGKAP || '/tmp/tr-layar.png' });
  cek(galat.length === 0, 'tanpa galat halaman' + (galat.length ? ': ' + galat.join(' | ') : ''));
  await b.close(); server.close();
  console.log(gagal ? gagal + ' pemeriksaan gagal' : 'semua lulus');
  process.exit(gagal ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
