/* Canvas player - global picture timeline. Builds window.SCENE (the contract used by index.html and the tools) from the plan (player.config.js: plan) and the
   scene modules in window.RFX_SCENES. One clock everywhere: the narration master (player.config.js: narration), played from 0:00, master time == picture time.
   Scene modules run on scene-local time (global = scene start + local). ?scene=SNN plays one scene on the same narration from that scene's start.
   Boot order (window.RFX_BOOT resolves once window.SCENE exists):
     1. server manifest (__manifest.json: the files in sets2d/, scenes2d/, flat/, explainer/)     2. the plan (scenes[] with start_s / end_s, narration.duration_s, cuts[])
     3. sets2d/*.js, scenes2d/*.js         4. a default 2D scene module for every plan scene without one (its cuts show a placeholder card with the cut id)
     5. flat/*.js (K.flatCut needs the scene module)        6. each scene's load()
   Per frame (api.js, CP.paint): the active plan cut's own type ('footage' or a project type) or the scene module -> CP.afterFootage hooks -> CP.graphics hooks. */
(function (G) {
  'use strict';
  const E = G.RFX, MODS = G.RFX_SCENES || (G.RFX_SCENES = {}), KIT = G.RFX_KIT, CFG = G.CANVAS_PLAYER || {};
  const CP = G.CP, FPS = CFG.fps || 30, PLAN_URL = CFG.plan || 'plan.json', AUDIO_MASTER = CFG.narration || '';

  const segmentsFrom = (asm) => asm.scenes.map((s) => ({ id: s.id, scene: s.id, t0: +s.start_s, t1: +s.end_s, off: 0 }));
  let DEPTH = true;
  const setAllDepth = (on) => { DEPTH = !!on; for (const k in MODS) if (MODS[k].setDepth) MODS[k].setDepth(DEPTH); };
  const audioAtFrom = (segs) => (t) => { for (const s of segs) if (t >= s.t0 && t < s.t1) return s.a0 + (t - s.t0); return null; };
  const blank = (ctx) => { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none'; ctx.fillStyle = '#050609'; ctx.fillRect(0, 0, E.W, E.H); ctx.restore(); };

  // dev panel label: the cut type of a footage / project cut; 'todo' = a placeholder card (no drawing yet)
  const labelled = (sh, tm) => { const c = CP.cutAt(tm), ty = CP.typeOf(c); if (ty) sh.setup = (c.mode || 'footage') + ' ' + (c.id || ''); else if (/^lens\b/.test(sh.setup || '')) sh.setup = 'todo' + sh.setup.slice(4); return sh; };

  function single(id, asm) {
    const m = MODS[id];
    if (!m) return null;
    const g0 = segmentsFrom(asm).find((s) => s.scene === id);
    const segs = [{ t0: 0, t1: m.duration, a0: g0 ? g0.t0 : 0 }];
    return {
      mode: id, fps: m.fps || FPS, duration: m.duration, width: E.W, height: E.H,
      audio: AUDIO_MASTER, audioDuration: asm.duration_s, audioSegs: segs, audioAt: audioAtFrom(segs),
      renderFrame: (ctx, t) => CP.paint(ctx, (g0 ? g0.t0 : 0) + t, () => m.renderFrame(ctx, t)), prepare: (t) => { m.prepare(); CP.prepare((g0 ? g0.t0 : 0) + (+t || 0)); }, warm: (t) => { CP.prepare((g0 ? g0.t0 : 0) + (+t || 0)); return false; },
      shots: m.shots.map((s) => Object.assign({ scene: id }, s)),
      shotAt: (t) => labelled(Object.assign({ scene: id }, m.shotAt(t)), (g0 ? g0.t0 : 0) + t),
      clocks: (t) => ({ scene: id, local: t, global: g0 ? g0.t0 + t : null }),
      get depth() { return DEPTH; }, setDepth: setAllDepth,
    };
  }

  function full(asm) {
    const SEGS = segmentsFrom(asm), DUR = asm.duration_s;
    const AUDIO = [{ t0: 0, t1: DUR, a0: 0 }]; // master time == picture time
    const segAt = (t) => { for (const s of SEGS) if (t < s.t1) return s; return SEGS[SEGS.length - 1]; };
    const local = (s, t) => t - s.t0 + s.off;
    const prepared = {};
    const prepareSeg = (s) => { const m = MODS[s.scene]; if (m && !prepared[s.scene]) { m.prepare(); prepared[s.scene] = true; } };
    const shots = [];
    for (const s of SEGS) {
      const m = MODS[s.scene];
      if (!m) { shots.push({ scene: s.id, id: 0, t0: s.t0, t1: s.t1, setup: '-' }); continue; }
      for (const sh of m.shots) {
        const a = Math.max(s.t0, sh.t0 - s.off + s.t0), b = Math.min(s.t1, sh.t1 - s.off + s.t0);
        if (b > a + 1e-6) shots.push({ scene: s.id, id: sh.id, t0: a, t1: b, setup: sh.setup, plan: sh.plan, cut: sh.cut });
      }
    }
    return {
      mode: 'full', fps: FPS, duration: DUR, width: E.W, height: E.H,
      audio: AUDIO_MASTER, audioDuration: DUR, audioSegs: AUDIO, audioAt: audioAtFrom(AUDIO),
      segments: SEGS.map((s) => Object.assign({}, s)),
      renderFrame(ctx, t) {
        t = E.clamp(+t || 0, 0, DUR - 1e-6);
        const s = segAt(t), m = MODS[s.scene];
        CP.paint(ctx, t, () => { if (!m || local(s, t) >= m.duration) blank(ctx); else m.renderFrame(ctx, local(s, t)); });
      },
      prepare(t) { prepareSeg(segAt(E.clamp(+t || 0, 0, DUR - 1e-6))); CP.prepare(+t || 0); },
      warm(t) {
        CP.prepare(t);
        const s = segAt(t), i = SEGS.indexOf(s), n = SEGS[i + 1];
        if (n && n.t0 - t < 5 && MODS[n.scene] && !prepared[n.scene]) { prepareSeg(n); return true; }
        return false;
      },
      shots,
      shotAt(t) {
        const s = segAt(t), m = MODS[s.scene];
        if (!m) return { scene: s.id, id: 0, t0: s.t0, t1: s.t1, setup: '-' };
        const sh = m.shotAt(local(s, t));
        return labelled({ scene: s.id, id: sh.id, t0: Math.max(s.t0, sh.t0 - s.off + s.t0), t1: Math.min(s.t1, sh.t1 - s.off + s.t0), setup: sh.setup, plan: sh.plan, cut: sh.cut }, t);
      },
      clocks: (t) => { const s = segAt(t); return { scene: s.id, local: t - s.t0, global: t }; },
      get depth() { return DEPTH; }, setDepth: setAllDepth,
    };
  }

  // ---- script loading (sequential: later files may use earlier ones) ----
  const loadScript = (src) => new Promise((res) => {
    const s = document.createElement('script'); s.src = src;
    s.onload = () => res(true); s.onerror = () => { console.error('[canvas-player] cannot load ' + src); res(false); };
    document.head.appendChild(s);
  });
  const loadAll = async (list) => { for (const src of list) await loadScript(src); };
  async function manifest() { // the files of sets2d/, scenes2d/, flat/, explainer/ (scripts\serve.cjs builds it from the folders)
    try { return await KIT.loadJSON('__manifest.json'); }
    catch (e) { console.warn('[canvas-player] no __manifest.json (' + e.message + '): start the player with scripts\\serve.cjs; sets2d / scenes2d / flat / explainer files are not loaded'); return { sets2d: [], scenes2d: [], flat: [], explainer: [] }; }
  }

  const q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
  const want = (q && q.get('scene')) || G.RFX_SCENE_ID || null;
  G.RFX_BOOT = (async () => {
    const man = await manifest(), XP = G.RFX_EXPLAINER, K2 = G.KIT2D;
    if (!AUDIO_MASTER) console.error('[canvas-player] player.config.js: narration is empty');
    let asm = null, planObj = null;
    try { const plan = await KIT.loadJSON(PLAN_URL); if (plan && plan.scenes && plan.narration) { asm = { duration_s: +plan.narration.duration_s, scenes: plan.scenes }; planObj = plan; } }
    catch (e) { asm = null; console.error('[timeline] ' + PLAN_URL + ' unreadable: ' + (e && e.message || e) + ' (run tools\\build-plan.cjs; the plan path is in player.config.js)'); }
    if (!asm || !asm.scenes.length || !(asm.duration_s > 0)) asm = { duration_s: 10, scenes: [{ id: 'S01', start_s: 0, end_s: 10 }] }; // only when the plan can't be read (the console says so)
    CP.setPlan(planObj || { cuts: [] });
    await loadAll([].concat(CFG.project || []));    // the project's extension file(s): its cut types, hooks and graphics (api.js)
    if (XP) XP.PAINTER_FILES = (man.explainer || []).slice(); // explainer\SNN.js painter files that exist
    await loadAll((man.sets2d || []).map((f) => 'sets2d/' + f));
    await loadAll((man.scenes2d || []).map((f) => 'scenes2d/' + f));
    if (K2) for (const s of asm.scenes) if (!MODS[s.id]) K2.makeScene({ id: s.id, cuts: {} }); // default module: a placeholder card with the cut id for every cut without a drawing
    await loadAll((man.flat || []).map((f) => 'flat/' + f));
    const ids = want ? [want] : asm.scenes.map((s) => s.id);
    for (const id of ids) if (MODS[id] && MODS[id].load) await MODS[id].load();
    await CP.runLoaders();                           // CP.onLoad(...) of the project + the cut types' load(plan)
    G.SCENE = (want && single(want, asm)) || full(asm);
    G.RFX_TIMELINE = { assembly: asm, audioMaster: AUDIO_MASTER, segmentsFrom, single, full, manifest: man };
    return G.SCENE;
  })();
})(typeof window !== 'undefined' ? window : globalThis);
