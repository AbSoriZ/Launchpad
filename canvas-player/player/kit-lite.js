/* Canvas player core: the few things the 2D kit (kit2d.js) and the explainer kit (explainer.js) read from the lens engine's project-config.js and
   scenekit.js, and nothing else. No 3D lens, no characters.js, no sets: the player is flat 2D + explainer only.
   Canvas size: player.config.js width x height (default 21:9 = 2520 x 1080; aspect-toggle.js adds the 16:9 view of a 21:9 master), 30 fps. Needs: player.config.js, engine.js loaded first. */
(function (G) {
  'use strict';
  const E = G.RFX;
  const C = G.CANVAS_PLAYER || {};
  E.W = C.width || 2520; E.REF_W = E.W; E.H = C.height || 1080; G.RFX_SETS = {}; G.RFX_SCENES = {};
  const K = (G.RFX_KIT = {});
  // JSON is fetched once per URL per page load (a whole-video plan is a few MB and every scene reads it); each call parses its own copy
  const jsonText = new Map();
  const fetchText = (url) => new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.onload = () => { if (x.status === 200 || (x.status === 0 && x.responseText)) res(x.responseText); else rej(new Error('HTTP ' + x.status + ' ' + url)); };
    x.onerror = () => rej(new Error('cannot read ' + url));
    x.send();
  });
  K.loadJSON = (url) => {
    const key = new URL(url, document.baseURI).href;
    if (!jsonText.has(key)) jsonText.set(key, fetchText(url).catch((e) => { jsonText.delete(key); throw e; }));
    return jsonText.get(key).then((t) => JSON.parse(t));
  };
  // words.json (segments[].words[] {word, start, end}) -> [{w, s, e}] sorted
  K.loadWords = async (url) => { const j = await K.loadJSON(url); const out = []; for (const sg of j.segments || []) for (const w of sg.words || []) out.push({ w: String(w.word).trim(), s: +w.start, e: +w.end }); return out.sort((a, b) => a.s - b.s); };
  K.makeScene = () => { throw new Error('lens scenes are not part of the canvas player: build scenes with KIT2D.makeScene (flat 2D) or the explainer painters'); };
})(typeof window !== 'undefined' ? window : globalThis);
