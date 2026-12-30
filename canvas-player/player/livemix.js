/* livemix.js: the live mix. With animation/audio-timeline.json beside the page (schema canvas-player/audio-timeline@1, written by the video's generator), the player
   plays its clips with Web Audio instead of a baked master: narration, music, SFX and game-sound clips on their tracks, gains, fades, pans and the tracks'
   envelopes (duck, dip, end fade), scheduled sample-exactly on the AudioContext clock, which then drives the picture. An insert in the plan moves the sound
   with the picture: regenerate the clip list and the page reloads it by itself (it watches the file's generated_at). Without the file, nothing changes.
   Long sources are PCM / float WAV files read through HTTP byte ranges in 4 s chunks (both servers answer ranges) and decoded here; short clips in other formats
   (FLAC SFX and game sound) are fetched whole and decoded by the browser; a source's "scale" (headroom it was stored with) is applied. All cached (about 190 MB)
   and scheduled ahead (2.5 s). Seeking stops what is scheduled and starts again at once; a chunk that arrives late joins mid-piece.
   The live mix leaves out the tracks' safety limiter (the export applies it: tools/render_audio.py); everything else is the same math as the export.
     RFX_LIVEMIX.open(url) -> Promise<mixer | null>   (null: no clip list, or ?export=1)
     mixer.start(t) / stop() / now() (master seconds from the output clock, null when not sounding) / prefetch(t) / setMuted(trackId, on) / setHidden({'a:music': true})
     mixer.reload() / setDoc(doc) (Launchpad's editor: its live clip list) / watch(ms) / stats() (pieces scheduled, late starts, chunk waits) / renderOffline(t0, t1) -> Promise<AudioBuffer> (the same graph in an OfflineAudioContext: tests) / doc / tracks
   Clip audio follows the timeline. */
