// flat.js: everything a flat 2D cut needs besides its own drawing. A cut = one paint function in design pixels (2520 x 1080); nothing else runs.
// K.flatCut('S12', 's003-c01', (ctx, tl, X) => { ... }) routes that plan cut to the painter; the scene's other cuts play as before.
//   tl = seconds since the cut started, X = {dur, u (0..1 through the cut)}. The painter draws far -> near: the code order IS the draw order.
// K.F drawing helpers: P(ctx, fill, [x, y, ...]) polygon | L(ctx, stroke, width, [x, y, ...]) polyline | O(ctx, fill, x, y, r) disc |
//   R(ctx, fill, x, y, w, h) | LG(ctx, x0, y0, x1, y1, [[0, c], [1, c]]) linear gradient (use as a fill) | push(ctx, z, cx, cy) whole-picture zoom |
//   dust(ctx, t, [x0, y0, x1, y1], n, col) slow fine specks (only where light is) | sm(x) smoothstep | SH / SH2 contact-shadow fills (strong / soft).
(function (G) {
  'use strict';
  const K = G.KIT2D, E = G.RFX;
  const sm = (x) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
  const path = (ctx, pts) => { ctx.beginPath(); ctx.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]); };
  K.F = {
    sm, SH: 'rgba(12,8,36,0.38)', SH2: 'rgba(12,8,36,0.22)',
    P: (ctx, col, pts) => { ctx.fillStyle = col; path(ctx, pts); ctx.closePath(); ctx.fill(); },
    L: (ctx, col, w, pts) => { ctx.strokeStyle = col; ctx.lineWidth = w; path(ctx, pts); ctx.stroke(); },
    O: (ctx, col, x, y, r) => { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); },
    R: (ctx, col, x, y, w, h) => { ctx.fillStyle = col; ctx.fillRect(x, y, w, h); },
    LG: (ctx, x0, y0, x1, y1, stops) => { const g = ctx.createLinearGradient(x0, y0, x1, y1); for (const [k, c] of stops) g.addColorStop(k, c); return g; },
    push: (ctx, z, cx, cy) => { ctx.translate(cx, cy); ctx.scale(z, z); ctx.translate(-cx, -cy); },
    dust: (ctx, t, r, n, col) => {
      ctx.fillStyle = col || '#e6e2ff';
      for (let i = 0; i < n; i++) {
        const ph = i * 1.7, x = r[0] + ((i * 397) % 1000) / 1000 * (r[2] - r[0]) + Math.sin(t * 0.3 + ph) * 14 + t * 5, y = r[1] + ((i * 211) % 1000) / 1000 * (r[3] - r[1]) + Math.sin(t * 0.4 + ph * 1.3) * 10 - t * 3;
        ctx.globalAlpha = 0.25 + 0.2 * Math.sin(t * 1.6 + ph); ctx.beginPath(); ctx.arc(x, y, 1.5 + (i % 3) * 0.7, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = 1;
    },
  };
  const ROUTE = {}, FAILED = {};
  function frame(ctx, tl, s, paint) {
    const sc = E.H / K.DH, dur = Math.max(1e-6, s.t1 - s.t0);
    ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = '#07060f'; ctx.fillRect(0, 0, E.W, E.H); ctx.translate((E.W - K.DW * sc) / 2, 0); ctx.scale(sc, sc);
    try { ctx.save(); paint(ctx, tl, { dur, u: Math.max(0, Math.min(1, tl / dur)) }); ctx.restore(); }
    catch (e) { ctx.restore(); if (!FAILED[s.cutId]) { FAILED[s.cutId] = 1; console.error('[flat] ' + s.cutId + ' throws: ' + (e && e.stack || e)); } (K.ERRORS || {})[s.cutId] = String(e && e.message || e); ctx.fillStyle = '#6d6a7c'; ctx.font = '600 34px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(s.cutId + ' throws (see console)', K.DW / 2, K.DH / 2); }
    ctx.restore();
  }
  K.flatCut = (scene, cut, paint) => {
    const id = /^S\d\d-/.test(cut) ? cut : scene + '-' + cut;
    if (!ROUTE[scene]) {
      const M = (G.RFX_SCENES || {})[scene]; if (!M) { console.error('[flat] ' + id + ': scene ' + scene + ' is not loaded (flat cut lines go after the 2D SCENES block)'); return; }
      ROUTE[scene] = {};
      G.RFX_SCENES[scene] = Object.create(M, { renderFrame: { value: (ctx, t) => { const s = M.shotAt(t), p = ROUTE[scene][s.cutId]; if (p) frame(ctx, t - s.t0, s, p); else M.renderFrame(ctx, t); } } });
    }
    ROUTE[scene][id] = paint; K.FLAT = ROUTE;
  };
})(window);
