/* Canvas player - FOOTAGE cut type: real video clips drawn on the main canvas UNDER the graphics (CP.afterFootage / CP.graphics run after it).
   A plan cut  {id, mode: 'footage', start_s, end_s (MASTER seconds), src, in_s, speed, ...}  (the fields may also sit in cut.footage = {...}):
     src      clip URL, page-relative (e.g. 'footage/intro.mp4'; inside the video folder: the server answers byte ranges, Chrome cannot seek an MP4 without them)
     in_s     media second that plays at the cut start (default 0)          speed   playback speed (default 1; 0 = hold the frame at in_s)
     fit      'cover' (default: fill the canvas / panel, centre crop) | 'contain' (letterbox)
     crop     visible source region: {x, y, w, h} in source pixels, or in fractions 0..1 of the frame (every value <= 1)
     zoom     static zoom (1 = none, 1.2 = 20% in)         push   extra zoom reached by the cut's end (0.08 = slow 8% push-in, negative = pull-out); pushEase 'lin' (default) | 'io' | 'out'
     zoomKeys PUNCH-IN / zoom keyframes [[seconds into the cut, zoom, ease?], ...], e.g. [[0, 1.12], [0.25, 1.0]]: eased between the keys (smoothstep; a key's 3rd value 'lin' | 'in' | 'out' | 'io'
              eases the segment ENDING at that key), held before the first and after the last key. When present it REPLACES zoom + push; without it the linear push above is unchanged.
     focus    [fx, fy] fractions of the picture the zoom anchors on (default [0.5, 0.5])          pan   [px, py] fractions of the frame the view drifts by over the cut
     shake    {amp (px at 1080 high), freq (Hz, default 7), seed}: deterministic hand-held shake; the picture is scaled up a little so no edge shows
   SPLIT SCREEN: layout 'split' + src2 = two clips side by side in ONE cut (left = src, right = src2; each covers its own panel):
     src2, in2_s (default 0), speed2 (default = speed), crop2, zoom2, push2, pushEase2, zoomKeys2, focus2, pan2, shake2 = the second clip's own fields (fit is shared);
     gap (px between the panels, black, default 0), ratio (left panel's share of the width, default 0.5), dir 'h' (side by side, default) | 'v' (stacked, top = src).
   TRANSFORM (1.1.0; all optional, a cut without them draws exactly as before): pos [dx, dy] moves the picture by fractions of the frame (panel), scale resizes it about its centre (0.5 = half size,
     what it uncovers is black, or the picture below for an overlay), opacity 0..1. Split second clip: pos2, scale2, opacity2.
   BLUR: blur [{keys: [{t: seconds into the cut, x, y, w, h: fractions 0..1 of the OUTPUT frame}, ...], strength? (1 = 32 px cells at 1080p, 0.25..4)}]: a strong
     pixelate + blur over each box, soft edge outside it, linear between keys (held before the first / after the last); the same pixels as the export (treatments.js blurRegion).
   LAYERS: track: 2+ makes the cut an overlay drawn over the base picture (api.js); it is not filled with black first. Give it scale / pos / crop for a picture-in-picture.
   src may also be an ABSOLUTE file path ('E:/Gameplay Footage/x.webm'): the server answers it at __abs/<path> when the folder is listed in player.config.js footage.roots (tools\export.cjs reads the file directly).
   Holes: when no plan cut covers t, CP.paint draws black (api.js) and this module is not called.
   No black at cut changes: a <video> draws NOTHING while it seeks, so (1) a clip is pre-seeked, paused, to the media time of the first output frame of its cut (cut starts need not sit on the frame
   grid) and starts playing from there without a seek (a start within 2 frames of its target is not corrected by a seek), and (2) a picture the clips cannot give right now (a seek in flight,
   a clip still loading) keeps the LAST footage picture of the previous frame (the previous cut's at a cut change) instead of black. That picture is one extra canvas (the size of the output,
   the only extra buffer of this module, live player only), refreshed after every complete frame; it is dropped after a hole or any non-footage cut.
   Audio: the clips are MUTED; the narration master is the only sound. Picture time == master time: media time = in_s + (t - start_s) * speed.
   A pool of <video> elements (config.footage.pool, default 4; preloadSeconds, default 12) preloads the next clips (seeked to their in_s, paused). While playing, each active clip plays
   natively at playbackRate = speed and is held to the master clock: within one frame nothing is touched, a larger drift is pulled back by a small playbackRate correction (max +-25%),
   more than 0.25 s off = one seek. Paused / scrubbed / stepped: the clip is seeked to the exact media time and the frame repaints when the seek lands (CP.redraw).
   Export (tools\export.cjs) swaps the video elements for ffmpeg-decoded frames (window.CP_FRAMES, export-frames.js), one per clip, so every output frame is exact.
   VIDEO ENGINE (CP.engine 'video', 1.2.0, live player only; player/stage.js runs the frame): the pool's <video> elements ARE the picture. Each sits in a clipping box inside the stage,
   visible, placed by a CSS transform from the same rects draw() uses (player/treatments.js: view / panels / place), opacity on the box; nothing is copied into a canvas, so the GPU
   composites decoded frames directly (fullscreen 2026-12-14: hidden elements copied into the canvas were fed only 4-7 frames/s). A clip that has no frame yet (seek / load) keeps the
   element of the last frame on screen (it holds its last picture), else black. The next base clip is pre-rolled: up to config.footage.preroll seconds (default 0.45) before its cut it
   plays under the current picture, from as early as its source allows (in_s - preroll x speed; the proxies have 0.5 s handles), when the current picture covers the frame. It is seeked
   40 ms ahead (about the seek's own time) and held to the clock harder than a clip on screen (gain 8 instead of 2, rate within +-50 %), so it is in step when its cut starts. */
