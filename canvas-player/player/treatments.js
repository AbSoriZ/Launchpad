/* treatments.js: the footage treatment math of the canvas player, ONE definition for the live player and the native export (tools\export-fast.cjs builds its ffmpeg filters from it).
   Moved verbatim from player/footage.js (ease, zoomAt, view, panels, place; 2026-12-14): the function bodies are byte-identical, E = the engine (window.RFX: W, H, noise1).
   UMD:  window.CP_TREATMENTS(RFX)  in the page,  require('player/treatments.js')(E)  in Node  ->  { ease, zoomAt, view, panels, place }.
     view(F, vw, vh, X, t, R)  the source rect {sx, sy, sw, sh} that fills destination rect R ({w, h}) for a clip's look fields F (fit, crop, zoom, push, pushEase, zoomKeys, focus, pan, shake),
                               source size vw x vh, X = {tl seconds into the cut, u 0..1 through it}, t = master seconds (shake)
     panels(F, n)              destination rects of the n clips of a cut (split screen: gap, ratio, dir)        place(F, d)  a panel resized by scale and moved by pos
     colorOf(F) / cssFilter(F) / ffColor(F)   the cut's color fields (F.color) as the page's CSS filter and as the export's ffmpeg steps (same order, same math)
     blurBoxes(F, tl) / blurNeed(box) / blurRegion(rgba, need, box)   the cut's blur boxes at tl and their pixels, exactly as tools\export-fast.cjs's ffmpeg chain draws them (see below)
   tools\match-check.cjs --treatments checks that these return bit-equal numbers to footage.js on 10,000 random inputs. */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory; else root.CP_TREATMENTS = factory; })(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';
  const ease = { lin: (x) => x, io: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2), out: (x) => 1 - Math.pow(1 - x, 3), in: (x) => x * x * x, sm: (x) => x * x * (3 - 2 * x) };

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
  function place(F, d) { const sc = F.scale == null ? 1 : +F.scale, po = F.pos; if (sc === 1 && !po) return d; return { x: d.x + (d.w - d.w * sc) / 2 + (po ? +po[0] * d.w : 0), y: d.y + (d.h - d.h * sc) / 2 + (po ? +po[1] * d.h : 0), w: d.w * sc, h: d.h * sc }; }

  // ---- BLUR BOXES (gore hiding): a footage cut's  blur: [{keys: [{t, x, y, w, h}, ...], strength?}]  t = seconds into the cut, x / y / w / h = fractions 0..1 of the OUTPUT frame,
  // linear between keys, held before the first and after the last. The effect is defined as the export's ffmpeg chain computes it, so the page reproduces it exactly from the same pixels:
  //   picture -> pixelize B x B (avg, truncated, grid from the frame's top left) -> boxblur radius r, power 2 (H passes, then V; mirrored edges) = the blurred copy;
  //   mask = the box grown by rf px on every side (255 inside), boxblur radius rf power 1  ->  maskedmerge: (base * (255 - m) + blurred * m + 127) / 255.
  //   B = round(32 * strength * H / 1080) (32 px at 1080p, strength 1, clamped 0.25..4), r = rf = round(B / 2). The whole box is covered, the soft edge lies outside it.
  function blurBoxes(F, tl) { // -> [{i, on, x0, y0, x1, y1 (ints, frame px), fx0, fy0, fx1, fy1 (unrounded), B, r, rf}] for every box with valid keys
    const W = E.W, H = E.H, list = F && Array.isArray(F.blur) ? F.blur : null, out = []; if (!list) return out;
    list.forEach((b, i) => {
      const ks = (b && Array.isArray(b.keys) ? b.keys : []).map((k) => (Array.isArray(k) ? { t: k[0], x: k[1], y: k[2], w: k[3], h: k[4] } : k)).filter((k) => k && [k.t, k.x, k.y, k.w, k.h].every((v) => v !== null && v !== '' && Number.isFinite(+v))).sort((a, c) => a.t - c.t);
      if (!ks.length) return;
      let a = ks[0], c = ks[0], u = 0;
      if (tl >= ks[ks.length - 1].t) a = c = ks[ks.length - 1]; else if (tl > ks[0].t) for (let j = 1; j < ks.length; j++) if (tl < ks[j].t) { a = ks[j - 1]; c = ks[j]; u = (tl - a.t) / Math.max(1e-9, c.t - a.t); break; }
      const lp = (p) => +a[p] + (+c[p] - +a[p]) * u, x = lp('x'), y = lp('y'), w = lp('w'), h = lp('h');
      const s = Math.min(4, Math.max(0.25, b.strength == null ? 1 : +b.strength || 1)), B = Math.max(2, Math.round(32 * s * H / 1080)), r = Math.max(1, Math.round(B / 2)), rf = r;
      const fx0 = x * W, fx1 = (x + w) * W, fy0 = y * H, fy1 = (y + h) * H, x0 = Math.round(fx0), x1 = Math.round(fx1), y0 = Math.round(fy0), y1 = Math.round(fy1);
      out.push({ i, on: x1 > x0 && y1 > y0, x0, y0, x1, y1, fx0, fy0, fx1, fy1, B, r, rf });
    });
    return out;
  }
  // in-frame inputs [lo, hi) a box-blur pass of radius r needs for outputs [a, b) of a line of length len (mirrored edges: -1 -> 0, len -> len - 1)
  const span = (a, b, r, len) => { const lo = a - r, hi = b + r; let l = Math.max(0, lo), h = Math.min(len, hi); if (lo < 0) h = Math.max(h, Math.min(len, -lo)); if (hi > len) l = Math.min(l, Math.max(0, 2 * len - hi)); return [l, h]; };
  const mir = (k, len) => (k < 0 ? -k - 1 : k >= len ? 2 * len - 1 - k : k);
  // the source rect one box reads (whole pixelize cells), with the output rect it changes; null when it changes nothing
  function blurNeed(b) {
    if (!b || !b.on) return null; const W = E.W, H = E.H, L = b.x0 - b.rf, R = b.x1 + b.rf, T = b.y0 - b.rf, Bt = b.y1 + b.rf;
    const ox0 = Math.max(0, L - b.rf), ox1 = Math.min(W, R + b.rf), oy0 = Math.max(0, T - b.rf), oy1 = Math.min(H, Bt + b.rf); if (ox1 <= ox0 || oy1 <= oy0) return null;
    const C2 = span(ox0, ox1, b.r, W), C1 = span(C2[0], C2[1], b.r, W), R2 = span(oy0, oy1, b.r, H), R1 = span(R2[0], R2[1], b.r, H), B = b.B;
    const x = Math.floor(C1[0] / B) * B, y = Math.floor(R1[0] / B) * B, x2 = Math.min(W, Math.ceil(C1[1] / B) * B), y2 = Math.min(H, Math.ceil(R1[1] / B) * B);
    return { x, y, w: x2 - x, h: y2 - y, ox0, ox1, oy0, oy1, C1, C2, R1, R2 };
  }
  // one boxblur pass (ffmpeg vf_boxblur, 8 bit): outputs [lo, hi) from inp (in-frame indices from inLo), radius r, line length len
  function pass(inp, inLo, lo, hi, r, len) {
    const n = 2 * r + 1, inv = Math.floor(((1 << 16) + (n >> 1)) / n), out = new Uint8Array(hi - lo); let S = 0;
    for (let k = lo - r; k <= lo + r; k++) S += inp[mir(k, len) - inLo];
    for (let X = lo; X < hi; X++) { out[X - lo] = (S * inv + 32768) >> 16; S += inp[mir(X + r + 1, len) - inLo] - inp[mir(X - r, len) - inLo]; }
    return out;
  }
  // the box applied to src (RGBA of the rect blurNeed gave): RGBA of the output rect {x, y, w, h, data}: the merged picture where the mask is > 0 (alpha 255), alpha 0 elsewhere
  function blurRegion(src, nd, b) {
    const W = E.W, H = E.H, B = b.B, r = b.r, rf = b.rf, sw = nd.w, OX = nd.ox1 - nd.ox0, OY = nd.oy1 - nd.oy0;
    const cx0 = nd.x / B, cy0 = nd.y / B, ncx = Math.ceil(nd.w / B), ncy = Math.ceil(nd.h / B), mean = new Uint8Array(ncx * ncy * 3);
    for (let cy = 0; cy < ncy; cy++) for (let cx = 0; cx < ncx; cx++) { // pixelize avg: the cell's sum / its pixel count, truncated (cells at the frame's right / bottom edge are smaller)
      const px = cx * B, py = cy * B, bw = Math.min(B, W - (nd.x + px)), bh = Math.min(B, H - (nd.y + py)); let s0 = 0, s1 = 0, s2 = 0;
      for (let j = 0; j < bh; j++) { let o = ((py + j) * sw + px) * 4; for (let i = 0; i < bw; i++, o += 4) { s0 += src[o]; s1 += src[o + 1]; s2 += src[o + 2]; } }
      const q = (cy * ncx + cx) * 3, nn = bw * bh; mean[q] = Math.floor(s0 / nn); mean[q + 1] = Math.floor(s1 / nn); mean[q + 2] = Math.floor(s2 / nn);
    }
    // horizontal passes: every row of one cell row is the same line, so once per cell row
    const C1 = nd.C1, C2 = nd.C2, R1 = nd.R1, R2 = nd.R2, rowsOf = new Map(), line = new Uint8Array(C1[1] - C1[0]);
    for (let Y = R1[0]; Y < R1[1]; Y++) { const cy = Math.floor(Y / B) - cy0; if (rowsOf.has(cy)) continue; const ch = [];
      for (let c = 0; c < 3; c++) { for (let X = C1[0]; X < C1[1]; X++) line[X - C1[0]] = mean[(cy * ncx + Math.floor(X / B) - cx0) * 3 + c]; ch.push(pass(pass(line, C1[0], C2[0], C2[1], r, W), C2[0], nd.ox0, nd.ox1, r, W)); }
      rowsOf.set(cy, ch); }
    // vertical passes per column, then the mask and the merge
    const mx = new Uint16Array(OX), cyn = new Uint16Array(OY), n = 2 * rf + 1, inv = Math.floor(((1 << 16) + (n >> 1)) / n), L = b.x0 - rf, R = b.x1 + rf, T = b.y0 - rf, Bt = b.y1 + rf;
    for (let X = nd.ox0; X < nd.ox1; X++) { let cnt = 0; for (let k = X - rf; k <= X + rf; k++) { const m = mir(k, W); if (m >= L && m < R) cnt++; } mx[X - nd.ox0] = (cnt * 255 * inv + 32768) >> 16; }
    for (let Y = nd.oy0; Y < nd.oy1; Y++) { let cnt = 0; for (let k = Y - rf; k <= Y + rf; k++) { const m = mir(k, H); if (m >= T && m < Bt) cnt++; } cyn[Y - nd.oy0] = cnt; }
    const data = new Uint8ClampedArray(OX * OY * 4), col = new Uint8Array(R1[1] - R1[0]);
    for (let c = 0; c < 3; c++) for (let X = nd.ox0; X < nd.ox1; X++) {
      const xi = X - nd.ox0; for (let Y = R1[0]; Y < R1[1]; Y++) col[Y - R1[0]] = rowsOf.get(Math.floor(Y / B) - cy0)[c][xi];
      const v = pass(pass(col, R1[0], R2[0], R2[1], r, H), R2[0], nd.oy0, nd.oy1, r, H);
      for (let Y = nd.oy0; Y < nd.oy1; Y++) { const yi = Y - nd.oy0, m = (mx[xi] * cyn[yi] * inv + 32768) >> 16, o = (yi * OX + xi) * 4; if (!m) continue;
        const base = src[((Y - nd.y) * sw + (X - nd.x)) * 4 + c]; data[o + c] = Math.floor((base * (255 - m) + v[yi] * m + 127) / 255); data[o + 3] = 255; }
    }
    return { x: nd.ox0, y: nd.oy0, w: OX, h: OY, data };
  }
  // ---- COLOR: a cut's color fields F.color = {bright, contrast, sat, hue, gray, sepia, invert} (the whole cut, both clips of a split). The page applies them as a CSS
  // filter in this order; the export as the same steps in ffmpeg (lutrgb, colorchannelmixer on gbrp), each clamped to 0..255 as the browser clamps after each
  // function (measured in Chromium: brightness multiplies each channel, contrast pivots on mid grey, the matrices are the Filter Effects ones).
  const COLOR = { bright: [0, 3, 1], contrast: [0, 3, 1], sat: [0, 3, 1], hue: [-180, 180, 0], gray: [0, 1, 0], sepia: [0, 1, 0], invert: [0, 1, 0] };
  function colorOf(F) {
    const c = F && F.color; if (!c || typeof c !== 'object') return null; const o = {}; let any = false;
    for (const k in COLOR) { const [lo, hi, n] = COLOR[k]; let v = c[k] == null ? n : +c[k]; if (!isFinite(v)) v = n; v = Math.max(lo, Math.min(hi, v)); o[k] = v; if (Math.abs(v - n) > 1e-6) any = true; }
    return any ? o : null;
  }
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  function cssFilter(F) {
    const c = colorOf(F); if (!c) return '';
    const p = []; if (c.bright !== 1) p.push('brightness(' + r6(c.bright) + ')'); if (c.contrast !== 1) p.push('contrast(' + r6(c.contrast) + ')'); if (c.sat !== 1) p.push('saturate(' + r6(c.sat) + ')');
    if (c.hue) p.push('hue-rotate(' + r6(c.hue) + 'deg)'); if (c.gray) p.push('grayscale(' + r6(c.gray) + ')'); if (c.sepia) p.push('sepia(' + r6(c.sepia) + ')'); if (c.invert) p.push('invert(' + r6(c.invert) + ')');
    return p.join(' ');
  }
  function colorMatrices(c) {   // [[3x3 row-major], ...] for sat, hue, gray, sepia, in that order (the identity ones left out)
    const out = [];
    if (c.sat !== 1) { const s = c.sat; out.push([0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]); }
    if (c.hue) { const a = c.hue * Math.PI / 180, C = Math.cos(a), S = Math.sin(a);
      out.push([0.213 + C * 0.787 - S * 0.213, 0.715 - C * 0.715 - S * 0.715, 0.072 - C * 0.072 + S * 0.928, 0.213 - C * 0.213 + S * 0.143, 0.715 + C * 0.285 + S * 0.140, 0.072 - C * 0.072 - S * 0.283, 0.213 - C * 0.213 - S * 0.787, 0.715 - C * 0.715 + S * 0.715, 0.072 + C * 0.928 + S * 0.072]); }
    if (c.gray) { const g = 1 - c.gray; out.push([0.2126 + 0.7874 * g, 0.7152 - 0.7152 * g, 0.0722 - 0.0722 * g, 0.2126 - 0.2126 * g, 0.7152 + 0.2848 * g, 0.0722 - 0.0722 * g, 0.2126 - 0.2126 * g, 0.7152 - 0.7152 * g, 0.0722 + 0.9278 * g]); }
    if (c.sepia) { const g = 1 - c.sepia; out.push([0.393 + 0.607 * g, 0.769 - 0.769 * g, 0.189 - 0.189 * g, 0.349 - 0.349 * g, 0.686 + 0.314 * g, 0.168 - 0.168 * g, 0.272 - 0.272 * g, 0.534 - 0.534 * g, 0.131 + 0.869 * g]); }
    return out;
  }
  /** the ffmpeg steps for a picture already in gbrp, starting with ',' ('' when the cut has no color change) */
  function ffColor(F) {
    const c = colorOf(F); if (!c) return ''; let f = '';
    if (c.bright !== 1 || c.contrast !== 1) { const B = r6(c.bright), C = r6(c.contrast), e = "clip(clip(val*" + B + "\\,0\\,255)*" + C + "+" + r6(127.5 * (1 - C)) + "\\,0\\,255)"; f += ",lutrgb=r='" + e + "':g='" + e + "':b='" + e + "'"; }
    for (const m of colorMatrices(c)) { const n = ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb']; f += ',colorchannelmixer=' + n.map((k, i) => k + '=' + r6(m[i])).join(':'); }
    if (c.invert) { const a = r6(c.invert), e = "clip(" + r6(255 * a) + "+val*" + r6(1 - 2 * a) + "\\,0\\,255)"; f += ",lutrgb=r='" + e + "':g='" + e + "':b='" + e + "'"; }
    return f;
  }
  return { ease, zoomAt, view, panels, place, blurBoxes, blurNeed, blurRegion, COLOR, colorOf, colorMatrices, cssFilter, ffColor };
});
