/* Ekspor dokumen DKPoint — PDF dan Word (.docx) tanpa pustaka luar.
 *
 * Dipakai tab Tabel dan Galeri: satu berkas berisi rekap tabel (No, Room,
 * Petugas, Waktu, Koordinat, Catatan) lalu lembar dokumentasi berisi foto
 * dengan keterangannya.
 *
 * PDF ditulis langsung (objek, xref, JPEG disisipkan sebagai DCTDecode) dan
 * DOCX disusun sebagai paket OOXML dengan ZIP tanpa kompresi. Tidak ada
 * jaringan, jadi tetap jalan di aplikasi desktop tanpa internet.
 */
(function (root) {
  'use strict';

  /* ---------------- util ---------------- */
  function teksLatin(s) {
    s = String(s == null ? '' : s);
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      out += c === 10 || c === 13 ? '\n' : (c >= 32 && c <= 255 ? s[i] : '?');
    }
    return out;
  }

  // Lebar Helvetica / Helvetica-Bold (1/1000 em) untuk kode ASCII 32..126.
  const W_REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
  const W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

  function lebarTeks(t, size, tebal) {
    const W = tebal ? W_BOLD : W_REG;
    let j = 0;
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i);
      j += c >= 32 && c <= 126 ? W[c - 32] : 556;
    }
    return (j / 1000) * size;
  }

  function potongKata(t, maks, size, tebal) {
    const keluar = [];
    String(t == null ? '' : t).split(/\s+/).forEach(kata => {
      if (!kata) return;
      let sisa = kata;
      while (lebarTeks(sisa, size, tebal) > maks) {
        let n = sisa.length;
        while (n > 1 && lebarTeks(sisa.slice(0, n), size, tebal) > maks) n--;
        keluar.push(sisa.slice(0, n));
        sisa = sisa.slice(n);
      }
      if (sisa) keluar.push(sisa);
    });
    return keluar;
  }

  function bungkus(t, maks, size, tebal, maksBaris) {
    const kata = potongKata(t, maks, size, tebal);
    const baris = [];
    let kini = '';
    kata.forEach(k => {
      const coba = kini ? kini + ' ' + k : k;
      if (lebarTeks(coba, size, tebal) <= maks) kini = coba;
      else { if (kini) baris.push(kini); kini = k; }
    });
    if (kini) baris.push(kini);
    const batas = maksBaris || 99;
    if (baris.length > batas) {
      const sisa = baris.slice(batas - 1).join(' ');
      baris.length = batas - 1;
      let t2 = sisa;
      while (t2 && lebarTeks(t2 + '…', maks, size, tebal) > maks) t2 = t2.slice(0, -1);
      baris.push(t2 + '…');
    }
    return baris;
  }

  function ukuranJpeg(u8) {
    if (!u8 || u8[0] !== 0xff || u8[1] !== 0xd8) return null;
    let i = 2;
    while (i < u8.length - 9) {
      if (u8[i] !== 0xff) { i++; continue; }
      const m = u8[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = (u8[i + 2] << 8) | u8[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { tinggi: (u8[i + 5] << 8) | u8[i + 6], lebar: (u8[i + 7] << 8) | u8[i + 8] };
      }
      i += 2 + len;
    }
    return null;
  }

  function gabung(keping) {
    let total = 0;
    keping.forEach(k => { total += k.length; });
    const out = new Uint8Array(total);
    let pos = 0;
    keping.forEach(k => { out.set(k, pos); pos += k.length; });
    return out;
  }

  // PDF memakai Latin-1 (font base-14 dengan WinAnsiEncoding).
  const bytes = (s) => {
    const t = teksLatin(s);
    const a = new Uint8Array(t.length);
    for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i) & 0xff;
    return a;
  };
  // Bagian DOCX adalah XML UTF-8.
  const utf8 = (s) => new TextEncoder().encode(String(s == null ? '' : s));
  const n2 = (v) => (Math.round(v * 100) / 100).toString();

  /* ---------------- PDF ---------------- */
  function pdf(dok) {
    const M = 16, PW = 595, PH = 842;
    const kolom = dok.kolom || [];
    const baris = dok.baris || [];
    const foto = dok.foto || [];
    const halaman = [];
    let ops = [];
    let y = PH - M;

    const esc = (t) => String(t).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const tulis = (x, yy, t, size, tebal, warna) => {
      ops.push('BT /' + (tebal ? 'F2' : 'F1') + ' ' + n2(size) + ' Tf ' + (warna || '0.1 0.12 0.1') + ' rg 1 0 0 1 ' + n2(x) + ' ' + n2(yy) + ' Tm (' + esc(teksLatin(t)) + ') Tj ET');
    };
    const kotak = (x, yy, w, h, isi) => { ops.push((isi || '0.94 0.95 0.94') + ' rg ' + n2(x) + ' ' + n2(yy) + ' ' + n2(w) + ' ' + n2(h) + ' re f'); };
    const garis = (x1, y1, x2, y2, w, warna) => { ops.push((warna || '0.75 0.78 0.75') + ' RG ' + n2(w || 0.5) + ' w ' + n2(x1) + ' ' + n2(y1) + ' m ' + n2(x2) + ' ' + n2(y2) + ' l S'); };
    const halamanBaru = () => { if (ops.length) halaman.push(ops); ops = []; y = PH - M; };

    halamanBaru();
    tulis(M, y - 14, dok.judul || 'REKAP DOKUMENTASI', 15, true);
    tulis(M, y - 30, dok.sub || '', 9, false, '0.32 0.38 0.33');
    tulis(M, y - 42, dok.meta || '', 8, false, '0.42 0.47 0.43');
    garis(M, y - 49, PW - M, y - 49, 0.9, '0.13 0.77 0.37');
    y -= 62;

    const lebarKolom = kolom.map(k => k.lebar);
    const totalKolom = lebarKolom.reduce((a, b) => a + b, 0);

    function kepalaTabel() {
      const tinggi = 15;
      kotak(M, y - tinggi, totalKolom, tinggi, '0.9 0.93 0.9');
      let x = M;
      kolom.forEach((k, i) => {
        tulis(x + 3, y - 10.5, k.judul, 7.4, true);
        x += lebarKolom[i];
      });
      garis(M, y - tinggi, M + totalKolom, y - tinggi, 0.6);
      y -= tinggi;
    }

    kepalaTabel();
    baris.forEach((isiBaris, idx) => {
      const sel = isiBaris.map((v, i) => bungkus(v == null ? '' : String(v), lebarKolom[i] - 6, 7.4, false, 3));
      const tinggi = Math.max(12, Math.max.apply(null, sel.map(s => s.length)) * 9 + 5);
      if (y - tinggi < M + 26) { halamanBaru(); kepalaTabel(); }
      if (idx % 2 === 1) kotak(M, y - tinggi, totalKolom, tinggi, '0.965 0.972 0.965');
      let x = M;
      sel.forEach((barisSel, i) => {
        barisSel.forEach((b, j) => tulis(x + 3, y - 10 - j * 9, b, 7.4, false));
        x += lebarKolom[i];
      });
      garis(M, y - tinggi, M + totalKolom, y - tinggi, 0.4, '0.85 0.87 0.85');
      y -= tinggi;
    });

    if (!baris.length) tulis(M + 3, y - 12, 'Tidak ada data pada saringan ini.', 8, false, '0.45 0.5 0.45');

    // Lembar dokumentasi
    if (foto.length) {
      halamanBaru();
      tulis(M, y - 14, 'LEMBAR DOKUMENTASI', 12, true);
      tulis(M, y - 28, foto.length + ' foto pada saringan ini', 8, false, '0.42 0.47 0.43');
      garis(M, y - 34, PW - M, y - 34, 0.9, '0.13 0.77 0.37');
      y -= 46;

      const celah = 13;
      const lebarSel = (PW - 2 * M - celah) / 2;
      const tinggiSel = 205;
      const kotakGambar = { w: lebarSel - 4, h: 145 };
      foto.forEach((f, i) => {
        const kol = i % 2, bar = Math.floor(i / 2) % 2;
        if (i > 0 && i % 4 === 0) { halamanBaru(); y = PH - M - 6; }
        const x = M + kol * (lebarSel + celah);
        const atas = y - bar * (tinggiSel + 8);
        const uk = ukuranJpeg(f.jpeg) || { lebar: f.w, tinggi: f.h };
        const skala = Math.min(kotakGambar.w / (uk.lebar || 1), kotakGambar.h / (uk.tinggi || 1));
        const w = (uk.lebar || 1) * skala, h = (uk.tinggi || 1) * skala;
        kotak(x, atas - kotakGambar.h, kotakGambar.w, kotakGambar.h, '0.97 0.97 0.97');
        ops.push('q ' + n2(w) + ' 0 0 ' + n2(h) + ' ' + n2(x + (kotakGambar.w - w) / 2) + ' ' + n2(atas - kotakGambar.h + (kotakGambar.h - h)) + ' cm /Im' + (i + 1) + ' Do Q');
        garis(x, atas - kotakGambar.h, x + kotakGambar.w, atas - kotakGambar.h, 0.4, '0.85 0.87 0.85');

        let ty = atas - kotakGambar.h - 11;
        bungkus(f.judul || '', lebarSel - 4, 8, true, 1).forEach(b => { tulis(x + 2, ty, b, 8, true); ty -= 9.5; });
        bungkus(f.rincian || '', lebarSel - 4, 7, false, 2).forEach(b => { tulis(x + 2, ty, b, 7, false, '0.35 0.4 0.36'); ty -= 8.5; });
        bungkus(f.catatan || '', lebarSel - 4, 7, false, 2).forEach(b => { tulis(x + 2, ty, b, 7, false, '0.25 0.3 0.26'); ty -= 8.5; });
      });
    }
    halamanBaru();

    // Kaki halaman
    const total = halaman.length;
    halaman.forEach((o, i) => {
      o.push('0.42 0.47 0.43 rg BT /F1 7 Tf 1 0 0 1 ' + M + ' ' + (M - 4) + ' Tm (spacedkpoint · Rekap dokumentasi DKPoint) Tj ET');
      const kanan = 'halaman ' + (i + 1) + ' / ' + total;
      o.push('BT /F1 7 Tf 1 0 0 1 ' + n2(PW - M - lebarTeks(kanan, 7, false)) + ' ' + (M - 4) + ' Tm (' + esc(kanan) + ') Tj ET');
    });

    // Susun objek
    const objek = [];
    const tambah = (isi) => { objek.push(isi); return objek.length; };
    tambah(''); // 1 katalog (diisi setelah nomor diketahui)
    tambah(''); // 2 pages
    tambah('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    tambah('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

    const noHalaman = [];
    halaman.forEach((o, i) => {
      const isi = o.join('\n');
      const noIsi = tambah('<< /Length ' + bytes(isi).length + ' >>\nstream\n' + isi + '\nendstream');
      const xobj = foto.map((f, j) => '/Im' + (j + 1) + ' ' + (4 + 1 + halaman.length * 2 + j) + ' 0 R').join(' ');
      noHalaman.push(tambah('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PW + ' ' + PH + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>' + (foto.length ? ' /XObject << ' + xobj + ' >>' : '') + ' >> /Contents ' + noIsi + ' 0 R >>'));
    });

    const noGambar = [];
    foto.forEach(f => {
      noGambar.push(tambah(gabung([bytes('<< /Type /XObject /Subtype /Image /Width ' + f.w + ' /Height ' + f.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + f.jpeg.length + ' >>\nstream\n'), f.jpeg, bytes('\nendstream')])));
    });
    void noGambar;

    objek[0] = '<< /Type /Catalog /Pages 2 0 R >>';
    objek[1] = '<< /Type /Pages /Count ' + noHalaman.length + ' /Kids [' + noHalaman.map(n => n + ' 0 R').join(' ') + '] >>';

    // Rakit berkas
    const potong = [];
    let posisi = 0;
    const tulisKe = (k) => { potong.push(k); posisi += k.length; };
    tulisKe(bytes('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'));
    const offset = [];
    objek.forEach((o, i) => {
      offset.push(posisi);
      tulisKe(bytes((i + 1) + ' 0 obj\n'));
      tulisKe(typeof o === 'string' ? bytes(o) : o);
      tulisKe(bytes('\nendobj\n'));
    });
    const xref = posisi;
    let x = 'xref\n0 ' + (objek.length + 1) + '\n0000000000 65535 f \n';
    offset.forEach(o => { x += String(o).padStart(10, '0') + ' 00000 n \n'; });
    x += 'trailer\n<< /Size ' + (objek.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    tulisKe(bytes(x));
    return gabung(potong);
  }

  /* ---------------- DOCX ---------------- */
  const TABEL_CRC = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = TABEL_CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function zip(daftar) {
    const lokal = [], pusat = [];
    let posisi = 0;
    const tanggal = ((2026 - 1980) << 9) | (1 << 5) | 1;
    const jam = 0;
    daftar.forEach(f => {
      const nama = bytes(f.nama);
      const data = f.data;
      const crc = crc32(data);
      const l = new Uint8Array(30 + nama.length + data.length);
      const dv = new DataView(l.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true); dv.setUint16(10, jam, true); dv.setUint16(12, tanggal, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
      dv.setUint16(26, nama.length, true); dv.setUint16(28, 0, true);
      l.set(nama, 30); l.set(data, 30 + nama.length);
      lokal.push(l);

      const p = new Uint8Array(46 + nama.length);
      const dp = new DataView(p.buffer);
      dp.setUint32(0, 0x02014b50, true); dp.setUint16(4, 20, true); dp.setUint16(6, 20, true);
      dp.setUint16(8, 0x0800, true); dp.setUint16(10, 0, true); dp.setUint16(12, jam, true); dp.setUint16(14, tanggal, true);
      dp.setUint32(16, crc, true); dp.setUint32(20, data.length, true); dp.setUint32(24, data.length, true);
      dp.setUint16(28, nama.length, true); dp.setUint16(30, 0, true); dp.setUint16(32, 0, true);
      dp.setUint16(34, 0, true); dp.setUint16(36, 0, true); dp.setUint32(38, 0, true); dp.setUint32(42, posisi, true);
      p.set(nama, 46);
      pusat.push(p);
      posisi += l.length;
    });
    const ukuranPusat = pusat.reduce((a, b) => a + b.length, 0);
    const eocd = new Uint8Array(22);
    const de = new DataView(eocd.buffer);
    de.setUint32(0, 0x06054b50, true); de.setUint16(4, 0, true); de.setUint16(6, 0, true);
    de.setUint16(8, daftar.length, true); de.setUint16(10, daftar.length, true);
    de.setUint32(12, ukuranPusat, true); de.setUint32(16, posisi, true); de.setUint16(20, 0, true);
    return gabung(lokal.concat(pusat, [eocd]));
  }

  const xmlEsc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

  function paragraf(t, opsi) {
    const o = opsi || {};
    const rpr = '<w:rPr>' + (o.tebal ? '<w:b/>' : '') + '<w:sz w:val="' + (o.ukuran || 18) + '"/>' +
      (o.warna ? '<w:color w:val="' + o.warna + '"/>' : '') + '</w:rPr>';
    const ppr = '<w:pPr>' + (o.jarak ? '<w:spacing w:before="' + o.jarak + '"/>' : '') + '</w:pPr>';
    return '<w:p>' + ppr + '<w:r>' + rpr + '<w:t xml:space="preserve">' + xmlEsc(t) + '</w:t></w:r></w:p>';
  }

  function docx(dok) {
    const baris = dok.baris || [];
    const foto = dok.foto || [];
    const kolomPt = dok.kolom || [];
    // Lebar kolom diberikan dalam poin (untuk PDF); Word memakai twips pada lebar 9638.
    const totalPt = kolomPt.reduce((a, k) => a + k.lebar, 0) || 1;
    const kolom = kolomPt.map(k => ({ judul: k.judul, lebar: Math.round((k.lebar / totalPt) * 9638) }));
    const media = [];
    const relasi = [];

    const sel = (t, opsi) => {
      const o = opsi || {};
      return '<w:tc><w:tcPr><w:tcW w:w="' + (o.lebar || 1000) + '" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>' +
        paragraf(t, { tebal: o.tebal, ukuran: o.ukuran || 15 }) + '</w:tc>';
    };

    let isi = '';
    isi += paragraf(dok.judul || 'REKAP DOKUMENTASI', { tebal: true, ukuran: 30 });
    isi += paragraf(dok.sub || '', { ukuran: 18, warna: '4A5A4C' });
    isi += paragraf(dok.meta || '', { ukuran: 15, warna: '6B7A6C' });

    isi += '<w:tbl><w:tblPr><w:tblW w:w="9638" w:type="dxa"/><w:tblBorders>' +
      ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => '<w:' + s + ' w:val="single" w:sz="4" w:space="0" w:color="C9D2CA"/>').join('') +
      '</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
      kolom.map(k => '<w:gridCol w:w="' + k.lebar + '"/>').join('') + '</w:tblGrid>';

    isi += '<w:tr><w:trPr><w:tblHeader/></w:trPr>' +
      kolom.map(k => sel(k.judul, { lebar: k.lebar, tebal: true, ukuran: 14 })).join('') + '</w:tr>';
    baris.forEach(r => {
      isi += '<w:tr>' + r.map((v, i) => sel(v == null ? '' : String(v), { lebar: kolom[i].lebar, ukuran: 14 })).join('') + '</w:tr>';
    });
    isi += '</w:tbl>';

    if (foto.length) {
      isi += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
      isi += paragraf('LEMBAR DOKUMENTASI', { tebal: true, ukuran: 24, jarak: 240 });
      isi += paragraf(foto.length + ' foto pada saringan ini', { ukuran: 15, warna: '6B7A6C' });

      foto.forEach((f, i) => {
        const nama = 'foto' + (i + 1) + '.jpeg';
        media.push({ nama: nama, data: f.jpeg });
        const rid = 'rIdImg' + (i + 1);
        relasi.push('<Relationship Id="' + rid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/' + nama + '"/>');
        const lebarEmu = 3060000;                                     // 8,5 cm
        const tinggiEmu = Math.round(lebarEmu * ((f.h || 3) / (f.w || 4)));
        isi += '<w:p><w:pPr><w:spacing w:before="200"/></w:pPr><w:r><w:drawing>' +
          '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
          '<wp:extent cx="' + lebarEmu + '" cy="' + tinggiEmu + '"/>' +
          '<wp:docPr id="' + (i + 1) + '" name="Foto ' + (i + 1) + '"/>' +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
          '<pic:pic><pic:nvPicPr><pic:cNvPr id="' + (i + 1) + '" name="' + nama + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
          '<pic:blipFill><a:blip r:embed="' + rid + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
          '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + lebarEmu + '" cy="' + tinggiEmu + '"/></a:xfrm>' +
          '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
          '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
        isi += paragraf(f.judul || '', { tebal: true, ukuran: 17, jarak: 120 });
        if (f.rincian) isi += paragraf(f.rincian, { ukuran: 14, warna: '5A6A5B' });
        if (f.catatan) isi += paragraf(f.catatan, { ukuran: 14, warna: '6B7A6C' });
      });
    }

    const dokumen = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' + isi +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>';

    const daftar = [
      { nama: '[Content_Types].xml', data: utf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>') },
      { nama: '_rels/.rels', data: utf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>') },
      { nama: 'word/document.xml', data: utf8(dokumen) },
      { nama: 'word/_rels/document.xml.rels', data: utf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + relasi.join('') + '</Relationships>') }
    ];
    media.forEach(m => daftar.push({ nama: 'word/media/' + m.nama, data: m.data }));
    return zip(daftar);
  }

  root.EksporDkpoint = { pdf: pdf, docx: docx, ukuranJpeg: ukuranJpeg };
})(typeof window !== 'undefined' ? window : globalThis);
