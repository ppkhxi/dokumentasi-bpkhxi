const t = require('node:test'), assert = require('node:assert');
const L = require('../../www/js/titik-rencana-logika.js');

t.test('jarak 0,001 derajat lintang ≈ 111 m', () => {
  assert.ok(Math.abs(L.jarak(-7, 110, -7.001, 110) - 111.2) < 0.5);
});
// Nilai acuan dari pyproj (EPSG:32749 -> EPSG:4326).
t.test('UTM 49S ke WGS84', () => {
  const p = L.utmKeWgs(412310, 9212480, 49, true);
  assert.ok(Math.abs(p.lat - -7.12389) < 0.00001, 'lat ' + p.lat);
  assert.ok(Math.abs(p.lon - 110.20589) < 0.00001, 'lon ' + p.lon);
});
t.test('CSV titik ; dengan X/Y UTM', () => {
  const r = L.bacaCsvRencana('PAL;X;Y;Keterangan\nRB.1;412310;9212480;Batas luar\n', { zonaUtm: 49, selatan: true });
  assert.equal(r.titik.length, 1); assert.equal(r.titik[0].pal, 'RB.1'); assert.equal(r.titik[0].ket, 'Batas luar');
  assert.ok(Math.abs(r.titik[0].lat - -7.12389) < 0.001);
});
t.test('CSV lat/lon koma', () => {
  const r = L.bacaCsvRencana('nama,lat,lon\nA,-7.1,110.2\n', {});
  assert.deepEqual([r.titik[0].lat, r.titik[0].lon], [-7.1, 110.2]);
});
t.test('CSV UTM tanpa zona memberi galat', () => {
  const r = L.bacaCsvRencana('PAL;X;Y\nRB.1;412310;9212480\n', {});
  assert.equal(r.titik.length, 0); assert.ok(r.galat.some(g => /zona/i.test(g)));
});
t.test('CSV tanpa kolom koordinat memberi galat', () => {
  const r = L.bacaCsvRencana('nama,foo\nA,1\n', {});
  assert.equal(r.titik.length, 0); assert.ok(r.galat.length > 0);
});
t.test('PAL ganda memberi galat', () => {
  const r = L.bacaCsvRencana('pal,lat,lon\nA,-7,110\nA,-7.1,110\n', {});
  assert.ok(r.galat.some(g => /ganda/i.test(g)));
});
t.test('CSV kosong memberi galat', () => {
  const r = L.bacaCsvRencana('', {});
  assert.equal(r.titik.length, 0); assert.ok(r.galat.length > 0);
});