(function (G) {
  'use strict';
  const FLOOR_DB = -120, CHUNK = 48000 * 4, AHEAD_S = 2.5, LEAD_S = 0.12, CACHE_BYTES = 190 * 1024 * 1024, TINY = 1e-6;
  const lin = (db) => (db <= FLOOR_DB ? 0 : Math.pow(10, db / 20));

  // ---------------------------------------------------------------- WAV files through byte ranges
  const files = new Map(), lru = new Map();
  let cacheBytes = 0;
  const str = (v, p, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(v.getUint8(p + i)); return s; };
  function parseWav(v, total) {
    if (v.byteLength < 12 || str(v, 0, 4) !== 'RIFF' || str(v, 8, 4) !== 'WAVE') throw new Error('not a WAV file');
    let p = 12, fmt = null;
    while (p + 8 <= v.byteLength) {
      const id = str(v, p, 4), n = v.getUint32(p + 4, true);
      if (id === 'fmt ') {
        if (p + 8 + 16 > v.byteLength) return null;
        let f = v.getUint16(p + 8, true);
        if (f === 0xFFFE && n >= 26 && p + 8 + 26 <= v.byteLength) f = v.getUint16(p + 8 + 24, true);
        fmt = { f, ch: v.getUint16(p + 10, true), rate: v.getUint32(p + 12, true), align: v.getUint16(p + 20, true), bits: v.getUint16(p + 22, true) };
      } else if (id === 'data') {
        if (!fmt) throw new Error('WAV data before fmt');
        const off = p + 8; let len = n;
        if (!len || len === 0xFFFFFFFF || off + len > total) len = total - off;
        return Object.assign(fmt, { off, frames: Math.floor(len / fmt.align) });
      }
      p += 8 + n + (n & 1);
    }
    return null;
  }
  function decode(h, raw, n, scale) {
    const buf = new AudioBuffer({ numberOfChannels: h.ch, length: Math.max(1, n), sampleRate: h.rate }), ch = h.ch;
    const outs = []; for (let c = 0; c < ch; c++) outs.push(new Float32Array(n));
    if (h.f === 1 && h.bits === 16) { const s = new Int16Array(raw, 0, n * ch); for (let i = 0, j = 0; i < n; i++) for (let c = 0; c < ch; c++) outs[c][i] = s[j++] / 32768; }
    else if (h.f === 1 && h.bits === 24) { const b = new Uint8Array(raw); for (let i = 0, j = 0; i < n; i++) for (let c = 0; c < ch; c++, j += 3) outs[c][i] = (((b[j] | (b[j + 1] << 8) | (b[j + 2] << 16)) << 8) >> 8) / 8388608; }
    else if (h.f === 1 && h.bits === 32) { const s = new Int32Array(raw, 0, n * ch); for (let i = 0, j = 0; i < n; i++) for (let c = 0; c < ch; c++) outs[c][i] = s[j++] / 2147483648; }
    else if (h.f === 3 && h.bits === 32) { const s = new Float32Array(raw, 0, n * ch); for (let i = 0, j = 0; i < n; i++) for (let c = 0; c < ch; c++) outs[c][i] = s[j++]; }
    else if (h.f === 3 && h.bits === 64) { const s = new Float64Array(raw, 0, n * ch); for (let i = 0, j = 0; i < n; i++) for (let c = 0; c < ch; c++) outs[c][i] = s[j++]; }
    else throw new Error('WAV format ' + h.f + '/' + h.bits + ' bit is not read here');
    for (let c = 0; c < ch; c++) { if (scale !== 1) { const o = outs[c]; for (let i = 0; i < n; i++) o[i] *= scale; } buf.copyToChannel(outs[c], c); }
    return buf;
  }
  function evict() {
    for (const [k, e] of lru) { if (cacheBytes <= CACHE_BYTES) break; if (!e.buf) continue; lru.delete(k); cacheBytes -= e.bytes; }
  }
  // a sound that cannot be played is never just silent: Launchpad says which one, once per file
  const told = new Set();
  function silent(url, why) { if (told.has(url)) return; told.add(url); try { const f = G.parent.__lpSoundError; if (typeof f === 'function') f(why); } catch (e) { /* another origin */ } }
  class WavFile {
    constructor(url, scale, rate) {
      this.url = url; this.head = null; this.info = null; this.scale = scale || 1; this.rate = rate;
      this.whole = !/\.wav$/i.test(new URL(url).pathname);     // not a WAV: fetched whole, decoded by the browser, one chunk
      this.cf = this.whole ? 2 ** 40 : CHUNK;                    // frames per chunk
    }
    async decodeWhole() {
      const get = async (u) => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(this.url + ': HTTP ' + r.status); return new OfflineAudioContext(1, 1, this.rate).decodeAudioData(await r.arrayBuffer()); };
      let buf;
      try { buf = await get(this.url); } catch (e) {      // this browser cannot decode the file (WebKit refuses some FLACs): the server's WAV of it
        try { buf = await get(this.url + (this.url.includes('?') ? '&' : '?') + 'pcm=1'); } catch (e2) { throw new Error(decodeURIComponent(this.url.split('/').pop()) + ' cannot be played: ' + (e.message || e)); }
      }
      if (this.scale !== 1) for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= this.scale; }
      return buf;
    }
    open() {
      if (!this.head) this.head = (async () => {
        for (let size = 65536; ; size *= 4) {
          const r = await fetch(this.url, { headers: { Range: 'bytes=0-' + (size - 1) }, cache: 'no-store' });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const b = await r.arrayBuffer(), total = r.status === 206 ? +((r.headers.get('content-range') || '').split('/')[1]) || b.byteLength : b.byteLength;
          const h = parseWav(new DataView(b), total);
          if (h) { this.info = h; return h; }
          if (size >= total) throw new Error('no data chunk');
        }
      })().catch((e) => { this.head = null; throw new Error(this.url + ': ' + e.message); });
      return this.head;
    }
    peek(k) { const e = lru.get(this.url + '#' + k); return e && e.done ? e : null; }
    chunk(k) {
      const key = this.url + '#' + k;
      let e = lru.get(key);
      if (e) { lru.delete(key); lru.set(key, e); return e.p; }
      e = { bytes: 0, buf: null, done: false, p: null };
      if (this.whole) e.p = this.decodeWhole().then((buf) => { e.buf = buf; e.bytes = buf.length * buf.numberOfChannels * 4; e.done = true; cacheBytes += e.bytes; evict(); return buf; });
      else e.p = this.open().then(async (h) => {
        const a = k * CHUNK, b = Math.min(h.frames, a + CHUNK);
        if (b <= a) { e.done = true; return null; }
        const r = await fetch(this.url, { headers: { Range: 'bytes=' + (h.off + a * h.align) + '-' + (h.off + b * h.align - 1) }, cache: 'no-store' });
        if (!r.ok) throw new Error(this.url + ': HTTP ' + r.status);
        let raw = await r.arrayBuffer();
        if (r.status === 200) raw = raw.slice(h.off + a * h.align, h.off + b * h.align);   // a server without ranges: the whole file came
        e.buf = decode(h, raw, b - a, this.scale); e.bytes = (b - a) * h.ch * 4; e.done = true; cacheBytes += e.bytes; evict();
        return e.buf;
      });
      e.p.catch((err) => { lru.delete(key); console.error('[livemix] ' + err.message); silent(this.url, err.message); });
      lru.set(key, e);
      return e.p;
    }
  }
  const fileOf = (url, scale, rate) => { let f = files.get(url); if (!f) { f = new WavFile(url, scale, rate); files.set(url, f); } return f; };

  // ---------------------------------------------------------------- one mix on one context (live or offline)
  function envArrays(e) { return { T: e.points.map((p) => +p[0]), D: e.points.map((p) => Math.max(FLOOR_DB, +p[1])), L: e.points.map((p) => p[2] === 'lin') }; }
  function envAt(a, t) {          // linear in dB between points ("lin": linear in amplitude); flat outside
    const { T, D, L } = a, n = T.length;
    if (!n) return 1;
    if (t <= T[0]) return lin(D[0]);
    if (t >= T[n - 1]) return lin(D[n - 1]);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
    const u = (t - T[lo]) / ((T[hi] - T[lo]) || 1);
    return L[hi] ? lin(D[lo]) + (lin(D[hi]) - lin(D[lo])) * u : lin(D[lo] + (D[hi] - D[lo]) * u);
  }
  function fadePts(n, gain, fi, fo, shape) {      // the clip's gain as [frame in clip, value] points, linear in amplitude between them
    const pts = [], seg = (a, len, up) => {
      const steps = shape === 'hann' ? 16 : 1;
      for (let j = 0; j <= steps; j++) { const u = j / steps, v = shape === 'hann' ? 0.5 * (1 - Math.cos(Math.PI * u)) : u; pts.push([a + u * (len - 1), gain * (up ? v : 1 - v)]); }
    };
    fi = Math.min(fi, n); fo = Math.min(fo, n);
    if (fi > 1) seg(0, fi, true); else pts.push([0, gain]);
    if (fo > 1) seg(n - fo, fo, false); else pts.push([n, gain]);
    for (let i = 1; i < pts.length; i++) if (pts[i][0] < pts[i - 1][0]) pts[i][0] = pts[i - 1][0];
    return pts;
  }
  const ptsAt = (pts, x) => { if (x <= pts[0][0]) return pts[0][1]; for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const a = pts[i - 1], b = pts[i]; return b[0] > a[0] ? a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]) : b[1]; } return pts[pts.length - 1][1]; };

  class Session {
    constructor(ctx, doc, base, live) {
      this.ctx = ctx; this.doc = doc; this.sr = doc.sample_rate; this.live = live; this.states = new Map(); this.P0 = 0; this.T0 = 0; this.on = false;
      this.out = ctx.createGain(); this.out.gain.value = lin(+((doc.master || {}).fallback_gain_db) || 0); this.out.connect(ctx.destination);   // the export sets the exact master gain (loudness target)
      this.stats = { pieces: 0, late: 0, waits: 0 };
      const srcUrl = (id) => { const s = doc.sources[id]; if (!s) throw new Error('no source ' + id); return new URL(s.url, base).href; };
      this.tracks = doc.tracks.map((t) => {
        const node = ctx.createGain(); node.gain.value = t.mute ? 0 : lin(+t.gain_db || 0); node.connect(this.out);
        const envs = (t.envelopes || []).filter((e) => e.points && e.points.length), layers = new Map(), sr = this.sr;
        const clips = (t.clips || []).filter((c) => !c.mute).map((c) => {
          const tags = c.tags || [], key = envs.filter((e) => !(e.skip_tags || []).some((x) => tags.includes(x))).map((e) => e.id).join('|');
          const a = Math.round(c.start_s * sr), i0 = Math.round(c.in_s * sr), n = Math.round(c.out_s * sr) - i0;
          return { c, key, a, i0, n, file: fileOf(srcUrl(c.src), +doc.sources[c.src].scale || 1, sr), pts: fadePts(n, lin(+c.gain_db || 0), Math.round((+c.fade_in_s || 0) * sr), Math.round((+c.fade_out_s || 0) * sr), c.fade_shape || 'linear') };
        }).filter((x) => x.n > 0).sort((x, y) => x.a - y.a);
        for (const k of new Set(clips.map((x) => x.key))) {
          let head = node; const envNodes = [];
          for (const id of (k ? k.split('|') : []).reverse()) { const g = ctx.createGain(); g.connect(head); head = g; envNodes.push({ e: envArrays(envs.find((e) => e.id === id)), g, i: 0 }); }
          layers.set(k, { input: head, envNodes });
        }
        return { t, node, clips, layers };
      });
    }
    ct(frame) { return this.T0 + (frame - this.P0) / this.sr; }     // master frame -> context time
    start(P0, T0) {
      this.stop(); this.P0 = P0; this.T0 = T0; this.on = true;
      const t0 = P0 / this.sr;
      for (const tr of this.tracks) for (const L of tr.layers.values()) for (const en of L.envNodes) {
        const p = en.g.gain; p.cancelScheduledValues(0); p.setValueAtTime(Math.max(TINY, envAt(en.e, t0)), T0);
        let i = 0; while (i < en.e.T.length && en.e.T[i] <= t0) i++; en.i = i;
      }
    }
    stop() {
      for (const st of this.states.values()) { for (const s of st.srcs) { try { s.stop(); } catch (e) { /* not started */ } s.disconnect(); } st.g.disconnect(); }
      this.states.clear(); this.on = false;
    }
    pump(horizon, kick) {          // schedule everything that starts before master frame `horizon`
      if (!this.on) return;
      const ctx = this.ctx, sr = this.sr, now = ctx.currentTime, hs = horizon / sr;
      for (const tr of this.tracks) {
        for (const L of tr.layers.values()) for (const en of L.envNodes) {     // envelope points up to one past the horizon
          const { T, D, L: li } = en.e;
          while (en.i < T.length && (en.i === 0 || T[en.i - 1] <= hs)) {
            const when = this.ct(T[en.i] * sr);
            if (when > this.T0) { if (li[en.i]) en.g.gain.linearRampToValueAtTime(lin(D[en.i]), when); else en.g.gain.exponentialRampToValueAtTime(Math.max(TINY, lin(D[en.i])), when); }
            en.i++;
          }
        }
        for (const x of tr.clips) {
          if (x.a >= horizon) break;
          if (x.a + x.n <= this.P0) continue;
          let st = this.states.get(x);
          if (!st) {
            if (this.live && this.ct(x.a + x.n) < now) continue;
            const g = ctx.createGain(); g.channelCount = 2; g.channelCountMode = 'explicit'; g.channelInterpretation = 'speakers';
            const k0 = Math.max(0, this.P0 - x.a);
            g.gain.setValueAtTime(ptsAt(x.pts, k0), this.ct(x.a + k0));
            for (const p of x.pts) if (p[0] > k0) g.gain.linearRampToValueAtTime(p[1], this.ct(x.a + p[0]));
            const L = tr.layers.get(x.key), pan = +x.c.pan || 0;
            if (pan) {
              const th = (pan + 1) * Math.PI / 4, sp = ctx.createChannelSplitter(2), mg = ctx.createChannelMerger(2), gl = ctx.createGain(), gr = ctx.createGain();
              gl.gain.value = Math.cos(th) * Math.SQRT2; gr.gain.value = Math.sin(th) * Math.SQRT2;
              g.connect(sp); sp.connect(gl, 0); sp.connect(gr, 1); gl.connect(mg, 0, 0); gr.connect(mg, 0, 1); mg.connect(L.input);
            } else g.connect(L.input);
            st = { g, next: k0, srcs: [] };
            this.states.set(x, st);
          }
          while (st.next < x.n && x.a + st.next < horizon) {
            const f = x.i0 + st.next, cf = x.file.cf, k = Math.floor(f / cf), end = Math.min((k + 1) * cf, x.i0 + x.n), len = end - f;
            const e = x.file.peek(k);
            if (!e) { this.stats.waits++; x.file.chunk(k).then(kick, () => {}); break; }
            const buf = e.buf;
            let when = this.ct(x.a + st.next), off = (f - k * cf) / sr, dur = len / sr;
            st.next += len;
            if (!buf || off >= buf.duration) continue;                     // past the file's end: silence
            dur = Math.min(dur, buf.duration - off);
            if (this.live && when < now + 0.004) { this.stats.late++; const late = now + 0.01 - when; if (late >= dur) continue; when += late; off += late; dur -= late; }
            const s = ctx.createBufferSource(); s.buffer = buf; s.connect(st.g); s.start(when, off, dur); st.srcs.push(s); this.stats.pieces++;
            s.onended = () => { const i = st.srcs.indexOf(s); if (i >= 0) st.srcs.splice(i, 1); s.disconnect(); };
          }
        }
      }
      if (this.live) {      // clips that ended a while ago leave the graph
        const past = this.P0 + (now - this.T0 - 1) * sr;
        for (const [x, st] of this.states) if (x.a + x.n < past && st.next >= x.n && !st.srcs.length) { st.g.disconnect(); this.states.delete(x); }
      }
    }
    chunksFor(f0, f1) {           // the chunks the clips need over master frames [f0, f1)
      const need = [];
      for (const tr of this.tracks) for (const x of tr.clips) {
        const a = Math.max(f0, x.a), b = Math.min(f1, x.a + x.n);
        if (b <= a) continue;
        for (let k = Math.floor((x.i0 + a - x.a) / x.file.cf); k * x.file.cf < x.i0 + b - x.a; k++) need.push([x.file, k]);
      }
      return need;
    }
  }

  // ---------------------------------------------------------------- the player's mixer
  class Mixer {
    constructor(url) { this.url = url; this.doc = null; this.ctx = null; this.session = null; this.playing = false; this.hidden = {}; this.muted = {}; this.timer = 0; this.startedAt = 0; }
    async load() {
      // inside Launchpad's editor (its page hosts this one): the clip list as its timeline shows it now. The file on disk is rewritten some seconds after an edit,
      // and this page loads again on a length change (editor-bridge.js), so the file alone would play the old sound until then
      try { const f = G.parent !== G && G.parent.__lpAudioLive; if (typeof f === 'function') { const d = await f(); if (d && d.tracks) { this.live = true; return this.use(d); } } } catch (e) { /* not hosted, or the editor is gone: the file */ }
      const r = await fetch(this.url, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return this.use(await r.json());
    }
    /** Launchpad's editor hands over the clip list as its timeline shows it (an edit sounds at once); from then on it, not the file watch, keeps the mix current */
    setDoc(doc) { this.live = true; return this.use(doc); }
    use(doc) {
      if (!/^canvas-player\/audio-timeline@1$/.test(doc.schema || '')) throw new Error('unknown schema ' + doc.schema);
      this.doc = doc; this.stamp = doc.generated_at;
      if (!this.ctx) this.ctx = audioCtx({ sampleRate: doc.sample_rate, latencyHint: 'interactive' });
      const was = this.playing ? this.now() : null;
      if (this.session) { this.session.stop(); this.session.out.disconnect(); }
      this.session = new Session(this.ctx, doc, this.url, true);
      this.applyMutes();
      if (was !== null) this.start(was);
      return this;
    }
    get tracks() { return this.doc ? this.doc.tracks.map((t) => ({ id: t.id, label: t.label, clips: t.clips.length })) : []; }
    applyMutes() {
      if (!this.session) return;
      for (const tr of this.session.tracks) {
        const off = tr.t.mute || this.muted[tr.t.id] || this.hidden['a:' + tr.t.id];
        tr.node.gain.setValueAtTime(off ? 0 : lin(+tr.t.gain_db || 0), this.ctx.currentTime);
      }
    }
    setMuted(id, on) { this.muted[id] = !!on; this.applyMutes(); }
    setHidden(map) { this.hidden = Object.assign({}, map || {}); this.applyMutes(); }
    bindLaunchpad() {               // Launchpad's editor bridge: its audio-track switches mute the mix's tracks; its stem elements stay unused (the mix is the stems)
      const LP = G.LP;
      if (!LP || LP.__livemix) return;
      LP.__livemix = true;
      const hide = LP.setHidden;
      LP.setHidden = (map) => { this.setHidden(map); return hide.call(LP, map); };
      LP.setStems = () => { LP.stems = []; };
      LP.stems = [];
      this.setHidden(LP.hidden);
    }
    start(t) {
      if (!this.session) return false;
      this.bindLaunchpad();
      const ctx = this.ctx, sr = this.doc.sample_rate;
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      const P0 = Math.max(0, Math.round(t * sr)), T0 = Math.ceil((ctx.currentTime + LEAD_S) * sr) / sr;
      this.session.start(P0, T0);
      this.playing = true; this.startedAt = performance.now();
      const kick = () => this.pump();
      clearInterval(this.timer); this.timer = setInterval(kick, 50);
      this.pump();
      return true;
    }
    pump() {
      if (!this.playing || !this.session) return;
      const s = this.session, horizon = s.P0 + Math.round((this.ctx.currentTime - s.T0 + AHEAD_S) * s.sr);
      s.pump(horizon, () => this.pump());
    }
    stop() { this.playing = false; clearInterval(this.timer); if (this.session) this.session.stop(); }
    /** master seconds now sounding (the output clock), or null when the context does not run */
    now() {
      if (!this.playing || !this.session || this.ctx.state !== 'running') return null;
      const s = this.session, ts = this.ctx.getOutputTimestamp ? this.ctx.getOutputTimestamp() : null;
      let c = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
      if (ts && ts.performanceTime > 0) c = ts.contextTime + ((this.ctx.perf || performance).now() - ts.performanceTime) / 1000;   // a lent context stamps its own window's clock (ctx.perf), not this page's
      return s.P0 / s.sr + Math.max(0, c - s.T0);
    }
    prefetch(t) { if (!this.session) return; const f = Math.round(t * this.doc.sample_rate); for (const [file, k] of this.session.chunksFor(f, f + this.doc.sample_rate)) file.chunk(k).catch(() => {}); }
    watch(ms) {                     // the generator rewrote the clip list: read it again (its first bytes hold generated_at)
      clearInterval(this.watcher);
      this.watcher = setInterval(async () => {
        if (document.hidden || this.live) return;
        try {
          const r = await fetch(this.url, { headers: { Range: 'bytes=0-200' }, cache: 'no-store' }), m = /"generated_at":\s*"([^"]+)"/.exec(await r.text());
          if (m && m[1] !== this.stamp) { console.log('[livemix] clip list changed (' + m[1] + '): reloading it'); await this.load(); if (G.CP && G.CP.redraw) G.CP.redraw(); }
        } catch (e) { /* the file is being rewritten */ }
      }, ms || 1500);
    }
    reload() { return this.load(); }
    stats() { return this.session ? Object.assign({ state: this.ctx.state, cachedMB: Math.round(cacheBytes / 1048576) }, this.session.stats) : null; }
    /** the same graph rendered offline over [t0, t1) master seconds (tests: compare with tools/render_audio.py) */
    async renderOffline(t0, t1) {
      const sr = this.doc.sample_rate, f0 = Math.round(t0 * sr), f1 = Math.round(t1 * sr);
      const octx = new OfflineAudioContext({ numberOfChannels: 2, length: f1 - f0, sampleRate: sr });
      const s = new Session(octx, this.doc, this.url, false);
      for (const tr of s.tracks) { const off = tr.t.mute || this.muted[tr.t.id] || this.hidden['a:' + tr.t.id]; if (off) tr.node.gain.value = 0; }
      await Promise.all(s.chunksFor(f0, f1).map(([file, k]) => file.chunk(k)));
      s.start(f0, 0); s.pump(f1, () => {});
      return octx.startRendering();
    }
  }

  // a player shown in a window of its own (Launchpad's detached program monitor) is a page that never had a click, so an AudioContext of its own
  // stays silent; its host may lend one made in the window that had them (window.__lpAudioCtx on the parent page)
  function audioCtx(o) { try { const f = G.parent !== G && G.parent.__lpAudioCtx; if (typeof f === 'function') return f(o); } catch (e) { /* another origin */ } return new AudioContext(o); }
  G.RFX_LIVEMIX = {
    Mixer,
    async open(url) {
      if (new URLSearchParams(location.search).get('export') === '1' || new URLSearchParams(location.search).get('mix') === '0') return null;
      const u = new URL(url || 'audio-timeline.json', location.href).href;
      try { const r = await fetch(u, { method: 'HEAD', cache: 'no-store' }); if (!r.ok) return null; } catch (e) { return null; }
      try { const m = new Mixer(u); await m.load(); m.watch(); m.bindLaunchpad(); console.log('[livemix] ' + m.doc.tracks.map((t) => t.id + ' ' + t.clips.length).join(', ') + ' clips (' + u + ')'); return m; }
      catch (e) { console.error('[livemix] clip list not usable, playing the master: ' + e.message); return null; }
    },
  };
})(window);
