/* Canvas player - EXTENSION API (window.CP). How a project adds its own cut types and graphics WITHOUT editing any package file:
   player.config.js: project: 'project/main.js'  (page-relative, one file or an array). The timeline loads it after the kits and the plan, before the first frame.
     CP.cutType(mode, {draw(ctx, t, cut, X), prepare?(t), load?(plan)})   cuts whose cut.mode === mode are painted by draw() instead of a scene module (built in: 'footage')
     CP.afterFootage((ctx, t, cut, X) => {})   per frame, after the cut's picture (footage, flat, explainer, your own type): a full-frame grade, vignette, ...
     CP.graphics((ctx, t, cut, X) => {})       per frame, last: the project's motion graphics, drawn on top
     CP.onLoad(async (plan) => {})             awaited once before the first frame: fonts, images, data
   Per frame:  picture of the active cut  ->  afterFootage hooks  ->  graphics hooks.   HOLES: when the plan has cuts but none covers t (a gap between cuts, before the first, after the last),
   CP.cutAt(t) is null and the frame is BLACK; the hooks are not called then (so a hook may rely on a non-null cut). Cuts must not overlap.   ctx = the main canvas 2D context, identity transform, canvas pixels CP.W x CP.H (21:9
   master unless config.width / height say otherwise); t = MASTER seconds (the narration clock); cut = the active plan cut (plan.json cuts[] entry, every field of it); X = {tl
   seconds into the cut, u 0..1 through it, dur, frame, fps, W, H}. Hooks run in the order registered; a hook that throws logs ONE console error and the frame goes on.
   Reads: CP.cfg (player.config.js), CP.plan, CP.cutAt(t), CP.W / CP.H / CP.fps, CP.playing, CP.redraw() (ask for a repaint after async work, e.g. an image or video frame arrived),
   CP.onPlaying(fn(playing)). Pure functions of t please: the export draws every frame from the same code.
   LAYERS (1.1.0): a footage cut with  track: 2 (or 3, 4, ...)  is an OVERLAY: it is not part of CP.cuts / CP.cutAt (so it may overlap the base cuts and each other) and is drawn over the
   base picture, lower tracks first, before the afterFootage hooks (CP.overlays; place it with the footage fields pos / scale / opacity / crop). A plan without `track` is unchanged.
   PREVIEW TOGGLES (live player only, never set by the export): CP.preview.hide = {v1: true, v2: true, graphics: true} hides a video track or the graphics hooks (an editor's track switches).
   ENGINE (1.2.0, live player only): CP.engine 'video' (the default since 2026-12-14) or 'canvas' (every frame drawn into the one canvas: player.config.js engine: 'canvas', or ?engine=canvas; ?engine=video
   forces the old path): footage cuts are real visible <video> layers placed by GPU transforms and the hooks draw on a transparent canvas above them (player/stage.js). The export and every
   other caller of SCENE.renderFrame (sheets, tools) always get the canvas path.
     CP.liveLayers((t, cut) => [{id, backdrop}])   optional: the project's graphics on screen at t; backdrop: true = it blends with the picture below (soft-light, multiply, screen, a wipe over
                                                   the old picture ...): the video engine then draws the picture into the graphics canvas first. An undeclared blend is caught, drawn the
                                                   same way and logged once (stage.js). */
