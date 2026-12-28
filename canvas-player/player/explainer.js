(function (G) {
  'use strict';
  const E = G.RFX, K = G.RFX_KIT, PI = Math.PI, TAU = 2 * PI;
  const XP = (G.RFX_EXPLAINER = { version: '0.1.0' });
  const DW = 2520, DH = 1080; XP.DW = DW; XP.DH = DH;
  const sat = (x) => (x < 0 ? 0 : x > 1 ? 1 : x), lerp = (a, b, k) => a + (b - a) * k, clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  XP.sat = sat; XP.lerp = lerp; XP.clamp = clamp;

  // ---------------- palette (one for every explainer cut) ----------------
  const P = (XP.PAL = {
    bg0: '#0b0e1d', bg1: '#161b35', bg2: '#202851', dot: '#2c3566',
    panel: '#1b2140', card: '#232a4a', cardHi: '#2f3760', line: '#3a4373', bar: '#4f5880', barHi: '#8a93bb',
    ui0: '#0b0c10', ui1: '#14161d', ui2: '#20232d', ui3: '#2b2f3b', uiBar: '#5a5f70', uiBarHi: '#9aa0b2',
    ink: '#0a0a10', ivory: '#f1ead8', rim: '#bcd3ff', cyan: '#9fe4ff', cold: '#7fa6ff',
    amber: '#f2a65a', amberHot: '#ffd59a', ochre: '#d9a64a', red: '#ff4a4f', redDeep: '#8a1d2a', blood: '#b3121c',
    blue: '#3d7bff', authority: '#2c4fa3', green: '#5fbf7f',
    land: '#2f3760', block: '#252c50', road: '#5a6390', park: '#2f5a52', water: '#27407e',
    steel: '#aeb6c8', steelShade: '#7d8598',
  });
  const RGB = {};
  const rgb = (hex) => RGB[hex] || (RGB[hex] = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]);
  const rgba = (hex, a) => { const c = rgb(hex); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + sat(a).toFixed(3) + ')'; };
  XP.rgba = rgba;

  // ---------------- easing and timing primitives (pure functions of the scene clock) ----------------
  const EZ = (XP.ease = {
    lin: sat,
    smooth: (x) => { x = sat(x); return x * x * (3 - 2 * x); },
    inOut: (x) => { x = sat(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
    out: (x) => 1 - Math.pow(1 - sat(x), 3),
    out5: (x) => 1 - Math.pow(1 - sat(x), 5),
    in: (x) => Math.pow(sat(x), 2.2),
    sine: (x) => 0.5 - 0.5 * Math.cos(PI * sat(x)),
    back: (x, s) => { x = sat(x); s = s == null ? 1.70158 : s; const y = x - 1; return 1 + y * y * ((s + 1) * y + s); },
    elastic: (x) => { x = sat(x); return x === 0 || x === 1 ? x : Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * (TAU / 3)) + 1; },
  });
  XP.k = (t, t0, d, fn) => (fn || EZ.out)((t - t0) / (d || 0.3));                       // beat progress 0..1
  XP.pop = (t, t0, d, s) => (t <= t0 ? 0 : EZ.back((t - t0) / (d || 0.38), s == null ? 2.0 : s)); // scale-in with overshoot
  XP.fadeIn = (t, t0, d) => EZ.smooth((t - t0) / (d || 0.25));
  XP.fadeOut = (t, t0, d) => 1 - EZ.smooth((t - t0) / (d || 0.25));
  XP.stagger = (t, t0, i, gap, d, fn) => (fn || EZ.out)((t - t0 - i * gap) / (d || 0.3));
  XP.counter = (t, t0, t1, a, b, fn) => Math.round(lerp(a, b, (fn || EZ.out)((t - t0) / Math.max(1e-6, t1 - t0))));
  XP.mix = (a, b, k) => (typeof a === 'number' ? lerp(a, b, k) : Array.isArray(a) ? a.map((v, i) => lerp(v, b[i], k))
    : Object.keys(a).reduce((o, q) => { o[q] = lerp(a[q], b[q], k); return o; }, {}));
  XP.slide = (t, t0, d, a, b, fn) => XP.mix(a, b, (fn || EZ.out5)((t - t0) / d));
  XP.keys = (t, keys, fn) => { // [[t, value, ease?], ...]; the segment ease comes from its END key (default inOut)
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) if (t < keys[i][0]) { const a = keys[i - 1], b = keys[i]; return XP.mix(a[1], b[1], (b[2] || fn || EZ.inOut)((t - a[0]) / (b[0] - a[0]))); }
    return keys[keys.length - 1][1];
  };
  XP.rng = (seed) => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
  XP.noise = (x, seed) => E.noise1(x, seed || 0);
  XP.camera = (ctx, c) => { ctx.translate(DW / 2, DH / 2); ctx.scale(c.z || 1, c.z || 1); ctx.translate(-(c.x == null ? DW / 2 : c.x), -(c.y == null ? DH / 2 : c.y)); };

  // ---------------- SVG art: load once, compile to Path2D ----------------
  const LIB = (XP.lib = {}), SVGNS = 'http://www.w3.org/2000/svg';
  XP.ASSETS = window.CANVAS_PLAYER?.explainerAssets || [];
  const loadText = (url) => new Promise((res, rej) => { const x = new XMLHttpRequest(); x.open('GET', url, true); x.onload = () => (x.status === 200 || (x.status === 0 && x.responseText) ? res(x.responseText) : rej(new Error('HTTP ' + x.status + ' ' + url))); x.onerror = () => rej(new Error('cannot read ' + url)); x.send(); });
  const nums = (s) => (s || '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
  function parseTransform(s) {
    let m = new DOMMatrix();
    const re = /(matrix|translate|scale|rotate)\s*\(([^)]*)\)/g; let r;
    while ((r = re.exec(s || ''))) {
      const a = nums(r[2]);
      if (r[1] === 'matrix') m = m.multiply(new DOMMatrix(a));
      else if (r[1] === 'translate') m = m.translate(a[0], a[1] || 0);
      else if (r[1] === 'scale') m = m.multiply(new DOMMatrix([a[0], 0, 0, a.length > 1 ? a[1] : a[0], 0, 0]));
      else if (a.length > 2) m = m.translate(a[1], a[2]).rotate(a[0]).translate(-a[1], -a[2]); else m = m.rotate(a[0]);
    }
    return m;
  }
  function shapeD(el) {
    const g = (n) => +el.getAttribute(n) || 0, tag = el.tagName;
    if (tag === 'path') return el.getAttribute('d');
    if (tag === 'rect') {
      const x = g('x'), y = g('y'), w = g('width'), h = g('height');
      let rx = el.hasAttribute('rx') ? g('rx') : g('ry'), ry = el.hasAttribute('ry') ? g('ry') : rx; rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
      if (!rx || !ry) return 'M' + x + ' ' + y + 'h' + w + 'v' + h + 'h' + -w + 'z';
      const A = (dx, dy) => 'a' + rx + ' ' + ry + ' 0 0 1 ' + dx + ' ' + dy;
      return 'M' + (x + rx) + ' ' + y + 'h' + (w - 2 * rx) + A(rx, ry) + 'v' + (h - 2 * ry) + A(-rx, ry) + 'h' + (2 * rx - w) + A(-rx, -ry) + 'v' + (2 * ry - h) + A(rx, -ry) + 'z';
    }
    if (tag === 'circle' || tag === 'ellipse') {
      const cx = g('cx'), cy = g('cy'), rx = tag === 'circle' ? g('r') : g('rx'), ry = tag === 'circle' ? rx : g('ry');
      return 'M' + (cx - rx) + ' ' + cy + 'a' + rx + ' ' + ry + ' 0 1 0 ' + 2 * rx + ' 0a' + rx + ' ' + ry + ' 0 1 0 ' + -2 * rx + ' 0z';
    }
    if (tag === 'line') return 'M' + g('x1') + ' ' + g('y1') + 'L' + g('x2') + ' ' + g('y2');
    if (tag === 'polyline' || tag === 'polygon') { const a = nums(el.getAttribute('points')); let d = ''; for (let i = 0; i + 1 < a.length; i += 2) d += (i ? 'L' : 'M') + a[i] + ' ' + a[i + 1]; return d + (tag === 'polygon' ? 'z' : ''); }
    return null;
  }
  let MEAS = null;
  function pathLength(d) { try { MEAS = MEAS || document.createElementNS(SVGNS, 'path'); MEAS.setAttribute('d', d); return MEAS.getTotalLength() || 0; } catch (e) { return 0; } }
  function walk(el, m, st, comp) {
    const s = Object.assign({}, st), A = (n) => el.getAttribute(n);
    if (A('transform')) m = m.multiply(parseTransform(A('transform')));
    if (A('fill') != null) s.fill = A('fill') === 'none' ? null : A('fill');
    if (A('stroke') != null) s.stroke = A('stroke') === 'none' ? null : A('stroke');
    if (A('stroke-width') != null) s.sw = +A('stroke-width');
    if (A('stroke-linecap')) s.cap = A('stroke-linecap');
    if (A('stroke-linejoin')) s.join = A('stroke-linejoin');
    if (A('opacity') != null) s.alpha *= +A('opacity');
    if (A('fill-rule')) s.rule = A('fill-rule');
    if (A('data-role')) s.role = A('data-role');
    if (A('data-part')) { s.part = A('data-part'); const pv = nums(A('data-pivot')); if (pv.length || !comp.parts[s.part]) comp.parts[s.part] = { pivot: pv.length ? pv : [comp.w / 2, comp.h / 2] }; }
    if (A('stroke-dasharray')) s.dash = nums(A('stroke-dasharray'));
    const tag = el.tagName;
    if (tag === 'g' || tag === 'svg') { for (const ch of el.children) walk(ch, m, s, comp); return; }
    const d = shapeD(el); if (!d) return;
    const p = new Path2D(); p.addPath(new Path2D(d), m);
    const k = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
    comp.items.push({ p, dash: s.dash ? s.dash.map((v) => v * k) : null, fill: s.fill, stroke: s.stroke, sw: s.sw * k, cap: s.cap, join: s.join, alpha: s.alpha, role: s.role, part: s.part, rule: s.rule || 'nonzero', len: s.stroke ? (pathLength(d) * k || 2000) : 0 });
  }
  function compileInto(text, file) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('[explainer] bad SVG ' + file);
    for (const g of doc.documentElement.children) {
      if (g.tagName !== 'g' || !g.id) continue;
      const box = nums(g.getAttribute('data-box')), an = nums(g.getAttribute('data-anchor'));
      const comp = { id: g.id, file, w: box[0] || 100, h: box[1] || box[0] || 100, items: [], parts: {}, anchor: an.length ? an : null };
      walk(g, new DOMMatrix(), { fill: '#000', stroke: null, sw: 1, cap: 'butt', join: 'miter', alpha: 1, role: null, part: null, rule: null }, comp);
      LIB[g.id] = comp;
    }
  }
  const FILES = new Map();
  XP.load = (extra) => Promise.all(XP.ASSETS.concat(extra || []).map((f) => {
    if (!FILES.has(f)) FILES.set(f, loadText(f).then((txt) => compileInto(txt, f)));
    return FILES.get(f);
  }));
  XP.has = (id) => !!LIB[id];
  const MISSING = new Set();
  // draw component id at (x, y). size = longest box side in px (or o.scale). o: anchor [ax, ay] (box units), rot, flip, sx, sy,
  // alpha, colors {role: css}, mono (one colour for everything: flat shadows), parts {part: {rot, dx, dy, s, sx, sy, alpha}},
  // hide [part], draw (0..1 stroke draw-on; fills fade in over the second half)
  XP.draw = function (ctx, id, x, y, size, o) {
    const c = LIB[id];
    if (!c) { if (!MISSING.has(id)) { MISSING.add(id); console.warn('[explainer] missing art: ' + id); } return; }
    o = o || {};
    const sc = o.scale != null ? o.scale : size / Math.max(c.w, c.h), an = o.anchor || c.anchor || [c.w / 2, c.h / 2];
    ctx.save();
    ctx.translate(x, y); if (o.rot) ctx.rotate(o.rot);
    ctx.scale(sc * (o.sx == null ? 1 : o.sx) * (o.flip ? -1 : 1), sc * (o.sy == null ? 1 : o.sy));
    ctx.translate(-an[0], -an[1]);
    const a0 = ctx.globalAlpha * (o.alpha == null ? 1 : o.alpha), cols = o.colors, dr = o.draw;
    for (const it of c.items) {
      if (o.hide && it.part && o.hide.indexOf(it.part) >= 0) continue;
      const pt = it.part && o.parts ? o.parts[it.part] : null;
      if (pt) {
        const pv = c.parts[it.part].pivot, s = pt.s == null ? 1 : pt.s;
        ctx.save(); ctx.translate(pv[0] + (pt.dx || 0), pv[1] + (pt.dy || 0)); if (pt.rot) ctx.rotate(pt.rot);
        ctx.scale(pt.sx == null ? s : pt.sx, pt.sy == null ? s : pt.sy); ctx.translate(-pv[0], -pv[1]);
      }
      const al = a0 * it.alpha * (pt && pt.alpha != null ? pt.alpha : 1);
      const col = o.mono || (it.role && cols && cols[it.role] != null ? cols[it.role] : null);
      if (al > 0.002) {
        if (it.fill) { ctx.globalAlpha = al * (dr == null ? 1 : sat(dr * 2 - 1)); if (ctx.globalAlpha > 0.002) { ctx.fillStyle = col || it.fill; ctx.fill(it.p, it.rule); } }
        if (it.stroke && (dr == null || dr > 0)) {
          ctx.globalAlpha = al; ctx.strokeStyle = col || it.stroke; ctx.lineWidth = it.sw; ctx.lineCap = it.cap; ctx.lineJoin = it.join;
          if (dr != null && dr < 1) { ctx.setLineDash([it.len, it.len + 1]); ctx.lineDashOffset = it.len * (1 - dr); } else if (it.dash) ctx.setLineDash(it.dash);
          ctx.stroke(it.p);
          if ((dr != null && dr < 1) || it.dash) ctx.setLineDash([]);
        }
      }
      if (pt) ctx.restore();
    }
    ctx.restore();
  };
  XP.icon = (ctx, id, x, y, size, k, o) => { // popped icon with a flat drop shadow; k = pop scale (0 hides)
    if (!(k > 0.001)) return;
    o = o || {}; const s = size * k, sh = o.shadow == null ? 0.07 : o.shadow;
    if (sh) XP.draw(ctx, id, x + s * sh * 0.5, y + s * sh, s, Object.assign({}, o, { mono: 'rgba(3,4,12,0.35)' }));
    XP.draw(ctx, id, x, y, s, o);
  };

  // ---------------- vector helpers ----------------
  XP.rr = (ctx, x, y, w, h, r) => {
    ctx.beginPath(); if (!(w > 0 && h > 0)) return;
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  };
  XP.ellipse = (ctx, x, y, rx, ry, rot) => { ctx.beginPath(); ctx.ellipse(x, y, Math.max(0.01, rx), Math.max(0.01, ry), rot || 0, 0, TAU); };
  XP.glow = (ctx, x, y, r, hex, a) => {
    if (!(a > 0.002) || !(r > 1)) return;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, rgba(hex, a)); g.addColorStop(0.45, rgba(hex, a * 0.35)); g.addColorStop(1, rgba(hex, 0));
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  };
  XP.ripple = (ctx, x, y, r, k, hex, lw) => { if (k <= 0 || k >= 1) return; ctx.save(); ctx.globalAlpha *= 1 - k; ctx.strokeStyle = hex; ctx.lineWidth = (lw || 6) * (1 - 0.5 * k); ctx.beginPath(); ctx.arc(x, y, r * EZ.out(k), 0, TAU); ctx.stroke(); ctx.restore(); };
  XP.shadow = (ctx, x, y, w, h, r, a) => { ctx.fillStyle = 'rgba(3,4,12,' + (a == null ? 0.32 : a) + ')'; XP.rr(ctx, x, y, w, h, r); ctx.fill(); };
  // abstract text: one rounded bar per line (fractions of w); k reveals line by line from the left (wipe)
  XP.bars = (ctx, x, y, w, fr, o) => {
    o = o || {}; const lh = o.lh || 18, th = o.th || lh * 0.5; ctx.fillStyle = o.col || P.uiBar;
    for (let i = 0; i < fr.length; i++) { const k = o.k == null ? 1 : sat(o.k * (fr.length + 0.5) - i); if (k <= 0) continue; XP.rr(ctx, x, y + i * lh, Math.max(th, w * fr[i] * k), th, th / 2); ctx.fill(); }
  };
  // stroke a polyline up to k of its length (draw-on), optional dash
  XP.polyline = (ctx, pts, k, o) => {
    o = o || {}; if (k <= 0 || pts.length < 2) return;
    let total = 0; const seg = []; for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(l); total += l; }
    let left = total * sat(k);
    ctx.save(); ctx.strokeStyle = o.col || P.amber; ctx.lineWidth = o.lw || 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; if (o.dash) ctx.setLineDash(o.dash);
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    let end = pts[0];
    for (let i = 1; i < pts.length && left > 0; i++) { const u = Math.min(1, left / seg[i - 1]); end = [lerp(pts[i - 1][0], pts[i][0], u), lerp(pts[i - 1][1], pts[i][1], u)]; ctx.lineTo(end[0], end[1]); left -= seg[i - 1]; }
    ctx.stroke(); ctx.restore();
    return end;
  };
  // curved arrow (quadratic) drawn on with k; head pops at the end
  XP.arrow = (ctx, a, c, b, k, o) => {
    o = o || {}; if (k <= 0) return;
    const N = 28, pts = []; for (let i = 0; i <= N; i++) { const u = i / N, v = 1 - u; pts.push([v * v * a[0] + 2 * v * u * c[0] + u * u * b[0], v * v * a[1] + 2 * v * u * c[1] + u * u * b[1]]); }
    const col = o.col || P.amber, lw = o.lw || 10;
    const kk = sat(k), n = Math.max(1, Math.round(kk * N)), sub = pts.slice(0, n + 1);
    XP.polyline(ctx, sub, 1, { col, lw, dash: o.dash });
    const p1 = sub[sub.length - 1], p0 = sub[Math.max(0, sub.length - 3)], ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), hs = (o.head || lw * 3.2) * EZ.back(sat((kk - 0.6) / 0.4), 2.5);
    if (hs > 0.5) { ctx.save(); ctx.translate(p1[0], p1[1]); ctx.rotate(ang); ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(hs * 0.55, 0); ctx.lineTo(-hs * 0.6, -hs * 0.62); ctx.lineTo(-hs * 0.35, 0); ctx.lineTo(-hs * 0.6, hs * 0.62); ctx.closePath(); ctx.fill(); ctx.restore(); }
  };

  // a board card centred at (cx, cy): pops with k (scale), body(ctx, w, h) drawn clipped in card units. o: fill, rim, r, alpha, dash
  XP.panel = (ctx, cx, cy, w, h, k, body, o) => {
    if (!(k > 0.001)) return; o = o || {}; const r = o.r == null ? 34 : o.r;
    ctx.save(); ctx.translate(cx, cy); ctx.scale(k, k); if (o.alpha != null) ctx.globalAlpha *= o.alpha;
    XP.shadow(ctx, -w / 2 + 14, -h / 2 + 20, w, h, r, 0.35);
    ctx.fillStyle = o.fill || P.panel; XP.rr(ctx, -w / 2, -h / 2, w, h, r); ctx.fill();
    if (body) { ctx.save(); XP.rr(ctx, -w / 2, -h / 2, w, h, r); ctx.clip(); ctx.translate(-w / 2, -h / 2); body(ctx, w, h); ctx.restore(); }
    ctx.strokeStyle = o.rim || rgba(P.rim, 0.22); ctx.lineWidth = o.rimW || 4; if (o.dash) ctx.setLineDash(o.dash); XP.rr(ctx, -w / 2, -h / 2, w, h, r); ctx.stroke(); ctx.setLineDash([]);
    ctx.restore();
  };
  // thought bubble (cloud) centred at (x, y), size w x h, popping with k; o.tail = [x, y] where the trailing dots start (the thinker)
  XP.thought = (ctx, x, y, w, h, k, o) => {
    if (!(k > 0.001)) return; o = o || {}; const col = o.col || P.ivory;
    ctx.save(); ctx.fillStyle = col; ctx.globalAlpha *= o.alpha == null ? 1 : o.alpha;
    if (o.tail) for (let i = 0; i < 3; i++) { const u = (i + 1) / 4, kk = sat(k * 3 - i * 0.5); if (kk <= 0) continue; ctx.beginPath(); ctx.arc(lerp(o.tail[0], x - w * 0.25, u), lerp(o.tail[1], y + h * 0.42, u), (8 + i * 7) * (w / 400) * kk, 0, TAU); ctx.fill(); }
    ctx.translate(x, y); ctx.scale(EZ.back(k, 1.6), EZ.back(k, 1.6)); ctx.beginPath();
    const n = 9; for (let i = 0; i < n; i++) { const a = (i / n) * TAU, bx = Math.cos(a) * w * 0.4, by = Math.sin(a) * h * 0.36; ctx.moveTo(bx + w * 0.16, by); ctx.arc(bx, by, w * 0.16, 0, TAU); }
    ctx.ellipse(0, 0, w * 0.42, h * 0.38, 0, 0, TAU); ctx.fill();
    ctx.restore();
  };

  // ---------------- seven-segment digits (clock digits and counters; language agnostic) ----------------
  const SEGS = { a: [14, 8, 46, 8], b: [52, 14, 52, 44], c: [52, 56, 52, 86], d: [14, 92, 46, 92], e: [8, 56, 8, 86], f: [8, 14, 8, 44], g: [14, 50, 46, 50] };
  const DIGP = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgedc', 'abc', 'abcdefg', 'abcdfg'].map((s) => { const p = new Path2D(); for (const k of s) { const q = SEGS[k]; p.moveTo(q[0], q[1]); p.lineTo(q[2], q[3]); } return p; });
  const ALLSEG = DIGP[8];
  // digits(ctx, '12:05', x, yCentre, height, colour, {align 'l'|'c'|'r', ghost: css for unlit segments, weight}) -> width in px
  XP.digits = (ctx, str, x, y, h, col, o) => {
    o = o || {}; str = String(str); const s = h / 100, adv = 74, wC = (ch) => (ch === ':' || ch === '.' ? 30 : ch === ' ' ? 40 : adv);
    let W = -14; for (const ch of str) W += wC(ch);
    const x0 = o.align === 'c' ? x - (W * s) / 2 : o.align === 'r' ? x - W * s : x;
    ctx.save(); ctx.translate(x0, y - h / 2); ctx.scale(s, s); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = o.weight || 14;
    let px = 0;
    for (const ch of str) {
      ctx.save(); ctx.translate(ch === '1' ? px - 28 : px, 0); ctx.transform(1, 0, -0.06, 1, 6, 0);
      if (ch >= '0' && ch <= '9') { if (o.ghost) { ctx.strokeStyle = o.ghost; ctx.stroke(ALLSEG); } ctx.strokeStyle = col; ctx.stroke(DIGP[+ch]); }
      else if (ch === ':' || ch === '.') { ctx.fillStyle = col; ctx.beginPath(); if (ch === ':') { ctx.arc(14, 30, 7.5, 0, TAU); ctx.moveTo(21.5, 70); ctx.arc(14, 70, 7.5, 0, TAU); } else ctx.arc(14, 90, 7.5, 0, TAU); ctx.fill(); }
      ctx.restore(); px += wC(ch);
    }
    ctx.restore();
    return W * s;
  };

  // ---------------- stage: backdrop (screen space), camera, finish ----------------
  // o: {top, bottom, glow: [x, y, r, hex, a] (screen), dots: false | alpha, vignette: 0..1, tint: [hex, a]}
  XP.stage = (ctx, cam, o, fn) => {
    o = o || {};
    const g = ctx.createLinearGradient(0, 0, 0, DH); g.addColorStop(0, o.top || P.bg1); g.addColorStop(1, o.bottom || P.bg0);
    ctx.fillStyle = g; ctx.fillRect(-2, -2, DW + 4, DH + 4);
    if (o.glow) XP.glow(ctx, o.glow[0], o.glow[1], o.glow[2], o.glow[3], o.glow[4]);
    if (o.dots !== false) { // parallax dot grid (half the camera move), one path, one fill
      const z = 1 + ((cam.z || 1) - 1) * 0.45, cx = DW / 2 + ((cam.x == null ? DW / 2 : cam.x) - DW / 2) * 0.45, cy = DH / 2 + ((cam.y == null ? DH / 2 : cam.y) - DH / 2) * 0.45, st = 72;
      const x0 = Math.floor((cx - DW / 2 / z) / st), x1 = Math.ceil((cx + DW / 2 / z) / st), y0 = Math.floor((cy - DH / 2 / z) / st), y1 = Math.ceil((cy + DH / 2 / z) / st), d = 3.2 * z;
      ctx.beginPath();
      for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) { const sx = (i * st - cx) * z + DW / 2, sy = (j * st - cy) * z + DH / 2; ctx.rect(sx - d / 2, sy - d / 2, d, d); }
      ctx.fillStyle = rgba(P.dot, o.dots == null ? 0.55 : o.dots); ctx.fill();
    }
    ctx.save(); XP.camera(ctx, cam); fn(); ctx.restore();
    if (o.tint && o.tint[1] > 0.002) { ctx.fillStyle = rgba(o.tint[0], o.tint[1]); ctx.fillRect(0, 0, DW, DH); }
    XP.vignette(ctx, o.vignette == null ? 0.3 : o.vignette);
  };
  XP.vignette = (ctx, a) => {
    if (!(a > 0)) return;
    ctx.save(); ctx.translate(DW / 2, DH / 2); ctx.scale(1, 0.55);
    const g = ctx.createRadialGradient(0, 0, 520, 0, 0, 1500); g.addColorStop(0, 'rgba(3,4,12,0)'); g.addColorStop(0.55, 'rgba(3,4,12,' + (a * 0.32).toFixed(3) + ')'); g.addColorStop(1, 'rgba(3,4,12,' + a.toFixed(3) + ')');
    ctx.fillStyle = g; ctx.fillRect(-DW / 2, -DH / 2 / 0.55, DW, DH / 0.55); ctx.restore();
  };

  // ---------------- pictogram people ----------------
  // person(ctx, x, yFeet, height, o). o: face (+1 right / -1 left), turn (0 front .. 1 profile), look (XP.LOOKS entry or overrides),
  // pose {armN/armF: {s shoulder, e elbow}, legN/legF: {h hip, k knee, foot}, lean, bob, head} (radians; 0 = hanging straight down,
  // + = toward the facing side; knee + bends back), expr {eyes 'calm'|'wide'|'wild'|'shut', look [x, y] -1..1, lid -1 angry .. +1
  // worried, mouth 0..1, blood 0..1}, rot (whole body about o.pivot [x, y] in heights, default hips), holdN / holdF {draw(ctx, wrist,
  // angle, U, f), behind}. N = the near arm / leg (drawn in front), F = the far one (behind the torso, shaded).
  const PERSON = { shirt: '#8d919c', shirtShade: '#6d7180', pants: '#4c4d53', pantsShade: '#34353a', shoe: '#0a0a10', skin: '#0a0a10', hair: '#3a2a22', hairId: null, tee: null, band: null, jacket: false, sleeve: 'long', rim: '#bcd3ff', eye: '#f1ead8' };
  XP.LOOKS = {};
  const POSE0 = { armN: { s: 0.08, e: 0.12 }, armF: { s: -0.06, e: 0.12 }, legN: { h: 0.03, k: 0 }, legF: { h: -0.04, k: 0 }, lean: 0, bob: 0, head: 0 };
  const dirv = (a, f) => [Math.sin(a) * f, Math.cos(a)];
  XP.person = function (ctx, x, y, h, o) {
    o = o || {};
    const f = o.face == null ? 1 : o.face, turn = o.turn == null ? 0.55 : o.turn, L = Object.assign({}, PERSON, o.look || {}), ps = Object.assign({}, POSE0, o.pose || {});
    const U = h, hipY = -0.46 * U, shY = -0.705 * U, sw = 0.1 * U * (1 - 0.3 * turn);
    ctx.save();
    ctx.translate(x, y + (ps.bob || 0) * U);
    if (o.rot) { const pv = o.pivot || [0, -0.46]; ctx.translate(pv[0] * U * f, pv[1] * U); ctx.rotate(o.rot * f); ctx.translate(-pv[0] * U * f, -pv[1] * U); }
    if (o.alpha != null) ctx.globalAlpha *= o.alpha;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const hx = 0.036 * U * (1 - 0.35 * turn), hipN = [-f * hx, hipY], hipF = [f * hx, hipY];
    const shoN = [-f * sw * 0.9, shY], shoF = [f * sw * 0.7, shY];
    const upper = () => { ctx.translate(0, hipY); ctx.rotate((ps.lean || 0) * f); ctx.translate(0, -hipY); };
    ctx.save(); upper(); arm(ctx, shoF, ps.armF, U, f, L, true, o.holdF); ctx.restore();
    leg(ctx, hipF, ps.legF, U, f, L, true);
    leg(ctx, hipN, ps.legN, U, f, L, false);
    ctx.save(); upper();
    torso(ctx, U, f, turn, L, sw);
    head(ctx, U, f, turn, L, o, ps);
    arm(ctx, shoN, ps.armN, U, f, L, false, o.holdN);
    ctx.restore();
    ctx.restore();
  };
  XP.handAt = function (x, y, h, o) { // world position of the near / far wrist (for props, contacts) - same maths as person()
    o = o || {}; const f = o.face == null ? 1 : o.face, turn = o.turn == null ? 0.55 : o.turn, ps = Object.assign({}, POSE0, o.pose || {}), U = h;
    const sw = 0.1 * U * (1 - 0.3 * turn), hipY = -0.46 * U, shY = -0.705 * U, out = {};
    for (const [k, sx] of [['N', -f * sw * 0.9], ['F', f * sw * 0.7]]) {
      const a = ps['arm' + k] || {}, d1 = dirv(a.s || 0, f), d2 = dirv((a.s || 0) + (a.e || 0), f);
      let px = sx + d1[0] * 0.165 * U + d2[0] * 0.15 * U, py = shY + d1[1] * 0.165 * U + d2[1] * 0.15 * U;
      const la = (ps.lean || 0) * f, c = Math.cos(la), s = Math.sin(la), ry = py - hipY; const qx = px * c - ry * s, qy = px * s + ry * c + hipY;
      out[k] = [x + qx, y + (ps.bob || 0) * U + qy];
    }
    return out;
  };
  function arm(ctx, s, a, U, f, L, far, hold) {
    a = a || {}; const l1 = 0.165 * U, l2 = 0.15 * U, sa = a.s || 0, a2 = sa + (a.e || 0);
    const d1 = dirv(sa, f), e = [s[0] + d1[0] * l1, s[1] + d1[1] * l1], d2 = dirv(a2, f), w = [e[0] + d2[0] * l2, e[1] + d2[1] * l2];
    const sleeve = far ? L.shirtShade : L.shirt;
    ctx.lineWidth = 0.06 * U;
    if (L.sleeve === 'short') {
      const m = [s[0] + d1[0] * l1 * 0.55, s[1] + d1[1] * l1 * 0.55];
      ctx.strokeStyle = L.skin; ctx.beginPath(); ctx.moveTo(m[0], m[1]); ctx.lineTo(e[0], e[1]); ctx.lineTo(w[0], w[1]); ctx.stroke();
      ctx.strokeStyle = sleeve; ctx.beginPath(); ctx.moveTo(s[0], s[1]); ctx.lineTo(m[0], m[1]); ctx.stroke();
    } else { ctx.strokeStyle = sleeve; ctx.beginPath(); ctx.moveTo(s[0], s[1]); ctx.lineTo(e[0], e[1]); ctx.lineTo(w[0], w[1]); ctx.stroke(); }
    if (L.band) { ctx.lineCap = 'butt'; ctx.strokeStyle = far ? rgba(L.band, 0.7) : L.band; ctx.beginPath(); ctx.moveTo(s[0] + d1[0] * l1 * 0.36, s[1] + d1[1] * l1 * 0.36); ctx.lineTo(s[0] + d1[0] * l1 * 0.52, s[1] + d1[1] * l1 * 0.52); ctx.stroke(); ctx.lineCap = 'round'; }
    if (hold && hold.behind) hold.draw(ctx, w, a2, U, f);
    XP.draw(ctx, 'hand', w[0], w[1], 0, { scale: (0.088 * U) / 74, rot: -f * a2, flip: f < 0, colors: L.stains && a.blood ? { crease: '#7a1018' } : null });
    if (hold && !hold.behind) hold.draw(ctx, w, a2, U, f);
  }
  function leg(ctx, h0, a, U, f, L, far) {
    a = a || {}; const l1 = 0.215 * U, l2 = 0.21 * U, d1 = dirv(a.h || 0, f), k = [h0[0] + d1[0] * l1, h0[1] + d1[1] * l1], d2 = dirv((a.h || 0) - (a.k || 0), f), an = [k[0] + d2[0] * l2, k[1] + d2[1] * l2];
    ctx.lineWidth = 0.074 * U; ctx.strokeStyle = far ? L.pantsShade : L.pants;
    ctx.beginPath(); ctx.moveTo(h0[0], h0[1]); ctx.lineTo(k[0], k[1]); ctx.lineTo(an[0], an[1]); ctx.stroke();
    ctx.save(); ctx.translate(an[0], an[1]); ctx.rotate((a.foot || 0) * f);
    ctx.fillStyle = L.shoe; XP.rr(ctx, f > 0 ? -0.034 * U : -0.074 * U, -0.014 * U, 0.108 * U, 0.044 * U, 0.022 * U); ctx.fill();
    ctx.restore();
  }
  function torso(ctx, U, f, turn, L, sw) {
    const top = -0.74 * U, bot = -0.43 * U, hw = 0.08 * U * (1 - 0.22 * turn), r = 0.05 * U;
    const path = new Path2D();
    path.moveTo(-hw, bot); path.lineTo(-sw, top + r); path.quadraticCurveTo(-sw, top, -sw + r, top); path.lineTo(sw - r, top); path.quadraticCurveTo(sw, top, sw, top + r); path.lineTo(hw, bot); path.closePath();
    ctx.fillStyle = L.shirt; ctx.fill(path);
    ctx.save(); ctx.clip(path);
    ctx.fillStyle = 'rgba(0,0,0,0.16)'; if (f > 0) ctx.fillRect(-sw, top, sw * 0.55, bot - top); else ctx.fillRect(sw * 0.45, top, sw * 0.55, bot - top); // back side in shade
    if (L.jacket && L.tee) { const cx = f * 0.03 * U * turn, w = 0.024 * U; ctx.fillStyle = L.tee; ctx.beginPath(); ctx.moveTo(cx - w, top); ctx.lineTo(cx + w, top); ctx.lineTo(cx + w * 0.75, bot); ctx.lineTo(cx - w * 0.75, bot); ctx.closePath(); ctx.fill(); }
    if (L.tie) { const cx = f * 0.03 * U * turn; ctx.fillStyle = L.tie; ctx.beginPath(); ctx.moveTo(cx - 0.012 * U, top + 0.01 * U); ctx.lineTo(cx + 0.012 * U, top + 0.01 * U); ctx.lineTo(cx + 0.018 * U, top + 0.17 * U); ctx.lineTo(cx, top + 0.2 * U); ctx.lineTo(cx - 0.018 * U, top + 0.17 * U); ctx.closePath(); ctx.fill(); }
    if (L.stains) { ctx.fillStyle = rgba(P.blood, 0.85); XP.ellipse(ctx, f * 0.02 * U, top + 0.05 * U, 0.03 * U, 0.02 * U); ctx.fill(); XP.ellipse(ctx, f * 0.045 * U, top + 0.1 * U, 0.012 * U, 0.02 * U); ctx.fill(); XP.ellipse(ctx, -f * 0.03 * U, top + 0.2 * U, 0.016 * U, 0.01 * U); ctx.fill(); }
    ctx.fillStyle = 'rgba(0,0,0,0.2)'; ctx.fillRect(-sw, bot - 0.02 * U, 2 * sw, 0.02 * U);
    ctx.restore();
  }
  function head(ctx, U, f, turn, L, o, ps) {
    const ex = o.expr || {}, r = 0.112 * U;
    ctx.save(); ctx.translate(0.006 * U * f, -0.86 * U); if (ps.head) ctx.rotate(ps.head * f);
    ctx.fillStyle = L.skin; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
    ctx.save(); ctx.globalAlpha *= 0.24; ctx.strokeStyle = L.rim; ctx.lineWidth = 0.008 * U; ctx.beginPath(); if (f > 0) ctx.arc(0, 0, r * 0.93, 0.62 * PI, 1.38 * PI); else ctx.arc(0, 0, r * 0.93, -0.38 * PI, 0.38 * PI); ctx.stroke(); ctx.restore();
    if (L.hairId) XP.draw(ctx, L.hairId, 0, 0, 0, { scale: r / 40, anchor: [50, 50], flip: f < 0, colors: { hair: L.hair } });
    const kind = ex.eyes || 'calm', wide = kind === 'wide' ? 1.22 : kind === 'wild' ? 1.12 : 1, look = ex.look || [f * 0.4, 0];
    const ox = f * (0.012 + 0.04 * turn) * U, sp = 0.048 * U * (1 - 0.3 * turn), ey = -0.008 * U + (ex.dy || 0) * U, ew = 0.0235 * U * wide, eh = 0.035 * U * wide;
    for (const side of [-1, 1]) {
      const exx = ox + (side * sp) / 2, sc = side === -f ? 1 - 0.16 * turn : 1;
      if (kind === 'shut' || (ex.blink || 0) > 0.5) { ctx.strokeStyle = L.eye; ctx.lineWidth = 0.008 * U; ctx.beginPath(); ctx.moveTo(exx - ew * sc, ey + eh * 0.2); ctx.quadraticCurveTo(exx, ey + eh * 0.6, exx + ew * sc, ey + eh * 0.2); ctx.stroke(); continue; }
      ctx.fillStyle = L.eye; XP.ellipse(ctx, exx, ey, ew * sc, eh * sc); ctx.fill();
      if (kind === 'wild') { ctx.strokeStyle = 'rgba(205,40,48,0.75)'; ctx.lineWidth = 0.0045 * U; ctx.stroke(); }
      const pr = (kind === 'wide' ? 0.0075 : kind === 'wild' ? 0.0056 : 0.0098) * U;
      ctx.fillStyle = L.skin; ctx.beginPath(); ctx.arc(exx + look[0] * ew * 0.42 * sc, ey + look[1] * eh * 0.4 * sc, pr * sc, 0, TAU); ctx.fill();
      const lid = ex.lid || 0;
      if (lid) {
        const xi = exx - side * ew * 1.25 * sc, xo = exx + side * ew * 1.25 * sc, base = ey - eh * 0.62 * sc;
        const yi = base + (lid < 0 ? -lid * eh * 0.85 : 0) * sc, yo = base + (lid > 0 ? lid * eh * 0.85 : 0) * sc;
        ctx.fillStyle = L.skin; ctx.beginPath(); ctx.moveTo(xi, ey - eh * 1.5); ctx.lineTo(xo, ey - eh * 1.5); ctx.lineTo(xo, yo); ctx.lineTo(xi, yi); ctx.closePath(); ctx.fill();
      }
    }
    const m = ex.mouth || 0, mx = ox * 1.1, my = 0.052 * U;
    if (m > 0.02) {
      const mw = 0.028 * U * (1 + 0.35 * m), mh = 0.006 * U + 0.034 * U * m;
      ctx.fillStyle = '#3a0d12'; XP.ellipse(ctx, mx, my, mw, mh); ctx.fill();
      ctx.save(); ctx.clip(); ctx.fillStyle = L.eye; ctx.fillRect(mx - mw, my - mh, 2 * mw, mh * 0.5); ctx.restore();
    }
    if (ex.blood) {
      const b = ex.blood; ctx.fillStyle = P.blood; ctx.strokeStyle = P.blood; ctx.lineWidth = 0.009 * U; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(mx - 0.012 * U, my + 0.012 * U); ctx.lineTo(mx - 0.014 * U, my + (0.03 + 0.04 * b) * U); ctx.moveTo(mx + 0.016 * U, my + 0.01 * U); ctx.lineTo(mx + 0.017 * U, my + (0.02 + 0.025 * b) * U); ctx.stroke();
      XP.ellipse(ctx, mx, my + 0.012 * U, 0.024 * U, 0.008 * U); ctx.fill();
    }
    ctx.restore();
  }
  // walk cycle for pictograms (phase 0..1 per stride pair; amp 0..1)
  XP.walkPose = (ph, a, extra) => {
    a = a == null ? 1 : a; const s = Math.sin(ph * TAU), c = Math.cos(ph * TAU);
    return Object.assign({ legN: { h: 0.42 * s * a, k: (0.1 + 0.55 * Math.max(0, c)) * a }, legF: { h: -0.42 * s * a, k: (0.1 + 0.55 * Math.max(0, -c)) * a },
      armN: { s: -0.36 * s * a, e: 0.3 }, armF: { s: 0.36 * s * a, e: 0.3 }, lean: 0.05 * a, bob: 0.014 * a * (Math.abs(s) - 0.5), head: 0 }, extra || {});
  };
  // a small held prop drawn at a wrist: phone (screen glow optional) or a boxed item
  XP.holdPhone = (o) => ({ draw: (ctx, w, ang, U, f) => { o = o || {}; ctx.save(); ctx.translate(w[0] + f * 0.012 * U, w[1] - 0.02 * U); ctx.rotate(o.rot == null ? -f * 0.15 : o.rot); const pw = 0.06 * U, ph = 0.11 * U; ctx.fillStyle = '#0f1117'; XP.rr(ctx, -pw / 2, -ph / 2, pw, ph, pw * 0.18); ctx.fill(); ctx.fillStyle = rgba(P.cyan, 0.35 + 0.4 * (o.glow == null ? 1 : o.glow)); XP.rr(ctx, -pw / 2 + pw * 0.1, -ph / 2 + pw * 0.1, pw * 0.8, ph - pw * 0.2, pw * 0.12); ctx.fill(); ctx.restore(); } });
  XP.holdItem = (id, size, o) => ({ behind: !!(o && o.behind), draw: (ctx, w, ang, U, f) => XP.draw(ctx, id, w[0] + f * 0.02 * U, w[1] + 0.03 * U, size * U, { rot: (o && o.rot) || 0, flip: f < 0 }) });

  // ---------------- phone held in a right hand ----------------
  // phone(ctx, cx, cy, height, o): o.content(ctx, w, h) draws the screen (384 x 824 phone units), o.hand, o.thumb {rot, s, dx, dy},
  // o.glow 0..1 (screen light spill), o.handColors. Returns the world rect of the screen.
  XP.PHONE = { w: 420, h: 860, sx: 18, sy: 18, sw: 384, sh: 824 };
  XP.phone = (ctx, cx, cy, h, o) => {
    o = o || {}; const s = h / 860;
    if (o.glow) XP.glow(ctx, cx, cy, h * 0.95, P.cold, 0.16 * o.glow);
    ctx.save(); ctx.translate(cx, cy); ctx.scale(s, s); ctx.translate(-210, -430);
    if (o.hand) XP.draw(ctx, 'hand-phone-back', -90, -40, 0, { scale: 1, colors: o.handColors });
    ctx.fillStyle = 'rgba(2,3,10,0.4)'; XP.rr(ctx, 18, 26, 420, 860, 58); ctx.fill();
    ctx.fillStyle = '#0f1117'; XP.rr(ctx, 0, 0, 420, 860, 58); ctx.fill();
    ctx.strokeStyle = '#3b4157'; ctx.lineWidth = 4; XP.rr(ctx, 2, 2, 416, 856, 56); ctx.stroke();
    ctx.save(); XP.rr(ctx, 18, 18, 384, 824, 42); ctx.clip(); ctx.fillStyle = P.ui1; ctx.fillRect(18, 18, 384, 824);
    if (o.content) { ctx.translate(18, 18); o.content(ctx, 384, 824); }
    ctx.restore();
    ctx.fillStyle = '#05060a'; XP.rr(ctx, 172, 30, 76, 22, 11); ctx.fill();
    const gl = ctx.createLinearGradient(0, 0, 420, 860); gl.addColorStop(0, 'rgba(255,255,255,0.06)'); gl.addColorStop(0.4, 'rgba(255,255,255,0)'); ctx.fillStyle = gl; XP.rr(ctx, 18, 18, 384, 824, 42); ctx.fill();
    if (o.hand) { XP.draw(ctx, 'hand-phone-front', -90, -40, 0, { scale: 1, colors: o.handColors }); XP.draw(ctx, 'hand-phone-thumb', -90, -40, 0, { scale: 1, colors: o.handColors, parts: { thumb: o.thumb || {} } }); }
    ctx.restore();
    return { x: cx - 210 * s + 18 * s, y: cy - 430 * s + 18 * s, w: 384 * s, h: 824 * s, s };
  };

  // ---------------- feed (inside the phone screen, 384 units wide) ----------------
  XP.FEED = { top: 64, gap: 14, pad: 14 };
  XP.feedLayout = (items) => { const off = []; let y = 0; for (const it of items) { off.push(y); y += it.h + XP.FEED.gap; } return off; };
  XP.feedCentre = (items, i, sh) => { const off = XP.feedLayout(items); return XP.FEED.top + off[i] + items[i].h / 2 - (XP.FEED.top + (sh || 824)) / 2; }; // scroll that centres card i
  XP.feed = (ctx, w, h, items, scroll, t, o) => {
    o = o || {}; const F = XP.FEED, off = XP.feedLayout(items);
    ctx.fillStyle = P.ui1; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < items.length; i++) { const y = F.top + off[i] - scroll, it = items[i]; if (y + it.h < 0 || y > h) continue; XP.feedCard(ctx, F.pad, y, w - 2 * F.pad, it.h, it, t, i); }
    ctx.fillStyle = P.ui1; ctx.fillRect(0, 0, w, 52);
    XP.draw(ctx, 'signal', w - 112, 27, 22, { colors: { accent: P.uiBarHi } }); XP.draw(ctx, 'battery-h', w - 66, 27, 34, { colors: { accent: P.uiBarHi, level: P.uiBarHi }, parts: { level: { sx: 0.7 } } });
    ctx.fillStyle = P.uiBar; XP.rr(ctx, 24, 20, 58, 14, 7); ctx.fill();
    if (o.scrollbar !== false) { const tot = off[off.length - 1] + items[items.length - 1].h, k = sat(scroll / Math.max(1, tot - h)); ctx.fillStyle = rgba(P.uiBarHi, 0.35); XP.rr(ctx, w - 7, 60 + k * (h - 160), 4, 90, 2); ctx.fill(); }
  };
  // one card: it = {type 'post'|'video'|'report'|'advisory'|'live', h, scene(ctx, w, h, t, it), seed, alpha, ring, bite, progress(t), playing(t), viewers(t)}
  XP.feedCard = (ctx, x, y, w, h, it, t, i) => {
    ctx.save(); if (it.alpha != null) ctx.globalAlpha *= it.alpha;
    const rnd = XP.rng((it.seed || i || 1) + 11);
    ctx.fillStyle = it.type === 'advisory' ? '#1c2647' : P.ui2; XP.rr(ctx, x, y, w, h, 16); ctx.fill();
    if (it.type === 'report') {
      const th = h - 20; ctx.save(); XP.rr(ctx, x + 10, y + 10, th * 1.25, th, 10); ctx.clip(); ctx.translate(x + 10, y + 10); if (it.scene) it.scene(ctx, th * 1.25, th, t, it); ctx.restore();
      const bx = x + 22 + th * 1.25;
      XP.draw(ctx, it.bite ? 'bite' : 'warning', bx + 18, y + 30, 34);
      XP.bars(ctx, bx + 44, y + 22, w - (bx - x) - 56, [0.9, 0.55], { lh: 18, th: 10, col: P.uiBarHi });
      XP.bars(ctx, bx, y + 60, w - (bx - x) - 14, [1, 0.8, 0.45].slice(0, h > 120 ? 3 : 2), { lh: 18, th: 9 });
      if (it.pin > 0) XP.icon(ctx, 'pin', x + w - 26, y + 34, 40, it.pin, { anchor: [50, 60], colors: { accent: P.amber, inner: P.ink } }); // location tag
    } else {
      if (it.type === 'advisory') {
        ctx.fillStyle = P.authority; ctx.save(); XP.rr(ctx, x, y, w, h, 16); ctx.clip(); ctx.fillRect(x, y, w, 64); ctx.restore();
        XP.draw(ctx, 'shield', x + 34, y + 32, 44); XP.bars(ctx, x + 66, y + 18, w - 150, [0.8, 0.5], { lh: 16, th: 9, col: 'rgba(241,234,216,0.8)' });
        const ph = Math.sin(t * TAU * 1.5) > 0; XP.draw(ctx, 'siren', x + w - 32, y + 32, 40, { colors: { glow: ph ? P.red : P.blue, rays: ph ? P.red : P.blue } });
      } else {
        ctx.fillStyle = P.ink; ctx.beginPath(); ctx.arc(x + 28, y + 28, 15, 0, TAU); ctx.fill();
        ctx.fillStyle = P.ivory; XP.ellipse(ctx, x + 25, y + 26, 2.6, 3.8); ctx.fill(); XP.ellipse(ctx, x + 32, y + 26, 2.6, 3.8); ctx.fill();
        XP.bars(ctx, x + 52, y + 16, w - 90, [0.5 + rnd() * 0.3, 0.3 + rnd() * 0.2], { lh: 15, th: 8, col: P.uiBarHi });
      }
      const mt = it.type === 'advisory' ? 74 : 54, mx = x + 10, my = y + mt, mw = w - 20, mh = h - mt - 40;
      ctx.save(); XP.rr(ctx, mx, my, mw, mh, 10); ctx.clip(); ctx.translate(mx, my); if (it.scene) it.scene(ctx, mw, mh, t, it); else { ctx.fillStyle = P.ui3; ctx.fillRect(0, 0, mw, mh); } ctx.restore();
      XP.cardOverlay(ctx, mx, my, mw, mh, it, t, 1);
      XP.draw(ctx, 'heart', x + 26, y + h - 20, 22, { colors: { accent: P.uiBar } }); XP.draw(ctx, 'bubble', x + 60, y + h - 20, 22, { colors: { accent: P.uiBar } }); XP.draw(ctx, 'share', x + 94, y + h - 20, 22, { colors: { accent: P.uiBar } });
      XP.bars(ctx, x + w - 92, y + h - 25, 70, [1], { th: 9, col: P.uiBar });
    }
    if (it.ring) { ctx.strokeStyle = it.ring; ctx.lineWidth = 5; XP.rr(ctx, x + 1.5, y + 1.5, w - 3, h - 3, 15); ctx.stroke(); }
    ctx.restore();
  };
  // video / live overlays on a media rect (feed card or a popped-out panel); s = UI scale
  XP.cardOverlay = (ctx, mx, my, mw, mh, it, t, s) => {
    if (it.type === 'video') {
      const pl = it.playing ? it.playing(t) : 0;
      if (pl < 1) XP.draw(ctx, 'play', mx + mw / 2, my + mh / 2, 70 * s, { alpha: 1 - pl });
      if (it.paused && it.paused(t) > 0) XP.icon(ctx, 'pause', mx + mw / 2, my + mh / 2, 90 * s, it.paused(t), { alpha: it.pausedAlpha ? it.pausedAlpha(t) : 1 });
      const pr = it.progress ? sat(it.progress(t)) : 0;
      ctx.fillStyle = 'rgba(241,234,216,0.28)'; ctx.fillRect(mx, my + mh - 6 * s, mw, 6 * s); ctx.fillStyle = P.red; ctx.fillRect(mx, my + mh - 6 * s, mw * pr, 6 * s);
      ctx.beginPath(); ctx.arc(mx + mw * pr, my + mh - 3 * s, 7 * s, 0, TAU); ctx.fill();
    } else if (it.type === 'live') {
      const pulse = 0.5 + 0.5 * Math.sin(t * TAU * 1.2), bx = mx + 14 * s, by = my + 14 * s;
      ctx.fillStyle = P.red; XP.rr(ctx, bx, by, 66 * s, 30 * s, 15 * s); ctx.fill();
      XP.glow(ctx, bx + 18 * s, by + 15 * s, 30 * s, P.red, 0.5 * pulse);
      ctx.fillStyle = P.ivory; ctx.beginPath(); ctx.arc(bx + 18 * s, by + 15 * s, 6.5 * s, 0, TAU); ctx.fill();
      ctx.strokeStyle = P.ivory; ctx.lineWidth = 3 * s; ctx.lineCap = 'round';
      for (const r of [11, 17]) { ctx.globalAlpha = 0.5 + 0.5 * pulse; ctx.beginPath(); ctx.arc(bx + 18 * s, by + 15 * s, r * s, -0.6, 0.6); ctx.stroke(); }
      ctx.globalAlpha = 1;
      ctx.fillStyle = P.ivory; XP.rr(ctx, bx + 42 * s, by + 10 * s, 16 * s, 10 * s, 5 * s); ctx.fill();
      const v = it.viewers ? it.viewers(t) : 0, vx = mx + mw - 14 * s;
      ctx.fillStyle = 'rgba(10,10,16,0.6)'; XP.rr(ctx, vx - 120 * s, by, 120 * s, 30 * s, 15 * s); ctx.fill();
      XP.draw(ctx, 'eye', vx - 100 * s, by + 15 * s, 28 * s);
      XP.digits(ctx, String(v), vx - 12 * s, by + 15 * s, 17 * s, P.ivory, { align: 'r', weight: 16 });
    }
  };
  // standalone report card (pile / pop-out), top-left x, y
  XP.reportCard = (ctx, x, y, w, h, it, t, o) => {
    o = o || {};
    XP.shadow(ctx, x + 8, y + 12, w, h, 18, 0.35);
    ctx.fillStyle = o.bg || P.card; XP.rr(ctx, x, y, w, h, 18); ctx.fill();
    const th = h - 28, tw = th * 1.2;
    ctx.save(); XP.rr(ctx, x + 14, y + 14, tw, th, 12); ctx.clip(); ctx.translate(x + 14, y + 14); if (it.scene) it.scene(ctx, tw, th, t, it); ctx.restore();
    const bx = x + 30 + tw, bw = w - (bx - x) - 18;
    XP.draw(ctx, 'warning', bx + 24, y + 38, 46);
    XP.bars(ctx, bx + 58, y + 26, bw - 58, [0.95, 0.6], { lh: 22, th: 12, col: P.barHi });
    XP.bars(ctx, bx, y + 84, bw, [1, 0.85, 0.5], { lh: 22, th: 11, col: P.bar });
    if (o.ring) { ctx.strokeStyle = o.ring; ctx.lineWidth = o.ringW || 6; XP.rr(ctx, x, y, w, h, 18); ctx.stroke(); }
  };

  // ---------------- map with pins and a route ----------------
  // o: seed, roads {cols: [u], rows: [v]} (road centre lines as fractions; seeded when absent), route {pts: [[u, v]], k, col}
  XP.map = (ctx, x, y, w, h, o) => {
    o = o || {}; const rnd = XP.rng(o.seed || 7), rw = Math.min(w, h) * 0.05;
    const seeded = () => { const a = []; let u = 0.1 + rnd() * 0.1; while (u < 0.94) { a.push(u); u += 0.17 + rnd() * 0.12; } return a; };
    const cf = (o.roads && o.roads.cols) || seeded(), rf = (o.roads && o.roads.rows) || seeded();
    XP.shadow(ctx, x + 10, y + 14, w, h, 24, 0.35);
    ctx.save(); XP.rr(ctx, x, y, w, h, 24); ctx.clip();
    ctx.fillStyle = P.road; ctx.fillRect(x, y, w, h);
    const cols = [x - rw].concat(cf.map((u) => x + u * w), [x + w + rw]), rows = [y - rw].concat(rf.map((v) => y + v * h), [y + h + rw]);
    for (let i = 0; i + 1 < cols.length; i++) for (let j = 0; j + 1 < rows.length; j++) {
      const r = rnd(); ctx.fillStyle = r < 0.12 ? P.park : P.block; XP.rr(ctx, cols[i] + rw / 2, rows[j] + rw / 2, cols[i + 1] - cols[i] - rw, rows[j + 1] - rows[j] - rw, rw * 0.6); ctx.fill();
      if (r > 0.5) { ctx.fillStyle = rgba(P.land, 0.9); XP.rr(ctx, cols[i] + rw, rows[j] + rw, (cols[i + 1] - cols[i]) * 0.4, (rows[j + 1] - rows[j]) * 0.35, 4); ctx.fill(); }
    }
    ctx.restore();
    ctx.strokeStyle = rgba(P.rim, 0.25); ctx.lineWidth = 3; XP.rr(ctx, x, y, w, h, 24); ctx.stroke();
    const at = (u, v) => [x + u * w, y + v * h];
    if (o.route && o.route.k > 0) XP.polyline(ctx, o.route.pts.map((p) => at(p[0], p[1])), o.route.k, { col: o.route.col || P.amber, lw: rw * 0.7, dash: [rw * 1.1, rw * 0.9] });
    return { at, grid: { cols, rows } };
  };
  XP.mapPin = (ctx, x, y, size, k, o) => { // x, y = the pin tip; k = 0..1 drop progress
    if (k <= 0) return; o = o || {};
    const dy = -(1 - EZ.out(sat(k * 1.6))) * size * 1.4, sq = 1 + 0.25 * Math.sin(sat((k - 0.55) / 0.45) * PI) * (k < 1 ? 1 : 0);
    ctx.fillStyle = 'rgba(3,4,12,0.35)'; XP.ellipse(ctx, x, y, size * 0.22 * sat(k * 2), size * 0.08 * sat(k * 2)); ctx.fill();
    XP.draw(ctx, 'pin', x, y + dy, size, { anchor: [50, 96], sx: sq, sy: 1 / sq, colors: { accent: o.col || P.red } });
    const ic = [x, y + dy - size * 0.58];
    if (o.icon) XP.draw(ctx, o.icon, ic[0], ic[1], size * 0.36, { colors: o.iconColors || { accent: P.ink, steam: P.ink, saucer: P.ink } });
    if (o.draw) o.draw(ctx, ic[0], ic[1], size * 0.36);
  };

  // ---------------- building cross-section (facade + floors + one balcony) ----------------
  // x = facade left, y = ground; returns geometry {top, floorY(i) (floor surface of storey i, 0 = ground), balcony {x0, x1, y, railTop}}
  XP.building = (ctx, x, y, w, floors, fh, o) => {
    o = o || {}; const b = o.balcony == null ? floors - 2 : o.balcony, bw = o.bw || fh * 1.1, top = y - floors * fh;
    ctx.fillStyle = o.wall || '#6d7598'; ctx.fillRect(x, top, w, floors * fh);
    ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.fillRect(x, top, w * 0.12, floors * fh);
    for (let i = 0; i < floors; i++) {
      const fy = y - i * fh;
      ctx.fillStyle = o.slab || '#4c5272'; ctx.fillRect(x, fy - 10, w, 10);
      ctx.fillStyle = i === 0 ? (o.lobby || '#3a4373') : (o.glass || '#4b5a8f'); ctx.fillRect(x + w * 0.06, fy - fh + 22, w * 0.88, fh - 44);
      ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(x + w * 0.06, fy - fh + 22, w * 0.88, (fh - 44) * 0.3);
      ctx.fillStyle = o.mullion || '#5d6588'; for (let m = 1; m < 5; m++) ctx.fillRect(x + w * (0.06 + 0.176 * m) - 4, fy - fh + 22, 8, fh - 44);
    }
    ctx.fillStyle = o.slab || '#4c5272'; ctx.fillRect(x - 10, top - 16, w + 20, 18);
    const by = y - b * fh, bal = { x0: x + w, x1: x + w + bw, y: by - 10, railTop: by - 10 - fh * 0.42 };
    ctx.fillStyle = o.slab || '#4c5272'; ctx.fillRect(x + w, by - 12, bw, 14);
    ctx.strokeStyle = o.rail || '#aeb6c8'; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(x + w, bal.railTop); ctx.lineTo(x + w + bw, bal.railTop); ctx.stroke();
    ctx.lineWidth = 3; ctx.beginPath(); for (let u = 0; u <= bw + 1; u += bw / 7) { ctx.moveTo(x + w + u, bal.railTop); ctx.lineTo(x + w + u, by - 12); } ctx.stroke();
    return { top, floorY: (i) => y - i * fh - 10, balcony: bal };
  };

  // ---------------- store pieces: shopping cart (side view) and a sparse shelf ----------------
  // cart(ctx, x (basket centre), y (floor), w, o): o.face (push direction), o.items [{id, u, v, s, rot, k}] (u, v in basket widths
  // from the basket bottom centre), o.k fill progress handled by the caller per item
  XP.cart = (ctx, x, y, w, o) => {
    o = o || {}; const f = o.face == null ? 1 : o.face, X = (u) => x + u * w * f, wob = o.wob || 0;
    ctx.save(); ctx.translate(x, y); ctx.rotate(wob * f); ctx.translate(-x, -y);
    const bt = y - 0.78 * w, bb = y - 0.3 * w;
    for (const it of o.items || []) if (it.k > 0) XP.icon(ctx, it.id, X(it.u), bb - it.v * w, it.s * w, it.k, { rot: (it.rot || 0) * f, shadow: 0, colors: it.colors });
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = rgba(o.col || P.steel, 0.55); ctx.lineWidth = w * 0.012; ctx.beginPath();
    for (let i = 1; i < 9; i++) { const u = -0.5 + i / 9, ub = -0.38 + (i / 9) * 0.8; ctx.moveTo(X(u), bt); ctx.lineTo(X(ub), bb); }
    ctx.moveTo(X(-0.47), bt + (bb - bt) * 0.5); ctx.lineTo(X(0.46), bt + (bb - bt) * 0.5); ctx.stroke();
    ctx.strokeStyle = o.col || P.steel; ctx.lineWidth = w * 0.026; ctx.beginPath();
    ctx.moveTo(X(-0.66), y - 0.95 * w); ctx.lineTo(X(-0.5), bt); ctx.lineTo(X(0.5), bt); ctx.lineTo(X(0.42), bb); ctx.lineTo(X(-0.38), bb); ctx.lineTo(X(-0.5), bt);
    ctx.moveTo(X(-0.38), bb); ctx.lineTo(X(-0.34), y - 0.12 * w); ctx.lineTo(X(0.36), y - 0.12 * w); ctx.lineTo(X(0.42), bb); ctx.stroke();
    ctx.strokeStyle = o.grip || P.red; ctx.lineWidth = w * 0.04; ctx.beginPath(); ctx.moveTo(X(-0.7), y - 0.99 * w); ctx.lineTo(X(-0.62), y - 0.91 * w); ctx.stroke();
    ctx.fillStyle = P.ink; for (const u of [-0.3, 0.3]) { ctx.beginPath(); ctx.arc(X(u), y - 0.065 * w, 0.065 * w, 0, TAU); ctx.fill(); }
    ctx.restore();
    return { handle: [X(-0.68), y - 0.97 * w], top: bt, bottom: bb };
  };
  XP.cartHeap = (seed, n, o) => { // a seeded mound of groceries for a cart: [{id, u, v, s, rot}]
    o = o || {}; const r = XP.rng(seed), ids = o.ids || ['can', 'bread', 'box', 'water', 'can', 'battery', 'box', 'water', 'bread'], out = [];
    for (let i = 0; i < n; i++) { const row = Math.floor(i / 4), inRow = i % 4, span = 0.8 - row * 0.16; out.push({ id: ids[Math.floor(r() * ids.length)], u: -span / 2 + (inRow + 0.5) * (span / 4) + (r() - 0.5) * 0.05, v: 0.12 + row * 0.17 + r() * 0.04, s: 0.24 + r() * 0.06, rot: (r() - 0.5) * 0.6 }); }
    return out;
  };
  XP.shelf = (ctx, x, y, w, h, o) => { // back wall shelving (top-left x, y), seeded products with gaps (o.empty 0..1)
    o = o || {}; const r = XP.rng(o.seed || 3), rows = o.rows || 4, rh = h / rows, cols = ['#c8553d', '#4f6fa8', '#d9a64a', '#5f9f7f', '#e9dfc9', '#7a4f86', '#8cc4f0'];
    ctx.fillStyle = o.back || '#2a3156'; ctx.fillRect(x, y, w, h);
    for (let j = 0; j < rows; j++) {
      const by = y + (j + 1) * rh; let px = x + 10;
      while (px < x + w - 20) {
        const pw = 22 + r() * 34, ph = rh * (0.35 + r() * 0.4);
        if (r() > (o.empty == null ? 0.45 : o.empty)) { ctx.fillStyle = cols[Math.floor(r() * cols.length)]; ctx.globalAlpha = 0.85; XP.rr(ctx, px, by - 10 - ph, pw, ph, 4); ctx.fill(); ctx.globalAlpha = 1; }
        px += pw + 6 + r() * 10;
      }
      ctx.fillStyle = o.board || '#59628f'; ctx.fillRect(x, by - 10, w, 10);
    }
    ctx.fillStyle = o.board || '#59628f'; ctx.fillRect(x - 8, y, 12, h); ctx.fillRect(x + w - 4, y, 12, h);
  };

  // ---------------- painter registry (explainer\SNN.js files register their cuts by cut id) ----------------
  XP.PLAN = (G.CANVAS_PLAYER && G.CANVAS_PLAYER.plan) || 'plan.json'; // player.config.js
  XP.PAINTER_DIR = 'explainer/';
  XP.PAINTER_FILES = []; // scenes that have an explainer\SNN.js painter file (only these are fetched: no 404s); timeline.js fills it from the server manifest
  XP.PREVIEW_SCENES = []; // painter scenes with no scene file yet: explainer-only preview modules (lens cuts = placeholder boards); a later scenesSNN.js replaces them
  const REG = (XP.registry = {}), PLOADS = {};
  let PLANP = null;
  const plan = () => (PLANP = PLANP || K.loadJSON(XP.PLAN));
  XP.painters = (sceneId, spec) => {
    spec.T = spec.T || {}; spec.cuts = spec.cuts || {};
    for (const k in spec.beats || {}) if (spec.T[k] == null) spec.T[k] = spec.beats[k][3];
    REG[sceneId] = spec;
    G.RFX_SHOT_REFS = G.RFX_SHOT_REFS || {};
    for (const id in spec.refs || {}) if (!G.RFX_SHOT_REFS[id]) G.RFX_SHOT_REFS[id] = 'explainer · ' + spec.refs[id];
    return spec;
  };
  XP.painterFor = (sceneId, cutId) => (REG[sceneId] && REG[sceneId].cuts[cutId]) || null;
  XP.loadPainters = (sceneId) => PLOADS[sceneId] || (PLOADS[sceneId] = new Promise((res) => {
    if (REG[sceneId] || XP.PAINTER_FILES.indexOf(sceneId) < 0 || typeof document === 'undefined') return res(!!REG[sceneId]);
    const s = document.createElement('script'); s.src = XP.PAINTER_DIR + sceneId + '.js';
    s.onload = () => res(!!REG[sceneId]); s.onerror = () => { console.warn('[explainer] painter file missing: ' + s.src); res(false); };
    document.head.appendChild(s);
  }));
  const normWord = (w) => String(w).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
  XP.resolveBeats = async (sceneId) => { // T.name = start of the cue word inside its cut, in scene seconds (scene start from the plan)
    const spec = REG[sceneId]; if (!spec || spec.resolved) return; spec.resolved = true;
    try {
      const p = await plan(), sc = (p.scenes || []).find((s) => s.id === sceneId), cuts = (p.cuts || []).filter((c) => c.scene_id === sceneId);
      const S0 = sc ? +sc.start_s : cuts.length ? Math.min(...cuts.map((c) => +c.start_s)) : 0, words = {};
      for (const c of cuts) words[c.id.slice(sceneId.length + 1)] = ((c.narration && c.narration.word_cues) || []).map((w) => ({ k: normWord(w.word), s: +w.start - S0 }));
      for (const k in spec.beats || {}) {
        const [cut, word, n] = spec.beats[k], hit = (words[cut] || []).filter((w) => w.k === word)[n || 0];
        if (hit) spec.T[k] = hit.s; else console.warn('[explainer] ' + sceneId + ' cue word missing: ' + cut + ' ' + word + ' (fallback ' + spec.beats[k][3] + ' s)');
      }
    } catch (e) { console.warn('[explainer] ' + sceneId + ' plan words unavailable, fallback beats: ' + e.message); }
    if (spec.ready) await spec.ready(spec.T); // may be async (e.g. load another scene's painters for a shared board)
  };
  // neutral board for an explainer cut that has no painter yet
  XP.placeholder = (ctx, X) => {
    XP.stage(ctx, { x: DW / 2, y: DH / 2, z: 1 }, {}, () => {
      const k = 0.5 + 0.5 * Math.sin(X.t * 2.4);
      ctx.strokeStyle = rgba(P.ivory, 0.35); ctx.lineWidth = 5; ctx.setLineDash([24, 18]); XP.rr(ctx, 560, 240, 1400, 600, 40); ctx.stroke(); ctx.setLineDash([]);
      XP.draw(ctx, 'question', DW / 2, DH / 2, 160 + 14 * k, { alpha: 0.5 });
      XP.bars(ctx, DW / 2 - 220, 720, 440, [1, 0.6], { lh: 30, th: 14, col: rgba(P.ivory, 0.25) });
    });
  };

  // ---------------- scene module: explainer cuts inside an otherwise lens scene ----------------
  // def = the RFX_KIT.makeScene def; shots with mode 'explainer' are painted by shot.draw or the registry. Lens shots: the kit.
  // ---------------- day chip: top-left pill, sun / moon + the day digit (no letters); pops in, holds, folds back ----------------
  XP.DAY_CHIPS = Object.assign({}, (G.CANVAS_PLAYER && G.CANVAS_PLAYER.dayChips) || {}); // {cutId: [day digit, 'sun' | 'moon']} from player.config.js
  XP.dayChip = (ctx, tl, day, o) => {
    o = o || {}; const dur = o.dur || 2.5; if (!(tl >= 0 && tl <= dur)) return false;
    const kIcon = XP.pop(tl, 0, 0.42, 2.2) * (1 - EZ.in(sat((tl - dur + 0.32) / 0.32))), kPill = EZ.out5(sat((tl - 0.12) / 0.45)) * (1 - EZ.inOut(sat((tl - dur + 0.6) / 0.35)));
    const kDig = EZ.out(sat((tl - 0.3) / 0.35)) * (1 - sat((tl - dur + 0.7) / 0.2)), s = E.H / DH, X0 = 360, Y0 = 118, R = 54, W = 250;
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
    ctx.translate((E.W - DW * s) / 2, 0); ctx.scale(s, s);
    if (kPill > 0.002) {
      const w = (2 * R + 18) + (W - 2 * R - 18) * kPill;
      XP.shadow(ctx, X0 - R - 9 + 8, Y0 - R - 9 + 12, w, 2 * R + 18, R + 9, 0.35 * kPill);
      ctx.fillStyle = rgba(P.panel, 0.9 * Math.min(1, kPill * 3)); XP.rr(ctx, X0 - R - 9, Y0 - R - 9, w, 2 * R + 18, R + 9); ctx.fill();
      ctx.strokeStyle = rgba(P.line, Math.min(1, kPill * 3)); ctx.lineWidth = 3; XP.rr(ctx, X0 - R - 9, Y0 - R - 9, w, 2 * R + 18, R + 9); ctx.stroke();
      if (kDig > 0.002) { ctx.save(); ctx.beginPath(); ctx.rect(X0 + R, Y0 - R, w - 2 * R - 9, 2 * R); ctx.clip(); ctx.globalAlpha *= kDig;
        XP.digits(ctx, String(day), X0 + R + 30, Y0 + 24 * (1 - kDig), 70, P.ivory, { weight: 15, ghost: 'rgba(241,234,216,0.07)' }); ctx.restore(); }
    }
    if (kIcon > 0.002) {
      const moon = o.sky === 'moon'; XP.ripple(ctx, X0, Y0, R * 2.2, sat(tl / 0.8), moon ? P.cold : P.amberHot, 5);
      ctx.fillStyle = P.cardHi; ctx.beginPath(); ctx.arc(X0, Y0, R * kIcon, 0, TAU); ctx.fill();
      XP.draw(ctx, moon ? 'moon' : 'sun', X0, Y0, R * 1.5 * kIcon, { rot: moon ? 0 : tl * 0.5 });
    }
    ctx.restore(); return true;
  };
  function drawDayChips(ctx, t, shots) {
    for (const sh of shots) { const c = sh.cutId && XP.DAY_CHIPS[sh.cutId]; if (c && t >= sh.t0 && t <= sh.t0 + 2.5) XP.dayChip(ctx, t - sh.t0, c[0], { sky: c[1] }); }
  }

  XP.makeScene = function (def) {
    const SHOTS = def.shots, lens = K.makeScene(def), FAILED = new Set();
    const shotAt = (t) => { for (const s of SHOTS) if (t < s.t1) return s; return SHOTS[SHOTS.length - 1]; };
    const pub = (s) => ({ id: s.id, t0: s.t0, t1: s.t1, setup: s.mode === 'explainer' ? 'explainer' : s.set, plan: s.plan, cut: s.cut });
    function renderExplainer(ctx, t, shot) {
      const base = ctx.getTransform(), s = E.H / DH, fn = shot.draw || XP.painterFor(def.id, shot.cutId) || XP.placeholder, spec = REG[def.id];
      ctx.save(); ctx.setTransform(base); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
      ctx.fillStyle = P.bg0; ctx.fillRect(0, 0, E.W, E.H);
      ctx.translate((E.W - DW * s) / 2, 0); ctx.scale(s, s);
      try { fn(ctx, { t, shot, tl: t - shot.t0, u: sat((t - shot.t0) / Math.max(1e-6, shot.t1 - shot.t0)), def, T: spec ? spec.T : {} }); }
      catch (e) { if (!FAILED.has(shot.cutId)) { FAILED.add(shot.cutId); console.error('[explainer] ' + def.id + ' ' + shot.cutId + ': ' + (e && e.stack || e)); } }
      ctx.restore();
    }
    return {
      id: def.id, get fps() { return def.fps || 30; }, get duration() { return def.duration; }, get audioDuration() { return def.audioDuration; },
      width: E.W, height: E.H, audio: def.audio, build: lens.build, setups: lens.setups,
      renderFrame(ctx, t) { t = clamp(+t || 0, 0, def.duration - 1e-6); const s = shotAt(t); if (s && s.render) s.render(ctx, t); else if (s && s.mode === 'explainer') renderExplainer(ctx, t, s); else lens.renderFrame(ctx, t); if (def.dayChip !== false) drawDayChips(ctx, t, SHOTS); }, // shot.render: a scene-owned full-frame renderer (e.g. a shared lens rig)
      pieceOrderAt: (id, t) => lens.pieceOrderAt(id, t),
      prepare() { if (SHOTS.some((s) => s.mode !== 'explainer')) lens.prepare(); },
      load: async () => {
        await XP.load(def.explainerAssets);
        if (lens.load) await lens.load();
        if (SHOTS.some((s) => s.mode === 'explainer' && !s.draw) || def.painters) { await XP.loadPainters(def.id); await XP.resolveBeats(def.id); }
      },
      get shots() { return SHOTS.map(pub); }, shotAt: (t) => pub(shotAt(t)),
      get depth() { return lens.depth; }, setDepth: (on) => lens.setDepth(on),
    };
  };
  // explainer-only preview module for a painter scene that has no scene file yet: plan cuts whose camera is an 'Explainer board' are
  // painted from the registry, every other (lens) cut shows the placeholder board. scenesSNN.js (lens builder) replaces it.
  XP.previewScene = (id) => {
    const SHOTS = [], def = { id, fps: 30, duration: 1, audioDuration: 1, audio: (G.CANVAS_PLAYER && G.CANVAS_PLAYER.narration) || '', sets: G.RFX_SETS || {}, SET: {}, shots: SHOTS, preview: true,
      load: async () => {
        const p = await plan(), sc = (p.scenes || []).find((s) => s.id === id), cuts = (p.cuts || []).filter((c) => c.scene_id === id).sort((a, b) => a.start_s - b.start_s);
        if (!cuts.length) throw new Error(id + ': no cuts in the plan');
        const S0 = sc ? +sc.start_s : +cuts[0].start_s; SHOTS.length = 0;
        for (const c of cuts) { const ex = /^explainer board/i.test((c.camera && c.camera.description) || ''); SHOTS.push({ id: SHOTS.length + 1, plan: c.shot_id, cut: +c.id.slice(-2), cutId: c.id, t0: +c.start_s - S0, t1: +c.end_s - S0, mode: 'explainer', draw: ex ? null : XP.placeholder, lensPending: !ex }); }
        def.duration = def.audioDuration = SHOTS[SHOTS.length - 1].t1;
      } };
    return XP.makeScene(def);
  };
  G.RFX_SCENES = G.RFX_SCENES || {};
  for (const id of XP.PREVIEW_SCENES) if (!G.RFX_SCENES[id]) G.RFX_SCENES[id] = XP.previewScene(id);
})(typeof window !== 'undefined' ? window : globalThis);
