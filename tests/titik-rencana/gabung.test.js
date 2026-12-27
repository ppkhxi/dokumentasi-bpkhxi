const t = require('node:test'), assert = require('node:assert');
const L = require('../../www/js/titik-rencana-logika.js');
const rencana = {
  buffer_m: 15,
  kelompok: [{ id: 'K1', nama: 'KTH Wana', titik: ['RB.1', 'RB.2', 'RB.3'] }, { id: 'K2', nama: 'LMDH Sari', titik: ['RB.4'] }],
  titik: ['RB.1', 'RB.2', 'RB.3', 'RB.4'].map(p => ({ pal: p, lat: 0, lon: 0 }))
};
const hp1 = { id: 'DEWI', nama: 'Dewi', kelompok: 'K1', tsSync: 1000, kunjungan: { 'RB.1': { foto: [{ id: 'a', waktu: 10, kode: [] }] }, 'RB.3': { foto: [], alasan: 'Patok hilang' } } };
const hp2 = { id: 'BUDI', nama: 'Budi', kelompok: 'K1', tsSync: 2000, kunjungan: { 'RB.1': { foto: [{ id: 'b', waktu: 20, kode: ['P01'] }] }, 'RB.2': { foto: [{ id: 'c', waktu: 30, kode: [] }] } } };

t.test('gabungProgres menyatukan foto per titik dengan pelaku', () => {
  const g = L.gabungProgres([hp1, hp2]);
  assert.equal(g.kunjungan['RB.1'].foto.length, 2);
  assert.deepEqual(g.kunjungan['RB.1'].foto.map(f => f.oleh).sort(), ['Budi', 'Dewi']);
  assert.equal(L.statusTitik(g, 'RB.3').status, 'beralasan');
  assert.equal(L.statusTitik(g, 'RB.2').status, 'terfoto');
});
t.test('foto yang sama dari titipan tidak dobel', () => {
  const g = L.gabungProgres([hp1, hp1]);
  assert.equal(g.kunjungan['RB.1'].foto.length, 1);
});
t.test('titik kelompok', () => {
  assert.deepEqual(L.titikKelompok(rencana, 'K2').map(x => x.pal), ['RB.4']);
  assert.equal(L.titikKelompok(rencana, '').length, 4);
  assert.equal(L.titikKelompok({ titik: rencana.titik }, 'K1').length, 4);
});
t.test('ringkasan per kelompok', () => {
  const g = L.gabungProgres([hp1, hp2]);
  const r = L.ringkasKelompok(rencana, g, [hp1, hp2]);
  const k1 = r.find(x => x.id === 'K1');
  assert.equal(k1.selesai, 2); assert.equal(k1.total, 3); assert.equal(k1.beralasan, 1); assert.equal(k1.berkode, 1);
  assert.equal(k1.sinkronTerakhir, 2000); assert.deepEqual(k1.hp.map(h => h.nama).sort(), ['Budi', 'Dewi']);
  const k2 = r.find(x => x.id === 'K2');
  assert.equal(k2.selesai, 0); assert.equal(k2.sinkronTerakhir, null);
});
t.test('keputusan minta ulang aktif sampai ada foto baru', () => {
  const g = L.gabungProgres([hp1, hp2]);
  const kep = { titik: { 'RB.1': { status: 'minta_ulang', ts: 25, catatan: 'Buram', tenggat: '2026-12-30' } } };
  assert.equal(L.keputusanAktif(kep, g, 'RB.1').status, 'minta_ulang');
  const kep2 = { titik: { 'RB.1': { status: 'minta_ulang', ts: 15 } } };
  assert.equal(L.keputusanAktif(kep2, g, 'RB.1'), null);
  assert.equal(L.keputusanAktif({ titik: { 'RB.3': { status: 'diterima', ts: 5 } } }, g, 'RB.3').status, 'diterima');
  assert.equal(L.keputusanAktif(null, g, 'RB.3'), null);
});
t.test('jejak dipangkas per menit', () => {
  let j = [];
  j = L.tambahJejak(j, { lat: 0, lon: 0, waktu: 0 });
  j = L.tambahJejak(j, { lat: 0.0001, lon: 0, waktu: 20000 });
  j = L.tambahJejak(j, { lat: 0.0002, lon: 0, waktu: 61000 });
  assert.equal(j.length, 2);
  assert.deepEqual(j[1], [61000, 0.0002, 0]);
});

t.test('kelompok tanpa titik tidak mendapat semua titik', () => {
  const r = { titik: [{ pal: 'A' }, { pal: 'B' }], kelompok: [{ id: 'K1', nama: 'x', titik: [] }] };
  assert.equal(L.titikKelompok(r, 'K1').length, 0);
  assert.equal(L.ringkasKelompok(r, { kunjungan: {} }, [])[0].target, 0);
});

t.test('berkas progres rusak tidak menjatuhkan gabungan', () => {
  const g = L.gabungProgres([{ id: 'X', kunjungan: { A: null, B: { foto: [null, { id: 'f', waktu: 1, kode: [] }] }, C: { foto: 'rusak' } } }, null]);
  assert.equal(g.kunjungan.B.foto.length, 1);
});

t.test('foto dan alasan setelah kunci BA tidak dihitung', () => {
  const g = { kunjungan: { A: { foto: [{ id: 1, waktu: 100 }, { id: 2, waktu: 300 }] }, B: { foto: [], alasan: 'Patok hilang', alasanWaktu: 400 } } };
  const p = L.potongSetelahKunci(g, { ts: 200 });
  assert.deepEqual(p.kunjungan.A.foto.map(f => f.id), [1]);
  assert.equal(p.kunjungan.B.alasan, undefined);
  assert.equal(L.potongSetelahKunci(g, null), g);
});
