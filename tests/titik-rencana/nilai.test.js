const t = require('node:test'), assert = require('node:assert');
const L = require('../../www/js/titik-rencana-logika.js');
const M = 111194.93, di = (x, y) => ({ lat: y / M, lon: x / M });
const titik = [Object.assign({ pal: 'RB.4' }, di(0, 0)), Object.assign({ pal: 'RB.5' }, di(50, 0))];
const nilai = (x, y, akurasi) => L.nilaiFoto({ pos: Object.assign(di(x, y), { akurasi }), palDipilih: 'RB.4', titik, buffer: 15 });

t.test('di zona tanpa kode', () => { const n = nilai(0, 4, 5); assert.deepEqual(n.kode, []); assert.equal(n.wajibKet, false); });
t.test('22 m akurasi 6 = P01', () => { const n = nilai(0, 22, 6); assert.deepEqual(n.kode, ['P01']); assert.equal(n.wajibKet, false); });
t.test('22 m akurasi 9 = efektif 13, tanpa kode', () => assert.deepEqual(nilai(0, 22, 9).kode, []));
t.test('12 m akurasi 22 = P02 saja', () => assert.deepEqual(nilai(0, 12, 22).kode, ['P02']));
t.test('35 m akurasi 6 = P01 + wajib', () => { const n = nilai(0, 35, 6); assert.deepEqual(n.kode, ['P01']); assert.equal(n.wajibKet, true); });
t.test('35 m akurasi 40 = P02 + wajib (jarak mentah)', () => { const n = nilai(0, 35, 40); assert.deepEqual(n.kode, ['P02']); assert.equal(n.wajibKet, true); });
t.test('tanpa posisi = P03 + wajib', () => {
  const n = L.nilaiFoto({ pos: null, palDipilih: 'RB.4', titik, buffer: 15 });
  assert.deepEqual(n.kode, ['P03']); assert.equal(n.wajibKet, true); assert.equal(n.jarak, null);
});
t.test('lebih dekat ke titik lain = P04', () => {
  const n = nilai(42, 0, 4);
  assert.ok(n.kode.includes('P04')); assert.equal(n.lebihDekat.pal, 'RB.5');
  assert.ok(Math.abs(n.lebihDekat.jarak - 8) < 0.5);
});

const prog = { kunjungan: {
  'RB.1': { foto: [{ id: 'f2', waktu: 2, kode: [] }, { id: 'f1', waktu: 1, kode: ['P01'] }] },
  'RB.2': { foto: [{ id: 'g2', waktu: 5, kode: ['P02'] }, { id: 'g1', waktu: 3, kode: ['P01'] }] },
  'RB.3': { foto: [], alasan: 'Patok hilang' },
  'RB.4': { foto: [{ id: 'h1', waktu: 1, kode: [] }] }
} };
t.test('status terfoto + kode + foto utama tanpa kode', () => {
  const s = L.statusTitik(prog, 'RB.1');
  assert.equal(s.status, 'terfoto'); assert.equal(s.jmlFoto, 2); assert.deepEqual(s.kode, ['P01']); assert.equal(s.fotoUtama, 'f2');
});
t.test('semua berkode: foto utama paling awal', () => assert.equal(L.statusTitik(prog, 'RB.2').fotoUtama, 'g1'));
t.test('beralasan dan belum', () => {
  assert.equal(L.statusTitik(prog, 'RB.3').status, 'beralasan');
  assert.equal(L.statusTitik(prog, 'RB.9').status, 'belum');
});
t.test('ringkasan progres', () => {
  const rencana = { titik: Array.from({ length: 10 }, (_, i) => ({ pal: 'RB.' + (i + 1) })) };
  assert.deepEqual(L.ringkasProgres(rencana, prog), { selesai: 3, total: 10, persen: 30 });
});
