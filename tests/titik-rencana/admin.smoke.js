// Uji asap spacedkpoint tab Titik Rencana (mode demo, tanpa MEGA).
// Jalankan: node tests/titik-rencana/admin.smoke.js  (opsional TANGKAP_DIR=folder untuk tangkapan layar)
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const AKAR = path.join(__dirname, '../../space');
const srv = http.createServer((q, r) => {
  const f = path.join(AKAR, decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!f.startsWith(AKAR) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
  const t = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json' }[path.extname(f)] || 'application/octet-stream';
  r.writeHead(200, { 'Content-Type': t }); fs.createReadStream(f).pipe(r);
}).listen(8793);
let gagal = 0;
const cek = (ok, n) => { console.log((ok ? 'ok   ' : 'GAGAL ') + n); if (!ok) gagal++; };
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1360, height: 1000 } });
  const galat = [];
  p.on('pageerror', e => galat.push(e.message));
  p.on('dialog', d => d.accept(d.type() === 'prompt' ? (d.message().includes('Tenggat') ? '2026-12-31' : 'Patok kurang jelas') : undefined));
  const foto = async n => { if (process.env.TANGKAP_DIR) await p.screenshot({ path: path.join(process.env.TANGKAP_DIR, n + '.png'), fullPage: true }); };
  await p.goto('http://127.0.0.1:8793/index.html?demo');
  await p.waitForTimeout(1500);
  await p.evaluate(() => { const s = document.getElementById('fRoom'); if (![...s.options].some(o => o.value === 'PATROLI-A')) s.add(new Option('PATROLI-A', 'PATROLI-A')); s.value = 'PATROLI-A'; s.dispatchEvent(new Event('change')); });
  await p.click('#tab button[data-v=titik]');
  await p.waitForTimeout(800);
  let t = await p.innerText('#vTitik');
  cek(t.includes('Rekonstruksi batas Blok A') || t.includes('Pemantauan'), 'pemantauan terbuka dengan rencana demo');
  cek(/10\s*Titik rencana/.test(t.replace(/\n/g, ' ')), 'angka ringkas: 10 titik');
  cek(t.includes('Progres per petugas') && /Dewi\s*3 titik/.test(t) && !t.includes('Target per kelompok'), 'progres per petugas tampil (tanpa kelompok)');
  cek(await p.locator('#trATampil svg circle[data-pal]').count() === 10, 'peta: 10 titik bisa diklik');
  await foto('admin-peta');
  await p.click('#trATampil circle[data-pal="RB.2"]', { force: true });
  await p.waitForTimeout(300);
  t = await p.innerText('#trADetail');
  cek(t.includes('RB.2') && t.includes('P01') && t.includes('28 m'), 'detail RB.2: kode P01 dan jarak 28 m');
  await p.click('#trADetail [data-kp=wajar]');
  await p.waitForTimeout(500);
  cek((await p.innerText('#trADetail')).includes('Ditandai wajar'), 'keputusan Tandai wajar tersimpan');
  await p.click('[data-t=tabel]');
  await p.waitForTimeout(300);
  cek(await p.locator('#trATampil tbody tr').count() === 10, 'tabel: 10 baris');
  const tt = await p.innerText('#trATampil'); if (process.env.CETAK) console.log(tt);
  cek(/nomor pal/i.test(tt) && /RB\.4[^\n]*Tidak sesuai \(P08\)/.test(tt) && /RB\.1[^\n]*Sesuai/.test(tt), 'tabel: kolom Nomor PAL (RB.1 sesuai, RB.4 P08)');
  await p.click('#trATampil tr[data-pal="RB.4"]');
  await p.waitForTimeout(300);
  t = await p.innerText('#trADetail');
  cek(t.includes('Arah nomor rencana') && t.includes('tidak sesuai (P08)'), 'detail RB.4: arah rencana dan P08');
  await p.click('[data-s=ulang]');
  await p.waitForTimeout(300);
  cek(await p.locator('#trATampil tbody tr').count() === 1, 'saring Foto ulang: 1 baris (RB.4)');
  await foto('admin-tabel');
  // Kunci BA (tanpa kelompok: cukup konfirmasi)
  await p.click('#trAKunci');
  await p.waitForTimeout(500);
  t = await p.innerText('#isiTitik');
  cek(t.includes('Dikunci untuk BA'), 'kunci BA');
  const [rek] = await Promise.all([p.waitForEvent('popup'), p.click('#trARekap')]);
  await rek.waitForLoadState();
  const tr = await rek.innerText('body');
  cek(tr.includes('Rekap SUDESKA') && tr.includes('Semua titik') && tr.includes('Penomoran PAL') && tr.includes('Legenda kode') && tr.includes('Dikunci'), 'rekap BA + penomoran + legenda + status kunci');
  if (process.env.TANGKAP_DIR) await rek.screenshot({ path: path.join(process.env.TANGKAP_DIR, 'admin-rekap.png'), fullPage: true });
  await rek.close();
  // Setup
  await p.click('[data-m=setup]');
  await p.waitForTimeout(300);
  await p.click('[data-l="2"]');
  await p.waitForTimeout(300);
  t = await p.innerText('#trALangkah');
  cek(t.includes('Terlalu dekat') && t.includes('RB.6 dan RB.7'), 'setup: titik terlalu dekat ditandai');
  await p.setInputFiles('#trAFile', { name: 'rencana.csv', mimeType: 'text/csv', buffer: Buffer.from('PAL;X;Y;Ket\nA1;430000;9130000;satu\nA2;430100;9130000;dua\nA3;430200;9130050;tiga\n') });
  await p.waitForTimeout(500);
  cek((await p.innerText('#trALangkah')).includes('A3'), 'impor CSV UTM: 3 titik baru');
  await foto('admin-setup');
  cek(await p.locator('.trA-langkah button').count() === 4 && !(await p.innerText('.trA-langkah')).includes('Kelompok'), 'setup 4 langkah, tanpa pembagian kelompok');
  // Zona UTM utara: CSV dengan zona 51U
  await p.click('[data-l="1"]');
  await p.waitForTimeout(300);
  await p.selectOption('#pZona', '51U');
  await p.click('[data-l="2"]');
  await p.waitForTimeout(300);
  await p.setInputFiles('#trAFile', { name: 'utara.csv', mimeType: 'text/csv', buffer: Buffer.from('PAL;X;Y\nU1;500000;100000\nU2;500100;100000\nU3;500100;100100\n') });
  await p.waitForTimeout(500);
  t = await p.innerText('#trALangkah');
  cek(/U1\s+0\.904/.test(t) && /123\.0000/.test(t), 'CSV zona 51U: lintang utara 0.904, bujur 123');
  // Shapefile tanpa pembaca: tes zona dari .prj lewat GeoJSON CRS EPSG:32750 (UTM 50S)
  await p.setInputFiles('#trAFile', { name: 'crs.geojson', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::32750' } },
    features: [[500000, 9100000], [500100, 9100000], [500100, 9100100]].map((c, i) => ({ type: 'Feature', properties: { PAL: 'S' + (i + 1) }, geometry: { type: 'Point', coordinates: c } })) })) });
  await p.waitForTimeout(500);
  t = await p.innerText('#trALangkah');
  cek(/S1\s+-8\.142/.test(t) && /117\.0000/.test(t), 'GeoJSON CRS EPSG:32750: zona 50S dari berkas (bujur 117)');
  await p.click('[data-l="4"]');
  await p.waitForTimeout(300);
  cek(await p.locator('#trATerbit').isDisabled(), 'terbit dicegah selama dikunci');
  // Impor GeoJSON titik + poligon: poligon jadi batas penilaian arah nomor
  await p.click('[data-l="2"]');
  await p.waitForTimeout(300);
  const M = 111194.93, la = -7.85, lo = 110.42, kot = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const gj = { type: 'FeatureCollection', features: kot.map((k, i) => ({ type: 'Feature', properties: { PAL: 'P' + (i + 1) }, geometry: { type: 'Point', coordinates: [lo + k[0] / M, la + k[1] / M] } }))
    .concat([{ type: 'Feature', properties: { nama: 'Blok A' }, geometry: { type: 'Polygon', coordinates: [kot.concat([kot[0]]).map(k => [lo + k[0] / M + 1e-6, la + k[1] / M])] } }]) };
  await p.setInputFiles('#trAFile', { name: 'rencana.geojson', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(gj)) });
  await p.waitForTimeout(500);
  t = await p.innerText('#trALangkah');
  cek(t.includes('4 titik · 1 poligon') && /P1\s[^\n]*225°/.test(t), 'impor GeoJSON titik+poligon: arah nomor P1 225° (ke luar)');
  cek(await p.locator('#trALangkah svg .trA-arah').count() === 4, 'peta setup: 4 panah arah nomor');
  await p.setInputFiles('#trAFile', { name: 'batas.kml', mimeType: 'application/vnd.google-earth.kml+xml', buffer: Buffer.from('<kml><Document><Placemark><name>Blok B</name><Polygon><outerBoundaryIs><LinearRing><coordinates>110.42,-7.85 110.421,-7.85 110.421,-7.849 110.42,-7.85</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>') });
  await p.waitForTimeout(500);
  t = await p.innerText('#trALangkah');
  cek(t.includes('BlokB.1') && t.includes('3 titik · 1 poligon'), 'impor KML poligon saja: titik dari sudut poligon');
  await p.click('[data-l="3"]');
  await p.waitForTimeout(300);
  cek((await p.innerText('#trALangkah')).includes('P08') && await p.locator('#trALonggar').inputValue() === '15', 'aturan: P08 dan kelonggaran 15°');
  // Buat room SUDESKA (demo: tanpa MEGA, tanpa undangan)
  await p.click('#btnBuatRoom');
  await p.fill('#brNama', 'Sudeska Blok C');
  await p.check('input[name=brJenis][value=sudeska]');
  await p.click('#brOk');
  await p.waitForTimeout(500);
  t = await p.innerText('#dialogRoom');
  cek(t.includes('Room SUDESKA BLOK C siap') && t.includes('Undangan belum dibuat'), 'Buat room SUDESKA tanpa sandi: room siap, undangan belum');
  await foto('admin-buat-room');
  await p.click('#brSelesai');
  const und = await p.evaluate(async () => {
    const u = await window.BuatRoom._buatUndangan('UJI', 'a@b.c', 'rahasia', true);
    return { kode: u.kode, link: u.link };
  });
  cek(/^[A-Z2-9]{5}$/.test(und.kode) && /^https:\/\/dkpoint\.pages\.dev\/\?u=[A-Za-z0-9_-]+$/.test(und.link) && !und.link.includes('rahasia') && !und.link.includes(und.kode), 'undangan ringkas v3: tanpa kode dan sandi terbaca di tautan');
  // Project baru -> room SUDESKA baru (bukan room yang sedang dipilih)
  await p.evaluate(() => { const s = document.getElementById('fRoom'); s.value = ''; s.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(500);
  cek((await p.innerText('#isiTitik')).includes('room SUDESKA baru'), 'tanpa room terpilih: ajakan Buat project baru');
  await p.click('#trABaru');
  await p.waitForTimeout(300);
  await p.fill('#pNama', 'Rekonstruksi Blok D');
  await p.click('[data-l="2"]');
  await p.waitForTimeout(300);
  await p.setInputFiles('#trAFile', { name: 'd.csv', mimeType: 'text/csv', buffer: Buffer.from('PAL;X;Y\nD1;430000;9130000\nD2;430100;9130000\nD3;430100;9130100\n') });
  await p.waitForTimeout(400);
  await p.click('[data-l="4"]');
  await p.waitForTimeout(300);
  t = await p.innerText('#trALangkah');
  cek(t.includes('room SUDESKA baru') && await p.inputValue('#trANamaRoom') === 'REKONSTRUKSI BLOK D', 'terbitkan project baru: nama room baru dari nama project');
  await p.fill('#trANamaRoom', 'Sudeska Blok C');
  await p.click('#trATerbit');
  await p.waitForTimeout(400);
  cek(/sudah ada/.test(await p.innerText('#trAGalatTerbit')), 'nama room yang sudah ada ditolak');
  await p.fill('#trANamaRoom', 'Sudeska Blok D');
  await p.click('#trATerbit');
  await p.waitForTimeout(800);
  t = await p.innerText('#dialogRoom');
  cek(t.includes('Room SUDESKA BLOK D siap') && t.includes('3 titik'), 'room SUDESKA baru dibuat dengan rencananya');
  await p.click('#brSelesai');
  cek(await p.inputValue('#fRoom') === 'SUDESKA BLOK D', 'room baru terpilih di dropdown');
  t = await p.innerText('#isiTitik');
  cek(t.includes('Room SUDESKA BLOK D') && /3\s*Titik rencana/.test(t.replace(/\n/g, ' ')), 'pemantauan room baru: 3 titik');
  await foto('admin-project-baru');

  // Undangan tersimpan: buat sekali, tampil sama setiap dibuka (tautan ringkas + QR)
  t = await p.innerText('#trAKotakUnd');
  cek(t.includes('belum punya undangan'), 'room baru tanpa sandi: belum ada undangan');
  await p.fill('#trAUEmail', 'admin@bpkh.go.id');
  await p.fill('#trAUSandi', 'rahasia123');
  await p.click('#trAUBuat');
  await p.waitForTimeout(800);
  const und1 = await p.evaluate(() => ({ kode: document.querySelector('#trAKotakUnd .brKode').textContent, link: document.querySelector('#trAKotakUnd code').textContent, qr: !!document.querySelector('#trAKotakUnd .brQr svg') }));
  cek(/^[A-Z2-9]{5}$/.test(und1.kode) && /^https:\/\/dkpoint\.pages\.dev\/\?u=[A-Za-z0-9_-]+$/.test(und1.link) && und1.qr, 'undangan: kode, tautan ringkas ?u=, dan QR tampil');
  cek(und1.link.length < 170, 'tautan ringkas: ' + und1.link.length + ' karakter');
  await foto('admin-undangan');
  await p.click('#trAMuat');
  await p.waitForTimeout(800);
  const und2 = await p.evaluate(() => ({ kode: document.querySelector('#trAKotakUnd .brKode').textContent, link: document.querySelector('#trAKotakUnd code').textContent }));
  cek(und2.kode === und1.kode && und2.link === und1.link, 'muat ulang: tautan dan kode sama (tidak dibuat ulang)');
  await p.click('[data-m=setup]'); await p.waitForTimeout(300);
  await p.click('[data-l="4"]'); await p.waitForTimeout(300);
  cek((await p.innerText('#trALangkah')).includes(und1.kode), 'langkah Terbitkan menampilkan undangan yang sama');
  // HP membaca undangan ringkas (www/js/mega-engine.js)
  const AKAR_WWW = path.join(__dirname, '../../www');
  const srv2 = http.createServer((q, r) => {
    const f = path.join(AKAR_WWW, decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
    if (!f.startsWith(AKAR_WWW) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); fs.createReadStream(f).pipe(r);
  }).listen(8796);
  const hp = await b.newPage();
  await hp.goto('http://127.0.0.1:8796/js/mega-engine.js').catch(() => {});
  await hp.setContent('<html><body></body></html>');
  await hp.addScriptTag({ url: 'http://127.0.0.1:8796/js/mega-engine.js' }).catch(e => console.log('muat mega-engine', e.message));
  const isi = await hp.evaluate(async ([link, kode]) => {
    const u = new URL(link).searchParams.get('u');
    const d = await window.MegaEngine._bukaUndanganV3(u, kode);
    let salah = '';
    try { await window.MegaEngine._bukaUndanganV3(u, 'AAAAA'); } catch (e) { salah = e.message; }
    return { d, salah };
  }, [und1.link, und1.kode]).catch(e => ({ galat: e.message }));
  cek(isi.d && isi.d.n === 'SUDESKA BLOK D' && isi.d.e === 'admin@bpkh.go.id' && isi.d.p === 'rahasia123' && isi.d.s === true && /Kode 5 huruf salah/.test(isi.salah), 'HP membuka undangan ringkas dengan kode benar, menolak kode salah' + (isi.galat ? ': ' + isi.galat : ''));
  await hp.close(); srv2.close();

  cek(galat.length === 0, 'tanpa galat JS' + (galat.length ? ': ' + galat.join(' | ') : ''));
  await b.close(); srv.close();
  console.log(gagal ? gagal + ' pemeriksaan gagal' : 'semua lulus');
  process.exit(gagal ? 1 : 0);
})();
