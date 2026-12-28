/* transitions.js: picture transitions of the canvas player, ONE definition for the live player (footage.js, the video engine) and the native export (tools\export-fast.cjs, ffmpeg xfade).
   UMD:  window.CP_TRANS  in the page,  require('player/transitions.js')  in Node.
   DATA (plan.json, base cuts on V1 only):
     cut.trans_in  = { fx, dur_s, align }   the transition at the cut's start: with the V1 cut that ends exactly there (an edit point), else from black
     cut.trans_out = { fx, dur_s }          at the cut's end, only where no V1 cut starts exactly there: to black (an edit point keeps its transition on the next cut's trans_in)
     align (edit points only): 'center' (default: half before the cut, half after, Premiere's default), 'start' (starts at the cut), 'end' (ends at the cut). dur_s default 1.
   TIME: windows(cuts, fps) -> [{ key, a, b, w0, w1, n0, n1, fx, xfade }] on whole frames (n0 .. n1 - 1); a = outgoing cut (null: black), b = incoming (null: black).
     During its window both pictures show: the outgoing one plays on past its end, the incoming one starts before its start (their footage's spare seconds; past the file's
     edge the first / last frame holds). Frame n has progress P = 1 - (n - n0) / (n1 - n0) (1 = all outgoing), exactly ffmpeg xfade's own progress over a window of n1 - n0 frames.
   LOOK: look(fx, P, W, H) -> { bg, bottom, top, A, B } the two pictures as layers of the stage: bottom then top, over bg ('#000' / '#fff' / null). Each layer:
     { op: opacity, tx, ty: shift px, sc: scale about the frame centre, clip: [x0, y0, x1, y1] frame px | null, mask: alpha ramp | null }, mask = one of
       { type: 'lin', axis: 'x'|'y', a, b }        alpha = smoothstep over the coordinate from a (0) to b (1); a > b runs the other way
       { type: 'sym', axis: 'x'|'y', a, b }        the same over the distance from the frame's centre line, as a fraction of the half size (0 centre .. 1 edge)
       { type: 'rad', a, b }                       over the distance from the centre in px
       { type: 'ang', a, b }                       over atan2(x - W/2, y - H/2) in radians (ffmpeg's radial)
     The numbers are ffmpeg's vf_xfade.c per-pixel formulas (mix(a, b, m) = a * m + b * (1 - m), smoothstep), checked against ffmpeg 8.1 frames in RGB (within 1.2 %). */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.CP_TRANS = factory(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const L = (id, name, group, xfade) => ({ id, name, group, xfade });
  const LIST = [
    L('dissolve', 'Cross Dissolve', 'Dissolve', 'fade'), L('dip_black', 'Dip to Black', 'Dissolve', 'fadeblack'), L('dip_white', 'Dip to White', 'Dissolve', 'fadewhite'),
    L('wipe_left', 'Wipe Left', 'Wipe', 'wipeleft'), L('wipe_right', 'Wipe Right', 'Wipe', 'wiperight'), L('wipe_up', 'Wipe Up', 'Wipe', 'wipeup'), L('wipe_down', 'Wipe Down', 'Wipe', 'wipedown'),
    L('smooth_left', 'Soft Wipe Left', 'Wipe', 'smoothleft'), L('smooth_right', 'Soft Wipe Right', 'Wipe', 'smoothright'), L('smooth_up', 'Soft Wipe Up', 'Wipe', 'smoothup'), L('smooth_down', 'Soft Wipe Down', 'Wipe', 'smoothdown'),
    L('clock', 'Clock Wipe', 'Wipe', 'radial'),
    L('push_left', 'Push Left', 'Slide', 'slideleft'), L('push_right', 'Push Right', 'Slide', 'slideright'), L('push_up', 'Push Up', 'Slide', 'slideup'), L('push_down', 'Push Down', 'Slide', 'slidedown'),
    L('cover_left', 'Slide In Left', 'Slide', 'coverleft'), L('cover_right', 'Slide In Right', 'Slide', 'coverright'), L('cover_up', 'Slide In Up', 'Slide', 'coverup'), L('cover_down', 'Slide In Down', 'Slide', 'coverdown'),
    L('reveal_left', 'Slide Out Left', 'Slide', 'revealleft'), L('reveal_right', 'Slide Out Right', 'Slide', 'revealright'), L('reveal_up', 'Slide Out Up', 'Slide', 'revealup'), L('reveal_down', 'Slide Out Down', 'Slide', 'revealdown'),
    L('iris_open', 'Iris Round', 'Iris', 'circleopen'), L('iris_close', 'Iris Close', 'Iris', 'circleclose'), L('iris_box', 'Iris Box Through Black', 'Iris', 'rectcrop'), L('iris_black', 'Iris Round Through Black', 'Iris', 'circlecrop'),
    L('barn_open_h', 'Barn Doors Open (horizontal)', 'Iris', 'horzopen'), L('barn_close_h', 'Barn Doors Close (horizontal)', 'Iris', 'horzclose'),
    L('barn_open_v', 'Barn Doors Open (vertical)', 'Iris', 'vertopen'), L('barn_close_v', 'Barn Doors Close (vertical)', 'Iris', 'vertclose'),
    L('cross_zoom', 'Cross Zoom', 'Zoom', 'zoomin'),
  ];
  const BY = {}; for (const t of LIST) BY[t.id] = t;
  const DEFAULT_S = 1, EPS = 1e-3;
  const ss = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  const base = (cuts) => (cuts || []).filter((c) => !(c.track > 1) && c.start_s != null && c.end_s != null).slice().sort((p, q) => p.start_s - q.start_s);
  const spec = (c) => (c && c.footage) || c;

  /** the transition windows of the base cuts, in time order, on whole frames */
  function windows(cuts, fps) {
    const cs = base(cuts), out = [], F = (s) => Math.round(s * fps);
    for (let i = 0; i < cs.length; i++) {
      const b = cs[i], prev = i > 0 && Math.abs(cs[i - 1].end_s - b.start_s) < EPS ? cs[i - 1] : null, next = i + 1 < cs.length && Math.abs(cs[i + 1].start_s - b.end_s) < EPS ? cs[i + 1] : null;
      const tin = spec(b).trans_in, tout = spec(b).trans_out;
      if (tin && BY[tin.fx]) {
        const d = Math.max(1 / fps, +tin.dur_s || DEFAULT_S), at = b.start_s, al = prev ? tin.align || 'center' : 'start';
        let w0 = al === 'start' ? at : al === 'end' ? at - d : at - d / 2, w1 = w0 + d;
        w0 = Math.max(w0, prev ? prev.start_s : at); w1 = Math.min(w1, b.end_s);
        const n0 = F(w0), n1 = F(w1); if (n1 > n0) out.push({ key: b.id + ':in', a: prev, b, w0: n0 / fps, w1: n1 / fps, n0, n1, fx: tin.fx, xfade: BY[tin.fx].xfade, at });
      }
      if (tout && BY[tout.fx] && !next) {
        const d = Math.max(1 / fps, +tout.dur_s || DEFAULT_S), n0 = F(Math.max(b.start_s, b.end_s - d)), n1 = F(b.end_s);
        if (n1 > n0) out.push({ key: b.id + ':out', a: b, b: null, w0: n0 / fps, w1: n1 / fps, n0, n1, fx: tout.fx, xfade: BY[tout.fx].xfade, at: b.end_s });
      }
    }
    out.sort((p, q) => p.n0 - q.n0);
    for (let i = 1; i < out.length; i++) if (out[i].n0 < out[i - 1].n1) out[i].n0 = Math.min(out[i].n1, out[i - 1].n1);   // two windows never share a frame (the earlier one wins)
    return out.filter((w) => w.n1 > w.n0).map((w) => Object.assign(w, { w0: w.n0 / fps, w1: w.n1 / fps }));
  }
  /** the window over frame n (binary search) */
  function at(wins, n) {
    let lo = 0, hi = wins.length - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1, w = wins[m]; if (n < w.n0) hi = m - 1; else if (n >= w.n1) lo = m + 1; else return w; }
    return null;
  }
  const progress = (w, n) => 1 - (n - w.n0) / (w.n1 - w.n0);

  const lay = (o) => Object.assign({ op: 1, tx: 0, ty: 0, sc: 1, clip: null, mask: null }, o || {});
  /** the two pictures of transition fx at progress P (1 = all outgoing A, 0 = all incoming B) on a W x H frame */
  function look(fx, P, W, H) {
    const u = 1 - P, r = { bg: null, bottom: 'B', top: 'A', A: lay(), B: lay() };
    const dips = (bg) => { const s1 = ss(0.8, 1, P), s2 = ss(0.2, 1, P), wA = s1 * P, wB = (1 - s2) * (1 - P); r.bg = bg; r.A.op = wA; r.B.op = wA < 1 ? Math.min(1, wB / (1 - wA)) : 0; };
    const z = Math.hypot(W / 2, H / 2);
    switch (fx) {
      case 'dissolve': r.A.op = P; break;
      case 'dip_black': dips('#000'); break;
      case 'dip_white': dips('#fff'); break;
      case 'wipe_left': r.A.clip = [0, 0, Math.floor(W * P) + 1, H]; break;
      case 'wipe_right': r.A.clip = [Math.floor(W * (1 - P)) + 1, 0, W, H]; break;
      case 'wipe_up': r.A.clip = [0, 0, W, Math.floor(H * P) + 1]; break;
      case 'wipe_down': r.A.clip = [0, Math.floor(H * (1 - P)) + 1, W, H]; break;
      case 'smooth_left': r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'lin', axis: 'x', a: W * (2 * P - 1), b: W * 2 * P }; break;
      case 'smooth_right': r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'lin', axis: 'x', a: W - 1 - W * (2 * P - 1), b: W - 1 - W * 2 * P }; break;
      case 'smooth_up': r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'lin', axis: 'y', a: H * (2 * P - 1), b: H * 2 * P }; break;
      case 'smooth_down': r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'lin', axis: 'y', a: H - 1 - H * (2 * P - 1), b: H - 1 - H * 2 * P }; break;
      case 'clock': { const c = (P - 0.5) * Math.PI * 2.5; r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'ang', a: c, b: c + 1 }; break; }
      case 'push_left': r.A.tx = -u * W; r.B.tx = P * W; break;
      case 'push_right': r.A.tx = u * W; r.B.tx = -P * W; break;
      case 'push_up': r.A.ty = -u * H; r.B.ty = P * H; break;
      case 'push_down': r.A.ty = u * H; r.B.ty = -P * H; break;
      case 'cover_left': r.bottom = 'A'; r.top = 'B'; r.B.tx = P * W; break;
      case 'cover_right': r.bottom = 'A'; r.top = 'B'; r.B.tx = -P * W; break;
      case 'cover_up': r.bottom = 'A'; r.top = 'B'; r.B.ty = P * H; break;
      case 'cover_down': r.bottom = 'A'; r.top = 'B'; r.B.ty = -P * H; break;
      case 'reveal_left': r.A.tx = -u * W; break;
      case 'reveal_right': r.A.tx = u * W; break;
      case 'reveal_up': r.A.ty = -u * H; break;
      case 'reveal_down': r.A.ty = u * H; break;
      case 'iris_open': { const p = (P - 0.5) * 3; r.A.mask = { type: 'rad', a: -p * z, b: (1 - p) * z }; break; }
      case 'iris_close': { const p = (0.5 - P) * 3; r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'rad', a: -p * z, b: (1 - p) * z }; break; }
      case 'barn_open_h': r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'sym', axis: 'y', a: 2 - 2 * P, b: 1 - 2 * P }; break;
      case 'barn_close_h': r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'sym', axis: 'y', a: 2 * P - 1, b: 2 * P }; break;
      case 'barn_open_v': r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'sym', axis: 'x', a: 2 - 2 * P, b: 1 - 2 * P }; break;
      case 'barn_close_v': r.bottom = 'A'; r.top = 'B'; r.B.mask = { type: 'sym', axis: 'x', a: 2 * P - 1, b: 2 * P }; break;
      case 'iris_box': { const k = Math.abs(P - 0.5), zw = Math.trunc(k * W), zh = Math.trunc(k * H), show = P < 0.5 ? 'B' : 'A'; r.bg = '#000'; r.bottom = show === 'A' ? 'B' : 'A'; r.top = show; r[r.bottom].op = 0; r[show].clip = [W / 2 - zw + 1, H / 2 - zh + 1, W / 2 + zw, H / 2 + zh]; break; }
      case 'iris_black': { const rr = Math.pow(2 * Math.abs(P - 0.5), 3) * z, show = P < 0.5 ? 'B' : 'A'; r.bg = '#000'; r.bottom = show === 'A' ? 'B' : 'A'; r.top = show; r[r.bottom].op = 0; r[show].mask = { type: 'rad', a: rr + 0.5, b: rr - 0.5 }; break; }
      case 'cross_zoom': { const zf = ss(0.5, 1, P); r.A.sc = 1 / Math.max(zf, 0.002); r.A.op = ss(0, 0.5, P); break; }
      default: r.A.op = P;
    }
    return r;
  }
  /** a mask's alpha at a frame pixel (x, y): the reference for checks and for drawing it any other way */
  function alpha(m, x, y, W, H) {
    if (!m) return 1;
    let v;
    if (m.type === 'lin') v = m.axis === 'x' ? x : y;
    else if (m.type === 'sym') v = m.axis === 'x' ? Math.abs((x - W / 2) / (W / 2)) : Math.abs((y - H / 2) / (H / 2));
    else if (m.type === 'rad') v = Math.hypot(x - W / 2, y - H / 2);
    else v = Math.atan2(x - W / 2, y - H / 2);
    return m.a <= m.b ? ss(m.a, m.b, v) : 1 - ss(m.b, m.a, v);
  }
  return { LIST, BY, DEFAULT_S, windows, at, progress, look, alpha, smoothstep: ss };
});
