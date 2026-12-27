const t = require('node:test'), assert = require('node:assert');
const L = require('../../www/js/titik-rencana-logika.js');
const M = 111194.93, di = (pal, x, y) => ({ pal, lat: y / M, lon: x / M });
// Persegi 100 m, urutan berlawanan jarum jam: A kiri bawah, B kanan bawah, C kanan atas, D kiri atas.
const kotak = [di('A', 0, 0), di('B', 100, 0), di('C', 100, 100), di('D', 0, 100)];
const dekat = (a, b, tol = 1) => assert.ok(L.selisihSudut(a, b) <= tol, a + ' vs ' + b);

t.test('azimut utara dan timur', () => {
  dekat(L.azimut(0, 0, 0.001, 0), 0);
  dekat(L.azimut(0, 0, 0, 0.001), 90);
});

t.test('zona dalam sudut A persegi = 0..90, arah rencana 225', () => {
  const z = L.zonaArahNomor({ titik: kotak }).A;
  dekat(z.mulai, 0); dekat(z.lebar, 90); dekat(z.rencana, 225);
});

t.test('urutan searah jarum jam memberi zona yang sama', () => {
  const z = L.zonaArahNomor({ titik: kotak.slice().reverse() }).A;
  dekat(z.mulai, 0); dekat(z.lebar, 90); dekat(z.rencana, 225);
});

t.test('poligon eksplisit dipakai daripada urutan titik', () => {
  const acak = [kotak[2], kotak[0], kotak[3], kotak[1]];
  const z = L.zonaArahNomor({ titik: acak, poligon: [['A', 'B', 'C', 'D']] }).C;
  dekat(z.mulai, 180); dekat(z.lebar, 90); dekat(z.rencana, 45);
});

t.test('sudut cekung: zona dalam lebih dari 180', () => {
  // Bentuk L: titik E cekung.
  const l = [di('A', 0, 0), di('B', 100, 0), di('C', 100, 50), di('E', 50, 50), di('F', 50, 100), di('G', 0, 100)];
  const z = L.zonaArahNomor({ titik: l }).E;
  dekat(z.lebar, 270);
});

t.test('arah manual menggantikan arah rencana, zona tetap dari poligon', () => {
  const k = kotak.map(x => Object.assign({}, x)); k[0].arah = 200;
  const z = L.zonaArahNomor({ titik: k }).A;
  dekat(z.rencana, 200); dekat(z.lebar, 90);
});

t.test('kurang dari 3 titik tanpa arah manual: tidak ada zona', () => {
  assert.deepEqual(L.zonaArahNomor({ titik: kotak.slice(0, 2) }), {});
});

t.test('titik tanpa poligon tetapi punya arah manual: zona 90 derajat di belakangnya', () => {
  const z = L.zonaArahNomor({ titik: [Object.assign(di('X', 0, 0), { arah: 90 })] }).X;
  dekat(z.rencana, 90); dekat(z.mulai, 225); dekat(z.lebar, 90);
});

t.test('nilai arah: nomor ke luar sesuai, ke dalam P08, menyamping sesuai', () => {
  const z = L.zonaArahNomor({ titik: kotak }).A;
  // Kamera menghadap 45 (ke dalam) berarti nomor menghadap 225 (ke luar).
  let n = L.nilaiArahNomor(z, 45); dekat(n.arahNomor, 225); assert.equal(n.sesuai, true); assert.equal(n.kode, null);
  n = L.nilaiArahNomor(z, 225); dekat(n.arahNomor, 45); assert.equal(n.sesuai, false); assert.equal(n.kode, 'P08');
  n = L.nilaiArahNomor(z, 135); dekat(n.arahNomor, 315); assert.equal(n.sesuai, true);
});

t.test('kelonggaran 15 derajat di tepi zona', () => {
  const z = L.zonaArahNomor({ titik: kotak }).A;
  assert.equal(L.nilaiArahNomor(z, 190).sesuai, true);      // nomor 10, masuk 10 derajat
  assert.equal(L.nilaiArahNomor(z, 200).sesuai, false);     // nomor 20, masuk 20 derajat
  assert.equal(L.nilaiArahNomor(z, 200, 25).sesuai, true);  // kelonggaran diatur admin
});

t.test('tanpa arah kamera atau tanpa zona: tidak dinilai', () => {
  const z = L.zonaArahNomor({ titik: kotak }).A;
  assert.equal(L.nilaiArahNomor(z, null).sesuai, null);
  assert.equal(L.nilaiArahNomor(null, 45).sesuai, null);
});

t.test('teks verifikasi stabil dan berubah bila data diubah', () => {
  const f = { pal: 'A', lat: -7.1, lon: 110.2, waktu: 1000, arahKamera: 45, jarak: 6, uid: 'BUDI-AB12' };
  assert.equal(L.teksVerifikasi(f), L.teksVerifikasi(Object.assign({}, f)));
  assert.notEqual(L.teksVerifikasi(f), L.teksVerifikasi(Object.assign({}, f, { arahKamera: 46 })));
});

t.test('kode verifikasi 8 huruf, sama untuk data sama, beda bila diubah', () => {
  const f = { pal: 'A', lat: -7.1, lon: 110.2, waktu: 1000, arahKamera: 45, jarak: 6, uid: 'BUDI-AB12' };
  assert.match(L.kodeVerifikasi(f), /^[0-9A-F]{8}$/);
  assert.equal(L.kodeVerifikasi(f), L.kodeVerifikasi(Object.assign({}, f)));
  assert.notEqual(L.kodeVerifikasi(f), L.kodeVerifikasi(Object.assign({}, f, { lat: -7.100001 })));
});

t.test('titik segaris tidak membentuk zona', () => {
  assert.deepEqual(L.zonaArahNomor({ titik: [di('A', 0, 0), di('B', 0, 50), di('C', 0, 100)] }), {});
});

t.test('poligon kosong dari admin: tidak ada zona dari urutan titik', () => {
  assert.deepEqual(L.zonaArahNomor({ titik: kotak, poligon: [] }), {});
});

t.test('dua poligon: tiap titik memakai cincinnya sendiri', () => {
  const kanan = [di('E', 200, 0), di('F', 300, 0), di('G', 300, 100)];
  const z = L.zonaArahNomor({ titik: kotak.concat(kanan), poligon: [['A', 'B', 'C', 'D'], ['E', 'F', 'G']] });
  dekat(z.A.lebar, 90); dekat(z.F.lebar, 90); dekat(z.E.lebar, 45);
});
