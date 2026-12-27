const t = require('node:test'), assert = require('node:assert');
const L = require('../../www/js/titik-rencana-logika.js');
const M = 111194.93; // meter per derajat di khatulistiwa (R 6371008,8)
const di = (x, y) => ({ lat: y / M, lon: x / M });
const A = Object.assign({ pal: 'A' }, di(0, 0)), B = Object.assign({ pal: 'B' }, di(50, 0));
let jam = 0;
const fix = (x, y, o) => Object.assign({ akurasi: 4, kecepatan: 0, waktu: (jam += 1000), mock: false }, di(x, y), o || {});
const kirim = (p, n, x, y, o) => { let k; for (let i = 0; i < n; i++) k = p.masukkan(fix(x, y, o)); return k; };

t.test('masuk zona setelah 3 bacaan', () => {
  const p = new L.PelacakZona([A, B], { buffer: 15 });
  let k = kirim(p, 2, 2, 0);
  assert.equal(k.diZona, false); assert.equal(k.menstabilkan, 2);
  k = p.masukkan(fix(2, 0));
  assert.equal(k.diZona, true); assert.equal(k.pal, 'A');
});
t.test('tidak keluar di 17 m (margin 5 m)', () => {
  const p = new L.PelacakZona([A, B], { buffer: 15 });
  kirim(p, 3, 0, 0);
  const k = kirim(p, 3, 0, 17);
  assert.equal(k.diZona, true);
});
t.test('keluar di 21 m setelah 3 bacaan', () => {
  const p = new L.PelacakZona([A, B], { buffer: 15 });
  kirim(p, 3, 0, 0);
  let k = kirim(p, 2, 0, 21, { kecepatan: 1.5 });
  assert.equal(k.diZona, true);
  k = p.masukkan(fix(0, 21, { kecepatan: 1.5 }));
  assert.equal(k.diZona, false);
});
t.test('pindah ke B bila B lebih dekat >3 m selama 3 bacaan', () => {
  const p = new L.PelacakZona([A, B], { buffer: 30 });
  kirim(p, 3, 20, 0, { kecepatan: 1.5 });
  assert.equal(p.masukkan(fix(20, 0, { kecepatan: 1.5 })).pal, 'A');
  const k = kirim(p, 6, 32, 0, { kecepatan: 1.5 });
  assert.equal(k.diZona, true); assert.equal(k.pal, 'B');
});
t.test('prioritas titik belum difoto bila zona bertumpuk', () => {
  const C = Object.assign({ pal: 'C' }, di(20, 0));
  const p = new L.PelacakZona([A, C], { buffer: 15 });
  p.aturSelesai(new Set(['A']));
  const k = kirim(p, 3, 9, 0);
  assert.equal(k.pal, 'C');
});
t.test('penghalus memperkecil akurasi saat diam', () => {
  const p = new L.PelacakZona([A], { buffer: 15 });
  let k;
  [[8, 0], [-8, 0], [0, 8], [0, -8], [5, 5], [-5, -5], [5, -5], [-5, 5], [2, 0], [0, 2]].forEach(([x, y]) => { k = p.masukkan(fix(x, y, { akurasi: 10 })); });
  assert.ok(k.halus.akurasi < 10, 'akurasi halus ' + k.halus.akurasi);
  assert.ok(L.jarak(k.halus.lat, k.halus.lon, 0, 0) < 3);
});
t.test('menuju titik terdekat di luar zona', () => {
  const p = new L.PelacakZona([A, B], { buffer: 15 });
  const k = p.masukkan(fix(-42, 0));
  assert.equal(k.diZona, false); assert.equal(k.menuju.pal, 'A');
  assert.ok(Math.abs(k.menuju.jarak - 42) < 0.5);
});
t.test('menuju mengutamakan titik belum difoto', () => {
  const p = new L.PelacakZona([A, B], { buffer: 15 });
  p.aturSelesai(new Set(['A']));
  assert.equal(p.masukkan(fix(-42, 0)).menuju.pal, 'B');
});
t.test('lokasi tiruan diteruskan', () => {
  const p = new L.PelacakZona([A], { buffer: 15 });
  assert.equal(p.masukkan(fix(0, 0, { mock: true })).mock, true);
});
t.test('tanpa titik tidak galat', () => {
  const p = new L.PelacakZona([], { buffer: 15 });
  const k = p.masukkan(fix(0, 0));
  assert.equal(k.diZona, false); assert.equal(k.menuju, null);
});
