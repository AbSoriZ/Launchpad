/* cinematic 2D canvas engine (math, camera, projection, layers, paths, light helpers).
   Pure functions of their inputs: no Date, no Math.random, no state carried between frames. */
(function (G) {
  'use strict';
  const E = (G.RFX = G.RFX || {});
  const PI = Math.PI, TAU = PI * 2;
  E.PI = PI; E.TAU = TAU;
  E.W = 1920; E.H = 1080;

  // ---------- scalar helpers ----------
  E.clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  E.sat = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  E.lerp = (a, b, t) => a + (b - a) * t;
  E.smooth = (x) => { x = E.sat(x); return x * x * (3 - 2 * x); };
  E.smoother = (x) => { x = E.sat(x); return x * x * x * (x * (x * 6 - 15) + 10); };
  E.easeInOut = (x) => { x = E.sat(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  E.easeSine = (x) => 0.5 - 0.5 * Math.cos(PI * E.sat(x));
  E.easeOut = (x) => 1 - Math.pow(1 - E.sat(x), 3);
  E.easeIn = (x) => Math.pow(E.sat(x), 2.2);
  E.rangeT = (t, a, b) => E.sat((t - a) / (b - a));
  E.deg = (d) => d * PI / 180;
  E.wrapPI = (a) => { while (a > PI) a -= TAU; while (a < -PI) a += TAU; return a; };

  // ---------- deterministic randomness ----------
  E.hash = function (n) {
    n = n | 0;
    n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
    n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
    n = n ^ (n >>> 16);
    return (n >>> 0) / 4294967296;
  };
  E.h2 = (i, seed) => E.hash(Math.imul(i | 0, 374761393) ^ Math.imul(seed | 0, 668265263) ^ 0x5bd1e995);
  E.rng = function (seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  // smooth 1D value noise in [-1,1]
  E.noise1 = function (x, seed) {
    const i = Math.floor(x), f = x - i;
    const a = E.h2(i, seed) * 2 - 1, b = E.h2(i + 1, seed) * 2 - 1;
    const u = f * f * f * (f * (f * 6 - 15) + 10);
    return a + (b - a) * u;
  };
  E.fbm = (x, seed) => 0.62 * E.noise1(x, seed) + 0.28 * E.noise1(x * 2.03 + 11.3, seed + 7) + 0.1 * E.noise1(x * 4.11 + 3.7, seed + 13);

  // ---------- vectors ----------
  E.v3 = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
    madd: (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s],
  };

  // ---------- canvases ----------
  E.makeCanvas = function (w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    let c;
    if (typeof document !== 'undefined') { c = document.createElement('canvas'); c.width = w; c.height = h; }
    else c = new OffscreenCanvas(w, h);
    return c;
  };

  // ---------- camera / projection ----------
  // World: metres, x east, y up, z north. Mirror plane z = 0 (north wall).
  E.camera = function (o) {
    const f = o.mm / 36 * (E.REF_W || E.W); // 0.16.0: E.REF_W (optional reference width) keeps the vertical FOV when E.W changes (a narrower view = centre crop)
    return {
      pos: o.pos, yaw: o.yaw, pitch: o.pitch, mm: o.mm, f,
      cx: E.W / 2 + (o.shiftX || 0), cy: E.H / 2 + (o.shiftY || 0),
      cyw: Math.cos(o.yaw), syw: Math.sin(o.yaw), cp: Math.cos(o.pitch), sp: Math.sin(o.pitch),
    };
  };
  E.NEAR = 0.035;
  E.camSpace = function (cam, p, mirror) {
    const dx = p[0] - cam.pos[0], dy = p[1] - cam.pos[1], dz = (mirror ? -p[2] : p[2]) - cam.pos[2];
    const x1 = dx * cam.cyw - dz * cam.syw;
    const z1 = dx * cam.syw + dz * cam.cyw;
    return [x1, dy * cam.cp - z1 * cam.sp, dy * cam.sp + z1 * cam.cp];
  };
  E.dirCam = function (cam, v, mirror) { // rotate a world direction into camera space
    const vx = v[0], vy = v[1], vz = mirror ? -v[2] : v[2];
    const x1 = vx * cam.cyw - vz * cam.syw, z1 = vx * cam.syw + vz * cam.cyw;
    return [x1, vy * cam.cp - z1 * cam.sp, vy * cam.sp + z1 * cam.cp];
  };
  function clipNear(poly) {
    const out = [], n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      const ain = a[2] >= E.NEAR, bin = b[2] >= E.NEAR;
      if (ain) out.push(a);
      if (ain !== bin) {
        const t = (E.NEAR - a[2]) / (b[2] - a[2]);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, E.NEAR]);
      }
    }
    return out;
  }
  // Projector: world -> screen (optionally through the mirror, with canvas offset + resolution scale)
  E.projector = function (cam, opt) {
    opt = opt || {};
    const mir = !!opt.mirror, ox = opt.ox || 0, oy = opt.oy || 0, k = opt.scale || 1;
    const P = { cam, mirror: mir, ox, oy, k };
    P.cs = (p) => E.camSpace(cam, p, mir);
    P.scr = (c) => [(cam.cx + cam.f * c[0] / c[2] + ox) * k, (cam.cy - cam.f * c[1] / c[2] + oy) * k, c[2]];
    // performance pass 2026-10-28: P.p and P.poly run the same expressions as E.camSpace + P.scr without the intermediate camera-space arrays;
    // a polygon wholly in front of the near plane (the usual case) skips clipNear, which would return the same vertices unchanged.
    P.p = (p) => {
      const pos = cam.pos, dx = p[0] - pos[0], dy = p[1] - pos[1], dz = (mir ? -p[2] : p[2]) - pos[2];
      const x1 = dx * cam.cyw - dz * cam.syw, z1 = dx * cam.syw + dz * cam.cyw, z = dy * cam.sp + z1 * cam.cp;
      if (z < E.NEAR) return null;
      return [(cam.cx + cam.f * x1 / z + ox) * k, (cam.cy - cam.f * (dy * cam.cp - z1 * cam.sp) / z + oy) * k, z];
    };
    P.pxm = (depth) => cam.f * k / depth; // pixels per metre at depth
    P.poly = (pts) => {
      const n = pts.length;
      if (n >= 3 && n <= 32) {
        const out = new Array(n), pos = cam.pos, cyw = cam.cyw, syw = cam.syw, cpp = cam.cp, spp = cam.sp, ff = cam.f, ccx = cam.cx, ccy = cam.cy; let allIn = true;
        for (let i = 0; i < n; i++) {
          const p = pts[i], dx = p[0] - pos[0], dy = p[1] - pos[1], dz = (mir ? -p[2] : p[2]) - pos[2];
          const x1 = dx * cyw - dz * syw, z1 = dx * syw + dz * cyw, z = dy * spp + z1 * cpp;
          if (!(z >= E.NEAR)) { allIn = false; break; }
          out[i] = [(ccx + ff * x1 / z + ox) * k, (ccy - ff * (dy * cpp - z1 * spp) / z + oy) * k, z];
        }
        if (allIn) return out;
      }
      const c = clipNear(pts.map(P.cs)); return c.length < 3 ? null : c.map(P.scr);
    };
    P.seg = (a, b) => {
      let ca = P.cs(a), cb = P.cs(b);
      if (ca[2] < E.NEAR && cb[2] < E.NEAR) return null;
      if (ca[2] < E.NEAR) { const t = (E.NEAR - ca[2]) / (cb[2] - ca[2]); ca = [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, E.NEAR]; }
      else if (cb[2] < E.NEAR) { const t = (E.NEAR - cb[2]) / (ca[2] - cb[2]); cb = [cb[0] + (ca[0] - cb[0]) * t, cb[1] + (ca[1] - cb[1]) * t, E.NEAR]; }
      return [P.scr(ca), P.scr(cb)];
    };
    // is a surface with world normal n at world point q facing the camera?
    P.faces = (q, n) => {
      const qq = mir ? [q[0], q[1], -q[2]] : q, nn = mir ? [n[0], n[1], -n[2]] : n;
      return (cam.pos[0] - qq[0]) * nn[0] + (cam.pos[1] - qq[1]) * nn[1] + (cam.pos[2] - qq[2]) * nn[2] > 0;
    };
    P.dir = (v) => E.dirCam(cam, v, mir); // camera-space direction of a world direction (mirror-aware)
    return P;
  };
  // generic mirror: the world reflected about the plane {p: point, n: unit normal}, photographed by the real camera.
  // Same interface as E.projector (p, poly, seg, cs, pxm, faces, dir). Draw it clipped to the glass (E.clipPoly).
  E.reflect = (x, pl) => { const d = 2 * ((x[0] - pl.p[0]) * pl.n[0] + (x[1] - pl.p[1]) * pl.n[1] + (x[2] - pl.p[2]) * pl.n[2]); return [x[0] - d * pl.n[0], x[1] - d * pl.n[1], x[2] - d * pl.n[2]]; };
  E.reflectDir = (v, pl) => { const d = 2 * (v[0] * pl.n[0] + v[1] * pl.n[1] + v[2] * pl.n[2]); return [v[0] - d * pl.n[0], v[1] - d * pl.n[1], v[2] - d * pl.n[2]]; };
  E.planeProjector = function (cam, plane, opt) {
    const B = E.projector(cam, opt), R = (x) => E.reflect(x, plane);
    return {
      cam, mirror: false, plane, ox: B.ox, oy: B.oy, k: B.k, scr: B.scr, pxm: B.pxm,
      cs: (p) => B.cs(R(p)), p: (p) => B.p(R(p)), poly: (pts) => B.poly(pts.map(R)), seg: (a, b) => B.seg(R(a), R(b)),
      faces: (q, n) => B.faces(R(q), E.reflectDir(n, plane)), dir: (v) => E.dirCam(cam, E.reflectDir(v, plane), false),
    };
  };
  // clip ctx to a world polygon (e.g. a mirror's glass) seen through projector P; returns false when it is off screen
  E.clipPoly = function (ctx, P, pts) { const sp = P.poly(pts); if (!sp) return false; ctx.clip(E.ptsPath(new Path2D(), sp)); return true; };

  // Per-depth 2D transform approximating a small camera move (dolly dz, truck tx/ty, pan yaw/pitch, roll, zoom)
  E.motionMatrix = function (cam, mo, z) {
    const zz = Math.max(0.05, z - (mo.dz || 0));
    const s = z / zz;
    const ex = -cam.f * (mo.tx || 0) / zz - cam.f * (mo.yaw || 0);
    const ey = cam.f * (mo.ty || 0) / zz + cam.f * (mo.pitch || 0);
    // p' = zc + Z * (C + Rot * (s*(p - C) + e) - zc)
    const Z = mo.zoom || 1, r = mo.roll || 0, co = Math.cos(r), si = Math.sin(r);
    const vx = ex - s * cam.cx, vy = ey - s * cam.cy;
    const zc = mo.zc || [cam.cx, cam.cy];
    const ux = cam.cx + co * vx - si * vy, uy = cam.cy + si * vx + co * vy;
    return new DOMMatrix([Z * co * s, Z * si * s, -Z * si * s, Z * co * s, zc[0] + Z * (ux - zc[0]), zc[1] + Z * (uy - zc[1])]);
  };

  // ---------- 2D path helpers ----------
  E.ptsPath = function (path, pts, close) {
    path.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
    if (close !== false) path.closePath();
    return path;
  };
  E.smoothPath = function (path, pts) { // closed smooth curve through midpoints
    const n = pts.length;
    let mx = (pts[n - 1][0] + pts[0][0]) / 2, my = (pts[n - 1][1] + pts[0][1]) / 2;
    path.moveTo(mx, my);
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      path.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    }
    path.closePath();
    return path;
  };
  // outline of a thick polyline with per-point half widths and round caps
  E.thick = function (pts, hw, capN) {
    const n = pts.length, L = [], R = [], cn = capN || 7;
    const T = [];
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      T.push([tx, ty]);
      const w = typeof hw === 'number' ? hw : hw[i];
      L.push([pts[i][0] - ty * w, pts[i][1] + tx * w]);
      R.push([pts[i][0] + ty * w, pts[i][1] - tx * w]);
    }
    const out = L.slice();
    { // end cap
      const p = pts[n - 1], t = T[n - 1], w = typeof hw === 'number' ? hw : hw[n - 1];
      const nx = -t[1], ny = t[0];
      for (let j = 1; j < cn; j++) { const f = PI * j / cn; out.push([p[0] + w * (nx * Math.cos(f) + t[0] * Math.sin(f)), p[1] + w * (ny * Math.cos(f) + t[1] * Math.sin(f))]); }
    }
    for (let i = n - 1; i >= 0; i--) out.push(R[i]);
    { // start cap
      const p = pts[0], t = T[0], w = typeof hw === 'number' ? hw : hw[0];
      const nx = -t[1], ny = t[0];
      for (let j = 1; j < cn; j++) { const f = PI * j / cn; out.push([p[0] + w * (-nx * Math.cos(f) - t[0] * Math.sin(f)), p[1] + w * (-ny * Math.cos(f) - t[1] * Math.sin(f))]); }
    }
    return out;
  };
  E.hull = function (pts) { // monotone chain convex hull of [x,y,...]
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return p;
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    up.pop(); lo.pop();
    return lo.concat(up);
  };
  E.bbox = function (pts) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    return [x0, y0, x1, y1];
  };

  // rim light bands on a single-contour shape: rims = [{dx,dy (unit toward light), w px, c colour, a alpha}]
  // Performance pass 2026-10-28: constant pass tables, the shift given as a plain DOMMatrix2DInit (same translation, no matrix object), and
  // each throw-away union path registered in E.freshPaths so the character recorder need not copy it (it is never touched after the fill).
  const RIM_SOFT = [[2.6, 0.2], [1.5, 0.35], [0.75, 0.9]], RIM_HARD = [[1, 1]];
  E.freshPaths = { add(path) { path._fresh = true; }, has(path) { return path._fresh === true; } }; // an expando flag is cheaper than a WeakSet here (1,300 paths per frame)
  E.rims = function (ctx, path, rims) {
    if (!rims || !rims.length) return;
    ctx.save();
    ctx.clip(path);
    for (const r of rims) {
      if (!(r.a > 0) || !(r.w > 0)) continue;
      const passes = r.soft === false ? RIM_HARD : RIM_SOFT;
      for (const ps of passes) {
        const w = r.w * ps[0];
        const p2 = new Path2D();
        p2.addPath(path);
        p2.addPath(path, { a: 1, b: 0, c: 0, d: 1, e: -r.dx * w, f: -r.dy * w });
        E.freshPaths.add(p2);
        ctx.globalAlpha = r.a * ps[1];
        ctx.fillStyle = r.c;
        ctx.fill(p2, 'evenodd');
      }
    }
    ctx.restore();
  };
  // rim for unions of shapes (single light): colour everywhere, then base fill shifted away from light
  E.unionRim = function (ctx, path, base, r) {
    ctx.save();
    ctx.clip(path);
    ctx.fillStyle = r.c; ctx.globalAlpha = r.a; ctx.fill(path);
    ctx.globalAlpha = 1;
    ctx.translate(-r.dx * r.w, -r.dy * r.w);
    ctx.fillStyle = base; ctx.fill(path);
    ctx.restore();
  };

  E.rgba = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (a < 0 ? 0 : a > 1 ? 1 : +a.toFixed(4)) + ')';

  // soft round sprite
  E.dotSprite = function (size, col) {
    const c = E.makeCanvas(size, size), x = c.getContext('2d'), r = size / 2;
    const g = x.createRadialGradient(r, r, 0, r, r, r);
    g.addColorStop(0, E.rgba(col, 1)); g.addColorStop(0.35, E.rgba(col, 0.55)); g.addColorStop(1, E.rgba(col, 0));
    x.fillStyle = g; x.fillRect(0, 0, size, size);
    return c;
  };

  // vignette (0.16.0: scene-owned look). o = {inner, outer (px), aspect (y squash), stops [[pos, alpha]], bands [top, bottom]};
  // no argument = the original values exactly (same pixels).
  E.vignette = function (o) {
    o = o || {};
    const c = E.makeCanvas(E.W, E.H), x = c.getContext('2d');
    const stops = o.stops || [[0, 0], [0.42, 0.12], [0.72, 0.48], [1, 0.88]], bands = o.bands || [0.30, 0.34];
    x.save();
    x.translate(E.W / 2, E.H / 2); x.scale(1, o.aspect || 0.64);
    const g = x.createRadialGradient(0, 0, o.inner != null ? o.inner : 260, 0, 0, o.outer || 1180);
    for (const [p, a] of stops) g.addColorStop(p, 'rgba(0,0,0,' + a + ')');
    x.fillStyle = g; x.fillRect(-E.W, -E.H * 1.6, E.W * 2, E.H * 3.2);
    x.restore();
    if (bands[0] > 0 || bands[1] > 0) {
      const lg = x.createLinearGradient(0, 0, 0, E.H);
      lg.addColorStop(0, 'rgba(0,0,0,' + bands[0] + ')'); lg.addColorStop(0.16, 'rgba(0,0,0,0)'); lg.addColorStop(0.84, 'rgba(0,0,0,0)'); lg.addColorStop(1, 'rgba(0,0,0,' + bands[1] + ')');
      x.fillStyle = lg; x.fillRect(0, 0, E.W, E.H);
    }
    return c;
  };

  // layer = {canvas, ox, oy, k}: canvas pixel = (screen + o) * k
  E.liveLayer = function (cam, options, paint, decorate) {
    const k=options.k||1,margin=options.margin||0;
    return {z:options.z,k:1,ox:0,oy:0,livePaint:true,paint,
      render(){
        const L=E.newLayer(k,margin),P=E.projector(cam,{ox:margin,oy:margin,scale:k}),Pm=E.projector(cam,{mirror:true,ox:margin,oy:margin,scale:k});
        paint(L.ctx,P,Pm);
        if(decorate)decorate(L,P,Pm);
        const result=E.blurInto(L,options.blur||0);result.z=options.z;return result;
      },
      direct:!decorate&&!(options.blur>.05),cam};
  };
  E.drawLayer = function (ctx, base, layer, M, alpha, op) {
    if(layer.livePaint){
      if(layer.direct){ctx.save();ctx.setTransform(base.multiply(M));if(alpha!=null)ctx.globalAlpha=alpha;if(op)ctx.globalCompositeOperation=op;try{layer.paint(ctx,E.projector(layer.cam),E.projector(layer.cam,{mirror:true}));}finally{ctx.restore();}return;}
      layer=layer.render();
    }
    const m = base.multiply(M).multiply(new DOMMatrix([1 / layer.k, 0, 0, 1 / layer.k, -layer.ox, -layer.oy]));
    ctx.setTransform(m);
    if (alpha != null) ctx.globalAlpha = alpha;
    if (op) ctx.globalCompositeOperation = op;
    ctx.drawImage(layer.canvas, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  };
  E.blurInto = function (layer, px) {
    if (!(px > 0.05)) return layer;
    const c = E.makeCanvas(layer.canvas.width, layer.canvas.height), x = c.getContext('2d');
    x.filter = 'blur(' + (px * layer.k).toFixed(2) + 'px)';
    x.drawImage(layer.canvas, 0, 0);
    x.filter = 'none';
    return { canvas: c, ox: layer.ox, oy: layer.oy, k: layer.k, z: layer.z };
  };
  E.cropRect = function (L, x0, y0, x1, y1) {
    const W = L.canvas.width, H = L.canvas.height;
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
    if (x1 - x0 < 2 || y1 - y0 < 2) return null;
    if (x0 === 0 && y0 === 0 && x1 === W && y1 === H) return L;
    const c = E.makeCanvas(x1 - x0, y1 - y0);
    c.getContext('2d').drawImage(L.canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
    return { canvas: c, ox: L.ox - x0 / L.k, oy: L.oy - y0 / L.k, k: L.k, z: L.z };
  };
  E.cropAlpha = function (L) { return L; };

  // composite src layer into dst layer (both in screen-referenced layer space)
  E.compose = function (dst, src, op) {
    if(src.livePaint)src=src.render();
    const x = dst.canvas.getContext('2d');
    x.save();
    x.setTransform(dst.k / src.k, 0, 0, dst.k / src.k, (dst.ox - src.ox) * dst.k, (dst.oy - src.oy) * dst.k);
    x.globalCompositeOperation = op || 'source-over';
    x.drawImage(src.canvas, 0, 0);
    x.restore();
  };
  E.newLayer = function (k, margin, z) {
    const m = margin == null ? 72 : margin;
    const c = E.makeCanvas((E.W + 2 * m) * k, (E.H + 2 * m) * k);
    return { canvas: c, ctx: c.getContext('2d'), ox: m, oy: m, k, z };
  };
})(typeof window !== 'undefined' ? window : globalThis);
