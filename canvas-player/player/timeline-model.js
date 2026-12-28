/* timeline-model.js: THE timeline model of a video (schema canvas-player/sequence@1), one reader for the player, Launchpad's editor and the export, so they cannot disagree.
   Built from the files that own each part, read as they are (nothing is written, no file format changes): plan.json (picture cuts, chapter cards, scenes, spaces),
   animation/audio-timeline.json (the sound clips, when the video has one), the motion-graphics plan (graphics slots), edit-notes.json (the creator's notes) and
   storyboard/footage/sources.json (the original footage files).
   UMD: <script src="player/timeline-model.js"> gives window.RFX_TIMELINE_MODEL; Node and Launchpad: require() it (CommonJS).
     build({plan, audio?, graphics?, notes?, sources?, config?, files?, slots?, id?, base?}) -> Sequence   pure: the parsed documents in, the model out
     load(dir, {slots?}) -> Sequence        Node only: reads <video> or <video>/animation the way the player and Launchpad find the files
     frameAt(t, fps)  the first frame f with f / fps >= t          snap(t, fps)  Math.round(t * fps) / fps: the WRITE rule for editors (full precision, never 1e-4 seconds)
     playable(clip)   {path, in_s, speed} the player decodes today (the proxy when there is one)      mediaTime(clip, t)      clipsAt(seq, t, track?)
   TIME. Seconds stay as written (start_s / end_s, full precision). Picture clips also carry their frames on the fps grid: [start_f, end_f) = the frames that show the clip,
   by the player's own test (frame f shows it when start_s <= f / fps < end_s), so the model shows exactly what the player shows today. Sound clips carry their 48 kHz samples as
   the live mix places them: start_n = round(start_s * sr), in_n = round(in_s * sr), len_n = round(out_s * sr) - in_n.
   SHAPE
     Sequence {schema, id, w, h, fps, sample_rate, duration_s, duration_f, base, files, cues, master, tracks, clips, markers, links, warnings}
       tracks  V1 (role base) .. V8 (more when a plan uses more), G1 (graphics, drawn last), A1 narration, A2 music, A3 sfx, A4 game (+ A5.. for other clip-list tracks)
       clips   sorted by start_s (stable: plan cuts, chapter cards, graphics entries, then sound in track order)
       markers scenes, chapters (scenes' chapter field), spaces, notes (with their thread); links {'L-<cut id>': [cut id, sound clip ids]}
     Clip {id, track, kind 'footage' | 'cut' | 'card' | 'graphic' | 'audio', mode?, role?, label, start_s, end_s, start_f / end_f (picture) | start_n, in_n, len_n (sound),
           source {id, path, in_s, out_s?, speed}  the ORIGINAL (sources.json) when the cut names one, else the file it plays;  proxy? {path, in_s}  the per-cut file the player plays today,
           fx [{type:'motion', fit, crop, zoom, push, pushEase, zoomKeys, focus, pan, shake, pos, scale, panel?}, {type:'opacity', value}, {type:'censor' | 'inset' | 'reverse', params, bake?, in_proxy},
               the cut's own fx entries (punch, glitch: drawn by the project, by:'project')],   audio? {gain_db, fade_in_s, fade_out_s, fade_shape, pan, mute, tags},
           window? (graphics: start - pre .. end + post, from slots), link?, anchor? {word | space | clip, offset_s?}, scene?, chapter?, owner {file, list, id, part?, via?}}
       clip.rec (not enumerable, so JSON stays the model) = the record it was read from (the plan cut with every field, the clip-list clip, the card, the graphics entry).
       owner.via = where an editor writes a change when the file is generated (editor-overrides.json for a built plan, audio-overrides.json for the clip list).
   Mapping (design section 1): a cut without track (or track 1) = V1; track n = Vn; layout 'split' + src2 = two clips, the second on the next track with id '<cut>~2';
   chapter_cards[] and the graphics plan's entries[] = G1 (a card without id is named card-<chapter>, its owner gives its index; a plan card and a graphics-plan card entry with the same
   id stay two clips, as Launchpad shows them, and the model warns); a clip-list clip with link {cut, offset_s} is placed at cut.start_s + offset_s from the plan, on the sample grid
   (moving a cut moves its sound; a clip list older than the plan is warned about); a video without audio-timeline.json has one A1 clip, the narration master, whole.
   audio-overrides.json is the generator's input, not read here (it is merged into the clip list). A split's second clip shares `fit` (as footage.js draws it). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RFX_TIMELINE_MODEL = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const SCHEMA = 'canvas-player/sequence@1', AUDIO_SCHEMA = /^canvas-player\/audio-timeline@1$/, SR = 48000;
  const ROLES = ['narration', 'music', 'sfx', 'game'];   // A1 .. A4
  const MOTION = ['fit', 'crop', 'zoom', 'push', 'pushEase', 'zoomKeys', 'focus', 'pan', 'shake', 'pos', 'scale'];
  const SECOND = { crop: 'crop2', zoom: 'zoom2', push: 'push2', zoomKeys: 'zoomKeys2', focus: 'focus2', pan: 'pan2', shake: 'shake2', pos: 'pos2', scale: 'scale2' }; // fit is shared; pushEase2 falls back to pushEase (footage.js)
  const fin = (x) => x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x));
  const fname = (p) => String(p).split(/[\\/]/).pop();
  const samePath = (a, b) => !!a && !!b && String(a).replace(/\\/g, '/').toLowerCase() === String(b).replace(/\\/g, '/').toLowerCase();
  const spec = (c) => c.footage || c;   // footage fields may sit in cut.footage
  const clean = (o) => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
  const withRec = (o, rec) => Object.defineProperty(o, 'rec', { value: rec, enumerable: false, writable: true, configurable: true });

  /** the first frame f whose time f / fps is at or after t (the player draws frame f at t = f / fps and a cut covers it when start_s <= t < end_s) */
  function frameAt(t, fps) {
    t = Number(t); fps = fps || 30; if (!Number.isFinite(t)) return NaN;
    let f = Math.ceil(t * fps); while ((f - 1) / fps >= t) f--; while (f / fps < t) f++;
    return f;
  }
  const snap = (t, fps) => Math.round(Number(t) * (fps || 30)) / (fps || 30);
  const isFootage = (c) => c.mode === 'footage' || (!c.mode && !!spec(c).src);

  function build(inp) {
    inp = inp || {};
    const plan = inp.plan || {}, cfg = inp.config || {}, files = Object.assign({}, inp.files || {});
    const fps = +cfg.fps || +plan.fps || 30;
    const audioDoc = inp.audio && AUDIO_SCHEMA.test(inp.audio.schema || '') && Array.isArray(inp.audio.tracks) ? inp.audio : null;
    const sr = audioDoc ? +audioDoc.sample_rate || SR : SR;
    const warnings = [], warn = (m) => { if (warnings.length < 200) warnings.push(m); };
    const sources = new Map(); for (const r of Array.isArray(inp.sources) ? inp.sources : (inp.sources && inp.sources.sources) || []) if (r && r.id != null) sources.set(String(r.id), r);
    const slots = inp.slots || {};
    const planVia = plan.built_by && files.planOverrides ? files.planOverrides : undefined;
    const pictureTimes = (a, b) => ({ start_s: a, end_s: b, start_f: frameAt(a, fps), end_f: frameAt(b, fps) });
    const clips = [], markers = [], links = {};

    // ---- where a footage clip's picture comes from: the original (sources.json) + the per-cut proxy the player plays today, or just the file it plays
    function mediaOf(src, in_s, speed, sid, sIn, sOut, rec) {
      sid = sid === undefined || sid === null || sid === '' ? null : String(sid);
      const row = sid ? sources.get(sid) : null;
      if (!sid || (row && samePath(row.file, src))) return { source: clean({ id: sid, path: src || null, in_s, speed }) };
      if (!row && sources.size) warn('source "' + sid + '" is not in sources.json');
      const origIn = fin(sIn) ? +sIn : rec && fin(rec.start_s) ? +rec.start_s + in_s : null;
      return { source: clean({ id: sid, path: row ? row.file || null : null, in_s: origIn, out_s: fin(sOut) ? +sOut : undefined, speed }), proxy: { path: src || null, in_s } };
    }
    function motion(F, second, panel) {
      const m = { type: 'motion' };
      for (const k of MOTION) { const v = !second || k === 'fit' ? F[k] : k === 'pushEase' ? (F.pushEase2 !== undefined ? F.pushEase2 : F.pushEase) : F[SECOND[k]]; if (v !== undefined) m[k] = v; }
      if (panel) m.panel = panel;
      return m;
    }
    const panelOf = (F, i) => clean({ layout: 'split', index: i, ratio: F.ratio, gap: F.gap, dir: F.dir });
    const anchorOf = (c) => (c.space != null ? { space: c.space } : c.para != null ? { word: String(c.para) + (c.word != null ? ':' + c.word : '') } : undefined);

    // ---- picture: plan cuts (V tracks)
    const cutById = new Map();
    (plan.cuts || []).forEach((c) => {
      if (!c || c.id == null) { warn('a plan cut without id is left out'); return; }
      cutById.set(String(c.id), c);
      const F = spec(c), tr = c.track > 1 ? Math.floor(+c.track) : 1, foot = isFootage(c), a = +c.start_s, b = +c.end_s;
      const owner = clean({ file: files.plan, list: 'cuts', id: c.id, via: planVia });
      const k = { id: c.id, track: 'V' + tr, kind: foot ? 'footage' : 'cut', mode: c.mode || (foot ? 'footage' : 'flat'), label: c.shows || c.label || fname(F.src || c.id), ...pictureTimes(a, b) };
      if (foot) {
        const sp = F.speed == null ? 1 : +F.speed, in1 = +F.in_s || 0, split = F.layout === 'split';
        Object.assign(k, mediaOf(F.src, in1, sp, c.source_id != null ? c.source_id : c.clip && c.clip.src_id, c.source_in_s, c.source_out_s, c.clip));
        const inProxy = !!k.proxy, fx = [motion(F, false, split ? panelOf(F, 0) : null)];
        if (F.opacity !== undefined) fx.push({ type: 'opacity', value: F.opacity });
        if (c.censor) fx.push({ type: 'censor', params: c.censor, bake: true, in_proxy: inProxy });
        if (c.inset) fx.push({ type: 'inset', params: c.inset, in_proxy: inProxy });
        if (c.reverse) fx.push({ type: 'reverse', params: c.reverse, bake: true, in_proxy: inProxy });
        k.fx = fx;
      } else k.source = null;
      if (Array.isArray(c.fx)) for (const e of c.fx) if (e && typeof e === 'object') (k.fx || (k.fx = [])).push(Object.assign({}, e, { by: 'project' }));
      Object.assign(k, clean({ scene: c.scene_id, chapter: c.chapter, anchor: anchorOf(c) }), { owner });
      clips.push(withRec(clean(k), c));
      if (foot && F.layout === 'split') {
        if (!F.src2) { warn(c.id + ': layout "split" needs src2'); return; }
        const sp2 = F.speed2 == null ? (F.speed == null ? 1 : +F.speed) : +F.speed2, in2 = +F.in2_s || 0;
        const k2 = { id: c.id + '~2', of: c.id, track: 'V' + (tr + 1), kind: 'footage', mode: 'footage', label: 'split: ' + fname(F.src2), ...pictureTimes(a, b) };
        Object.assign(k2, mediaOf(F.src2, in2, sp2, c.source2_id != null ? c.source2_id : c.clip2 && c.clip2.src_id, c.source2_in_s, c.source2_out_s, c.clip2));
        k2.fx = [motion(F, true, panelOf(F, 1))]; if (F.opacity2 !== undefined) k2.fx.push({ type: 'opacity', value: F.opacity2 });
        Object.assign(k2, clean({ scene: c.scene_id, chapter: c.chapter }), { owner: clean({ file: files.plan, list: 'cuts', id: c.id, part: 2, via: planVia }) });
        clips.push(withRec(clean(k2), c));
      }
    });
    const maxV = Math.max(8, ...clips.map((k) => +k.track.slice(1)));

    // ---- graphics (G1): chapter cards, then the motion-graphics plan's entries
    (plan.chapter_cards || []).forEach((card, i) => {   // a card without id (older plans) is named card-<chapter> (else card-<n>); its owner then says its index
      if (!card) return;
      const a = +card.start_s, b = +card.end_s + (+card.hold_after_s || 0), id = card.id != null ? card.id : 'card-' + (card.chapter != null ? card.chapter : i + 1);
      clips.push(withRec(clean({ id, track: 'G1', kind: 'card', label: 'Chapter ' + (card.number != null ? card.number : '') + (card.title ? ': ' + card.title : ''), ...pictureTimes(a, b),
        number: card.number, title: card.title, chapter: card.chapter, owner: clean({ file: files.plan, list: 'chapter_cards', id: card.id != null ? card.id : undefined, index: card.id != null ? undefined : i, via: planVia }) }), card));
    });
    for (const e of (inp.graphics && inp.graphics.entries) || []) {
      if (!e || e.id == null) continue;
      const a = +e.start_s, b = +e.end_s, s = slots[e.id] || {}, pre = +s.pre || 0, post = +s.post || 0;
      clips.push(withRec(clean({ id: e.id, track: 'G1', kind: 'graphic', role: e.kind || 'overlay', layer: e.layer, label: e.id + ' ' + (e.phrase || e.describe || ''), ...pictureTimes(a, b),
        window: pre || post ? pictureTimes(a - pre, b + post) : undefined, backdrop: s.backdrop ? true : undefined, describe: e.describe, beats: (e.beats || []).map((x) => +x.at), file: e.file,
        anchor: e.para != null ? { word: String(e.para) + (e.word != null ? ':' + e.word : '') } : undefined, owner: { file: files.graphics, list: 'entries', id: e.id } }), e));
    }

    // ---- sound (A tracks): the clip list, or the narration master as one clip
    const tracks = [{ id: 'V1', kind: 'video', role: 'base' }];
    for (let n = 2; n <= maxV; n++) tracks.push({ id: 'V' + n, kind: 'video' });
    tracks.push({ id: 'G1', kind: 'graphics' });
    const aTrack = new Map(); ROLES.forEach((r, i) => aTrack.set(r, { id: 'A' + (i + 1), kind: 'audio', role: r }));
    const master = cfg.narration || (plan.narration && plan.narration.file) || null;
    let duration = fin(plan.narration && plan.narration.duration_s) ? +plan.narration.duration_s : audioDoc && fin(audioDoc.duration_s) ? +audioDoc.duration_s : 0;
    if (audioDoc) {
      const via = files.audioOverrides;
      for (const t of audioDoc.tracks) {
        if (!t || !t.id) continue;
        let T = aTrack.get(t.id); if (!T) { T = { id: 'A' + (aTrack.size + 1), kind: 'audio', role: t.id }; aTrack.set(t.id, T); }
        Object.assign(T, clean({ key: t.id, label: t.label, gain_db: +t.gain_db || 0, mute: t.mute ? true : undefined, stem: t.stem, subtype: t.subtype, limiter: t.limiter, envelopes: t.envelopes && t.envelopes.length ? t.envelopes : undefined }));
        for (const c of t.clips || []) {
          if (!c || c.id == null) continue;
          const L = c.link || {}, linked = L.cut != null && fin(L.offset_s), cut = linked ? cutById.get(String(L.cut)) : null;
          let a = +c.start_s;
          if (linked && !cut) warn('sound clip ' + c.id + ': its cut ' + L.cut + ' is not in the plan (placed where the clip list says)');
          if (cut) { a = Math.round((+cut.start_s + +L.offset_s) * sr) / sr; if (Math.abs(a - +c.start_s) * sr > 0.5) warn('sound clip ' + c.id + ': the plan places it at ' + a + ' s, the clip list at ' + c.start_s + ' s (the clip list is older than the plan)'); }
          const in_s = +c.in_s || 0, out_s = +c.out_s, src = (audioDoc.sources || {})[c.src] || {};
          const k = { id: c.id, track: T.id, kind: 'audio', label: c.label || c.id, start_s: a, end_s: a + (out_s - in_s), start_n: Math.round(a * sr), in_n: Math.round(in_s * sr), len_n: Math.round(out_s * sr) - Math.round(in_s * sr),
            source: clean({ id: c.src, path: src.path, url: src.url, in_s, out_s, speed: 1 }),
            audio: clean({ gain_db: +c.gain_db || 0, fade_in_s: fin(c.fade_in_s) ? +c.fade_in_s : undefined, fade_out_s: fin(c.fade_out_s) ? +c.fade_out_s : undefined, fade_shape: c.fade_shape, pan: fin(c.pan) ? +c.pan : undefined, mute: c.mute ? true : undefined, tags: c.tags && c.tags.length ? c.tags : undefined }) };
          if (cut) { const g = 'L-' + L.cut; (links[g] || (links[g] = [String(L.cut)])).push(c.id); k.link = g; k.anchor = { clip: String(L.cut), offset_s: +L.offset_s }; }
          k.owner = clean({ file: files.audio, list: 'tracks.' + t.id + '.clips', id: c.id, via });
          clips.push(withRec(k, c));
        }
      }
    } else if (master && duration > 0) {
      clips.push(withRec({ id: 'A1-master', track: 'A1', kind: 'audio', label: 'narration master', start_s: 0, end_s: duration, start_n: 0, in_n: 0, len_n: Math.round(duration * sr),
        source: { id: 'master', path: master, in_s: 0, out_s: duration, speed: 1 }, audio: { gain_db: 0 }, owner: clean({ file: files.config, list: 'narration', id: 'narration' }) }, null));
    }
    for (const T of aTrack.values()) tracks.push(T);
    for (const g in links) { const v = clips.find((k) => k.id === links[g][0] && k.track[0] === 'V'); if (v) v.link = g; }
    if (!(duration > 0)) duration = Math.max(0, ...clips.map((k) => k.end_s).filter(Number.isFinite));

    // ---- markers: scenes, chapters, spaces, notes
    const chapters = new Map();
    for (const s of plan.scenes || []) {
      markers.push(clean({ id: s.id, kind: 'scene', label: s.title || s.id, ...pictureTimes(+s.start_s, +s.end_s), chapter: s.chapter }));
      if (s.chapter != null) { const ch = chapters.get(s.chapter); if (ch) ch.end_s = Math.max(ch.end_s, +s.end_s); else chapters.set(s.chapter, { id: String(s.chapter), start_s: +s.start_s, end_s: +s.end_s, title: s.title }); }
    }
    for (const ch of chapters.values()) {
      const card = (plan.chapter_cards || []).find((x) => x && x.chapter === ch.id);
      markers.push({ id: ch.id, kind: 'chapter', label: (card && card.title) || ch.title || ch.id, ...pictureTimes(ch.start_s, ch.end_s) });
    }
    for (const s of plan.spaces || []) if (s && fin(s.start_s)) markers.push(clean({ id: s.id, kind: 'space', role: s.kind, label: s.id + (s.kind ? ' ' + s.kind : ''), ...pictureTimes(+s.start_s, fin(s.end_s) ? +s.end_s : +s.start_s), para: s.para }));
    for (const n of (inp.notes && inp.notes.notes) || []) {
      if (!n || !fin(n.start_s)) continue;
      const thread = Array.isArray(n.thread) ? n.thread : n.reply ? [{ by: n.done_by || 'Agent', text: n.reply, at: n.done_at || n.created, done: true }] : [];
      markers.push(clean({ id: n.id, kind: 'note', label: n.text, start_s: +n.start_s, end_s: fin(n.end_s) ? +n.end_s : null, start_f: frameAt(+n.start_s, fps), status: n.status, result: n.result, by: n.by, created: n.created, thread, owner: { file: files.notes, list: 'notes', id: n.id } }));
    }
    const KO = { scene: 0, chapter: 1, space: 2, note: 3 };
    markers.sort((x, y) => x.start_s - y.start_s || KO[x.kind] - KO[y.kind]);

    // ---- order + checks the player relies on
    clips.sort((x, y) => x.start_s - y.start_s);   // stable: equal starts keep the input order
    const seen = new Set(); for (const k of clips) { if (seen.has(k.id)) warn('clip id ' + k.id + ' is used twice'); seen.add(k.id); }
    const v1 = clips.filter((k) => k.track === 'V1' && !k.of);
    for (let i = 1; i < v1.length; i++) if (v1[i].start_s < v1[i - 1].end_s) warn('V1 cuts overlap: ' + v1[i - 1].id + ' and ' + v1[i].id);

    return { schema: SCHEMA, id: inp.id || plan.title || cfg.title || 'sequence', w: +cfg.width || 1920, h: +cfg.height || 1080, fps, sample_rate: sr,
      duration_s: duration, duration_f: Math.ceil(duration * fps - fps * 0.0000005 - 1e-9), base: inp.base || null, files, cues: plan.cues || null,
      master: { path: master, clips: !!audioDoc }, tracks, clips, markers, links, warnings };
  }

  /** what the live player decodes for a footage clip today: the per-cut proxy when there is one, else the source */
  function playable(k) {
    if (!k || !k.source) return null;
    return k.proxy ? { path: k.proxy.path, in_s: k.proxy.in_s, speed: k.source.speed } : { path: k.source.path, in_s: k.source.in_s, speed: k.source.speed };
  }
  const mediaTime = (k, t) => { const p = playable(k); return p ? p.in_s + (t - k.start_s) * p.speed : null; };
  const clipsAt = (seq, t, track) => seq.clips.filter((k) => (!track || k.track === track) && k.start_s <= t && t < k.end_s);

  /** Node only: the model of <video> or <video>/animation, its files found as the player (plan, audio-timeline.json) and Launchpad (graphics plan, notes) find them */
  function load(dir, opts) {
    opts = opts || {};
    const fs = require('fs'), path = require('path'), fwd = (p) => (p ? String(p).replace(/\\/g, '/') : p);
    let app = path.resolve(dir);
    if (!fs.existsSync(path.join(app, 'player.config.js')) && fs.existsSync(path.join(app, 'animation', 'player.config.js'))) app = path.join(app, 'animation');
    const video = path.dirname(app), cfgFile = path.join(app, 'player.config.js');
    const json = (f) => { if (!f || !fs.existsSync(f)) return null; try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { throw new Error(f + ': ' + e.message); } };
    let cfg = {};
    if (fs.existsSync(cfgFile)) { const w = {}; new Function('window', fs.readFileSync(cfgFile, 'utf8'))(w); cfg = w.CANVAS_PLAYER || {}; }
    const planFile = path.resolve(app, cfg.plan || 'plan.json'), audioFile = path.join(app, 'audio-timeline.json');
    let gfxFile = cfg.graphicsPlan ? path.resolve(app, cfg.graphicsPlan) : null;
    if (!gfxFile) { const d = path.join(video, 'storyboard', 'edit'); try { const f = fs.readdirSync(d).filter((n) => /motion-graphics-plan.*\.json$/i.test(n)).sort().pop(); if (f) gfxFile = path.join(d, f); } catch (e) { /* none */ } }
    const notesFile = path.join(path.dirname(planFile), 'edit-notes.json'), sourcesFile = path.join(video, 'storyboard', 'footage', 'sources.json');
    const audio = json(audioFile), have = (f) => (fs.existsSync(f) ? fwd(f) : undefined);
    return build({ plan: json(planFile) || {}, audio, graphics: json(gfxFile), notes: json(notesFile), sources: json(sourcesFile), config: cfg, slots: opts.slots, id: opts.id, base: fwd(app),
      files: clean({ config: have(cfgFile), plan: fwd(planFile), audio: audio ? fwd(audioFile) : undefined, graphics: gfxFile ? fwd(gfxFile) : undefined, notes: fwd(notesFile), sources: have(sourcesFile),
        planOverrides: fwd(path.join(path.dirname(planFile), 'editor-overrides.json')), audioOverrides: fwd(path.join(path.dirname(planFile), 'audio-overrides.json')) }) });
  }

  return { SCHEMA, build, load, frameAt, snap, playable, mediaTime, clipsAt, spec, isFootage };
});
