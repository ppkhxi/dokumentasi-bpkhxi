const t = require('node:test'), assert = require('node:assert');
const L = require('../../www/js/titik-rencana-logika.js');
function gudangMemori() {
  const m = new Map();
  return { ambil: async id => (m.has(id) ? JSON.parse(m.get(id)) : null), simpan: async r => { m.set(r.id, JSON.stringify(r)); }, m };
}
const rencana = { v: 1, versi: 'lokal', project: { nama: 'Uji' }, buffer_m: 15, titik: [{ pal: 'RB.1', lat: 0, lon: 0, ket: '' }, { pal: 'RB.2', lat: 0, lon: 0.001, ket: '' }] };

t.test('simpan dan ambil rencana per room', async () => {
  const S = L.buatPenyimpanan(gudangMemori());
  await S.simpanRencana(' patroli-a ', rencana);
  assert.equal((await S.ambilRencana('PATROLI-A')).project.nama, 'Uji');
  assert.equal(await S.ambilRencana('LAIN'), null);
});
t.test('room kosong menjadi LOKAL', async () => {
  const g = gudangMemori(), S = L.buatPenyimpanan(g);
  await S.simpanRencana('', rencana);
  assert.ok(g.m.has('tr_rencana_LOKAL'));
});
t.test('progres kosong selalu objek', async () => {
  const S = L.buatPenyimpanan(gudangMemori());
  const p = await S.ambilProgres('X');
  assert.deepEqual(p.kunjungan, {}); assert.deepEqual(p.log, []);
});
t.test('catatFoto dua kali di titik sama', async () => {
  const S = L.buatPenyimpanan(gudangMemori());
  await S.catatFoto('A', 'RB.1', { id: 'f1', waktu: 1, kode: [] });
  await S.catatFoto('A', 'RB.1', { id: 'f2', waktu: 2, kode: ['P01'] });
  const p = await S.ambilProgres('A');
  assert.equal(p.kunjungan['RB.1'].foto.length, 2);
  assert.equal(L.statusTitik(p, 'RB.1').status, 'terfoto');
});
t.test('progres room A tidak terlihat di room B', async () => {
  const S = L.buatPenyimpanan(gudangMemori());
  await S.catatFoto('A', 'RB.1', { id: 'f1', waktu: 1, kode: [] });
  assert.deepEqual((await S.ambilProgres('B')).kunjungan, {});
});
t.test('catatAlasan', async () => {
  const S = L.buatPenyimpanan(gudangMemori());
  await S.catatAlasan('A', 'RB.2', 'Patok hilang', 'tidak ada bekas');
  const p = await S.ambilProgres('A');
  assert.equal(L.statusTitik(p, 'RB.2').status, 'beralasan');
  assert.equal(p.kunjungan['RB.2'].alasanKet, 'tidak ada bekas');
});
t.test('pindahFoto memindahkan dan mencatat log', async () => {
  const S = L.buatPenyimpanan(gudangMemori());
  await S.catatFoto('A', 'RB.1', { id: 'f1', waktu: 1, kode: ['P04'] });
  await S.pindahFoto('A', 'f1', 'RB.1', 'RB.2');
  const p = await S.ambilProgres('A');
  assert.equal(p.kunjungan['RB.1'].foto.length, 0);
  assert.equal(p.kunjungan['RB.2'].foto[0].id, 'f1');
  assert.equal(p.log[0].aksi, 'pindah'); assert.equal(p.log[0].dari, 'RB.1'); assert.equal(p.log[0].ke, 'RB.2');
});
t.test('perbaruiFoto mengubah keterangan', async () => {
  const S = L.buatPenyimpanan(gudangMemori());
  await S.catatFoto('A', 'RB.1', { id: 'f1', waktu: 1, kode: ['P01'] });
  await S.perbaruiFoto('A', 'RB.1', 'f1', { ket: 'Kanopi lebat' });
  assert.equal((await S.ambilProgres('A')).kunjungan['RB.1'].foto[0].ket, 'Kanopi lebat');
});
