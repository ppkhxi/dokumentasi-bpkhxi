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
    localStorage.setItem('bpkh_nama', 'Dewi'); localStorage.setItem('bpkh_room', 'UJI'); localStorage.setItem('tr_uji', '1');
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
  cek(await p.evaluate(() => document.querySelectorAll('#scTitik .tr-chip.belum').length) === 3, 'ceklist: 3 titik Belum');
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
  // Mode SUDESKA: tombol kamera biasa membuka kamera SUDESKA untuk titik zona/terdekat
  await p.evaluate(() => TR.terapkanTema(true));
  await p.evaluate(() => ke('kamera'));
  for (let i = 0; i < 40 && !(await p.evaluate(() => window.LAYAR_NAMA === 'kamera' && TR.aktif)); i++) await p.waitForTimeout(250);
  const kamS = await p.evaluate(() => ({ layar: window.LAYAR_NAMA, pal: TR.aktif && TR.aktif.pal, zona: TR.keadaan && (TR.keadaan.diZona ? TR.keadaan.pal : TR.keadaan.menuju && TR.keadaan.menuju.pal) }));
  cek(kamS.layar === 'kamera' && kamS.pal && kamS.pal === kamS.zona, 'mode SUDESKA: kamera menu bawah = kamera SUDESKA untuk ' + kamS.pal);
  await p.evaluate(() => ke('beranda'));
  await p.waitForTimeout(300);
  // Room biasa (bukan SUDESKA): kamera tetap kamera biasa
  await p.evaluate(() => { TR.terapkanTema(false); ke('kamera'); return fotoSimulasi(); });
  await p.waitForTimeout(1200);
  const biasa = await p.evaluate(async () => (await ambilSemua()).sort((a, b) => b.ts - a.ts)[0]);
  cek(biasa && !biasa.titik, 'foto biasa tidak ditandai titik');

  // Ganti room: rencana room lain tidak tercampur
  await p.evaluate(() => { S.room = 'LAIN'; ke('titik'); });
  await p.waitForTimeout(600);
  cek((await teks()).includes('Belum ada rencana'), 'room lain: rencana tidak tercampur');

  // Sinkron dengan Cloud tiruan: rencana admin + kelompok, HP lain, keputusan admin
  await p.evaluate(([lat0]) => {
    const c = window.__cloud = new Map();
    const titik = ['RB.1', 'RB.2', 'RB.3', 'RB.4'].map((pal, i) => ({ pal, lat: lat0 + i * 50 / 111194.93, lon: 110.2, ket: '' }));
    c.set('UJI/_tr_rencana.json', { v: 1, versi: 777, project: { nama: 'Patroli Uji' }, buffer_m: 15, titik,
      kelompok: [{ id: 'K1', nama: 'KTH Wana', titik: ['RB.1', 'RB.2', 'RB.3'], target: 3 }, { id: 'K2', nama: 'LMDH Sari', titik: ['RB.4'] }] });
    c.set('UJI/_tr_progres_BUDI.json', { v: 1, id: 'BUDI', nama: 'Budi', kelompok: 'K1', tsSync: Date.now(), kunjungan: { 'RB.3': { foto: [{ id: 'xb', waktu: 5, kode: [] }] } } });
    c.set('UJI/_tr_keputusan.json', { titik: { 'RB.2': { status: 'minta_ulang', ts: Date.now() + 1, catatan: 'Patok tidak terlihat', tenggat: '2026-12-30' } } });
    Object.assign(MegaEngine, {
      bisaUpload: () => true,
      unggahJsonRoom: async (r, n, o) => { c.set(r + '/' + n, JSON.parse(JSON.stringify(o))); return { ok: true }; },
      tarikJsonRoom: async (r, n) => c.has(r + '/' + n) ? JSON.parse(JSON.stringify(c.get(r + '/' + n))) : null,
      tarikJsonRoomKetat: async (r, n) => c.has(r + '/' + n) ? JSON.parse(JSON.stringify(c.get(r + '/' + n))) : null,
      tarikJsonRoomPola: async (r, pola) => [...c.keys()].filter(k => k.startsWith(r + '/') && pola.test(k.slice(r.length + 1))).map(k => ({ nama: k, isi: c.get(k) }))
    });
  }, [LAT0]);
  // Room tanpa rencana di Cloud: layar menampilkan penyebabnya setelah Sinkron
  const diag = await p.evaluate(async () => {
    MegaEngine.diagnosaRoom = async r => 'Folder room ' + r + ' tidak ditemukan di MEGA host@contoh.id.';
    S.room = 'KOSONG'; ke('titik'); await new Promise(r => setTimeout(r, 400));
    document.getElementById('trSinkronKosong').click();
    for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 200)); if (document.querySelector('.tr-diag')) break; }
    return (document.querySelector('.tr-diag') || {}).textContent || '';
  });
  cek(/tidak ditemukan di MEGA host@contoh\.id/.test(diag), 'rencana tidak ada: penyebab tampil di layar (' + diag + ')');
  // HP baru bergabung ke room yang sudah punya rencana: rencana ditarik otomatis tanpa tombol Sinkron
  const otomatis = await p.evaluate(async () => {
    __cloud.set('BARU/_tr_rencana.json', { v: 1, versi: 5, project: { nama: 'Blok Baru' }, buffer_m: 15, titik: [{ pal: 'X1', lat: -7, lon: 110, ket: '' }, { pal: 'X2', lat: -7.001, lon: 110, ket: '' }] });
    S.room = 'BARU'; ke('beranda');
    await TR.perbaruiKartu();
    for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 200)); if (document.body.classList.contains('tema-sudeska')) break; }
    const kartu = getComputedStyle(document.getElementById('btnTitikRencana')).display !== 'none';
    return { tema: document.body.classList.contains('tema-sudeska'), kartu, layar: window.LAYAR_NAMA };
  });
  cek(otomatis.tema && otomatis.kartu, 'room baru: rencana langsung tersinkron tanpa tombol Sinkron (' + JSON.stringify(otomatis) + ')');
  await p.evaluate(async () => { S.room = 'UJI'; ke('titik'); await new Promise(r => setTimeout(r, 500)); await TR.sinkron(true); });
  await p.waitForTimeout(800);
  cek((await p.evaluate(() => document.getElementById('dialogIsi').innerText)).includes('Pilih kelompok'), 'rencana admin berkelompok: petugas diminta memilih kelompok');
  await p.click('#trKelOk');
  await p.waitForTimeout(2000);
  t = await teks();
  cek(t.includes('Patroli Uji') && t.includes('KTH Wana'), 'header memakai rencana admin dan nama kelompok');
  cek(!t.includes('RB.4'), 'hanya titik kelompok sendiri yang tampil');
  cek(await p.evaluate(() => TR.gabungan.kunjungan['RB.3'].foto.some(f => f.oleh === 'Budi')), 'foto HP lain ikut di gabungan');
  cek(/RB\.2[\s\S]*?Foto ulang diminta/.test(t), 'keputusan admin minta foto ulang tampil');
  const naik = await p.evaluate(() => [...__cloud.entries()].filter(([k, v]) => /^UJI\/_tr_progres_DEWI-/.test(k)).map(x => x[1])[0]);
  cek(naik && naik.kelompok === 'K1' && Object.keys(naik.kunjungan).length >= 2, 'progres HP ini terkirim ke Cloud dengan kelompok');
  await foto(p, 'tr-sinkron');
  // Foto yang diambil saat unggah berjalan tidak boleh hilang
  const balapan = await p.evaluate(async () => {
    const asli = MegaEngine.unggahJsonRoom;
    MegaEngine.unggahJsonRoom = async (...a) => { await new Promise(r => setTimeout(r, 600)); return asli(...a); };
    const jalan = TR.sinkron(false);
    await new Promise(r => setTimeout(r, 150));
    await TR.setelahFoto({ id: 'balapan', ts: Date.now(), titik: 'RB.1', trKode: [], trJarak: 3, trAkurasi: 4, trLat: null, trLon: null });
    await jalan;
    MegaEngine.unggahJsonRoom = asli;
    const db = await ambilCeklist('tr_progres_UJI');
    return { ada: ((db.kunjungan['RB.1'] || {}).foto || []).some(f => f.id === 'balapan'), perlu: db.perluSync };
  });
  cek(balapan.ada && balapan.perlu, 'foto saat sinkron berjalan tetap tersimpan dan ditandai perlu sinkron');
  // Rencana dikunci: foto tidak dihitung
  await p.evaluate(async () => { const r = __cloud.get('UJI/_tr_rencana.json'); r.terkunci = { ts: Date.now(), oleh: 'bpkh', catatan: '' }; await TR.sinkron(false); });
  await p.waitForTimeout(600);
  cek((await teks()).includes('dikunci untuk BA') && await p.locator('#trFotoZona').count() === 0, 'rencana terkunci: pita kunci tampil, tombol foto hilang');

  await p.evaluate(() => { S.room = 'UJI'; TR.tampilan = 'peta'; ke('titik'); });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: process.env.TANGKAP || '/tmp/tr-layar.png' });
  cek(galat.length === 0, 'tanpa galat halaman' + (galat.length ? ': ' + galat.join(' | ') : ''));
  await b.close(); server.close();
  console.log(gagal ? gagal + ' pemeriksaan gagal' : 'semua lulus');
  process.exit(gagal ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
