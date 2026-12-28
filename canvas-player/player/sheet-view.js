/* Canvas player: contact-sheet view. index.html?scene=S01&sheet=1 shows every cut of the scene at its mid-frame, in plan order,
   labelled in the page chrome (cut id, start-end, mid time) and never in the picture. Click a cell to open the player paused there.
   Canvas use (R20, review page only): one reusable full-resolution work canvas (E.W x E.H) for rendering, plus one 840 x 360
   thumbnail per cut, created once when the sheet opens; nothing is allocated per frame afterwards. */
(function (G) {
  'use strict';
  const q = new URLSearchParams(location.search);
  let LAST = null;
  function show(SC) {
    LAST = SC; if (q.get('seams') === '1') { showSeams(SC).catch((e) => console.error('seams: ' + (e && e.message || e))); return; } // ?seams=1 = scene-boundary page below
    for (const id of ['sheet', 'sheetHead']) { const el = document.getElementById(id); if (el) el.remove(); } // redo (aspect toggle) rebuilds the grid
    const E = G.RFX, W = 840, H = Math.round(W * E.H / E.W);
    for (const id of ['stage', 'ui', 'dev', 'performance', 'load']) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
    document.documentElement.style.overflow = document.body.style.overflow = 'auto';
    const st = document.getElementById('sheetStyle') || document.createElement('style'); st.id = 'sheetStyle';
    st.textContent = '#sheet{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:14px;padding:16px;background:#0b0d12}'
      + '#sheet figure{margin:0;cursor:pointer}#sheet canvas{width:100%;height:auto;display:block;background:#000;border:1px solid #2a2f3a}'
      + '#sheet figcaption{font:12px/1.4 ui-monospace,Consolas,monospace;color:#cfd3dc;padding:5px 2px}#sheet figcaption b{color:#ffb062;font-weight:600}'
      + '#sheetHead{font:13px/1.4 ui-monospace,Consolas,monospace;color:#cfd3dc;padding:14px 16px 0;background:#0b0d12}';
    document.head.appendChild(st);
    const head = document.createElement('div'); head.id = 'sheetHead';
    head.textContent = (SC.mode || 'scene') + ' contact sheet: ' + SC.shots.length + ' cuts, mid-frame each. Click a cut to open it in the player.';
    const grid = document.createElement('div'); grid.id = 'sheet';
    document.body.append(head, grid);
    const work = E.makeCanvas(E.W, E.H), wx = work.getContext('2d');
    const shots = SC.shots.slice(), pad = (n) => String(n).padStart(2, '0');
    SC.prepare(0);
    let i = 0;
    const next = () => {
      if (i >= shots.length) { G.READY = true; return; }
      const s = shots[i++], mid = Math.floor(((s.t0 + s.t1) / 2) * SC.fps) / SC.fps;
      const fig = document.createElement('figure'), c = document.createElement('canvas'), cap = document.createElement('figcaption');
      c.width = W; c.height = H;
      wx.setTransform(1, 0, 0, 1, 0, 0); SC.renderFrame(wx, mid);
      c.getContext('2d').drawImage(work, 0, 0, W, H);
      const id = s.plan ? s.plan + (s.cut ? '-c' + pad(s.cut) : '') : String(s.id);
      cap.innerHTML = '<b>' + id + '</b> &middot; ' + s.t0.toFixed(2) + '&ndash;' + s.t1.toFixed(2) + ' s &middot; mid ' + mid.toFixed(2) + ' s';
      const ref = G.RFX_SHOT_REFS && G.RFX_SHOT_REFS[id]; if (ref) { const r = document.createElement('div'); r.style.color = '#8f97a8'; r.textContent = ref; cap.appendChild(r); }
      fig.append(c, cap); fig.title = 'Open ' + id + ' at ' + mid.toFixed(2) + ' s';
      fig.onclick = () => { const u = new URL(location.href); u.searchParams.delete('sheet'); u.searchParams.set('t', mid.toFixed(3)); location.href = u.href; };
      grid.appendChild(fig);
      setTimeout(next, 0);
    };
    next();
  }
  /* ?seams=1: every scene boundary of the
     timeline in one page. For each pair of consecutive LENS scenes (plan order) it shows the LAST frame of scene N next to the FIRST
     frame of scene N+1 (current picture aspect), labelled in the page chrome only, plus the places both scenes share in places.js.
     Pairs where either side is an explainer cut, or a scene has no module, are skipped and listed. ?scene=Sxx limits it to the seams
     touching that scene. Click a frame to open the player paused there. Canvas use (R20, review page only): one reusable work
     canvas (E.W x E.H) + two 840-wide thumbnails per seam, created once as the page fills; nothing is allocated per frame. */
  let seamsRun = 0;
  async function showSeams(SC) {
    const run = ++seamsRun, E = G.RFX, TL = G.RFX_TIMELINE, MODS = G.RFX_SCENES || {}, PL = G.RFX_PLACES || [];
    const W = 840, H = Math.round(W * E.H / E.W), pad = (n) => String(n).padStart(2, '0'), wait = () => new Promise((r) => setTimeout(r, 0));
    for (const id of ['seams', 'sheetHead']) { const el = document.getElementById(id); if (el) el.remove(); }
    for (const id of ['stage', 'ui', 'dev', 'performance', 'load']) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
    document.documentElement.style.overflow = document.body.style.overflow = 'auto';
    const st = document.getElementById('seamsStyle') || document.createElement('style'); st.id = 'seamsStyle';
    st.textContent = '#seams{display:grid;grid-template-columns:1fr;gap:20px;padding:16px;background:#0b0d12}'
      + '.seam{display:grid;grid-template-columns:1fr 1fr;gap:8px;border-top:1px solid #2a2f3a;padding-top:10px}'
      + '.seam h3{grid-column:1/-1;margin:0;font:13px/1.4 ui-monospace,Consolas,monospace;color:#cfd3dc;font-weight:400}.seam h3 b{color:#ffb062}.seam h3 i{color:#8f97a8;font-style:normal}'
      + '.seam figure{margin:0;cursor:pointer}.seam canvas{width:100%;height:auto;display:block;background:#000;border:1px solid #2a2f3a}'
      + '.seam figcaption{font:12px/1.4 ui-monospace,Consolas,monospace;color:#cfd3dc;padding:5px 2px}.seam figcaption b{color:#ffb062;font-weight:600}'
      + '#sheetHead{font:13px/1.4 ui-monospace,Consolas,monospace;color:#cfd3dc;padding:14px 16px 0;background:#0b0d12;white-space:pre-wrap}';
    document.head.appendChild(st);
    const head = document.createElement('div'); head.id = 'sheetHead'; head.textContent = 'Scene seams: loading scenes...';
    const grid = document.createElement('div'); grid.id = 'seams';
    document.body.append(head, grid);
    const order = ((TL && TL.assembly && TL.assembly.scenes) || []).slice().sort((a, b) => a.start_s - b.start_s);
    const only = SC && SC.mode && SC.mode !== 'full' ? SC.mode : null, loaded = new Set(only ? [only] : Object.keys(MODS)); // modules the player boot already loaded
    const ensure = async (id) => { const m = MODS[id]; if (!m) return null; if (!loaded.has(id)) { loaded.add(id); try { if (m.load) await m.load(); } catch (e) { console.warn('[seams] ' + id + ' load: ' + e.message); } } return m; };
    const edge = (s, m) => { const fps = m.fps || 30, dur = Math.min(m.duration, s.end_s - s.start_s); return Math.max(0, Math.ceil(dur * fps - 1e-6) - 1) / fps; };
    const shotOf = (m, t) => { try { return m.shotAt(t) || {}; } catch (e) { return {}; } };
    const isEx = (sh) => sh.mode === 'explainer' || sh.setup === 'explainer';
    const cutName = (sh) => sh.plan ? sh.plan + (sh.cut ? '-c' + pad(sh.cut) : '') : String(sh.id);
    const seams = [], skipped = [];
    for (let i = 0; i + 1 < order.length; i++) {
      const a = order[i], b = order[i + 1]; if (only && a.id !== only && b.id !== only) continue;
      const ma = await ensure(a.id), mb = await ensure(b.id); if (run !== seamsRun) return;
      if (!ma || !mb) { skipped.push(a.id + '>' + b.id + ' (no scene module)'); continue; }
      const ta = edge(a, ma), sa = shotOf(ma, ta), sb = shotOf(mb, 0);
      if (isEx(sa) || isEx(sb)) { skipped.push(a.id + '>' + b.id + ' (explainer cut ' + (isEx(sa) ? a.id + ' last' : b.id + ' first') + ')'); continue; }
      seams.push({ a, b, ma, mb, ta, sa, sb });
    }
    head.textContent = 'Scene seams (' + E.W + 'x' + E.H + '): ' + seams.length + ' boundaries, the last frame of each lens scene next to the first frame of the next one. Click a frame to open the player paused there.'
      + (skipped.length ? '\nSkipped: ' + skipped.join(', ') : '');
    const work = E.makeCanvas(E.W, E.H), wx = work.getContext('2d'), prepared = new Set();
    const half = (s, m, t, sh, label) => {
      const f = document.createElement('figure'), c = document.createElement('canvas'), cap = document.createElement('figcaption'); c.width = W; c.height = H; f.append(c, cap);
      const master = s.start_s + t;
      try {
        if (!prepared.has(s.id)) { prepared.add(s.id); if (m.prepare) m.prepare(); }
        wx.setTransform(1, 0, 0, 1, 0, 0); m.renderFrame(wx, t); c.getContext('2d').drawImage(work, 0, 0, W, H);
        cap.innerHTML = '<b>' + s.id + '</b> ' + label + ' &middot; cut ' + cutName(sh) + (sh.setup && cutName(sh).indexOf(sh.setup) < 0 ? ' &middot; ' + sh.setup : '') + ' &middot; scene ' + t.toFixed(2) + ' s &middot; master ' + master.toFixed(2) + ' s';
      } catch (e) { console.warn('[seams] ' + s.id + ' ' + label + ': ' + e.message); cap.textContent = s.id + ' ' + label + ': render failed (' + e.message + ')'; }
      f.title = 'Open ' + s.id + ' at master ' + master.toFixed(2) + ' s';
      f.onclick = () => { const u = new URL(location.href); u.searchParams.delete('seams'); u.searchParams.delete('scene'); u.searchParams.set('t', master.toFixed(3)); location.href = u.href; };
      return f;
    };
    for (const z of seams) {
      if (run !== seamsRun) return;
      const row = document.createElement('div'); row.className = 'seam';
      const common = PL.filter((e) => e.scenes && e.scenes.indexOf(z.a.id) >= 0 && e.scenes.indexOf(z.b.id) >= 0).map((e) => e.place + ' (set ' + e.set + ')');
      const h = document.createElement('h3');
      h.innerHTML = '<b>' + z.a.id + ' &rarr; ' + z.b.id + '</b> <i>boundary at master ' + z.b.start_s.toFixed(2) + ' s</i> &middot; ' + (common.length ? 'same place in places.js: ' + common.join(', ') : '<i>no place shared in places.js</i>');
      row.append(h, half(z.a, z.ma, z.ta, z.sa, 'last frame'), half(z.b, z.mb, 0, z.sb, 'first frame'));
      grid.appendChild(row);
      await wait();
    }
    G.READY = true;
  }
  G.RFX_SHEET_VIEW = { wanted: () => q.get('sheet') === '1' || q.get('seams') === '1', show, redo: () => LAST && show(LAST) };
})(window);