(function (G) {
  'use strict';
  const cfg = G.CANVAS_PLAYER || {}, E = G.RFX;
  const hooks = { afterFootage: [], graphics: [] }, loaders = [], playListeners = [], failed = new Set(), layerFns = [];
  const ENGINE = (() => { try { const q = new URLSearchParams(location.search); if (q.get('export') === '1' || G.CP_FRAMES) return 'canvas'; const e = q.get('engine') || cfg.engine; return e === 'canvas' ? 'canvas' : 'video'; } catch (e) { return 'video'; } })();
  const CP = (G.CP = {
    version: '1.2.0', engine: ENGINE, stage: null, cfg, types: {}, hooks, plan: null, cuts: [], overlays: [], preview: { hide: {} }, frameNo: 0, playing: false, fps: cfg.fps || 30,
    get W() { return E.W; }, get H() { return E.H; }, redraw() {},
    cutType(mode, def) { if (!def || typeof def.draw !== 'function') throw new Error('CP.cutType(' + mode + '): {draw(ctx, t, cut, X)} is required'); CP.types[mode] = def; return def; },
    afterFootage(fn) { hooks.afterFootage.push(fn); return fn; },
    graphics(fn) { hooks.graphics.push(fn); return fn; },
    onLoad(fn) { loaders.push(fn); },
    onPlaying(fn) { playListeners.push(fn); },
    liveLayers(fn) { layerFns.push(fn); return fn; },
    layersAt(t, cut) { const out = []; for (const f of layerFns) { try { const r = f(t, cut); if (r && r.length) for (const l of r) out.push(l); } catch (e) { once('liveLayers', e); } } return out; },
    setPlaying(p) { p = !!p; if (p === CP.playing) return; CP.playing = p; for (const f of playListeners) { try { f(p); } catch (e) { console.error('[CP] onPlaying: ' + e.message); } } },
    setPlan(plan) { // base cuts (no track, or track 1) and overlays (track >= 2)
      const all = ((plan && plan.cuts) || []).slice().sort((a, b) => a.start_s - b.start_s);
      CP.plan = plan; CP.cuts = all.filter((c) => !(c.track > 1)); CP.overlays = all.filter((c) => c.track > 1).sort((a, b) => a.track - b.track || a.start_s - b.start_s); last = 0;
    },
    overlaysAt(t) { const o = CP.overlays; if (!o.length) return NONE; const hide = CP.preview.hide; return o.filter((c) => c.start_s <= t && t < c.end_s && !hide['v' + c.track]); },
    async runLoaders() { for (const f of loaders) await f(CP.plan); for (const k in CP.types) if (CP.types[k].load) await CP.types[k].load(CP.plan); },
    prepare(t) { for (const k in CP.types) if (CP.types[k].prepare) { try { CP.types[k].prepare(t); } catch (e) { once('prepare ' + k, e); } } },
    // the type that paints a cut: its mode, or 'footage' for a cut that has a src and no other mode
    typeOf(cut) { return cut ? CP.types[cut.mode] || (!cut.mode && cut.src ? CP.types.footage : null) || null : null; },
    cutAt(t) { // the plan cut covering master time t, or null in a hole (binary search, remembers the last hit)
      const c = CP.cuts, n = c.length; if (!n) return null;
      if (last < n && c[last].start_s <= t && t < c[last].end_s) return c[last];
      let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (c[m].start_s <= t) lo = m; else hi = m - 1; }
      last = lo; return c[lo].start_s <= t && t < c[lo].end_s ? c[lo] : null;
    },
    // one frame: the cut's own type, else drawScene() (the scene module: flat / explainer / placeholder), then the hooks. The video engine's own canvas goes to stage.js instead.
    paint(ctx, t, drawScene) {
      if (CP.stage && ctx === CP.stage.ctx) return CP.stage.paint(ctx, t, drawScene);
      const cut = CP.cutAt(t), type = CP.typeOf(cut), custom = !!type, hide = CP.preview.hide, overs = CP.overlaysAt(t); CP.frameNo++;
      const black = () => { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none'; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, E.W, E.H); ctx.restore(); };
      const over = () => { for (const o of overs) { const ty = CP.typeOf(o); if (ty && ty.drawOver) run(ctx, 'overlay ' + o.id, () => ty.drawOver(ctx, t, o, { tl: t - o.start_s, u: Math.max(0, Math.min(1, (t - o.start_s) / Math.max(1e-6, o.end_s - o.start_s))), dur: o.end_s - o.start_s, frame: Math.floor(t * CP.fps + 1e-6), fps: CP.fps, W: E.W, H: E.H })); } };
      const X = cut ? { tl: t - cut.start_s, u: Math.max(0, Math.min(1, (t - cut.start_s) / Math.max(1e-6, cut.end_s - cut.start_s))), dur: cut.end_s - cut.start_s, frame: Math.floor(t * CP.fps + 1e-6), fps: CP.fps, W: E.W, H: E.H } : { tl: t, u: 0, dur: 0, frame: Math.floor(t * CP.fps + 1e-6), fps: CP.fps, W: E.W, H: E.H };
      if (!cut || !custom || type !== CP.types.footage) CP.lastKind = cut ? 'other' : 'hole'; // footage.js keeps its last picture only across footage frames
      const blur = () => { const F = CP.footage; if (F && F.blurPaint) run(ctx, 'blur boxes', () => F.blurPaint(ctx, t)); }; // footage blur boxes (footage.js), before the hooks
      if (!cut && (CP.cuts.length || overs.length)) { black(); over(); blur(); return null; } // a hole: black (plus the overlays above it)
      if (hide.v1 && cut) { CP.lastKind = 'other'; black(); } else if (custom) run(ctx, 'cut type ' + cut.mode, () => type.draw(ctx, t, cut, X)); else if (!cut && !CP.cuts.length) { try { drawScene(); } catch (e) { black(); } } else drawScene(); // a plan with no cuts yet (an empty timeline): black, never a dead frame loop
      over(); blur();
      for (const h of hooks.afterFootage) run(ctx, 'afterFootage', () => h(ctx, t, cut, X));
      if (!hide.graphics) for (const h of hooks.graphics) run(ctx, 'graphics', () => h(ctx, t, cut, X));
      return cut;
    },
  });
  CP._x = (c, t) => (c ? { tl: t - c.start_s, u: Math.max(0, Math.min(1, (t - c.start_s) / Math.max(1e-6, c.end_s - c.start_s))), dur: c.end_s - c.start_s, frame: Math.floor(t * CP.fps + 1e-6), fps: CP.fps, W: E.W, H: E.H } : { tl: t, u: 0, dur: 0, frame: Math.floor(t * CP.fps + 1e-6), fps: CP.fps, W: E.W, H: E.H }); // the X of paint() (stage.js)
  CP._run = (ctx, name, fn) => run(ctx, name, fn);
  let last = 0; const NONE = [];
  const once = (name, e) => { if (!failed.has(name)) { failed.add(name); console.error('[CP] ' + name + ' throws (logged once): ' + (e && e.stack || e)); } };
  function run(ctx, name, fn) { // a clean context for the hook, restored after it; a throw is logged once and never stops the player
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
    try { const K = G.KIT2D; if (K && K.guard) K.guard(ctx, fn); else fn(); } catch (e) { once(name, e); }
    ctx.restore();
  }
})(window);
