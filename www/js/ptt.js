/* Walkie-talkie DKPoint — kanal suara otomatis mengikuti room aktif.
 * - Di APK Android memakai jembatan native PttService (tetap jalan saat layar terkunci).
 * - Di peramban/PWA memakai WebSocket + IMA ADPCM + WebAudio (tanpa pustaka luar).
 * - Kode kanal per room diambil dari /api/ptt (disimpan di D1, sekali dibuat per room). */
(function () {
  'use strict';

  const ALFABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const RELAY_BAWAAN = 'wss://raka-ptt-relay.onrender.com';
  const SR = 8000, FS = 320, HB = 4, FB = HB + FS / 2;
  const IDX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
  const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
    50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
    253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
    1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
    3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442,
    11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  class Encoder {
    constructor() { this.p = 0; this.i = 0; }
    sample(s) {
      const step = STEP[this.i];
      let diff = s - this.p, code = 0;
      if (diff < 0) { code = 8; diff = -diff; }
      let delta = step >> 3;
      if (diff >= step) { code |= 4; diff -= step; delta += step; }
      if (diff >= (step >> 1)) { code |= 2; diff -= step >> 1; delta += step >> 1; }
      if (diff >= (step >> 2)) { code |= 1; delta += step >> 2; }
      this.p = clamp(code & 8 ? this.p - delta : this.p + delta, -32768, 32767);
      this.i = clamp(this.i + IDX[code], 0, 88);
      return code;
    }
    encode(pcm) {
      const out = new Uint8Array(FB);
      out[0] = this.p & 0xFF; out[1] = (this.p >> 8) & 0xFF; out[2] = this.i; out[3] = 0;
      for (let k = 0, o = HB; k < FS; k += 2) {
        const lo = this.sample(pcm[k]);
        const hi = this.sample(pcm[k + 1]);
        out[o++] = lo | (hi << 4);
      }
      return out;
    }
  }

  function decode(buf) {
    const f = new Uint8Array(buf);
    if (f.length !== FB) return null;
    let p = ((f[0] | (f[1] << 8)) << 16) >> 16, i = clamp(f[2], 0, 88);
    const out = new Float32Array(FS);
    let s = 0;
    for (let b = HB; b < FB; b++) {
      const v = f[b];
      for (const code of [v & 15, v >> 4]) {
        const step = STEP[i];
        let delta = step >> 3;
        if (code & 4) delta += step;
        if (code & 2) delta += step >> 1;
        if (code & 1) delta += step >> 2;
        p = clamp(code & 8 ? p - delta : p + delta, -32768, 32767);
        i = clamp(i + IDX[code], 0, 88);
        out[s++] = p / 32768;
      }
    }
    return out;
  }

  function normRoom(v) {
    return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 60);
  }
  function normKode(v) {
    return String(v == null ? '' : v).toUpperCase().replace(/[^0-9A-Z]/g, '');
  }
  function kodeValid(c) {
    return c.length === 12 && [...c].every(ch => ALFABET.includes(ch));
  }
  function prettyKode(c) {
    return String(c || '').match(/.{1,4}/g) ? String(c || '').match(/.{1,4}/g).join('-') : '';
  }
  function appState() {
    try { return (typeof S !== 'undefined' && S) ? S : (window.S || null); } catch (e) { return window.S || null; }
  }
  function namaSaya() {
    try {
      const st = appState();
      const n = String((st && st.nama) || 'Petugas').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 24);
      return n || 'Petugas';
    } catch (e) { return 'Petugas'; }
  }
  function toast(t) {
    try { if (typeof window.pesan === 'function') { window.pesan(t); return; } } catch (e) {}
  }
  function el(id) { return document.getElementById(id); }

  /* ---------- Mesin PTT web (peramban / PWA) ---------- */
  class WebPtt {
    constructor(opt) {
      this.relay = String(opt.relay || RELAY_BAWAAN).trim().replace(/\/+$/, '').replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
      this.code = opt.code;
      this.name = opt.name;
      this.onState = opt.onState || function () {};

      this.ws = null;
      this.connected = false;
      this.wantConnect = false;
      this.retry = 0;
      this.retryTimer = null;
      this.members = [];
      this.talker = null;
      this.message = null;
      this.fatal = false;

      this.wantTalk = false;
      this.granted = false;
      this.enc = null;
      this.frame = new Int16Array(FS);
      this.fpos = 0;

      this.ctx = null;
      this.gainOut = null;
      this.mic = null;
      this.proc = null;
      this.playAt = 0;
      this.loud = true;
      this.lp1 = 0; this.lp2 = 0; this.last = 0; this.rpos = 1;
      this.destroyed = false;
      this.paused = !!opt.paused;
      this.vox = !!opt.vox;
      this.voxLevel = opt.voxLevel == null ? 1 : clamp(Number(opt.voxLevel) || 0, 0, 2);
      this.voxThreshold = this.voxLevel === 0 ? 0.095 : this.voxLevel === 2 ? 0.032 : 0.055;
      this.voxHits = 0;
      this.voxActive = false;
      this.voxSilentAt = 0;
    }

    snapshot() {
      return {
        running: true,
        connected: this.connected,
        members: this.members.slice(),
        talker: this.talker,
        meTalking: this.granted,
        waiting: this.wantTalk && !this.granted,
        message: this.message,
        fatal: this.fatal
      };
    }
    emit() { if (!this.destroyed) this.onState(this.snapshot()); }

    setPaused(nyala) {
      this.paused = !!nyala;
      if (this.paused) {
        this.voxActive = false;
        this.voxHits = 0;
        this.releaseTalk();
        this.wantTalk = false;
        if (this.gainOut) this.gainOut.gain.value = 0;
        this.stopMic();
        this.emit();
      } else {
        this.ensureAudio().then(() => {
          if (this.gainOut) this.gainOut.gain.value = this.paused ? 0 : (this.loud ? 1.8 : 1.15);
        }).catch(() => {});
        this.emit();
        this.siapVox();
      }
    }

    setVox(nyala, level) {
      this.vox = !!nyala;
      this.voxLevel = level == null ? 1 : clamp(Number(level) || 0, 0, 2);
      this.voxThreshold = this.voxLevel === 0 ? 0.095 : this.voxLevel === 2 ? 0.032 : 0.055;
      this.voxHits = 0;
      if (!this.vox) {
        this.voxActive = false;
        if (!this.granted && !this.wantTalk) this.stopMic();
      } else this.siapVox();
    }

    siapVox() {
      if (!this.vox || this.paused || !this.connected || this.destroyed) return;
      this.ensureMic().then(ok => {
        if (!ok) return;
        if (!this.vox && !this.granted && !this.wantTalk) this.stopMic();
      }).catch(() => {});
    }

    mulai() {
      this.destroyed = false;
      this.wantConnect = true;
      this.retry = 0;
      this.connect();
    }

    lepas() {
      this.destroyed = true;
      this.wantConnect = false;
      clearTimeout(this.retryTimer);
      this.wantTalk = false;
      this.granted = false;
      if (this.ws) {
        const s = this.ws;
        this.ws = null;
        try { s.send(JSON.stringify({ t: 'end' })); } catch (e) {}
        try { s.close(); } catch (e) {}
      }
      this.stopMic();
      this.connected = false;
      this.talker = null;
      this.members = [];
      this.voxActive = false;
      this.voxHits = 0;
      this.voxSilentAt = 0;
    }

    urlWs() {
      return this.relay + '/?code=' + encodeURIComponent(prettyKode(this.code)) + '&name=' + encodeURIComponent(this.name);
    }

    connect() {
      clearTimeout(this.retryTimer);
      if (!this.wantConnect || this.destroyed) return;
      let s;
      try { s = new WebSocket(this.urlWs()); }
      catch (e) { this.scheduleRetry(); return; }
      s.binaryType = 'arraybuffer';
      this.ws = s;

      s.onopen = () => {
        if (this.ws !== s || this.destroyed) return;
        this.connected = true;
        this.retry = 0;
        this.message = null;
        this.emit();
        this.siapVox();
      };

      s.onmessage = (e) => {
        if (this.ws !== s || this.destroyed) return;
        if (typeof e.data !== 'string') {
          const pcm = decode(e.data);
          if (pcm) this.play(pcm);
          return;
        }
        let m;
        try { m = JSON.parse(e.data); } catch (x) { return; }
        if (m.t === 'members') {
          this.members = Array.isArray(m.names) ? m.names : [];
        } else if (m.t === 'talk') {
          this.talker = m.name || 'Anggota';
          this.playAt = 0;
        } else if (m.t === 'idle') {
          if (this.talker) this.beep(880, 90);
          this.talker = null;
        } else if (m.t === 'granted') {
          if (!this.wantTalk) {
            try { s.send(JSON.stringify({ t: 'end' })); } catch (x) {}
            return;
          }
          this.granted = true;
          this.enc = new Encoder();
          this.fpos = 0;
          this.message = null;
          this.beep(1200, 70);
        } else if (m.t === 'busy') {
          this.wantTalk = false;
          this.granted = false;
          this.voxActive = false;
          this.message = (m.name || 'Anggota lain') + ' sedang bicara';
          this.beep(520, 90);
        }
        this.emit();
      };

      s.onclose = (e) => {
        if (this.ws !== s || this.destroyed) return;
        this.ws = null;
        this.connected = false;
        this.granted = false;
        this.wantTalk = false;
        this.talker = null;
        this.members = [];
        this.voxActive = false;
        this.voxHits = 0;
        this.voxSilentAt = 0;
        if (e.code === 4004 || e.code === 4003 || e.code === 4029) {
          this.fatal = true;
          this.wantConnect = false;
          this.message = e.code === 4003
            ? 'Kode kanal sudah dicabut server.'
            : e.code === 4029
              ? 'Terlalu banyak percobaan. Coba lagi beberapa menit.'
              : 'Kode kanal tidak dikenali server.';
        } else if (this.wantConnect) {
          this.scheduleRetry();
        }
        this.emit();
      };
    }

    scheduleRetry() {
      if (!this.wantConnect || this.destroyed) return;
      const delay = Math.min(2000 * Math.pow(2, this.retry), 60000);
      this.retry = Math.min(this.retry + 1, 6);
      this.message = 'Menyambung ulang dalam ' + Math.round(delay / 1000) + ' detik…';
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        if (this.wantConnect && !this.destroyed) this.connect();
      }, delay);
      this.emit();
    }

    async ensureAudio() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) { this.message = 'Peramban ini belum mendukung suara PTT.'; return false; }
        try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch (e) {}
        this.ctx = window.__pttAudioCtx || new AC();
        window.__pttAudioCtx = this.ctx;
      }
      if (!this.gainOut) {
        this.gainOut = this.ctx.createGain();
        this.gainOut.gain.value = this.paused ? 0 : (this.loud ? 1.8 : 1.15);
        this.gainOut.connect(this.ctx.destination);
      }
      if (this.ctx.state !== 'running') {
        try { await this.ctx.resume(); } catch (e) {}
      }
      return true;
    }

    async ensureMic() {
      const audioOk = await this.ensureAudio();
      if (!audioOk) { this.emit(); return false; }
      if (this.mic) return true;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.message = 'Mikrofon hanya tersedia lewat https atau aplikasi Android.';
        this.emit();
        return false;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
        });
        this.mic = stream;
        const src = this.ctx.createMediaStreamSource(stream);
        this.proc = this.ctx.createScriptProcessor(2048, 1, 1);
        this.proc.onaudioprocess = (e) => {
          const inp = e.inputBuffer.getChannelData(0);
          e.outputBuffer.getChannelData(0).fill(0);
          if (this.paused) return;
          if (this.granted) {
            if (this.voxActive) {
              let jumlah = 0;
              for (let k = 0; k < inp.length; k++) jumlah += inp[k] * inp[k];
              const rms = Math.sqrt(jumlah / inp.length);
              if (rms > this.voxThreshold * 0.65) this.voxSilentAt = 0;
              else if (!this.voxSilentAt) this.voxSilentAt = Date.now();
              else if (Date.now() - this.voxSilentAt > 850) {
                this.voxActive = false;
                this.voxSilentAt = 0;
                this.releaseTalk();
                return;
              }
            }
            this.feed(inp);
          } else if (this.vox && this.connected && !this.talker && !this.wantTalk) {
            let jumlah = 0;
            for (let k = 0; k < inp.length; k++) jumlah += inp[k] * inp[k];
            const rms = Math.sqrt(jumlah / inp.length);
            if (rms > this.voxThreshold) {
              this.voxHits++;
              if (this.voxHits >= 3) {
                this.voxHits = 0;
                this.voxSilentAt = 0;
                this.pressTalk(true);
              }
            } else this.voxHits = 0;
          }
        };
        src.connect(this.proc);
        this.proc.connect(this.ctx.destination);
        return true;
      } catch (e) {
        this.message = 'Izin mikrofon ditolak. Izinkan mikrofon untuk aplikasi ini.';
        this.emit();
        return false;
      }
    }

    stopMic() {
      if (this.mic) {
        try { this.mic.getTracks().forEach(t => t.stop()); } catch (e) {}
        this.mic = null;
      }
      if (this.proc) {
        try { this.proc.disconnect(); } catch (e) {}
        this.proc = null;
      }
    }

    feed(inp) {
      if (!this.ctx) return;
      const fs = this.ctx.sampleRate, ratio = fs / SR, a = 1 - Math.exp(-2 * Math.PI * 3400 / fs);
      const n = inp.length, buf = new Float32Array(n + 1);
      buf[0] = this.last;
      for (let k = 0; k < n; k++) {
        this.lp1 += a * (inp[k] - this.lp1);
        this.lp2 += a * (this.lp1 - this.lp2);
        buf[k + 1] = this.lp2;
      }
      this.last = buf[n];
      while (this.rpos < n) {
        const i = Math.floor(this.rpos), f = this.rpos - i;
        const v = buf[i] * (1 - f) + buf[i + 1] * f;
        this.frame[this.fpos++] = clamp(Math.round(v * 32767 * 1.4), -32768, 32767);
        if (this.fpos === FS) {
          this.fpos = 0;
          if (this.ws && this.ws.readyState === 1 && this.granted && this.enc) {
            try { this.ws.send(this.enc.encode(this.frame)); } catch (e) {}
          }
        }
        this.rpos += ratio;
      }
      this.rpos -= n;
    }

    // Penguat otomatis: suara pelan dari HP pengirim dinaikkan ke level yang sama,
    // lalu dibatasi lembut agar tidak pecah.
    agc(pcm) {
      let jml = 0;
      for (let i = 0; i < pcm.length; i++) jml += pcm[i] * pcm[i];
      const rms = Math.sqrt(jml / pcm.length);
      if (this.agcGain == null) this.agcGain = 2.5;
      if (rms > 0.006) {
        const mau = Math.min(8, Math.max(1, 0.2 / rms));
        this.agcGain += (mau - this.agcGain) * (mau < this.agcGain ? 0.5 : 0.12);
      }
      const g = this.agcGain, out = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) {
        const y = pcm[i] * g, a = Math.abs(y);
        out[i] = a <= 0.75 ? y : Math.sign(y) * Math.min(0.99, 0.75 + (a - 0.75) * 0.25);
      }
      return out;
    }

    play(pcm) {
      if (this.paused) return;
      if (!this.ctx || this.ctx.state !== 'running') return;
      pcm = this.agc(pcm);
      const fs = this.ctx.sampleRate, ratio = fs / SR, n = Math.round(FS * ratio);
      const b = this.ctx.createBuffer(1, n, fs), d = b.getChannelData(0);
      for (let j = 0; j < n; j++) {
        const t = j / ratio, i = Math.floor(t), f = t - i;
        d[j] = pcm[i] * (1 - f) + (i + 1 < FS ? pcm[i + 1] : pcm[i]) * f;
      }
      const s = this.ctx.createBufferSource();
      s.buffer = b;
      s.connect(this.gainOut);
      const now = this.ctx.currentTime;
      if (this.playAt < now + 0.03) this.playAt = now + 0.15;
      s.start(this.playAt);
      this.playAt += b.duration;
    }

    beep(freq, ms) {
      if (this.paused) return;
      if (!this.ctx || this.ctx.state !== 'running') return;
      try {
        const o = this.ctx.createOscillator(), g = this.ctx.createGain();
        o.frequency.value = freq;
        g.gain.value = 0.15;
        o.connect(g);
        g.connect(this.ctx.destination);
        o.start();
        o.stop(this.ctx.currentTime + ms / 1000);
      } catch (e) {}
    }

    async tesSuara() {
      const ok = await this.ensureAudio();
      if (!ok) { this.emit(); return; }
      this.beep(880, 120);
      setTimeout(() => this.beep(1320, 120), 180);
      this.message = null;
      this.emit();
      toast('Nada tes diputar. Suara PTT siap.');
    }

    async pressTalk(auto) {
      if (this.paused) { this.message = 'PTT sedang dijeda.'; this.emit(); return; }
      if (!this.connected) { this.voxActive = false; this.message = 'Belum tersambung ke server.'; this.emit(); return; }
      if (this.talker) { this.voxActive = false; this.message = this.talker + ' sedang bicara.'; this.emit(); return; }
      if (this.wantTalk) return;
      this.wantTalk = true;
      this.voxActive = !!auto;
      this.voxSilentAt = 0;
      this.message = null;
      this.emit();
      const ok = await this.ensureMic();
      if (!ok || !this.wantTalk || this.destroyed) { this.wantTalk = false; this.voxActive = false; this.emit(); return; }
      this.lp1 = this.lp2 = this.last = 0;
      this.rpos = 1;
      if (this.ws && this.ws.readyState === 1) {
        try { this.ws.send(JSON.stringify({ t: 'start' })); } catch (e) {}
      }
    }

    releaseTalk() {
      if (!this.wantTalk && !this.granted) return;
      this.wantTalk = false;
      if (this.ws && this.ws.readyState === 1) {
        try { this.ws.send(JSON.stringify({ t: 'end' })); } catch (e) {}
      }
      if (this.granted) this.beep(600, 60);
      this.granted = false;
      this.voxActive = false;
      this.voxSilentAt = 0;
      this.emit();
    }
  }

  /* ---------- Keadaan UI ---------- */
  let token = 0;
  let roomAktif = '';
  let kode = '';
  let relay = '';
  let native = null;
  let mode = 'idle'; // idle | loading | error | lokal | web | native
  let web = null;
  let pollTimer = null;
  let snapshot = { running: false, connected: false, members: [], talker: null, meTalking: false, waiting: false, message: null, fatal: false };
  let pesanError = '';
  let tombolDitekan = false;
  let wakeLock = null;
  let layarOn = false;
  let izinDiminta = false;
  let cobaTerakhir = 0;

  /* ---------- Setelan PTT (jeda, VOX, popup layar kunci) ---------- */
  const SETELAN_KEY = 'dkpoint_ptt_setelan';
  let setelan = { paused: false, vox: false, voxLevel: 1, popupLock: true };
  let izinPopup = true;

  function bacaSetelanLokal() {
    try {
      const o = JSON.parse(localStorage.getItem(SETELAN_KEY) || '{}');
      if (o && typeof o === 'object') {
        setelan = {
          paused: !!o.paused,
          vox: !!o.vox,
          voxLevel: o.voxLevel == null ? 1 : clamp(Number(o.voxLevel) || 0, 0, 2),
          popupLock: o.popupLock !== false
        };
      }
    } catch (e) {}
  }
  function simpanSetelanLokal() {
    try { localStorage.setItem(SETELAN_KEY, JSON.stringify(setelan)); } catch (e) {}
  }
  bacaSetelanLokal();

  function bacaSetelanNative() {
    if (!native) return;
    let o = null;
    try {
      if (typeof native.pttSetelan === 'function') o = JSON.parse(native.pttSetelan() || '{}');
    } catch (e) { o = null; }
    if (!o) return;
    if (typeof o.paused === 'boolean') setelan.paused = o.paused;
    if (typeof o.vox === 'boolean') setelan.vox = o.vox;
    if (typeof o.voxLevel === 'number') setelan.voxLevel = clamp(o.voxLevel | 0, 0, 2);
    if (typeof o.popupLock === 'boolean') setelan.popupLock = o.popupLock;
    if (typeof o.fullscreen === 'boolean') izinPopup = o.fullscreen;
    simpanSetelanLokal();
  }

  function ubahSetelan(baru) {
    setelan = Object.assign({}, setelan, baru);
    setelan.voxLevel = clamp(Number(setelan.voxLevel) || 0, 0, 2);
    setelan.paused = !!setelan.paused;
    setelan.vox = !!setelan.vox;
    setelan.popupLock = !!setelan.popupLock;
    simpanSetelanLokal();
    if (native) {
      try {
        if (typeof native.pttSetelanSimpan === 'function') native.pttSetelanSimpan(JSON.stringify(setelan));
      } catch (e) {}
      if (setelan.vox && !izinNativeAda()) {
        try { if (native.pttMintaIzinMikrofon) native.pttMintaIzinMikrofon(); } catch (e) {}
      }
    }
    if (web) { web.setPaused(setelan.paused); web.setVox(setelan.vox, setelan.voxLevel); }
    render();
  }

  function nativeBridge() {
    try {
      const N = window.DokumentasiNative;
      if (N && typeof N.pttMulai === 'function' && typeof N.pttStatus === 'function') return N;
    } catch (e) {}
    return null;
  }
  function izinNativeAda() {
    try { return native && typeof native.pttIzinMikrofon === 'function' ? !!native.pttIzinMikrofon() : true; }
    catch (e) { return true; }
  }

  function resetState() {
    snapshot = { running: false, connected: false, members: [], talker: null, meTalking: false, waiting: false, message: null, fatal: false };
    pesanError = '';
    tombolDitekan = false;
  }

  function hentikanSesi() {
    token++;
    clearInterval(pollTimer);
    pollTimer = null;
    if (web) { try { web.lepas(); } catch (e) {} web = null; }
    if (native) {
      try { native.pttBicara(false); } catch (e) {}
      try { native.pttBerhenti(); } catch (e) {}
    }
    lepasWake();
    layarOn = false;
    native = null;
    kode = '';
    relay = '';
    mode = 'idle';
    resetState();
  }

  function mulaiPollNative(my) {
    clearInterval(pollTimer);
    izinDiminta = false;
    cobaTerakhir = 0;
    const tick = () => {
      if (my !== token || !native) return;
      let s = null;
      try { s = JSON.parse(native.pttStatus()); } catch (e) {}
      if (s) {
        snapshot = {
          running: !!s.running,
          connected: !!s.connected,
          members: Array.isArray(s.members) ? s.members : [],
          talker: s.talker || null,
          meTalking: !!s.meTalking,
          waiting: !!s.waiting,
          message: s.message || null,
          fatal: false
        };
        if (typeof s.paused === 'boolean') setelan.paused = s.paused;
        if (typeof s.vox === 'boolean') setelan.vox = s.vox;
        if (typeof s.voxLevel === 'number') setelan.voxLevel = clamp(s.voxLevel | 0, 0, 2);
        if (typeof s.popupLock === 'boolean') setelan.popupLock = s.popupLock;
        if (typeof s.fullscreen === 'boolean') izinPopup = s.fullscreen;
      }
      if (!snapshot.running) {
        const fatal = /tidak valid|dicabut|Terlalu banyak|Ditolak server/i.test(snapshot.message || '');
        snapshot.fatal = fatal;
        if (!fatal) {
          if (!izinNativeAda()) {
            if (!izinDiminta) {
              izinDiminta = true;
              try { if (native.pttMintaIzinMikrofon) native.pttMintaIzinMikrofon(); } catch (e) {}
            }
          } else if (Date.now() - cobaTerakhir > 2000) {
            cobaTerakhir = Date.now();
            try { if (typeof native.pttRoom === 'function') native.pttRoom(roomAktif); } catch (e) {}
            try { native.pttMulai(relay, kode, namaSaya()); } catch (e) {}
          }
        }
      } else if (snapshot.connected) {
        izinDiminta = false;
      }
      render();
    };
    tick();
    pollTimer = setInterval(tick, 350);
  }

  async function mulaiSesi(my) {
    const N = nativeBridge();
    if (N) {
      native = N;
      mode = 'native';
      bacaSetelanNative();
      let ok = false;
      try { if (typeof N.pttRoom === 'function') N.pttRoom(roomAktif); } catch (e) {}
      try { ok = !!N.pttMulai(relay, kode, namaSaya()); } catch (e) { ok = false; }
      render();
      if (!ok) {
        try { if (N.pttMintaIzinMikrofon) N.pttMintaIzinMikrofon(); } catch (e) {}
      }
      mulaiPollNative(my);
    } else {
      native = null;
      mode = 'web';
      web = new WebPtt({
        relay, code: kode, name: namaSaya(),
        paused: setelan.paused, vox: setelan.vox, voxLevel: setelan.voxLevel,
        onState: (s) => { if (my !== token) return; snapshot = s; render(); }
      });
      web.mulai();
      render();
    }
  }

  function buka() {
    const st = appState();
    const roomBaru = normRoom(st && st.room);
    if ((mode === 'native' || mode === 'web') && roomAktif === roomBaru && snapshot.running && !snapshot.fatal) {
      render();
      return;
    }
    if (mode === 'lokal' && roomAktif === roomBaru) {
      render();
      return;
    }
    const N = nativeBridge();
    let nativeJalan = false;
    if (N) {
      try {
        const s = JSON.parse(N.pttStatus());
        nativeJalan = !!(s && s.running && roomBaru && normRoom(s.room) === roomBaru);
      } catch (e) {}
    }
    if (nativeJalan) {
      clearInterval(pollTimer);
      pollTimer = null;
      if (web) { try { web.lepas(); } catch (e) {} web = null; }
      lepasWake();
      layarOn = false;
      native = N;
      mode = 'native';
      kode = '';
      relay = '';
    } else {
      hentikanSesi();
    }
    const my = ++token;
    roomAktif = roomBaru;
    resetState();
    render();

    if (!roomAktif || roomAktif === 'LOKAL') {
      if (nativeJalan) hentikanSesi();
      mode = 'lokal';
      render();
      return;
    }

    mode = 'loading';
    render();
    // Sentuhan pengguna saat membuka layar dipakai membangunkan AudioContext (peramban).
    if (!nativeBridge()) {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC && !window.__pttAudioCtx) window.__pttAudioCtx = new AC();
        if (window.__pttAudioCtx && window.__pttAudioCtx.state === 'suspended') window.__pttAudioCtx.resume().catch(() => {});
      } catch (e) {}
    }

    fetch('/api/ptt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: roomAktif })
    }).then(async (r) => {
      let j = null;
      try { j = await r.json(); } catch (e) {}
      if (!r.ok || !j || !j.ok) throw new Error((j && j.pesan) || 'Gagal menyiapkan kanal PTT');
      return j;
    }).then((j) => {
      if (my !== token) return;
      const c = normKode(j.kode || j.code);
      if (!kodeValid(c)) throw new Error('Kode kanal PTT tidak valid');
      kode = c;
      relay = String(j.relay || RELAY_BAWAAN).trim().replace(/\/+$/, '');
      mulaiSesi(my);
    }).catch((err) => {
      if (my !== token) return;
      mode = 'error';
      pesanError = (err && err.message) ? err.message : 'Gagal menyiapkan kanal PTT';
      render();
    });
  }

  function berhenti() {
    hentikanSesi();
    mode = 'idle';
    // Bersihkan tampilan agar tidak menampilkan status lama saat dibuka kembali.
    roomAktif = '';
    render();
  }

  function bukaUlang() {
    buka();
  }

  function tombolCobaLagi() {
    if (mode === 'error') { buka(); return; }
    if (mode === 'native' && native) {
      izinDiminta = false;
      cobaTerakhir = 0;
      try {
        if (!izinNativeAda() && native.pttMintaIzinMikrofon) native.pttMintaIzinMikrofon();
        else native.pttMulai(relay, kode, namaSaya());
      } catch (e) {}
      return;
    }
    if (mode === 'web' && web) {
      const my = token;
      try { web.lepas(); } catch (e) {}
      web = new WebPtt({
        relay, code: kode, name: namaSaya(),
        paused: setelan.paused, vox: setelan.vox, voxLevel: setelan.voxLevel,
        onState: (s) => { if (my !== token) return; snapshot = s; render(); }
      });
      snapshot = { running: false, connected: false, members: [], talker: null, meTalking: false, waiting: false, message: null, fatal: false };
      web.mulai();
      render();
    }
  }

  async function mintaWake() {
    try {
      if (!('wakeLock' in navigator)) return false;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
      return true;
    } catch (e) { wakeLock = null; return false; }
  }
  function lepasWake() {
    if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
  }

  /* ---------- Render ---------- */
  let renderCache = '';
  function render() {
    if (!el('pttBeranda')) return;
    const sig = JSON.stringify([mode, roomAktif, kode, layarOn, pesanError,
      snapshot.running, snapshot.connected, snapshot.members, snapshot.talker,
      snapshot.meTalking, snapshot.waiting, snapshot.message, snapshot.fatal,
      setelan.paused, setelan.vox, setelan.voxLevel, setelan.popupLock, izinPopup,
      mode === 'native' ? izinNativeAda() : true]);
    if (sig === renderCache) return;
    renderCache = sig;
    const roomEl = el('pttRoom');
    const lokal = mode === 'lokal';
    if (lokal || mode === 'loading' || mode === 'idle' || mode === 'error') {
      const a = el('pttAnggota');
      if (a) a.textContent = '';
    }
    roomEl.textContent = roomAktif || '—';
    el('pttKode').textContent = kode ? prettyKode(kode) : (lokal ? 'Butuh room bersama' : (mode === 'loading' ? 'Menyiapkan…' : 'Belum tersedia'));
    el('pttKanalMode').textContent = mode === 'native' ? 'APLIKASI' : (mode === 'web' ? 'PERAMBAN' : 'KANAL');
    const salin = el('pttSalin');
    if (salin) salin.disabled = !kode;

    const boxLokal = el('pttLokal');
    const boxIsi = el('pttIsi');
    if (boxLokal) { boxLokal.classList.toggle('ptt-sembunyi', !lokal); boxLokal.style.display = lokal ? '' : 'none'; }
    if (boxIsi) { boxIsi.classList.toggle('ptt-sembunyi', lokal); boxIsi.style.display = lokal ? 'none' : ''; }

    const boxPesan = el('pttPesan');
    const tombol = el('pttTombol');
    const statusEl = el('pttStatus');
    const subEl = el('pttSubStatus');
    const petunjukEl = el('pttPetunjuk');
    const cobaLagi = el('pttCobaLagi');
    const tes = el('pttTes');
    const layarBtn = el('pttLayar');
    const catatan = el('pttCatatan');
    const jedaBtn = el('pttJedaBtn');

    if (tes) tes.style.display = mode === 'web' ? '' : 'none';
    if (layarBtn) layarBtn.style.display = mode === 'web' ? '' : 'none';
    if (catatan) {
      catatan.textContent = mode === 'native'
        ? 'PTT berjalan lewat layanan latar belakang Android. Suara tetap terdengar dan popup jawaban muncul saat layar terkunci.'
        : 'Buka lewat APK Android untuk PTT latar belakang dan popup layar kunci. Di peramban, suara aktif selama halaman ini terbuka.';
    }

    let kelas = 'off';
    let teksStatus = 'MENYIAPKAN…';
    let teksSub = '';
    let teksPetunjuk = '';
    let showCoba = false;
    let showAlert = false;
    let alertTeks = '';

    if (lokal) {
      teksStatus = '';
    } else if (mode === 'loading' || mode === 'idle') {
      kelas = 'off';
      teksStatus = 'MENYIAPKAN…';
      teksSub = roomAktif ? 'Menyiapkan kanal room ' + roomAktif + '…' : 'Membaca room aktif…';
    } else if (mode === 'error') {
      kelas = 'off';
      teksStatus = 'TIDAK TERSEDIA';
      teksSub = pesanError || 'Gagal menyiapkan kanal PTT.';
      showAlert = true;
      alertTeks = teksSub;
      showCoba = true;
    } else {
      const s = snapshot;
      const nama = namaSaya();
      const anggota = Array.isArray(s.members) && s.members.length ? s.members : [nama];
      const n = Number(s.members && s.members.length) || 1;

      if (setelan.paused) {
        kelas = 'off';
        teksStatus = 'DIJEDA';
        teksSub = s.connected ? n + ' online · kode ' + prettyKode(kode) : 'PTT dijeda sementara.';
        teksPetunjuk = 'PTT dijeda. Matikan Jeda PTT di setelan untuk bicara.';
      } else if (!s.connected) {
        kelas = s.waiting ? 'wait' : 'off';
        teksStatus = 'MENGHUBUNGKAN…';
        teksSub = s.message || (mode === 'native' && !s.running ? 'Menyalakan layanan PTT…' : 'Menyambungkan ke kanal suara…');
        teksPetunjuk = 'Kanal belum tersambung.';
        if (s.message) { showAlert = true; alertTeks = s.message; }
        if (mode === 'native' && !izinNativeAda()) {
          showAlert = true;
          alertTeks = 'Izin mikrofon belum aktif. Izinkan mikrofon untuk DKPoint, lalu tekan Coba lagi.';
          showCoba = true;
        } else if (s.fatal) {
          showCoba = true;
        }
      } else if (s.meTalking) {
        kelas = 'on';
        teksStatus = 'ON AIR';
        teksSub = n + ' online · kode ' + prettyKode(kode);
        teksPetunjuk = 'Anda sedang bicara. Lepas tombol untuk mengakhiri.';
      } else if (s.waiting) {
        kelas = 'wait';
        teksStatus = 'MENUNGGU…';
        teksSub = n + ' online · kode ' + prettyKode(kode);
        teksPetunjuk = 'Menunggu giliran bicara…';
      } else if (s.talker) {
        kelas = 'listen';
        teksStatus = String(s.talker).toUpperCase() + ' BICARA';
        teksSub = n + ' online · kode ' + prettyKode(kode);
        teksPetunjuk = s.talker + ' sedang bicara. Tunggu sampai selesai.';
      } else {
        kelas = '';
        teksStatus = 'SIAP';
        teksSub = n + ' online · kode ' + prettyKode(kode) + (setelan.vox ? ' · VOX aktif' : '');
        teksPetunjuk = setelan.vox
          ? 'VOX aktif: bicara otomatis saat mendeteksi suara.'
          : 'Tahan tombol, lepas untuk selesai.';
      }
      if (s.connected && s.message && !showAlert) {
        showAlert = true;
        alertTeks = s.message;
      }
      renderAnggota(anggota, s.talker, nama, s.connected);
    }

    statusEl.textContent = teksStatus;
    statusEl.className = 'ptt-status' + (lokal ? ' kosong' : '');
    statusEl.style.display = teksStatus ? '' : 'none';
    subEl.textContent = teksSub;
    subEl.style.display = teksSub ? '' : 'none';
    if (petunjukEl) {
      petunjukEl.textContent = teksPetunjuk;
      petunjukEl.style.display = teksPetunjuk ? '' : 'none';
    }
    if (tombol) {
      tombol.className = 'ptt-tombol ' + kelas;
      tombol.disabled = lokal || mode === 'loading' || mode === 'error' || mode === 'idle' || setelan.paused;
    }
    if (jedaBtn) {
      const bisaJeda = mode === 'native' || mode === 'web';
      jedaBtn.style.display = bisaJeda ? '' : 'none';
      jedaBtn.textContent = setelan.paused ? 'Lanjutkan' : 'Jeda';
      jedaBtn.classList.toggle('aktif', !!setelan.paused);
      jedaBtn.setAttribute('aria-pressed', String(!!setelan.paused));
    }
    if (cobaLagi) cobaLagi.style.display = showCoba ? '' : 'none';
    if (boxPesan) {
      boxPesan.textContent = showAlert ? alertTeks : '';
      boxPesan.style.display = showAlert && alertTeks ? '' : 'none';
    }
    if (layarBtn) {
      layarBtn.classList.toggle('aktif', layarOn);
      layarBtn.setAttribute('aria-pressed', String(layarOn));
      layarBtn.textContent = layarOn ? 'Layar menyala' : 'Layar tetap menyala';
    }

    const cJeda = el('pttJedaChk');
    if (cJeda) cJeda.checked = !!setelan.paused;
    const cVox = el('pttVoxChk');
    if (cVox) cVox.checked = !!setelan.vox;
    const selVox = el('pttVoxLevel');
    if (selVox) {
      selVox.value = String(setelan.voxLevel);
      selVox.disabled = !setelan.vox;
    }
    const barisPop = el('pttPopupBaris');
    if (barisPop) barisPop.hidden = mode !== 'native';
    const cPop = el('pttPopupChk');
    if (cPop) cPop.checked = !!setelan.popupLock;
    const izinBaris = el('pttPopupIzinBaris');
    if (izinBaris) izinBaris.hidden = !(mode === 'native' && setelan.popupLock && !izinPopup);
  }

  function renderAnggota(anggota, talker, nama, connected) {
    const box = el('pttAnggota');
    if (!box) return;
    box.textContent = '';
    const list = Array.isArray(anggota) && anggota.length ? anggota : [nama];
    for (const n of list) {
      const c = document.createElement('span');
      c.className = 'ptt-chip' + (n === talker ? ' on' : '') + (n === nama ? ' me' : '');
      c.textContent = n === nama ? n + ' (Anda)' : n;
      if (!connected) c.classList.add('redup');
      box.appendChild(c);
    }
  }

  /* ---------- Aksi tombol ---------- */
  function tekananMulai(e) {
    if (e && e.cancelable) e.preventDefault();
    if (mode !== 'native' && mode !== 'web') return;
    if (tombolDitekan) return;
    tombolDitekan = true;
    try {
      const b = el('pttTombol');
      if (b && e && e.pointerId !== undefined && b.setPointerCapture) b.setPointerCapture(e.pointerId);
    } catch (x) {}
    if (mode === 'native' && native) {
      try { native.pttBicara(true); } catch (x) {}
    } else if (mode === 'web' && web) {
      web.pressTalk();
    }
  }
  function tekananSelesai() {
    if (!tombolDitekan) return;
    tombolDitekan = false;
    if (mode === 'native' && native) {
      try { native.pttBicara(false); } catch (x) {}
    } else if (mode === 'web' && web) {
      web.releaseTalk();
    }
  }
  function layarPttAktif() {
    return document.body && (document.body.dataset.layar === 'beranda' || document.body.dataset.layar === 'ptt');
  }

  function salinKode() {
    if (!kode) return;
    const teks = prettyKode(kode);
    const selesai = () => toast('Kode kanal disalin: ' + teks);
    const gagal = () => toast('Kode kanal: ' + teks);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(teks).then(selesai).catch(() => salinManual(teks, selesai, gagal));
        return;
      }
    } catch (e) {}
    salinManual(teks, selesai, gagal);
  }
  function salinManual(teks, selesai, gagal) {
    try {
      const ta = document.createElement('textarea');
      ta.value = teks;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      if (ok) selesai(); else gagal();
    } catch (e) { gagal(); }
  }

  function pindahRoom() {
    try { if (typeof window.bukaDialogRoom === 'function') window.bukaDialogRoom(); } catch (e) {}
  }

  function pasangEvent() {
    const tb = el('pttTombol');
    if (tb) {
      tb.addEventListener('pointerdown', tekananMulai);
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => tb.addEventListener(ev, tekananSelesai));
      tb.addEventListener('contextmenu', e => e.preventDefault());
    }
    const salin = el('pttSalin');
    if (salin) salin.addEventListener('click', salinKode);
    const pindah = el('pttBtnPindah');
    if (pindah) pindah.addEventListener('click', pindahRoom);
    const tes = el('pttTes');
    if (tes) tes.addEventListener('click', () => {
      if (mode === 'web' && web) web.tesSuara();
    });
    const layar = el('pttLayar');
    if (layar) layar.addEventListener('click', async () => {
      if (layarOn) {
        layarOn = false;
        lepasWake();
      } else {
        if (!('wakeLock' in navigator)) { toast('Peramban ini belum mendukung layar tetap menyala.'); return; }
        layarOn = await mintaWake();
        if (!layarOn) toast('Layar belum bisa ditahan menyala.');
      }
      render();
    });
    const cobalagi = el('pttCobaLagi');
    if (cobalagi) cobalagi.addEventListener('click', tombolCobaLagi);

    const jedaBtn = el('pttJedaBtn');
    if (jedaBtn) jedaBtn.addEventListener('click', () => ubahSetelan({ paused: !setelan.paused }));

    const panelBtn = el('pttSetelanBtn');
    const panel = el('pttSetelanPanel');
    if (panelBtn && panel) {
      panelBtn.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
        panelBtn.setAttribute('aria-expanded', String(!panel.hidden));
      });
    }
    const cJeda = el('pttJedaChk');
    if (cJeda) cJeda.addEventListener('change', () => ubahSetelan({ paused: cJeda.checked }));
    const cVox = el('pttVoxChk');
    if (cVox) cVox.addEventListener('change', () => ubahSetelan({ vox: cVox.checked }));
    const selVox = el('pttVoxLevel');
    if (selVox) selVox.addEventListener('change', () => ubahSetelan({ voxLevel: Number(selVox.value) }));
    const cPop = el('pttPopupChk');
    if (cPop) cPop.addEventListener('change', () => ubahSetelan({ popupLock: cPop.checked }));
    const izinBtn = el('pttPopupIzinBtn');
    if (izinBtn) izinBtn.addEventListener('click', () => {
      try { if (native && native.pttMintaIzinPopup) native.pttMintaIzinPopup(); else toast('Pengaturan izin popup hanya ada di APK Android.'); } catch (e) {}
    });

    document.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || e.repeat || !layarPttAktif()) return;
      const tag = (e.target && e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const ae = document.activeElement;
      if (ae && ae !== tb && /^(a|button|input|select|textarea)$/i.test(ae.tagName || '')) return;
      e.preventDefault();
      tekananMulai(e);
    });
    document.addEventListener('keyup', (e) => {
      if (e.code === 'Space') tekananSelesai();
    });
    window.addEventListener('blur', tekananSelesai);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        tekananSelesai();
      } else if (layarPttAktif() && layarOn && mode === 'web' && !wakeLock) {
        mintaWake().catch(() => {});
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pasangEvent);
  else pasangEvent();

  window.PttUI = { buka, berhenti, bukaUlang, pindahRoom };
})();
