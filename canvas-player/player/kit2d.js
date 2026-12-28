(function (G) {
  'use strict';
  const E = G.RFX, RK = G.RFX_KIT, PI = Math.PI, TAU = 2 * PI;
  const XPg = () => G.RFX_EXPLAINER;
  const Q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  const DW = 2520, DH = 1080, PLAN = (G.CANVAS_PLAYER && G.CANVAS_PLAYER.plan) || 'plan.json', NARRATION = (G.CANVAS_PLAYER && G.CANVAS_PLAYER.narration) || '';
  const K = (G.KIT2D = { version: '1.0.0', DW, DH, PI, TAU, Q });

  // ===================================== math / easing / keys / noise / colour =====================================
  const sat = (x) => (x < 0 ? 0 : x > 1 ? 1 : x), lerp = (a, b, k) => a + (b - a) * k, clamp = (x, a, b) => (x < a ? a : x > b ? b : x); // lerp a -> b by k; clamp x into [a, b]; sat = clamp to 0..1
  const sm = (x) => { x = sat(x); return x * x * (3 - 2 * x); }; // smoothstep 0..1
  const io = (x) => { x = sat(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }; // cubic ease in-out 0..1
  const eo = (x) => 1 - Math.pow(1 - sat(x), 3), ei = (x) => Math.pow(sat(x), 2.2); // cubic ease-out 0..1; ei = ease-in
  const rr = (a, b, t) => sat((t - a) / (b - a)); // ramp: 0 at t = a -> 1 at t = b (clamped)
  const nz = (x, s) => E.noise1(x, s || 0); // smooth 1D noise at x (seed s)
  function rng(seed) { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; } // seeded random generator () -> 0..1
  // keyframes [[t, v, ease], ...]: v number or array; ease of the segment ending at that key: 'lin' | 'out' | 'in' | 'io' | default smooth
  function kf(t, KS) {
    if (t <= KS[0][0]) return KS[0][1];
    for (let i = 1; i < KS.length; i++) if (t < KS[i][0]) {
      const a = KS[i - 1], b = KS[i], u = (t - a[0]) / (b[0] - a[0]);
      const k = b[2] === 'lin' ? u : b[2] === 'out' ? eo(u) : b[2] === 'in' ? ei(u) : b[2] === 'io' ? io(u) : sm(u);
      return Array.isArray(a[1]) ? a[1].map((v, j) => lerp(v, b[1][j], k)) : lerp(a[1], b[1], k);
    }
    return KS[KS.length - 1][1];
  }
  const ells = (ctx, list) => { ctx.beginPath(); for (const e of list) { const r = e[4] || 0; ctx.moveTo(e[0] + e[2] * Math.cos(r), e[1] + e[2] * Math.sin(r)); ctx.ellipse(e[0], e[1], e[2], e[3], r, 0, TAU); } ctx.fill(); }; // one path of ellipses [x, y, rx, ry, rot]
  const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'; }; // '#hex' + alpha -> rgba()
  const hx = (hex) => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const toHex = (c) => '#' + c.map((v) => ('0' + Math.round(clamp(v, 0, 255)).toString(16)).slice(-2)).join('');
  const mix = (a, b, k) => { const A = hx(a), B = hx(b); return toHex(A.map((v, i) => lerp(v, B[i], k))); }; // blend two '#hex' colours by k
  const shade = (a, k) => toHex(hx(a).map((v) => v * k)); // '#hex' times k (< 1 darker, > 1 lighter)
  function vel(KS, t) { return (kf(t + 0.02, KS) - kf(t - 0.02, KS)) / 0.04; } // velocity of keyframes KS at t (units / s)
  const blink = (t, s) => { const ph = (t + s * 1.73) % (3.3 + (s % 1.1)); return ph < 0.14 ? Math.sin(ph / 0.14 * PI) : 0; }; // eyelid 0..1 at t for seed s
  Object.assign(K, { sat, lerp, clamp, sm, io, eo, ei, rr, nz, rng, kf, ells, rgba, mix, shade, vel, blink });
  // PREVENTION: an overshooting back ease gave the thought-bubble painter a negative radius, arc / ellipse
  // THROW on that (IndexSizeError), and the throw left the painter's ctx.save() calls open: every later frame drew inside a leaked clip / transform, so the
  // picture stayed frozen while the clock ran. (1) a radius below 0 is clamped to 0 (Path2D + context arc / ellipse); (2) K.guard(ctx, fn) runs a painter and
  // restores whatever save() it left open, even when it throws (every 2D / explainer cut is painted through it).
  for (const P of [typeof Path2D !== 'undefined' && Path2D, typeof CanvasRenderingContext2D !== 'undefined' && CanvasRenderingContext2D]) if (P) for (const [name, idx] of [['arc', [2]], ['ellipse', [2, 3]]]) {
    const o = P.prototype[name]; if (!o || o.__k2d) continue;
    const w = function () { let a = arguments; for (const i of idx) if (a[i] < 0) { a = Array.prototype.slice.call(a); for (const j of idx) if (a[j] < 0) a[j] = 0; break; } return o.apply(this, a); };
    w.__k2d = 1; P.prototype[name] = w;
  }
  K.guard = (ctx, fn) => { // run fn(ctx); the ctx state is restored even when it throws
    const sv = ctx.save, rs = ctx.restore; let d = 0;
    ctx.save = function () { d++; return sv.call(this); }; ctx.restore = function () { d--; return rs.call(this); };
    try { return fn(); } finally { delete ctx.save; delete ctx.restore; while (d > 0) { rs.call(ctx); d--; } }
  };

  // ===================================== plan: cuts per scene + word beats =====================================
  let PLANP = null;
  K.plan = () => PLANP || (PLANP = RK.loadJSON(PLAN));
  const normWord = (w) => String(w).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
  K.normWord = normWord;
  K.sceneCuts = async (id) => {
    const p = await K.plan(), sc = (p.scenes || []).find((s) => s.id === id), list = (p.cuts || []).filter((c) => c.scene_id === id).sort((a, b) => a.start_s - b.start_s);
    if (!list.length) return null;
    const S0 = sc ? +sc.start_s : +list[0].start_s, S1 = sc ? +sc.end_s : +list[list.length - 1].end_s;
    const cuts = list.map((c, i) => ({ id: i + 1, cutId: c.id, key: c.id.slice(id.length + 1), plan: c.shot_id || c.id.slice(0, -4), cut: +c.id.slice(-2), t0: i ? +c.start_s - S0 : 0, t1: +c.end_s - S0, mode: c.mode || 'lens', entry: c,
      words: ((c.narration && c.narration.word_cues) || []).map((w) => ({ k: normWord(w.word), s: +w.start - S0, e: +w.end - S0 })) }));
    return { S0, S1, cuts, scene: sc };
  };
  // beats {name: [cutKey, word, occurrence, fallback]} -> T.name = scene seconds of that word's start in that cut
  K.resolveBeats = (beats, cuts, T, tag) => {
    for (const k in beats) {
      const [cut, word, n] = beats[k], c = cuts.find((x) => x.key === cut || x.cutId === cut), hit = c && c.words.filter((w) => w.k === normWord(word))[n || 0];
      if (hit) T[k] = hit.s; else { if (T[k] == null) T[k] = beats[k][3]; console.warn('[KIT2D] ' + (tag || '') + ' cue word missing: ' + cut + ' ' + word + ' (fallback ' + beats[k][3] + ' s)'); }
    }
    return T;
  };
  const SCENES2D = (K.SCENES2D = {});
  K.ERRORS = {};
  K.makeScene = function (def) {
    const id = def.id, MODS = (G.RFX_SCENES = G.RFX_SCENES || {}), lens = MODS[id] && MODS[id].kit2d ? MODS[id].lens : MODS[id] || null;
    const fullId = (k) => (/^S\d\d-/.test(k) ? k : id + '-' + k);
    const P2 = {}; for (const k in def.cuts || {}) P2[fullId(k)] = def.cuts[k];
    const KEEP = new Set((def.keep3d || []).map(fullId));
    const T = (def.T = def.T || {}); for (const k in def.beats || {}) if (T[k] == null) T[k] = def.beats[k][3];
    const SHOTS = [], FAILED = new Set(); let DUR = lens && lens.duration > 0 ? lens.duration : 10, S0 = 0, lensReady = false, loading = null, LOADERR = null;
    try { if (lens && lens.shots) for (const s of lens.shots) SHOTS.push({ id: s.id, plan: s.plan, cut: s.cut, cutId: s.plan && s.cut ? s.plan + '-c' + String(s.cut).padStart(2, '0') : id + '-' + s.id, key: '', t0: s.t0, t1: s.t1, mode: 'lens', entry: null }); } catch (e) { /* lens cut list before load: optional */ }
    const shotAt = (t) => { for (const s of SHOTS) if (t < s.t1) return s; return SHOTS[SHOTS.length - 1]; };
    const XPof = () => { const XP = XPg(); return XP && XP.painterFor ? XP : null; };
    function kindOf(s) { if (!s || KEEP.has(s.cutId)) return 'lens'; if (P2[s.cutId]) return '2d'; const XP = XPof(); if (s.mode === 'explainer' && XP && XP.painterFor(id, s.cutId)) return 'xp'; return 'lens'; }
    const S = (k) => SHOTS.find((s) => s.key === k || s.cutId === k) || { t0: 0, t1: 1 };
    const U = (t, k) => { const s = S(k); return rr(s.t0, s.t1, t); };
    const pub = (s) => s ? ({ id: s.id, t0: s.t0, t1: s.t1, setup: kindOf(s) + ' ' + (s.key || ''), plan: s.plan, cut: s.cut, cutId: s.cutId }) : {id, t0:0, t1:DUR, setup:"empty"};
    function begin(ctx, bg) { const sc = E.H / DH; ctx.save(); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none'; ctx.fillStyle = bg; ctx.fillRect(0, 0, E.W, E.H); ctx.translate((E.W - DW * sc) / 2, 0); ctx.scale(sc, sc); }
    function lensPrep() { if (lensReady || !lens) return; lensReady = true; try { if (lens.prepare) lens.prepare(); } catch (e) { console.warn('[KIT2D] ' + id + ' lens prepare: ' + e.message); } }
    function lensFrame(ctx, t, s) {
      if (lens) { lensPrep(); lens.renderFrame(ctx, t); return; }

      const XP = XPof(); paint(ctx, t, s, (c, tt, X) => { if (s.mode === 'explainer' && XP) { XP.placeholder(c, X); notDrawn(c, s, true); } else notDrawn(c, s); });
    }
    function notDrawn(c, s, over) { // placeholder card for a plan cut without a drawing: its id (over = on top of the explainer board)
      const dy = over ? 330 : 0, what = s.mode === 'explainer' ? 'explainer/' + id + '.js' : 'flat/' + s.cutId + '.js';
      if (!over) { c.fillStyle = '#16141f'; c.fillRect(0, 0, DW, DH); }
      c.textAlign = 'center'; c.fillStyle = 'rgba(241,234,216,0.5)'; c.font = '600 46px ui-monospace, Consolas, monospace'; c.fillText(s.cutId + '  not drawn yet', DW / 2, DH / 2 + dy);
      c.fillStyle = 'rgba(241,234,216,0.28)'; c.font = '28px ui-monospace, Consolas, monospace'; c.fillText((s.mode || 'flat') + ' cut  -  ' + what, DW / 2, DH / 2 + 56 + dy);
    }
    function xframe(t, s) { return { t, master: S0 + t, tl: t - s.t0, u: sat((t - s.t0) / Math.max(1e-6, s.t1 - s.t0)), cut: s, shot: s, key: s.key, cutId: s.cutId, T, S, U, id, def, plan: s.entry }; }
    function paint(ctx, t, s, fn) {
      begin(ctx, '#07060f'); if (K.CUR) { K.CUR.cut = s.cutId; K.CUR.t = t; }
      const X = xframe(t, s); X.lens = (c) => { c = c || ctx; c.save(); c.setTransform(1, 0, 0, 1, 0, 0); lensFrame(c, t, s); c.restore(); };
      K.__cut = s.cutId; K.__inView = 0;
      try { K.guard(ctx, () => fn(ctx, t, X)); } catch (e) { const msg = String(e && e.message || e); K.ERRORS[s.cutId] = msg; if (!FAILED.has(s.cutId + msg)) { FAILED.add(s.cutId + msg); console.error('[KIT2D] ' + s.cutId + ' throws (the frame stays dark): ' + (e && e.stack || e)); } }
      K.__cut = null;
      ctx.restore();
    }
    function paintXP(ctx, t, s) {
      const XP = XPof(), spec = XP.registry[id], fn = XP.painterFor(id, s.cutId);
      begin(ctx, XP.PAL.bg0);
      try { K.guard(ctx, () => fn(ctx, { t, shot: s, tl: t - s.t0, u: sat((t - s.t0) / Math.max(1e-6, s.t1 - s.t0)), def: { id }, T: spec ? spec.T : {} })); }
      catch (e) { const msg = String(e && e.message || e); K.ERRORS[s.cutId] = msg; if (!FAILED.has(s.cutId + msg)) { FAILED.add(s.cutId + msg); console.error('[explainer] ' + id + ' ' + s.cutId + ': ' + (e && e.stack || e)); } }
      ctx.restore();
    }
    function failed(where, e) { const msg = String(e && e.message || e); LOADERR = LOADERR || where + ': ' + msg; K.ERRORS[id + ' ' + where] = msg; console.error('[KIT2D] ' + id + ' ' + where + ' throws; its 2D cuts draw a dark card, the player keeps booting: ' + (e && e.stack || e)); }
    function card(ctx, s) { begin(ctx, '#07060f'); ctx.fillStyle = '#6d6a7c'; ctx.font = '600 34px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(s.cutId + ': scene load failed (' + String(LOADERR).slice(0, 90) + ')', DW / 2, DH / 2); ctx.restore(); }
    function renderFrame(ctx, t) {
      t = clamp(+t || 0, 0, DUR - 1e-6); const s = shotAt(t), k = kindOf(s);
      if (!s) { ctx.clearRect(0, 0, E.W, E.H); return; }
      if (k === '2d' && LOADERR) card(ctx, s); else if (k === '2d') paint(ctx, t, s, P2[s.cutId]); else if (k === 'xp') paintXP(ctx, t, s); else lensFrame(ctx, t, s);

    }
    async function load() {
      if (!loading) loading = (async () => {
        if (lens && lens.load) { try { await lens.load(); } catch (e) { console.warn('[KIT2D] ' + id + ' lens load: ' + e.message); } }
        try {
          const sc = await K.sceneCuts(id);
          if (sc) { SHOTS.length = 0; for (const c of sc.cuts) SHOTS.push(c); S0 = sc.S0; DUR = sc.S1 - sc.S0; SHOTS[SHOTS.length - 1].t1 = Math.max(SHOTS[SHOTS.length - 1].t1, DUR); K.resolveBeats(def.beats || {}, sc.cuts, T, id); }
        } catch (e) { console.warn('[KIT2D] ' + id + ': plan unavailable (' + e.message + '); the lens cut list is kept'); }
        const XP = XPof();
        if (XP && SHOTS.some(s => s.mode === 'explainer')) { try { await XP.load(); } catch (e) { console.warn('[KIT2D] explainer art: ' + e.message); } } // the shared hand + pictograms
        if (XP && SHOTS.some((s) => s.mode === 'explainer')) { try { await XP.loadPainters(id); await XP.resolveBeats(id); } catch (e) { console.warn('[KIT2D] ' + id + ' explainer painters: ' + e.message); } }
        try { if (def.load) await def.load(T, MOD); } catch (e) { failed('load', e); }
      })().catch((e) => failed('load', e));
      return loading;
    }
    const MOD = Object.create(lens || {});
    Object.defineProperties(MOD, {
      id: { value: id }, kit2d: { value: true }, pure2d: { value: true }, lens: { value: lens }, def: { value: def },
      fps: { get: () => 30 }, duration: { get: () => DUR }, audioDuration: { get: () => DUR }, width: { get: () => E.W }, height: { get: () => E.H },
      audio: { get: () => NARRATION },
      shots: { get: () => SHOTS.map(pub) }, cuts2d: { get: () => Object.keys(P2) },
      renderFrame: { value: renderFrame }, load: { value: load },
      prepare: { value: () => { if (SHOTS.some((s) => kindOf(s) === 'lens')) lensPrep(); try { if (def.prepare) def.prepare(); } catch (e) { failed('prepare', e); } } },
      loadError: { get: () => LOADERR },
      shotAt: { value: (t) => pub(shotAt(clamp(+t || 0, 0, DUR - 1e-6))) },
      kindAt: { value: (t) => kindOf(shotAt(clamp(+t || 0, 0, DUR - 1e-6))) },
      S0: { get: () => S0 }, depth: { get: () => (lens ? !!lens.depth : false) }, setDepth: { value: (on) => { if (lens && lens.setDepth) lens.setDepth(on); } },
    });
    SCENES2D[id] = { def, MOD, lens };
    MODS[id] = MOD;
    return MOD;
  };
})(typeof window !== 'undefined' ? window : globalThis);
