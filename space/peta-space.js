/* spacedkpoint — Peta (versi desktop dari "Peta Offline" APK dkpoint).
 * Mesin peta MapLibre GL JS, sama dengan APK. Yang disamakan:
 *  - Peta dasar: kosong / OpenStreetMap / Google Satelit / Google Hybrid + paket PMTiles (berkas lokal).
 *  - Tanda silang di tengah + kartu koordinat DD dan UTM.
 *  - Bilah bawah: Lapisan, Alat, Digitasi, Label, Ukur.
 *  - Lapisan: KML/KMZ, GeoJSON, Shapefile (impor & dari folder <ROOM>/_peta di MEGA),
 *    simbologi (satu warna / kategori / bertingkat / warna dari file), label ON/OFF + kolom + skala.
 *  - Lapisan kerja (digitasi): satu lapisan berisi banyak objek, atribut, hanya pembuat yang bisa mengubah.
 *  - Peta kerja raster (JPG/PNG/PDF/GeoPDF) dengan geser/skala/simpan posisi.
 *  - Titik foto geotag dalam cluster.
 * Data di MEGA: <ROOM>/_peta/*.kml|*.geojson, kerja_*.geojson, <berkas>.gaya.json, raster_*.json + gambar.
 */
(function () {
  'use strict';

  const PRI = '#0A56D0', INK = '#14213D', T2 = '#56627A', SNAP = '#E91E63', FOTO = '#7B1FA2', LATAR = '#EEF2EA';
  const PILIHAN = ['#0A56D0', '#1E8E3E', '#E37400', '#D93025', '#7B1FA2', '#00838F', '#5D4037', '#F9AB00',
    '#E91E63', '#3949AB', '#7CB342', '#00ACC1', '#8D6E63', '#546E7A', '#212121', '#FFFFFF'];
  const KATEGORI = ['#1E8E3E', '#E37400', '#D93025', '#0A56D0', '#7B1FA2', '#00838F', '#F9AB00', '#E91E63', '#5D4037',
    '#3949AB', '#7CB342', '#00ACC1', '#8D6E63', '#546E7A', '#C0CA33'];
  const RAMP = {
    'Hijau ke Merah': ['#1A9850', '#FEE08B', '#D73027'], 'Kuning ke Merah': ['#FFFFB2', '#FD8D3C', '#BD0026'],
    'Biru muda ke Biru tua': ['#DEEBF7', '#6BAED6', '#08306B'], 'Hijau muda ke Hijau tua': ['#E5F5E0', '#74C476', '#00441B'],
    'Coklat ke Hijau': ['#8C510A', '#F6E8C3', '#01665E']
  };
  const ABU = '#9E9E9E', MAKS_KAT = 60;
  const DASAR = {
    kosong: { nama: 'Tanpa peta dasar' },
    osm: { nama: 'OpenStreetMap', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], max: 19, atr: '© OpenStreetMap' },
    gsat: { nama: 'Google Satelit', tiles: [0, 1, 2, 3].map(i => `https://mt${i}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}`), max: 20, atr: 'Citra © Google' },
    ghib: { nama: 'Google Hybrid', tiles: [0, 1, 2, 3].map(i => `https://mt${i}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}`), max: 20, atr: 'Peta © Google' }
  };
  const SKEMA_BAKU = [
    { nama: 'Nama', tipe: 'teks', wajib: true },
    { nama: 'Kondisi', tipe: 'pilihan', wajib: false, opsi: ['Baik', 'Rusak', 'Hilang', 'Lainnya'] },
    { nama: 'Keterangan', tipe: 'teks', wajib: false }
  ];
  const SKALA = [['Selalu', 0], ['1:100.000', 11], ['1:50.000', 12], ['1:25.000', 13], ['1:10.000', 14], ['1:5.000', 15]];

  /* ---------------- util geo ---------------- */
  const R = 6371008.8, rad = d => d * Math.PI / 180;
  function jarak(a, b) {
    const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function luas(ring) {
    if (ring.length < 3) return 0;
    let s = 0;
    for (let i = 0; i < ring.length; i++) {
      const p1 = ring[i], p2 = ring[(i + 1) % ring.length];
      s += rad(p2[0] - p1[0]) * (2 + Math.sin(rad(p1[1])) + Math.sin(rad(p2[1])));
    }
    return Math.abs(s * R * R / 2);
  }
  const teksJarak = m => m >= 1000 ? (m / 1000).toFixed(2).replace('.', ',') + ' km' : Math.round(m) + ' m';
  const teksLuas = m2 => m2 >= 10000 ? (m2 / 10000).toFixed(2).replace('.', ',') + ' ha' : Math.round(m2) + ' m²';
  function keUtm(lat, lon) {
    const zona = Math.floor((lon + 180) / 6) + 1, a = 6378137, f = 1 / 298.257223563, k0 = 0.9996;
    const e2 = f * (2 - f), ep2 = e2 / (1 - e2), lon0 = rad((zona - 1) * 6 - 180 + 3);
    const φ = rad(lat), N = a / Math.sqrt(1 - e2 * Math.sin(φ) ** 2), T = Math.tan(φ) ** 2, C = ep2 * Math.cos(φ) ** 2;
    const A = Math.cos(φ) * (rad(lon) - lon0);
    const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * φ - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * φ)
      + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * φ) - (35 * e2 ** 3 / 3072) * Math.sin(6 * φ));
    const x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T ** 2 + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
    let y = k0 * (M + N * Math.tan(φ) * (A ** 2 / 2 + (5 - T + 9 * C + 4 * C ** 2) * A ** 4 / 24 + (61 - 58 * T + T ** 2 + 600 * C - 330 * ep2) * A ** 6 / 720));
    if (lat < 0) y += 10000000;
    return { zona, hemi: lat < 0 ? 'S' : 'N', x, y };
  }
  function dariUtm(zona, hemi, x, y) {
    const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
    const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    x -= 500000; if (hemi === 'S') y -= 10000000;
    const M = y / k0, mu = M / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256));
    const φ1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
      + (151 * e1 ** 3 / 96) * Math.sin(6 * mu);
    const N1 = a / Math.sqrt(1 - e2 * Math.sin(φ1) ** 2), T1 = Math.tan(φ1) ** 2, C1 = ep2 * Math.cos(φ1) ** 2;
    const R1 = a * (1 - e2) / (1 - e2 * Math.sin(φ1) ** 2) ** 1.5, D = x / (N1 * k0);
    const lat = φ1 - (N1 * Math.tan(φ1) / R1) * (D ** 2 / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 ** 2 - 9 * ep2) * D ** 4 / 24
      + (61 + 90 * T1 + 298 * C1 + 45 * T1 ** 2 - 252 * ep2 - 3 * C1 ** 2) * D ** 6 / 720);
    const lon = (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 ** 2 + 8 * ep2 + 24 * T1 ** 2) * D ** 5 / 120) / Math.cos(φ1);
    return [(zona - 1) * 6 - 180 + 3 + lon * 180 / Math.PI, lat * 180 / Math.PI];
  }
  function batasFc(fc) {
    let b = null;
    const tambah = c => { if (typeof c[0] === 'number') { if (!b) b = [c[0], c[1], c[0], c[1]]; else { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } } else c.forEach(tambah); };
    (fc.features || []).forEach(f => f.geometry && tambah(f.geometry.coordinates));
    return b;
  }
  function gradasi(r, t) {
    const h = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
    if (r.length === 1) return r[0];
    const x = Math.max(0, Math.min(1, t)) * (r.length - 1), i = Math.min(r.length - 2, Math.floor(x)), f = x - i;
    const a = h(r[i]), b = h(r[i + 1]);
    return '#' + a.map((v, k) => Math.round(v + (b[k] - v) * f).toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const angkaDari = v => { const n = Number(String(v).trim().replace(',', '.')); return String(v).trim() !== '' && isFinite(n) ? n : null; };
  const teksAngka = d => Number.isInteger(d) ? String(d) : d.toFixed(2);

  /* ---------------- KML / KMZ -> GeoJSON (warna KML dibawa ke _warna/_tepi) ---------------- */
  function warnaKml(s) {
    const h = (s || '').trim().replace('#', '');
    if (!/^[0-9a-f]{8}$/i.test(h)) return null;
    return { warna: ('#' + h.slice(6, 8) + h.slice(4, 6) + h.slice(2, 4)).toUpperCase(), alpha: parseInt(h.slice(0, 2), 16) / 255 };
  }
  function kmlKeGeojson(teks) {
    const doc = new DOMParser().parseFromString(teks, 'text/xml');
    const gaya = {};
    doc.querySelectorAll('Style[id]').forEach(st => {
      const g = {};
      const ln = st.querySelector('LineStyle color'), po = st.querySelector('PolyStyle color'), ic = st.querySelector('IconStyle color');
      const lw = st.querySelector('LineStyle width'), pf = st.querySelector('PolyStyle fill');
      if (ln) g.garis = warnaKml(ln.textContent); if (po) g.isi = warnaKml(po.textContent); if (ic) g.ikon = warnaKml(ic.textContent);
      if (lw) g.lebar = Number(lw.textContent); if (pf && pf.textContent.trim() === '0') g.tanpaIsi = true;
      gaya['#' + st.getAttribute('id')] = g;
    });
    doc.querySelectorAll('StyleMap[id]').forEach(sm => {
      const p = [...sm.querySelectorAll('Pair')].find(x => (x.querySelector('key') || {}).textContent === 'normal');
      const u = p && p.querySelector('styleUrl'); if (u) gaya['#' + sm.getAttribute('id')] = gaya[u.textContent.trim()] || {};
    });
    const koord = el => (el ? el.textContent.trim().split(/\s+/) : []).map(c => c.split(',').map(Number))
      .filter(a => a.length >= 2 && isFinite(a[0]) && isFinite(a[1])).map(a => [a[0], a[1]]);
    const fitur = [];
    doc.querySelectorAll('Placemark').forEach(pm => {
      const pr = {};
      const nm = pm.querySelector(':scope > name'); if (nm) pr.name = nm.textContent.trim();
      const ds = pm.querySelector(':scope > description'); if (ds) { const t = ds.textContent.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); if (t) pr.description = t.slice(0, 500); }
      pm.querySelectorAll('ExtendedData Data').forEach(d => { const v = d.querySelector('value'); if (d.getAttribute('name')) pr[d.getAttribute('name')] = v ? v.textContent : ''; });
      pm.querySelectorAll('ExtendedData SimpleData').forEach(d => { if (d.getAttribute('name')) pr[d.getAttribute('name')] = d.textContent; });
      const su = pm.querySelector('styleUrl'), g = su ? gaya[su.textContent.trim()] : null;
      const tambah = (geom, jenis) => {
        const p = Object.assign({}, pr);
        if (g) {
          const w = jenis === 'Point' ? (g.ikon || g.garis) : jenis === 'Polygon' ? (g.isi || g.garis) : g.garis;
          if (w) p._warna = w.warna;
          if (jenis === 'Polygon' && g.garis) p._tepi = g.garis.warna;
        }
        fitur.push({ type: 'Feature', properties: p, geometry: geom });
      };
      pm.querySelectorAll('Point').forEach(p => { const c = koord(p.querySelector('coordinates'))[0]; if (c) tambah({ type: 'Point', coordinates: c }, 'Point'); });
      pm.querySelectorAll('LineString').forEach(l => { const c = koord(l.querySelector('coordinates')); if (c.length > 1) tambah({ type: 'LineString', coordinates: c }, 'LineString'); });
      pm.querySelectorAll('Polygon').forEach(pg => {
        const luar = koord(pg.querySelector('outerBoundaryIs coordinates'));
        const dalam = [...pg.querySelectorAll('innerBoundaryIs coordinates')].map(koord).filter(r => r.length > 2);
        if (luar.length > 2) tambah({ type: 'Polygon', coordinates: [luar].concat(dalam) }, 'Polygon');
      });
    });
    return { type: 'FeatureCollection', features: fitur };
  }
  async function kmzKeGeojson(buf) {
    if (!window.JSZip) throw new Error('Pustaka ZIP (js/jszip.min.js) gagal dimuat.');
    const zip = await JSZip.loadAsync(buf);
    const f = Object.values(zip.files).find(x => /\.kml$/i.test(x.name));
    if (!f) throw new Error('KMZ tidak berisi berkas .kml.');
    return kmlKeGeojson(await f.async('string'));
  }
  function geojsonDariTeks(teks) {
    const g = JSON.parse(teks);
    if (g.type === 'FeatureCollection') return g;
    if (g.type === 'Feature') return { type: 'FeatureCollection', features: [g] };
    if (g.type && g.coordinates) return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: g }] };
    throw new Error('Bukan GeoJSON.');
  }
  function jenisFc(fc) {
    const t = new Set((fc.features || []).map(f => f.geometry && f.geometry.type.replace('Multi', '')));
    if (t.size === 1) return { Point: 'titik', LineString: 'garis', Polygon: 'poligon' }[[...t][0]] || 'campuran';
    return t.size ? 'campuran' : 'kosong';
  }
  function kolomFc(fc) {
    const k = new Set();
    (fc.features || []).slice(0, 500).forEach(f => Object.keys(f.properties || {}).forEach(x => { if (x[0] !== '_') k.add(x); }));
    return [...k];
  }

  /* ---------------- simbologi -> ekspresi MapLibre ---------------- */
  function exWarna(g) {
    const tunggal = g.warna || PRI, f = g.field;
    if (g.tipe === 'kategori' && f && g.kat && Object.keys(g.kat).length) {
      const a = ['match', ['to-string', ['get', f]]];
      Object.entries(g.kat).forEach(([k, w]) => a.push(k, w));
      a.push(g.lain || ABU); return a;
    }
    if (g.tipe === 'bertingkat' && f && g.kelas && g.kelas.length) {
      const a = ['step', ['to-number', ['get', f], g.kelas[0].min - 1], g.kelas[0].warna];
      g.kelas.slice(1).forEach(k => a.push(k.min, k.warna)); return a;
    }
    if (g.tipe === 'asli') return ['case', ['has', '_warna'], ['to-color', ['get', '_warna']], tunggal];
    return tunggal;
  }
  function exTepi(g, utama) {
    if (g.tipe === 'asli') return ['case', ['has', '_tepi'], ['to-color', ['get', '_tepi']], g.tepi || utama];
    return g.tepi || utama;
  }
  function buatKategori(fc, f, lama) {
    const hit = new Map();
    fc.features.forEach(x => { const v = String((x.properties || {})[f] ?? ''); hit.set(v, (hit.get(v) || 0) + 1); });
    const urut = [...hit.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAKS_KAT);
    const o = {}; urut.forEach(([v], i) => { o[v] = (lama && lama[v]) || KATEGORI[i % KATEGORI.length]; });
    return { kat: o, hit: Object.fromEntries(urut) };
  }
  function buatKelas(fc, f, n, metode, ramp) {
    const a = fc.features.map(x => angkaDari((x.properties || {})[f])).filter(v => v != null).sort((p, q) => p - q);
    if (!a.length) return [];
    const lo = a[0], hi = a[a.length - 1], batas = [lo];
    if (hi === lo) batas.push(hi);
    else if (metode === 'kuantil') { for (let i = 1; i < n; i++) batas.push(a[Math.min(a.length - 1, Math.floor(a.length * i / n))]); batas.push(hi); }
    else { for (let i = 1; i < n; i++) batas.push(lo + (hi - lo) * i / n); batas.push(hi); }
    const u = [...new Set(batas)], j = Math.max(1, u.length - 1), out = [];
    for (let i = 0; i < j; i++) out.push({ min: u[i], max: u[i + 1] ?? u[i], warna: gradasi(RAMP[ramp] || RAMP['Hijau ke Merah'], j === 1 ? 0 : i / (j - 1)) });
    return out;
  }

  /* ================================================================== */
  window.PetaSpace = function (api) {
    const { S, $, esc, status } = api;
    let peta = null, siap = false, dasar = localStorage.getItem('space_dasar') || 'osm', paket = null;
    let labelSemua = true, mode = null, draft = [], lapDigit = null, popup = null, editObjek = null;
    let geser = null, seretAwal = null;
    S.kml = S.kml || []; S.raster = S.raster || [];
    async function tulisTeks(folder, nama, teks) {
      const lama = (folder.children || []).find(x => !x.directory && x.name === nama);
      const node = await api.unggahNode(folder, nama, new TextEncoder().encode(teks));
      if (lama) { try { await lama.delete(true); } catch (_) {} }
      return node;
    }
    const saya = () => S.demo ? 'Mode demo' : ((S.storage && (S.storage.name || S.storage.email)) || 'Admin');

    /* ---------- tata letak ---------- */
    const wadah = $('vPeta');
    wadah.innerHTML = `
      <div class="pv">
        <div class="pv-peta">
          <div id="peta"></div>
          <div class="pv-silang" id="pvSilang"><i></i><i></i></div>
          <div class="pv-kartu" id="pvKartu">
            <div class="pv-kartu-dd" id="pvDD">-</div>
            <div class="pv-kartu-utm" id="pvUTM">-</div>
            <div class="pv-kartu-kursor" id="pvKursor"></div>
            <div class="pv-atr" id="pvAtr"></div>
          </div>
          <div class="pv-mode" id="pvMode" hidden></div>
          <nav class="pv-nav" id="pvNav">
            <button data-n="lapisan" class="aktif">Lapisan</button>
            <button data-n="alat">Alat</button>
            <button data-n="digitasi" class="pv-utama">Digitasi</button>
            <button data-n="label" id="pvNavLabel">Label ON</button>
            <button data-n="ukur">Ukur</button>
          </nav>
        </div>
        <aside class="pv-panel" id="pvPanel"></aside>
      </div>
      <input type="file" id="pvFileVektor" accept=".kml,.kmz,.geojson,.json,.zip,.shp,.dbf,.prj,.cpg" multiple hidden>
      <input type="file" id="pvFileRaster" accept=".jpg,.jpeg,.png,.pdf" hidden>
      <input type="file" id="pvFilePaket" accept=".pmtiles" hidden>`;

    function gayaAwal() {
      const sumber = {}, lapis = [{ id: 'latar', type: 'background', paint: { 'background-color': LATAR } }];
      Object.entries(DASAR).forEach(([k, d]) => {
        if (!d.tiles) return;
        sumber['dasar-' + k] = { type: 'raster', tiles: d.tiles, tileSize: 256, maxzoom: d.max, attribution: d.atr };
        lapis.push({ id: 'dasar-' + k, type: 'raster', source: 'dasar-' + k, layout: { visibility: k === dasar ? 'visible' : 'none' } });
      });
      lapis.push({ id: 'jangkar-paket', type: 'background', paint: { 'background-opacity': 0 } });
      lapis.push({ id: 'jangkar-raster', type: 'background', paint: { 'background-opacity': 0 } });
      lapis.push({ id: 'jangkar-data', type: 'background', paint: { 'background-opacity': 0 } });
      return { version: 8, glyphs: new URL('glyphs/{fontstack}/{range}.pbf', location.href).href.replace('%7Bfontstack%7D', '{fontstack}').replace('%7Brange%7D', '{range}'), sources: sumber, layers: lapis };
    }

    function buatPeta() {
      if (window.pmtiles && !buatPeta.proto) { buatPeta.proto = new pmtiles.Protocol(); maplibregl.addProtocol('pmtiles', buatPeta.proto.tile); }
      peta = new maplibregl.Map({ container: 'peta', style: gayaAwal(), center: [110.4, -7.8], zoom: 9, attributionControl: false, dragRotate: false, pitchWithRotate: false });
      peta.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: false }), 'top-right');
      peta.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
      // 'style.load' (bukan 'load'): tidak menunggu tile online, jadi tetap jalan tanpa internet
      peta.once('style.load', () => {
        siapkanSumberTetap(); siap = true;
        perbaruiKartu(); gambarFoto(); muatDaftar();
      });
      peta.on('move', perbaruiKartu);
      peta.on('mousemove', e => { const l = e.lngLat; $('pvKursor').textContent = 'Kursor ' + l.lat.toFixed(6) + ', ' + l.lng.toFixed(6); if (mode) gambarDraft(e.lngLat); });
      peta.on('mouseout', () => { $('pvKursor').textContent = ''; });
      peta.on('click', klikPeta);
      peta.on('dblclick', e => { if (mode === 'digit' || mode === 'ukur') { e.preventDefault(); if (mode === 'digit') selesaiGambar(); } });
      pasangSeretRaster();
      document.addEventListener('keydown', e => {
        if (S.tab !== 'peta' || /INPUT|TEXTAREA|SELECT/.test((e.target || {}).tagName || '')) return;
        if (e.key === 'Escape' && mode) batalMode();
        if (e.key === 'Enter' && mode === 'digit') selesaiGambar();
        if ((e.key === 'Backspace' || (e.ctrlKey && e.key === 'z')) && mode && draft.length) { e.preventDefault(); draft.pop(); gambarDraft(); perbaruiPilMode(); }
      });
    }

    function siapkanSumberTetap() {
      peta.addSource('foto', { type: 'geojson', data: fcKosong(), cluster: true, clusterRadius: 48, clusterMaxZoom: 16 });
      peta.addLayer({ id: 'foto-cl', type: 'circle', source: 'foto', filter: ['has', 'point_count'], paint: {
        'circle-color': FOTO, 'circle-opacity': 0.9, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2,
        'circle-radius': ['step', ['get', 'point_count'], 14, 10, 18, 50, 24] } });
      peta.addLayer({ id: 'foto-cl-n', type: 'symbol', source: 'foto', filter: ['has', 'point_count'], layout: {
        'text-field': ['to-string', ['get', 'point_count']], 'text-font': ['NotoSans-Medium'], 'text-size': 13, 'text-allow-overlap': true },
        paint: { 'text-color': '#fff' } });
      peta.addLayer({ id: 'foto-pt', type: 'circle', source: 'foto', filter: ['!', ['has', 'point_count']], paint: {
        'circle-color': FOTO, 'circle-radius': 7, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } });
      peta.addSource('draft', { type: 'geojson', data: fcKosong() });
      peta.addLayer({ id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': SNAP, 'fill-opacity': 0.15 } });
      peta.addLayer({ id: 'draft-line', type: 'line', source: 'draft', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': SNAP, 'line-width': 3, 'line-dasharray': [2, 1.5] } });
      peta.addLayer({ id: 'draft-pt', type: 'circle', source: 'draft', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': '#fff', 'circle-radius': 6, 'circle-stroke-color': SNAP, 'circle-stroke-width': 2.5 } });
      peta.addSource('draft-lbl', { type: 'geojson', data: fcKosong() });
      peta.addLayer({ id: 'draft-lbl', type: 'symbol', source: 'draft-lbl', layout: { 'text-field': ['get', 't'], 'text-font': ['NotoSans-Medium'], 'text-size': 13,
        'text-offset': ['case', ['==', ['get', 'v'], true], ['literal', [0, -1.3]], ['literal', [0, 0]]], 'text-allow-overlap': true, 'text-ignore-placement': true },
        paint: { 'text-color': INK, 'text-halo-color': '#fff', 'text-halo-width': 2.2 } });
      peta.addSource('cari', { type: 'geojson', data: fcKosong() });
      peta.addLayer({ id: 'cari-pt', type: 'circle', source: 'cari', paint: { 'circle-color': SNAP, 'circle-radius': 8, 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
      ['foto-cl', 'foto-pt'].forEach(id => { peta.on('mouseenter', id, () => peta.getCanvas().style.cursor = 'pointer'); peta.on('mouseleave', id, () => peta.getCanvas().style.cursor = ''); });
    }
    const fcKosong = () => ({ type: 'FeatureCollection', features: [] });

    /* ---------- kartu koordinat ---------- */
    function perbaruiKartu() {
      if (!peta) return;
      const c = peta.getCenter(), u = keUtm(c.lat, c.lng);
      $('pvDD').textContent = c.lat.toFixed(6) + ', ' + c.lng.toFixed(6);
      $('pvUTM').textContent = 'UTM ' + u.zona + u.hemi + '  ' + Math.round(u.x) + ' mT  ' + Math.round(u.y) + ' mU';
      $('pvAtr').textContent = dasar === 'kosong' ? (paket ? 'Paket: ' + paket.nama : '') : DASAR[dasar].atr + (paket ? ' · Paket: ' + paket.nama : '');
    }

    /* ---------- peta dasar ---------- */
    function aturDasar(k) {
      dasar = k; localStorage.setItem('space_dasar', k);
      Object.keys(DASAR).forEach(x => { if (DASAR[x].tiles) peta.setLayoutProperty('dasar-' + x, 'visibility', x === k ? 'visible' : 'none'); });
      perbaruiKartu();
    }
    async function pasangPaket(file) {
      if (!window.pmtiles) { status('Pustaka PMTiles gagal dimuat.', true); return; }
      hapusPaket();
      const p = new pmtiles.PMTiles(new pmtiles.FileSource(file));
      buatPeta.proto.add(p);
      const h = await p.getHeader(), url = 'pmtiles://' + p.source.getKey();
      const lapisId = [];
      if (h.tileType === 1) {
        const meta = await p.getMetadata().catch(() => ({}));
        const ada = new Set((meta.vector_layers || []).map(v => v.id));
        peta.addSource('paket', { type: 'vector', url });
        const tambah = (id, type, sl, paint, layout, minz) => { if (ada.size && !ada.has(sl)) return; peta.addLayer(Object.assign({ id, type, source: 'paket', 'source-layer': sl, paint }, layout ? { layout } : {}, minz ? { minzoom: minz } : {}), 'jangkar-paket'); lapisId.push(id); };
        tambah('pk-earth', 'fill', 'earth', { 'fill-color': '#f4f1ea' });
        ['landcover', 'landuse'].forEach(s => tambah('pk-' + s, 'fill', s, { 'fill-color': s === 'landcover' ? '#dbe8cf' : '#e6edd9', 'fill-opacity': 0.7 }));
        tambah('pk-ww', 'line', 'waterway', { 'line-color': '#9cc3e6', 'line-width': 1.2 });
        tambah('pk-water', 'fill', 'water', { 'fill-color': '#a8cbe8' });
        ['buildings', 'building'].forEach(s => tambah('pk-' + s, 'fill', s, { 'fill-color': '#ddd6cc' }, null, 14));
        ['roads', 'transportation'].forEach(s => { tambah('pk-' + s + '-c', 'line', s, { 'line-color': '#cdc5b4', 'line-width': 3 }); tambah('pk-' + s, 'line', s, { 'line-color': '#fff', 'line-width': 2 }); });
        ['boundaries', 'boundary'].forEach(s => tambah('pk-' + s, 'line', s, { 'line-color': '#8e7cc3', 'line-width': 1.2, 'line-dasharray': [3, 2] }));
        ['places', 'place'].forEach(s => tambah('pk-' + s, 'symbol', s, { 'text-color': '#333', 'text-halo-color': '#fff', 'text-halo-width': 1.5 },
          { 'text-field': ['get', 'name'], 'text-font': ['NotoSans-Medium'], 'text-size': 12 }));
        if (!lapisId.length) (meta.vector_layers || []).forEach((v, i) => tambah('pk-v' + i, 'line', v.id, { 'line-color': '#8a8a8a', 'line-width': 1 }));
      } else {
        peta.addSource('paket', { type: 'raster', url, tileSize: 256 });
        peta.addLayer({ id: 'pk-raster', type: 'raster', source: 'paket' }, 'jangkar-paket'); lapisId.push('pk-raster');
      }
      paket = { nama: file.name, lapisId, ukuran: file.size, vektor: h.tileType === 1 };
      peta.fitBounds([[h.minLon, h.minLat], [h.maxLon, h.maxLat]], { padding: 30, maxZoom: 15 });
      perbaruiKartu(); status('Paket peta ' + file.name + ' dipasang (hanya di komputer ini).');
      if (panelAktif === 'lapisan') panelLapisan();
    }
    function hapusPaket() {
      if (!paket) return;
      paket.lapisId.forEach(id => { if (peta.getLayer(id)) peta.removeLayer(id); });
      if (peta.getSource('paket')) peta.removeSource('paket');
      paket = null; perbaruiKartu();
    }

    /* ---------- foto ---------- */
    function gambarFoto() {
      if (!siap) return;
      const fitur = api.tersaring().filter(r => r.lat != null && r.lon != null).map(r => ({ type: 'Feature',
        properties: { k: r.key, room: r.room || '', no: r.no == null ? '' : String(r.no), petugas: r.petugas || '', catatan: r.catatan || '', th: r.th || '', ts: r.ts || 0 },
        geometry: { type: 'Point', coordinates: [r.lon, r.lat] } }));
      peta.getSource('foto').setData({ type: 'FeatureCollection', features: fitur });
      if (fitur.length && !S.sudahZoom) {
        const b = batasFc({ features: fitur });
        if (b) { peta.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 60, maxZoom: 16, duration: 0 }); S.sudahZoom = true; }
      }
      if (panelAktif === 'lapisan') panelLapisan();
    }
    let fotoTampil = true;

    /* ---------- lapisan vektor ---------- */
    function gayaBaku(k, i) { return { tipe: k.asliAda ? 'asli' : 'tunggal', warna: PILIHAN[i % 6], isi: 0.25, lebar: k.jenis === 'garis' ? 3.5 : 2, ukuran: 7, putus: false }; }
    function lapisId(k) { return ['f', 'l', 'p', 't'].map(x => 'V' + k.id + '-' + x); }

    function gambarLapisan(k) {
      if (!siap || !k.gj) return;
      const sid = 'V' + k.id, g = k.gaya, lb = k.label;
      if (!peta.getSource(sid)) {
        peta.addSource(sid, { type: 'geojson', data: k.gj, promoteId: '_uuid' });
        peta.addLayer({ id: sid + '-f', type: 'fill', source: sid, filter: ['==', ['geometry-type'], 'Polygon'], paint: {} }, 'jangkar-data');
        peta.addLayer({ id: sid + '-l', type: 'line', source: sid, filter: ['!=', ['geometry-type'], 'Point'], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: {} }, 'jangkar-data');
        peta.addLayer({ id: sid + '-p', type: 'circle', source: sid, filter: ['==', ['geometry-type'], 'Point'], paint: {} }, 'jangkar-data');
        peta.addLayer({ id: sid + '-t', type: 'symbol', source: sid, layout: { 'text-font': ['NotoSans-Medium'], 'text-optional': true }, paint: { 'text-color': INK, 'text-halo-color': '#fff', 'text-halo-width': 1.8 } }, 'jangkar-data');
        [sid + '-f', sid + '-l', sid + '-p'].forEach(id => { peta.on('mouseenter', id, () => { if (!mode) peta.getCanvas().style.cursor = 'pointer'; }); peta.on('mouseleave', id, () => { if (!mode) peta.getCanvas().style.cursor = ''; }); });
      } else peta.getSource(sid).setData(k.gj);
      const vis = k.aktif ? 'visible' : 'none', w = exWarna(g), opa = k.opa ?? 1;
      peta.setLayoutProperty(sid + '-f', 'visibility', vis);
      peta.setLayoutProperty(sid + '-l', 'visibility', vis);
      peta.setLayoutProperty(sid + '-p', 'visibility', vis);
      peta.setPaintProperty(sid + '-f', 'fill-color', w);
      peta.setPaintProperty(sid + '-f', 'fill-opacity', Math.max(0, Math.min(1, g.isi ?? 0.25)) * opa);
      peta.setPaintProperty(sid + '-l', 'line-color', ['case', ['==', ['geometry-type'], 'Polygon'], exTepi(g, w), w]);
      peta.setPaintProperty(sid + '-l', 'line-width', ['case', ['==', ['geometry-type'], 'Polygon'], g.lebar ?? 2, g.lebar ?? 3.5]);
      peta.setPaintProperty(sid + '-l', 'line-opacity', opa);
      peta.setPaintProperty(sid + '-l', 'line-dasharray', g.putus ? [3, 2] : [1, 0]);
      peta.setPaintProperty(sid + '-p', 'circle-color', w);
      peta.setPaintProperty(sid + '-p', 'circle-radius', g.ukuran ?? 7);
      peta.setPaintProperty(sid + '-p', 'circle-stroke-color', g.tepi || '#fff');
      peta.setPaintProperty(sid + '-p', 'circle-stroke-width', 2.5);
      peta.setPaintProperty(sid + '-p', 'circle-opacity', opa);
      const adaLabel = k.aktif && lb.on && labelSemua && lb.field;
      peta.setLayoutProperty(sid + '-t', 'visibility', adaLabel ? 'visible' : 'none');
      if (lb.field) peta.setLayoutProperty(sid + '-t', 'text-field', ['to-string', ['get', lb.field]]);
      const titik = k.jenis === 'titik', garis = k.jenis === 'garis';
      peta.setLayoutProperty(sid + '-t', 'symbol-placement', garis ? 'line' : 'point');
      peta.setLayoutProperty(sid + '-t', 'text-anchor', titik ? 'top' : 'center');
      peta.setLayoutProperty(sid + '-t', 'text-offset', titik ? [0, 0.9] : [0, 0]);
      peta.setLayoutProperty(sid + '-t', 'text-size', 13);
      peta.setLayerZoomRange(sid + '-t', lb.minz || 0, 24);
    }
    function hapusGambar(k) { lapisId(k).forEach(id => { if (peta.getLayer(id)) peta.removeLayer(id); }); if (peta.getSource('V' + k.id)) peta.removeSource('V' + k.id); }

    let urutId = 1;
    function lapisanBaru(nama, gj, opsi) {
      gj.features.forEach(f => { f.properties = f.properties || {}; if (!f.properties._uuid) f.properties._uuid = uuid(); });
      const k = Object.assign({ id: urutId++, nama, gj, aktif: true, opa: 1, node: null, kerja: false, jenis: jenisFc(gj) }, opsi || {});
      k.asliAda = gj.features.some(f => f.properties && f.properties._warna);
      k.gaya = k.gaya || gayaBaku(k, S.kml.length);
      const kol = kolomFc(gj);
      k.label = k.label || { on: false, field: ['name', 'Nama', 'NAMA', 'nama'].find(x => kol.includes(x)) || kol[0] || '', minz: 0 };
      return k;
    }

    async function muatDaftar() {
      S.kml.forEach(hapusGambar); S.kml = [];
      S.raster.forEach(r => lepasRaster(r)); S.raster = [];
      if (S.demo) {
        const k = lapisanBaru('contoh-batas.kml', kmlKeGeojson(api.DEMO_KML));
        S.kml.push(k); gambarLapisan(k);
        const kerja = lapisanBaru('Patok batas', { type: 'FeatureCollection', features: [] }, { kerja: true, jenis: 'titik', skema: SKEMA_BAKU });
        kerja.label = { on: true, field: 'Nama', minz: 0 };
        kerja.gaya = { tipe: 'kategori', field: 'Kondisi', kat: { Baik: '#1E8E3E', Rusak: '#E37400', Hilang: '#D93025', Lainnya: '#546E7A' }, warna: PRI, isi: 0.25, lebar: 2, ukuran: 7 };
        S.kml.push(kerja); gambarLapisan(kerja);
        S.raster.push(rasterDemo()); pasangRaster(S.raster[0]);
        panelLapisan(); return;
      }
      const fr = await api.folderRoomNode(false);
      const folder = fr && (fr.children || []).find(n => n.directory && n.name === '_peta');
      if (!folder) { panelLapisan(); return; }
      const semua = folder.children || [];
      const gayaNode = new Map(semua.filter(n => !n.directory && /\.gaya\.json$/i.test(n.name)).map(n => [n.name.replace(/\.gaya\.json$/i, ''), n]));
      semua.filter(n => !n.directory && /\.(kml|kmz|geojson)$/i.test(n.name)).forEach(n => {
        const kerja = /^kerja_.*\.geojson$/i.test(n.name);
        const k = { id: urutId++, nama: kerja ? n.name.replace(/^kerja_|\.geojson$/gi, '').replace(/_/g, ' ') : n.name, berkas: n.name, node: n, folder, gj: null, aktif: kerja, opa: 1, kerja, jenis: '?', gayaNode: gayaNode.get(n.name) };
        S.kml.push(k);
      });
      for (const k of S.kml) if (k.aktif) await pastikanGj(k);
      await muatRaster(folder);
      panelLapisan();
    }

    async function pastikanGj(k) {
      if (k.gj) return true;
      try {
        status('Mengunduh ' + k.nama + '…');
        const buf = await k.node.downloadBuffer();
        const gj = /\.kmz$/i.test(k.berkas) ? await kmzKeGeojson(buf) : /\.kml$/i.test(k.berkas) ? kmlKeGeojson(new TextDecoder().decode(buf)) : geojsonDariTeks(new TextDecoder().decode(buf));
        const meta = gj.dkpoint || {};
        const tmp = lapisanBaru(k.nama, gj, { kerja: k.kerja, jenis: meta.jenis || jenisFc(gj), skema: meta.skema || (k.kerja ? SKEMA_BAKU : null) });
        k.gj = gj; k.jenis = tmp.jenis; k.skema = tmp.skema; k.asliAda = tmp.asliAda; k.gaya = tmp.gaya; k.label = tmp.label;
        if (k.gayaNode) { try { const s = await api.bacaJson(k.gayaNode); if (s.gaya) k.gaya = s.gaya; if (s.label) k.label = s.label; if (s.opa != null) k.opa = s.opa; } catch (_) {} }
        else if (k.kerja && meta.gaya) { k.gaya = meta.gaya; if (meta.label) k.label = meta.label; }
        gambarLapisan(k); status('');
        return true;
      } catch (err) { status('Lapisan ' + k.nama + ' tidak bisa dibaca: ' + (err.message || err), true); k.aktif = false; return false; }
    }

    async function simpanGaya(k) {
      if (S.demo || !k.node) return;
      try {
        const folder = k.folder || await api.folderPeta();
        if (k.kerja) { await simpanKerja(k); return; }
        k.gayaNode = await tulisTeks(folder, k.berkas + '.gaya.json', JSON.stringify({ v: 1, gaya: k.gaya, label: k.label, opa: k.opa }));
      } catch (err) { status('Gaya tidak tersimpan ke MEGA: ' + (err.message || err), true); }
    }
    async function simpanKerja(k) {
      if (S.demo) return;
      const folder = k.folder || await api.folderPeta(); k.folder = folder;
      const isi = Object.assign({}, k.gj, { dkpoint: { v: 1, jenis: k.jenis, skema: k.skema, gaya: k.gaya, label: k.label } });
      k.node = await tulisTeks(folder, k.berkas, JSON.stringify(isi));
    }
    let tundaGaya = null;
    function simpanGayaNanti(k) { clearTimeout(tundaGaya); tundaGaya = setTimeout(() => simpanGaya(k), 800); }

    async function imporVektor(files) {
      const daftar = Array.from(files); if (!daftar.length) return;
      const ext = f => (f.name.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
      try {
        const hasil = [];
        const shpUtama = daftar.find(f => ext(f) === 'shp');
        for (const f of daftar) {
          const e = ext(f);
          if (e === 'kml') hasil.push([f.name, kmlKeGeojson(await f.text())]);
          else if (e === 'kmz') hasil.push([f.name.replace(/\.kmz$/i, '.kml'), await kmzKeGeojson(await f.arrayBuffer())]);
          else if (e === 'geojson' || e === 'json') hasil.push([f.name.replace(/\.json$/i, '.geojson'), geojsonDariTeks(await f.text())]);
          else if (e === 'zip') {
            if (typeof shp === 'undefined') throw new Error('Pustaka shapefile gagal dimuat.');
            const r = await shp(await f.arrayBuffer());
            (Array.isArray(r) ? r : [r]).forEach(g => g && g.features && hasil.push([(g.fileName || f.name).replace(/\.[^.]+$/, '') + '.geojson', g]));
          }
        }
        if (shpUtama) {
          const cari = x => daftar.find(f => ext(f) === x);
          const o = { shp: await shpUtama.arrayBuffer() };
          if (cari('dbf')) o.dbf = await cari('dbf').arrayBuffer();
          if (cari('prj')) o.prj = await cari('prj').text();
          if (cari('cpg')) o.cpg = await cari('cpg').text();
          hasil.push([shpUtama.name.replace(/\.shp$/i, '.geojson'), await shp(o)]);
        }
        if (!hasil.length) { status('Pilih KML, KMZ, GeoJSON, atau Shapefile (.zip, atau .shp + .dbf + .prj).', true); return; }
        let b = null, n = 0;
        for (const [nama0, gj] of hasil) {
          if (!gj.features || !gj.features.length) continue;
          const bb = batasFc(gj);
          if (bb && (Math.abs(bb[0]) > 180 || Math.abs(bb[1]) > 90)) throw new Error(nama0 + ': koordinat bukan lat/lon. Sertakan .prj atau ekspor ke WGS 1984.');
          const nama = nama0.replace(/[^\w.\- ]+/g, '_');
          const k = lapisanBaru(nama, gj, { berkas: nama });
          if (!S.demo) {
            status('Mengunggah ' + nama + ' ke MEGA…');
            const folder = await api.folderPeta(); k.folder = folder;
            const lama = S.kml.findIndex(x => x.berkas === nama);
            if (lama >= 0) { hapusGambar(S.kml[lama]); S.kml.splice(lama, 1); }
            const asli = /\.kml$/i.test(nama) && daftar.find(f => f.name === nama);
            k.node = await tulisTeks(folder, nama, asli ? await asli.text() : JSON.stringify(gj));
          }
          S.kml.push(k); gambarLapisan(k); n++;
          if (bb) b = b ? [Math.min(b[0], bb[0]), Math.min(b[1], bb[1]), Math.max(b[2], bb[2]), Math.max(b[3], bb[3])] : bb;
        }
        if (b) peta.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 50, maxZoom: 17 });
        panelLapisan(); status(n + ' lapisan ditambahkan.');
      } catch (err) { status('Gagal menambah lapisan: ' + (err.message || err), true); }
    }

    /* ---------- raster (peta kerja) ---------- */
    function sudutDari(b) { const [[s, w], [n, e]] = b; return [[w, n], [e, n], [e, s], [w, s]]; }
    function rasterDemo() {
      const c = document.createElement('canvas'); c.width = 600; c.height = 400; const g = c.getContext('2d');
      g.fillStyle = '#e9d8a6'; g.fillRect(0, 0, 600, 400); g.strokeStyle = '#7f5539'; g.lineWidth = 3;
      for (let i = 0; i <= 6; i++) { g.beginPath(); g.moveTo(i * 100, 0); g.lineTo(i * 100, 400); g.stroke(); }
      for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(0, i * 100); g.lineTo(600, i * 100); g.stroke(); }
      g.fillStyle = '#7f5539'; g.font = '40px sans-serif'; g.fillText('PETA KERJA CONTOH', 110, 210);
      return { id: 'raster_demo', nama: 'contoh-peta-kerja.png', bounds: [[-7.86, 110.30], [-7.74, 110.50]], opa: 0.6, aktif: true, url: c.toDataURL('image/png'), folder: null, kotor: false };
    }
    async function muatRaster(folder) {
      const js = (folder.children || []).filter(n => !n.directory && /^raster_.*\.json$/i.test(n.name));
      await api.pool(js, 3, async n => {
        try {
          const m = await api.bacaJson(n);
          const img = (folder.children || []).find(x => x.name === m.img);
          if (img && m.bounds) S.raster.push({ id: n.name.replace(/\.json$/i, ''), nama: m.nama || m.img, bounds: m.bounds, opa: m.opasitas || 0.75, aktif: false, w: m.w, h: m.h, nodeImg: img, folder, url: null, kotor: false });
        } catch (_) {}
      });
      S.raster.sort((a, b) => a.id.localeCompare(b.id));
    }
    async function pasangRaster(r) {
      if (!r.url) {
        status('Mengunduh ' + r.nama + '…');
        const buf = await r.nodeImg.downloadBuffer();
        r.url = URL.createObjectURL(new Blob([buf], { type: /\.png$/i.test(r.nodeImg.name) ? 'image/png' : 'image/jpeg' }));
        status('');
      }
      const sid = 'R-' + r.id;
      if (!peta.getSource(sid)) {
        peta.addSource(sid, { type: 'image', url: r.url, coordinates: sudutDari(r.bounds) });
        peta.addLayer({ id: sid, type: 'raster', source: sid, paint: { 'raster-opacity': r.opa, 'raster-fade-duration': 0 } }, 'jangkar-raster');
      } else peta.getSource(sid).setCoordinates(sudutDari(r.bounds));
    }
    function lepasRaster(r) { const sid = 'R-' + r.id; if (peta.getLayer(sid)) peta.removeLayer(sid); if (peta.getSource(sid)) peta.removeSource(sid); if (geser === r) geser = null; }
    function pasangSeretRaster() {
      const dalam = (r, ll) => ll.lat >= r.bounds[0][0] && ll.lat <= r.bounds[1][0] && ll.lng >= r.bounds[0][1] && ll.lng <= r.bounds[1][1];
      peta.on('mousedown', e => {
        if (!geser || !dalam(geser, e.lngLat)) return;
        e.preventDefault(); peta.dragPan.disable(); seretAwal = { ll: e.lngLat, b: JSON.parse(JSON.stringify(geser.bounds)) };
      });
      peta.on('mousemove', e => {
        if (!geser || !seretAwal) return;
        const dLat = e.lngLat.lat - seretAwal.ll.lat, dLon = e.lngLat.lng - seretAwal.ll.lng, b = seretAwal.b;
        geser.bounds = [[b[0][0] + dLat, b[0][1] + dLon], [b[1][0] + dLat, b[1][1] + dLon]];
        peta.getSource('R-' + geser.id).setCoordinates(sudutDari(geser.bounds)); tandaiKotor(geser);
      });
      const lepas = () => { if (seretAwal) { seretAwal = null; peta.dragPan.enable(); } };
      peta.on('mouseup', lepas); window.addEventListener('mouseup', lepas);
      peta.getContainer().addEventListener('wheel', e => {
        if (!geser) return;
        const ll = peta.unproject([e.offsetX, e.offsetY]); if (!dalam(geser, ll)) return;
        e.preventDefault(); e.stopPropagation(); skalaRaster(geser, e.deltaY < 0 ? 1.06 : 1 / 1.06);
      }, { passive: false, capture: true });
    }
    function skalaRaster(r, f) {
      const [[s, w], [n, e]] = r.bounds, cy = (s + n) / 2, cx = (w + e) / 2, hy = (n - s) / 2 * f, hx = (e - w) / 2 * f;
      r.bounds = [[cy - hy, cx - hx], [cy + hy, cx + hx]];
      peta.getSource('R-' + r.id).setCoordinates(sudutDari(r.bounds)); tandaiKotor(r);
    }
    function tandaiKotor(r) { if (!r.kotor) { r.kotor = true; if (panelAktif === 'lapisan') panelLapisan(); } }
    async function imporRaster(f) {
      if (!/\.(jpe?g|png|pdf)$/i.test(f.name)) { status('Pilih berkas JPG, PNG, atau PDF.', true); return; }
      try {
        status('Memproses ' + f.name + '…');
        const hasil = await kompresGambarRaster(f);
        const rasio = hasil.ratio || (hasil.width / hasil.height);
        let bounds = null, info = '';
        if (/\.pdf$/i.test(f.name)) {
          const geo = await ekstrakGeoPdf(f);
          if (geo && geo.bounds) { bounds = geo.bounds; info = ' (sesuai georeferensi GeoPDF' + (geo.epsg ? ' EPSG:' + geo.epsg : '') + ')'; }
        }
        if (!bounds) {
          const c = peta.getCenter(), v = peta.getBounds();
          const dLat = Math.min(Math.abs(v.getNorth() - v.getSouth()) * 0.5, 0.2);
          const dLon = (dLat * rasio) / Math.max(0.15, Math.cos(c.lat * Math.PI / 180));
          bounds = [[c.lat - dLat / 2, c.lng - dLon / 2], [c.lat + dLat / 2, c.lng + dLon / 2]];
          info = ' (diletakkan di tengah peta; atur dengan Geser)';
        }
        const id = 'raster_' + Date.now(), png = /^data:image\/png/.test(hasil.dataUrl);
        const r = { id, nama: f.name.replace(/\.[^.]+$/, '') + (png ? '.png' : '.jpg'), bounds, opa: 0.75, aktif: true, w: hasil.width, h: hasil.height, url: hasil.dataUrl, folder: null, kotor: false };
        if (!S.demo) {
          status('Mengunggah raster ke MEGA… (' + hasil.ukuranKB + ' KB)');
          r.folder = await api.folderPeta();
          r.nodeImg = await api.unggahNode(r.folder, id + (png ? '.png' : '.jpg'), window.ExifGps.dataUrlKeUint8Array(hasil.dataUrl));
          await tulisRaster(r);
        }
        S.raster.push(r); await pasangRaster(r);
        peta.fitBounds([[bounds[0][1], bounds[0][0]], [bounds[1][1], bounds[1][0]]], { padding: 40 });
        panelLapisan(); status('Peta kerja "' + r.nama + '" ditambahkan' + info + '.');
      } catch (err) { status('Gagal menambah raster: ' + (err.message || err), true); }
    }
    async function tulisRaster(r) { await tulisTeks(r.folder, r.id + '.json', JSON.stringify( { v: 1, nama: r.nama, img: r.nodeImg.name, bounds: r.bounds, opasitas: r.opa, w: r.w, h: r.h, ts: Date.now() })); }

    /* ---------- panel kanan ---------- */
    let panelAktif = 'lapisan';
    function setNav(n) { document.querySelectorAll('#pvNav button').forEach(b => b.classList.toggle('aktif', b.dataset.n === n)); }
    function chip(teks, aksi, aktif, cls) { return `<button class="pv-chip ${aktif ? 'on' : ''} ${cls || ''}" data-a="${aksi}">${teks}</button>`; }

    function panelLapisan() {
      panelAktif = 'lapisan'; setNav(mode ? (mode === 'ukur' ? 'ukur' : 'digitasi') : 'lapisan');
      const nFoto = siap && peta.getSource('foto') ? api.tersaring().filter(r => r.lat != null).length : 0;
      const kerja = S.kml.filter(k => k.kerja), impor = S.kml.filter(k => !k.kerja);
      const kartu = k => {
        const i = S.kml.indexOf(k), kol = k.gj ? kolomFc(k.gj) : [];
        const n = k.gj ? k.gj.features.length : null;
        const info = (k.jenis && k.jenis !== '?' ? k.jenis : 'belum dimuat') + (n != null ? ' · ' + n + ' objek' : '');
        const legenda = k.gj && k.gaya ? legendaHtml(k) : '';
        return `<div class="pv-kartu-lap" data-i="${i}">
          <div class="pv-lap-atas"><label class="pv-saklar"><input type="checkbox" data-a="tampil" ${k.aktif ? 'checked' : ''}><span></span></label>
            <div class="pv-lap-nama"><b title="${esc(k.nama)}">${esc(k.nama)}</b><small>${info}</small></div></div>
          ${k.gj ? `<div class="pv-lap-chip">
            ${chip('Label ' + (k.label.on ? 'ON' : 'OFF'), 'label', k.label.on, k.label.on ? 'hijau' : '')}
            <select data-a="lfield" title="Kolom label">${kol.map(c => `<option ${c === k.label.field ? 'selected' : ''}>${esc(c)}</option>`).join('') || '<option value="">(tanpa kolom)</option>'}</select>
            <select data-a="lskala" title="Label tampil mulai skala">${SKALA.map(([t, z]) => `<option value="${z}" ${z === (k.label.minz || 0) ? 'selected' : ''}>${t}</option>`).join('')}</select>
            ${chip('Simbologi', 'simbol')}${chip('Lainnya', 'lain')}</div>
            <div class="pv-lap-opa"><span>Transparansi</span><input type="range" data-a="opa" min="0.1" max="1" step="0.05" value="${k.opa ?? 1}"></div>${legenda}` : ''}
        </div>`;
      };
      const rast = S.raster.map((r, i) => `<div class="pv-kartu-lap" data-r="${i}">
          <div class="pv-lap-atas"><label class="pv-saklar"><input type="checkbox" data-a="rtampil" ${r.aktif ? 'checked' : ''}><span></span></label>
            <div class="pv-lap-nama"><b title="${esc(r.nama)}">${esc(r.nama)}</b><small>peta kerja raster</small></div></div>
          <div class="pv-lap-chip">${chip('Ke lokasi', 'rzoom')}${chip(geser === r ? 'Geser (aktif)' : 'Geser', 'rgeser', geser === r)}
            ${geser === r ? chip('−', 'rminus') + chip('+', 'rplus') : ''}${r.kotor ? chip('Simpan posisi', 'rsimpan', true, 'biru') : ''}${chip('Hapus', 'rhapus', false, 'merah')}</div>
          <div class="pv-lap-opa"><span>Transparansi</span><input type="range" data-a="ropa" min="0.1" max="1" step="0.05" value="${r.opa}"></div></div>`).join('');
      $('pvPanel').innerHTML = `
        <div class="pv-judul"><span class="vk-eyebrow">Peta · Room ${esc(api.roomDipilih() || '—')}</span><h3>Lapisan</h3></div>
        <div class="pv-grup">Foto geotag</div>
        <div class="pv-kartu-lap"><div class="pv-lap-atas"><label class="pv-saklar"><input type="checkbox" id="pvFotoTampil" ${fotoTampil ? 'checked' : ''}><span></span></label>
          <div class="pv-lap-nama"><b>Titik foto</b><small>${nFoto} foto · ikut filter room/petugas</small></div></div></div>
        <div class="pv-grup">Lapisan kerja (digitasi)</div>
        ${kerja.map(kartu).join('') || '<p class="pv-kosong">Belum ada. Tekan Digitasi untuk membuat lapisan kerja.</p>'}
        <div class="pv-grup">Lapisan impor</div>
        ${impor.map(kartu).join('') || '<p class="pv-kosong">Belum ada lapisan.</p>'}
        <button class="pv-tambah" id="pvTambahVektor">+ Tambah KML, KMZ, GeoJSON, atau Shapefile</button>
        <div class="pv-grup">Peta kerja (raster)</div>
        ${rast || '<p class="pv-kosong">Belum ada peta kerja.</p>'}
        <button class="pv-tambah" id="pvTambahRaster">+ Tambah JPG, PNG, PDF, atau GeoPDF</button>
        <div class="pv-grup">Peta dasar</div>
        <div class="pv-dasar">${Object.entries(DASAR).map(([k, d]) => `<label><input type="radio" name="pvDasar" value="${k}" ${k === dasar ? 'checked' : ''}> ${d.nama}${d.tiles ? ' (online)' : ''}</label>`).join('')}</div>
        <div class="pv-kartu-lap"><div class="pv-lap-nama"><b>Paket peta offline</b><small>${paket ? esc(paket.nama) + ' · ' + (paket.ukuran / 1048576).toFixed(1) + ' MB · ' + (paket.vektor ? 'vektor' : 'raster') : 'Berkas .pmtiles dari komputer ini (tidak diunggah)'}</small></div>
          <div class="pv-lap-chip">${chip(paket ? 'Ganti paket' : 'Pilih paket .pmtiles', 'paket', false, 'biru')}${paket ? chip('Lepas', 'lepaspaket', false, 'merah') : ''}</div></div>
        <p class="pv-catatan">Lapisan dan peta kerja tersimpan di folder <code>_peta</code> room di MEGA, sama dengan yang dibaca aplikasi HP.</p>`;
      $('pvFotoTampil').onchange = e => { fotoTampil = e.target.checked; ['foto-cl', 'foto-cl-n', 'foto-pt'].forEach(id => peta.setLayoutProperty(id, 'visibility', fotoTampil ? 'visible' : 'none')); };
      $('pvTambahVektor').onclick = () => $('pvFileVektor').click();
      $('pvTambahRaster').onclick = () => $('pvFileRaster').click();
      document.querySelectorAll('input[name=pvDasar]').forEach(r => r.onchange = () => aturDasar(r.value));
    }
    function legendaHtml(k) {
      const g = k.gaya;
      if (g.tipe === 'kategori' && g.kat) {
        const hit = {}; k.gj.features.forEach(f => { const v = String((f.properties || {})[g.field] ?? ''); hit[v] = (hit[v] || 0) + 1; });
        return '<div class="pv-legenda">' + Object.entries(g.kat).slice(0, 8).map(([v, w]) => `<span><i style="background:${w}"></i>${esc(v || '(kosong)')} · ${hit[v] || 0}</span>`).join('') + (Object.keys(g.kat).length > 8 ? '<span>…</span>' : '') + '</div>';
      }
      if (g.tipe === 'bertingkat' && g.kelas) return '<div class="pv-legenda">' + g.kelas.map(c => `<span><i style="background:${c.warna}"></i>${teksAngka(c.min)}–${teksAngka(c.max)}</span>`).join('') + '</div>';
      if (g.tipe === 'asli') return '<div class="pv-legenda"><span><i style="background:linear-gradient(90deg,#1E8E3E,#E37400,#0A56D0)"></i>Warna dari file</span></div>';
      return `<div class="pv-legenda"><span><i style="background:${g.warna}"></i>Satu warna</span></div>`;
    }

    $('pvPanel').addEventListener('change', async e => {
      const a = e.target.dataset.a; if (!a) return;
      const el = e.target.closest('[data-i]'), k = el ? S.kml[+el.dataset.i] : null;
      const rl = e.target.closest('[data-r]'), r = rl ? S.raster[+rl.dataset.r] : null;
      if (a === 'tampil' && k) {
        k.aktif = e.target.checked;
        if (k.aktif && !(await pastikanGj(k))) { e.target.checked = false; return; }
        gambarLapisan(k); panelLapisan();
      } else if (a === 'lfield' && k) { k.label.field = e.target.value; k.label.on = true; gambarLapisan(k); simpanGayaNanti(k); panelLapisan(); }
      else if (a === 'lskala' && k) { k.label.minz = +e.target.value; gambarLapisan(k); simpanGayaNanti(k); }
      else if (a === 'rtampil' && r) {
        r.aktif = e.target.checked;
        try { if (r.aktif) await pasangRaster(r); else lepasRaster(r); } catch (err) { r.aktif = false; status('Raster tidak bisa dimuat: ' + (err.message || err), true); }
        panelLapisan();
      }
    });
    $('pvPanel').addEventListener('input', e => {
      const a = e.target.dataset.a;
      if (a === 'opa') { const k = S.kml[+e.target.closest('[data-i]').dataset.i]; k.opa = +e.target.value; gambarLapisan(k); simpanGayaNanti(k); }
      if (a === 'ropa') { const r = S.raster[+e.target.closest('[data-r]').dataset.r]; r.opa = +e.target.value; if (peta.getLayer('R-' + r.id)) peta.setPaintProperty('R-' + r.id, 'raster-opacity', r.opa); tandaiKotor(r); }
    });
    $('pvPanel').addEventListener('click', async e => {
      const b = e.target.closest('button[data-a]'); if (!b) return;
      const a = b.dataset.a, el = b.closest('[data-i]'), k = el ? S.kml[+el.dataset.i] : null;
      const rl = b.closest('[data-r]'), r = rl ? S.raster[+rl.dataset.r] : null;
      if (a === 'label' && k) { k.label.on = !k.label.on; gambarLapisan(k); simpanGayaNanti(k); panelLapisan(); }
      else if (a === 'simbol' && k) panelSimbologi(k);
      else if (a === 'lain' && k) menuLainnya(k, b);
      else if (a === 'paket') $('pvFilePaket').click();
      else if (a === 'lepaspaket') { hapusPaket(); panelLapisan(); }
      else if (r) await aksiRaster(a, r);
    });
    async function aksiRaster(a, r) {
      if (a === 'rzoom') { if (!r.aktif) { r.aktif = true; await pasangRaster(r); } peta.fitBounds([[r.bounds[0][1], r.bounds[0][0]], [r.bounds[1][1], r.bounds[1][0]]], { padding: 40 }); }
      else if (a === 'rgeser') {
        if (geser === r) geser = null;
        else { if (!r.aktif) { r.aktif = true; await pasangRaster(r); } geser = r; status('Mode Geser: seret peta kerja untuk memindahkan, gulir roda mouse di atasnya untuk mengubah ukuran.'); }
      } else if (a === 'rplus' || a === 'rminus') skalaRaster(r, a === 'rplus' ? 1.1 : 1 / 1.1);
      else if (a === 'rsimpan') {
        try { if (r.folder && !S.demo) { status('Menyimpan posisi…'); await tulisRaster(r); } r.kotor = false; status('Posisi peta kerja tersimpan.'); }
        catch (err) { status('Gagal menyimpan posisi: ' + (err.message || err), true); }
      } else if (a === 'rhapus') {
        if (!confirm('Hapus peta kerja ' + r.nama + ' dari MEGA? (masuk Tempat Sampah MEGA)')) return;
        lepasRaster(r);
        if (r.folder && !S.demo) { try { await r.nodeImg.delete(); } catch (_) {} const nj = (r.folder.children || []).find(n => n.name === r.id + '.json'); if (nj) { try { await nj.delete(); } catch (_) {} } }
        S.raster.splice(S.raster.indexOf(r), 1); status('Peta kerja dihapus.');
      }
      panelLapisan();
    }
    function menuLainnya(k, tombol) {
      const ada = document.querySelector('.pv-menu'); if (ada) ada.remove();
      const m = document.createElement('div'); m.className = 'pv-menu';
      m.innerHTML = `<button data-m="zoom">Ke lokasi</button><button data-m="geojson">Ekspor GeoJSON</button><button data-m="kml">Ekspor KML</button><button data-m="hapus" class="merah">Hapus lapisan</button>`;
      const b = tombol.getBoundingClientRect(); m.style.left = Math.min(b.left, innerWidth - 200) + 'px'; m.style.top = (b.bottom + 4) + 'px';
      document.body.appendChild(m);
      setTimeout(() => document.addEventListener('click', function tutup() { m.remove(); document.removeEventListener('click', tutup); }), 0);
      m.onclick = async e => {
        const x = e.target.dataset.m; if (!x) return;
        if (x === 'zoom') { const bb = batasFc(k.gj); if (bb) peta.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: 50, maxZoom: 17 }); }
        else if (x === 'geojson') unduh(k.nama.replace(/\.[^.]+$/, '') + '.geojson', JSON.stringify(bersih(k.gj)), 'application/geo+json');
        else if (x === 'kml') unduh(k.nama.replace(/\.[^.]+$/, '') + '.kml', keKml(k), 'application/vnd.google-earth.kml+xml');
        else if (x === 'hapus') {
          if (!confirm('Hapus lapisan ' + k.nama + '?' + (k.node ? ' Berkas di MEGA ikut dihapus (masuk Tempat Sampah MEGA).' : ''))) return;
          hapusGambar(k);
          if (k.node && !S.demo) { try { await k.node.delete(); if (k.gayaNode) await k.gayaNode.delete(); } catch (err) { status('Gagal menghapus di MEGA: ' + (err.message || err), true); } }
          S.kml.splice(S.kml.indexOf(k), 1); panelLapisan(); status('Lapisan dihapus.');
        }
      };
    }
    function bersih(gj) { return { type: 'FeatureCollection', features: gj.features.map(f => ({ type: 'Feature', geometry: f.geometry, properties: Object.fromEntries(Object.entries(f.properties || {}).filter(([x]) => x[0] !== '_' || x === '_pembuat' || x === '_dibuat')) })) }; }
    function keKml(k) {
      const xe = s => String(s).replace(/[<&>]/g, c => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' }[c]));
      const c = a => a.map(p => p[0] + ',' + p[1]).join(' ');
      const geom = g => g.type === 'Point' ? `<Point><coordinates>${g.coordinates[0]},${g.coordinates[1]}</coordinates></Point>`
        : g.type === 'LineString' ? `<LineString><coordinates>${c(g.coordinates)}</coordinates></LineString>`
        : g.type === 'Polygon' ? `<Polygon><outerBoundaryIs><LinearRing><coordinates>${c(g.coordinates[0])}</coordinates></LinearRing></outerBoundaryIs></Polygon>`
        : g.type.startsWith('Multi') ? `<MultiGeometry>${g.coordinates.map(x => geom({ type: g.type.slice(5), coordinates: x })).join('')}</MultiGeometry>` : '';
      const pm = k.gj.features.map(f => { const p = f.properties || {}; const nm = p[k.label.field] ?? p.name ?? p.Nama ?? '';
        return `<Placemark><name>${xe(nm)}</name><ExtendedData>${Object.entries(p).filter(([x]) => x[0] !== '_').map(([x, v]) => `<Data name="${xe(x)}"><value>${xe(v)}</value></Data>`).join('')}</ExtendedData>${geom(f.geometry)}</Placemark>`; }).join('');
      return `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xe(k.nama)}</name>${pm}</Document></kml>`;
    }
    function unduh(nama, isi, tipe) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([isi], { type: tipe })); a.download = nama; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000); }

    /* ---------- simbologi ---------- */
    function panelSimbologi(k) {
      panelAktif = 'simbol';
      const asal = JSON.parse(JSON.stringify(k.gaya)), kol = kolomFc(k.gj);
      const g = k.gaya;
      const render = () => {
        const numerik = kol.filter(c => k.gj.features.some(f => angkaDari((f.properties || {})[c]) != null));
        const kotak = (w, a) => `<button class="pv-warna ${w === a ? 'on' : ''}" style="background:${w}" data-w="${w}"></button>`;
        let isi = '';
        if (g.tipe === 'tunggal' || g.tipe === 'asli') isi = `<div class="pv-sub">${g.tipe === 'asli' ? 'Warna cadangan' : 'Warna'}</div><div class="pv-palet" data-target="warna">${PILIHAN.map(w => kotak(w, g.warna)).join('')}</div>
          <input class="pv-input" data-a="hex" value="${g.warna}" placeholder="#RRGGBB">`;
        if (g.tipe === 'kategori') {
          const { hit } = buatKategori(k.gj, g.field || kol[0] || '', g.kat);
          isi = `<div class="pv-sub">Kolom</div><select class="pv-input" data-a="field">${kol.map(c => `<option ${c === g.field ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
            <div class="pv-katlist">${Object.entries(g.kat || {}).map(([v, w]) => `<label><input type="color" data-kat="${esc(v)}" value="${w.slice(0, 7)}"><span>${esc(v || '(kosong)')}</span><small>${hit[v] || 0}</small></label>`).join('')}</div>`;
        }
        if (g.tipe === 'bertingkat') isi = `<div class="pv-sub">Kolom angka</div><select class="pv-input" data-a="field">${numerik.map(c => `<option ${c === g.field ? 'selected' : ''}>${esc(c)}</option>`).join('') || '<option value="">(tidak ada kolom angka)</option>'}</select>
            <div class="pv-baris"><select class="pv-input" data-a="n">${[3, 4, 5, 6, 7].map(n => `<option ${n === (g.n || 5) ? 'selected' : ''}>${n}</option>`).join('')}</select>
            <select class="pv-input" data-a="metode"><option value="interval" ${g.metode !== 'kuantil' ? 'selected' : ''}>Interval sama</option><option value="kuantil" ${g.metode === 'kuantil' ? 'selected' : ''}>Kuantil</option></select></div>
            <select class="pv-input" data-a="ramp">${Object.keys(RAMP).map(r => `<option ${r === (g.ramp || 'Hijau ke Merah') ? 'selected' : ''}>${r}</option>`).join('')}</select>
            <div class="pv-legenda">${(g.kelas || []).map(c => `<span><i style="background:${c.warna}"></i>${teksAngka(c.min)}–${teksAngka(c.max)}</span>`).join('')}</div>`;
        $('pvPanel').innerHTML = `<div class="pv-judul"><span class="vk-eyebrow">Simbologi</span><h3>${esc(k.nama)}</h3></div>
          <div class="pv-seg">${[['tunggal', 'Satu warna'], ['kategori', 'Kategori'], ['bertingkat', 'Bertingkat']].concat(k.asliAda ? [['asli', 'Warna dari file']] : []).map(([t, n]) => `<button data-tipe="${t}" class="${g.tipe === t ? 'on' : ''}">${n}</button>`).join('')}</div>
          ${isi}
          <div class="pv-grup">Tampilan</div>
          ${k.jenis !== 'titik' && k.jenis !== 'garis' ? `<div class="pv-geser"><span>Transparansi isi</span><input type="range" data-a="isi" min="0" max="1" step="0.05" value="${g.isi ?? 0.25}"></div>
            <div class="pv-sub">Warna tepi</div><div class="pv-palet" data-target="tepi"><button class="pv-warna ${!g.tepi ? 'on' : ''}" data-w="" title="Sama dengan isi">=</button>${PILIHAN.map(w => kotak(w, g.tepi)).join('')}</div>` : ''}
          ${k.jenis !== 'titik' ? `<div class="pv-geser"><span>Tebal garis</span><input type="range" data-a="lebar" min="0.5" max="10" step="0.5" value="${g.lebar ?? 2}"></div>
            <label class="pv-cek"><input type="checkbox" data-a="putus" ${g.putus ? 'checked' : ''}> Garis putus-putus</label>` : ''}
          ${k.jenis !== 'garis' && k.jenis !== 'poligon' ? `<div class="pv-geser"><span>Ukuran titik</span><input type="range" data-a="ukuran" min="3" max="16" step="1" value="${g.ukuran ?? 7}"></div>` : ''}
          <div class="pv-aksi"><button class="tombol" data-a="batal">Batal</button><button class="tombol utama" data-a="simpan">Simpan</button></div>`;
      };
      const terapkan = () => { gambarLapisan(k); render(); };
      const isiKategori = () => { g.field = g.field || kol[0] || ''; g.kat = buatKategori(k.gj, g.field, g.kat).kat; };
      const isiKelas = () => { const num = kol.filter(c => k.gj.features.some(f => angkaDari((f.properties || {})[c]) != null)); if (!num.includes(g.field)) g.field = num[0] || ''; g.kelas = buatKelas(k.gj, g.field, g.n || 5, g.metode || 'interval', g.ramp || 'Hijau ke Merah'); };
      render();
      const p = $('pvPanel');
      p.onclick = e => {
        const t = e.target;
        if (t.dataset.tipe) { g.tipe = t.dataset.tipe; if (g.tipe === 'kategori') isiKategori(); if (g.tipe === 'bertingkat') isiKelas(); terapkan(); }
        else if (t.dataset.w != null && t.closest('.pv-palet')) { const tg = t.closest('.pv-palet').dataset.target; if (tg === 'tepi') g.tepi = t.dataset.w || undefined; else g.warna = t.dataset.w; terapkan(); }
        else if (t.dataset.a === 'batal') { k.gaya = asal; gambarLapisan(k); p.onclick = null; panelLapisan(); }
        else if (t.dataset.a === 'simpan') { p.onclick = null; simpanGaya(k); panelLapisan(); status('Simbologi disimpan.'); }
      };
      p.onchange = e => {
        const t = e.target, a = t.dataset.a;
        if (t.dataset.kat != null) { g.kat[t.dataset.kat] = t.value.toUpperCase(); gambarLapisan(k); return; }
        if (a === 'field') { g.field = t.value; if (g.tipe === 'kategori') { g.kat = null; isiKategori(); } else isiKelas(); terapkan(); }
        else if (a === 'n' || a === 'metode' || a === 'ramp') { g[a] = a === 'n' ? +t.value : t.value; isiKelas(); terapkan(); }
        else if (a === 'hex' && /^#[0-9a-f]{6}$/i.test(t.value.trim())) { g.warna = t.value.trim().toUpperCase(); terapkan(); }
        else if (a === 'putus') { g.putus = t.checked; gambarLapisan(k); }
      };
      p.oninput = e => { const a = e.target.dataset.a; if (a === 'isi' || a === 'lebar' || a === 'ukuran') { g[a] = +e.target.value; gambarLapisan(k); } };
    }

    /* ---------- klik peta: foto, objek, digitasi, ukur ---------- */
    function klikPeta(e) {
      if (mode === 'digit' || mode === 'ukur') {
        if (geser) return;
        draft.push([e.lngLat.lng, e.lngLat.lat]); gambarDraft(); perbaruiPilMode();
        if (mode === 'digit' && lapDigit.jenis === 'titik') selesaiGambar();
        return;
      }
      if (geser) return;
      const kotak = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
      const cl = peta.queryRenderedFeatures(kotak, { layers: ['foto-cl'] })[0];
      if (cl) { peta.getSource('foto').getClusterExpansionZoom(cl.properties.cluster_id).then(z => peta.easeTo({ center: cl.geometry.coordinates, zoom: z })); return; }
      const ft = peta.queryRenderedFeatures(kotak, { layers: ['foto-pt'] })[0];
      if (ft) { tampilFoto(ft); return; }
      const ids = S.kml.filter(k => k.aktif && k.gj).flatMap(k => ['f', 'l', 'p'].map(x => 'V' + k.id + '-' + x)).filter(id => peta.getLayer(id));
      const kena = ids.length ? peta.queryRenderedFeatures(kotak, { layers: ids }) : [];
      const unik = []; const sudah = new Set();
      kena.forEach(f => { const key = f.layer.source + '|' + f.properties._uuid; if (!sudah.has(key)) { sudah.add(key); unik.push(f); } });
      if (!unik.length) return;
      if (unik.length > 1) pilihObjek(unik); else infoObjek(unik[0]);
    }
    function tampilFoto(f) {
      const p = f.properties;
      if (popup) popup.remove();
      popup = new maplibregl.Popup({ maxWidth: '260px' }).setLngLat(f.geometry.coordinates)
        .setHTML(`<div class="pv-pop"><b>${esc(p.room)} · ${esc(p.no || '–')}</b><div>${esc(p.petugas)}</div><div>${esc(p.catatan)}</div>${p.th ? `<img src="${p.th}">` : ''}<button data-k="${esc(p.k)}">Buka foto</button></div>`).addTo(peta);
      const b = popup.getElement().querySelector('button[data-k]'); if (b) b.onclick = () => api.bukaFotoKey(p.k);
    }
    const lapDariSumber = src => S.kml.find(k => 'V' + k.id === src);
    function cariFitur(k, id) { return k.gj.features.find(f => f.properties._uuid === id); }
    function pilihObjek(daftar) {
      panelAktif = 'pilih';
      $('pvPanel').innerHTML = `<div class="pv-judul"><span class="vk-eyebrow">Beberapa objek di titik ini</span><h3>Pilih objek</h3></div>` +
        daftar.map((f, i) => { const k = lapDariSumber(f.layer.source); const p = f.properties; return `<button class="pv-baris-objek" data-o="${i}"><b>${esc(p[k.label.field] ?? p.name ?? p.Nama ?? 'Objek')}</b><small>${esc(k.nama)}</small></button>`; }).join('') +
        `<div class="pv-aksi"><button class="tombol" id="pvKembali">Kembali</button></div>`;
      $('pvPanel').querySelectorAll('[data-o]').forEach(b => b.onclick = () => infoObjek(daftar[+b.dataset.o]));
      $('pvKembali').onclick = panelLapisan;
    }
    function infoObjek(qf) {
      const k = lapDariSumber(qf.layer.source); if (!k) return;
      const f = cariFitur(k, qf.properties._uuid) || { properties: qf.properties, geometry: qf.geometry };
      const p = f.properties || {}, milik = k.kerja && p._pembuat === saya();
      panelAktif = 'info';
      const ukuran = f.geometry.type === 'Polygon' ? 'Luas ' + teksLuas(luas(f.geometry.coordinates[0])) + ' · keliling ' + teksJarak(keliling(f.geometry.coordinates[0], true))
        : f.geometry.type === 'LineString' ? 'Panjang ' + teksJarak(keliling(f.geometry.coordinates, false))
        : f.geometry.type === 'Point' ? (() => { const [x, y] = f.geometry.coordinates, u = keUtm(y, x); return y.toFixed(6) + ', ' + x.toFixed(6) + ' · UTM ' + u.zona + u.hemi + ' ' + Math.round(u.x) + ' ' + Math.round(u.y); })() : '';
      $('pvPanel').innerHTML = `<div class="pv-judul"><span class="vk-eyebrow">${esc(k.nama)}</span><h3>${esc(p[k.label.field] ?? p.name ?? p.Nama ?? 'Objek')}</h3></div>
        <p class="pv-ukuran">${ukuran}</p>
        <dl class="pv-atribut">${Object.entries(p).filter(([x]) => x[0] !== '_').map(([x, v]) => `<dt>${esc(x)}</dt><dd>${esc(v)}</dd>`).join('') || '<dd>(tanpa atribut)</dd>'}
          ${p._pembuat ? `<dt>Dibuat oleh</dt><dd>${esc(p._pembuat)}${p._dibuat ? ' · ' + esc(new Date(p._dibuat).toLocaleString('id-ID')) : ''}</dd>` : ''}</dl>
        <div class="pv-aksi">${milik ? '<button class="tombol" data-a="ubah">Ubah atribut</button><button class="tombol merah" data-a="hapusobj">Hapus objek</button>' : k.kerja ? '<span class="pv-kunci">Hanya pembuat yang bisa mengubah objek ini.</span>' : ''}
          <button class="tombol" data-a="kembali">Kembali</button></div>`;
      $('pvPanel').onclick = async e => {
        const a = e.target.dataset.a; if (!a) return;
        $('pvPanel').onclick = null;
        if (a === 'kembali') panelLapisan();
        else if (a === 'ubah') formAtribut(k, f, false);
        else if (a === 'hapusobj') {
          if (!confirm('Hapus objek ini dari ' + k.nama + '?')) { infoObjek(qf); return; }
          k.gj.features.splice(k.gj.features.indexOf(f), 1); gambarLapisan(k);
          try { await simpanKerja(k); status('Objek dihapus.'); } catch (err) { status('Gagal menyimpan ke MEGA: ' + (err.message || err), true); }
          panelLapisan();
        }
      };
    }
    function keliling(c, tutup) { let s = 0; for (let i = 1; i < c.length; i++) s += jarak(c[i - 1], c[i]); if (tutup && c.length > 2) s += jarak(c[c.length - 1], c[0]); return s; }

    /* ---------- digitasi ---------- */
    function mulaiDigitasi() {
      batalMode(true);
      const kerja = S.kml.filter(k => k.kerja);
      panelAktif = 'digit-pilih'; setNav('digitasi');
      $('pvPanel').innerHTML = `<div class="pv-judul"><span class="vk-eyebrow">Digitasi</span><h3>Pilih lapisan kerja</h3></div>
        ${kerja.map(k => `<button class="pv-baris-objek" data-i="${S.kml.indexOf(k)}"><b>${esc(k.nama)}</b><small>${k.jenis} · ${k.gj ? k.gj.features.length : '?'} objek</small></button>`).join('') || '<p class="pv-kosong">Belum ada lapisan kerja di room ini.</p>'}
        <div class="pv-grup">Lapisan kerja baru</div>
        <input class="pv-input" id="pvNamaBaru" placeholder="Nama lapisan, mis. Patok batas">
        <div class="pv-seg" id="pvJenisBaru"><button data-j="titik" class="on">Titik</button><button data-j="garis">Garis</button><button data-j="poligon">Poligon</button></div>
        <div class="pv-sub">Kolom atribut (satu baris: Nama | tipe | wajib | pilihan)</div>
        <textarea class="pv-input" id="pvSkema" rows="4">Nama | teks | wajib\nKondisi | pilihan | | Baik,Rusak,Hilang,Lainnya\nKeterangan | teks</textarea>
        <div class="pv-aksi"><button class="tombol" id="pvBatalDigit">Batal</button><button class="tombol utama" id="pvBuatLap">Buat dan mulai</button></div>`;
      let jenis = 'titik';
      $('pvJenisBaru').onclick = e => { if (!e.target.dataset.j) return; jenis = e.target.dataset.j; $('pvJenisBaru').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === e.target)); };
      $('pvPanel').querySelectorAll('.pv-baris-objek').forEach(b => b.onclick = async () => { const k = S.kml[+b.dataset.i]; if (!k.aktif) { k.aktif = true; if (!(await pastikanGj(k))) return; gambarLapisan(k); } mulaiGambar(k); });
      $('pvBatalDigit').onclick = () => { setNav('lapisan'); panelLapisan(); };
      $('pvBuatLap').onclick = () => {
        const nama = $('pvNamaBaru').value.trim(); if (!nama) { status('Isi nama lapisan dulu.', true); return; }
        if (!api.roomDipilih() && !S.demo) { status('Pilih Room dulu di dropdown atas.', true); return; }
        const skema = $('pvSkema').value.split('\n').map(b => b.split('|').map(x => x.trim())).filter(b => b[0]).map(b => ({ nama: b[0], tipe: /pilihan/i.test(b[1]) ? 'pilihan' : /angka/i.test(b[1]) ? 'angka' : 'teks', wajib: /wajib/i.test(b[2] || ''), opsi: (b[3] || '').split(',').map(x => x.trim()).filter(Boolean) }));
        const k = lapisanBaru(nama, { type: 'FeatureCollection', features: [] }, { kerja: true, jenis, skema: skema.length ? skema : SKEMA_BAKU, berkas: 'kerja_' + nama.replace(/[^\w-]+/g, '_') + '.geojson' });
        k.label = { on: true, field: (skema[0] || SKEMA_BAKU[0]).nama, minz: 0 };
        S.kml.push(k); gambarLapisan(k); mulaiGambar(k);
      };
    }
    function mulaiGambar(k) {
      mode = 'digit'; lapDigit = k; draft = []; editObjek = null;
      $('pvSilang').classList.add('aktif'); peta.getCanvas().style.cursor = 'crosshair';
      perbaruiPilMode(); panelLapisan(); setNav('digitasi');
    }
    function selesaiGambar() {
      const k = lapDigit; if (!k) return;
      const butuh = k.jenis === 'titik' ? 1 : k.jenis === 'garis' ? 2 : 3;
      if (draft.length < butuh) { status('Butuh minimal ' + butuh + ' titik untuk ' + k.jenis + '.', true); return; }
      const geom = k.jenis === 'titik' ? { type: 'Point', coordinates: draft[0] } : k.jenis === 'garis' ? { type: 'LineString', coordinates: draft.slice() } : { type: 'Polygon', coordinates: [draft.concat([draft[0]])] };
      formAtribut(k, { type: 'Feature', geometry: geom, properties: {} }, true);
    }
    function formAtribut(k, f, baru) {
      panelAktif = 'atribut';
      const skema = k.skema || SKEMA_BAKU, p = f.properties;
      const ingat = baru ? JSON.parse(localStorage.getItem('space_ingat_' + k.berkas) || '{}') : {};
      $('pvPanel').innerHTML = `<div class="pv-judul"><span class="vk-eyebrow">${esc(k.nama)}</span><h3>${baru ? 'Objek baru' : 'Ubah atribut'}</h3></div>
        <form id="pvForm">${skema.map(s => {
          const v = p[s.nama] ?? ingat[s.nama] ?? '';
          const lbl = `<div class="pv-sub">${esc(s.nama)}${s.wajib ? ' *' : ''}</div>`;
          if (s.tipe === 'pilihan') return lbl + `<div class="pv-seg pv-opsi" data-kol="${esc(s.nama)}">${s.opsi.map(o => `<button type="button" data-v="${esc(o)}" class="${o === v ? 'on' : ''}">${esc(o)}</button>`).join('')}</div>`;
          return lbl + `<input class="pv-input" name="${esc(s.nama)}" value="${esc(v)}" ${s.tipe === 'angka' ? 'inputmode="decimal"' : ''}>`;
        }).join('')}
        ${baru ? '<label class="pv-cek"><input type="checkbox" id="pvIngat" checked> Ingat isian untuk objek berikutnya</label>' : ''}
        <div class="pv-aksi"><button type="button" class="tombol" id="pvBatalForm">Batal</button><button class="tombol utama">Simpan</button></div></form>`;
      $('pvForm').querySelectorAll('.pv-opsi').forEach(g => g.onclick = e => { const b = e.target.closest('button[data-v]'); if (!b) return; const on = !b.classList.contains('on'); g.querySelectorAll('button').forEach(x => x.classList.remove('on')); if (on) b.classList.add('on'); });
      $('pvBatalForm').onclick = () => { if (baru) { draft = []; gambarDraft(); perbaruiPilMode(); } panelLapisan(); };
      $('pvForm').onsubmit = async e => {
        e.preventDefault();
        const nilai = {};
        skema.forEach(s => {
          if (s.tipe === 'pilihan') { const on = $('pvForm').querySelector(`.pv-opsi[data-kol="${CSS.escape(s.nama)}"] button.on`); nilai[s.nama] = on ? on.dataset.v : ''; }
          else nilai[s.nama] = $('pvForm').elements[s.nama].value.trim();
        });
        const kurang = skema.filter(s => s.wajib && !nilai[s.nama]);
        if (kurang.length) { status('Kolom wajib belum diisi: ' + kurang.map(s => s.nama).join(', '), true); return; }
        if (baru) {
          if ($('pvIngat') && $('pvIngat').checked) localStorage.setItem('space_ingat_' + k.berkas, JSON.stringify(Object.fromEntries(Object.entries(nilai).filter(([x]) => !/^nama$/i.test(x)))));
          f.properties = Object.assign(nilai, { _uuid: uuid(), _pembuat: saya(), _dibuat: Date.now() });
          k.gj.features.push(f); draft = [];
        } else Object.assign(f.properties, nilai, { _diubah: Date.now() });
        gambarLapisan(k); gambarDraft();
        try { await simpanKerja(k); status(baru ? 'Objek tersimpan ke ' + k.nama + '. Lanjutkan objek berikutnya.' : 'Atribut diperbarui.'); }
        catch (err) { status('Gagal menyimpan ke MEGA: ' + (err.message || err), true); }
        perbaruiPilMode(); panelLapisan();
      };
      const pertama = $('pvForm').querySelector('input.pv-input'); if (pertama) pertama.focus();
    }

    /* ---------- ukur ---------- */
    function mulaiUkur() {
      batalMode(true); mode = 'ukur'; draft = [];
      $('pvSilang').classList.add('aktif'); peta.getCanvas().style.cursor = 'crosshair';
      setNav('ukur'); perbaruiPilMode();
    }
    function namaTitik(i) { let n = i, t = ''; do { t = String.fromCharCode(65 + n % 26) + t; n = Math.floor(n / 26) - 1; } while (n >= 0); return t; }

    function gambarDraft(kursor) {
      if (!siap) return;
      const pts = draft.slice(), fitur = [], lbl = [];
      const bentuk = mode === 'ukur' ? (pts.length >= 3 && ukurLuas ? 'poligon' : 'garis') : (lapDigit ? lapDigit.jenis : 'garis');
      const garisKursor = kursor && pts.length && bentuk !== 'titik' ? pts.concat([[kursor.lng, kursor.lat]]) : pts;
      if (garisKursor.length >= 2 && bentuk !== 'titik') fitur.push({ type: 'Feature', properties: {}, geometry: bentuk === 'poligon' && garisKursor.length >= 3 ? { type: 'Polygon', coordinates: [garisKursor.concat([garisKursor[0]])] } : { type: 'LineString', coordinates: garisKursor } });
      pts.forEach(p => fitur.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } }));
      if (mode === 'ukur') pts.forEach((v, i) => {
        lbl.push({ type: 'Feature', properties: { t: namaTitik(i), v: true }, geometry: { type: 'Point', coordinates: v } });
        if (i > 0) { const a = pts[i - 1]; lbl.push({ type: 'Feature', properties: { t: teksJarak(jarak(a, v)), v: false }, geometry: { type: 'Point', coordinates: [(a[0] + v[0]) / 2, (a[1] + v[1]) / 2] } }); }
      });
      peta.getSource('draft').setData({ type: 'FeatureCollection', features: fitur });
      peta.getSource('draft-lbl').setData({ type: 'FeatureCollection', features: lbl });
    }
    let ukurLuas = false;
    function perbaruiPilMode() {
      const el = $('pvMode');
      if (!mode) { el.hidden = true; return; }
      el.hidden = false;
      if (mode === 'ukur') {
        const tot = keliling(draft, false), ls = draft.length >= 3 ? luas(draft) : 0;
        el.innerHTML = `<b>Ukur</b><span>${draft.length < 2 ? 'Klik peta untuk menaruh titik A, B, C…' : 'Total ' + teksJarak(tot) + (ukurLuas && ls ? ' · Luas ' + teksLuas(ls) + ' · Keliling ' + teksJarak(keliling(draft, true)) : '')}</span>
          <button data-m="luas" class="${ukurLuas ? 'on' : ''}">Luas</button><button data-m="undo">Urungkan</button><button data-m="hapus">Hapus</button><button data-m="tutup" class="utama">Selesai</button>`;
      } else {
        const k = lapDigit, butuh = k.jenis === 'titik' ? 1 : k.jenis === 'garis' ? 2 : 3;
        el.innerHTML = `<b>Digitasi · ${esc(k.nama)}</b><span>${k.jenis === 'titik' ? 'Klik peta untuk menaruh titik' : draft.length + ' titik · klik untuk menambah, klik ganda atau Enter untuk selesai'}</span>
          ${k.jenis !== 'titik' ? `<button data-m="undo">Urungkan</button><button data-m="selesai" class="utama" ${draft.length < butuh ? 'disabled' : ''}>Selesai objek</button>` : ''}<button data-m="tutup">Tutup digitasi</button>`;
      }
      el.onclick = e => {
        const m = e.target.dataset.m; if (!m) return;
        if (m === 'undo') { draft.pop(); gambarDraft(); perbaruiPilMode(); }
        else if (m === 'hapus') { draft = []; gambarDraft(); perbaruiPilMode(); }
        else if (m === 'luas') { ukurLuas = !ukurLuas; gambarDraft(); perbaruiPilMode(); }
        else if (m === 'selesai') selesaiGambar();
        else if (m === 'tutup') batalMode();
      };
    }
    function batalMode(diam) {
      mode = null; lapDigit = null; draft = []; editObjek = null;
      if (!siap) return;
      $('pvSilang').classList.remove('aktif'); peta.getCanvas().style.cursor = '';
      gambarDraft(); perbaruiPilMode();
      if (!diam) { setNav('lapisan'); panelLapisan(); }
    }

    /* ---------- alat ---------- */
    function panelAlat() {
      panelAktif = 'alat'; setNav('alat');
      $('pvPanel').innerHTML = `<div class="pv-judul"><span class="vk-eyebrow">Alat</span><h3>Cari koordinat</h3></div>
        <input class="pv-input" id="pvCari" placeholder="-7.123456, 110.456789  atau  49S 412345 9212345">
        <div class="pv-aksi"><button class="tombol utama" id="pvCariBtn">Ke lokasi</button><button class="tombol" id="pvCariHapus">Hapus penanda</button></div>
        <div class="pv-grup">Cari objek</div>
        <input class="pv-input" id="pvCariObj" placeholder="Nama atau nomor patok">
        <div id="pvHasilObj"></div>
        <div class="pv-grup">Lainnya</div>
        <button class="pv-baris-objek" id="pvKeFoto"><b>Perbesar ke semua foto</b><small>Titik foto yang tampil sesuai filter</small></button>
        <button class="pv-baris-objek" id="pvSalin"><b>Salin koordinat tengah peta</b><small>Format desimal (lat, lon)</small></button>`;
      $('pvCariBtn').onclick = () => {
        const t = $('pvCari').value.trim();
        let ll = null;
        const m1 = t.match(/^(-?\d+(?:[.,]\d+)?)\s*[, ]\s*(-?\d+(?:[.,]\d+)?)$/);
        const m2 = t.match(/^(\d{1,2})\s*([NS])\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/i);
        if (m2) ll = dariUtm(+m2[1], m2[2].toUpperCase(), +m2[3], +m2[4]);
        else if (m1) { const a = +m1[1].replace(',', '.'), b = +m1[2].replace(',', '.'); ll = Math.abs(a) <= 90 ? [b, a] : [a, b]; }
        if (!ll) { status('Format tidak dikenali. Contoh: -7.12345, 110.45678 atau 49S 412345 9212345', true); return; }
        peta.getSource('cari').setData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: ll } }] });
        peta.flyTo({ center: ll, zoom: Math.max(peta.getZoom(), 16) });
      };
      $('pvCariHapus').onclick = () => peta.getSource('cari').setData(fcKosong());
      $('pvCariObj').oninput = e => {
        const q = e.target.value.trim().toLowerCase(); const hasil = [];
        if (q.length >= 1) S.kml.filter(k => k.gj).forEach(k => k.gj.features.forEach(f => { const s = Object.entries(f.properties || {}).filter(([x]) => x[0] !== '_').map(([, v]) => String(v)).join(' ').toLowerCase(); if (s.includes(q) && hasil.length < 30) hasil.push([k, f]); }));
        $('pvHasilObj').innerHTML = hasil.map(([k, f], i) => { const p = f.properties; return `<button class="pv-baris-objek" data-h="${i}"><b>${esc(p[k.label.field] ?? p.name ?? p.Nama ?? 'Objek')}</b><small>${esc(k.nama)}</small></button>`; }).join('');
        $('pvHasilObj').querySelectorAll('[data-h]').forEach(b => b.onclick = () => { const [k, f] = hasil[+b.dataset.h]; const bb = batasFc({ features: [f] }); if (!k.aktif) { k.aktif = true; gambarLapisan(k); } if (bb) peta.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: 80, maxZoom: 18 }); });
      };
      $('pvKeFoto').onclick = () => { S.sudahZoom = false; gambarFoto(); };
      $('pvSalin').onclick = () => { const c = peta.getCenter(); navigator.clipboard && navigator.clipboard.writeText(c.lat.toFixed(6) + ', ' + c.lng.toFixed(6)); status('Koordinat disalin.'); };
    }

    /* ---------- bilah bawah & berkas ---------- */
    $('pvNav').onclick = e => {
      const n = e.target.dataset.n; if (!n || !siap) return;
      if (n === 'lapisan') { if (mode) batalMode(); else panelLapisan(); }
      else if (n === 'alat') panelAlat();
      else if (n === 'digitasi') mulaiDigitasi();
      else if (n === 'ukur') { if (mode === 'ukur') batalMode(); else mulaiUkur(); }
      else if (n === 'label') {
        labelSemua = !labelSemua; S.kml.forEach(gambarLapisan);
        const b = $('pvNavLabel'); b.textContent = 'Label ' + (labelSemua ? 'ON' : 'OFF'); b.classList.toggle('mati', !labelSemua);
      }
    };
    $('pvFileVektor').onchange = e => { const f = e.target.files; imporVektor(f).finally(() => { e.target.value = ''; }); };
    $('pvFileRaster').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) imporRaster(f); };
    $('pvFilePaket').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) pasangPaket(f).catch(err => status('Paket peta tidak bisa dibuka: ' + (err.message || err), true)); };

    buatPeta();

    /* ---------- antarmuka untuk app.js ---------- */
    return {
      tampil() { if (peta) setTimeout(() => peta.resize(), 30); if (siap) gambarFoto(); },
      fotoBerubah() { if (siap) gambarFoto(); },
      async muatUlang() { if (siap) { batalMode(true); await muatDaftar(); } },
      // untuk ceklist: fitur (nama + geometri lat/lon) dari lapisan ke-i
      async fiturLapisan(i) {
        const k = S.kml[i]; if (!k || !(await pastikanGj(k))) return [];
        const out = [];
        const nama = p => String(p[k.label.field] ?? p.name ?? p.Nama ?? 'Objek');
        k.gj.features.forEach(f => {
          const g = f.geometry; if (!g) return;
          const satu = (t, c) => {
            if (t === 'Point') out.push({ nama: nama(f.properties || {}), tipe: 'point', latlngs: [c[1], c[0]] });
            else if (t === 'LineString') out.push({ nama: nama(f.properties || {}), tipe: 'line', latlngs: c.map(p => [p[1], p[0]]) });
            else if (t === 'Polygon') out.push({ nama: nama(f.properties || {}), tipe: 'polygon', latlngs: c[0].map(p => [p[1], p[0]]) });
          };
          if (g.type.startsWith('Multi')) g.coordinates.forEach(c => satu(g.type.slice(5), c)); else satu(g.type, g.coordinates);
        });
        return out;
      }
    };
  };
})();
