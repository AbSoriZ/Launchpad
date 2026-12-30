/* Canvas player - the VIDEO ENGINE's stage (CP.engine 'video': player.config.js engine: 'video' or ?engine=video; the default and ?engine=canvas keep the one-canvas path, api.js).
   Plays the timeline the way an editor does:
     #stage > #frame (W x H stage pixels, scaled to the window by one CSS transform)
       .cp-vbox   footage: the pool's own <video> elements, visible, each in a clipping box placed by a CSS transform (player/footage.js, rects from player/treatments.js). z 1 = the next
                  base clip pre-rolling under the picture, z 2 = the base cut, z 100+ = overlay cuts (track >= 2) in draw order
       canvas#cv  z 2: the base cut when it is not footage (flat, explainer, a project type, a hole = black); hidden under a footage cut
       canvas#blur z 999: the footage's blur boxes (footage.js blurLive: treatments.js blurRegion over the picture drawn from the same elements), shown while a box is on screen
       canvas#gfx z 1000: transparent; the afterFootage + graphics hooks draw here (same ctx state, X and order as api.js paint()); display:none on a frame where they drew nothing
   BACKDROP RULE: a graphic that blends with the picture below (soft-light, multiply, screen, a wipe that paints the old picture ...) cannot do that on a transparent canvas. Such a graphic
   says so with CP.liveLayers (api.js: [{id, backdrop: true}] while it is on screen); on those frames the picture on screen is first drawn into #gfx with the same rects (footage.js
   drawShown: drawImage from the visible, fully decoding elements, plus #cv), then the hooks run unchanged, so #gfx is opaque and equals the canvas engine's frame. The video layers are
   lifted above it at opacity 0.004 meanwhile, so the compositor keeps drawing and feeding them.
   GUARD: while the hooks run, the #gfx context reports a non-normal globalCompositeOperation, a filter, getImageData or a drawImage of #gfx (into itself or into any other canvas). On a transparent frame that is an
   undeclared blend: the frame is drawn again with its backdrop at once, logged once per set of live layer ids (console + CP.stage.flags), and later frames keep the backdrop until a
   frame's hooks no longer blend. A mistake costs one frame's extra drawing, never a wrong picture. */
