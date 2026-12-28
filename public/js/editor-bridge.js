/* Launchpad editor bridge: runs INSIDE the hosted canvas player page (lib/editor.mjs adds it to index.html).
   The editor page (same origin) drives the player through window.LP; the player itself is the unchanged package core.
     LP.setChrome(on)      show / hide the player's own bottom controls (hidden in Edit mode: the timeline has them)
     LP.setPlan(plan)      a live plan change (the creator's edit or an agent's write): no reload unless the length or the scenes changed
     LP.reloadGraphics()   the motion-graphics plan changed: the project's loaders read it again
     LP.previewFields(id, fields)  a footage clip's look fields as a slider is dragged (not saved: the next setPlan replaces them)
     LP.setHidden(map)     track switches: {v1, v2, gfx, 'a:music', ...}: true = off. Preview only, nothing is deleted.
     LP.setStems(list)     the audio tracks [{id: 'a:music', url}]. All on = the master plays as always; any off = the master
                           is muted and the stems that are on play instead, held to the player's clock. */
(function (G) {
  'use strict';
  const LP = (G.LP = { ready: false, hidden: {}, stems: [], rate: 1 });
  const els = new Map();   // stem id -> <audio>
  const audio = () => document.getElementById('vo');
  const sig = (p) => JSON.stringify([p && p.narration && +p.narration.duration_s, ((p && p.scenes) || []).map((s) => [s.id, +s.start_s, +s.end_s])]);

  LP.setChrome = (on) => { const ui = document.getElementById('ui'); if (ui) ui.style.display = on ? '' : 'none'; };
  LP.setPlan = (plan) => {
    if (!G.CP || !G.CP.plan) return;
    if (sig(plan) !== sig(G.CP.plan)) { location.reload(); return; }   // the player builds its clock from these once
    G.CP.setPlan(plan); G.CP.redraw();
  };
  // a footage clip's look fields while a slider in the editor is dragged: changed in the playing plan and drawn at once; the saved plan replaces them when it arrives (setPlan)
  const SEC = { crop: 'crop2', zoom: 'zoom2', push: 'push2', pos: 'pos2', scale: 'scale2', opacity: 'opacity2' };
  LP.previewFields = (clipId, fields) => {
    const CP = G.CP; if (!CP || !CP.plan) return; const s = String(clipId), two = s.endsWith('~2'), base = two ? s.slice(0, -2) : s, seen = new Set();
    for (const list of [CP.plan.cuts, CP.cuts]) for (const cut of list || []) { if (!cut || cut.id !== base) continue; const F = cut.footage || cut; if (seen.has(F)) continue; seen.add(F);
      for (const [k0, v] of Object.entries(fields || {})) { const k = two ? SEC[k0] || k0 : k0; if (v == null) delete F[k]; else F[k] = v; } }
    if (CP.redraw) CP.redraw();
  };
  LP.reloadGraphics = () => { if (G.CP) Promise.resolve(G.CP.runLoaders()).catch((e) => console.error('[editor] graphics reload: ' + e.message)).then(() => G.CP.redraw()); };
  LP.setHidden = (map) => {
    LP.hidden = map || {};
    if (G.CP && G.CP.preview) { const hide = {}; for (const k in LP.hidden) if (LP.hidden[k]) hide[k === 'gfx' ? 'graphics' : k] = true; G.CP.preview.hide = hide; G.CP.redraw(); }
    syncAudio();
  };
  LP.setStems = (list) => {
    LP.stems = list || [];
    for (const s of LP.stems) if (!els.has(s.id)) { const a = new Audio(); a.preload = 'none'; a.src = s.url; els.set(s.id, a); }
    syncAudio();
  };
  LP.setRate = (r) => { LP.rate = r; const m = audio(); if (m) m.playbackRate = r; for (const a of els.values()) a.playbackRate = r; };

  // all audio tracks on: the master alone. Otherwise the master is silent and the stems that are on play in its place.
  function syncAudio() {
    const m = audio(), P = G.PLAYER, off = LP.stems.filter((s) => LP.hidden[s.id]);
    if (!m || !P) return;
    const useStems = off.length > 0 && LP.stems.length > 1, playing = !!(G.CP && G.CP.playing);
    m.muted = off.length > 0;
    for (const s of LP.stems) {
      const a = els.get(s.id), want = useStems && playing && !LP.hidden[s.id];
      if (!want) { if (!a.paused) a.pause(); continue; }
      if (a.preload !== 'auto') a.preload = 'auto';
      if (Math.abs(a.currentTime - P.t) > 0.12) { try { a.currentTime = P.t; } catch (e) { /* not loaded yet */ } }
      if (a.paused) { const p = a.play(); if (p && p.catch) p.catch(() => {}); }
    }
  }
  const boot = setInterval(() => {
    if (!G.READY || !G.PLAYER || !G.CP) return;
    clearInterval(boot); LP.ready = true;
    G.CP.onPlaying(syncAudio); setInterval(syncAudio, 250);
    LP.setHidden(LP.hidden);
  }, 50);
})(window);