(function (G) {
  'use strict';
  const CP = G.CP, E = G.RFX, cfg = (CP.cfg.footage || {}), POOL = Math.max(2, cfg.pool || 4), AHEAD = cfg.preloadSeconds || 12;
  const ease = { lin: (x) => x, io: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2), out: (x) => 1 - Math.pow(1 - x, 3), in: (x) => x * x * x, sm: (x) => x * x * (3 - 2 * x) };
  const slots = [], clipCache = new Map(), warned = new Set(); let tick = 0;
  if (CP.engine === 'video' && !G.CP_TREATMENTS) { console.error('[footage] the video engine needs player/treatments.js: the canvas path plays instead'); CP.engine = 'canvas'; }
  const VIDEO = CP.engine === 'video', T = VIDEO ? G.CP_TREATMENTS(E) : null, CT = T || (G.CP_TREATMENTS ? G.CP_TREATMENTS(E) : null), PRE = Math.max(0, cfg.preroll == null ? 0.45 : +cfg.preroll) || 0, LEAD = 0.04;
  // WebKit (the Mac app): every playbackRate change of a playing element costs a repeated or skipped frame, so a clip gets one steady correction from the edge of the dead band back to
  // its middle, then plays untouched. The proportional pull below (Chromium) stops at the edge and re-aims every frame: here that was 17 changes and 5 uneven frames a second.
  const WK = /AppleWebKit/.test(navigator.userAgent) && !/Chrom(e|ium)\//.test(navigator.userAgent);
  function steady(s, k, sp, drift, fps, pre) {
    if (s.dk !== k.id || s.v.playbackRate === 0) { s.dk = k.id; s.dm = drift; s.fix = 0; } else s.dm += (drift - s.dm) * 0.25;   // the media clock is read unevenly: a running mean
    const d = s.dm, on = (pre ? 0.5 : 1.5) / fps;
    if (s.fix && s.fix * d < 0.15 / fps) s.fix = 0; else if (!s.fix && Math.abs(d) > on) s.fix = Math.sign(d);
    return s.fix ? sp * (1 - s.fix * (pre ? 0.25 : 0.06)) : sp;
  }
  const prerolling = new Set(), misses = []; let shown = [], placed = [], ALIVE = false; // video engine: the layers on screen (last committed frame) and those placed for this frame
  const url = (src) => new URL(/^([A-Za-z]:[\\/]|\/)/.test(src) ? '__abs/' + encodeURIComponent(String(src).replace(/\\/g, '/')) : src, document.baseURI).href;
  const spec = (cut) => cut.footage || cut;
  const isFootage = (cut) => !!cut && CP.typeOf(cut) === CP.types.footage;
  const mediaTime = (k, t) => k.in_s + (t - k.start_s) * k.speed;
  const firstFrameT = (k) => Math.ceil(k.start_s * CP.fps - 1e-6) / CP.fps; // master time of the first output frame that shows this clip

  // the clips of a cut: [main] or, for layout 'split', [main, second]. A clip = {id, cut, src, in_s, speed, start_s, end_s, F (its own look fields), panel}
  function clipsOf(cut) {
    if (!isFootage(cut)) return [];
    const hit = clipCache.get(cut.id); if (hit && hit.cut === cut) return hit.list;
    const F = spec(cut), sp = F.speed == null ? 1 : +F.speed;
    const list = [{ id: cut.id, cut, src: F.src, in_s: +F.in_s || 0, speed: sp, start_s: cut.start_s, end_s: cut.end_s, F, panel: 0 }];
    if (F.layout === 'split') {
      if (F.src2) list.push({ id: cut.id + '~2', cut, src: F.src2, in_s: +F.in2_s || 0, speed: F.speed2 == null ? sp : +F.speed2, start_s: cut.start_s, end_s: cut.end_s, panel: 1,
        F: { color: F.color, fit: F.fit, pos: F.pos2, scale: F.scale2, opacity: F.opacity2, crop: F.crop2, zoom: F.zoom2, push: F.push2, pushEase: F.pushEase2 || F.pushEase, zoomKeys: F.zoomKeys2, focus: F.focus2, pan: F.pan2, shake: F.shake2 } });
      else if (!warned.has(cut.id)) { warned.add(cut.id); console.error('[footage] ' + cut.id + ': layout "split" needs src2'); }
    }
    clipCache.set(cut.id, { cut, list }); return list;
  }
  const clipList = () => CP.cuts.concat(CP.overlays || []).flatMap(clipsOf); // every clip of the plan (the export decodes them)
  const clipsAt = (t) => { const a = CP.cutAt(t), out = a && !CP.preview.hide.v1 ? clipsOf(a).slice() : []; for (const o of CP.overlaysAt(t)) for (const k of clipsOf(o)) out.push(k); return out; }; // the clips on screen at t

  function newSlot() {
    const v = document.createElement('video');
    v.muted = true; v.defaultMuted = true; v.volume = 0; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    const s = { v, key: null, src: '', used: 0 };
    if (VIDEO) { // a visible layer of the stage: a clipping box (placed per frame) holding the element at its own pixel size, moved by a transform; hidden while not on screen
      const b = (s.box = document.createElement('div')); b.className = 'cp-vbox'; b.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none';
      v.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;object-fit:fill;max-width:none;pointer-events:none'; b.appendChild(v); s.css = ''; s.vcss = '';
    } else v.style.cssText = 'position:fixed;left:0;top:0;width:16px;height:9px;opacity:0.01;pointer-events:none;z-index:-1'; // inside the page behind the canvas: parked off-screen at opacity 0, Chromium fed it only 4-7 frames/s in fullscreen (2026-12-14)
    const again = () => CP.redraw();
    // WebKit (the Mac app) fires 'seeked' before the new frame can be drawn: a paused canvas copy of it stayed black. Repaint when the frame is really there (its callback, and a few late tries).
    if (WK) v.addEventListener('seeked', () => { if (CP.playing) return; if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(again); for (const ms of [60, 200, 500]) setTimeout(() => { if (!CP.playing) again(); }, ms); });
    v.addEventListener('seeked', again); v.addEventListener('loadeddata', again); v.addEventListener('canplay', again);
    v.addEventListener('error', () => { if (s.src) console.error('[footage] cannot play ' + s.src + (v.error ? ' (media error ' + v.error.code + (v.error.message ? ': ' + v.error.message : '') + ')' : '')); });
    if (VIDEO && CP.stage && CP.stage.frame) CP.stage.frame.appendChild(s.box); else (document.body || document.documentElement).appendChild(v); slots.push(s); return s;
  }
  // the pool slot of a clip (preloads it when it has none): same clip first, else a free slot with the same file, else the least recently used one that is not needed now
  function slotFor(k, keep) {
    const u = url(k.src); let s = slots.find((x) => x.key === k.id); if (s && s.src === u) { s.used = ++tick; return s; } if (s) s.key = null; // same id, another file (a live plan edit): load it afresh
    const free = slots.filter((x) => !keep.has(x.key));
    s = free.find((x) => x.src === u) || (slots.length < POOL ? newSlot() : free.sort((a, b) => a.used - b.used)[0]);
    if (!s) return null;
    s.key = k.id; s.used = ++tick; s.clip = k;
    if (s.src !== u) { s.src = u; s.v.src = u; }
    s.v.pause(); s.v.playbackRate = Math.min(16, Math.max(0.0625, k.speed || 1));
    try { s.v.currentTime = mediaTime(k, firstFrameT(k)); } catch (e) { /* metadata not loaded yet: sync() seeks */ }
    return s;
  }
  // the clips that must be ready: all of the active cut, then those of the next cuts starting within AHEAD seconds (in a hole: the next cut)
  function wanted(t) {
    const out = clipsAt(t), c = CP.cuts, ov = CP.overlays || [], cap = Math.max(POOL, out.length);
    for (const o of ov) if (o.start_s > t && o.start_s < t + AHEAD) for (const k of clipsOf(o)) if (out.length < cap) out.push(k);
    const a = CP.cutAt(t), i = a ? c.indexOf(a) : c.findIndex((x) => x.start_s > t); if (i < 0) return out;
    for (let n = a ? i + 1 : i; n < c.length && c[n].start_s < t + AHEAD; n++) for (const k of clipsOf(c[n])) if (k.end_s > t && out.length < cap) out.push(k);
    return out;
  }
  function prepare(t) { if (G.CP_FRAMES) return; const w = wanted(t), keep = new Set(w.map((k) => k.id)); for (const k of w) slotFor(k, keep); }

  // STALL WATCH (live, playing; sync calls it for every clip on screen). Fullscreen 2026-12-14: Chromium updated the pool videos only 4-7 frames/s while the audio ran on (footage froze, the
  // graphics kept moving). requestVideoFrameCallback makes Chromium keep updating a clip's frames even when it does not composite the element, and says when the last new frame came.
  // A stall = no new frame for 250 ms (longer for slow clips) or under 20 decoded frames/s (x speed) for about 1 s: a nudge (play + re-seek, at most every 2 s per slot), one console
  // line, and, when Launchpad hosts the player (window.LP), one report to /api/player-log (Launchpad's data folder, player-log.jsonl); a 'start' report says which core a window runs.
  const CORE = 'footage 2026-12-14b'; let reports = 0, started = false;
  function report(ev, s, k, extra) {
    if (!G.LP || !navigator.sendBeacon || reports >= 300) return; reports++;
    let full = false; try { full = !!(document.fullscreenElement || (G.parent !== G && G.parent.document.fullscreenElement)); } catch (e) { /* another origin */ }
    const v = s.v; try { navigator.sendBeacon('/api/player-log', JSON.stringify(Object.assign({ ev, core: CORE, clip: k.id, fullscreen: full, visibility: document.visibilityState, readyState: v.readyState, seeking: v.seeking, paused: v.paused, path: location.pathname }, extra))); } catch (e) { /* never break playback */ }
  }
  function watch(s, k, t, mt) {
    const v = s.v, now = performance.now(), q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null, dec = Math.max(q ? q.totalVideoFrames : 0, s.vfN || 0), w = s.wd; // WebKit's quality counter stays near 0 while frames do arrive: the presented frames count too
    if (!started) { started = true; report('start', s, k, { t: +t.toFixed(3) }); }
    if (v.requestVideoFrameCallback && (!s.vfArmed || now - s.vfArmed > 1000)) { const id = s.vfArmed = now; v.requestVideoFrameCallback((n, md) => { if (s.vfArmed === id) s.vfArmed = 0; s.vfAt = performance.now(); s.vfN = md.presentedFrames; }); } // re-armed after 1 s in case a callback got lost
    if (!w || w.key !== k.id || now - w.seen > 250 || dec < w.n0) { s.wd = { key: k.id, t0: now, n0: dec, seen: now, base: now, last: w ? w.last : 0 }; return; } // new clip, or a gap (seek, pause, hidden): start over
    w.seen = now;
    const age = now - Math.max(s.vfAt || 0, w.base), limit = Math.max(WK ? 1000 : 250, 2500 / (30 * Math.max(0.05, k.speed))); // WebKit reports frames late and counts them unevenly: only a real freeze is one there, since the nudge itself interrupts the picture
    let rate = null; if (q && now - w.t0 >= 1000) { rate = (dec - w.n0) * 1000 / (now - w.t0); w.t0 = now; w.n0 = dec; }
    const stale = !!v.requestVideoFrameCallback && age > limit, slow = !WK && rate != null && rate < 20 * Math.min(1, k.speed);
    if (s.stallAt && !stale && !slow && s.vfAt > s.stallAt) { report('recovered', s, k, { t: +t.toFixed(3), afterMs: Math.round(now - s.stallAt) }); s.stallAt = 0; }
    if ((stale || slow) && now - w.last > 2000) {
      w.last = now; s.vfArmed = 0; if (!s.stallAt) s.stallAt = now;
      const why = stale ? 'no new frame for ' + Math.round(age) + ' ms' : 'decoded ' + rate.toFixed(1) + ' frames/s';
      console.warn('[footage] watchdog: ' + k.id + ' ' + why + ' while playing; nudge (play + re-seek to ' + mt.toFixed(3) + ' s)');
      report('stall', s, k, { t: +t.toFixed(3), mediaTime: +mt.toFixed(3), currentTime: +v.currentTime.toFixed(3), frameAgeMs: Math.round(age), decodedFps: rate == null ? null : +rate.toFixed(1), presentedFrames: s.vfN == null ? null : s.vfN, why: stale ? 'no-new-frame' : 'slow-decode' });
      const p = v.play(); if (p && p.catch) p.catch(() => {}); try { v.currentTime = mt; } catch (e) { /* ignore */ }
    }
  }
  function sync(s, k, t, pre) {
    const v = s.v, sp = k.speed, fps = CP.fps;
    const dur = isFinite(v.duration) ? v.duration : Infinity, mt = Math.min(Math.max(0, mediaTime(k, t)), Math.max(0, dur - 0.04));
    if (v.readyState < 1) return mt; // metadata not here yet; loadeddata repaints
    const seek = () => { try { v.currentTime = mt; } catch (e) { /* ignore */ } };
    if (!CP.playing || sp === 0 || sp < 0.0625 || sp > 16) { // paused, scrubbing, a hold, or a speed the element cannot play: exact seek
      if (!v.paused) v.pause();
      if (!v.seeking && Math.abs(v.currentTime - mt) > 0.5 / fps) seek();
      return mt;
    }
    if (v.seeking) return mt;
    const drift = v.currentTime - mt; // > 0: the clip is ahead of the master
    if (v.paused) { if (Math.abs(drift) > (t - k.start_s < 0.25 ? 2 : 0.5) / fps) { if (pre) { try { v.currentTime = Math.max(0, mediaTime(k, t + LEAD)); } catch (e) { /* ignore */ } } else seek(); } v.playbackRate = sp; const p = v.play(); if (p && p.catch) p.catch(() => {}); return mt; } // a preloaded clip starts at its cut (a pre-roll: seeked a little ahead, the seek takes that long)
    if (Math.abs(drift) > 0.25) { seek(); return mt; } // far off: one seek
    const g = pre ? 8 : 2, lim = pre ? 0.5 : 0.25, want = WK ? steady(s, k, sp, drift, fps, pre) : Math.abs(drift) > (pre ? 0.25 : 1) / fps ? sp * (1 - Math.max(-lim, Math.min(lim, drift * g))) : sp; // within a frame: untouched (a hidden pre-roll: a quarter frame, pulled harder)
    if (Math.abs(v.playbackRate - want) > 0.004) v.playbackRate = want;
    if (!pre) watch(s, k, t, mt); // a pre-rolling clip is not on screen yet
    return mt;
  }

  // zoom keyframes [[sec, zoom, ease?], ...] at cut-local time tl; the ease belongs to the segment that ENDS at that key (default smoothstep)
  function zoomAt(keys, tl) {
    if (tl <= keys[0][0]) return +keys[0][1];
    for (let i = 1; i < keys.length; i++) if (tl < keys[i][0]) { const a = keys[i - 1], b = keys[i], u = (tl - a[0]) / Math.max(1e-9, b[0] - a[0]); return +a[1] + (+b[1] - +a[1]) * (ease[b[2]] || ease.sm)(u); }
    return +keys[keys.length - 1][1];
  }
  // the source rect {sx, sy, sw, sh} that fills the destination rect R ({w, h}) for this clip's look fields F
  function view(F, vw, vh, X, t, R) {
    let cx = 0, cy = 0, cw = vw, ch = vh;
    if (F.crop) { const c = Array.isArray(F.crop) ? { x: F.crop[0], y: F.crop[1], w: F.crop[2], h: F.crop[3] } : F.crop, fr = c.x <= 1 && c.y <= 1 && c.w <= 1 && c.h <= 1; cx = c.x * (fr ? vw : 1); cy = c.y * (fr ? vh : 1); cw = c.w * (fr ? vw : 1); ch = c.h * (fr ? vh : 1); }
    const aC = R.w / R.h, aS = cw / ch;
    let bw, bh; if (F.fit === 'contain') { bw = cw; bh = ch; } else if (aS > aC) { bh = ch; bw = ch * aC; } else { bw = cw; bh = cw / aC; }
    const e = (ease[F.pushEase] || ease.lin)(X.u), sh = F.shake || null, amp = sh ? +sh.amp || 0 : 0, pan = F.pan || [0, 0];
    const margin = 1 + 2 * (amp / R.h) + 2 * Math.max(Math.abs(pan[0]), Math.abs(pan[1])) * 0.5;
    const zb = Array.isArray(F.zoomKeys) && F.zoomKeys.length ? zoomAt(F.zoomKeys, X.tl) : (+F.zoom || 1) * (1 + (+F.push || 0) * e), z = zb * (sh || F.pan ? margin : 1);
    const vwid = bw / z, vhei = bh / z, fo = F.focus || [0.5, 0.5];
    let left = cx + (cw - bw) / 2 + (bw - vwid) * fo[0] + pan[0] * bw * e, top = cy + (ch - bh) / 2 + (bh - vhei) * fo[1] + pan[1] * bh * e;
    if (amp) { const f = +sh.freq || 7, sd = +sh.seed || 0, k = vwid / R.w; left += E.noise1(t * f, sd + 1) * amp * k; top += E.noise1(t * f, sd + 2) * amp * k; }
    if (F.fit !== 'contain') { left = Math.min(Math.max(left, cx), cx + cw - vwid); top = Math.min(Math.max(top, cy), cy + ch - vhei); }
    return { sx: left, sy: top, sw: vwid, sh: vhei };
  }
  function panels(F, n) { // destination rects of the clips
    const W = E.W, H = E.H; if (n < 2) return [{ x: 0, y: 0, w: W, h: H }];
    const gap = Math.max(0, +F.gap || 0), ratio = Math.min(0.9, Math.max(0.1, +F.ratio || 0.5));
    if (F.dir === 'v') { const h1 = Math.round((H - gap) * ratio); return [{ x: 0, y: 0, w: W, h: h1 }, { x: 0, y: h1 + gap, w: W, h: H - gap - h1 }]; }
    const w1 = Math.round((W - gap) * ratio); return [{ x: 0, y: 0, w: w1, h: H }, { x: w1 + gap, y: 0, w: W - gap - w1, h: H }];
  }

  // the last complete footage picture (live player): shown instead of black while a clip seeks or loads
  let held = null, heldCtx = null, heldOk = false;
  function keepPicture(src, W, H) { if (!held) { held = document.createElement('canvas'); heldCtx = held.getContext('2d'); } if (held.width !== W || held.height !== H) { held.width = W; held.height = H; } heldCtx.drawImage(src, 0, 0); heldOk = true; }

  // once per frame: the wanted clips get their slots, only the clips on screen run
  let managed = -1, keepNow = null;
  function manage(t) { if (managed === CP.frameNo && keepNow) return keepNow; managed = CP.frameNo; const w = wanted(t), on = clipsAt(t), keep = new Set(w.map((k) => k.id)); for (const k of on) keep.add(k.id); for (const L of shown) keep.add(L.s.key); for (const k of w) slotFor(k, keep); for (const o of slots) if (!on.some((k) => k.id === o.key) && !prerolling.has(o.key) && !o.v.paused) o.v.pause(); return (keepNow = keep); } // shown / prerolling: video engine only (empty otherwise)
  // ---- COLOR on a canvas: the browser's own canvas filter where there is one. WebKit has none (setting ctx.filter does nothing: exports on the Mac came out without the color settings),
  // so there the clip is colored on a canvas of its own first: brightness and contrast with blend modes (on the GPU), the rest pixel by pixel. Same steps and clamps as treatments.js ffColor.
  const CANVAS_FILTER = 'filter' in CanvasRenderingContext2D.prototype, tints = [];
  function paint(ctx, img, F, sx, sy, sw, sh, dx, dy, dw, dh) {
    const c = CT ? CT.colorOf(F) : null; if (!c) { ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh); return; }
    if (CANVAS_FILTER) { ctx.filter = CT.cssFilter(F); ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh); return; }
    const w = Math.max(1, Math.round(dw)), h = Math.max(1, Math.round(dh));
    while (tints.length < 2) tints.push(document.createElement('canvas').getContext('2d'));
    for (const g of tints) { if (g.canvas.width !== w) g.canvas.width = w; if (g.canvas.height !== h) g.canvas.height = h; g.globalAlpha = 1; g.globalCompositeOperation = 'copy'; }
    const [g, q] = tints; g.imageSmoothingEnabled = ctx.imageSmoothingEnabled; g.imageSmoothingQuality = ctx.imageSmoothingQuality; g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h); tint(g, q, c, w, h);
    ctx.drawImage(g.canvas, 0, 0, w, h, dx, dy, dw, dh);
  }
  function tint(g, q, c, w, h) {
    const M = CT.colorMatrices(c);
    if (M.length || c.invert) {
      const im = g.getImageData(0, 0, w, h), p = im.data, L = new Float64Array(256), cl = (x) => (x < 0 ? 0 : x > 255 ? 255 : x), iv = c.invert;
      for (let i = 0; i < 256; i++) L[i] = cl(cl(i * c.bright) * c.contrast + 127.5 * (1 - c.contrast));
      for (let i = 0; i < p.length; i += 4) {
        let r = L[p[i]], n = L[p[i + 1]], b = L[p[i + 2]];
        for (const m of M) { const x = cl(m[0] * r + m[1] * n + m[2] * b), y = cl(m[3] * r + m[4] * n + m[5] * b); b = cl(m[6] * r + m[7] * n + m[8] * b); r = x; n = y; }
        if (iv) { r = 255 * iv + r * (1 - 2 * iv); n = 255 * iv + n * (1 - 2 * iv); b = 255 * iv + b * (1 - 2 * iv); }
        p[i] = r; p[i + 1] = n; p[i + 2] = b;
      }
      g.putImageData(im, 0, 0); return;
    }
    const fill = (op, style, a) => { g.globalCompositeOperation = op; g.globalAlpha = a; g.fillStyle = style; g.fillRect(0, 0, w, h); };
    const times = (f) => {   // the picture x f: darkened with black, or added to itself
      if (f < 1) return fill('source-over', '#000', 1 - f);
      q.drawImage(g.canvas, 0, 0); g.globalCompositeOperation = 'lighter';
      for (let r = f - 1; r > 1e-4; r -= 1) { g.globalAlpha = Math.min(1, r); g.drawImage(q.canvas, 0, 0); }
    };
    if (c.bright !== 1) times(c.bright);
    if (c.contrast > 1) { const s = Math.round(127.5 * (c.contrast - 1) / c.contrast); fill('difference', '#fff', 1); fill('lighter', `rgb(${s},${s},${s})`, 1); fill('difference', '#fff', 1); times(c.contrast); }   // minus a grey, then x contrast
    else if (c.contrast < 1) fill('source-over', 'rgb(128,128,128)', 1 - c.contrast);
  }
  // the destination rect of a clip: its panel, resized about the centre by scale and moved by pos (fractions of the panel)
  function place(F, d) { const sc = F.scale == null ? 1 : +F.scale, po = F.pos; if (sc === 1 && !po) return d; return { x: d.x + (d.w - d.w * sc) / 2 + (po ? +po[0] * d.w : 0), y: d.y + (d.h - d.h * sc) / 2 + (po ? +po[1] * d.h : 0), w: d.w * sc, h: d.h * sc }; }
  function drawOver(ctx, t, cut, X) { // an overlay cut (track >= 2): its clips over what is already drawn; a clip without a frame right now is skipped
    const F = spec(cut), clips = clipsOf(cut); if (!F.src) return;
    const R = panels(F, clips.length), live = !G.CP_FRAMES, keep = live ? manage(t) : null;
    clips.forEach((k, i) => {
      let img = null, vw = 0, vh = 0;
      if (!live) { const f = G.CP_FRAMES.get(k, t); if (f) { img = f; vw = f.naturalWidth || f.width; vh = f.naturalHeight || f.height; } }
      else { const s = slotFor(k, keep); if (s) { sync(s, k, t); if (s.v.readyState >= 2 && s.v.videoWidth) { img = s.v; vw = s.v.videoWidth; vh = s.v.videoHeight; } } }
      if (!img) return;
      const r = view(k.F, vw, vh, X, t, R[i]), d = place(k.F, R[i]);
      ctx.save(); if (clips.length > 1) { ctx.beginPath(); ctx.rect(R[i].x, R[i].y, R[i].w, R[i].h); ctx.clip(); } if (k.F.opacity != null) ctx.globalAlpha = Math.max(0, Math.min(1, +k.F.opacity)); 
      if (k.F.fit === 'contain') { const q = Math.min(d.w / r.sw, d.h / r.sh), dw = r.sw * q, dh = r.sh * q; paint(ctx, img, k.F, r.sx, r.sy, r.sw, r.sh, d.x + (d.w - dw) / 2, d.y + (d.h - dh) / 2, dw, dh); }
      else paint(ctx, img, k.F, r.sx, r.sy, r.sw, r.sh, d.x, d.y, d.w, d.h);
      ctx.restore();
    });
  }

  function draw(ctx, t, cut, X) {
    const W = E.W, H = E.H, F = spec(cut), clips = clipsOf(cut);
    const canHold = heldOk && CP.lastKind === 'footage' && held && held.width === W && held.height === H; CP.lastKind = 'footage'; let missing = false;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    if (!F.src) { console.error('[footage] ' + cut.id + ': no src'); return; }
    const R = panels(F, clips.length), live = !G.CP_FRAMES; let keep = null;
    if (live) keep = manage(t); // only the clips on screen run
    clips.forEach((k, i) => {
      let img = null, vw = 0, vh = 0;
      if (!live) { const f = G.CP_FRAMES.get(k, t); if (f) { img = f; vw = f.naturalWidth || f.width; vh = f.naturalHeight || f.height; } } // export: the exact decoded frame
      else { const s = slotFor(k, keep); if (s) { sync(s, k, t); if (s.v.readyState >= 2 && s.v.videoWidth) { img = s.v; vw = s.v.videoWidth; vh = s.v.videoHeight; } } }
      if (!img) { missing = true; if (live && canHold) { const d = R[i]; ctx.drawImage(held, d.x, d.y, d.w, d.h, d.x, d.y, d.w, d.h); } return; } // no frame now (seek / load): the last picture, not black; repaints on seeked / loadeddata
      const r = view(k.F, vw, vh, X, t, R[i]), d = place(k.F, R[i]);
      ctx.save(); if (clips.length > 1) { ctx.beginPath(); ctx.rect(R[i].x, R[i].y, R[i].w, R[i].h); ctx.clip(); } if (k.F.opacity != null) ctx.globalAlpha = Math.max(0, Math.min(1, +k.F.opacity)); 
      if (k.F.fit === 'contain') { const q = Math.min(d.w / r.sw, d.h / r.sh), dw = r.sw * q, dh = r.sh * q; paint(ctx, img, k.F, r.sx, r.sy, r.sw, r.sh, d.x + (d.w - dw) / 2, d.y + (d.h - dh) / 2, dw, dh); }
      else paint(ctx, img, k.F, r.sx, r.sy, r.sw, r.sh, d.x, d.y, d.w, d.h);
      ctx.restore();
    });
    if (live) { if (!missing) keepPicture(ctx.canvas, W, H); else if (!canHold) heldOk = false; }
  }

  // ---- VIDEO ENGINE: layers. A layer = {s (slot), key, z, r (source rect), D (destination rect), clip (visible rect), op} in stage pixels; the same numbers draw() hands to drawImage.
  const FULL = () => ({ x: 0, y: 0, w: E.W, h: E.H });
  function layer(s, k, X, t, R, panel, z) {
    const v = s.v, r = T.view(k.F, v.videoWidth, v.videoHeight, X, t, R), d = T.place(k.F, R); let D = d;
    if (k.F.fit === 'contain') { const q = Math.min(d.w / r.sw, d.h / r.sh), dw = r.sw * q, dh = r.sh * q; D = { x: d.x + (d.w - dw) / 2, y: d.y + (d.h - dh) / 2, w: dw, h: dh }; }
    const x0 = Math.max(D.x, panel.x), y0 = Math.max(D.y, panel.y), x1 = Math.min(D.x + D.w, panel.x + panel.w), y1 = Math.min(D.y + D.h, panel.y + panel.h);
    return { s, key: k.id, z, r, D, clip: { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) }, op: k.F.opacity != null ? Math.max(0, Math.min(1, +k.F.opacity)) : 1, fl: T.cssFilter(k.F), F: k.F };
  }
  const hasFrame = (s, k) => !!s.v.videoWidth && (s.v.readyState >= 2 || shown.some((L) => L.s === s && L.key === k.id)); // a seeking element keeps showing its last picture
  // the base cut's clips (z 2). Returns false when nothing can show (the stage shows black instead)
  function placeCut(t, cut, X) {
    const F = spec(cut), clips = clipsOf(cut);
    if (!F.src) { if (!warned.has('src ' + cut.id)) { warned.add('src ' + cut.id); console.error('[footage] ' + cut.id + ': no src'); } return false; }
    const R = T.panels(F, clips.length), keep = manage(t), mine = []; let miss = false;
    clips.forEach((k, i) => { const s = slotFor(k, keep); if (!s) { miss = true; return; } sync(s, k, t); if (!hasFrame(s, k)) { miss = true; if (CP.playing && misses.length < 200) misses.push([+t.toFixed(3), k.id, s.v.readyState, s.v.seeking ? 1 : 0, s.v.paused ? 1 : 0, +s.v.currentTime.toFixed(3), s.v.videoWidth]); return; } mine.push(layer(s, k, X, t, R[i], clips.length > 1 ? R[i] : FULL(), 2)); }); // misses: while playing, why a clip was not ready (tests)
    if (miss) { const held = shown.filter((L) => L.z === 2 && !mine.some((M) => M.s === L.s)); if (held.length) { for (const L of held) placed.push(L); for (const L of mine) placed.push(L); return true; } } // no frame yet: the last base picture stays
    for (const L of mine) placed.push(L); return mine.length > 0;
  }
  // an overlay cut (track >= 2) over the base, z 100 + its draw order; a clip without a frame is left out (as drawOver does)
  function placeOver(t, cut, X, order) {
    const F = spec(cut), clips = clipsOf(cut); if (!F.src) return;
    const R = T.panels(F, clips.length), keep = manage(t);
    clips.forEach((k, i) => { const s = slotFor(k, keep); if (!s) return; sync(s, k, t); if (hasFrame(s, k)) placed.push(layer(s, k, X, t, R[i], clips.length > 1 ? R[i] : FULL(), 100 + order)); });
  }
  // PRE-ROLL: the next base cut's clips play under the current picture (z 1) for its last PRE seconds, when the current picture covers the frame
  function preroll(t, covers) {
    prerolling.clear(); if (!CP.playing || !PRE || !covers) return;
    const c = CP.cuts, a = CP.cutAt(t), n = a ? c[c.indexOf(a) + 1] : c.find((x) => x.start_s > t);
    if (!n || !isFootage(n) || CP.preview.hide.v1 || !(n.start_s > t) || n.start_s - t > PRE) return;
    const X = CP._x(n, t), F = spec(n), clips = clipsOf(n), R = T.panels(F, clips.length);
    clips.forEach((k, i) => { const s = slots.find((x) => x.key === k.id); if (!s || !s.v.videoWidth || mediaTime(k, t) < 0 || !(k.speed > 0)) return; prerolling.add(k.id); sync(s, k, t, true); placed.push(layer(s, k, X, t, R[i], clips.length > 1 ? R[i] : FULL(), 1)); });
  }
  // does the base picture placed so far cover the whole frame, opaque? (pre-roll stays hidden under it)
  const covers = () => { let a = 0; for (const L of placed) if (L.z === 2) { if (L.op < 1) return false; a += L.clip.w * L.clip.h; } return a >= E.W * E.H - 1; };
  const num = (x) => +x.toFixed(4);
  function css(L, alive) { // a layer's box and element styles, written only when they change
    const s = L.s, v = s.v, kx = L.D.w / L.r.sw, ky = L.D.h / L.r.sh, z = alive && L.z >= 2 ? 2000 + L.z : L.z, op = alive && L.z >= 2 ? 0.004 : L.op;
    const bs = 'left:' + num(L.clip.x) + 'px;top:' + num(L.clip.y) + 'px;width:' + num(L.clip.w) + 'px;height:' + num(L.clip.h) + 'px;z-index:' + z + ';opacity:' + op + ';visibility:' + (L.clip.w > 0 && L.clip.h > 0 ? 'visible' : 'hidden');
    const vs = 'width:' + v.videoWidth + 'px;height:' + v.videoHeight + 'px;transform:matrix(' + num(kx) + ',0,0,' + num(ky) + ',' + num(L.D.x - L.clip.x - L.r.sx * kx) + ',' + num(L.D.y - L.clip.y - L.r.sy * ky) + ')' + ';filter:' + (L.fl || 'none');
    if (s.css !== bs) { s.css = bs; const b = s.box.style; b.left = num(L.clip.x) + 'px'; b.top = num(L.clip.y) + 'px'; b.width = num(L.clip.w) + 'px'; b.height = num(L.clip.h) + 'px'; b.zIndex = z; b.opacity = op; b.visibility = L.clip.w > 0 && L.clip.h > 0 ? 'visible' : 'hidden'; }
    if (s.vcss !== vs) { s.vcss = vs; v.style.width = v.videoWidth + 'px'; v.style.height = v.videoHeight + 'px'; v.style.transform = vs.slice(vs.indexOf('transform:') + 10, vs.indexOf(';filter:')); v.style.filter = L.fl || ''; }
  }
  // end of the frame's placement: the placed layers show, every other box hides. alive = a backdrop frame (stage.js: the graphics canvas holds the whole picture, opaque): the layers on
  // screen are lifted above it at opacity 0.004, so the compositor keeps drawing (and feeding) them while the canvas covers them
  function commit(alive) {
    ALIVE = !!alive; const on = new Set(); for (const L of placed) { on.add(L.s); css(L, ALIVE); }
    for (const s of slots) if (!on.has(s) && s.box && s.css !== 'hidden') { s.css = 'hidden'; s.box.style.visibility = 'hidden'; }
    shown = placed; placed = []; return shown;
  }
  function alive(on) { if (!!on === ALIVE) return; ALIVE = !!on; for (const L of shown) css(L, ALIVE); }
  // the picture on screen drawn into ctx (stage.js: the backdrop of a blending graphic), the same drawImage calls draw() / drawOver() make; cv = the cut canvas when it shows
  function drawShown(ctx, cv) {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, E.W, E.H); if (cv) ctx.drawImage(cv, 0, 0);
    for (const L of shown.filter((x) => x.z >= 2).sort((a, b) => a.z - b.z)) {
      if (L.s.v.readyState < 2 || !(L.clip.w > 0 && L.clip.h > 0)) continue;
      ctx.save(); ctx.beginPath(); ctx.rect(L.clip.x, L.clip.y, L.clip.w, L.clip.h); ctx.clip(); ctx.globalAlpha = L.op;
      paint(ctx, L.s.v, L.F, L.r.sx, L.r.sy, L.r.sw, L.r.sh, L.D.x, L.D.y, L.D.w, L.D.h); ctx.restore();
    }
  }

  // ---- BLUR BOXES (player/treatments.js blurBoxes / blurRegion: the export's ffmpeg chain, reproduced exactly from the same pixels). A cut's boxes apply to the footage picture of
  // the frame (base cut, then overlay cuts in draw order), after the footage and before the afterFootage / graphics hooks. Canvas path: CP.paint calls blurPaint on the main canvas;
  // video engine: stage.js calls blurLive (an overlay canvas over the video layers) and blurPaint on a backdrop frame. The export probe turns blurPaint off (ffmpeg draws the boxes).
  const TB = G.CP_TREATMENTS ? (T || G.CP_TREATMENTS(E)) : null;
  function blurAt(t) { // the boxes on screen at t, in draw order
    if (!TB) return []; const out = [], a = CP.cutAt(t), cuts = (a && isFootage(a) && !CP.preview.hide.v1 ? [a] : []).concat(CP.overlaysAt(t).filter(isFootage));
    for (const c of cuts) { const F = spec(c); if (Array.isArray(F.blur) && F.blur.length) for (const b of TB.blurBoxes(F, t - c.start_s)) if (b.on) out.push(b); }
    return out;
  }
  let btmp = null;
  function blurBox(sctx, sx, sy, b, dsts) { // one box: read its rect from sctx (canvas pixels = frame pixels - (sx, sy)), draw the changed pixels onto each [ctx, ox, oy]
    const nd = TB.blurNeed(b); if (!nd) return;
    const img = sctx.getImageData(nd.x - sx, nd.y - sy, nd.w, nd.h), o = TB.blurRegion(img.data, nd, b);
    if (!btmp) btmp = document.createElement('canvas'); if (btmp.width < o.w || btmp.height < o.h) { btmp.width = Math.max(btmp.width, o.w); btmp.height = Math.max(btmp.height, o.h); }
    const tc = btmp.getContext('2d'); tc.clearRect(0, 0, o.w, o.h); tc.putImageData(new ImageData(o.data, o.w, o.h), 0, 0);
    for (const [d, ox, oy] of dsts) { d.save(); d.setTransform(1, 0, 0, 1, 0, 0); d.globalAlpha = 1; d.globalCompositeOperation = 'source-over'; d.filter = 'none'; d.imageSmoothingEnabled = false; d.drawImage(btmp, 0, 0, o.w, o.h, o.x - ox, o.y - oy, o.w, o.h); d.restore(); }
  }
  function blurPaint(ctx, t) { const bx = blurAt(t); for (const b of bx) blurBox(ctx, 0, 0, b, [[ctx, 0, 0]]); return bx.length; } // in place, on a W x H canvas holding the picture
  // video engine: the boxes on an overlay canvas (bctx, W x H) over the video layers; the picture is drawn into a scratch canvas from the same elements and rects (drawShown)
  let bscr = null, blurRect = null;
  function blurLive(t, bctx, cv) {
    const bx = blurAt(t);
    if (!bx.length) { if (blurRect) { bctx.clearRect(0, 0, E.W, E.H); blurRect = null; } return false; }
    if (shown.some((L) => L.z >= 2 && L.s.v.readyState < 2)) return !!blurRect; // a clip is seeking: the last boxes stay (seeked repaints)
    const nds = bx.map((b) => TB.blurNeed(b)).filter(Boolean); if (!nds.length) return false;
    const x0 = Math.min(...nds.map((n) => n.x)), y0 = Math.min(...nds.map((n) => n.y)), x1 = Math.max(...nds.map((n) => n.x + n.w)), y1 = Math.max(...nds.map((n) => n.y + n.h));
    if (!bscr) bscr = document.createElement('canvas'); if (bscr.width !== x1 - x0 || bscr.height !== y1 - y0) { bscr.width = x1 - x0; bscr.height = y1 - y0; }
    const sc = bscr.getContext('2d', { willReadFrequently: true }); sc.setTransform(1, 0, 0, 1, -x0, -y0); drawShown(sc, cv); sc.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, E.W, E.H); blurRect = [x0, y0, x1, y1];
    for (const b of bx) blurBox(sc, x0, y0, b, [[sc, x0, y0], [bctx, 0, 0]]);
    return true;
  }

  // WebKit in macOS's Low Power Mode starts a muted video only from a click, and remembers it per element: every element of the pool is started (and stopped) once inside the click
  // that starts playback. Without it only the first clip played; the later ones stayed paused and were dragged along by a seek per frame.
  function unlock() { while (slots.length < POOL) newSlot(); for (const s of slots) if (!s.unlocked) { s.unlocked = true; if (s.v.paused) { const p = s.v.play(); if (p && p.catch) p.catch(() => {}); s.v.pause(); } } }
  CP.onPlaying((p) => { if (p && !G.CP_FRAMES) unlock(); if (!p) { prerolling.clear(); for (const s of slots) if (!s.v.paused) s.v.pause(); } CP.redraw(); });
  CP.footage = { slots, clipsOf, clipList, clipsAt, mediaTime, spec, wanted, blurAt, blurPaint, blurLive,
    layers: VIDEO ? { placeCut, placeOver, preroll, covers, commit, alive, drawShown, get shown() { return shown; }, prerolling, misses } : null,
    readyAt(t) { // true when every clip of the active cut has its frame for master time t (tests wait on it after a seek)
      if (G.CP_FRAMES) return true;
      return clipsAt(t).every((k) => { const s = slots.find((x) => x.key === k.id), dur = s && isFinite(s.v.duration) ? s.v.duration : 1e9;
        return !!s && s.v.readyState >= 2 && !s.v.seeking && Math.abs(s.v.currentTime - Math.min(mediaTime(k, t), dur - 0.04)) < 1.5 / CP.fps; });
    } };
  CP.cutType('footage', { draw, drawOver, prepare });
})(window);