(function (G) {
  'use strict';
  const CP = G.CP, E = G.RFX;
  if (!CP || CP.engine !== 'video') return;
  const L = CP.footage && CP.footage.layers;
  const st = document.getElementById('stage'), cv = document.getElementById('cv');
  if (!L || !st || !cv) { console.error('[stage] the video engine needs footage.js layers, #stage and #cv: the canvas path plays instead'); CP.engine = 'canvas'; return; }

  const css = document.createElement('style');
  css.textContent = '#frame { position: relative; flex: none; overflow: hidden; background: #000; transform-origin: 50% 50%; }'
    + '#frame > canvas { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }'
    + '#frame > #cv { z-index: 2; background: #000; } #frame > #gfx { z-index: 1000; background: transparent; pointer-events: none; display: none; }'
    + '#frame > #blur { z-index: 999; background: transparent; pointer-events: none; display: none; }';
  document.head.appendChild(css);
  const frame = document.createElement('div'); frame.id = 'frame'; st.insertBefore(frame, cv); frame.appendChild(cv); cv.style.width = ''; cv.style.height = '';
  const gfx = document.createElement('canvas'); gfx.id = 'gfx'; frame.appendChild(gfx);
  const blur = document.createElement('canvas'); blur.id = 'blur'; frame.appendChild(blur); const bx = blur.getContext('2d'); let blurOn = false; // the footage's blur boxes (footage.js blurLive), over the video layers, under #gfx
  const gx = gfx.getContext('2d'), cx = cv.getContext('2d');
  let fw = 0, fh = 0;
  function size() { if (fw === E.W && fh === E.H) return; fw = E.W; fh = E.H; frame.style.width = fw + 'px'; frame.style.height = fh + 'px'; gfx.width = fw; gfx.height = fh; blur.width = fw; blur.height = fh; dirty = false; }

  // ---- the guard on the #gfx context: what the hooks draw (anything at all? does it read the picture below?)
  let armed = false, drew = false, tripped = null, dirty = false;
  const P2 = CanvasRenderingContext2D.prototype;
  for (const m of ['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'putImageData', 'drawImage']) {
    const f = P2[m]; gx[m] = function (a) { if (armed) { drew = true; if (a === gfx && !tripped) tripped = 'drawImage of the picture'; } return f.apply(this, arguments); };
  }
  const gid = P2.getImageData; gx.getImageData = function () { if (armed && !tripped) tripped = 'getImageData'; return gid.apply(this, arguments); };
  for (const [prop, normal] of [['globalCompositeOperation', 'source-over'], ['filter', 'none']]) {
    const d = Object.getOwnPropertyDescriptor(P2, prop); if (!d || !d.set) continue;
    Object.defineProperty(gx, prop, { configurable: true, get() { return d.get.call(this); }, set(v) { if (armed && v !== normal && !tripped) tripped = prop + " '" + v + "'"; d.set.call(this, v); } });
  }

  // a graphic may also copy the picture into a canvas of its OWN (a card's live photo, a tinted background): that read happens on another context, so it is watched on the prototype
  { const f = P2.drawImage; P2.drawImage = function (a) { if (armed && a === gfx && !tripped) tripped = 'a copy of the picture'; return f.apply(this, arguments); }; }

  const flags = [], logged = new Set(); let learned = false, gfxOn = false, cvOn = true, lastBack = false;
  const show = (el, on) => { el.style.display = on ? 'block' : 'none'; };
  const black = (c) => { c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.filter = 'none'; c.fillStyle = '#000'; c.fillRect(0, 0, E.W, E.H); c.restore(); };

  function hooks(back, t, cut, X, canvasOvers) {
    if (back) { gx.save(); gx.setTransform(1, 0, 0, 1, 0, 0); gx.globalAlpha = 1; gx.globalCompositeOperation = 'source-over'; gx.filter = 'none'; L.drawShown(gx, cvOn ? cv : null); gx.restore(); if (CP.footage.blurPaint) CP.footage.blurPaint(gx, t); } // the blur boxes are part of the picture
    else if (dirty) { gx.save(); gx.setTransform(1, 0, 0, 1, 0, 0); gx.clearRect(0, 0, E.W, E.H); gx.restore(); }
    dirty = back; drew = false; tripped = null; armed = true;
    try {
      for (const [o, ty, Xo] of canvasOvers) CP._run(gx, 'overlay ' + o.id, () => ty.drawOver(gx, t, o, Xo)); // an overlay type without layers (none built in) draws here, under the hooks
      for (const h of CP.hooks.afterFootage) CP._run(gx, 'afterFootage', () => h(gx, t, cut, X));
      if (!CP.preview.hide.graphics) for (const h of CP.hooks.graphics) CP._run(gx, 'graphics', () => h(gx, t, cut, X));
    } finally { armed = false; }
    if (drew) dirty = true;
  }

  // one frame (api.js paint() hands the live canvas's frames here): place the layers, draw the base cut into #cv when it is not footage, the hooks into #gfx
  function paint(ctx, t, drawScene) {
    size();
    const cut = CP.cutAt(t), type = CP.typeOf(cut), hide = CP.preview.hide, overs = CP.overlaysAt(t), X = CP._x(cut, t);
    CP.frameNo++; CP.lastKind = 'stage';
    let base = false;
    if (cut && !hide.v1 && type && type.place) { try { base = !!type.place(t, cut, X); } catch (e) { console.error('[stage] ' + cut.id + ': ' + (e && e.stack || e)); } }
    cvOn = !base; show(cv, cvOn);
    if (!base) { // as paint() draws the base: a hole is black, a hidden V1 is black, a cut type draws, else the scene module
      if (!cut && (CP.cuts.length || overs.length)) black(ctx);
      else if (cut && (hide.v1 || (type && type.place))) black(ctx); // a footage cut with no frame yet: black until it has one (seeked / loadeddata repaint)
      else if (type) CP._run(ctx, 'cut type ' + cut.mode, () => type.draw(ctx, t, cut, X));
      else if (!cut && !CP.cuts.length) { try { drawScene(); } catch (e) { black(ctx); } }
      else drawScene();
    }
    const canvasOvers = [];
    overs.forEach((o, i) => { const ty = CP.typeOf(o); if (!ty) return; const Xo = CP._x(o, t); if (ty.placeOver) ty.placeOver(t, o, Xo, i); else if (ty.drawOver) canvasOvers.push([o, ty, Xo]); });
    L.preroll(t, cvOn || L.covers());
    const live = CP.layersAt(t, cut), declared = live.some((l) => l && l.backdrop);
    let back = declared || learned;
    L.commit(back);
    { const on = !!(CP.footage.blurLive && CP.footage.blurLive(t, bx, cvOn ? cv : null)); if (on !== blurOn) { blurOn = on; show(blur, on); } }
    hooks(back, t, cut, X, canvasOvers);
    if (!back && tripped) { // an undeclared blend: this frame again, with its backdrop
      const ids = live.filter((l) => l && !l.backdrop).map((l) => l.id).join(', ') || '(a project hook)', why = tripped;
      if (!logged.has(ids)) { logged.add(ids); flags.push({ t: +t.toFixed(3), ids, why }); console.warn('[stage] ' + ids + ' blends with the picture below (' + why + ') without backdrop: true in its registration: drawn with its backdrop'); }
      learned = true; back = true; L.alive(true); hooks(true, t, cut, X, canvasOvers);
    } else if (back && !declared && !tripped) learned = false; // the blend is over: the next frame draws on the transparent canvas again
    const on = back || drew; if (on !== gfxOn) { gfxOn = on; show(gfx, on); }
    lastBack = back; S.lastTrip = tripped; S.lastLive = live; return cut;
  }
  function fit(s) { size(); frame.style.transform = 'scale(' + s + ')'; }
  const S = CP.stage = { lastTrip: null, lastLive: [], ctx: cx, frame, gfx, cv, paint, fit, flags, get backdrop() { return lastBack; }, get gfxShown() { return gfxOn; } };
  // the footage cut type places layers instead of drawing (footage.js registered it before this file)
  const ft = CP.types.footage; if (ft) { ft.place = L.placeCut; ft.placeOver = L.placeOver; }
  size();
})(window);
