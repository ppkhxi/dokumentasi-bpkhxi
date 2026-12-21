/* Kanal PTT per room DKPoint — Cloudflare Pages Function.
 * - POST { room } -> { ok, room, code, kode, relay }
 * - Kode undangan 12 huruf dibuat sekali per room lewat relay Raka PTT (POST /family),
 *   lalu disimpan permanen di tabel `ptt_room` D1 (binding DB, dibuat otomatis bila belum ada).
 * - Room LOKAL tidak punya kanal bersama sehingga ditolak.
 * - Semua pengguna DKPoint di room yang sama otomatis mendapat kode yang sama. */

const JSON_HDR = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const RELAY_BAWAAN = 'https://raka-ptt-relay.onrender.com';
const ALFABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // sama dengan relay Raka PTT

function balas(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: JSON_HDR });
}

function rapikanRoom(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
    .slice(0, 60);
}

function kodeBersih(v) {
  const s = String(v == null ? '' : v).toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (s.length !== 12) return '';
  for (const ch of s) if (!ALFABET.includes(ch)) return '';
  return s;
}

function cantik(kode) {
  return kode.match(/.{1,4}/g).join('-');
}

function relayWs(url) {
  return String(url || RELAY_BAWAAN)
    .trim()
    .replace(/\/+$/, '')
    .replace(/^https:\/\//i, 'wss://')
    .replace(/^http:\/\//i, 'ws://');
}

async function pastikanTabel(env) {
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS ptt_room (room TEXT PRIMARY KEY, code TEXT NOT NULL, relay TEXT, dibuat TEXT NOT NULL)'
  ).run();
}

export async function onRequestPost({ request, env }) {
  let p;
  try { p = await request.json(); }
  catch (e) { return balas({ ok: false, pesan: 'Permintaan tidak valid' }, 400); }

  const room = rapikanRoom(p && p.room);
  if (!room) return balas({ ok: false, pesan: 'Nama room wajib diisi' }, 400);
  if (room === 'LOKAL') {
    return balas({ ok: false, pesan: 'PTT membutuhkan room kerja bersama, bukan room LOKAL' }, 400);
  }
  if (!env.DB) return balas({ ok: false, pesan: 'Penyimpanan kanal PTT belum dikonfigurasi' }, 503);

  try {
    await pastikanTabel(env);

    const ada = await env.DB.prepare('SELECT code, relay FROM ptt_room WHERE room = ?').bind(room).first();
    const kodeAda = kodeBersih(ada && ada.code);
    if (kodeAda) {
      return balas({
        ok: true, room,
        code: cantik(kodeAda), kode: kodeAda,
        relay: relayWs(ada.relay || env.PTT_RELAY)
      });
    }

    const relayHttp = String(env.PTT_RELAY || RELAY_BAWAAN).trim().replace(/\/+$/, '');
    let r;
    try {
      r = await fetch(relayHttp + '/family', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(env.PTT_CREATE_KEY ? { key: env.PTT_CREATE_KEY } : {}),
        signal: AbortSignal.timeout(15000)
      });
    } catch (e) {
      return balas({ ok: false, pesan: 'Server relay PTT tidak dapat dihubungi. Coba lagi.' }, 502);
    }

    let j = {};
    try { j = await r.json(); } catch (e) { /* jawaban bukan JSON */ }
    if (!r.ok) {
      if (r.status === 429) return balas({ ok: false, pesan: 'Server relay sedang membatasi pembuatan kanal. Coba lagi nanti.' }, 503);
      return balas({ ok: false, pesan: j.error || 'Server relay PTT menolak permintaan' }, 502);
    }
    const kodeBaru = kodeBersih(j.code);
    if (!kodeBaru) return balas({ ok: false, pesan: 'Jawaban server relay PTT tidak valid' }, 502);

    await env.DB.prepare(
      'INSERT OR IGNORE INTO ptt_room (room, code, relay, dibuat) VALUES (?, ?, ?, ?)'
    ).bind(room, kodeBaru, relayHttp, new Date().toISOString()).run();

    // Baca ulang: bila dua permintaan datang bersamaan, semua klien memakai kode yang tersimpan.
    const simpan = await env.DB.prepare('SELECT code, relay FROM ptt_room WHERE room = ?').bind(room).first();
    const kodeFinal = kodeBersih(simpan && simpan.code) || kodeBaru;
    return balas({
      ok: true, room,
      code: cantik(kodeFinal), kode: kodeFinal,
      relay: relayWs((simpan && simpan.relay) || relayHttp)
    });
  } catch (err) {
    return balas({ ok: false, pesan: 'Gagal menyiapkan kanal PTT' }, 500);
  }
}
