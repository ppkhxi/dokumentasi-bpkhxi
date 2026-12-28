const test = require('node:test'), assert = require('node:assert');
const L = require('../../www/js/titik-rencana-logika.js');
const E0 = 541000, N0 = 9223000, T = [0, 1, 2, 3, 4].map(i => Object.assign({ pal: 'P.' + (i + 1) }, L.utmKeWgs(E0 + i * 200, N0, 49, true)));
const id = v => v.toFixed(2).replace('.', ',');

test('angka: titik dan koma sebagai desimal atau ribuan', () => {
  for (const [a, b] of [['541000.30', 541000.3], ['541000,30', 541000.3], ['541.000,30', 541000.3], ['541,000.30', 541000.3], ['9.223.000', 9223000], ['-7,1234', -7.1234], [110.5, 110.5]]) assert.strictEqual(L.angkaGnss(a), b);
  for (const a of ['', null, 'abc', '7 LS']) assert.ok(Number.isNaN(L.angkaGnss(a)));
});
test('CSV UTM: nomor ditulis berbeda tetap cocok, zona diambil dari rencana', () => {
  const r = L.cocokkanGnss(L.bacaCsvGnss('Point;X;Y;HRMS\nP.001;' + id(E0 + .3) + ';' + id(N0 - .4) + ';0,012\np 2;541200;9223000;\nBASE;541000;9223000;'), T);
  assert.strictEqual(r.zona, '49S'); assert.deepStrictEqual(r.hasil.map(h => h.pal), ['P.1', 'P.2']);
  assert.ok(Math.abs(r.hasil[0].jarak - .5) < .01, String(r.hasil[0].jarak)); assert.strictEqual(r.hasil[0].akurasi, .012); assert.strictEqual(r.hasil[1].akurasi, null); assert.deepStrictEqual(r.lain, ['BASE']);
});
test('CSV lat lon, dengan tanda kutip', () => {
  const r = L.cocokkanGnss(L.bacaCsvGnss('"Nama","Latitude","Longitude","Catatan"\n"P.3",' + T[2].lat + ',' + T[2].lon + ',"dekat sungai, barat"'), T);
  assert.strictEqual(r.hasil[0].pal, 'P.3'); assert.ok(r.hasil[0].jarak < .01); assert.strictEqual(r.zona, undefined);
});
test('tanpa nomor: dicocokkan menurut tempat, paling jauh 25 m', () => {
  const r = L.cocokkanGnss(L.bacaGeojsonGnss({ type: 'FeatureCollection', features: [[T[3].lon, T[3].lat + .0001], [T[4].lon, T[4].lat + .001]].map(c => ({ type: 'Feature', properties: { ID: 7 }, geometry: { type: 'Point', coordinates: c } })) }), T);
  assert.deepStrictEqual(r.hasil.map(h => h.pal), ['P.4']); assert.strictEqual(r.lain.length, 1);
});
test('areal di tepi zona: UTM zona sebelah tetap terbaca benar', () => {
  const R = [{ pal: 'P.1', lat: -7, lon: 113.99 }, { pal: 'P.2', lat: -7, lon: 113.995 }], z = L.utmKeWgs(168000, 9225000, 50, true);
  const r = L.cocokkanGnss([{ x: 168000, y: 9225000, p: { No: 'P.1' } }], [{ pal: 'P.1', lat: z.lat, lon: z.lon }].concat(R[1]));
  assert.strictEqual(r.zona, '50S'); assert.ok(r.hasil[0].jarak < .01);
});
test('titik jauh ditandai, titik berulang memakai yang terakhir', () => {
  const r = L.cocokkanGnss([{ x: E0, y: N0, p: { PAL: 'P.1' } }, { x: E0 + 300, y: N0, p: { PAL: 'P.1' } }, { x: E0 + 200, y: N0, p: { PAL: 'P.2' } }], T);
  assert.deepStrictEqual(r.jauh, ['P.1']); assert.strictEqual(r.ganda, 1);
});
test('data yang salah ditolak dengan alasan', () => {
  assert.throws(() => L.bacaCsvGnss('halo'), /kosong/); assert.throws(() => L.bacaCsvGnss('a,b\n1,2'), /kolom nomor pal/);
  assert.throws(() => L.cocokkanGnss([{ x: 541000, y: 9223000, p: { PAL: 'Q.9' } }], T), /Samakan nomornya/);
  assert.throws(() => L.cocokkanGnss([{ x: E0, y: N0 - 90000, p: { PAL: 'P.1' } }], T), /9[01] km dari rencana/); assert.throws(() => L.cocokkanGnss([], T), /Tidak ada titik/);
});
test('gabungan banyak HP: yang terakhir dipakai, dan kunci BA membuang yang sesudahnya', () => {
  const hp = [{ id: 'A', nama: 'Ani', gnss: { 'P.1': { lat: 1, lon: 1, waktu: 10 }, 'P.2': { lat: 2, lon: 2, waktu: 50 } } }, { id: 'B', nama: 'Budi', gnss: { 'P.1': { lat: 3, lon: 3, waktu: 20 } } }, { id: 'C' }];
  const g = L.gabungProgres(hp); assert.strictEqual(g.gnss['P.1'].oleh, 'Budi'); assert.deepStrictEqual(Object.keys(L.potongSetelahKunci(g, { ts: 30 }).gnss), ['P.1']); assert.strictEqual(L.gabungProgres([{ id: 'C' }]).gnss, undefined);
});
test('penyimpanan: catat lalu hapus koordinat', async () => {
  const m = {}, s = L.buatPenyimpanan({ ambil: async i => m[i], simpan: async r => { m[r.id] = JSON.parse(JSON.stringify(r)); } });
  await s.catatGnss('r', [{ pal: 'P.1', lat: 1, lon: 2, akurasi: null, jarak: 3 }], 'a.csv'); let p = await s.ambilProgres('R'); assert.strictEqual(p.gnss['P.1'].berkas, 'a.csv'); assert.ok(p.perluSync);
  p = await s.hapusGnss('r', 'P.1'); assert.deepStrictEqual(p.gnss, {});
});
