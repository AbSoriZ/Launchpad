/* Canvas player - export-side footage frames (only with ?export=1, set by tools\export.cjs; a normal page ignores this file).
   The export decodes every footage cut with ffmpeg into numbered JPEGs (one per OUTPUT frame: sample k = media time in_s + k / fps * speed, nearest source frame) and serves them at
   __frames/<clipId>/NNNNNN.jpg (a clip = a footage cut's main clip, or its split-screen second clip 'cutId~2'). window.CP_FRAMES makes footage.js draw those exact frames instead of <video> elements: no seeking, no clock, the same drawing code as the live player. */
(function (G) {
  'use strict';
  if (new URLSearchParams(location.search).get('export') !== '1') return;
  const CP = G.CP, fps = CP.fps, bmp = new Map(), pending = new Map(), meta = new Map(), touched = new Map(), AHEAD = 8;
  const idxOf = (cut, t) => Math.max(0, Math.round((t - cut.start_s) * fps));
  const clampIdx = (cut, i) => { const m = meta.get(cut.id); return m ? Math.min(Math.max(i, m.first), m.first + m.count - 1) : i; };
  const key = (cut, i) => cut.id + '#' + i, base = (cut) => '__frames/' + encodeURIComponent(cut.id) + '/';
  function fetchFrame(cut, i) {
    const k = key(cut, i); if (bmp.has(k)) return Promise.resolve(bmp.get(k)); if (pending.has(k)) return pending.get(k);
    const p = fetch(base(cut) + String(i + 1).padStart(6, '0') + '.jpg', { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('footage frame HTTP ' + r.status + ' ' + k); return r.blob(); }).then(createImageBitmap)
      .then((b) => { bmp.set(k, b); pending.delete(k); return b; });
    pending.set(k, p); return p;
  }
  G.CP_FRAMES = {
    // before drawing frame time t of a footage cut: the cut's frames exist (tools\export.cjs extracts them on demand), the frame and the next few are decoded, old ones are released
    async ensure(cut, t) {
      if (!meta.has(cut.id)) { await G.__cpEnsureCut(cut.id); meta.set(cut.id, await (await fetch(base(cut) + 'meta.json', { cache: 'no-store' })).json()); }
      const i = clampIdx(cut, idxOf(cut, t));
      await fetchFrame(cut, i);
      for (let k = 1; k <= AHEAD; k++) fetchFrame(cut, clampIdx(cut, i + k)).catch(() => {});
      touched.set(cut.id, t); // release this clip's past frames, and the frames of clips not asked for during the last second (a split cut asks for two clips every frame)
      for (const [k, b] of bmp) { const j = k.lastIndexOf('#'), id = k.slice(0, j), n = +k.slice(j + 1); if ((id === cut.id && n < i - 1) || (id !== cut.id && touched.get(id) < t - 1)) { bmp.delete(k); if (b.close) b.close(); } }
    },
    get(cut, t) { return bmp.get(key(cut, clampIdx(cut, idxOf(cut, t)))) || null; },
  };
})(window);
