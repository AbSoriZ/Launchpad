import {videoFormat} from '/shared/format.mjs';
// The video editor: the Video step of a project and the app-level Editor (#/editor, any workspace video or an empty edit).
// Simple mode = the canvas player as it is. Edit mode = the same picture, a timeline of tracks under it, the selected clip /
// the notes on the right, and the footage in the app's drawer (drawer.js, the ☰ in the top bar). Every change is a command sent to the server
// (lib/editor.mjs run), the same commands the MCP tools use; the page redraws from the files whenever they change.
import { dismissPopover, mac, shortcut, saveAsDialog, formatPicker, field, btn, h, mount, toast, popover, promptDialog, dialog, confirmDialog } from './ui.js';
import { linkMedia } from './transfer.js';
import { S, api, refreshApp, flushSave, savePrefs, keepPlace, takePlace } from './state.js';
import { trustProject, exportDialog, exportProblem, problemPanel, clock, doneText, runningText } from './export.js';   // the export card's time wording, shared with the bar's chip
import { aiChip, askRange, askClip, noteAi, answerAll, noteThread } from './editor-ai.js';   // the link to the AI that edits the video (chip, Ask AI buttons, the line on each note)
import { addDrawerPart, setDrawer, drawerOpen, refreshDrawer } from './drawer.js';   // the app's drawer: the footage is the editor's part of it

if (!document.getElementById('editor-css')) document.head.append(h('link', { id: 'editor-css', rel: 'stylesheet', href: '/css/editor.css' }));

const P = () => (S.prefs.editor ||= { mode: 'edit', zoom: 20, snap: true, nav: false, done: false });
const ICON = {
  export: 'M12 4v11 M7 11l5 5 5-5 M5 20h14', folder: 'M3 6h6l2 2h10v11H3z', pack: 'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10',
  keys: 'M3 7h18v10H3z M7 11v.01 M11 11v.01 M15 11v.01 M8 14h8',
  back5: 'M11 6l-7 6 7 6z M20 6l-7 6 7 6z', fwd5: 'M13 6l7 6-7 6z M4 6l7 6-7 6z', stepb: 'M17 5l-9 7 9 7z M6 5v14', stepf: 'M7 5l9 7-9 7z M18 5v14', full: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5', unfull: 'M9 4v5H4 M15 4v5h5 M9 20v-5H4 M15 20v-5h5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 100 6 3 3 0 000-6z', eyeOff: 'M3 3l18 18 M10.6 5.2A10 10 0 0122 12a15 15 0 01-3.2 4 M6.3 6.4A15 15 0 002 12s4 7 10 7a9.500 9.500 0 004-.9 M9.900 9.900a3 3 0 004.200 4.200',
  vol: 'M4 9v6h4l5 4V5L8 9z M16.500 8.500a5 5 0 010 7', mute: 'M4 9v6h4l5 4V5L8 9z M17 9.500l5 5 M22 9.500l-5 5', lock: 'M6 11h12v9H6z M8.500 11V8a3.500 3.500 0 017 0v3', unlock: 'M6 11h12v9H6z M8.500 11V8a3.500 3.500 0 016.800-1',
  arrow: 'M5 3l13 9-6 1.500L9 20z', selfwd: 'M4 4v16 M8 7l5 5-5 5 M14 7l5 5-5 5', selback: 'M20 4v16 M16 7l-5 5 5 5 M10 7l-5 5 5 5', razor: 'M4 20L20 4 M14 4h6v6 M4 14l6 6', magnet: 'M5 4v8a7 7 0 0014 0V4h-4v8a3 3 0 01-6 0V4z M5 8h4 M15 8h4', undo: 'M8 5L4 9l4 4 M4 9h10a5 5 0 010 10h-3', redo: 'M16 5l4 4-4 4 M20 9H10a5 5 0 000 10h3',
  flag: 'M5 21V4 M5 5h12l-2.500 4L17 13H5', play: 'M7 4l13 8-13 8z', pause: 'M7 4h3.500v16H7z M13.500 4H17v16h-3.500z', film: 'M4 4h16v16H4z M8 4v16 M16 4v16 M4 9h4 M4 15h4 M16 9h4 M16 15h4', steps: 'M4 6h16 M4 12h16 M4 18h16',
  refresh: 'M20 11a8 8 0 10-2.300 5.700 M20 4v7h-7', info: 'M12 3a9 9 0 100 18 9 9 0 000-18z M12 11v6 M12 7.500v.500', link: 'M10 14a4 4 0 005.700 0l3-3a4 4 0 00-5.700-5.700l-1 1 M14 10a4 4 0 00-5.700 0l-3 3a4 4 0 005.700 5.700l1-1',
  ripple: 'M9 4v16 M13 12h8 M18 9l3 3-3 3 M4 8l3 4-3 4', roll: 'M12 4v16 M3 12h6 M15 12h6 M6 9l-3 3 3 3 M18 9l3 3-3 3', slide: 'M4 5v14 M20 5v14 M8 9h8v6H8z M11 12h-6 M13 12h6', slip: 'M5 6h14v12H5z M9 12h6 M11 10l-2 2 2 2 M13 10l2 2-2 2',
  syncLock: 'M4 7h16 M4 17h16 M9 7v10 M15 7v10', menu: 'M4 6h16 M4 12h16 M4 18h16', target: 'M12 3a9 9 0 100 18 9 9 0 000-18z M12 8.500a3.500 3.500 0 100 7 3.500 3.500 0 000-7z',
  x: 'M6 6l12 12 M18 6L6 18', plus: 'M12 5v14 M5 12h14', fit: 'M4 12h16 M4 12l4-4 M4 12l4 4 M20 12l-4-4 M20 12l-4 4', check: 'M5 12.500l4.500 4.500L19 7.500', trash: 'M5 7h14 M9 7V4h6v3 M7 7l1 13h8l1-13', warn: 'M12 3l10 18H2z M12 10v5 M12 18v.500', chevron: 'M6 9l6 6 6-6', markIn: 'M10 4H6v16h4 M13 12h7', markOut: 'M14 4h4v16h-4 M4 12h7',
  clearIO: 'M9 4H5v16h4 M15 4h4v16h-4 M9.500 9.500l5 5 M14.500 9.500l-5 5', insert: 'M12 3v8 M9 8l3 3 3-3 M3 14h6v6H3z M15 14h6v6h-6z', overwrite: 'M12 3v7 M9 7l3 3 3-3 M4 13h16v7H4z',
  av: 'M4 3h16v10H4z M5 17v3 M9 16v5 M13 17.500v2 M17 16v5', pic: 'M4 5h16v14H4z M10 9l5 3-5 3z', snd: 'M4 10v4 M8 7v10 M12 4v16 M16 7v10 M20 10v4', copy: 'M9 9h11v11H9z M5 15H4V4h11v1', paste: 'M8 4h8v3H8z M6 5H4v16h16V5h-2 M9 13h6 M9 17h4', reset: 'M3 4v6h6 M3.5 15a8.5 8.5 0 1 0 2-8.9L3 10', chevL: 'M15 6l-6 6 6 6', chevR: 'M9 6l6 6-6 6',
    fxX: 'M3 12h18 M7 8l-4 4 4 4 M17 8l4 4-4 4', fxY: 'M12 3v18 M8 7l4-4 4 4 M8 17l4 4 4-4', fxScale: 'M4 14v6h6 M20 10V4h-6 M4 20l7-7 M20 4l-7 7',
    fxOpacity: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 3v18 M12 7h7 M12 11h9 M12 15h8', fxZoom: 'M10 4a6 6 0 1 0 0 12a6 6 0 1 0 0-12z M14.5 14.5L20 20 M10 7.5v5 M7.5 10h5',
    fxPush: 'M4 4h16v16H4z M8 8h8v8H8z M4 4l4 4 M20 4l-4 4 M4 20l4-4 M20 20l-4-4', fxMove: 'M12 3v18 M3 12h18 M9 6l3-3 3 3 M9 18l3 3 3-3 M6 9l-3 3 3 3 M18 9l3 3-3 3',
    fxCrop: 'M6 2v16h16 M2 6h16v16', fxCropL: 'M4 4h16v16H4z M8 4v16', fxCropR: 'M4 4h16v16H4z M16 4v16', fxCropT: 'M4 4h16v16H4z M4 8h16', fxCropB: 'M4 4h16v16H4z M4 16h16',
    fxBright: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4',
    fxContrast: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 3a9 9 0 0 1 0 18z', fxSat: 'M12 3c3 4 6 7.5 6 11a6 6 0 0 1-12 0c0-3.5 3-7 6-11z',
    fxHue: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 3v9 M12 12l7.8 4.5 M12 12l-7.8 4.5', fxGray: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 3v18 M12 6h6 M12 9h8 M12 12h9 M12 15h8 M12 18h6',
    fxSepia: 'M3 5h18v14H3z M3 15l5-5 4 4 3-3 6 6 M16 8.5h.01', fxInvert: 'M4 4h16v16H4z M4 20L20 4 M12 4v8 M4 12h8', fxColor: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 2-2s-1-2 0-3h2a5 5 0 0 0 5-5c0-4.4-4-8-9-8z M7.5 11.5h.01 M10 7.5h.01 M14.5 7.5h.01',
    fxSpeed: 'M12 13l4-4 M4 17a9 9 0 1 1 16 0 M12 13a1 1 0 1 0 0 .01', fxIn: 'M9 4H5v16h4 M13 12h8 M17 8l4 4-4 4', fxTime: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 7v5l3 3', fxGain: 'M4 15h3l5 4V5L7 9H4z M16 9l4-4 M16 15l4 4 M17 12h4', fxPan: 'M3 12h18 M7 8l-4 4 4 4 M17 8l4 4-4 4 M12 9v6', fxFade: 'M3 19L10 6h4l7 13', fxFadeIn: 'M3 19L12 5h9', fxFadeOut: 'M3 5h9l9 14', fxClip: 'M3 5h18v14H3z M7 5v14 M17 5v14 M3 9h4 M3 15h4 M17 9h4 M17 15h4', pin: 'M9 4h6 M10 4v6l-3 4h10l-3-4V4 M12 14v6',
  detach: 'M14 4h6v6 M20 4l-8 8 M18 14v6H4V6h6', unlink: 'M9 15l-2 2a3 3 0 01-4-4l3-3 M15 9l2-2a3 3 0 014 4l-3 3 M8 4v3 M4 8h3 M16 20v-3 M20 16h-3', sync: 'M4 12a8 8 0 0114-5 M20 12a8 8 0 01-14 5 M18 3v4h-4 M6 21v-4h4', gap: 'M3 5h4v14H3z M17 5h4v14h-4z M9 10l2 2-2 2 M15 10l-2 2 2 2', blade: 'M7 2h10v20H7z M12 6v12 M7 10h2 M15 10h2 M7 14h2 M15 14h2', dock: 'M4 4h16v16H4z M14 10H9V5 M9 10l7-6',
};
// the mouse cursor is the active tool over the tracks: its toolbar icon, white with a dark outline (hotspot at the icon's centre).
// Select is the plain arrow (edges: trim arrows); a clip being dragged shows the closed hand; a locked track shows "not allowed".
(function toolCursors() {
  if (document.getElementById('ed-tool-cursors')) return;
  const cur = (name) => { const d = ICON[name], svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke-linecap='round' stroke-linejoin='round'><path d='${d}' stroke='#000' stroke-width='4.2'/><path d='${d}' stroke='#fff' stroke-width='2'/></svg>`; return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, crosshair`; };
  const rows = (tool, gfx) => { const r = `.ed[data-tool="${tool}"] .tl-rows .tl-row${gfx ? '' : ':not(.k-graphics)'}`; return [r, r + ' .clip', r + ' .clip::before', r + ' .clip::after', r + ' .clip *'].join(', '); };
  const css = [
    `.ed[data-tool="select"] .tl-rows .tl-row, .ed[data-tool="select"] .tl-rows .clip { cursor: default; }`,
    ...[['ripple', 1], ['roll', 1], ['slip', 1], ['slide', 0], ['razor', 0], ['fwd', 1], ['back', 1]].map(([t, gfx]) => `${rows(t, gfx)} { cursor: ${cur({ razor: 'blade', fwd: 'selfwd', back: 'selback' }[t] || t)}; }`),   // the razor: a blade whose slot marks the cut
    `.ed .tl-rows .clip.dragging, .ed .tl-rows .clip.dragging::before, .ed .tl-rows .clip.dragging::after, .ed .tl-rows .clip.dragging * { cursor: grabbing !important; }`,
    `.ed .tl-rows .tl-row.locked, .ed .tl-rows .tl-row.locked .clip, .ed .tl-rows .tl-row.locked .clip::before, .ed .tl-rows .tl-row.locked .clip::after { cursor: not-allowed !important; }`,
  ].join('\n');
  const s = document.createElement('style'); s.id = 'ed-tool-cursors'; s.textContent = css; document.head.append(s);
})();
function ic(name, size = 15) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  svg.classList.add('icon'); p.setAttribute('d', ICON[name]); svg.append(p); return svg;
}
const tc = (t, fps = 30) => { t = Math.max(0, t); const f = Math.round(t * fps), s = Math.floor(f / fps); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${String(f % fps).padStart(2, '0')}`; };
const short = (t) => { t = Math.max(0, Math.round(t)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
let timelineClipboard = null;
const TRACK_H = { video: 56, graphics: 44, audio: 44 };
const ROW_OF = (el) => el?.closest?.('.tl-row');
const NOTE_HINT = 'Drag here to leave a note over a stretch · click for a note at one point';

// ---------- the two ways in ----------
/** The Video step of the open project. */
export function videoStep() {
  const root = h('div.ed-host', { dataset: { videoFor: S.project.id } }, h('div.ed-wait', 'Opening the video…'));
  api.post('/api/editor', { projectId: S.project.id }).then((r) => { if (root.isConnected) mountEditor(root, r.id, { project: true }); }).catch((err) => mount(root, h('div.ed-wait', err.message)));
  return root;
}
/** The app-level Editor: a picker when no edit is chosen, else the editor on that edit. */
export function editorPage(id) {
  const root = h('div.ed-host', { dataset: { editorFor: id || '' } });
  if (id) mountEditor(root, id, { project: false }); else picker(root);
  return root;
}
async function picker(root) {
  mount(root, h('div.ed-wait', 'Loading…'));
  let edits, wsp;
  try { [edits, wsp] = await Promise.all([api.get('/api/editor'), api.get('/api/workspace')]); } catch (err) { return mount(root, h('div.ed-wait', err.message)); }
  const open = async (body) => { try { const r = await api.post('/api/editor', body); location.hash = '#/editor/' + r.id; } catch (err) { toast(err.message, 'bad'); } };
  function emptyEdit(){
    const format=formatPicker(), name=h('input',{type:'text',maxLength:120,placeholder:'Untitled edit'});
    const create=()=>{d.close(); open({name:name.value.trim()||'Untitled edit',...format.value()});};
    const d=dialog({title:'New empty timeline'},h('form.form',{onsubmit:e=>{e.preventDefault();create();}},field('Name',name),format.el,h('div.dialog-actions',btn('Create',create,{kind:'primary'}))));
  }
  const filter = h('input', { type: 'search', placeholder: 'Find a video', oninput: () => draw() }), list = h('div.ed-pick-list');
  const known = new Map(edits.edits.filter((e) => e.videoDir && !e.branch).map((e) => [e.videoDir.toLowerCase(), e]));
  const draw = () => {
    const q = filter.value.trim().toLowerCase(), rows = [];
    for (const e of edits.edits.filter((x) => (x.kind === 'own' || x.branch) && x.name.toLowerCase().includes(q))) rows.push(h('button.ed-pick', { type: 'button', onclick: () => (location.hash = '#/editor/' + e.id) }, ic('film'), h('span.grow.ellipsis', e.name), h('small.muted', e.branch ? 'Launchpad project' : videoFormat(e.videoFormat).ratio), e.openNotes > 0 && h('span.badge', e.openNotes)));
    for (const c of wsp.channels) for (const v of c.videos) {
      if (q && !(v.title + ' ' + v.name + ' ' + c.name).toLowerCase().includes(q)) continue;
      const e = known.get(v.dir.toLowerCase());
      rows.push(h('button.ed-pick', { type: 'button', onclick: () => open({ videoDir: v.dir }) }, ic('film'), h('span.grow.ellipsis', v.title), h('small.muted.ellipsis', c.name), e?.openNotes > 0 && h('span.badge', { title: 'Open notes' }, e.openNotes)));
    }
    mount(list, rows.length ? rows : h('p.muted', 'Nothing matches.'));
  };
  mount(root, h('div.ed-picker', h('div.row', h('h1', 'Editor'), h('span.spacer'), filter, h('button.btn.primary', { type: 'button', title: 'Start a timeline without media', onclick: emptyEdit }, ic('plus'), 'Empty timeline')), list));
  draw();
}

// ---------- the editor ----------
function mountEditor(root, id, { project }) {
  const pf = P(); delete pf.media; if (pf.split) delete pf.split.media;   // the footage drawer starts closed every time (no saved open state, no width)
  const ST = { id, mode: pf.mode, doc: null, sel: null, tool: 'select', t: 0, playing: false, range: null, locks: {}, source: null, peaks: {}, drag: null, plan: null, mediaQ: '', media: null, solo: {}, amap: new Map(), alinks: new Map(), aslip: null };
  const $bar = h('div.ed-bar'), $media = h('aside.ed-media'), $stage = h('div.ed-stage'), $side = h('aside.ed-side'), $tl = h('div.ed-tl');
  // the source monitor: its own panel left of the program (Premiere's source | program); the keys act on it while the mouse is over it
  const $source = h('section.ed-src', { hidden: true, 'aria-label': 'Source monitor' });
  $source.addEventListener('pointerenter', () => { ST.overSrc = true; }); $source.addEventListener('pointerleave', () => { ST.overSrc = false; });
  const pops = {};   // the monitors in their own window: 'source' | 'program' -> { w, quiet } (popPanel)
  // FAST SCRUB: a footage clip the player has not loaded yet shows
  // the timeline's own still of that moment (the filmstrip's cached 256 px frame, 0.5 s steps) over the player until the player's real frame for it is there, as Premiere
  // shows a low-res frame while it catches up. Paused only; the real frame replaces it within a few hundred ms of the playhead stopping.
  const $scrubPic = h('img.ed-scrubpic', { alt: '', hidden: true });
  let scrubWant = null, scrubLoop = 0, scrubAt = 0, scrubShown = 0;
  const scrubReady = (t) => { try { const f = W()?.CP?.footage; return !f || !!f.readyAt(t); } catch { return true; } };
  function scrubPicAt(t) {
    if (ST.playing || ST.rate || !ST.doc) { scrubWant = null; $scrubPic.hidden = true; return; }
    const k = ST.doc.clips.filter((c) => /^v\d/.test(c.track) && c.kind === 'footage' && c.src && !c.of && c.start_s <= t + 1e-4 && c.end_s > t && !((c.fields || {}).scale < 1) && !((c.fields || {}).opacity < 1))
      .sort((a, b) => b.track.localeCompare(a.track, undefined, { numeric: true }))[0];
    if (!k) { scrubWant = null; $scrubPic.hidden = true; return; }
    const sp = k.speed == null ? 1 : +k.speed; let mt = Math.max(0, (+k.in_s || 0) + (t - k.start_s) * sp);
    const el = $rows.querySelector(`.clip.k-footage[data-id="${CSS.escape(k.id)}"]`);   // the filmstrip tile under t: its still is already in the browser's cache
    if (el) { const hh = Math.max(8, el.clientHeight), tw = Math.max(12, Math.round(hh * 16 / 9)), w = parseFloat(el.style.width) || 0, i = Math.max(0, Math.floor(X(t - k.start_s) / tw)), at = (i * tw + Math.min(w, (i + 1) * tw)) / 2; mt = Math.max(0, (+k.in_s || 0) + T(at) * sp); }
    const url = `/api/editor/${id}/thumb?file=${encodeURIComponent(k.src)}&t=${Math.round(mt * 2) / 2}`;
    scrubWant = t; scrubAt = performance.now();
    if (scrubReady(t)) { $scrubPic.hidden = true; return; }
    if ($scrubPic.dataset.url !== url) { $scrubPic.dataset.url = url; const im = new Image(), asked = performance.now(); im.onload = () => { if (scrubWant != null && !scrubReady(scrubWant) && asked >= scrubShown) { scrubShown = asked; $scrubPic.src = url; $scrubPic.hidden = false; } }; im.src = url; }   // the newest still that arrived, never an older one over it
    if (!scrubLoop) { const tick = () => { if (scrubWant == null || scrubReady(scrubWant) || performance.now() - scrubAt > 1500) { $scrubPic.hidden = true; scrubLoop = 0; return; } scrubLoop = requestAnimationFrame(tick); }; scrubLoop = requestAnimationFrame(tick); }   // gone once the real frame is there (or 1.5 s after the playhead stopped)
  }
  const frame = h('iframe.ed-frame', { 'aria-label': 'Player', allow: 'autoplay; fullscreen', allowFullscreen: true }), $shield = h('div.ed-shield', { onclick: () => shuttle(ST.rate || ST.playing ? 0 : 1) });
  // the bar over the picture (Edit mode): back 5 s, a frame back, play, a frame on, forward 5 s, the time, fullscreen. It shows while the
  // mouse moves over the picture and fades a moment after it stops or leaves. Every button drives the editor's own playhead and shuttle.
  const hudBtn = (icon, title, fn) => h('button.ed-hud-btn', { type: 'button', title, 'aria-label': title, onclick: (e) => { e.stopPropagation(); fn(); wake(); } }, ic(icon, 18));
  const stepFrames = (n) => { if (!ST.doc) return; shuttle(0); seek(frameTime(n)); placeHead(); reveal(); };
  const jump = (dt) => { if (!ST.doc) return; shuttle(0); seek(clamp(ST.t + dt, 0, ST.doc.duration)); placeHead(); reveal(); };
  const fsDoc = () => $stage.ownerDocument;   // the picture may be in its own window
  const toggleFull = () => { const d = fsDoc(); if (d.fullscreenElement) d.exitFullscreen(); else $stage.requestFullscreen?.().catch((err) => toast(err.message, 'bad')); };
  const $hudPlay = hudBtn('play', 'Play / pause (Space)', () => shuttle(ST.rate || ST.playing ? 0 : 1)), $hudFull = hudBtn('full', 'Fullscreen (F)', toggleFull), $hudTc = h('span.ed-tc'), $seekFill = h('i');
  // fast forward: each click doubles the speed, x2 -> x4 -> x8 -> x2; Space or K stops (the speed shows beside the time while it runs)
  const ffNext = () => (ST.rate >= 2 && ST.rate < 8 ? ST.rate * 2 : 2);
  const $hudFf = hudBtn('fwd5', 'Fast forward x2', () => shuttle(ffNext())), $hudRate = h('span.ed-hud-rate', { hidden: true });
  const $hudPop = hudBtn('detach', 'Open the program monitor in its own window', () => togglePop('program'));
  const $seek = h('div.ed-seek', { title: 'Click or drag to move through the video', onclick: (e) => e.stopPropagation(), onpointerdown: (e) => {
    if (e.button !== 0 || !ST.doc) return; e.preventDefault(); e.stopPropagation(); shuttle(0);
    const to = (ev) => { const r = $seek.getBoundingClientRect(); seek(clamp((ev.clientX - r.left) / r.width, 0, 1) * ST.doc.duration); placeHead(); wake(); };
    $seek.setPointerCapture(e.pointerId); to(e);   // pointer capture: the drag follows the mouse in whichever window the player is (its own window too)
    $seek.onpointermove = (ev) => { if ($seek.hasPointerCapture(ev.pointerId)) to(ev); }; } }, $seekFill);
  const $hud = h('div.ed-hud', { onclick: (e) => e.stopPropagation() }, $seek, h('div.ed-hud-row', hudBtn('back5', 'Back 5 s', () => jump(-5)), hudBtn('stepb', 'One frame back (←)', () => stepFrames(-1)), $hudPlay, hudBtn('stepf', 'One frame on (→)', () => stepFrames(1)), $hudFf, $hudTc, $hudRate, h('span.spacer'), $hudPop, $hudFull));
  let hudTimer = 0, overHud = false;
  function wake() { $stage.classList.add('hud'); clearTimeout(hudTimer); hudTimer = setTimeout(() => { if (!overHud) $stage.classList.remove('hud'); }, 2200); }
  $stage.addEventListener('mousemove', wake); $stage.addEventListener('mouseleave', () => { clearTimeout(hudTimer); hudTimer = setTimeout(() => $stage.classList.remove('hud'), 350); });
  $hud.addEventListener('mouseenter', () => { overHud = true; wake(); }); $hud.addEventListener('mouseleave', () => { overHud = false; wake(); });
  const onFull = () => { const on = fsDoc().fullscreenElement === $stage; mount($hudFull, ic(on ? 'unfull' : 'full', 18)); $hudFull.title = on ? 'Leave fullscreen (Esc, F)' : 'Fullscreen (F)'; if (on) wake(); requestAnimationFrame(() => drawTimeline()); };
  document.addEventListener('fullscreenchange', onFull);
  const syncHud = () => {
    mount($hudPlay, ic(ST.playing || ST.rate ? 'pause' : 'play', 18));
    const ff = ST.rate >= 2; $hudFf.classList.toggle('on', ff); $hudFf.title = ff ? `Fast forward at x${ST.rate}: click for x${ffNext()} (Space or K stops)` : 'Fast forward x2: click again for x4, x8'; $hudFf.setAttribute('aria-label', $hudFf.title);
    $hudRate.hidden = !ST.rate; $hudRate.textContent = ST.rate ? `x${ST.rate}` : '';
  };
  // the player's code changed on disk (template or this video's copy): it reloads at a pause, never mid-play
  const $pstale = h('div.ed-pstale', { hidden: true, role: 'status' }, ic('refresh', 13), h('span', 'Player updated, reloads when paused'));
  const $empty = h('div.ed-empty-timeline', {hidden:true},
    h('span', 'Empty timeline'), btn('Import video', importVideos, {kind:'small'}));
  mount($stage, frame, $scrubPic, $shield, $empty, $hud, $pstale);
  // splitters, as in Premiere: media | picture | side, and the top area over the timeline. Drag to resize, double-click to reset;
  // sizes are remembered and kept inside what the window can hold. Until one is dragged the layout sizes itself.
  const sp = () => (pf.split ||= {});
  const splitter = (key, dir) => h('div.ed-split.' + dir, { title: 'Drag to resize · double-click to reset', dataset: { split: key }, onpointerdown: (e) => {
    if (e.button !== 0) return; e.preventDefault(); const now = performance.now(), sEl = e.currentTarget;
    if (now - (+sEl.dataset.down || 0) < 400) { sEl.dataset.down = 0; delete sp()[key]; savePrefs(); return applySplit(); }   // a double-click: back to the automatic size
    sEl.dataset.down = now; const b = $body.getBoundingClientRect(), all = el.getBoundingClientRect(); el.classList.add('resizing'); e.currentTarget.classList.add('on');
    const s = e.currentTarget, move = (ev) => { if (Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) < 3) return; sEl.dataset.down = 0; const v = key === 'tracks' ? ev.clientX - $tl.getBoundingClientRect().left : key === 'side' ? b.right - ev.clientX : key === 'src' ? ev.clientX - b.left : all.bottom - ev.clientY; sp()[key] = Math.round(v); applySplit(); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); el.classList.remove('resizing'); s.classList.remove('on'); savePrefs(); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); } });
  const $splitSrc = splitter('src', 'v'), $splitSide = splitter('side', 'v');
  const $body = h('div.ed-body', $source, $splitSrc, $stage, $splitSide, $side), $splitTl = splitter('tl', 'h');
  function applySplit() {
    const s = sp(), W = el.clientWidth || window.innerWidth, H = el.clientHeight || window.innerHeight, minStage = 320, edit = ST.mode === 'edit';
    const maxTracks = Math.min(680, Math.max(218, ($tl.clientWidth || W) - 220));
    $tl.style.setProperty('--track-width', clamp(s.tracks ?? 268, 218, maxTracks) + 'px');
    const prog = !pops.program, src = edit && !!ST.source && !pops.source;   // what is docked here (a monitor in its own window gives its space back)
    $source.hidden = !(edit && ST.source); $splitSrc.hidden = !src; $splitSide.hidden = !prog && !src;
    // the side: its dragged width; beside two monitors a fifth of the window; alone (the picture in its own window) all of it
    const side = !prog && !src ? null : s.side != null ? clamp(s.side, 220, Math.max(220, W - minStage - 8)) : src ? clamp(Math.round(W * 0.2), 260, 380) : null, custom = side != null;   // a set width: the picture's area takes what is left and the player keeps its own shape inside it
    $side.style.width = side != null ? side + 'px' : ''; $side.style.flex = side != null ? 'none' : !prog ? '1 1 0' : '';
    $stage.style.flex = custom && edit ? '1 1 0' : ''; $stage.style.maxWidth = custom && edit ? 'none' : '';
    $stage.style.aspectRatio = custom || !edit || !ST.doc ? '' : `${ST.doc.width} / ${ST.doc.height}`;
    if (src) { const sw = s.src != null ? clamp(s.src, 240, Math.max(240, W - (side || 0) - (prog ? minStage : 0) - 12)) : null; $source.style.flex = sw != null ? 'none' : '1 1 0'; $source.style.width = sw != null ? sw + 'px' : ''; }   // the two monitors share the width until the splitter between them is dragged
    refreshDrawer();   // the footage drawer follows the picture and the side panel
    const tl = s.tl != null ? clamp(s.tl, 110, Math.max(110, H - 40 - 260)) : null;
    $tl.style.height = tl != null ? tl + 'px' : ''; $tl.style.maxHeight = tl != null ? 'none' : '';
    paint();
  }
  window.addEventListener('resize', applySplit);
  const el = h('div.ed', { tabindex: -1 }, $bar, $body, $splitTl, $tl);
  mount(root, el); root.__editor = ST;
  // the footage, in Edit mode: the editor's part of the app's drawer. It lies over the picture and the side panel only (as wide as the side
  // panel, wider when that is slim), so the timeline stays in view for a drag from the list onto a track; the source viewer it fills keeps it open.
  const dropFootage = addDrawerPart({ id: 'footage', label: 'Footage', el: $media, order: 10,
    when: () => el.isConnected && ST.mode === 'edit',
    box: () => { const r = $body.getBoundingClientRect(); return { top: r.top, bottom: innerHeight - r.bottom, width: clamp($side.getBoundingClientRect().width || 0, 380, Math.max(380, (el.clientWidth || innerWidth) * 0.6)) }; },
    keep: (t) => $source.contains(t),
    shown: () => { drawMedia(); requestAnimationFrame(() => $media.querySelector('input')?.focus({ preventScroll: true })); } });
  const W = () => frame.contentWindow, PL = () => { try { return W()?.READY ? W().PLAYER : null; } catch { return null; } }, LP = () => { try { return W()?.LP || null; } catch { return null; } };
  let pending = 0, saveErr = '';
  const $io = h('span.ed-io', { hidden: true });   // the in and out times on the bar (drawIO)
  const $save = h('button.btn.small.ed-save', { type: 'button', onclick: () => saveNow() });
  function drawSave() {
    const st = pending ? 'saving' : saveErr ? 'error' : ST.doc?.dirty ? 'dirty' : 'saved'; $save.dataset.state = st;
    $save.title=saveErr || shortcut('Save project (Ctrl+S)');
    mount($save, pending ? 'Editing…' : ST.doc?.dirty ? 'Save *' : 'Save');
  }
  drawSave();
  const run = async (commands, quiet) => {
    pending++; drawSave();
    try { const r = await api.post(`/api/editor/${id}/run`, { commands }); saveErr = ''; pushLive(); await refresh(); if (r?.footage?.length) toast(`More footage for ${r.footage.join(', ')} is being cut from its recording; the player reloads when it is ready`, 'info'); return r; }   // the sound first: the player hears the change while the timeline is read back
    catch (err) { if (!err.status || err.status >= 500) saveErr = err.message; if (!quiet) toast(err.message, 'bad'); drawTimeline(); return null; }
    finally { pending--; drawSave(); }
  };
  /** Save (button, Ctrl+S): commit what is being typed (a note, a transform field), wait for the writes, then read the files back. */
  async function saveNow(as=false) {
    const a = document.activeElement; if (a && el.contains(a) && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) a.blur();
    await new Promise((r) => setTimeout(r, 30)); while (pending) await new Promise((r) => setTimeout(r, 50));
    if(saveErr && !await confirmDialog('The last command failed. Save the changes that reached Launchpad?',{title:'Incomplete edit',ok:'Save'})) return;
    const projectId=project && S.project?.id;
    const options=as ? await saveAsDialog(ST.doc,projectId?S.project.name:ST.doc.name) : {};
    if(!options || !el.isConnected) return;
    try {
      if(as && projectId) await flushSave();
      const result=await api.post('/api/editor/'+(as && projectId?projectId:id)+'/save',options);
      if(result.projectId){await refreshApp(); location.hash='#/p/'+result.projectId+'/video';}
      else if(result.id!==id) location.hash='#/editor/'+result.id; else await refresh();
      toast('Saved '+result.name);
    } catch(err){toast(err.message,'bad');}
  }
  const seek = (t) => {
    const p = PL(), fps = ST.doc?.fps || 30;
    const last = Math.max(0, Math.ceil((ST.doc?.duration || 1) * fps - fps * .0000005 - 1e-9) - 1);
    const time = clamp(Math.round(t * fps), 0, last) / fps;
    if (p) p.seek(time);
    ST.t = time;
    scrubPicAt(time);
  };
  const togglePlay = (on) => { const p = PL(); if (!p) return; const playing = W().CP.playing; if (on ?? !playing) p.play(); else p.pause(); };
  const clipById = (cid) => ST.doc?.clips.find((c) => c.id === cid);
  const selClip = () => (ST.sel?.type === 'clip' ? clipById(ST.sel.id) : null);
  // the sound as clips (a video with animation/audio-timeline.json): its clips, the one selected, the player's live mix
  const AU = () => ST.doc?.audio || null;
  const aclipById = (cid) => ST.amap.get(cid);
  const selA = () => (ST.sel?.type === 'aclip' ? aclipById(ST.sel.id) : null);
  const MIX = () => { try { const w = W(); return w?.CP?.mix || w?.PLAYER?.mix || null; } catch { return null; } };
  /** What goes with the selection (Premiere's link): a cut's game sound, a graphic's SFX; from a sound, its picture. {aids, ids} */
  function linked() {
    const s = ST.sel, out = { aids: [], ids: [] }; if (pf.linkSel === false || s?.solo) return out;   // linked selection off, or one side picked with Alt-click
    if (s?.type === 'clip') out.aids = ST.alinks.get(clipById(s.id)?.of || s.id) || [];
    else if (s?.type === 'aclip') { const a = aclipById(s.id), p = a?.link?.cut || a?.link?.slot; if (p && clipById(p)) out.ids = [p]; }
    return out;
  }
  const atEdgeOf = (e, el) => { const r = el.getBoundingClientRect(), k = Math.min(8, r.width / 3); return e.clientX - r.left < k || r.right - e.clientX < k; };
  /** Trimming one clip's edge: the clips that trim with it, as Premiere: its linked sound or picture (linked selection) and the other clips of a
   *  multi-selection, each whose same edge lines up with it (within a frame). A cut's own game sound follows its cut by itself, so it is left out.
   *  Returns the mates and how far the edge may go (lo, hi: seconds of change) so every one of them can follow. */
  function edgeMates(self, side, sel) {
    const d = ST.doc, fr = 1 / (d.fps || 30), at = (x) => (side === 'l' ? x.start_s : x.end_s), t0 = at(self), mates = []; let lo = -Infinity, hi = Infinity;
    const ids = new Set(sel?.type === 'multi' ? sel.ids : []), aids = new Set(sel?.type === 'multi' ? sel.aids : []), lk = linked();
    for (const x of lk.ids) ids.add(x); for (const x of lk.aids) aids.add(x);
    for (const id of ids) { const c = clipById(id); if (!c || c.id === self.id || c.of || c.track === 'gfx' || ST.locks[c.track] || Math.abs(at(c) - t0) >= fr) continue;
      const o = others(c.track, c.id), prev = o.filter((k) => k.end_s <= c.start_s + 1e-4).pop(), next = o.find((k) => k.start_s >= c.end_s - 1e-4);
      if (side === 'l') { lo = Math.max(lo, (prev ? prev.end_s : 0) - c.start_s, c.src ? -((c.in_s || 0) - (c.room ? c.room[0] : 0)) / (c.speed || 1) : -Infinity); hi = Math.min(hi, c.end_s - c.start_s - 0.1); }
      else { lo = Math.max(lo, -(c.end_s - c.start_s - 0.1)); hi = Math.min(hi, (next ? next.start_s : d.duration) - c.end_s, c.room ? c.start_s + (c.room[1] - (c.in_s || 0)) / (c.speed || 1) - c.end_s : Infinity); }
      mates.push({ k: 'c', it: c, el: $rows.querySelector(`.clip[data-id="${CSS.escape(c.id)}"]`) }); }
    const pics = new Set([self.id, ...mates.map((m) => m.it.id)]);
    for (const id of aids) { const a = aclipById(id); if (!a || a.id === self.id || ST.locks['a:' + a.track] || a.follows && !a.added && pics.has(a.link?.cut) || Math.abs(at(a) - t0) >= fr) continue;
      const len = a.end_s - a.start_s, srcLen = AU().sources[a.src]?.length_s ?? Infinity, row = (AU().clips || []).filter((x) => x.track === a.track && x.id !== a.id);
      const prevE = Math.max(0, ...row.filter((x) => x.end_s <= a.start_s + 1e-4).map((x) => x.end_s)), nextS = Math.min(Infinity, ...row.filter((x) => x.start_s >= a.end_s - 1e-4).map((x) => x.start_s));
      if (side === 'l') { lo = Math.max(lo, prevE - a.start_s, -(a.in_s || 0)); hi = Math.min(hi, len - 0.05); }
      else { lo = Math.max(lo, -(len - 0.05)); hi = Math.min(hi, nextS - a.end_s, srcLen - (a.in_s || 0) - len); }
      mates.push({ k: 'a', it: a, el: $rows.querySelector(`.clip[data-aid="${CSS.escape(a.id)}"]`) }); }
    return { mates, lo, hi };
  }
  /** The mates of an edge drag drawn at their new edge (dt: seconds of change), and their commands. */
  const mateShow = (m, side, dt) => { for (const { it, el } of m.mates) if (el) { const s0 = it.start_s + (side === 'l' ? dt : 0), e0 = it.end_s + (side === 'r' ? dt : 0); el.style.left = X(s0) + 'px'; el.style.width = Math.max(2, X(e0 - s0) - 1) + 'px'; } };
  const mateCmds = (m, side, dt) => m.mates.map(({ k, it }) => ({ op: k === 'c' ? 'trim' : 'audio_trim', clip: it.id, ...(side === 'l' ? { start_s: it.start_s + dt } : { end_s: it.end_s + dt }) }));
  const hasSel = (s) => (s.type === 'multi' ? (s.ids.some(clipById) || s.aids.some(aclipById)) : s.type === 'clip' ? clipById(s.id) : s.type === 'aclip' ? aclipById(s.id) : ST.doc.notes.some((n) => n.id === s.id));

  // ----- loading and live changes -----
  let lastRevs = null, hiddenSig = '';
  let sourceScan = null, sourceKey = '';
  function loadSourceEffects(doc) {
    const key = JSON.stringify(doc.clips.filter(c=>c.src).map(c=>[c.id,c.src]));
    if (!sourceScan || sourceKey !== key) {
      sourceKey = key;
      sourceScan = api.get('/api/editor/' + id + '/source-effects');
    }
    sourceScan.then(({effects})=>{
      if (ST.doc !== doc) return;
      const byId = new Map(effects.map(e=>[e.id,e]));
      for (const c of doc.clips) {
        const entry = byId.get(c.id);
        if (entry && entry.src === c.src) c.sourceEffect = entry.effect;
      }
      for (const node of root.querySelectorAll('.clip[data-id] .clip-name')) {
        const entry = byId.get(node.closest('.clip').dataset.id);
        if (entry && !node.querySelector('.hdr-flag')) node.prepend(h('b.hdr-flag', {title:'HDR → SDR · '+entry.effect.input}, 'HDR · '));
      }
      if (byId.has(ST.sel?.id)) drawSide();
    }).catch(()=>{ if(ST.doc===doc) {sourceScan=null; toast('Could not read the clip color effects', 'bad');} });
  }
  let requested = 0, applied = 0;
  async function refresh() {
    const request = ++requested;
    let doc; try { doc = await api.get('/api/editor/' + id); } catch (err) { if (!ST.doc) mount(root, h('div.ed-wait', err.message)); return; }
    // An earlier poll can arrive after the post-save refresh.
    if (request < applied) return;
    applied = request;
    if (ST.doc && doc.rev === ST.doc.rev && doc.dirty === ST.doc.dirty) return;
    closeCtx();
    const first = !ST.doc; ST.doc = doc; drawSave(); loadSourceEffects(doc);
    const empty = id.startsWith('e_') && !doc.clips.length && !doc.audio?.clips?.length;
    // An empty project needs visible tracks even when the last viewing mode was Simple.
    if (first && empty) ST.mode = 'edit';
    $empty.hidden = !empty;
    ST.amap = new Map((doc.audio?.clips || []).map((c) => [c.id, c])); ST.alinks = new Map();
    for (const c of doc.audio?.clips || []) { const p = c.link?.cut || c.link?.slot; if (p) { if (!ST.alinks.has(p)) ST.alinks.set(p, []); ST.alinks.get(p).push(c.id); } }
    if (ST.sel && !hasSel(ST.sel)) ST.sel = null;
    if (first && doc.needsTrust) trustProject(id, doc.needsTrust).then((ok) => { if (ok) { reloadPlayer(); refresh(); } else toast('This project\'s own titles, subtitles and graphics stay hidden until you trust it. Reopen it to be asked again.'); });
    if (first) setTimeout(checkMedia, 4000);   // once, after the edit has opened
    if (first) { frame.src = doc.player; drawMedia(); syncPops(); if (pf.pop?.program?.on && ST.mode === 'edit') popOut('program', true); applySplit(); }   // back in its own window (its open window is found again by name)
    else if (lastRevs) {
      if (doc.revs.plan !== lastRevs.plan) fetch(doc.player.replace('index.html', 'plan.json'), { cache: 'no-store' }).then((r) => r.json()).then((plan) => LP()?.setPlan(plan)).catch(() => {});
      if (doc.revs.gfx !== lastRevs.gfx) LP()?.reloadGraphics();
      if (doc.audio) pushLive();
    }
    if (first) loadedPlayer = doc.playerRev; else if (doc.playerRev && doc.playerRev !== loadedPlayer) playerStale = doc.playerRev;
    if (doc.footage?.error && doc.footage.error !== footErr) toast(doc.footage.error, 'bad'); footErr = doc.footage?.error || '';
    lastRevs = doc.revs; applyHidden(); drawBar(); drawTimeline(); drawSide();
    if (first && place) restorePlace(place);
  }
  /** The player's live mix takes the sound exactly as the timeline shows it (an edit sounds at once; the generator's clip list follows later). */
  let liveSeq = 0;
  window.__lpSoundError = (why) => toast('A sound is silent: ' + why, 'bad');   // livemix.js: a sound file it cannot load or decode
  window.__lpAudioLive = () => api.get(`/api/editor/${id}/audio-live`);   // a player page that (re)loads starts from this list, not the file on disk (livemix.js)
  let liveRev = '', liveDone = 0;   // the newest list asked for wins; the same list twice is set once
  async function pushLive() { const n = ++liveSeq; try { const m = MIX(); if (!m?.setDoc) return; const doc = await api.get(`/api/editor/${id}/audio-live`); if (doc && n > liveDone && (doc.live_rev !== liveRev || m.doc !== m.__lpDoc)) { liveDone = n; liveRev = doc.live_rev; await m.setDoc(doc); m.__lpDoc = m.doc; } } catch { /* the player keeps its list */ } }
  function applyHidden() {
    const lp = LP(); if (!lp?.ready || !ST.doc) return;
    // sound as clips: a muted track and, with a solo on, every other track are off too (in the live mix when the player has it, else in the stems)
    const au = ST.doc.tracks.filter((t) => t.kind === 'audio'), soloOn = au.some((t) => ST.solo[t.id]), mix = MIX(), hid = { ...ST.doc.hidden }, off = {};
    for (const t of au) if (t.clips && (t.mute || (soloOn && !ST.solo[t.id]))) { hid[t.id] = true; off[t.key] = true; }
    const sig = JSON.stringify(hid) + ST.mode + ST.doc.tracks.length + !!mix; if (sig === hiddenSig) return; hiddenSig = sig;
    lp.setStems(au.filter((t) => t.stem).map((t) => ({ id: t.id, url: `/player/${id}/animation/__stem/${t.stem}` })));
    lp.setHidden(hid); lp.setChrome(ST.mode !== 'edit');
    if (mix) { try { mix.setHidden?.(hid); for (const t of au) if (t.key) mix.setMuted?.(t.key, !!off[t.key]); } catch (err) { console.error('[editor] live mix', err); } }   // the switches drive CP.mix
  }
  frame.addEventListener('load', () => { hiddenSig = ''; frameLoading = false; try { frame.contentWindow.addEventListener('keydown', onKey, true); } catch { /* another origin */ } });   // after a click on the picture the keys go to the player's page: they still reach the editor (V, C, I, O, J K L ...)
  // ----- restore state across a reload (a restart, new code): the playhead, the timeline's scroll, the selection, the panels -----
  const place = takePlace('editor:' + id);
  let wantT = place?.t ?? null, frameLoading = true, loadedPlayer = null, playerStale = null; let footErr = '';
  const unkeep = keepPlace('editor:' + id, () => el.isConnected && { t: ST.t, scroll: $scroll.scrollLeft, side: $side.scrollTop, sel: ST.sel, max: el.dataset.max || '', full: document.fullscreenElement === $stage,
    source: ST.source ? { item: ST.source.item, in: ST.source.in, out: ST.source.out, t: srcT() } : null });
  function restorePlace(p) {
    if (p.sel && hasSel(p.sel)) ST.sel = p.sel;
    if (p.max && p.max !== 'media') el.dataset.max = p.max;
    if (p.source?.item) { openSource(p.source.item); Object.assign(ST.source, { in: p.source.in, out: p.source.out, wantT: p.source.t }); drawSrcTime(); }
    requestAnimationFrame(() => { applySplit(); drawTimeline(); drawSide(); $scroll.scrollLeft = p.scroll || 0; $side.scrollTop = p.side || 0; });
    if (p.full) {   // a browser enters fullscreen only on a click: one small button for it
      const b = h('button.ed-fs-hint', { type: 'button', onclick: () => { b.remove(); toggleFull(); } }, ic('full', 14), 'Back to fullscreen (F)');
      $stage.append(b); document.addEventListener('fullscreenchange', () => b.remove(), { once: true }); setTimeout(() => b.remove(), 30000);
    }
  }
  function reloadPlayer() {
    wantT = ST.t; loadedPlayer = playerStale; playerStale = null; $pstale.hidden = true; frameLoading = true; hiddenSig = '';
    try { frame.contentWindow.location.reload(); } catch { frame.src = ST.doc.player; }
  }
  const es = new EventSource('/api/events?part=editor'); es.addEventListener('editor', (e) => { if (JSON.parse(e.data).id === id) refresh(); });
  es.onopen = () => { if (ST.doc) refresh(); };   // back after the app restarted: the new process learns this edit is open (and what changed meanwhile)

  // ----- export: the same job the Publish step starts (/api/export/<id>); here a button, and a slim chip while it runs and when it is done -----
  const $xp = h('span.ed-xp', { hidden: true }), $xpBtn = h('button.btn.primary.small', { type: 'button', title: 'Export the final video', 'aria-label': 'Export', onclick: () => xpStart() }, ic('export'), 'Export…');
  let xpTimer = 0, xpJob = null;
  const xpPost = (what, body = {}) => api.post(`/api/export/${id}${what}`, body).catch((err) => { toast(err.message, 'bad'); return null; });
  function xpDraw() {
    const j = xpJob; $xp.hidden = !j; $xpBtn.disabled = j?.state === 'running'; if (!j) return mount($xp);
    if (j.state === 'running') { const pct = j.total ? Math.floor(j.done / j.total * 100) : 0;
      return mount($xp, h('i.ed-xp-bar', { style: { width: pct + '%' } }), h('b', { title: runningText(j) + (j.outside ? `\nStarted outside Launchpad (pid ${j.pid}): stop it where it was started.` : '') }, j.phase === 'cleanup' ? 'Saved · cleaning cache' : j.total ? pct + '%' : 'Starting…'), j.elapsed_s != null && h('span', { title: 'Time since the export started' }, clock(j.elapsed_s)), j.left_s != null && h('span', { title: 'Estimated time left' }, '~' + clock(j.left_s) + ' left'), j.fps != null && h('span', { title: 'Frames rendered per second' }, j.fps + ' fps'),
        j.phase === 'cleanup' ? null : j.outside ? h('span', { title: 'This export was started outside Launchpad (a command line or an agent)' }, ic('info', 13)) : h('button.icon-btn.sm', { type: 'button', title: 'Cancel the export', onclick: async () => { await xpPost('/cancel'); xpPoll(); } }, ic('x', 13))); }
    if (j.state === 'done') return mount($xp, h('span', { title: 'The export finished' }, ic('check', 13)), h('b', { title: doneText(j) }, j.elapsed_s != null ? 'Exported in ' + clock(j.elapsed_s) : 'Exported'), j.speed_x && h('span', { title: doneText(j) }, j.speed_x + '× real time'), h('button.icon-btn.sm', { type: 'button', title: 'Open its folder', onclick: () => xpPost('/open', { what: 'folder' }) }, ic('folder', 13)), h('button.icon-btn.sm', { type: 'button', title: 'Play the file', onclick: () => xpPost('/open', { what: 'file' }) }, ic('play', 13)), h('button.icon-btn.sm', { type: 'button', title: 'Hide', onclick: () => { xpJob = null; xpDraw(); } }, ic('x', 13)));
    if (exportProblem(j)) return mount($xp,
      h('button.btn.small.ghost',{type:'button', title:j.error || 'Show export details',onclick:()=>dialog({title:'Export details'},problemPanel(j))},
        ic('warn',13),j.state==='stopped'?'Interrupted':'Failed'),
      j.resumable && h('button.btn.small',{type:'button',title:'Reuse cached segments and review the destination',onclick:()=>xpStart(true)},'Resume Export'),
      h('button.icon-btn.sm',{type:'button',title:'Hide',onclick:()=>{xpJob=null;xpDraw();}},ic('x',13)));
    mount($xp, h('span', { title: j.error || (j.state === 'cancelled' ? 'The export was cancelled' : 'The export failed') }, ic('warn', 13)), h('b', { title: j.error || '' }, j.state === 'cancelled' ? 'Export cancelled' : 'Export failed'), h('button.icon-btn.sm', { type: 'button', title: 'Hide', onclick: () => { xpJob = null; xpDraw(); } }, ic('x', 13)));
  }
  async function xpPoll() {
    clearTimeout(xpTimer); if (!el.isConnected) return;
    try { const was = xpJob?.state, r = await api.get(`/api/export/${id}?job=1`); xpJob = r.run ? (r.run.state === 'running' || was ? r.run : xpJob) : (was === 'running' ? null : xpJob); } catch { /* the app is restarting: try again */ }
    xpDraw(); if (xpJob?.state === 'running') xpTimer = setTimeout(xpPoll, 2000);
  }
  let importing = false;
  function importVideos() {
    if (importing) return;
    const picker = document.createElement('input');
    picker.type = 'file'; picker.accept = '.mp4,.mov,.m4v,.webm,.mkv'; picker.multiple = true;
    picker.onchange = async () => {
      if (importing || !picker.files.length || !el.isConnected) return;
      importing = true;
      const controller = new AbortController(), { signal } = controller;
      const status = h('p', { role: 'status', style: { overflowWrap: 'anywhere' } });
      const panel = dialog({ title: 'Import video', onClose: () => controller.abort() },
        status, h('p.muted', 'Cancel stops the current upload. Clips already added stay on the timeline.'),
        h('div.dialog-actions', btn('Cancel import', () => panel.close())));
      addEventListener('hashchange', panel.close, { once: true });
      try {
        for (const [i, file] of Array.from(picker.files).entries()) {
          if (signal.aborted || !el.isConnected) break;
          status.textContent = 'Importing ' + (i + 1) + ' of ' + picker.files.length + ' · ' + file.name;
          const response = await fetch('/api/editor/' + id + '/import?name=' + encodeURIComponent(file.name),
            { method: 'POST', body: file, signal });
          const clip = await response.json();
          if (!response.ok) throw Error(clip.error || 'Import failed.');
          const start_s = ST.doc.clips.reduce((end, c) => /^v[0-9]/.test(c.track) ? Math.max(end, c.end_s) : end, 0);
          if (!await run([{ op: 'add', start_s, ...clip }])) break;
          if (ST.media) loadMedia();
        }
      } catch (err) {
        if (!signal.aborted) toast(err.message, 'bad');
      } finally {
        removeEventListener('hashchange', panel.close);
        if (panel.el.isConnected) panel.close();
        importing = false;
      }
    };
    picker.click();
  }
  ST.files = {
    save: saveNow, importVideo: id.startsWith('e_') ? importVideos : null, exportVideo: xpStart,
    get pending() { return pending > 0 || importing; },
    linkMedia: id.startsWith('v_') ? mediaDialog : null,
  };
  async function xpStart(resume=false) {
    let s; try { s = await api.get('/api/export/' + id); } catch (err) { return toast(err.message, 'bad'); }
    if (s.run?.state === 'running') { xpJob = s.run; return xpPoll(); }
    // export reads the saved project: unsaved timeline changes are saved first (the dialog's Export would only refuse, over the Save button)
    if (ST.doc?.dirty) { if (!await confirmDialog('The timeline has unsaved changes. Export uses the saved project.', { title: 'Save before exporting', ok: 'Save and continue' })) return; await saveNow(); if (ST.doc?.dirty) return; }
    exportDialog(id,s,job => { xpJob = job; xpDraw(); xpPoll(); },resume);
  }
  setTimeout(() => api.get(`/api/export/${id}?job=1`).then((r) => { if (r.run?.state === 'running' || exportProblem(r.run)) { xpJob = r.run; xpPoll(); } }).catch(() => {}), 1500);   // an export already running shows at once

  // ----- top bar -----
  function setMode(m) {
    ST.mode = pf.mode = m;
    if (m === 'simple') for (const k of Object.keys(pops)) popIn(k, true);
    else if (pf.pop?.program?.on) popOut('program');
    savePrefs(); hiddenSig = ''; applyHidden(); drawBar(); requestAnimationFrame(drawTimeline);
  }
  function drawBar() {
    syncHud(); applySplit();
    const d = ST.doc, edit = ST.mode === 'edit';
    const tool = (name, icon, title) => h('button.icon-btn' + (ST.tool === name ? '.on' : ''), { type: 'button', title: shortcut(title.replaceAll('Ctrl/Cmd-click', mac ? '⌘-click' : 'Ctrl-click')), onclick: () => { ST.tool = name; el.dataset.tool = name; drawBar(); } }, ic(icon));
    el.dataset.mode = ST.mode; el.dataset.tool = ST.tool;
    mount($bar, h('div.ed-tools',
      h('div.seg', { role: 'group', 'aria-label': 'Mode' }, ['simple', 'edit'].map((m) => h('button' + (ST.mode === m ? '.on' : ''), { type: 'button', title: m === 'simple' ? 'The player alone' : 'Tracks, media and notes', onclick: () => setMode(m) }, m === 'simple' ? 'Simple' : 'Edit'))),
      !project && h('button.chip-btn', { type: 'button', title: 'Another video or edit', onclick: () => (location.hash = '#/editor') }, h('span.ellipsis', d.name), ic('chevron', 13)),
      edit && h('span.ed-group', tool('select', 'arrow', 'Select, move, trim (V). Shift-click or Ctrl/Cmd-click to add or remove clips. Drag on empty space to select a group. Alt-drag a clip to slip it, Alt-click picks one side of a linked pair'), tool('fwd', 'selfwd', 'Select forward (A): click to select every clip from there to the end, on all tracks (Ctrl+click: that track only); drag to move them, Delete removes them'), tool('back', 'selback', 'Select backward (Shift+A): click to select every clip from the start up to there, on all tracks (Ctrl+click: that track only); drag to move them, Delete removes them'), tool('ripple', 'ripple', 'Ripple edit (B): drag an edge; the later clips on the sync-locked tracks follow'),
        tool('roll', 'roll', 'Rolling edit (N): drag an edit point; the clip and its neighbour trim together'), tool('slide', 'slide', 'Slide (U): drag a cut between its neighbours; they give and take'),
        tool('slip', 'slip', 'Slip (Y): drag a clip to change which part of its footage plays'), tool('razor', 'razor', 'Razor (C): click a clip to split it; Shift+click cuts every unlocked track there. Ctrl+K cuts the pictures at the playhead, Ctrl+Shift+K every unlocked track'),
        h('button.icon-btn' + (pf.snap ? '.on' : ''), { type: 'button', 'aria-pressed': String(!!pf.snap), title: pf.snap ? 'Snap is on: edges stick to the playhead, clip edges and notes. Click to turn off (S)' : 'Snap is off: clips move freely. Click to turn on (S)', onclick: () => { pf.snap = !pf.snap; savePrefs(); drawBar(); } }, ic('magnet')),
        h('button.icon-btn' + (pf.linkSel !== false ? '.on' : ''), { type: 'button', 'aria-pressed': String(pf.linkSel !== false), title: pf.linkSel !== false ? 'Linked selection is on: a picture and its sound move and delete together. Click to turn off' : 'Linked selection is off: picture and sound move alone. Click to turn on', onclick: () => { pf.linkSel = pf.linkSel === false; savePrefs(); drawBar(); markSel(); } }, ic('link'))),
      edit && h('span.ed-group', h('button.icon-btn', { type: 'button', disabled: !d.undo, title: `Undo (${shortcut('Ctrl+Z')})${d.undo ? ': last step by ' + (d.lastBy || '?') : ''}`, onclick: () => run([{ op: 'undo' }]) }, ic('undo')),
        h('button.icon-btn', { type: 'button', disabled: !d.redo, title: shortcut(mac ? 'Redo (Ctrl+Shift+Z)' : 'Redo (Ctrl+Y)'), onclick: () => run([{ op: 'redo' }]) }, ic('redo')),
        h('button.icon-btn', { type: 'button', title: 'Mark in at the playhead (I)', onclick: () => setMark('in', ST.t) }, ic('markIn')),
        h('button.icon-btn', { type: 'button', title: 'Mark out at the playhead (O)', onclick: () => setMark('out', ST.t) }, ic('markOut')), $io,
        h('button.icon-btn', { type: 'button', title: 'Select the next empty gap after the playhead (G): a stretch where no track has anything. Delete or the trash then closes it', onclick: selectNextGap }, ic('gap')),
        h('button.icon-btn', { type: 'button', title: 'Ripple delete (Shift+Delete): removes the selected empty gap, or the in–out section (mark it with I and O), or else the selected clip, and everything after moves up to close the gap', onclick: rippleDeleteAny }, ic('trash'))),
      edit && h('button.btn.small', { type: 'button', title: 'Leave a note for the editing agent at the playhead, or over the I/O range (M)', onclick: addNote }, ic('flag', 14), 'Note'),
      edit && askRange(id, () => ({ range: ST.range, t: ST.t })),
      edit && h('button.icon-btn', { type: 'button', title: ST.playing || ST.rate ? 'Pause (Space)' : 'Play (Space). L, J, K play forward, backward, stop', onclick: () => shuttle(ST.rate || ST.playing ? 0 : 1) }, ic(ST.playing || ST.rate ? 'pause' : 'play')),
      edit && ST.tapX && !ST.rate ? h('span.chip.ed-rate.ed-tapx', { title: 'Arrow speed: tap twice quickly for 4×, three times for 8×' }, ST.tapX + '×') : null,
      edit && ST.rate ? h('span.chip.ed-rate', { title: MIX() ? 'Playing at this speed without sound: the live mix plays at 1× only (K stops, Space plays at 1× with sound)' : 'Playing at this speed (K stops)' }, (ST.rate < 0 ? '◀ ' : '▶ ') + Math.abs(ST.rate) + '×' + (MIX() ? ' · no sound' : '')) : null,
      edit && h('span.ed-tc', { id: 'ed-tc' }, hmsf(ST.t, d.fps)), edit && h('span.muted.ed-dur', '/ ' + hmsf(d.duration, d.fps)),
      !d.core && h('span.chip.ed-warn', { title: 'The playback engine is missing. Check the app installation.' }, ic('warn', 13), 'No player core'),
      edit && ['waiting', 'running'].includes(d.audio?.regen?.state) && h('span.chip.ed-regen', { title: 'Your sound change is going into the clip list (audio-timeline.json); the player picks it up by itself' }, ic('refresh', 13), 'Sound'),
      edit && d.audio?.voice && h('span.chip' + (d.audio.voice.error ? '.ed-warn' : '.ed-regen'), { title: d.audio.voice.error ? `The voice effect could not be made, the dry voice plays:\n${d.audio.voice.error}` : 'The voice effect is being made; the dry voice plays until then' }, ic(d.audio.voice.error ? 'warn' : 'refresh', 13), 'Voice effect'),
      edit && (d.audio?.regen?.state === 'failed' || d.audio?.overridesError) && h('span.chip.ed-warn', { title: d.audio.overridesError ? `audio-overrides.json cannot be read: ${d.audio.overridesError}` : `The sound clip list could not be made again, so the player still plays the last one:\n${d.audio.regen.error}` }, ic('warn', 13), 'Sound not updated'),
      edit && MEDIA?.offline ? h('button.chip.ed-warn.ed-offline', { type: 'button', title: `${MEDIA.offline} of ${MEDIA.total} media files are offline. Click to locate them`, onclick: () => mediaDialog() }, ic('warn', 13), MEDIA.offline + ' offline') : null,
      edit && pkg && h('span.chip.ed-regen', { title: pkg.state === 'copying' ? `Packaging into ${pkg.dest}` : pkg.state === 'failed' ? 'The package failed: ' + pkg.error : 'Packaged into ' + pkg.dest }, ic(pkg.state === 'failed' ? 'warn' : pkg.state === 'done' ? 'check' : 'refresh', 13), pkg.state === 'copying' ? `Package ${Math.floor(100 * pkg.done_bytes / Math.max(1, pkg.total_bytes))}%` : pkg.state === 'done' ? 'Packaged' : 'Package failed'),
      edit && id.startsWith('v_') && h('button.icon-btn', { type: 'button', title: 'Package project: copy this edit and every file it uses into one folder, to move it to another PC (copies only)', onclick: packageProject }, ic('pack')),
      aiChip(id)), $xp,
      edit && h('button.btn.small.ed-save-as', { type: 'button', title: shortcut('Save As (Ctrl+Shift+S)'), onclick: () => saveNow(true) }, 'Save As…'),
      edit && h('button.icon-btn.ed-shortcuts', { type: 'button', title: 'Shortcuts (?)', 'aria-label': 'Shortcuts', onclick: () => shortcuts() }, ic('keys')), id.startsWith('e_') && h('button.btn.small.ed-import',{type:'button',onclick:importVideos},'Import video'), edit && $save, $xpBtn);
  }

  // ----- timeline -----
  // the playhead's time over the track names (placeHead), as Premiere's: drag it to scrub (a frame a pixel, Shift ten), click it to copy or type a time
  // (hh:mm:ss:ff, fields from the right: 1500 = 15 s; +12 / -12 = that many frames from here; Enter goes, Esc leaves it)
  const $tlTc = h('input.tl-tc', { type: 'text', spellcheck: false, autocomplete: 'off', 'aria-label': 'Playhead time',
    title: 'Playhead (hours:minutes:seconds:frames). Drag to scrub, Shift-drag 10x. Click to copy or type a time: 1500 = 15 s, +12 / -12 = frames from here; Enter goes' });
  const $heads = h('div.tl-heads'), $scroll = h('div.tl-scroll'), $inner = h('div.tl-inner'), $ruler = h('canvas.tl-ruler'), $notes = h('div.tl-notes'), $rows = h('div.tl-rows'), $head = h('div.tl-playhead'), $range = h('div.tl-range'), $snap = h('div.tl-snapline'), $tip = h('div.tl-tip'), $cut = h('div.tl-cutline', { hidden: true }), $gapSel = h('div.tl-gapsel', { hidden: true });
  mount($inner, $ruler, $notes, $rows, $range, $gapSel, $snap, $head, $tip, $cut);
  // the razor with Shift: one click cuts every unlocked track there (before the clip's own handlers)
  $inner.addEventListener('pointerdown', (e) => {
    if (ST.tool !== 'razor' || !e.shiftKey || e.button !== 0 || !ST.doc || e.target.closest('.tl-ruler, .note, .tl-snapline')) return;
    e.preventDefault(); e.stopPropagation(); const t = timeAt(e); razorAll(t + snapper()(t).delta);
  }, true);
  // the razor shows where it will cut before the click: a line through the clip under the mouse (snapped as the click is) and the time; with Shift, through every track
  $inner.addEventListener('pointermove', (e) => {
    if (ST.tool === 'razor' && e.shiftKey && !e.buttons && ST.doc) { const t = timeAt(e), at = t + snapper()(t).delta, ir = $inner.getBoundingClientRect(), rr = $rows.getBoundingClientRect(); $cut.hidden = false; $cut.style.left = X(at) + 'px'; $cut.style.top = (rr.top - ir.top) + 'px'; $cut.style.height = rr.height + 'px'; tip(e, tc(at, ST.doc.fps) + '  all tracks'); return; }
    const cEl = ST.tool === 'razor' && !e.buttons ? e.target.closest('.clip') : null, c = cEl && (cEl.dataset.aid ? aclipById(cEl.dataset.aid) : clipById(cEl.dataset.id));
    const ok = c && !c.of && c.track !== 'gfx' && !ST.locks[c.track] && !ST.locks[cEl.closest('.tl-row')?.dataset.track];
    if (!ok) { if (!$cut.hidden) { $cut.hidden = true; $tip.hidden = true; } return; }
    const t = timeAt(e), at = t + snapper(c.id)(t).delta, r = cEl.getBoundingClientRect(), ir = $inner.getBoundingClientRect();
    $cut.hidden = false; $cut.style.left = X(at) + 'px'; $cut.style.top = (r.top - ir.top) + 'px'; $cut.style.height = r.height + 'px'; tip(e, tc(at, ST.doc.fps));
  });
  $inner.addEventListener('pointerleave', () => { $cut.hidden = true; $tip.hidden = true; }); mount($scroll, $inner); const $tracksSplit = splitter('tracks', 'v');
  $tracksSplit.title = 'Drag to resize track headers · double-click to reset';
  mount($tl, $heads, $tracksSplit, $scroll);
  // macOS Control-click can begin with a primary pointer event. Keep it out of the editing tools.
  if (mac) $tl.addEventListener('pointerdown', e => { if (e.ctrlKey && e.button === 0) e.stopPropagation(); }, true);
  $tl.addEventListener('pointerenter', () => { ST.overTl = true; }); $tl.addEventListener('pointerleave', () => { ST.overTl = false; });   // I and O with the mouse on the timeline mark the timeline, even with a source open
  const X = (t) => t * pf.zoom, T = (x) => x / pf.zoom;
  const folded = () => ((pf.folded ||= {})[id] ||= {});   // collapsed tracks (and the Notes lane), remembered per edit
  const fold = (key, on) => { const f = folded(); if (on) f[key] = true; else delete f[key]; savePrefs(); drawTimeline(); };
  const heights = () => ((pf.heights ||= {})[id] ||= {});   // track heights dragged by hand, remembered per edit (none = the default)
  /** Drag a track's bottom edge (in its header) to make it taller or shorter; a double-click gives it its default height back. */
  function resizeTrack(e, tr) {
    if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
    const now = Date.now(); if (lastRz.id === tr.id && now - lastRz.t < 400) { lastRz = {}; return resetTrack(tr); } lastRz = { id: tr.id, t: now };   // a double-click: the default height
    const y0 = e.clientY, h0 = rowHeight(tr), head = e.currentTarget.parentElement, row = $rows.querySelector(`.tl-row[data-track="${CSS.escape(tr.id)}"]`); let hh = h0;
    const move = (ev) => { hh = Math.round(clamp(h0 + ev.clientY - y0, 20, 320)); head.style.height = hh + 'px'; if (row) row.style.height = hh + 'px'; };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (hh !== h0) { heights()[tr.id] = hh; savePrefs(); drawTimeline(); } };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
  let lastRz = {};
  const resetTrack = (tr) => { delete heights()[tr.id]; savePrefs(); drawTimeline(); };
  const rowHeight = (tr) => folded()[tr.id] ? 14 : heights()[tr.id] || (tr.kind === 'video' && tr.id !== 'v1' && !ST.doc.clips.some((c) => c.track === tr.id) ? 30 : TRACK_H[tr.kind]);
  function drawTimeline() {
    const d = ST.doc; if (!d || ST.mode !== 'edit') return;
    const hidden = d.hidden, F = folded(), keys = ['notes', ...d.tracks.map((t) => t.id)], allFolded = keys.every((k) => F[k]);
    const chev = (key) => h('button.tl-fold' + (F[key] ? '.on' : ''), { type: 'button', title: F[key] ? 'Expand' : 'Collapse', 'aria-expanded': String(!F[key]), onclick: () => fold(key, !F[key]) }, ic('chevron', 12));
    $notes.classList.toggle('collapsed', !!F.notes);
    mount($heads, h('div.tl-head.tl-zoom', h('button.tl-fold' + (allFolded ? '.on' : ''), { type: 'button', title: allFolded ? 'Expand all tracks' : 'Collapse all tracks', onclick: () => { const f = folded(); for (const k of keys) { if (allFolded) delete f[k]; else f[k] = true; } savePrefs(); drawTimeline(); } }, ic('chevron', 12)), h('button.icon-btn', { type: 'button', title: 'Fit the whole video (\\)', onclick: fitZoom }, ic('fit', 14)),
      $tlTc, $zoom),
      h('div.tl-head.tl-noteshead' + (F.notes ? '.collapsed' : ''), { title: NOTE_HINT }, chev('notes'), ic('flag', 12), h('span', 'Notes')),
      d.tracks.map((tr) => h('div.tl-head' + (hidden[tr.id] || tr.mute ? '.off' : '') + (F[tr.id] ? '.collapsed' : ''), { dataset: {track:tr.id}, style: { height: rowHeight(tr) + 'px' } },
        chev(tr.id), h('b', { title: tr.clips ? `${tr.label}: sound clips (${d.audio.clips.filter((c) => c.track === tr.key).length})` : tr.label }, tr.label),
        h('span.spacer'),
        tr.kind !== 'audio' && h('button.icon-btn.sm' + (ST.locks[tr.id] ? '.on' : ''), { type: 'button', title: ST.locks[tr.id] ? 'Unlock this track' : 'Lock this track', onclick: () => { ST.locks[tr.id] = !ST.locks[tr.id]; drawTimeline(); } }, ic(ST.locks[tr.id] ? 'lock' : 'unlock', 13)),
        tr.clips && !F[tr.id] && [
          h('button.tl-ms' + (tr.mute ? '.on.m' : ''), { type: 'button', 'aria-pressed': String(!!tr.mute), title: tr.mute ? 'Muted in the mix and the export: click to unmute' : 'Mute this track in the mix and the export', 'aria-label': 'Mute track', onclick: () => run([{ op: 'audio_track', track: tr.key, mute: !tr.mute }]) }, 'M'),
          h('button.tl-ms' + (ST.solo[tr.id] ? '.on.s' : ''), { type: 'button', 'aria-pressed': String(!!ST.solo[tr.id]), title: ST.solo[tr.id] ? 'Solo is on: click to hear the other tracks again' : 'Solo: hear only this track (preview only, nothing changes)', 'aria-label': 'Solo track', onclick: () => toggleSolo(tr.id) }, 'S'),
          (tr.key === 'narration' || tr.voice_fx) && h('button.tl-ms.tl-fx' + (tr.voice_fx ? '.on' : ''), { type: 'button', 'aria-label': 'Voice effect', title: tr.voice_fx ? `Voice effect: ${VOICE.find((v) => v[0] === tr.voice_fx.preset)?.[1]} ${Math.round(tr.voice_fx.amount * 100)}%, in the mix and the export. Click to change` : 'Voice effect: make this voice sound like a podcast', onclick: (e) => { e.stopPropagation(); voiceMenu(e, tr); } }, 'FX'),
          gainChip(tr)],
        !F[tr.id] && (tr.kind === 'video' || tr.key === 'game') && h('button.tl-ms.tl-tg' + (tr.targeted ? '.on' : ''), { type: 'button', 'aria-pressed': String(!!tr.targeted), 'aria-label': 'Target track', title: tr.targeted ? `Targeted: ${tr.kind === 'video' ? 'insert and overwrite put source clips here' : 'a source clip\'s own sound comes along'}. Click to untarget` : 'Not targeted: click to target this track for insert and overwrite', onclick: () => run([{ op: 'track', track: tr.id, targeted: !tr.targeted }]) }, ic('target', 11)),
        !F[tr.id] && h('button.tl-ms.tl-sl' + (tr.sync_lock !== false ? '.on' : ''), { type: 'button', 'aria-pressed': String(tr.sync_lock !== false), 'aria-label': 'Sync lock', title: tr.sync_lock !== false ? 'Sync lock is on: ripple edits, inserts and ripple deletes move this track too. Click to turn off' : 'Sync lock is off: ripple edits leave this track alone. Click to turn on', onclick: () => run([{ op: 'track', track: tr.id, sync_lock: tr.sync_lock === false }]) }, ic('syncLock', 11)),
        h('button.icon-btn.sm', { type: 'button', 'aria-pressed': String(!hidden[tr.id]), title: (hidden[tr.id] ? 'Switch on' : 'Switch off') + ' for preview (nothing is deleted)', onclick: () => run([{ op: 'track', track: tr.id, on: !!hidden[tr.id] }]) }, ic(tr.kind === 'audio' ? (hidden[tr.id] ? 'mute' : 'vol') : hidden[tr.id] ? 'eyeOff' : 'eye', 14)),
        !F[tr.id] && h('div.tl-resize', { title: 'Drag to change the track height; double-click for the default height', onpointerdown: (e) => resizeTrack(e, tr) }))));
    $inner.style.width = Math.ceil(X(d.duration) + 240) + 'px'; if (document.activeElement !== $zoom) $zoom.value = toSlider(pf.zoom);
    mount($rows, d.tracks.map((tr) => {
      const row = h('div.tl-row.k-' + tr.kind + (hidden[tr.id] ? '.off' : '') + (ST.locks[tr.id] ? '.locked' : '') + (F[tr.id] ? '.collapsed' : ''), { dataset: { track: tr.id }, style: { height: rowHeight(tr) + 'px' } });
      if (tr.kind === 'audio' && tr.clips) audioRow(row, tr);
      else if (tr.kind === 'audio') { if (!F[tr.id]) row.append(h('canvas.tl-wave', { dataset: { stem: tr.stem } })); }
      else {
        const mine = d.clips.filter((c) => c.track === tr.id), lanes = [];   // graphics may overlap: they share the row in lanes
        for (const c of mine) {
          let lane = 0; if (tr.kind === 'graphics') { while (lanes[lane] > c.start_s + 1e-6) lane++; lanes[lane] = c.end_s; }
          row.append(h(`div.clip.k-${c.kind}${ST.sel?.type === 'clip' && ST.sel.id === c.id ? '.sel' : ''}${c.of ? '.ghost' : ''}${offClip(c)?.plays === false ? '.offline' : ''}`, { dataset: { id: c.id, lane }, title: `${c.id}  ${tc(c.start_s, d.fps)} – ${tc(c.end_s, d.fps)}\n${c.label}${offClip(c) ? (offClip(c).plays ? '\nIts recording is offline (it plays from its cut piece; right-click, Relink media)' : '\nMedia offline: right-click, Relink media') : ''}`, style: { left: X(c.start_s) + 'px', width: Math.max(2, X(c.end_s - c.start_s) - 1) + 'px' } },
            h('span.clip-name', c.sourceEffect && h('b.hdr-flag', {title:'HDR → SDR · '+c.sourceEffect.input}, 'HDR · '), c.label)));
        }
        if (tr.kind === 'graphics') { const n = Math.max(1, lanes.length); for (const c of row.children) { c.style.top = (2 + (+c.dataset.lane) * ((rowHeight(tr) - 4) / n)) + 'px'; c.style.height = ((rowHeight(tr) - 4) / n - 1) + 'px'; } }
      }
      return row;
    }));
    mount($notes, d.notes.map((n) => h('button.note' + (n.status === 'done' ? '.done' : n.result ? '.short' : '') + (n.end_s != null ? '.span' : '') + (ST.sel?.type === 'note' && ST.sel.id === n.id ? '.sel' : ''), { type: 'button', dataset: { note: n.id }, title: `${tc(n.start_s, d.fps)}  ${n.text || '(no comment yet)'}${n.reply ? '\n↳ ' + n.reply : ''}`,
      style: { left: X(n.start_s) + 'px', width: n.end_s != null ? Math.max(14, X(n.end_s - n.start_s)) + 'px' : null } }, ic(n.status === 'done' ? 'check' : n.result ? 'warn' : 'flag', 11))),
      !d.notes.length && !F.notes && h('span.tl-notehint', NOTE_HINT));
    if (ST.sel?.type === 'aclip' || ST.sel?.type === 'multi') markSel();   // the picture a selected sound is linked to; a forward / backward selection
    drawRange(); paint();
  }
  // ----- the sound as clips: blocks with their name, fades and waveform; the selected one has fade handles (top corners) and a gain line -----
  const fmtDb = (g) => (g > 0 ? '+' : g < 0 ? '−' : '') + Math.abs(g).toFixed(1).replace(/\.0$/, '') + ' dB';
  const gainY = (g) => clamp((12 - g) / 42, 0, 1) * 100;   // +12 dB at the top, −30 dB at the bottom: 0 dB a little above the middle
  function audioRow(row, tr) {
    const mine = AU().clips.filter((c) => c.track === tr.key), H = rowHeight(tr), max = Math.max(1, Math.min(3, Math.floor((H - 4) / 12))), ends = [], sel = ST.sel, lk = linked();
    if (!folded()[tr.id]) row.append(h('canvas.tl-wave', { dataset: { row: tr.key } }));
    // overlapping clips share the row in up to three lanes, but only where they overlap: each run of clips that overlap one another gets its own lane
    // count, and every other clip keeps the full height.
    // A tiny overlap (a crossfade, up to 0.1 s) is no overlap.
    const TINY = 0.1, sorted = [...mine].sort((a, b) => a.start_s - b.start_s); let group = [], gEnd = -Infinity;
    const flush = () => { const n = Math.max(1, ...group.map((g) => g.lane + 1)), lh = (H - 4) / n; for (const g of group) { g.el.style.top = (2 + g.lane * lh) + 'px'; g.el.style.height = (lh - 1) + 'px'; } group = []; ends.length = 0; };
    for (const c of sorted) {
      if (c.start_s >= gEnd - TINY) { flush(); gEnd = -Infinity; }
      let lane = ends.findIndex((e) => e <= c.start_s + TINY); if (lane < 0) { if (ends.length < max) lane = ends.length; else lane = ends.indexOf(Math.min(...ends)); }
      ends[lane] = c.end_s; gEnd = Math.max(gEnd, c.end_s);
      const el = aclipEl(c, lane, sel?.type === 'aclip' && sel.id === c.id, lk.aids.includes(c.id)); row.append(el); group.push({ el, lane });
    }
    flush();
  }
  function aclipEl(c, lane, isSel, isLinked) {
    const len = Math.max(1e-3, c.end_s - c.start_s), pic = c.link?.cut || c.link?.slot;
    const title = `${c.id}  ${tc(c.start_s, ST.doc.fps)} – ${tc(c.end_s, ST.doc.fps)}  ${fmtDb(c.gain_db || 0)}${c.mute ? ', muted' : ''}\n${c.label || ''}${c.link?.cue ? '\n' + c.link.cue : ''}${pic ? `\nLinked to ${pic}: it moves with it` : ''}`;
    const off = offSet().has('snd:' + c.src);
    const el = h(`div.clip.k-audio.a-${c.track}${isSel ? '.sel' : ''}${isLinked ? '.linked' : ''}${c.mute ? '.muted' : ''}${off ? '.offline' : ''}`, { dataset: { aid: c.id, lane }, title: off ? title + '\nMedia offline: right-click, Relink media' : title, style: { left: X(c.start_s) + 'px', width: Math.max(2, X(len) - 1) + 'px' } },
      h('span.clip-name', c.label || c.id), c.fade_in_s > 0 && h('i.fd.fi', { style: { width: (c.fade_in_s / len * 100) + '%' } }), c.fade_out_s > 0 && h('i.fd.fo', { style: { width: (c.fade_out_s / len * 100) + '%' } }));
    if (isSel) addHandles(el, c);
    return el;
  }
  function addHandles(el, c) {
    const len = Math.max(1e-3, c.end_s - c.start_s);
    el.append(h('b.fh.fi', { title: `Fade in ${(c.fade_in_s || 0).toFixed(2)} s: drag right or left`, style: { left: `calc(${(c.fade_in_s || 0) / len * 100}% - 4px)` } }),
      h('b.fh.fo', { title: `Fade out ${(c.fade_out_s || 0).toFixed(2)} s: drag left or right`, style: { right: `calc(${(c.fade_out_s || 0) / len * 100}% - 4px)` } }),
      h('b.gl', { title: `Gain ${fmtDb(c.gain_db || 0)}: drag up or down (Shift: finer)`, style: { top: gainY(c.gain_db || 0) + '%' } }));
  }
  /** The selection's look without a redraw: the selected clip, what is linked to it, the sound's handles. */
  function markSel() {
    for (const x of $rows.querySelectorAll('.clip.sel, .clip.linked')) { x.classList.remove('sel', 'linked'); for (const k of x.querySelectorAll('.fh, .gl')) k.remove(); }
    const s = ST.sel; if (!s || s.type === 'note') return;
    if (s.type === 'multi') { for (const i of s.ids) $rows.querySelector(`.clip[data-id="${CSS.escape(i)}"]`)?.classList.add('sel'); for (const a of s.aids) $rows.querySelector(`.clip[data-aid="${CSS.escape(a)}"]`)?.classList.add('sel'); return; }
    const q = (attr, v) => $rows.querySelector(`.clip[data-${attr}="${CSS.escape(v)}"]`), el = s.type === 'aclip' ? q('aid', s.id) : q('id', s.id), lk = linked();
    if (el) { el.classList.add('sel'); if (s.type === 'aclip') addHandles(el, aclipById(s.id)); }
    for (const a of lk.aids) q('aid', a)?.classList.add('linked'); for (const p of lk.ids) q('id', p)?.classList.add('linked');
  }
  /** A sound track's voice effect: the look (preset) and how strong. */
  function voiceMenu(e, tr) {
    const v = tr.voice_fx, put = (voice_fx) => run([{ op: 'audio_track', track: tr.key, voice_fx }]), tick = (on) => (on ? '✓ ' : '');
    ctxMenu(e, [[tick(!v) + 'No voice effect', () => put(null)], ...VOICE.map(([k, name, about]) => [`${tick(v?.preset === k)}${name}: ${about}`, () => put({ preset: k, amount: v?.amount || 1 })]),
      ...(v ? [0.5, 0.75, 1, 1.25, 1.5].map((a) => [`${tick(v.amount === a)}Strength ${a * 100}%`, () => put({ ...v, amount: a })]) : [])]);
  }
  /** A track's gain in the mix: drag left or right (Shift: finer), click to type. */
  function gainChip(tr) {
    const chip = h('span.tl-gain.ed-scrub', { title: `${tr.label} gain in the mix and the export: drag left or right (Shift: finer) · click to type` }, fmtDb(tr.gain_db || 0));
    chip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
      const x0 = e.clientX; let last = x0, v = tr.gain_db || 0, moved = false;
      const move = (ev) => { if (!moved && Math.abs(ev.clientX - x0) < 3) return; moved = true; chip.classList.add('on'); v = clamp(v + (ev.clientX - last) * (ev.shiftKey ? 0.02 : 0.1), -60, 24); last = ev.clientX; chip.textContent = fmtDb(Math.round(v * 10) / 10); };
      const up = async () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); chip.classList.remove('on');
        if (!moved) { const typed = await promptDialog(`${tr.label} gain`, 'Decibels (0 = as generated)', String(tr.gain_db || 0), { ok: 'Set', maxLength: 8 }); if (typed == null) return; v = parseFloat(String(typed).replace('−', '-')); if (!Number.isFinite(v)) return; }
        run([{ op: 'audio_track', track: tr.key, gain_db: Math.round(clamp(v, -60, 24) * 10) / 10 }]);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    return chip;
  }
  /** The I/O marks: an in point alone shows as a line, both as a band over every track; the bar shows both times (click one to type it). */
  // ----- gaps: stretches where no track has anything (picture, graphics, any sound); one is selected by a click on it or the find-gap button
  function gaps() {
    const d = ST.doc, iv = [...d.clips, ...(d.audio?.clips || [])].map((c) => [c.start_s, c.end_s]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]), out = [], fr = 1 / (d.fps || 30);
    let end = 0; for (const [a, b] of iv) { if (a - end >= fr - 1e-3) out.push({ a: end, b: a }); end = Math.max(end, b); }
    return out;
  }
  const gapAt = (t) => gaps().find((g) => t >= g.a - 1e-3 && t <= g.b + 1e-3) || null;
  function selectNextGap() {
    if (!ST.doc) return; const g = gaps().find((x) => x.b > ST.t + 1e-3);
    if (!g) return toast('No empty gap after the playhead', 'bad');
    ST.sel = { type: 'gap', a: g.a, b: g.b }; shuttle(0); seek(g.a); placeHead(); reveal(); drawTimeline(); drawSide();
    toast(`Gap of ${tc(g.b - g.a, ST.doc.fps)} selected: Delete or the trash closes it`);
  }
  function drawGap() {
    let s = ST.sel?.type === 'gap' ? ST.sel : null;
    if (s && ST.doc) { const g = gapAt((s.a + s.b) / 2); if (!g) { ST.sel = s = null; } else { s.a = g.a; s.b = g.b; } }   // the timeline changed under it: still empty, or no longer a gap
    $gapSel.hidden = !s; if (s) { $gapSel.style.left = X(s.a) + 'px'; $gapSel.style.width = X(s.b - s.a) + 'px'; $gapSel.style.top = $rows.offsetTop + 'px'; $gapSel.style.height = $rows.offsetHeight + 'px'; $gapSel.title = `Empty gap, ${tc(s.b - s.a, ST.doc.fps)}: Delete or the trash closes it`; }
  }
  function closeGap() { const s = ST.sel; if (s?.type !== 'gap') return false; ST.sel = null; drawGap(); ST.range = { in: s.a, out: s.b }; drawRange(); return rippleDeleteRange(); }
  function drawRange() {
    drawGap();
    const r = ST.range, both = !!r && r.in != null && r.out != null, half = !!r && !both && (r.in != null || r.out != null);
    $range.hidden = !both && !half; $range.classList.toggle('half', half);
    if (!$range.hidden) { $range.style.left = X(r.in ?? r.out) + 'px'; $range.style.width = (both ? X(r.out - r.in) : 0) + 'px'; }
    drawIO();
  }
  function setMark(which, t) {
    const r = ST.range || {}; t = clamp(t, 0, ST.doc ? ST.doc.duration : t);
    ST.range = which === 'in' ? { in: t, out: r.out > t ? r.out : null } : { in: r.in != null && r.in < t ? r.in : null, out: t };   // an out with no in before it stands alone (it once took 0:00 as the in: a ripple delete then took the whole start)
    drawRange();
  }
  const parseTc = (text, fps) => { const m = String(text).trim().match(/^(?:(\d+):)?(\d+)(?:\.(\d{1,2}))?$/); return m ? (+(m[1] || 0)) * 60 + (+m[2]) + (m[3] ? Math.min(+m[3], fps - 1) / fps : 0) : null; };
  async function typeMark(which) {
    const r = ST.range || {}, fps = ST.doc.fps || 30, v = which === 'in' ? r.in : r.out;
    const typed = await promptDialog(which === 'in' ? 'In point' : 'Out point', 'Time (m:ss.frames)', tc(v ?? ST.t, fps), { ok: 'Set', maxLength: 12 });
    if (typed == null) return; const t = parseTc(typed, fps); if (t == null) return toast('Type a time like 1:05.12', 'bad');
    setMark(which, t);
  }
  function drawIO() {
    const r = ST.range, fps = ST.doc?.fps || 30, has = !!r && (r.in != null || r.out != null); $io.hidden = !has;
    if (!has) return mount($io);
    const t = (which, v) => h('button.ed-io-t', { type: 'button', title: `${which === 'in' ? 'In' : 'Out'} point: click to type the time (${which === 'in' ? 'I' : 'O'} marks it at the playhead)`, onclick: () => typeMark(which) }, v != null ? tc(v, fps) : '–');
    mount($io, t('in', r.in), h('i', '–'), t('out', r.out), h('button.icon-btn.sm', { type: 'button', title: shortcut('Clear the in and out points (Ctrl+Shift+X)'), onclick: () => { ST.range = null; drawRange(); } }, ic('x', 13)));
  }
  // what follows the scroll position: ruler, waveforms, clip thumbnails
  let painting = false;
  function paint() { if (painting) return; painting = true; requestAnimationFrame(() => { painting = false; paintNow(); }); }
  function paintNow() {
    const d = ST.doc; if (!d || !$scroll.clientWidth) return;
    const left = $scroll.scrollLeft, vw = $scroll.clientWidth, dpr = window.devicePixelRatio || 1, css = getComputedStyle(el), ink = css.getPropertyValue('--muted'), line = css.getPropertyValue('--line-2');
    const size = (cv, hh) => { cv.style.left = left + 'px'; if (cv.width !== Math.round(vw * dpr) || cv.height !== Math.round(hh * dpr)) { cv.width = Math.round(vw * dpr); cv.height = Math.round(hh * dpr); cv.style.width = vw + 'px'; cv.style.height = hh + 'px'; } const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, vw, hh); return g; };
    const g = size($ruler, 22), steps = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600], step = steps.find((s) => s * pf.zoom >= 70) || 600;
    g.font = '11px "Segoe UI", sans-serif'; g.fillStyle = ink; g.strokeStyle = line; g.beginPath();
    for (let t = Math.floor(T(left) / step) * step; t < T(left + vw); t += step) { const x = Math.round(X(t) - left) + 0.5; g.moveTo(x, 12); g.lineTo(x, 22); g.fillText(step < 1 ? tc(t, d.fps) : short(t), x + 4, 11); for (let k = 1; k < 5; k++) { const xx = Math.round(X(t + step * k / 5) - left) + 0.5; g.moveTo(xx, 18); g.lineTo(xx, 22); } }
    g.stroke(); g.fillStyle = css.getPropertyValue('--accent-2');
    for (const cv of $rows.querySelectorAll('.tl-wave')) {
      if (cv.dataset.row) { paintClips(cv, size(cv, cv.parentElement.clientHeight), left, vw, css.getPropertyValue('--wave-' + cv.dataset.row) || css.getPropertyValue('--accent')); continue; }
      const stem = cv.dataset.stem, hh = cv.parentElement.clientHeight, g2 = size(cv, hh), pk = ST.peaks[stem];
      if (!pk) { if (pk === undefined) { ST.peaks[stem] = null; api.get(`/api/editor/${id}/peaks?stem=${encodeURIComponent(stem)}`).then((r) => { const bin = atob(r.peaks), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); ST.peaks[stem] = { rate: r.rate, a }; paint(); }).catch(() => { ST.peaks[stem] = false; }); } continue; }
      g2.fillStyle = css.getPropertyValue('--wave-' + stem) || css.getPropertyValue('--accent'); const mid = hh / 2, per = pk.rate / pf.zoom;
      for (let x = 0; x < vw; x++) { const i0 = Math.floor((left + x) * per), i1 = Math.max(i0 + 1, Math.floor((left + x + 1) * per)); if (i0 >= pk.a.length) break; let m = 0; for (let i = i0; i < i1 && i < pk.a.length; i++) if (pk.a[i] > m) m = pk.a[i]; const a = (m / 255) ** 2 * 2.2 * (mid - 2); g2.fillRect(x, mid - Math.min(mid - 1, a), 1, Math.max(1, Math.min(mid - 1, a) * 2)); }
    }
    // a footage clip shows its picture across its whole length: one frame per 16:9 tile the row's height makes, each the frame under the middle of the part of the clip that tile covers
    // (only the tiles on screen are asked for; the server caches every still)
    for (const c of $rows.querySelectorAll('.tl-row:not(.collapsed) > .clip.k-footage')) {
      const x = parseFloat(c.style.left), w = parseFloat(c.style.width); if (x + w < left - 200 || x > left + vw + 200) continue;
      const k = clipById(c.dataset.id); if (!k?.src) continue;
      const hh = Math.max(8, c.clientHeight), tw = Math.max(12, Math.round(hh * 16 / 9)), sp = k.speed == null ? 1 : +k.speed;
      const i0 = Math.max(0, Math.floor((left - 200 - x) / tw)), i1 = Math.min(Math.ceil(w / tw), Math.ceil((left + vw + 200 - x) / tw), i0 + 60);
      const sig = [k.src, k.in_s, sp, k.start_s, pf.zoom, tw, i0, i1].join('|'); if (c.dataset.film === sig) continue; c.dataset.film = sig;
      const layers = [];
      for (let i = i0; i < i1; i++) { const at = (i * tw + Math.min(w, (i + 1) * tw)) / 2, t = Math.max(0, (+k.in_s || 0) + T(at) * sp); layers.push(`url("/api/editor/${id}/thumb?file=${encodeURIComponent(k.src)}&t=${Math.round(t * 2) / 2}") ${i * tw}px center / ${tw}px auto no-repeat`); }
      c.style.backgroundImage = ''; c.style.background = layers.length ? layers.join(', ') + ', #1d2a4a' : '';
    }
  }
  /** Each sound clip's waveform inside its block: its source's peaks over [in, out), scaled by its gain and fades. Peaks load once per source. */
  function peaksOf(key, v) {
    const pk = ST.peaks[key]; if (pk !== undefined) return pk;
    ST.peaks[key] = null;
    api.get(`/api/editor/${id}/peaks?stem=${encodeURIComponent(key)}&v=${encodeURIComponent(v ?? '')}`).then((r) => { const bin = atob(r.peaks), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); ST.peaks[key] = { rate: r.rate, a }; paint(); }).catch(() => { ST.peaks[key] = false; });
    return null;
  }
  function paintClips(cv, g, left, vw, color) {
    g.fillStyle = color;
    for (const el of cv.parentElement.querySelectorAll('.clip[data-aid]')) {
      const x0 = parseFloat(el.style.left), w = parseFloat(el.style.width); if (x0 + w < left || x0 > left + vw) continue;
      const c = aclipById(el.dataset.aid); if (!c) continue;
      const pk = peaksOf('src:' + c.src, AU().sources[c.src]?.length_s); if (!pk) continue;
      const top = parseFloat(el.style.top) || 2, ht = parseFloat(el.style.height) || 20, mid = top + ht / 2, amp = Math.max(1, ht / 2 - 1), len = c.end_s - c.start_s;
      const gain = c.mute ? 0.15 : 10 ** ((c.gain_db || 0) / 20), fi = c.fade_in_s || 0, fo = c.fade_out_s || 0, inn = ST.aslip?.id === c.id ? ST.aslip.in_s : c.in_s, per = 1 / pf.zoom;
      for (let x = Math.max(0, Math.floor(x0 - left)), xb = Math.min(vw, Math.ceil(x0 + w - left)); x < xb; x++) {
        const t = (left + x - x0) * per, i0 = Math.floor((inn + t) * pk.rate), i1 = Math.max(i0 + 1, Math.floor((inn + t + per) * pk.rate)); if (i0 >= pk.a.length) break;
        let m = 0; for (let i = Math.max(0, i0); i < i1 && i < pk.a.length; i++) if (pk.a[i] > m) m = pk.a[i];
        const env = fi && t < fi ? t / fi : fo && t > len - fo ? Math.max(0, (len - t) / fo) : 1, a = Math.min(amp, (m / 255) ** 2 * 2.2 * amp * gain * env);
        g.fillRect(x, mid - a, 1, Math.max(1, a * 2));
      }
    }
  }
  $scroll.addEventListener('scroll', paint); new ResizeObserver(paint).observe($scroll);
  // middle button: grab the timeline and drag it (it follows the mouse, like Premiere's hand), instead of the browser's autoscroll
  $tl.addEventListener('pointerdown', (e) => {
    if (e.button !== 1) return; e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, y0 = e.clientY, l0 = $scroll.scrollLeft, t0 = $scroll.scrollTop, prev = $tl.style.cursor; $tl.style.cursor = 'grabbing';
    const mv = (m) => { $scroll.scrollLeft = l0 - (m.clientX - x0); $scroll.scrollTop = t0 - (m.clientY - y0); };
    const up = () => { $tl.style.cursor = prev; window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }, true);
  $tl.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }, true);   // no autoscroll circle
  $tl.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); }, true);
  const ZOOM_MAX = 300, zoomMin = () => Math.min(20, Math.max(0.02, ($scroll.clientWidth - 40) / (ST.doc?.duration || 60)));   // px per second: the whole video in view .. 10 px a frame
  const toSlider = (z) => clamp(Math.log(z / zoomMin()) / Math.log(ZOOM_MAX / zoomMin()), 0, 1), fromSlider = (v) => zoomMin() * Math.pow(ZOOM_MAX / zoomMin(), v);
  const $zoom = h('input.tl-zoomer', { type: 'range', min: 0, max: 1, step: 'any', title: 'Zoom: drag, = and −, Alt + wheel. Double-click (or \\) fits the whole video', 'aria-label': 'Zoom', oninput: (e) => setZoom(fromSlider(+e.target.value), null, true),
    onchange: () => { $zoom.blur(); el.focus({ preventScroll: true }); },   // the keys work again the moment the slider is let go
    onpointerdown: (e) => { const now = performance.now(); if (now - (+$zoom.dataset.down || 0) < 400) { e.preventDefault(); $zoom.dataset.down = 0; fitZoom(); $zoom.blur(); el.focus({ preventScroll: true }); } else $zoom.dataset.down = now; } });
  let zoomSave = 0;
  /** A new zoom moves what is already drawn (no rebuild), so the slider and the wheel stay smooth on a long edit. */
  function rezoom() {
    const d = ST.doc; if (!d) return; $inner.style.width = Math.ceil(X(d.duration) + 240) + 'px';
    for (const c of $rows.querySelectorAll('.clip')) { const k = c.dataset.aid ? aclipById(c.dataset.aid) : clipById(c.dataset.id); if (k) { c.style.left = X(k.start_s) + 'px'; c.style.width = Math.max(2, X(k.end_s - k.start_s) - 1) + 'px'; } }
    for (const nEl of $notes.querySelectorAll('.note[data-note]')) { const n = d.notes.find((x) => x.id === nEl.dataset.note); if (n) { nEl.style.left = X(n.start_s) + 'px'; nEl.style.width = n.end_s != null ? Math.max(14, X(n.end_s - n.start_s)) + 'px' : ''; } }
    drawRange(); placeHead(); paint();
  }
  /** Zoom around the mouse (anchorX, px in the view) or around the playhead, which is brought into view when it was outside. */
  function setZoom(z, anchorX = null, fromSliderDrag = false) {
    z = clamp(z, zoomMin(), ZOOM_MAX); const vw = $scroll.clientWidth, px = X(ST.t) - $scroll.scrollLeft;
    const ax = anchorX ?? (px >= 0 && px <= vw ? px : vw * 0.3), t = anchorX == null ? ST.t : T($scroll.scrollLeft + ax);
    pf.zoom = z; clearTimeout(zoomSave); zoomSave = setTimeout(savePrefs, 300); rezoom(); $scroll.scrollLeft = Math.max(0, X(t) - ax);
    if (!fromSliderDrag) $zoom.value = toSlider(z);
  }
  function fitZoom() { setZoom(zoomMin()); $scroll.scrollLeft = 0; }
  $scroll.addEventListener('wheel', (e) => { if (e.ctrlKey || e.altKey) { e.preventDefault(); setZoom(pf.zoom * (e.deltaY < 0 ? 1.25 : 0.8), e.clientX - $scroll.getBoundingClientRect().left); } else if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); $scroll.scrollLeft += e.deltaY; } }, { passive: false });
  // the playhead's time over the track names, as Premiere's: hours:minutes:seconds:frames
  function hmsf(t, fps = 30) { const f = Math.round(Math.max(0, t) * fps), nominal = Math.round(fps), s = Math.floor(f / nominal), p = (n) => String(n).padStart(2, '0'); return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(f % nominal)}`; };
  function placeHead() { $head.style.transform = `translateX(${X(ST.t)}px)`; const v = hmsf(ST.t, ST.doc?.fps || 30); if (document.activeElement !== $tlTc && $tlTc.value !== v) $tlTc.value = v; }
  const tcParse = (str, fps) => {
    let x = String(str).trim(); const sign = /^[+-]/.test(x) ? (x[0] === '-' ? -1 : 1) : 0; if (sign) x = x.slice(1).trim();
    let parts = x.split(/[:;.,\s]+/).filter(Boolean); if (!parts.length || parts.some((p) => !/^\d+$/.test(p))) return null;
    if (sign && parts.length === 1) return ST.t + sign * (+parts[0] / fps);   // +12: frames
    if (parts.length === 1 && parts[0].length > 2) { const d = parts[0]; parts = []; for (let i = d.length; i > 0; i -= 2) parts.unshift(d.slice(Math.max(0, i - 2), i)); }   // 1500 -> 15:00
    const [ff = 0, ss = 0, mm = 0, hh = 0] = parts.reverse().map(Number), t = ((hh * 60 + mm) * 60 + ss) + ff / fps;
    return sign ? ST.t + sign * t : t;
  };
  $tlTc.addEventListener('pointerdown', (e) => {
    if (document.activeElement === $tlTc || e.button !== 0 || !ST.doc) return;   // typing in it: the caret goes where clicked
    e.preventDefault(); const x0 = e.clientX, t0 = ST.t, fps = ST.doc.fps || 30; let moved = false;
    const move = (ev) => { const dx = ev.clientX - x0; if (!moved && Math.abs(dx) < 3) return; moved = true; document.body.style.cursor = 'ew-resize';
      shuttle(0); seek(clamp(Math.round(t0 * fps + dx * (ev.shiftKey ? 10 : 1)) / fps, 0, ST.doc.duration)); placeHead(); reveal(); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.style.cursor = '';
      if (!moved) { $tlTc.focus(); $tlTc.select(); } };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  });
  $tlTc.addEventListener('keydown', (e) => {
    e.stopPropagation();   // the editor's keys stay out while typing (Ctrl+C copies the time)
    if (e.key === 'Escape') { e.preventDefault(); $tlTc.blur(); }
    else if (e.key === 'Enter') { e.preventDefault(); const t = tcParse($tlTc.value, ST.doc?.fps || 30); if (t == null || !ST.doc) { toast('Type a time as hh:mm:ss:ff (or 1500 = 15 s, +12 = 12 frames on)', 'bad'); return; }
      shuttle(0); seek(clamp(t, 0, ST.doc.duration)); $tlTc.blur(); placeHead(); reveal(); }
  });
  $tlTc.addEventListener('blur', () => { $tlTc.value = hmsf(ST.t, ST.doc?.fps || 30); });

  // snapping: the playhead, every clip edge, the notes (the plan's scene starts are not drawn and do not snap)
  function snapper(skipId, skip) {   // skip: a Set of the ids that move along (a group drag), whose own edges are no target
    const d = ST.doc, pts = [0, ST.t]; if (!pf.snap) return () => ({ delta: 0, hit: null });
    for (const c of d.clips) if (c.id !== skipId && c.of !== skipId && c.id !== skipId + '~2' && !skip?.has(c.id) && !skip?.has(c.of)) pts.push(c.start_s, c.end_s);
    for (const a of d.audio?.clips || []) if (a.id !== skipId && a.track !== 'sfx' && !skip?.has(a.id)) pts.push(a.start_s, a.end_s);   // the sound's edges too (not the hundreds of SFX one-shots)
    for (const n of d.notes) { pts.push(n.start_s); if (n.end_s != null) pts.push(n.end_s); }
    const tol = 8 / pf.zoom;
    return (...ts) => { let best = null; for (const t of ts) for (const p of pts) { const dd = Math.abs(p - t); if (dd <= tol && (!best || dd < best.d)) best = { d: dd, delta: p - t, p }; } return { delta: best ? best.delta : 0, hit: best ? best.p : null }; };
  }
  const showSnap = (p) => { $snap.hidden = p == null; if (p != null) $snap.style.left = X(p) + 'px'; };
  const others = (track, selfId) => ST.doc.clips.filter((c) => c.track === track && c.id !== selfId && !c.of).sort((a, b) => a.start_s - b.start_s);
  /** Where a clip of length `dur` may sit on a track near `start` without overlapping: {start} or null. */
  function freeSpot(track, selfId, start, dur) {
    if (track === 'gfx') return { start: Math.max(0, start) };
    const o = others(track, selfId), mid = start + dur / 2; let lo = 0, hi = Infinity;
    for (const c of o) { if ((c.start_s + c.end_s) / 2 <= mid) lo = Math.max(lo, c.end_s); else { hi = c.start_s; break; } }
    if (hi - lo < dur - 1e-4) return null;
    return { start: clamp(start, lo, hi - dur) };
  }
  const timeAt = (e) => T(e.clientX - $inner.getBoundingClientRect().left);

  $notes.title = NOTE_HINT;
  $notes.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); el.focus({ preventScroll: true });
    const d = ST.doc, nEl = e.target.closest('.note'), n = nEl && d.notes.find((x) => x.id === nEl.dataset.note), x0 = e.clientX, snap = snapper(), at = (ev) => clamp(timeAt(ev), 0, d.duration);
    const pickNote = (nid, focus) => { ST.sel = { type: 'note', id: nid }; if (focus) ST.focusNote = nid; drawTimeline(); drawSide(); };
    let moved = false, res = null;
    if (n) {   // an existing note: its body moves it, a span's edges change where it starts or ends
      const r = nEl.getBoundingClientRect(), span = n.end_s != null, end0 = span ? n.end_s : n.start_s, mode = e.clientX - r.left < 6 ? 'l' : r.right - e.clientX < 6 ? 'r' : 'move', len = end0 - n.start_s;
      const move = (ev) => {
        if (!moved && Math.abs(ev.clientX - x0) < 3) return; moved = true; const dt = T(ev.clientX - x0);
        if (mode === 'move') { let s = clamp(n.start_s + dt, 0, d.duration - len); const k = snap(s, s + len); s = clamp(s + k.delta, 0, d.duration - len); showSnap(k.hit); res = { start_s: s, end_s: span ? s + len : null }; }
        else if (mode === 'l') { let s = n.start_s + dt; const k = snap(s); s = clamp(s + k.delta, 0, Math.max(0, end0 - 1)); showSnap(k.hit); res = { start_s: s, end_s: Math.max(end0, s + 1) }; }   // a span is at least a second
        else { let t = end0 + dt; const k = snap(t); t = clamp(t + k.delta, n.start_s + 1, Math.max(d.duration, n.start_s + 1)); showSnap(k.hit); res = { start_s: n.start_s, end_s: t }; }
        nEl.style.left = X(res.start_s) + 'px'; nEl.classList.toggle('span', res.end_s != null); nEl.style.width = res.end_s != null ? Math.max(14, X(res.end_s - res.start_s)) + 'px' : '';
        tip(ev, res.end_s != null ? tc(res.start_s, d.fps) + ' – ' + tc(res.end_s, d.fps) + '  (' + (res.end_s - res.start_s).toFixed(1) + ' s)' : tc(res.start_s, d.fps));
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); showSnap(null); $tip.hidden = true;
        if (!moved || !res) { seek(n.start_s); placeHead(); return pickNote(n.id); }
        seek(res.start_s); placeHead(); run([{ op: 'marker_set', id: n.id, start_s: res.start_s, end_s: res.end_s }]).then(() => pickNote(n.id)); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); return;
    }
    // the empty lane: drag = a note over that stretch, click = a note at that point
    const t0 = at(e) + snap(at(e)).delta, draft = h('div.note.span.draft'); let t1 = t0;
    const move = (ev) => { if (!moved && Math.abs(ev.clientX - x0) < 4) return; if (!moved) { moved = true; $notes.append(draft); } t1 = at(ev); const k = snap(t1); t1 = clamp(t1 + k.delta, 0, d.duration); showSnap(k.hit);
      const a = Math.min(t0, t1), b = Math.max(t0, t1); draft.style.left = X(a) + 'px'; draft.style.width = Math.max(2, X(b - a)) + 'px'; tip(ev, tc(a, d.fps) + ' – ' + tc(b, d.fps) + '  (' + (b - a).toFixed(1) + ' s)'); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); showSnap(null); $tip.hidden = true; draft.remove();
      const a = Math.min(t0, t1), b = Math.max(t0, t1); seek(a); placeHead();
      addNote(moved ? { op: 'marker_add', start_s: a, end_s: Math.max(b, a + 1), text: '' } : { op: 'marker_add', start_s: t0, text: '' }); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  });
  // Each command uses the object or time under the pointer when the menu opened.
  function goToTime(t) { shuttle(0); seek(t); placeHead(); reveal(); }
  function selectInTimeline(selection) {
    ST.sel = selection;
    drawTimeline(); drawSide();
  }
  function markSpan(start, end) { ST.range = {in:start, out:end}; drawRange(); }
  function noteAt(start, end) {
    goToTime(start);
    return addNote({op:'marker_add', start_s:start, ...(end == null ? {} : {end_s:end}), text:''});
  }
  function spanActions(start, end, what) {
    return [
      ['Mark ' + what + ' In and Out', () => markSpan(start, end)],
      end - start >= 1 ? ['Add note over ' + what, () => noteAt(start, end)] :
        ['Add note at start', () => noteAt(start)],
      ['Go to start', () => goToTime(start)],
      ['Go to end', () => goToTime(end)],
    ];
  }
  // Keep a copy independent of later edits and of the system text clipboard.
  // For clips the server snapshots the original media references, effects and links.
  const clipboard = () => timelineClipboard?.id === id ? timelineClipboard : null;
  function copyNote(n) {
    timelineClipboard = {id, note:{text:n.text, length:n.end_s == null ? null : n.end_s - n.start_s}};
    toast('Note copied');
  }
  function clipSelection() {
    const s = ST.sel, mates = linked();
    const ids = s.type === 'multi' ? s.ids : s.type === 'clip' ? [clipById(s.id)?.of || s.id] : mates.ids;
    const aids = s.type === 'multi' ? s.aids : s.type === 'aclip' ? [s.id] : mates.aids;
    return {ids,aids};
  }
  function cutLocked() {
    if (ST.sel?.type === 'note') return false;
    const {ids,aids} = clipSelection();
    return ids.some(key => ST.locks[clipById(key)?.track]) ||
      aids.some(key => ST.locks['a:' + aclipById(key)?.track]);
  }
  function copySelection() {
    if (!ST.sel || !hasSel(ST.sel)) return;
    if (ST.sel.type === 'note') return copyNote(ST.doc.notes.find(n => n.id === ST.sel.id));
    captureSelection(clipSelection(), false);
  }
  function cutSelection() {
    if (!ST.sel || !hasSel(ST.sel)) return;
    if (cutLocked()) return toast('Unlock the selected tracks before cutting.', 'bad');
    if (ST.sel.type === 'note') return cutNote(ST.sel.id);
    captureSelection(clipSelection(), true);
  }
  function cutNote(note) { captureSelection({note}, true); }
  function captureSelection(selection, cut) {
    const previous = timelineClipboard;
    if (previous?.cutting) return;
    const count = selection.note ? 1 : selection.ids.length + selection.aids.length;
    if (!count) return;
    const entry = timelineClipboard = {id, count, cutting:cut, movedNote:!!selection.note};
    const locked = Object.keys(ST.locks).filter(key => ST.locks[key]);
    // Paste can arrive before the server returns the snapshot. A failed cut
    // leaves the previous clipboard available, without pasting it by mistake.
    const request = cut ? run([{op:'cut', ...selection, locked}]).then(r => r?.results?.[0]) :
      api.post('/api/editor/' + id + '/copy', selection);
    entry.ready = request.catch(err => {
      if (entry === timelineClipboard && el.isConnected) toast(err.message, 'bad');
    }).then(snapshot => {
      entry.cutting = false;
      if (entry === timelineClipboard) {
        if (!snapshot) timelineClipboard = previous;
        else if (el.isConnected) {
          const label = selection.note ? 'Note' : count === 1 ? 'Clip' : count + ' clips';
          toast(label + (cut ? ' cut' : ' copied'));
        }
      }
      return snapshot;
    });
  }
  function compatibleTrack(target, tracks) {
    return target && tracks.some(key => ST.doc.tracks.find(tr => tr.id === key)?.kind === target.kind);
  }
  async function pasteAt(time, target) {
    const entry = clipboard();
    if (!entry) return;
    const fps = ST.doc.fps || 30;
    const start_s = Math.max(0, Math.round(time * fps) / fps);
    let cmd;
    if (entry.note) {
      const {text, length} = entry.note;
      cmd = {op:'marker_add', pasted:true, start_s, text, ...(length == null ? {} : {end_s:start_s + length})};
    } else {
      const snapshot = await entry.ready;
      if (!snapshot || !el.isConnected) return;
      // Clicking a different media type still gives a time, but keeps the original tracks.
      const track = compatibleTrack(target,snapshot.tracks) ? target.id : undefined;
      const locked = Object.keys(ST.locks).filter(key => ST.locks[key]);
      cmd = {op:'paste', token:snapshot.token, start_s, track, locked};
    }
    const result = (await run([cmd]))?.results?.[0];
    if (!result || !el.isConnected) return;
    goToTime(start_s);
    ST.range = null;
    if (entry.note || entry.movedNote) {
      selectInTimeline({type:'note',id:result.id});
    } else {
      const {ids, aids} = result;
      selectInTimeline(ids.length + aids.length > 1 ? {type:'multi',dir:'picked',ids,aids} :
        {type:ids.length ? 'clip' : 'aclip',id:ids[0] || aids[0]});
    }
    el.focus({preventScroll:true});
  }
  function noteMenu(e, n) {
    const done = n.status === 'done', span = n.end_s != null, len = span ? n.end_s - n.start_s : 0;
    const playhead = ST.t, setTime = (start_s, end_s) => run([{op:'marker_set', id:n.id, start_s, end_s}]);
    const items = [];
    if (!done) items.push(['Edit note', () => {
      goToTime(n.start_s);
      ST.focusNote = n.id;
      selectInTimeline({type:'note', id:n.id});
    }]);
    items.push(['Cut note   Ctrl+X', () => cutNote(n.id)]);
    items.push(['Copy note   Ctrl+C', () => copyNote(n)]);
    if (e.target.closest('.tl-notes')) items.push(...pasteActions(timeAt(e)));
    items.push([done ? 'Reopen note' : 'Mark done', () => run([{op:done ? 'marker_reopen' : 'marker_done', id:n.id, reply:n.reply || ''}])],
      ['Go to note', () => { goToTime(n.start_s); selectInTimeline({type:'note', id:n.id}); }]);
    if (span) items.push(['Mark note In and Out', () => markSpan(n.start_s, n.end_s)]);
    if (!done) {
      items.push(null, ['Move note to playhead', () => setTime(playhead, span ? playhead + len : null),
        Math.abs(playhead - n.start_s) < 0.001 || playhead + len > ST.doc.duration]);
      if (span) items.push(['Convert to point note', () => setTime(n.start_s, null)]);
      else if (Math.abs(n.start_s - playhead) >= 1)
        items.push(['Extend to playhead', () => setTime(Math.min(playhead,n.start_s), Math.max(playhead,n.start_s))]);
      const r = ST.range;
      if (r?.in != null && r.out - r.in >= 1) items.push(['Use marked range for note', () => setTime(r.in, r.out)]);
    }
    items.push(null, ['Delete note', () => run([{op:'marker_delete', id:n.id}])]);
    ctxMenu(e, items, (span ? 'Range note' : 'Note') + ' · ' + tc(n.start_s, ST.doc.fps));
  }
  function addTrackActions() {
    const count = ST.doc.tracks.filter(tr => tr.kind === 'video').length;
    return [['Add video track', () => run([{op:'track_add',kind:'video'}]), count >= 9],
      ['Add audio track', () => run([{op:'track_add',kind:'audio'}]), !ST.doc.audio]];
  }
  // Capture time and row before selecting a clip redraws the timeline.
  function pasteActions(time, tr) {
    const entry = clipboard();
    if (!entry) return [];
    const label = entry.note || entry.movedNote ? 'note' : entry.count === 1 ? 'clip' : entry.count + ' clips';
    return [['Paste ' + label + ' here   Ctrl+V', () => pasteAt(time,tr)]];
  }
  function emptyMenu(e, t) {
    const tr = ST.doc.tracks.find(x => x.id === ROW_OF(e.target)?.dataset.track);
    const notes = !!e.target.closest('.tl-notes'), ruler = !!e.target.closest('.tl-ruler');
    const gap = tr && gapAt(t);
    const items = [], entry = clipboard();
    const clicked = Math.max(0,timeAt(e));
    if (entry) items.push(...pasteActions(clicked,tr), null);
    items.push(['Add note here', () => noteAt(t)], ['Move playhead here', () => goToTime(t)]);
    const r = ST.range;
    if (r?.in != null && r.out - r.in >= 1) items.push(['Add note over marked range', () => noteAt(r.in, r.out)]);
    items.push(null, ['Mark In here', () => setMark('in',t)], ['Mark Out here', () => setMark('out',t)]);
    if (r) items.push(['Clear In and Out', () => { ST.range = null; drawRange(); }]);
    if (gap) items.push(null, ['Select gap', () => selectInTimeline({type:'gap', ...gap})],
      ['Close gap', () => { ST.sel = {type:'gap', ...gap}; closeGap(); }, ST.locks[tr.id] || tr.sync_lock === false]);
    if (!notes && splitCommands(t).length) items.push(['Split across tracks here', () => razorAll(t)]);
    if (!notes && !ruler) {
      items.push(null);
      if (tr) items.push([folded()[tr.id] ? 'Expand track' : 'Collapse track', () => fold(tr.id, !folded()[tr.id])]);
      items.push(...addTrackActions());
    }
    items.push(['Fit timeline', fitZoom]);
    ctxMenu(e, items, (tr?.label || (notes ? 'Notes' : 'Timeline')) + ' · ' + tc(entry ? clicked : t, ST.doc.fps));
  }
  const PIC_KEYS = ['pos', 'scale', 'opacity', 'zoom', 'push', 'crop', 'color', 'fit'];
  $tl.addEventListener('contextmenu', (e) => {
    if (!ST.doc || e.target.closest('.tl-heads, input, textarea, .ed-split')) return;
    e.preventDefault();
    const note = e.target.closest('.note[data-note]');
    if (note) {
      const n = ST.doc.notes.find(x => x.id === note.dataset.note);
      if (n) noteMenu(e,n);
      return;
    }
    const t = clamp(timeAt(e),0,ST.doc.duration), cEl = e.target.closest('.clip');
    if (!cEl) return emptyMenu(e,t);
    const here = pasteActions(t, ST.doc.tracks.find(x => x.id === ROW_OF(e.target)?.dataset.track));
    const items = [], f1 = 1 / (ST.doc.fps || 30);
    const g = ST.sel;
    if (g?.type === 'multi' && (cEl.dataset.aid ? g.aids.includes(cEl.dataset.aid) : g.ids.includes(cEl.dataset.id))) {
      const clips = [...g.ids.map(clipById), ...g.aids.map(aclipById)].filter(Boolean);
      if (!clips.length) return;
      const a = Math.min(...clips.map(c => c.start_s)), b = Math.max(...clips.map(c => c.end_s));
      const locked = clips.some(c => ST.locks[c.track] || ST.locks['a:' + c.track]);
      return ctxMenu(e, [['Cut selected clips   Ctrl+X', cutSelection, locked], ['Copy selected clips   Ctrl+C', copySelection], ...here, ...spanActions(a, b, 'selection'), null,
        ['Deselect all', () => selectInTimeline(null)],
        ['Delete selected clips   Del', deleteGroup, locked]], clips.length + ' selected');
    }
    if (cEl.dataset.aid) {
      const a = aclipById(cEl.dataset.aid);
      if (!a) return;
      selectInTimeline({type:'aclip', id:a.id, solo:g?.type === 'aclip' && g.id === a.id && g.solo});
      items.push(['Cut clip   Ctrl+X', cutSelection, cutLocked()], ['Copy clip   Ctrl+C', copySelection], ...here);
      const locked = !!ST.locks['a:' + a.track], picture = a.link?.cut || a.link?.slot;
      if (offSet().has('snd:' + a.src)) items.push(['Relink media…', () => mediaDialog('snd:' + a.src)]);
      items.push([a.mute ? 'Unmute clip' : 'Mute clip', () => run([{op:'audio_set', clip:a.id, fields:{mute:!a.mute}}]), locked]);
      if (!a.follows) items.push(['Split audio here', () => run([{op:'audio_split', clip:a.id, at_s:t}]),
        locked || Math.min(t - a.start_s, a.end_s - t) <= Math.max(0.02, f1)]);
      if (picture && clipById(picture)) items.push(['Select linked picture', () => selectInTimeline({type:'clip',id:picture})]);
      if (a.link?.sync_s0 != null) items.push(['Sync to picture', () => run([{op:'audio_sync',clip:a.id}]), locked]);
      items.push([picture ? 'Unlink picture   Ctrl+L' : 'Link to picture   Ctrl+L', toggleLink, locked],
        null, ...spanActions(a.start_s,a.end_s,'clip'), null,
        ['Ripple delete range across tracks   Ctrl+Shift+Del', () => rippleDeleteSpan(a), locked],
        ['Delete audio clip   Del', () => run([{op:'audio_delete',clip:a.id}]), locked]);
      return ctxMenu(e, items, 'Audio · ' + tc(t, ST.doc.fps));
    }
    const c = clipById(cEl.dataset.id);
    if (!c) return;
    const solo = g?.type === 'clip' && g.id === c.id && g.solo;
    selectInTimeline({type:'clip', id:c.id, solo});
    const object = c.of || ST.doc.clips.some(x => x.of === c.id) ? 'split screen' : 'clip';
    items.push(['Cut ' + object + '   Ctrl+X', cutSelection, cutLocked()], ['Copy ' + object + '   Ctrl+C', copySelection], ...here);
    const locked = !!ST.locks[c.track], pic = c.kind === 'footage' && !c.of, f = c.fields || {};
    if (offClip(c)) items.push(['Relink media…', () => mediaDialog(offClip(c).media)]);
    if (c.src || pic) items.push(['Show in source', () => showInSource(c, t)]);
    if (c.track !== 'gfx' && !c.of) items.push(['Split here', () => run([{op:'split', clip:c.id, at_s:t}]),
      locked || Math.min(t - c.start_s, c.end_s - t) <= Math.max(0.03, f1)]);
    if (ST.alinks.get(c.id)?.length) items.push(['Unlink audio   Ctrl+L', toggleLink, locked]);
    if (pic && !recoverWhy(c)) items.push(['Recover audio', () => recoverSound(c), locked]);
    if (pic) {
      const copied = attrClip?.kind === 'all' || attrClip?.kind === 'group' ? attrClip : null;
      items.push(null, ['Copy attributes', () => {
        attrClip = {kind:'all', from:c.id, fields:Object.fromEntries(PIC_KEYS.map(k => [k, f[k] ?? null]))};
        toast('Attributes copied'); drawSide();
      }], [copied?.kind === 'group' ? 'Paste ' + copied.group : 'Paste attributes',
        () => run([{op:'set',clip:c.id,fields:{...copied.fields}}]), !copied || locked],
      ['Reset attributes', () => run([{op:'set',clip:c.id,fields:Object.fromEntries(PIC_KEYS.map(k => [k,null]))}]),
        !PIC_KEYS.some(k => f[k] != null) || locked]);
    }
    if (items.length) items.push(null);
    items.push(...spanActions(c.start_s,c.end_s,'clip'), null);
    if (!c.of) items.push(['Ripple delete   Shift+Del', rippleDelete, locked]);
    items.push(['Ripple delete range across tracks   Ctrl+Shift+Del', () => rippleDeleteSpan(c), locked],
      ['Delete clip   Del', () => run([{op:'delete',clip:c.id,...(pf.linkSel === false || solo ? {linked:false} : {})}]), locked]);
    ctxMenu(e, items, (c.track === 'gfx' ? 'Graphic' : 'Video') + ' · ' + tc(t, ST.doc.fps));
  });
  $inner.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.tl-notes')) return;
    const cEl = e.target.closest('.clip'), d = ST.doc; el.focus({ preventScroll: true });
    if ((ST.tool === 'fwd' || ST.tool === 'back') && e.target.closest('.tl-rows')) return groupDown(e, true);   // select forward / backward: what is after (before) the click, then drag it
    if (cEl && ST.tool === 'select' && !e.altKey && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      return toggleClip(cEl.dataset);
    }
    if (cEl && ST.sel?.type === 'multi' && ST.tool === 'select' && (cEl.dataset.aid ? ST.sel.aids.includes(cEl.dataset.aid) : ST.sel.ids.includes(cEl.dataset.id)) && !atEdgeOf(e, cEl)) return groupDown(e, false);   // its edge: a trim, with the selection's clips whose edge lines up   // a clip of that selection: they all move
    if (!cEl && ST.tool === 'select' && e.target.closest('.tl-rows')) return marquee(e);   // empty track space: a click moves the playhead, a drag draws a box that selects
    if (!cEl) {   // ruler or empty track: move the playhead, drag to scrub
      const t0 = timeAt(e), inRow = !!e.target.closest('.tl-rows'); let moved = false;
      if (ST.sel && inRow) { ST.sel = null; drawTimeline(); drawSide(); }   // the ruler moves the playhead and keeps the selection (as Premiere); empty track space clears it
      const move = (ev) => { if (ev !== e && Math.abs(ev.clientX - e.clientX) > 3) moved = true; seek(clamp(timeAt(ev), 0, d.duration)); placeHead(); };
      move(e);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        const g = inRow && !moved && gapAt(t0); if (g) { ST.sel = { type: 'gap', a: g.a, b: g.b }; drawGap(); drawSide(); } };   // a click (no drag) on a stretch where every track is empty selects that gap
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); return;
    }
    if (cEl.dataset.aid) return audioDown(e, cEl);
    const c = clipById(cEl.dataset.id); if (!c) return;
    if (ST.tool === 'razor') { if (c.track !== 'gfx' && !c.of && !ST.locks[c.track]) { const s = snapper(c.id)(timeAt(e)); run([{ op: 'split', clip: c.id, at_s: timeAt(e) + s.delta }]); } return; }
    const solo = e.altKey && !c.src, sel0 = ST.sel, keepMulti = sel0?.type === 'multi' && sel0.ids.includes(c.id);   // Alt-click: one side of a linked pair (Alt-drag on footage slips it); an edge of a multi-selection keeps it
    if (!keepMulti && (ST.sel?.type !== 'clip' || ST.sel.id !== c.id || !!ST.sel.solo !== solo)) { ST.sel = { type: 'clip', id: c.id, ...(solo || (e.altKey && ST.alinks.has(c.id)) ? { solo: true } : {}) }; markSel(); drawSide(); }
    const links = linked().aids.map((aid) => [$rows.querySelector(`.clip[data-aid="${CSS.escape(aid)}"]`), aclipById(aid)]).filter(([x, a]) => x && a);   // its sound goes along
    if (ST.locks[c.track]) return;
    const r = cEl.getBoundingClientRect(), edge = Math.min(8, r.width / 3), footage = c.kind === 'footage' || c.kind === 'cut', tool = ST.tool, fr = 1 / (d.fps || 30);
    const mode = c.of ? 'slip' : (e.altKey || tool === 'slip') && c.src ? 'slip' : e.clientX - r.left < edge ? 'l' : r.right - e.clientX < edge ? 'r' : tool === 'slide' && c.track[0] === 'v' ? 'slide' : 'move';
    const x0 = e.clientX, y0 = e.clientY, snap = snapper(c.id), dur = c.end_s - c.start_s; let res = null, moved = false;
    const mt = (mode === 'l' || mode === 'r') && tool === 'select' ? edgeMates(c, mode, sel0) : null;   // what trims along (linked sound, the selection's lined-up edges)
    const move = (ev) => {
      const dt = T(ev.clientX - x0); if (!moved && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 6) return; moved = true; cEl.classList.add('dragging');
      if (mode === 'move') {
        let track = c.track; if (footage && c.kind === 'footage') { const row = ROW_OF(document.elementFromPoint(ev.clientX, ev.clientY)); if (row?.dataset.track?.startsWith('v') && !ST.locks[row.dataset.track]) track = row.dataset.track; }
        let start = Math.max(0, c.start_s + dt); const s = snap(start, start + dur); start += s.delta; showSnap(s.hit);
        const spot = freeSpot(track, c.id, start, dur); res = spot ? { start: spot.start, end: spot.start + dur, track } : null;
        cEl.classList.toggle('bad', !spot); const row = $rows.querySelector(`.tl-row[data-track="${track}"]`); if (row && cEl.parentElement !== row) row.append(cEl);
        cEl.style.left = X(spot ? spot.start : start) + 'px'; tip(ev, tc(spot ? spot.start : start, d.fps));
        if (links.length) { for (const [x, a] of links) x.style.left = X(Math.max(0, a.start_s + (spot ? spot.start : start) - c.start_s)) + 'px'; paint(); }
      } else if (mode === 'slide') {   // Slide: between its neighbours, which give and take
        const o = others(c.track, c.id), prev = o.filter((k) => k.end_s <= c.start_s + 1e-4).pop(), next = o.find((k) => k.start_s >= c.end_s - 1e-4);
        let start = c.start_s + dt; const s = snap(start, start + dur); start += s.delta; showSnap(s.hit);
        start = clamp(start, prev ? (Math.abs(prev.end_s - c.start_s) < fr ? prev.start_s + fr : prev.end_s) : 0, (next ? (Math.abs(next.start_s - c.end_s) < fr ? next.end_s - fr : next.start_s) : d.duration) - dur);
        res = { start, end: start + dur }; cEl.style.left = X(start) + 'px'; tip(ev, `${tc(start, d.fps)}  (${start >= c.start_s ? '+' : '−'}${Math.abs(start - c.start_s).toFixed(2)} s)`);
        if (links.length) { for (const [x, a] of links) x.style.left = X(Math.max(0, a.start_s + start - c.start_s)) + 'px'; paint(); }
      } else if (mode === 'l' || mode === 'r') {
        const o = c.track === 'gfx' ? [] : others(c.track, c.id), prev = o.filter((k) => k.end_s <= c.start_s + 1e-4).pop(), next = o.find((k) => k.start_s >= c.end_s - 1e-4);
        const touch = (k, t) => k && Math.abs(t) < fr;   // a neighbour right at this edge: the rolling edit trims it too
        const lo = tool === 'roll' && touch(prev, prev?.end_s - c.start_s) ? prev.start_s + fr : tool === 'ripple' ? 0 : prev ? prev.end_s : 0;
        const hi = tool === 'roll' && touch(next, next?.start_s - c.end_s) ? next.end_s - fr : tool === 'ripple' ? Infinity : next ? next.start_s : d.duration;
        if (mode === 'l') { let s0 = c.start_s + dt; const s = snap(s0); s0 += s.delta; showSnap(s.hit); s0 = clamp(s0, Math.max(lo, c.src ? c.start_s - (c.in_s - (c.room ? c.room[0] : 0)) / (c.speed || 1) : 0), c.end_s - 0.1); res = { start: s0, end: c.end_s }; }
        else { let e0 = c.end_s + dt; const s = snap(e0); e0 += s.delta; showSnap(s.hit); e0 = clamp(e0, c.start_s + 0.1, Math.min(hi, c.room ? c.start_s + (c.room[1] - c.in_s) / (c.speed || 1) : Infinity)); res = { start: c.start_s, end: e0 }; }
        if (mt?.mates.length) { const dd = clamp(mode === 'l' ? res.start - c.start_s : res.end - c.end_s, mt.lo, mt.hi); res = mode === 'l' ? { start: c.start_s + dd, end: c.end_s } : { start: c.start_s, end: c.end_s + dd }; mateShow(mt, mode, dd); paint(); }
        cEl.style.left = X(res.start) + 'px'; cEl.style.width = Math.max(2, X(res.end - res.start) - 1) + 'px'; tip(ev, `${tc(mode === 'l' ? res.start : res.end, d.fps)}  (${(res.end - res.start).toFixed(2)} s)`);
      } else { slipView ||= slipOverlay(c); const sp = c.speed || 1, in_s = clamp(c.in_s - dt * sp, 0, slipView.maxIn()); res = { in_s }; slipView.show(in_s); tip(ev, 'in ' + in_s.toFixed(2) + ' s'); }
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('keydown', esc, true); cEl.classList.remove('dragging'); showSnap(null); $tip.hidden = true; slipView?.close(); slipView = null;
      if (cancelled) return drawTimeline(); if (!moved) return; if (!res) return drawTimeline();
      const alone = pf.linkSel === false || ST.sel?.solo ? { linked: false } : {};
      if (mode === 'move') run([{ op: 'move', clip: c.id, start_s: res.start, ...(res.track !== c.track ? { track: res.track } : {}), ...alone }]);
      else if (mode === 'slide') run([{ op: 'slide', clip: c.id, start_s: res.start }]);
      else if (mode === 'slip') run([{ op: 'slip', clip: c.id, in_s: res.in_s }]);
      else if (tool === 'roll') run([{ op: 'roll', clip: c.id, side: mode === 'l' ? 'start' : 'end', to_s: mode === 'l' ? res.start : res.end }]);
      else run([{ op: 'trim', clip: c.id, ...(mode === 'l' ? { start_s: res.start } : { end_s: res.end }), ...(tool === 'ripple' ? { mode: 'ripple' } : {}) }, ...(mt?.mates.length ? mateCmds(mt, mode, mode === 'l' ? res.start - c.start_s : res.end - c.end_s) : [])]);   // one undo step
    };
    let slipView = null, cancelled = false; const esc = (ev) => { if (ev.key === 'Escape' && mode === 'slip') { ev.preventDefault(); ev.stopImmediatePropagation(); cancelled = true; up(); } };   // Esc gives the slip up
    e.preventDefault(); window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('keydown', esc, true);
  });
  /** A sound clip under the mouse: select it (with its linked picture), then drag its body (move), an edge (trim), Alt (slip), a top corner (fade) or its gain line. */
  function audioDown(e, cEl) {
    const d = ST.doc, a = aclipById(cEl.dataset.aid); if (!a) return;
    if (ST.tool === 'razor') { const t = timeAt(e), s = snapper(a.id)(t); run([{ op: 'audio_split', clip: a.id, at_s: t + s.delta }]); return; }
    const r = cEl.getBoundingClientRect(), edge = Math.min(8, r.width / 3), hd = e.target.closest('.fh, .gl'), atEdge = e.clientX - r.left < edge ? 'l' : r.right - e.clientX < edge ? 'r' : null;
    const sel0 = ST.sel, keepMulti = sel0?.type === 'multi' && sel0.aids.includes(a.id);
    if (!keepMulti && (ST.sel?.type !== 'aclip' || ST.sel.id !== a.id || !!ST.sel.solo !== e.altKey)) { ST.sel = { type: 'aclip', id: a.id, ...(e.altKey ? { solo: true } : {}) }; markSel(); drawSide(); }
    const mode = hd ? (hd.classList.contains('gl') ? 'gain' : hd.classList.contains('fi') ? 'fadein' : 'fadeout') : atEdge || (e.altKey ? 'slip' : 'move');   // Alt on an edge: a J/L cut; Alt on the body: slip
    const pic = linked().ids.map(clipById)[0], jl = !!(a.follows && a.link?.cut);   // its picture (linked selection) moves with it; a sound placed from its cut may reach past the cut's edges
    const ownGame = !!(a.follows && !a.added && a.link?.cut && a.track === 'game');   // a cut's own game sound: made from the cut, it stays on Game (server: audio_move refuses)
    const x0 = e.clientX, y0 = e.clientY, snap = snapper(a.id), len = a.end_s - a.start_s, srcLen = AU().sources[a.src]?.length_s || Infinity, fi = a.fade_in_s || 0, fo = a.fade_out_s || 0;
    const part = (sel) => cEl.querySelector(sel), row0 = cEl.parentElement, top0 = cEl.style.top, ht0 = cEl.style.height; let res = null, moved = false;
    const grow = ownGame && (mode === 'l' || mode === 'r') && a.link?.source_s && Math.abs(+(a.link.speed ?? 1) - 1) < 1e-6 ? cutSoundOf(a).catch(() => null) : null;   // its edges grow into the source's sound, as far as the source goes
    const mt = (mode === 'l' || mode === 'r') && !grow && !e.altKey && ST.tool === 'select' ? edgeMates(a, mode, sel0) : null;   // the linked picture and the selection's lined-up edges trim along
    let lim = null; grow?.then((r) => { if (r?.length_s) lim = { lo: a.start_s - (a.link.source_s[0] - r.file_s0), hi: a.start_s + (r.file_s0 + r.length_s - a.link.source_s[0]) }; });
    const move = (ev) => {
      const dt = T(ev.clientX - x0); if (!moved && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return; moved = true; cEl.classList.add('dragging');
      if (mode === 'move') {   // across: in time; up or down: onto another sound row (never a video row)
        let s = Math.max(0, a.start_s + dt); const k = snap(s, s + len); s = Math.max(0, s + k.delta); showSnap(k.hit);
        const row = ROW_OF(document.elementFromPoint(ev.clientX, ev.clientY)), tr = row && ST.doc.tracks.find((t) => t.id === row.dataset.track), key = tr?.kind === 'audio' && tr.clips ? tr.key : res?.track || a.track;
        const r2 = $rows.querySelector(`.tl-row[data-track="a:${CSS.escape(key)}"]`); if (r2 && cEl.parentElement !== r2) { r2.append(cEl); const home = r2 === row0; cEl.style.top = home ? top0 : '2px'; cEl.style.height = home ? ht0 : (r2.clientHeight - 5) + 'px'; }
        cEl.classList.toggle('bad', ownGame && key !== a.track);
        res = { op: 'audio_move', start_s: s, track: key }; cEl.style.left = X(s) + 'px'; tip(ev, tc(s, d.fps) + (key !== a.track ? '  → ' + (tr?.label || key) : ''));
      }
      else if (mode === 'l') { let s = a.start_s + dt; const k = snap(s); s += k.delta; showSnap(k.hit); s = clamp(s, Math.max(0, lim ? lim.lo : grow ? -Infinity : jl ? a.start_s - 10 : a.start_s - a.in_s), a.end_s - 0.05); if (mt?.mates.length) { s = a.start_s + clamp(s - a.start_s, mt.lo, mt.hi); mateShow(mt, 'l', s - a.start_s); } res = { op: 'audio_trim', start_s: s }; cEl.style.left = X(s) + 'px'; cEl.style.width = Math.max(2, X(a.end_s - s) - 1) + 'px'; tip(ev, `${tc(s, d.fps)}  (${(a.end_s - s).toFixed(2)} s)`); }
      else if (mode === 'r') { let t = a.end_s + dt; const k = snap(t); t += k.delta; showSnap(k.hit); t = clamp(t, a.start_s + 0.05, lim ? lim.hi : grow ? Infinity : jl ? a.end_s + 10 : a.start_s + srcLen - a.in_s); if (mt?.mates.length) { t = a.end_s + clamp(t - a.end_s, mt.lo, mt.hi); mateShow(mt, 'r', t - a.end_s); } res = { op: 'audio_trim', end_s: t }; cEl.style.width = Math.max(2, X(t - a.start_s) - 1) + 'px'; tip(ev, `${tc(t, d.fps)}  (${(t - a.start_s).toFixed(2)} s)`); }
      else if (mode === 'slip') { const inn = clamp(a.in_s - dt, 0, Math.max(0, srcLen - (a.out_s - a.in_s))); res = { op: 'audio_slip', in_s: inn }; ST.aslip = { id: a.id, in_s: inn }; tip(ev, 'in ' + inn.toFixed(2) + ' s'); }
      else if (mode === 'fadein') { const v = clamp(fi + dt, 0, len - fo); res = { op: 'audio_set', fields: { fade_in_s: Math.round(v * 1000) / 1000 } }; const k = part('.fh.fi'); if (k) k.style.left = `calc(${v / len * 100}% - 4px)`; tip(ev, 'fade in ' + v.toFixed(2) + ' s'); }
      else if (mode === 'fadeout') { const v = clamp(fo - dt, 0, len - fi); res = { op: 'audio_set', fields: { fade_out_s: Math.round(v * 1000) / 1000 } }; const k = part('.fh.fo'); if (k) k.style.right = `calc(${v / len * 100}% - 4px)`; tip(ev, 'fade out ' + v.toFixed(2) + ' s'); }
      else { const g = clamp(Math.round(((a.gain_db || 0) - (ev.clientY - y0) * (ev.shiftKey ? 0.05 : 0.25)) * 10) / 10, -60, 24); res = { op: 'audio_set', fields: { gain_db: g } }; const k = part('.gl'); if (k) k.style.top = gainY(g) + '%'; tip(ev, 'gain ' + fmtDb(g)); }
      paint();
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); cEl.classList.remove('dragging'); showSnap(null); $tip.hidden = true;
      if (!moved || !res) { ST.aslip = null; return; }
      const { op, ...rest } = res;
      if (op === 'audio_move' && rest.track !== a.track) {   // onto another sound row: the sound goes there (its linked picture keeps step in time); a cut's own game sound stays on Game
        if (ownGame) { toast(`${a.id} is its cut's own game sound, so it stays on Game. Unlink it first (${shortcut('Ctrl+L')}) to move it to another track`, 'bad'); return drawTimeline(); }
        const ds = rest.start_s - a.start_s, cmds = [{ op, clip: a.id, ...rest }]; if (pic && !ST.locks[pic.track] && Math.abs(ds) > 1e-6) cmds.unshift({ op: 'move', clip: pic.id, start_s: Math.max(0, pic.start_s + ds) });
        return run(cmds).then((r) => { const nid = r?.results?.at(-1)?.clip; if (nid) { ST.sel = { type: 'aclip', id: nid }; drawTimeline(); drawSide(); } });   // a generated clip comes back on the new row with a new id
      }
      if (op === 'audio_move') delete rest.track;
      if (grow && op === 'audio_trim' && ((rest.start_s ?? a.start_s) < a.start_s - 1e-4 || (rest.end_s ?? a.end_s) > a.end_s + 1e-4)) {   // a game sound dragged longer: it becomes a clip of its own (still linked), cut from the source's sound
        return grow.then((r) => { if (!r) { toast('Could not read the source sound of ' + a.link.cut, 'bad'); return drawTimeline(); }
          return run([{ op: 'audio_detach', clip: a.id, src: r.file, file_s0: r.file_s0, ...rest }]).then((x) => { const nid = x?.results?.[0]?.clip; if (nid) { ST.sel = { type: 'aclip', id: nid }; drawTimeline(); drawSide(); } }); });
      }
      if (op === 'audio_move' && pic && !ST.locks[pic.track]) return run([{ op: 'move', clip: pic.id, start_s: Math.max(0, pic.start_s + rest.start_s - a.start_s) }]);   // linked: the picture moves, its sound with it
      const along = op === 'audio_trim' && mt?.mates.length ? mateCmds(mt, mode, mode === 'l' ? rest.start_s - a.start_s : rest.end_s - a.end_s) : [];
      run([...along.filter((x) => x.op === 'trim'), { op, clip: a.id, ...rest }, ...along.filter((x) => x.op !== 'trim')]).then(() => { ST.aslip = null; paint(); });   // one undo step
    };
    e.preventDefault(); window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
  function tip(ev, text) { const r = $inner.getBoundingClientRect(); $tip.hidden = false; $tip.textContent = text; $tip.style.left = (ev.clientX - r.left + 12) + 'px'; $tip.style.top = (ev.clientY - r.top - 26) + 'px'; }
  // media dragged onto the tracks: from the footage list (picture) or the source monitor (ST.dragKind: 'av' picture and its sound, 'v' picture, 'a' sound).
  // Picture goes on a video row, sound alone on a sound row; a ghost shows where it lands (snapped like a clip), a wrong row refuses it.
  /** What of a media item goes in: the source monitor's in–out when it shows that item, else 5 s from its start (or from the in point). */
  const spanOf = (it) => { const r = ST.source?.item === it ? ST.source : null, a = r?.in ?? 0, len = r && r.out != null && r.out > a ? r.out - a : Math.min(it.length_s || 5, 5); return { in_s: (it.starts_s || 0) + a, len }; };
  const dropRow = (e) => { const row = ROW_OF(e.target), tid = row?.dataset.track, tr = tid && ST.doc.tracks.find((t) => t.id === tid); if (!tr || ST.locks[tid]) return null; return (ST.dragKind === 'a' ? tr.kind === 'audio' && tr.clips : tr.kind === 'video') ? { row, tr } : null; };
  const ghosts = [h('div.tl-ghost'), h('div.tl-ghost')];
  function ghost(row, at, len, tr) {   // the drop's ghost; with its sound, a second one on the game row
    const gRow = ST.dragKind === 'av' && tr?.kind === 'video' && AU() ? $rows.querySelector('.tl-row[data-track="a:game"]') : null;
    [row, gRow].forEach((r, i) => { const g = ghosts[i]; if (!r) return g.remove(); if (g.parentElement !== r) r.append(g); g.style.left = X(at) + 'px'; g.style.width = Math.max(2, X(len)) + 'px'; });
  }
  const dropAt = (e, len) => { const t = timeAt(e), k = snapper()(t, t + len); return { at: Math.max(0, t + k.delta), hit: k.hit }; };
  $inner.addEventListener('dragover', (e) => {
    if (!ST.dragItem || !ST.doc) return; const d = dropRow(e); if (!d) { ghost(null); showSnap(null); return; }
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; const len = spanOf(ST.dragItem).len, p = dropAt(e, len); showSnap(p.hit); ghost(d.row, p.at, len, d.tr);
  });
  $inner.addEventListener('dragleave', (e) => { if (!$inner.contains(e.relatedTarget)) { showSnap(null); ghost(null); } });
  $inner.addEventListener('drop', (e) => {
    const it = ST.dragItem, d = it && dropRow(e); showSnap(null); ghost(null); if (!d) return; e.preventDefault();
    const sp = spanOf(it), at = dropAt(e, sp.len).at;
    if (ST.dragKind === 'a') dropSound(it, sp, at, d.tr); else insertMedia(it, at, d.tr.id, ST.dragKind === 'av');
  });
  function insertMedia(it, at, track, sound) {
    const { in_s } = spanOf(it); let dur = spanOf(it).len;
    const next = others(track, null).find((c) => c.end_s > at + 1e-4);
    if (next && next.start_s <= at + 1e-4) return toast(`${track.toUpperCase()} is taken there`, 'bad');
    if (next) dur = Math.min(dur, next.start_s - at);
    run([{ op: 'add', src: it.src || it.file, start_s: at, duration_s: Math.max(0.2, dur), in_s, track, shows: it.name, ...(sound ? { audio: true } : {}) }]).then((res) => {
      const r = res?.results?.[0], nid = r?.clip; if (!nid) return; ST.sel = { type: 'clip', id: nid }; drawTimeline(); drawSide();
      if (sound && !r.sound && AU()) toast('No game sound track here: the picture went in alone', 'bad');
    });
  }
  /** Sound only: that span of the file's sound becomes a FLAC in the video's media twin (made once), then a new clip on the row it was dropped on. */
  async function dropSound(it, sp, at, tr) {
    pending++; drawSave(); let f;
    try { f = await api.post(`/api/editor/${id}/audio-extract`, { file: it.file, in_s: sp.in_s, out_s: sp.in_s + sp.len }); } catch (err) { return toast(err.message, 'bad'); } finally { pending--; drawSave(); }
    const res = await run([{ op: 'audio_add', src: f.file, track: tr.key, start_s: at, label: it.name }]), nid = res?.results?.[0]?.clip;
    if (nid) { ST.sel = { type: 'aclip', id: nid }; drawTimeline(); drawSide(); }
  }

  // ----- slipping (Alt-drag): the clip's new first and last frame over the picture, live, as in Premiere; the neighbours' frames small at the sides -----
  const srcUrl = (src) => `/player/${id}/animation/` + (/^([A-Za-z]:[\\/]|\/)/.test(src) ? '__abs/' + encodeURIComponent(src) : src.split('/').map(encodeURIComponent).join('/'));
  function slipOverlay(c) {
    const d = ST.doc, sp = c.speed || 1, len = (c.end_s - c.start_s) * sp, o = c.track === 'gfx' ? [] : others(c.track, c.of || c.id).filter((k) => k.src), prev = o.filter((k) => k.end_s <= c.start_s + 1e-3).pop(), next = o.find((k) => k.start_s >= c.end_s - 1e-3);
    const pane = (src, label, small) => {   // a hidden-controls video held on one frame; only the newest wanted time is ever seeked (stale ones are dropped)
      const v = h('video', { muted: true, preload: 'auto', playsInline: true }), t = h('span.ed-tc'), box = h('div.ed-slip-pane' + (small ? '.small' : ''), v, h('div.ed-slip-cap', h('b', label), t));
      let want = 0; const go = () => { if (v.readyState >= 1 && !v.seeking && Math.abs(v.currentTime - want) > 0.5 / d.fps) v.currentTime = want; };
      v.addEventListener('seeked', go); v.addEventListener('loadedmetadata', go); v.src = srcUrl(src);
      return { box, v, to(time) { want = Math.max(0, Math.min(time, (isFinite(v.duration) ? v.duration : 1e9) - 1 / d.fps)); t.textContent = tc(want, d.fps); go(); } };
    };
    const first = pane(c.src, 'First frame'), last = pane(c.src, 'Last frame'), before = prev && pane(prev.src, 'Before', true), after = next && pane(next.src, 'After', true);
    const box = h('div.ed-slip', before?.box, first.box, last.box, after?.box); $stage.append(box); togglePlay(false);
    if (before) before.to(prev.in_s + (prev.end_s - prev.start_s) * (prev.speed || 1) - 1 / d.fps); if (after) after.to(next.in_s);
    return { maxIn: () => (isFinite(first.v.duration) ? Math.max(0, first.v.duration - len) : 1e9),   // the last frame never runs past the media
      show(in_s) { first.to(in_s); last.to(in_s + len - sp / d.fps); }, close() { for (const p of [first, last, before, after]) if (p) { p.v.removeAttribute('src'); p.v.load(); } box.remove(); } };
  }

  // ----- right side: the selected clip, then the notes -----
  function drawSide() {
    const d = ST.doc; if (!d) return;
    const c = selClip(), open = d.notes.filter((n) => n.status !== 'done'), done = d.notes.filter((n) => n.status === 'done'), here = pf.notes !== 'all', under = here ? notesHere() : [];
    hereSig = under.map((n) => n.id).join(',');
    mount($side, ST.sel?.type === 'multi' && groupPanel(), c && clipPanel(c), selA() && audioPanel(selA()),
      h('div.ed-sec', h('div.ed-sec-head', h('b', 'Notes'), open.length > 0 && h('span.badge', { title: 'Open notes in this edit' }, open.length),
        h('div.seg.ed-seg-sm', { role: 'group', 'aria-label': 'Which notes' }, [['here', 'Here', 'Only the notes under the playhead'], ['all', 'All', 'Every note of this edit']].map(([v, label, title]) => h('button' + ((pf.notes || 'here') === v ? '.on' : ''), { type: 'button', title, onclick: () => { pf.notes = v; savePrefs(); drawSide(); } }, label))),
        h('span.spacer'), answerAll(id, d.notes), h('button.icon-btn.sm', { type: 'button', title: 'New note at the playhead or over the I/O range (M)', onclick: addNote }, ic('plus', 14))),
        d.notesWarning && h('div.ed-note-warn', { title: 'A warning about the notes: read it, then hide it' }, ic('warn', 13), h('span.grow', d.notesWarning), h('button.icon-btn.sm', { type: 'button', title: 'Checked, hide this', 'aria-label': 'Checked, hide this', onclick: () => run([{ op: 'notes_checked' }]) }, ic('x', 12))),
        !d.notes.length && h('p.muted.ed-empty', 'Drag on the Notes lane, or press M.'),
        here && d.notes.length > 0 && !under.length && h('p.muted.ed-empty', `No note here · ${d.notes.length} note${d.notes.length === 1 ? '' : 's'} in this edit`),
        here ? under.map(noteRow) : open.map(noteRow),
        !here && done.length > 0 && h('button.link.ed-done', { type: 'button', onclick: () => { pf.done = !pf.done; savePrefs(); drawSide(); } }, `${pf.done ? 'Hide' : 'Show'} ${done.length} done`), !here && pf.done && done.map(noteRow)));
  }
  // Here: a note shows while the playhead is on it (a point note for its first second). The one being written or scrubbed stays put.
  let hereSig = '';
  const editingNote = () => el.classList.contains('scrubbing') || ($side.contains(document.activeElement) && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName));
  const notesHere = () => ST.doc.notes.filter((n) => (ST.t >= n.start_s - 1e-3 && ST.t < (n.end_s ?? n.start_s + 1)) || ST.focusNote === n.id || (ST.sel?.type === 'note' && ST.sel.id === n.id && editingNote()));
  function followNotes() { if (!ST.doc || pf.notes === 'all' || ST.mode !== 'edit' || editingNote() || document.querySelector('.backdrop, .dialog')) return; if (notesHere().map((n) => n.id).join(',') !== hereSig) drawSide(); }
  function numField(label, value, { step = 1, min, max, title, onchange, disabled }) {
    return h('label.ed-num', { title }, h('span', label), h('input', { type: 'number', step, min, max, disabled, value: Math.round(value * 1000) / 1000, onchange: (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) onchange(v); }, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); e.stopPropagation(); } }));
  }
  const COLOR_N = { bright: 1, contrast: 1, sat: 1, hue: 0, gray: 0, sepia: 0, invert: 0 };
  // ----- copy / paste a clip's attributes: a whole group (its fields as they are) or one value (put through the other clip's own row, so X keeps that clip's Y) -----
  let attrClip = null;   // { kind: 'group', group, from, fields } | { kind: 'value', label, value, shown, from } | { kind: 'all', from, fields } (the clip menu)
  const VOICE = [['warm', 'Warm', 'Light: a little fuller and more even'], ['podcast', 'Podcast', 'Close to the microphone: full, even, soft S sounds'], ['radio', 'Radio', 'Strong: deep and dense, like a radio host']];   // lib/voicefx.mjs PRESETS
  const AGROUP_FIELDS = { Voice: ['voice_fx'], Volume: ['gain_db', 'pan'], Fades: ['fade_in_s', 'fade_out_s', 'fade_shape'] };   // a sound clip's groups (audioPanel)
  const GROUP_FIELDS = { Position: ['pos', 'scale', 'opacity', 'zoom', 'push'], Crop: ['crop'], Color: ['color'], Clip: ['speed', 'fit'] };
  $heads.addEventListener('contextmenu', e => {
    if (!ST.doc || e.target.closest('input, textarea')) return;
    const key = e.target.closest('.tl-head[data-track]')?.dataset.track;
    const tr = ST.doc.tracks.find(t => t.id === key);
    if (e.target.closest('.tl-noteshead')) return ctxMenu(e, [
      ['Add note at playhead', () => noteAt(ST.t)],
      [folded().notes ? 'Expand notes' : 'Collapse notes', () => fold('notes', !folded().notes)],
    ], 'Notes');
    if (!tr) return ctxMenu(e, [['Fit timeline', fitZoom], ...addTrackActions()], 'Timeline');
    const track = fields => run([{op:'track',track:key,...fields}]);
    const group = groupAt(0,'fwd',key), items = [];
    if (group.ids.length || group.aids.length) items.push(['Select clips on track', () => selectInTimeline(group)]);
    if (tr.kind !== 'audio') items.push([ST.locks[key] ? 'Unlock track' : 'Lock track', () => {
      ST.locks[key] = !ST.locks[key]; drawTimeline();
    }]);
    if (tr.clips) {
      items.push([tr.mute ? 'Unmute track' : 'Mute track', () => run([{op:'audio_track',track:tr.key,mute:!tr.mute}])],
        [ST.solo[key] ? 'Stop solo preview' : 'Solo in preview', () => toggleSolo(key)]);
    }
    items.push([ST.doc.hidden[key] ? 'Enable in preview' : 'Disable in preview', () => track({on:!!ST.doc.hidden[key]})],
      [tr.sync_lock === false ? 'Enable sync lock' : 'Disable sync lock', () => track({sync_lock:tr.sync_lock === false})]);
    if (tr.kind === 'video' || tr.key === 'game')
      items.push([tr.targeted ? 'Untarget track' : 'Target track', () => track({targeted:!tr.targeted})]);
    items.push(null, [folded()[key] ? 'Expand track' : 'Collapse track', () => fold(key, !folded()[key])],
      ['Reset track height', () => resetTrack(tr)], null, ...addTrackActions());
    ctxMenu(e, items, tr.label);
  });
  function toggleSolo(key) {
    if (ST.solo[key]) delete ST.solo[key]; else ST.solo[key] = true;
    hiddenSig = ''; applyHidden(); drawTimeline();
  }

  let ctxEl = null, ctxEvents;
  function closeCtx() {
    ctxEvents?.abort(); ctxEvents = null;
    ctxEl?.remove(); ctxEl = null;
  }
  function ctxMenu(e, items, heading) {
    e.preventDefault(); closeCtx(); dismissPopover();
    const doc = e.target.ownerDocument, win = doc.defaultView;
    const menu = ctxEl = h('div.ed-ctx', {role:'menu','aria-label':heading || 'Options',tabindex:-1},
      heading && h('div.ed-ctx-title', heading),
      items.map(item => {
        if (!item) return h('hr',{role:'separator'});
        const [label, fn, off] = item, [text, keys] = label.split(/ {3,}/);
        return h('button', {type:'button', role:'menuitem', tabindex:-1, disabled:!!off, dataset:keys ? {shortcut:keys} : undefined,
          onclick:() => { closeCtx(); if (el.isConnected) fn(); }},
          h('span',shortcut(text)), keys && h('kbd',shortcut(keys)));
      }));
    doc.body.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = clamp(e.clientX, 4, win.innerWidth - r.width - 4) + 'px';
    menu.style.top = clamp(e.clientY, 4, win.innerHeight - r.height - 4) + 'px';
    ctxEvents = new AbortController();
    const opts = {capture:true,signal:ctxEvents.signal};
    doc.addEventListener('pointerdown', ev => { if (!menu.contains(ev.target)) closeCtx(); }, opts);
    win.addEventListener('resize',closeCtx,opts);
    win.addEventListener('blur',closeCtx,{signal:opts.signal});
    doc.addEventListener('keydown', ev => {
      ev.stopImmediatePropagation();
      if (ev.key === 'Escape' || ev.key === 'Tab') {
        ev.preventDefault(); closeCtx(); el.focus({preventScroll:true}); return;
      }
      const buttons = [...menu.querySelectorAll('button:enabled')];
      if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && /^[xcv]$/i.test(ev.key)) {
        ev.preventDefault();
        if (!ev.repeat) buttons.find(b => b.dataset.shortcut === 'Ctrl+' + ev.key.toUpperCase())?.click();
        return;
      }
      const i = buttons.indexOf(doc.activeElement);
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault(); if (!ev.repeat) buttons[i]?.click(); return;
      }
      if (!['Home','End','ArrowDown','ArrowUp'].includes(ev.key)) return;
      ev.preventDefault();
      const last = buttons.length - 1;
      const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? last :
        ev.key === 'ArrowDown' ? (i >= last ? 0 : i + 1) : (i <= 0 ? last : i - 1);
      buttons[next]?.focus();
    }, opts);
    menu.focus({preventScroll:true});
  }
  /** A value in a number box like the others, with ◀ ▶ on its sides (a step each) and click-drag left / right on it to change it (Ctrl: 10 times finer):
   *  the player shows it while dragged (live), it is saved once on release, an arrow click or Enter (commit). A click without a drag types into it. */
  function scrubField(label, value, { min, max, step = 1, neutral, title, disabled, live, commit, unit = '', icon }) {
    const dec = Math.max(0, (String(step).split('.')[1] || '').length), fix = (v) => clamp(+(Math.round(v / step) * step).toFixed(dec), min, max);
    const n = h('input', { type: 'number', min, max, step, value: +(+value).toFixed(dec), disabled });
    n.addEventListener('change', () => { const v = parseFloat(n.value); if (Number.isFinite(v)) { n.value = fix(v); commit(fix(v)); } });
    n.addEventListener('keydown', (e) => { if (e.key === 'Enter') n.blur(); });   // other keys go on to the editor (Space plays)
    const nudge = (d) => { if (disabled) return; const v = fix((parseFloat(n.value) || 0) + d * step); n.value = v; if (live) live(v); commit(v); };
    const arrow = (d) => h('button.ed-arr', { type: 'button', tabIndex: -1, disabled, title: d < 0 ? `Less (or drag the number left)` : `More (or drag the number right)`, onclick: (e) => { e.preventDefault(); nudge(d); } }, ic(d < 0 ? 'chevL' : 'chevR', 12));
    n.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.shiftKey || disabled || document.activeElement === n) return;   // already typing: the cursor works as usual; Shift+click pastes (the row's own handler)
      e.preventDefault(); const x0 = e.clientX, v0 = parseFloat(n.value) || 0; let moved = false, v = v0;
      const mv = (ev) => { const dx = ev.clientX - x0; if (!moved && Math.abs(dx) < 3) return; if (!moved) { moved = true; document.body.classList.add('ed-scrubbing'); }
        v = fix(v0 + Math.round(dx / (ev.ctrlKey || ev.metaKey ? 10 : 2)) * step); if (String(v) !== n.value) { n.value = v; if (live) live(v); } };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); document.body.classList.remove('ed-scrubbing'); if (moved) { if (v !== v0) commit(v); } else { n.focus(); n.select(); } };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    });
    n.addEventListener('dblclick', () => { if (neutral == null || disabled) return; n.value = neutral; if (live) live(neutral); commit(neutral); });
    const atN = neutral == null || Math.abs(+value - neutral) < 1e-9;
    const reset = h('button.ed-reset', { type: 'button', tabIndex: -1, disabled: disabled || atN, title: neutral == null ? '' : atN ? `${label} is at its default (${neutral}${unit})` : `Back to the default: ${neutral}${unit}`, onclick: (e) => { e.preventDefault(); if (neutral == null) return; n.value = neutral; if (live) live(neutral); commit(neutral); } }, ic('reset', 12));
    return h('label.ed-prop', { title: (title || label) + ' · drag the number left or right (Ctrl: finer), or click the arrows · Shift+right-click copies it, Shift+click pastes' + (neutral != null ? ` · double-click: back to ${neutral}${unit}` : '') }, icon ? ic(icon, 14) : h('i'), h('span', label), h('span.ed-prop-v', arrow(-1), n, arrow(1)), neutral != null ? reset : h('i'));
  }
  /** The selected sound clip: gain, pan, fades, where it starts and what part of its source it plays; mute, delete, and the picture it is linked to. */
  // ----- select forward / backward (A, Shift+A): every clip after (before) a point, on all tracks or one; drag to move them together, Delete removes them -----
  const ownGameA = (a) => !!(a.follows && !a.added && a.link?.cut && a.track === 'game');
  function toggleClip({ id, aid }) {
    const picture = id && clipById(id), audio = aid && aclipById(aid);
    if (picture?.of || (!picture && !audio) || ST.locks[picture ? picture.track : 'a:' + audio.track]) return;
    const s = ST.sel;
    const ids = new Set(s?.type === 'multi' ? s.ids : s?.type === 'clip' ? [s.id] : []);
    const aids = new Set(s?.type === 'multi' ? s.aids : s?.type === 'aclip' ? [s.id] : []);
    if (s && s.type !== 'multi') {
      const paired = linked();
      for (const i of paired.ids) if (!ST.locks[clipById(i)?.track]) ids.add(i);
      for (const i of paired.aids) if (!ST.locks['a:' + aclipById(i)?.track]) aids.add(i);
    }
    const remove = picture ? ids.has(id) : aids.has(aid);
    const change = (set, key) => remove ? set.delete(key) : set.add(key);
    if (picture) change(ids, id); else change(aids, aid);
    if (pf.linkSel !== false) {
      const parent = id || audio.link?.cut || audio.link?.slot;
      const clip = parent && clipById(parent);
      if (clip && !ST.locks[clip.track]) {
        change(ids, parent);
        for (const key of ST.alinks.get(parent) || []) {
          const a = aclipById(key);
          if (a && !ST.locks['a:' + a.track]) change(aids, key);
        }
      }
    }
    const count = ids.size + aids.size;
    ST.sel = !count ? null : count === 1
      ? { type: ids.size ? 'clip' : 'aclip', id: [...ids, ...aids][0] }
      : { type: 'multi', dir: 'picked', ids: [...ids], aids: [...aids] };
    drawTimeline(); drawSide();
  }
  function groupAt(t, dir, track) {
    const d = ST.doc, side = (s, e) => (dir === 'fwd' ? e > t + 1e-6 : s < t - 1e-6), ids = new Set(), aids = new Set();
    for (const c of d.clips) if (!c.of && !ST.locks[c.track] && (!track || c.track === track) && side(c.start_s, c.end_s)) ids.add(c.id);
    for (const a of AU()?.clips || []) if (!ST.locks['a:' + a.track] && (!track || 'a:' + a.track === track) && side(a.start_s, a.end_s)) aids.add(a.id);
    if (pf.linkSel !== false && !track) {   // linked selection: a picture brings its sound, a sound its picture
      for (const i of [...ids]) for (const a of ST.alinks.get(i) || []) if (aclipById(a) && !ST.locks['a:' + aclipById(a).track]) aids.add(a);
      for (const a of [...aids]) { const p = aclipById(a)?.link; const pid = p?.cut || p?.slot; if (pid && clipById(pid) && !ST.locks[clipById(pid).track]) ids.add(pid); }
    }
    return { type: 'multi', dir, t, ...(track ? { track } : {}), ids: [...ids], aids: [...aids] };
  }
  /** The commands that move (dt seconds) or delete the selection: a picture takes its linked sound along unless part of that sound stays behind. */
  function groupCmds(g, dt) {
    const ids = g.ids.map(clipById).filter(Boolean), sel = new Set(g.aids), cmds = [], carried = new Set();
    for (const c of ids) {
      const mine = ST.alinks.get(c.id) || [], whole = mine.every((a) => sel.has(a)), withSound = pf.linkSel !== false ? whole || (!g.track && g.dir !== 'picked') : whole;
      if (withSound) for (const a of mine) carried.add(a);
      cmds.push(dt == null ? { op: 'delete', clip: c.id, ...(withSound ? {} : { linked: false }) } : { op: 'move', clip: c.id, start_s: Math.max(0, c.start_s + dt), ...(withSound ? {} : { linked: false }) });
    }
    let skipped = 0;
    for (const aid of g.aids) {
      const a = aclipById(aid); if (!a || carried.has(aid)) continue;
      if (dt != null && ownGameA(a)) { skipped++; continue; }   // a cut's own game sound only moves with its cut
      cmds.push(dt == null ? { op: 'audio_delete', clip: aid } : { op: 'audio_move', clip: aid, start_s: Math.max(0, a.start_s + dt) });
    }
    return { cmds, skipped };
  }
  function groupDown(e, pick) {
    const d = ST.doc, x0 = e.clientX;
    if (pick) {
      const row = ROW_OF(e.target), track = (e.ctrlKey || e.metaKey) && row?.dataset.track ? row.dataset.track : null;
      ST.sel = groupAt(timeAt(e), ST.tool, track); drawTimeline(); drawSide();
      if (!ST.sel.ids.length && !ST.sel.aids.length) { ST.sel = null; drawSide(); return; }
    }
    const g = ST.sel, els = [...g.ids.map((i) => [$rows.querySelector(`.clip[data-id="${CSS.escape(i)}"]`), clipById(i)]), ...[...new Set([...g.aids, ...g.ids.flatMap((i) => ST.alinks.get(i) || [])])].map((a) => [$rows.querySelector(`.clip[data-aid="${CSS.escape(a)}"]`), aclipById(a)])].filter(([x, c]) => x && c);
    const first = Math.min(...els.map(([, c]) => c.start_s)), moving = new Set(g.ids);
    const clash = (dt) => g.ids.map(clipById).some((c) => c && c.track[0] === 'v' && d.clips.some((o) => o.track === c.track && !moving.has(o.id) && !o.of && o.start_s < c.end_s + dt - 1e-3 && o.end_s > c.start_s + dt + 1e-3));   // two cuts of a track never overlap
    // snapping as for one clip: the group's outer edges on each track (its first start, its last end) stick to the playhead, the clips that stay, notes
    const snap = snapper(null, new Set(els.map(([, c]) => c.id))), edges = new Map();
    for (const [, c] of els) { const k = c.track || 'a', o = edges.get(k); edges.set(k, o ? [Math.min(o[0], c.start_s), Math.max(o[1], c.end_s)] : [c.start_s, c.end_s]); }
    const edgeTs = [...edges.values()].flat();
    let dt = 0, moved = false;
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) < 3) return; moved = true;
      const raw = T(ev.clientX - x0), k = snap(...edgeTs.map((t) => t + raw)); dt = Math.max(-first, raw + k.delta); showSnap(dt === raw + k.delta ? k.hit : null); const bad = clash(dt);
      for (const [x, c] of els) { x.style.left = X(c.start_s + dt) + 'px'; x.classList.add('dragging'); x.classList.toggle('bad', bad); }
      tip(ev, `${dt >= 0 ? '+' : '−'}${Math.abs(dt).toFixed(2)} s  (${g.ids.length + g.aids.length} clips)`); paint();
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); $tip.hidden = true; showSnap(null);
      for (const [x] of els) x.classList.remove('dragging', 'bad');
      if (!moved || Math.abs(dt) < 1e-4) return drawTimeline();
      if (clash(dt)) { toast('Those cuts would overlap other cuts on their track: nothing was moved', 'bad'); return drawTimeline(); }
      const { cmds, skipped } = groupCmds(g, dt); if (skipped) toast(`${skipped} game sound${skipped === 1 ? '' : 's'} stayed with ${skipped === 1 ? 'its cut' : 'their cuts'} (not selected)`);
      run(cmds);
    };
    e.preventDefault(); window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
  function deleteGroup() {
    const g = ST.sel; if (g?.type !== 'multi') return; const n = g.ids.length + g.aids.length;
    if (g.ids.some(id => ST.locks[clipById(id)?.track]) || g.aids.some(id => ST.locks['a:' + aclipById(id)?.track])) return toast('Unlock the selected tracks first', 'bad');
    const go = () => { const { cmds } = groupCmds(g, null); ST.sel = null; run(cmds); };
    if (n > 3) confirmDialog(`Every selected clip${g.dir === 'picked' || g.dir === 'box' ? '' : ` ${g.dir === 'fwd' ? 'from' : 'up to'} ${tc(g.t, ST.doc.fps)}`}${g.track ? ' on that track' : ''} goes (a gap stays where they were). ${shortcut('Ctrl+Z')} brings them back.`, { title: `Delete ${n} clips?`, ok: 'Delete', danger: true }).then((y) => y && go());
    else go();
  }
  /** Drag a box over empty track space: every clip it touches is selected (with what is linked to it, when linked selection is on); Shift or Ctrl adds to the selection.
   *  A click without a drag moves the playhead (and selects an empty gap), as before. */
  function marquee(e) {
    const d = ST.doc, ir = $inner.getBoundingClientRect(), x0 = e.clientX - ir.left, y0 = e.clientY - ir.top, t0 = timeAt(e), add = e.shiftKey || e.ctrlKey || e.metaKey;
    const keep = add && ST.sel ? (ST.sel.type === 'multi' ? { ids: ST.sel.ids, aids: ST.sel.aids } : ST.sel.type === 'clip' ? { ids: [ST.sel.id], aids: [] } : ST.sel.type === 'aclip' ? { ids: [], aids: [ST.sel.id] } : null) : null;
    let box = null;
    const pick = (ev) => {
      const r = $inner.getBoundingClientRect(), xa = Math.min(x0, ev.clientX - r.left), xb = Math.max(x0, ev.clientX - r.left), ya = Math.min(y0, ev.clientY - r.top), yb = Math.max(y0, ev.clientY - r.top);
      Object.assign(box.style, { left: xa + 'px', top: ya + 'px', width: xb - xa + 'px', height: yb - ya + 'px' });
      const ids = new Set(keep?.ids || []), aids = new Set(keep?.aids || []);
      for (const x of $rows.querySelectorAll('.clip')) {
        const q = x.getBoundingClientRect(), qa = q.left - r.left, qb = q.right - r.left, qt = q.top - r.top, qd = q.bottom - r.top; if (qb < xa || qa > xb || qd < ya || qt > yb) continue;
        const row = x.closest('.tl-row')?.dataset.track; if (row && ST.locks[row]) continue;
        if (x.dataset.aid) aids.add(x.dataset.aid); else if (x.dataset.id) { const c = clipById(x.dataset.id); if (c && !c.of) ids.add(c.id); }
      }
      if (pf.linkSel !== false) { for (const i of [...ids]) for (const a of ST.alinks.get(i) || []) if (!ST.locks['a:' + aclipById(a)?.track]) aids.add(a); for (const a of [...aids]) { const p = aclipById(a)?.link; const pid = p?.cut || p?.slot; if (pid && clipById(pid) && !ST.locks[clipById(pid).track]) ids.add(pid); } }
      ST.sel = ids.size + aids.size ? { type: 'multi', dir: 'box', t: Math.min(t0, timeAt(ev)), ids: [...ids], aids: [...aids] } : null; markSel();
    };
    const move = (ev) => {
      if (!box) { if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return; box = h('div.tl-marquee'); $inner.append(box); if (!keep) { ST.sel = null; markSel(); } }
      pick(ev); tip(ev, `${ST.sel ? ST.sel.ids.length + ST.sel.aids.length : 0} clips`);
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); $tip.hidden = true;
      if (!box) { if (ST.sel && !add) { ST.sel = null; drawTimeline(); } seek(clamp(t0, 0, d.duration)); placeHead(); const g = gapAt(t0); if (g) { ST.sel = { type: 'gap', a: g.a, b: g.b }; drawGap(); } drawSide(); return; }
      box.remove(); drawTimeline(); drawSide();
    };
    e.preventDefault(); window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
  const groupWhat = (g) => (g.dir === 'picked' ? 'selected' : g.dir === 'box' ? 'boxed' : `${g.dir === 'fwd' ? 'from' : 'up to'} ${tc(g.t, ST.doc.fps)}`);
  function groupPanel() {
    const g = ST.sel, n = g.ids.length + g.aids.length, tr = g.track && ST.doc.tracks.find((t) => t.id === g.track);
    return h('div.ed-sec', h('div.ed-sec-head', h('b', `${n} clip${n === 1 ? '' : 's'}`), h('small.muted', `${groupWhat(g)}${tr ? ' · ' + tr.label : ''}`), h('span.spacer'),
      h('button.icon-btn.sm', { type: 'button', title: 'Delete the selected clips (Del)', onclick: deleteGroup }, ic('trash', 14))),
      h('p.ed-desc', 'Drag to move together. Shift-click to add or remove clips. Esc clears the selection.'));
  }
  /** The source sound around a cut's own game sound (120 s to spare each side, never past the source): what its edges can grow into. */
  const cutSoundOf = (a) => { const L = a.link, cut = clipById(L.cut); return api.post(`/api/editor/${id}/cut-sound`, { source: L.source, file: L.source === L.cut ? cut?.src : null, s0: L.source_s[0], s1: L.source_s[1] }); };
  /** The effects panel's groups and values, one component for a picture clip and a sound clip: a group = icon, title, copy / paste / reset; a value = icon, drag or ◀ ▶,
   * Shift+right-click copies, Shift+click pastes. owner: the clip id; set(fields) writes them; look(fields) previews while dragging (or null). */
  function fxKit(owner, set, look, groupFields) {
      const rowF = {};   // a value's name -> how this clip writes it (for a pasted value)
      const sl = (label, v, o, toF) => { rowF[label] = toF; const el = scrubField(label, v, { ...o, live: look ? (x) => look(toF(x)) : undefined, commit: (x) => set(toF(x)) }); attachCopy(el, label, v, o.unit || ''); return el; };
      const shownV = (v) => +(+v).toFixed(2);
      const flash = (el) => { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); };
      function attachCopy(el, label, v, unit) {
        const copyV = () => { attrClip = { kind: 'value', label, value: v, shown: `${shownV(v)}${unit}`, from: owner }; flash(el); toast(`${label} copied`); drawSide(); };
        const pasteV = () => { const g = el.closest('.ed-grp')?.dataset.grp;
          if (attrClip?.kind === 'value' && attrClip.label === label && rowF[label]) { flash(el); return set(rowF[label](attrClip.value)); }
          if (attrClip?.kind === 'group' && attrClip.group === g) { flash(el.closest('.ed-grp')); return set({ ...attrClip.fields }); }   // a copied group pasted on one of its values: the whole group
          toast(attrClip ? `The copy is ${attrClip.kind === 'value' ? attrClip.label : attrClip.group}: Shift+click a ${attrClip.kind === 'value' ? attrClip.label : attrClip.group} box` : 'Nothing copied: Shift+right-click a value or a group first', 'bad'); };
        el.addEventListener('pointerdown', (e) => { if (e.button === 0 && e.shiftKey) { e.preventDefault(); e.stopPropagation(); pasteV(); } }, true);
        el.addEventListener('click', (e) => { if (e.shiftKey) { e.preventDefault(); e.stopPropagation(); } }, true);   // no label click on its box
        el.addEventListener('contextmenu', (e) => { if (e.shiftKey) { e.preventDefault(); e.stopPropagation(); return copyV(); } const p = attrClip?.kind === 'value' && attrClip.label === label ? attrClip : null;
          ctxMenu(e, [[`Copy ${label} (${shownV(v)}${unit})   Shift+right-click`, copyV],
            [p ? `Paste ${label} (${p.shown} from ${p.from})   Shift+click` : `Paste ${label}`, pasteV, !p || !rowF[label]]]); });
      }
      const group = (icon, title, reset, ...rows) => { const p = attrClip?.kind === 'group' && attrClip.group === title ? attrClip : null;
        const copyG = (el) => { attrClip = { kind: 'group', group: title, from: owner, fields: groupFields(title) }; flash(el); toast(`${title} copied`); drawSide(); };
        const pasteG = (el) => { if (attrClip?.kind === 'group' && attrClip.group === title) { flash(el); set({ ...attrClip.fields }); } else toast(attrClip ? `The copy is ${attrClip.kind === 'value' ? attrClip.label : attrClip.group}: Shift+click a ${attrClip.kind === 'value' ? attrClip.label : attrClip.group} box` : 'Nothing copied: Shift+right-click a value or a group first', 'bad'); };
        const box = h('div.ed-grp', { dataset: { grp: title }, title: `${title}: Shift+right-click its box copies all its values, Shift+click pastes them` }, h('div.ed-grp-head', ic(icon, 14), h('b', title),
          h('button.icon-btn.sm', { type: 'button', title: `Copy ${title}: all its values (or Shift+right-click its box)`, onclick: () => copyG(box) }, ic('copy', 13)),
          h('button.icon-btn.sm', { type: 'button', disabled: !p, title: p ? `Paste ${title} from ${p.from} (or Shift+click its box)` : `Paste ${title}: copy it on a clip first`, onclick: () => p && pasteG(box) }, ic('paste', 13)),
          h('button.icon-btn.sm.ed-grp-reset' + (reset ? '' : '.at-default'), { type: 'button', disabled: !reset, title: reset ? `${reset[0]} (every ${title} value to its default)` : '', onclick: () => reset && reset[1]() }, ic('reset', 13))), ...rows);
        box.addEventListener('pointerdown', (e) => { if (e.button === 0 && e.shiftKey && !e.target.closest('.ed-prop')) { e.preventDefault(); pasteG(box); } });
        box.addEventListener('contextmenu', (e) => { if (e.shiftKey && !e.target.closest('.ed-prop')) { e.preventDefault(); copyG(box); } });
        return box; };
    return { sl, group, attachCopy, rowF };
  }
  function audioPanel(a) {
    const d = ST.doc, set = (fields) => run([{ op: 'audio_set', clip: a.id, fields }]), tr = d.tracks.find((t) => t.key === a.track), pic = a.link?.cut || a.link?.slot, linkedPic = pic && clipById(pic);
    const groupFields = (g) => Object.fromEntries((AGROUP_FIELDS[g] || []).map((k) => [k, a[k] ?? null])), { sl, group } = fxKit(a.id, set, null, groupFields);
    const head = h('div.ed-sec-head', h('b.ellipsis', { title: a.id }, a.id), h('small.muted', `${tc(a.start_s, d.fps)} · ${(a.end_s - a.start_s).toFixed(2)} s`), h('span.spacer'),
      h('button.icon-btn.sm' + (a.mute ? '.on' : ''), { type: 'button', 'aria-pressed': String(!!a.mute), title: a.mute ? 'Muted in the mix and the export: click to hear it again' : 'Mute this clip in the mix and the export', onclick: () => set({ mute: !a.mute }) }, ic(a.mute ? 'mute' : 'vol', 14)),
      a.link?.sync_s0 != null && h('button.icon-btn.sm', { type: 'button', title: `Sync to the picture: it plays what ${a.link.cut ?? a.link.was_cut} shows at that moment again, and moves with it`, onclick: () => run([{ op: 'audio_sync', clip: a.id }]).then((r) => { const x = r?.results?.[0]; if (x) toast(x.exact ? 'In sync with the picture' : 'Synced as far as the sound file reaches: trim it a little shorter', x.exact ? undefined : 'bad'); }) }, ic('sync', 14)),
      h('button.icon-btn.sm', { type: 'button', title: 'Delete this sound clip (Del)', onclick: () => run([{ op: 'audio_delete', clip: a.id }]) }, ic('trash', 14)));
    return h('div.ed-sec', head,
      h('p.ed-desc.ellipsis', { title: [a.label, a.link?.cue, a.link?.level].filter(Boolean).join('\n') }, `${tr?.label || a.track} · ${a.label || ''}`),
      linkedPic && h('button.link.ed-alink', { type: 'button', title: `Linked to ${pic}: it moves with that ${a.link.cut ? 'cut' : 'graphic'} and goes when it is deleted. Click to select it`, onclick: () => { ST.sel = { type: 'clip', id: pic }; seek(linkedPic.start_s); placeHead(); reveal(); drawTimeline(); drawSide(); } }, ic('link', 13), pic),
      h('div.ed-grps',
        (a.track === 'narration' || a.voice_fx || tr?.voice_fx) && group('vol', 'Voice', a.voice_fx && ['As the track', () => set({ voice_fx: null })],
          h('div.ed-prop', h('select.select.ed-voice', { 'aria-label': 'Voice effect', title: 'How this voice sounds, in the mix and the export. The FX button on the track sets every clip at once', onchange: (e) => set({ voice_fx: e.target.value === 'track' ? null : { preset: e.target.value, amount: a.voice_fx?.amount || 1 } }) },
            [['track', `As the track (${VOICE.find((v) => v[0] === tr?.voice_fx?.preset)?.[1] || 'none'})`], ['off', 'No effect'], ...VOICE].map(([k, name]) => h('option', { value: k, selected: k === (a.voice_fx?.preset || 'track') }, name)))),
          a.voice_fx && a.voice_fx.preset !== 'off' && sl('Strength', a.voice_fx.amount * 100, { icon: 'fxGain', min: 10, max: 150, step: 5, neutral: 100, unit: '%', title: 'How strong the voice effect is' }, (v) => ({ voice_fx: { preset: a.voice_fx.preset, amount: clamp(v, 10, 150) / 100 } }))),
        group('vol', 'Volume', (a.gain_db || a.pan) && ['Back to 0 dB, centred', () => set({ gain_db: 0, pan: null })],
          sl('Gain', a.gain_db || 0, { icon: 'fxGain', min: -60, max: 24, step: 0.5, neutral: 0, unit: ' dB', title: 'Clip gain in decibels (or drag its gain line up or down)' }, (v) => ({ gain_db: v })),
          sl('Pan', (a.pan || 0) * 100, { icon: 'fxPan', min: -100, max: 100, step: 5, neutral: 0, title: 'Left −100 … centre 0 … right 100' }, (v) => ({ pan: v ? clamp(v, -100, 100) / 100 : null }))),
        group('fxFade', 'Fades', (a.fade_in_s || a.fade_out_s || (a.fade_shape && a.fade_shape !== 'linear')) && ['No fades', () => set({ fade_in_s: 0, fade_out_s: 0, fade_shape: null })],
          sl('Fade in', a.fade_in_s || 0, { icon: 'fxFadeIn', min: 0, max: 30, step: 0.05, neutral: 0, unit: ' s', title: 'Seconds (or drag the handle at its top left)' }, (v) => ({ fade_in_s: Math.max(0, v) })),
          sl('Fade out', a.fade_out_s || 0, { icon: 'fxFadeOut', min: 0, max: 30, step: 0.05, neutral: 0, unit: ' s', title: 'Seconds (or drag the handle at its top right)' }, (v) => ({ fade_out_s: Math.max(0, v) })),
          h('div.ed-prop', ic('fxFade', 14), h('span', 'Shape'), h('span.ed-prop-v', h('div.seg', ['linear', 'hann'].map((m) => h('button' + ((a.fade_shape || 'linear') === m ? '.on' : ''), { type: 'button', title: m === 'linear' ? 'Fades as straight lines' : 'Fades as a smooth curve', onclick: () => set({ fade_shape: m }) }, m === 'linear' ? 'Linear' : 'Smooth')))))),
        group('fxTime', 'Timing', null,
          scrubField('Start', a.start_s, { icon: 'fxTime', min: 0, max: 1e6, step: 0.05, title: 'The master second it starts at (or drag the clip)', commit: (v) => run([{ op: 'audio_move', clip: a.id, start_s: v }]) }),
          scrubField('In', a.in_s, { icon: 'fxIn', min: 0, max: 1e6, step: 0.05, title: 'The source second at its start (or Alt-drag the clip to slip it)', commit: (v) => run([{ op: 'audio_slip', clip: a.id, in_s: v }]) }))),
      a.own && h('div.row.tight', h('span.spacer'), h('small.muted', { title: 'Changed here: kept in audio-overrides.json, which the generator merges last' }, 'Edited')));
  }
  /** A cut with no game sound gets its own back: the footage's sound under its picture, linked to it (audio_recover). */
  const recoverTrackOf = () => { const keys = (ST.doc?.tracks || []).filter((t) => t.kind === 'audio').map((t) => t.id.replace(/^a:/, '')); return keys.find((k) => k === 'game') || keys.find((k) => !['narration', 'music', 'sfx'].includes(k)) || keys.find((k) => k === 'sfx') || keys[0] || null; };   // lib/editor.mjs recoverTrack
  const canRecover = (c) => { const f = c.fields || {}, sTrack = recoverTrackOf(); return !!(AU() && sTrack && !ST.locks['a:' + sTrack] && c.kind === 'footage' && c.src && /^v/.test(c.track) && !c.of && (f.speed ?? c.speed ?? 1) > 0
    && !(ST.alinks.get(c.id) || []).some((x) => { const a = aclipById(x); return a && a.track !== 'sfx' && a.track !== 'narration' && a.track !== 'music'; })); };
  /** Why a clip's sound cannot be recovered, in the menu's words; null when it can. */
  const recoverWhy = (c) => { if (canRecover(c)) return null; const f = c.fields || {}, sp = +f.speed || +c.speed || 1, sTrack = recoverTrackOf();
    if (!((f.speed ?? c.speed ?? 1) > 0)) return 'it holds a frame, so it has no sound'; if (!sTrack || !AU()) return 'no sound track'; if (ST.locks['a:' + sTrack]) return 'its sound track is locked'; return 'it has its sound'; };
  let recovering = null;   // a clip whose sound is being taken out: a second click (or a second window) waits for it, never adds a copy
  async function recoverSound(c) {
    if (recovering === c.id) return toast('Its sound is already on its way');
    if (!canRecover(c)) return toast(`${c.id}: ${recoverWhy(c)}`, 'bad');
    recovering = c.id; toast('Taking the sound out of the footage…');
    try { const r = await api.post(`/api/editor/${id}/cut-sound`, { cut: c.id }); const x = await run([{ op: 'audio_recover', cut: c.id, src: r.file, file_s0: r.file_s0, s0: r.s0, speed: r.speed }]); const nid = x?.results?.[0]?.clip; if (nid) { ST.sel = { type: 'aclip', id: nid }; drawTimeline(); drawSide(); toast('Sound recovered'); } }
    catch (err) { toast(err.message || String(err), 'bad'); }
    finally { recovering = null; }
  }
  /** A speed change keeps the clip's sound, as Premiere does: its linked sound is made again at the new speed (pitch follows), in the same step.
   * Speed 0 holds a frame: its sound goes. A clip with no sound of its own stays without. */
  async function setSpeed(c, fields) {
    const sp = fields.speed == null ? 1 : +fields.speed, tk = recoverTrackOf();
    const mine = (ST.alinks.get(c.id) || []).map(aclipById).filter((a) => a && a.track === tk);
    if (!mine.length || ST.locks['a:' + tk]) return run([{ op: 'set', clip: c.id, fields }]);
    const gone = mine.filter((a) => !/^G-/.test(a.id)).map((a) => ({ op: 'audio_delete', clip: a.id }));
    if (!(sp > 0)) return run([{ op: 'set', clip: c.id, fields }, ...gone]);
    let r; try { r = await api.post(`/api/editor/${id}/cut-sound`, { cut: c.id, speed: sp }); } catch (err) { toast(`Speed set; its sound could not follow: ${err.message}`, 'bad'); return run([{ op: 'set', clip: c.id, fields }]); }
    return run([{ op: 'set', clip: c.id, fields }, ...gone, { op: 'audio_recover', cut: c.id, src: r.file, file_s0: r.file_s0, s0: r.s0, speed: r.speed, track: tk }]);
  }
  function clipPanel(c) {
    const d = ST.doc, f = c.fields || {}, set = (fields) => ('speed' in fields ? setSpeed(c, fields) : run([{ op: 'set', clip: c.id, fields }]));
    // a picture with no sound of its own linked (deleted, left out under the narration, never made): its footage's sound back, in step (audio_recover)
    const sTrack = recoverTrackOf(), noSound = canRecover(c);
    const recover = noSound && h('button.icon-btn.sm', { type: 'button', title: `Recover its sound: the sound of its own footage, in step with the picture, as a clip on ${ST.doc.tracks.find((t) => t.id === 'a:' + sTrack)?.label || sTrack} linked to it`, onclick: () => recoverSound(c) }, ic('snd', 14));
    const head = h('div.ed-sec-head', h('b.ellipsis', c.id), h('small.muted', `${tc(c.start_s, d.fps)} · ${(c.end_s - c.start_s).toFixed(2)} s`), h('span.spacer'), recover, askClip(id, c),
      !ST.locks[c.track] && h('button.icon-btn.sm', { type: 'button', title: 'Delete (Del)', onclick: () => run([{ op: 'delete', clip: c.id }]) }, ic('trash', 14)));
    // a graphic pinned to a moment of a clip under its start: it goes wherever that moment goes (the moment cut away or the clip deleted: the pin goes, the graphic stays)
    let pinRow = null;
    if (c.track === 'gfx' && c.kind !== 'card') {
      const t = c.start_s, under = (x) => x.start_s <= t + 1e-4 && x.end_s >= t - 1e-4, trk = (tid) => d.tracks.find((x) => x.id === tid)?.label || tid;
      const opts = d.clips.filter((x) => x.track !== 'gfx' && x.src && !x.of && under(x)).map((x) => [x.id, `${trk(x.track)} · ${x.id}`])
        .concat([...ST.amap.values()].filter((x) => x.src && under(x)).map((x) => [x.id, `${trk('a:' + x.track)} · ${x.label || x.id}`]));
      if (c.pin && !opts.some(([v]) => v === c.pin.clip)) opts.unshift([c.pin.clip, c.pin.clip]);
      pinRow = h('label.ed-pin', { title: 'Pin it to the clip under its start: moving, trimming or splitting that clip takes the graphic along. If that moment of the clip is cut away or the clip is deleted, the pin just goes and the graphic stays where it is' },
        ic('pin', 14), h('select', { disabled: !!ST.locks.gfx, onchange: (e) => run([{ op: 'pin', clip: c.id, to: e.target.value || null }]) },
          h('option', { value: '', selected: !c.pin }, 'Not pinned'), ...opts.map(([v, l]) => h('option', { value: v, selected: c.pin?.clip === v }, l))));
    }
    if (!c.src) return h('div.ed-sec', head, h('p.ed-desc', c.describe || c.label), pinRow, c.kind !== 'cut' && h('small.muted', c.kind));
    const pos = f.pos || [0, 0], cr = f.crop && !Array.isArray(f.crop) ? f.crop : null, px = cr && [cr.x, cr.y, cr.w, cr.h].some((v) => v > 1), k = cr && !px ? cr : { x: 0, y: 0, w: 1, h: 1 };
    const crop = (L, T2, R, B) => { L = clamp(L, 0, 0.9); T2 = clamp(T2, 0, 0.9); R = clamp(R, 0, 0.95 - L); B = clamp(B, 0, 0.95 - T2); return set({ crop: L || T2 || R || B ? { x: +L.toFixed(4), y: +T2.toFixed(4), w: +(1 - L - R).toFixed(4), h: +(1 - T2 - B).toFixed(4) } : null }); };
    const L = k.x, T2 = k.y, R = 1 - k.x - k.w, B = 1 - k.y - k.h, pct = { step: 1, min: 0, max: 90, disabled: px, title: px ? 'This clip is cropped in source pixels: edit it in the plan' : 'Per cent of the picture cut off this side' };
    const look = (fields) => LP()?.previewFields?.(c.id, fields);   // the player shows a slider's value while it is dragged; saved on release
    const groupFields = (g) => { const o = {}; for (const k of GROUP_FIELDS[g]) o[k] = k === 'speed' ? (Math.abs((+c.speed || 1) - 1) < 1e-9 ? null : +c.speed) : f[k] ?? null; return o; };
    const cropF = (L2, T3, R2, B2) => { L2 = clamp(L2, 0, 0.9); T3 = clamp(T3, 0, 0.9); R2 = clamp(R2, 0, 0.95 - L2); B2 = clamp(B2, 0, 0.95 - T3); return { crop: L2 || T3 || R2 || B2 ? { x: +L2.toFixed(4), y: +T3.toFixed(4), w: +(1 - L2 - R2).toFixed(4), h: +(1 - T3 - B2).toFixed(4) } : null }; };
    const col = f.color || {}, colF = (k, v, n) => { const o = { ...col, [k]: v }; for (const x of Object.keys(o)) if (o[x] === COLOR_N[x]) delete o[x]; return { color: Object.keys(o).length ? o : null }; };
    const { sl, group, attachCopy, rowF } = fxKit(c.id, set, look, groupFields);
    const moved = pos[0] || pos[1] || f.scale != null || f.opacity != null || f.zoom != null || f.push != null, cropped = !!f.crop;
    return h('div.ed-sec', head, h('p.ed-desc.ellipsis', { title: c.src }, c.label),
      h('div.ed-grps',
        c.sourceEffect && h('div.ed-grp', {dataset:{grp:'HDR to SDR'},title:'Applied once before manual color adjustments. Follows the source when a clip is split or relinked.'},
          h('div.ed-grp-head', ic('fxColor',14), h('b','HDR → SDR'), h('small.muted','Automatic')),
          h('div.ed-desc', c.sourceEffect.input+' → '+c.sourceEffect.output),
          h('small.muted', c.sourceEffect.operator+' '+c.sourceEffect.parameter+' · '+c.sourceEffect.whiteNits+' nit reference white')),
        group('fxMove', 'Position', moved && ['Back to the plain position, size and opacity', () => set({ pos: null, scale: null, opacity: null, zoom: null, push: null })],
          sl('X', pos[0] * 100, { icon: 'fxX', min: -100, max: 100, step: 0.5, neutral: 0, unit: ' %', title: 'Position: per cent of the frame to the right' }, (v) => ({ pos: v || pos[1] ? [v / 100, pos[1]] : null })),
          sl('Y', pos[1] * 100, { icon: 'fxY', min: -100, max: 100, step: 0.5, neutral: 0, unit: ' %', title: 'Position: per cent of the frame down' }, (v) => ({ pos: v || pos[0] ? [pos[0], v / 100] : null })),
          sl('Scale', (f.scale ?? 1) * 100, { icon: 'fxScale', min: 5, max: 400, step: 1, neutral: 100, unit: ' %', title: 'Size of the picture in the frame, per cent' }, (v) => ({ scale: v === 100 ? null : v / 100 })),
          sl('Opacity', (f.opacity ?? 1) * 100, { icon: 'fxOpacity', min: 0, max: 100, step: 1, neutral: 100, unit: ' %', title: 'Opacity, per cent' }, (v) => ({ opacity: v >= 100 ? null : v / 100 })),
          sl('Zoom', f.zoom ?? 1, { icon: 'fxZoom', min: 1, max: 8, step: 0.01, neutral: 1, title: 'Zoom into the picture (1 = none)', disabled: !!f.zoomKeys }, (v) => ({ zoom: v === 1 ? null : v })),
          sl('Push', (f.push ?? 0) * 100, { icon: 'fxPush', min: -50, max: 50, step: 1, neutral: 0, unit: ' %', title: 'Slow push-in over the clip, per cent (negative pulls out)', disabled: !!f.zoomKeys }, (v) => ({ push: v ? v / 100 : null }))),
        group('fxCrop', 'Crop', cropped && ['Back to the whole picture', () => set({ crop: null })],
          sl('Left', L * 100, { ...pct, icon: 'fxCropL', min: 0, max: 90, step: 0.5, neutral: 0, unit: ' %' }, (v) => cropF(v / 100, T2, R, B)),
          sl('Right', R * 100, { ...pct, icon: 'fxCropR', min: 0, max: 90, step: 0.5, neutral: 0, unit: ' %' }, (v) => cropF(L, T2, v / 100, B)),
          sl('Top', T2 * 100, { ...pct, icon: 'fxCropT', min: 0, max: 90, step: 0.5, neutral: 0, unit: ' %' }, (v) => cropF(L, v / 100, R, B)),
          sl('Bottom', B * 100, { ...pct, icon: 'fxCropB', min: 0, max: 90, step: 0.5, neutral: 0, unit: ' %' }, (v) => cropF(L, T2, R, v / 100))),
        group('fxColor', 'Color', f.color && ['Back to the colors as shot', () => set({ color: null })],
          sl('Brightness', (col.bright ?? 1) * 100, { icon: 'fxBright', min: 0, max: 300, step: 1, neutral: 100, unit: ' %', title: 'Brightness, per cent (100 = as shot)' }, (v) => colF('bright', v / 100)),
          sl('Contrast', (col.contrast ?? 1) * 100, { icon: 'fxContrast', min: 0, max: 300, step: 1, neutral: 100, unit: ' %', title: 'Contrast, per cent (100 = as shot)' }, (v) => colF('contrast', v / 100)),
          sl('Saturation', (col.sat ?? 1) * 100, { icon: 'fxSat', min: 0, max: 300, step: 1, neutral: 100, unit: ' %', title: 'Color strength, per cent (0 = grey, 100 = as shot)' }, (v) => colF('sat', v / 100)),
          sl('Hue', col.hue ?? 0, { icon: 'fxHue', min: -180, max: 180, step: 1, neutral: 0, unit: '°', title: 'Turns every color around the color wheel, degrees' }, (v) => colF('hue', v)),
          sl('B&W', (col.gray ?? 0) * 100, { icon: 'fxGray', min: 0, max: 100, step: 1, neutral: 0, unit: ' %', title: 'Black and white, per cent' }, (v) => colF('gray', v / 100)),
          sl('Sepia', (col.sepia ?? 0) * 100, { icon: 'fxSepia', min: 0, max: 100, step: 1, neutral: 0, unit: ' %', title: 'Old brown photo look, per cent' }, (v) => colF('sepia', v / 100)),
          sl('Invert', (col.invert ?? 0) * 100, { icon: 'fxInvert', min: 0, max: 100, step: 1, neutral: 0, unit: ' %', title: 'Negative picture, per cent' }, (v) => colF('invert', v / 100))),
        group('fxClip', 'Clip', (Math.abs((+c.speed || 1) - 1) > 1e-9 || f.fit === 'contain') && ['Back to normal speed and Fill', () => set({ speed: 1, fit: null })],
          (() => { rowF.Speed = (v) => ({ speed: v }); const el = scrubField('Speed', c.speed, { icon: 'fxSpeed', min: 0, max: 16, step: 0.05, neutral: 1, title: 'Playback speed (0 holds the frame)', commit: (v) => set({ speed: v }) }); attachCopy(el, 'Speed', c.speed, '×'); return el; })(),
          scrubField('In', c.in_s, { icon: 'fxIn', min: 0, max: 1e6, step: 0.1, title: 'Media second at the clip start (Alt-drag the clip to slip)', commit: (v) => run([{ op: 'slip', clip: c.id, in_s: v }]) }),
          h('div.ed-prop', ic('fxScale', 14), h('span', 'Frame'), h('span.ed-prop-v', h('div.seg', ['cover', 'contain'].map((m) => h('button' + ((f.fit || 'cover') === m ? '.on' : ''), { type: 'button', title: m === 'cover' ? 'Fill the frame' : 'Show the whole picture', onclick: () => set({ fit: m }) }, m === 'cover' ? 'Fill' : 'Fit'))))))));
  }
  const mss = (t) => { const s = Math.round(t * 10) / 10, m = Math.floor(s / 60), r = s - m * 60; return m + ':' + (r < 10 ? '0' : '') + (Number.isInteger(r) ? r : r.toFixed(1)); };
  const parseTime = (text) => { const p = String(text).trim().split(':').map(Number); return p.length && p.length <= 3 && p.every((x) => Number.isFinite(x) && x >= 0) ? p.reduce((a, b) => a * 60 + b, 0) : null; };
  /** A note's start or end as m:ss: drag it left or right to change the time (about 1 s every 4 px, Shift = a frame a pixel), click to type it. */
  function noteTime(n, which) {
    const d = ST.doc, val = which === 'start' ? n.start_s : n.end_s, locked = n.status === 'done';
    const fit = (s, e) => (which === 'start' ? { start_s: clamp(s, 0, e != null ? Math.max(0, e - 1) : d.duration), end_s: e } : { start_s: n.start_s, end_s: clamp(e, n.start_s + 1, Math.max(d.duration, n.start_s + 1)) });
    const chip = h('span.ed-scrub' + (val == null ? '.add' : '') + (locked ? '.locked' : ''), { title: locked ? '' : which === 'start' ? 'Start: drag left or right to change it (Shift: finer) · click to type' : val == null ? 'Drag to the right to give this note an end (1 s at least) · click to type' : 'End: drag left or right to change it (Shift: finer) · click to type', onclick: (e) => e.stopPropagation() }, val == null ? '+ end' : mss(val));
    chip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || locked) return; e.preventDefault(); e.stopPropagation();
      n = ST.doc.notes.find((x) => x.id === n.id) || n;   // the note as it is now, whatever this row was drawn from
      const x0 = e.clientX, base = (which === 'start' ? n.start_s : n.end_s) ?? n.start_s; let moved = false, res = null, last = x0, v = base;
      const move = (ev) => {
        if (!moved && Math.abs(ev.clientX - x0) < 3) return; moved = true; chip.classList.add('on'); el.classList.add('scrubbing');
        v += (ev.clientX - last) * (ev.shiftKey ? 1 / d.fps : 0.25); last = ev.clientX;
        res = which === 'start' ? fit(v, n.end_s) : fit(n.start_s, v); const shown = which === 'start' ? res.start_s : res.end_s;
        chip.textContent = mss(shown); chip.classList.remove('add');
        const nEl = $notes.querySelector(`[data-note="${n.id}"]`); if (nEl) { nEl.style.left = X(res.start_s) + 'px'; nEl.classList.toggle('span', res.end_s != null); nEl.style.width = res.end_s != null ? Math.max(14, X(res.end_s - res.start_s)) + 'px' : ''; }
        seek(shown); placeHead(); reveal();
      };
      const up = async () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); chip.classList.remove('on'); el.classList.remove('scrubbing');
        if (!moved) { const typed = await promptDialog(which === 'start' ? 'Note start' : 'Note end', 'Time (m:ss)', val == null ? mss(n.start_s + 1) : mss(val), { ok: 'Set', maxLength: 12 }); const t = typed == null ? null : parseTime(typed); if (t == null) return; res = which === 'start' ? fit(t, n.end_s) : fit(n.start_s, t); }
        if (res) { seek(res.start_s); placeHead(); run([{ op: 'marker_set', id: n.id, start_s: res.start_s, end_s: res.end_s }]); }   // back on the note, so it stays in the panel
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    return chip;
  }
  const noteTimes = (n) => h('span.ed-note-t', noteTime(n, 'start'), h('i', '–'), noteTime(n, 'end'));
  function noteRow(n) {
    const d = ST.doc, sel = ST.sel?.type === 'note' && ST.sel.id === n.id, done = n.status === 'done';
    const pick = () => { ST.sel = { type: 'note', id: n.id }; seek(n.start_s); placeHead(); drawTimeline(); drawSide(); };
    const oncontextmenu = e => { if (!e.target.closest('textarea,input,button,[contenteditable]')) noteMenu(e,n); };
    if (!sel) return h('div.ed-note' + (done ? '.done' : n.result ? '.short' : ''), { oncontextmenu, role: 'button', tabindex: 0, onclick: pick, onkeydown: (e) => { if (e.key === 'Enter') pick(); } }, noteTimes(n), h('span.grow.ellipsis', n.text || 'Empty note'), n.result && !done && h('span.ed-note-tag', n.result === 'partly' ? 'Partly done' : 'Not done'), n.moved && h('span.ed-note-moved', { 'aria-label': 'Moved: ' + n.moved }, ic('warn', 13)), done && ic('check', 13));
    const ta = h('textarea', { rows: 3, placeholder: 'What should change here?', value: n.text, disabled: done, onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ta.blur(); }, onblur: () => { if (ta.value !== n.text) run([{ op: 'marker_set', id: n.id, text: ta.value }]); } });
    if (ST.focusNote === n.id) { ST.focusNote = null; requestAnimationFrame(() => ta.focus()); }
    return h('div.ed-note.open' + (done ? '.done' : n.result ? '.short' : ''), {oncontextmenu}, h('div.row.tight', noteTimes(n), h('small.muted.grow.ellipsis', (n.covers || []).join(', ')),
      h('button.icon-btn.sm', { type: 'button', title: done ? 'Reopen' : 'Mark done', onclick: () => run([{ op: done ? 'marker_reopen' : 'marker_done', id: n.id, reply: n.reply || '' }]) }, ic(done ? 'undo' : 'check', 14)),
      h('button.icon-btn.sm', { type: 'button', title: 'Delete this note', onclick: () => run([{ op: 'marker_delete', id: n.id }]) }, ic('trash', 14))),
      n.moved && h('p.ed-note-flag', ic('warn', 12), h('span', `Moved: ${n.moved}. Drag it where it belongs to clear this.`)),
      ta, noteThread(id, n), noteAi(id, n));
  }
  async function addNote(given) {
    const r = ST.range, cmd = given && given.op ? given : r && r.in != null && r.out != null && r.out > r.in ? { op: 'marker_add', start_s: r.in, end_s: r.out, text: '' } : { op: 'marker_add', start_s: ST.t, text: '' };
    const res = await run([cmd]); const nid = res?.results?.[0]?.id; if (!nid) return;
    if (cmd.end_s != null && !(ST.t >= cmd.start_s && ST.t < cmd.end_s)) { seek(cmd.start_s); placeHead(); }   // onto the new note, so the panel shows it
    ST.range = null; ST.sel = { type: 'note', id: nid }; ST.focusNote = nid; drawTimeline(); drawSide();
  }

  // ----- media panel and the source viewer -----
  let mediaTimer = 0;
  let mediaSeq = 0;
  async function loadMedia() { const seq = ++mediaSeq; let m; try { m = await api.get(`/api/editor/${id}/footage?q=${encodeURIComponent(ST.mediaQ)}`); } catch (err) { m = { total: 0, found: 0, items: [], error: err.message }; } if (seq !== mediaSeq) return; ST.media = m; drawMediaList(); }   // a slow first answer (a sleeping footage drive) never replaces a newer one
  const $mlist = h('div.ed-mlist'), $mcount = h('small.muted');
  const thumbs = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) { e.target.src = e.target.dataset.src; thumbs.unobserve(e.target); } }, { root: $mlist, rootMargin: '200px' });
  // the footage list is made the first time the drawer shows it, and kept
  let mediaMade = false;
  function drawMedia() {
    if (!(drawerOpen() && $media.isConnected) && !mediaMade) return; mediaMade = true;
    mount($media, h('div.ed-mhead', h('input', { type: 'search', placeholder: 'Search footage', value: ST.mediaQ, oninput: (e) => { ST.mediaQ = e.target.value; clearTimeout(mediaTimer); mediaTimer = setTimeout(loadMedia, 180); }, onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); setDrawer(false); } } }), $mcount,
      h('button.icon-btn.sm' + (pf.grid ? '.on' : ''), { type: 'button', title: pf.grid ? 'Show as a list' : 'Show as thumbnails', onclick: () => { pf.grid = !pf.grid; savePrefs(); drawMedia(); } }, ic(pf.grid ? 'steps' : 'film', 14)),
      h('button.icon-btn.sm', { type: 'button', title: 'Add a footage catalog (the full path of a catalog.csv)', onclick: async () => { const file = await promptDialog('Footage catalog', 'Path of catalog.csv', '', { ok: 'Add', maxLength: 400 }); if (file) { try { await api.post(`/api/editor/${id}/catalog`, { file }); loadMedia(); } catch (err) { toast(err.message, 'bad'); } } } }, ic('plus', 14))), $mlist);
    if (!ST.media) loadMedia(); else drawMediaList();
  }
  function drawMediaList() {
    const m = ST.media; if (!m) return;
    $mcount.textContent = m.found === m.total ? String(m.total) : `${m.found} / ${m.total}`;
    $mlist.classList.toggle('grid', !!pf.grid);
    mount($mlist, !m.items.length && h('p.muted.ed-empty', m.total ? 'Nothing matches.' : 'No footage yet. Add a catalog with +.'), m.items.map((it) => {
      const img = h('img', { alt: '', dataset: { src: `/api/editor/${id}/thumb?file=${encodeURIComponent(it.file)}&t=${(it.starts_s || 0) + Math.min(3, (it.length_s || 6) / 2)}` } }); thumbs.observe(img);
      return h('div.ed-mitem', { draggable: true, title: it.name + (it.description ? '\n' + it.description : '') + '\n' + it.file, ondragstart: (e) => { ST.dragItem = it; ST.dragKind = 'v'; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', it.name); }, ondragend: () => { ST.dragItem = null; showSnap(null); ghost(null); }, onclick: () => openSource(it) },
        img, h('span.ed-mlen', it.length_s ? short(it.length_s) : ''), h('div.grow', h('b', it.name), h('small.muted.ellipsis', [it.type, it.subject, it.scene && 'Scene ' + it.scene, it.source === 'video' && it.src.replace('footage/', '')].filter(Boolean).join(' · '))));
    }));
  }
  // ----- the source monitor: a media item opened from the list, played and marked on its own, then dragged or put on the timeline -----
  // Its own transport (play, a frame back / on, J K L, a scrub bar with the in–out band), I/O marks, and three drag handles as in Premiere:
  // picture and sound, picture only, sound only (dragging the picture itself takes both). Source times are seconds from the item's start.
  const sbtn = (icon, title, fn) => h('button.icon-btn.sm', { type: 'button', title, 'aria-label': title, onclick: (e) => { e.stopPropagation(); fn(); } }, ic(icon, 15));
  const srcFps = () => ST.doc?.fps || 30;
  const srcT = () => { const s = ST.source; return s ? clamp(s.v.currentTime - s.off, 0, s.len || 1e9) : 0; };
  function srcSeek(t) { const s = ST.source; if (!s) return; s.v.currentTime = s.off + clamp(t, 0, s.len || 1e9); drawSrcTime(); }
  /** K stops; L plays, again 2×, 4×; J the same backward (stepped by the clock: a video element plays forward only). One picture plays at a time. */
  function srcShuttle(rate) {
    const s = ST.source; if (!s) return; const v = s.v; s.rate = rate; s.last = 0;
    if (rate > 0) { if (srcT() >= s.len - 1 / srcFps()) srcSeek(0); v.playbackRate = rate; v.play().catch(() => {}); } else { v.pause(); v.playbackRate = 1; }
    if (rate && (ST.playing || ST.rate)) shuttle(0);
    if (!rate) srcSeek(Math.round(srcT() * srcFps()) / srcFps());   // a stop lands on a frame
    drawSrcPlay();
  }
  const srcStep = (n) => { if (!ST.source) return; srcShuttle(0); const f = srcFps(); srcSeek((Math.round(srcT() * f + 1e-6) + n) / f); };
  function srcMark(which) { const s = ST.source; if (!s) return; s[which] = srcT(); if (s.in != null && s.out != null && s.out <= s.in) s[which === 'in' ? 'out' : 'in'] = null; drawSrcTime(); }
  const srcClear = () => { if (ST.source) { ST.source.in = ST.source.out = null; drawSrcTime(); } };
  const $sv = h('video', { preload: 'auto', playsInline: true, disablePictureInPicture: true }), $sName = h('b.grow.ellipsis'), $sTc = h('span.ed-tc'), $sLen = h('span.ed-tc.ed-src-len'), $sBand = h('i.b'), $sHead = h('i.h');
  const $sPlay = sbtn('play', 'Play / pause (Space). L, J, K: forward, backward, stop', () => srcShuttle(ST.source?.rate ? 0 : 1)), $sPop = sbtn('detach', 'Open the source monitor in its own window', () => togglePop('source'));
  const $sScrub = h('div.ed-src-scrub', { title: 'Click or drag to move through the clip' }, $sBand, $sHead);
  $sScrub.addEventListener('pointerdown', (e) => {   // pointer capture: the drag keeps working when the monitor is in its own window
    if (e.button !== 0 || !ST.source) return; e.preventDefault(); srcShuttle(0); $sScrub.setPointerCapture(e.pointerId);
    const to = (ev) => { const r = $sScrub.getBoundingClientRect(); srcSeek(clamp((ev.clientX - r.left) / r.width, 0, 1) * (ST.source?.len || 0)); };
    to(e); $sScrub.onpointermove = (ev) => { if ($sScrub.hasPointerCapture(ev.pointerId)) to(ev); };
  });
  function srcDrag(e, kind) {
    const s = ST.source; if (!s || (kind === 'a' && !AU())) return e.preventDefault();
    srcShuttle(0); ST.dragItem = s.item; ST.dragKind = kind; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', s.item.name);
  }
  const srcDragEnd = () => { ST.dragItem = null; ST.dragKind = null; showSnap(null); ghost(null); };
  const dragH = (kind, icon, title) => h('span.icon-btn.sm.ed-drag', { draggable: true, title, 'aria-label': title, dataset: { kind }, ondragstart: (e) => srcDrag(e, kind), ondragend: srcDragEnd }, ic(icon, 15));
  const $sSnd = dragH('a', 'snd', 'Drag the sound only onto a sound track (the in–out, else 5 s)');
  const $sPic = h('div.ed-src-pic', { draggable: true, ondragstart: (e) => srcDrag(e, 'av'), ondragend: srcDragEnd, onclick: () => srcShuttle(ST.source?.rate ? 0 : 1) }, $sv);
  const sep = () => h('i.ed-src-sep');
  mount($source, h('div.ed-src-head', ic('film', 13), $sName, $sPop, sbtn('x', 'Close the source monitor (Esc over it)', closeSource)), $sPic, $sScrub,
    h('div.ed-src-ctl', $sTc, h('span.spacer'),
      sbtn('markIn', 'Mark in (I)', () => srcMark('in')), sbtn('markOut', 'Mark out (O)', () => srcMark('out')), sbtn('clearIO', shortcut('Clear in and out (Ctrl+Shift+X)'), srcClear), sep(),
      sbtn('stepb', 'One frame back (←)', () => srcStep(-1)), $sPlay, sbtn('stepf', 'One frame on (→)', () => srcStep(1)), sep(),
      dragH('av', 'av', 'Drag picture and sound onto a video track; the sound goes on Game, linked (dragging the picture itself does the same)'), dragH('v', 'pic', 'Drag the picture only onto a video track'), $sSnd, sep(),
      sbtn('insert', 'Insert (,): at the playhead on the targeted video track; everything after it on the sync-locked tracks moves later', () => placeSource(true)),
      sbtn('overwrite', 'Overwrite (.): at the playhead on the targeted video track, over what is there', () => placeSource(false)), h('span.spacer'), $sLen));
  $sv.addEventListener('loadedmetadata', () => { const s = ST.source; if (!s) return; if (!(s.len > 0) || s.off + s.len > $sv.duration) s.len = Math.max(0, $sv.duration - s.off); srcSeek(s.wantT ?? 0); s.wantT = null; });
  function drawSrcTime() {
    const s = ST.source; if (!s) return; const f = srcFps(), L = s.len || 0, sp = spanOf(s.item), a = sp.in_s - s.off, marked = s.in != null || s.out != null, pct = (x) => (L ? clamp(x / L, 0, 1) * 100 : 0) + '%';
    $sTc.textContent = tc(srcT(), f); $sHead.style.left = pct(srcT());
    $sLen.textContent = tc(sp.len, f); $sLen.title = marked ? `In ${s.in != null ? tc(s.in, f) : '–'}, out ${s.out != null ? tc(s.out, f) : '–'}: this length goes in` : 'No in and out: 5 s from the start go in';
    $sLen.classList.toggle('on', marked); $sBand.hidden = !marked; $sBand.style.left = pct(a); $sBand.style.width = `calc(${pct(a + sp.len)} - ${pct(a)})`;
  }
  const drawSrcPlay = () => { const s = ST.source; mount($sPlay, ic(s && (!s.v.paused || s.rate < 0) ? 'pause' : 'play', 15)); };
  // --- the media pool (lib/media.mjs): offline files, relink like Premiere, package ---
  // the offline check runs once after the edit opens and after a relink (GET /media), never on a refresh: nothing here costs a thing while editing
  let MEDIA = null, offS = new Set(), pkg = null;
  const offSet = () => offS, offClip = (c) => MEDIA?.clips?.[c.id] || null;
  async function checkMedia() { try { MEDIA = await api.get(`/api/editor/${id}/media`); offS = new Set(MEDIA.items.map((i) => i.id)); if (MEDIA.offline) { drawBar(); drawTimeline(); } } catch { /* not a video's edit */ } }
  /** The offline files; Locate opens the system's Open dialog. One located file links every other one found in the same folder structure. */
  async function mediaDialog(focus = null) {
    if (id.startsWith('e_')) return linkMedia(id, { onLinked: async () => {
      if (!el.isConnected) return;
      await refresh(); await checkMedia();
      frame.src = ST.doc.player;
      drawBar(); drawTimeline();
      if (ST.media) loadMedia();
    } });
    let m; try { m = await api.get(`/api/editor/${id}/media`); } catch (err) { return toast(err.message, 'bad'); }
    const list = h('div.media-off'), D = dialog({ title: 'Offline media', wide: true }, h('p.muted', 'Locate one file: the others in the same folder structure follow, then any with the same name under its folder.'), list);
    const draw = (m) => {
      D.el.querySelector('h2').textContent = m.offline ? `Offline media: ${m.offline} of ${m.total}` : 'All media online';
      if (!m.items.length) return mount(list, h('p', `All ${m.total} files are where the edit says.`));
      mount(list, m.items.map((it) => h('div.media-row' + (it.id === focus ? '.on' : ''), h('span.ellipsis', { title: it.stored }, it.name),
        h('span.muted.ellipsis', { title: it.mismatch || it.stored }, it.mismatch ? 'A different file is at ' + it.mismatch : it.stored), h('span.muted', it.uses + (it.uses === 1 ? ' use' : ' uses')),
        h('button.btn.small', { type: 'button', title: 'Find this file on this PC', onclick: () => locate(it) }, ic('link', 14), 'Locate…'))));
    };
    const locate = async (it, file = null, force = false) => {
      let r; try { r = await api.post(`/api/editor/${id}/media/relink`, { item: it.id, file, force }); } catch (err) { return toast(err.message, 'bad'); }
      if (r.cancelled) return;
      if (r.linked.length) toast(`Linked ${r.linked.length} file${r.linked.length === 1 ? '' : 's'}` + (r.still ? `; ${r.still} still offline` : '; all media online'));
      for (const c of r.confirm) if (await confirmDialog(`${c.name}: the file at ${c.path} has the same name, but its ${c.why.replace(/^same name, /, '').replace(' differs', '')} is different. Link it anyway?`, { title: 'Not the same file?', ok: 'Link it' })) await locate({ id: c.id }, c.path, true);
      await refresh(); await checkMedia(); drawBar(); drawTimeline(); if (MEDIA) draw(MEDIA);
    };
    draw(m); if (focus) { const it = m.items.find((i) => i.id === focus); if (it) locate(it); }
  }
  /** Package project: pick a folder, see what it copies, then copy (progress in the bar). */
  async function packageProject() {
    let p; try { p = await api.post(`/api/editor/${id}/media/package`, { dry: true }); } catch (err) { return toast(err.message, 'bad'); }
    if (p.cancelled) return;
    const gb = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB');
    if (!(await confirmDialog(`Copy ${p.files} files (${gb(p.total_bytes)}) into ${p.dest}? Files already there are skipped. Nothing is moved or deleted.${p.missing.length ? ` ${p.missing.length} offline files can't be included.` : ''}`, { title: 'Package project', ok: 'Copy' }))) return;
    try { pkg = await api.post(`/api/editor/${id}/media/package`, { dest: p.dest }); } catch (err) { return toast(err.message, 'bad'); }
    drawBar();
    const tick = async () => { try { pkg = (await api.get(`/api/editor/${id}/media`)).package || pkg; } catch { /* retry */ } drawBar(); if (pkg?.state === 'copying') setTimeout(tick, 1500); else if (pkg?.state === 'done') toast(`Packaged: ${pkg.copied} copied, ${pkg.skipped} already there`); else if (pkg) toast('Package failed: ' + pkg.error, 'bad'); };
    setTimeout(tick, 1500);
  }
  /** Right-click "Show in source": the cut's original recording in the source viewer, at the frame the cut shows at master time t. */
  async function showInSource(c, t) {
    try {
      const r = await api.get(`/api/editor/${id}/cut-source?cut=${encodeURIComponent(c.id)}&t=${t}`);
      const it = ST.media?.items?.find((x) => x.file === r.item.file && (x.starts_s || 0) === (r.item.starts_s || 0)) || r.item;
      openSource(it); ST.source.wantT = r.t; srcSeek(r.t);
    } catch (err) { toast(err.message || String(err), 'bad'); }
  }
  function openSource(it) {
    if (ST.source?.item === it) return applySplit();
    if (ST.source) srcShuttle(0);
    ST.source = { item: it, in: null, out: null, v: $sv, off: it.starts_s || 0, len: +it.length_s || 0, rate: 0 };
    if (ST.playing || ST.rate) shuttle(0);
    $sv.src = `/player/${id}/animation/__abs/${encodeURIComponent(it.file)}`; $sName.textContent = it.name; $sName.title = it.file; watchProxy(it);
    $sSnd.classList.toggle('off', !AU()); $sSnd.title = AU() ? 'Drag the sound only onto a sound track (the in–out, else 5 s)' : 'This edit has no sound clip tracks to take a sound';
    if (pf.pop?.source?.on && !pops.source) popOut('source', true);
    applySplit(); drawSrcTime(); drawSrcPlay();
  }
  /** An HDR clip opens at once as its raw file; when its tone-mapped copy (as the export shows it) is made, the source swaps to it in place. */
  function watchProxy(it) {
    clearTimeout(watchProxy.t); const ask = () => api.get(`/api/editor/${id}/viewable?file=${encodeURIComponent(it.file)}`).then((r) => {
      if (ST.source?.item !== it) return; if (!r.ready) { watchProxy.t = setTimeout(ask, 3000); return; }
      if (!watchProxy.waited) return; watchProxy.waited = false;
      const t = $sv.currentTime, play = !$sv.paused; $sv.addEventListener('loadedmetadata', () => { $sv.currentTime = t; if (play) $sv.play().catch(() => {}); }, { once: true });
      $sv.src = `/player/${id}/animation/__abs/${encodeURIComponent(it.file)}?v=sdr`;
    }).catch(() => {});
    watchProxy.waited = true; api.get(`/api/editor/${id}/viewable?file=${encodeURIComponent(it.file)}`).then((r) => { if (r.ready) watchProxy.waited = false; else watchProxy.t = setTimeout(ask, 3000); }).catch(() => {});
  }
  function closeSource() { if (ST.source) srcShuttle(0); ST.source = null; $sv.removeAttribute('src'); $sv.load(); if (pops.source) popIn('source', true); applySplit(); }

  // ----- a monitor in its own window (as in Unreal): the panel itself moves into a popup of the app window (same Launchpad icon in the
  // taskbar) and keeps working from here, the one place that holds the edit: playhead, keys, drags, every change. Its close button docks it back.
  let popSave = 0; const popCtx = [];   // the sound lent to the detached player (one at a time)
  function popOut(key, auto) {
    if (pops[key]) return pops[key].w.focus();
    const g = (pf.pop ||= {})[key] || {}, node = key === 'program' ? $stage : $source;
    const w = window.open('', `lp-${key}-${id}`, `popup,width=${g.w || 980},height=${g.h || 620}` + (g.x != null ? `,left=${g.x},top=${g.y}` : ''));
    if (!w) { if (!auto) toast('The window could not open', 'bad'); return; }
    try { w.resizeTo(g.w || 980, g.h || 620); if (g.x != null) w.moveTo(g.x, g.y); } catch { /* not allowed: where it opened */ }   // the app window's --window-size wins over open()'s own size
    const d = w.document, p = (pops[key] = { w, quiet: false });
    d.head.replaceChildren(h('meta', { charset: 'utf-8' }), ...[...document.querySelectorAll('link[rel="stylesheet"], link[rel~="icon"], style')].map((s) => { const c = s.cloneNode(true); if (s.href) c.href = s.href; return c; }));
    d.title = `${key === 'program' ? 'Program' : 'Source'} · ${ST.doc?.name || 'Launchpad'}`;
    for (const a of document.documentElement.attributes) d.documentElement.setAttribute(a.name, a.value);
    d.body.className = document.body.className; Object.assign(d.body.dataset, document.body.dataset);
    const host = h('div.ed.ed-pop', { dataset: { mode: 'edit', pop: key } }); d.body.replaceChildren(host); host.append(node);
    if (key === 'program') { wantT = ST.t; frameLoading = true; hiddenSig = ''; }   // the player loads again in its new window: back where it was
    d.addEventListener('keydown', onKey, true); d.addEventListener('fullscreenchange', onFull);
    if (key === 'program') w.__lpAudioLive = window.__lpAudioLive;
    if (key === 'program') w.__lpAudioCtx = (o) => { for (const c of popCtx.splice(0)) c.close().catch(() => {}); const c = new AudioContext(o); c.perf = performance; popCtx.push(c); return c; };   // the player's live mix there plays through this window, which received the initial interaction (a new window has none, so its own sound would stay off)
    w.addEventListener('pagehide', () => { if (pops[key] === p) popIn(key, p.quiet); });   // close button: the panel comes back here
    pf.pop[key] = { ...g, on: true }; savePrefs(); syncPops(); applySplit(); requestAnimationFrame(drawTimeline);
  }
  /** Back into the editor's window; keep: it opens in its own window again next time (the source closed, Simple mode), else it stays here. */
  function popIn(key, keep) {
    const p = pops[key]; if (!p) return; delete pops[key]; p.quiet = true;
    (pf.pop ||= {})[key] = { ...(pf.pop[key] || {}), on: !!keep }; savePrefs();
    if (key === 'program') { $body.insertBefore($stage, $splitSide); wantT = ST.t; frameLoading = true; hiddenSig = ''; for (const c of popCtx.splice(0)) c.close().catch(() => {}); } else { $body.insertBefore($source, $splitSrc); ST.overSrc = false; }
    try { if (!p.w.closed) p.w.close(); } catch { /* gone */ }
    syncPops(); applySplit(); requestAnimationFrame(drawTimeline);
  }
  const togglePop = (key) => (pops[key] ? popIn(key, false) : popOut(key));
  // the editor's window comes to the front: its monitor windows come up with it (un-minimized, just under it, over other apps), the editor keeps the focus. Watched
  // with document.hasFocus() (true with the focus in the player's frame too, where the window's own focus event never fires); Windows moves them (the browser can't)
  let hadFocus = document.hasFocus(), popRaise = 0;
  const popWatch = setInterval(() => {
    if (!document.body.contains(root)) { clearInterval(popWatch); return; }
    const f = document.hasFocus(); if (f && !hadFocus && Date.now() - popRaise > 400) {
      const titles = Object.values(pops).filter((p) => { try { return !p.w.closed; } catch { return false; } }).map((p) => p.w.document.title).filter(Boolean);
      if (titles.length) { popRaise = Date.now(); api.post('/api/windows/restore', { titles }).catch(() => {}); }
    }
    hadFocus = f;
  }, 250);
  // a reload or restart of this window: the program's window stays open and is found again by name; the source's closes (its clip may not come back)
  window.addEventListener('pagehide', () => { const p = pops.source; if (p && el.isConnected) { p.quiet = true; try { p.w.close(); } catch { /* gone */ } } });
  function syncPops() {
    for (const [b, key, name] of [[$hudPop, 'program', 'program'], [$sPop, 'source', 'source']]) { const out = !!pops[key]; mount(b, ic(out ? 'dock' : 'detach', b === $hudPop ? 18 : 15)); b.title = out ? `Put the ${name} monitor back in the editor window` : `Open the ${name} monitor in its own window`; b.setAttribute('aria-label', b.title); }
  }
  function watchPops() {   // each frame: a window closed by other means docks back; its place and size are remembered
    for (const [key, p] of Object.entries(pops)) {
      if (p.w.closed) { popIn(key, false); continue; }
      const g = pf.pop[key], w = p.w, now = { x: w.screenX, y: w.screenY, w: w.outerWidth, h: w.outerHeight };
      if (now.w > 100 && (g.x !== now.x || g.y !== now.y || g.w !== now.w || g.h !== now.h)) { Object.assign(g, now); clearTimeout(popSave); popSave = setTimeout(savePrefs, 800); }
    }
  }
  /** Insert (,) or overwrite (.) the source monitor's clip (its I/O, else 5 s) at the playhead, on the targeted video track (Premiere's source patch). */
  function placeSource(insert) {
    const r = ST.source; if (!r) return toast('Open a clip in the source monitor first (click it in the footage list)', 'bad');
    const it = r.item, { in_s: inn, len } = spanOf(it);
    const tv = ST.doc.tracks.filter((t) => t.kind === 'video' && t.targeted).map((t) => t.id).sort()[0] || 'v1';
    if (ST.locks[tv]) return toast(`${tv.toUpperCase()} is locked`, 'bad');
    run([{ op: 'place', src: it.src || it.file, in_s: inn, duration_s: Math.max(0.2, len), at_s: ST.t, insert, track: tv, shows: it.name }]).then((res) => { const nid = res?.results?.[0]?.clip; if (nid) { ST.sel = { type: 'clip', id: nid }; drawTimeline(); drawSide(); } });
  }

  // ----- keys (Edit mode; the player has its own in Simple mode) -----
  // what Premiere's keys act on: the notes as markers, the cuts under the playhead, the clips after one on its track
  const gotoNote = (dir) => { const ts = ST.doc.notes.map((n) => n.start_s).sort((a, b) => a - b), t = dir > 0 ? ts.find((x) => x > ST.t + 0.02) : ts.filter((x) => x < ST.t - 0.02).pop(); if (t == null) return; shuttle(0); seek(t); placeHead(); reveal(); };
  const cutsUnder = (track) => ST.doc.clips.filter((c) => !c.of && c.track[0] === 'v' && !ST.locks[c.track] && (!track || c.track === track) && c.start_s < ST.t - 0.031 && c.end_s > ST.t + 0.031);
  const addEdit = () => { const cs = cutsUnder(); if (cs.length) run(cs.map((c) => ({ op: 'split', clip: c.id, at_s: ST.t }))); };   // Ctrl+K: a cut at the playhead on every unlocked video track
  /** Razor Shift+click, Ctrl+Shift+K: a cut at t through every unlocked track, pictures and sound, in one step (a cut's own game sound splits with its picture) */
  function splitCommands(t) {
    // the server's own margins (lib/editor.mjs split: 0.03 s, audio_split: MIN_ACLIP 0.02 s): a clip whose edge is closer than that is left whole, so
    // one clip a frame away from the click never makes the whole cut fail ("split: ... is not inside")
    const ev = 0.031, ea = 0.021, cs = ST.doc.clips.filter((c) => c.start_s < t - ev && c.end_s > t + ev && c.track !== 'gfx' && !c.of && !ST.locks[c.track]);
    const as = (AU()?.clips || []).filter((a) => a.start_s < t - ea && a.end_s > t + ea && a.id !== 'G-' + a.link?.cut && !ST.locks['a:' + a.track]);   // a cut's own game sound (G-<cut>) is split with its picture; a recovered or linked sound is cut here
    return [...cs.map((c) => ({ op: 'split', clip: c.id, at_s: t })), ...as.map((a) => ({ op: 'audio_split', clip: a.id, at_s: t }))];
  }
  function razorAll(t) {
    const cmds = splitCommands(t);
    if (!cmds.length) return toast('Nothing to cut there on an unlocked track', 'bad');
    run(cmds).then((r) => { if (r) toast(`Cut ${cmds.length} clip${cmds.length === 1 ? '' : 's'} at ${tc(t, ST.doc.fps)}`); });
  }
  /** The tracks a ripple moves: every sync-locked one (the page's switches), plus the clip's own. */
  const rippleTracks = (own) => [...new Set([...ST.doc.tracks.filter((t) => t.sync_lock !== false && !ST.locks[t.id]).map((t) => t.id), own])];
  function rippleDelete() {   // Shift+Delete: the clip goes and the gap closes on its track and every sync-locked track (picture, sound, notes: one time map)
    const c = selClip(); if (!c || c.of || ST.locks[c.track]) return; const len = c.end_s - c.start_s;
    run([{ op: 'delete', clip: c.id, ...(pf.linkSel === false || ST.sel?.solo ? { linked: false } : {}) }, { op: 'ripple', edits: [{ at_s: c.start_s, len_s: -len }], tracks: rippleTracks(c.track) }]);
  }
  /** Ripple delete a section: the in–out range goes from every sync-locked, unlocked track (picture, graphics, sound, notes; a clip
   * across an edge is cut there) and everything after it moves up by its length, so no gap is left. One undo step. */
  const BIG_DELETE_S = 30;   // a marked section longer than this asks before it goes
  function rippleDeleteRange() {
    const r = ST.range, fr = 1 / (ST.doc.fps || 30); if (!r || (r.in == null && r.out == null)) return false;
    if (r.in == null || r.out == null || r.out - r.in < fr) { toast(r.in == null ? 'Mark the in point too (I), before the out point' : 'Mark the out point too (O), after the in point', 'bad'); return true; }
    const at = r.in, len = r.out - r.in, tracks = ST.doc.tracks.filter((t) => t.sync_lock !== false && !ST.locks[t.id]).map((t) => t.id);
    if (!tracks.length) { toast('Every track is locked or has sync lock off, so nothing would move', 'bad'); return true; }
    // a long section, or one that runs from the very start or to the very end, asks first: marks left far apart must never take half the video by accident
    const f = ST.doc.fps, edge = 0.2, atStart = at < edge, atEnd = r.out > ST.doc.duration - edge, big = len > BIG_DELETE_S || atStart || atEnd;
    (async () => {
      if (big && !(await confirmDialog(`Removes ${tc(len, f)} of the video, from ${tc(at, f)} to ${tc(r.out, f)}${atStart ? ' (the very start)' : ''}${atEnd ? ' (the very end)' : ''}, on every track that is not locked, and closes the gap. ${shortcut('Ctrl+Z')} undoes it.`, { title: `Delete ${tc(len, f)}?`, ok: 'Delete', danger: true }))) return;
      const res = await run([{ op: 'ripple', edits: [{ at_s: at, len_s: -len }], tracks }]); if (!res) return;
      ST.range = null; drawRange(); seek(at); placeHead(); toast(`Deleted ${tc(len, f)} and closed the gap`);
    })();
    return true;
  }
  /** Ctrl+Shift+Delete: the selected clip's span (picture, graphic or sound) goes from every track, as if I and O were marked on its exact edges. */
  function rippleDeleteSpan(x) {
    x ||= selClip() || selA(); if (!x) return toast('Select a clip: its length goes from every track', 'bad');
    ST.range = { in: x.start_s, out: x.end_s }; drawRange(); rippleDeleteRange();
  }
  function rippleDeleteAny() {   // the bar's trash button and Shift+Delete: a selected gap, the marked section, else the selected clip
    if (closeGap()) return;
    if (ST.sel?.type === 'multi' && !ST.range) return deleteGroup();
    if (rippleDeleteRange()) return;
    if (!selClip()) return toast('Mark the section with I and O (or select a clip), then ripple delete', 'bad');
    rippleDelete();
  }
  function rippleTrim(side) {   // Q / W: the cut under the playhead loses what is before / after it; the rest closes the gap on the sync-locked tracks
    const s = selClip(), c = (s && cutsUnder(s.track)[0]) || cutsUnder('v1')[0]; if (!c) return; const t = ST.t;
    run([side === 'start' ? { op: 'trim', clip: c.id, start_s: t, mode: 'ripple' } : { op: 'trim', clip: c.id, end_s: t, mode: 'ripple' }]).then((r) => { if (r && side === 'start') { seek(c.start_s); placeHead(); } });
  }
  /** Ctrl+L: a linked pair comes apart; a lone sound clip is linked to the cut under it on the targeted video track (else V1). */
  function toggleLink() {
    const c = selClip(), a = selA();
    if (c && (ST.alinks.get(c.id) || []).length) return run([{ op: 'unlink', clip: c.id }]);
    if (a && (a.link?.cut || a.link?.slot)) return run([{ op: 'unlink', audio: [a.id] }]);
    if (!a) return toast('Select a sound clip to link it to the cut under it, or a linked clip to unlink it', 'bad');
    const tv = ST.doc.tracks.filter((t) => t.kind === 'video' && t.targeted).map((t) => t.id).sort()[0] || 'v1', mid = (a.start_s + a.end_s) / 2;
    const p = ST.doc.clips.find((k) => k.track === tv && !k.of && k.start_s <= mid && k.end_s > mid) || ST.doc.clips.find((k) => k.track === tv && !k.of && k.start_s < a.end_s && k.end_s > a.start_s);
    if (!p) return toast(`No cut on ${tv.toUpperCase()} under this sound`, 'bad');
    run([{ op: 'link', clip: p.id, audio: [a.id] }]);
  }
  let hoverPanel = 'stage';
  el.addEventListener('mousemove', (e) => { const p = e.target.closest?.('.ed-media, .ed-stage, .ed-side, .ed-tl, .ed-src'); if (p && !p.classList.contains('ed-media')) hoverPanel = p.classList.contains('ed-side') ? 'side' : p.classList.contains('ed-tl') ? 'tl' : p.classList.contains('ed-src') ? 'src' : 'stage'; });
  function maximise() { el.dataset.max = el.dataset.max ? '' : hoverPanel; requestAnimationFrame(() => { applySplit(); drawTimeline(); }); }   // Ctrl+`: the panel under the mouse alone, again to go back
  const KEYS = [['Shift+click', mac ? 'Add or remove a clip (also ⌘-click)' : 'Add or remove a clip (also Ctrl-click)'], ['Ctrl X', 'Cut selected clips or note'], ['Ctrl C', 'Copy selected clips or note'], ['Ctrl V', 'Paste at the playhead. Right-click empty space to paste at that frame.'], ['Ctrl A', 'Select all unlocked clips'], ['Space', 'Play / stop'], ['L', 'Play; again 2×, 4×'], ['J', 'Backward; again 2×, 4×'], ['K', 'Stop'], ['← →', 'One frame; tap twice 4×, three times 8×'], ['Shift ← →', 'Five frames (same taps: 20, 40)'], ['↑ ↓', 'Previous / next cut'], ['Home End', 'Start / end'],
    ['I O', 'Mark in / out'], ['Ctrl Shift X', 'Clear in and out'], ['M', 'Note at the playhead or over in–out'], ['Shift M', 'Next note'], ['Ctrl Shift M', 'Previous note'],
    ['V', 'Select'], ['B', 'Ripple edit tool'], ['N', 'Rolling edit tool'], ['U', 'Slide tool'], ['Y', 'Slip tool'], ['C', 'Razor'], ['S', 'Snap on / off'], ['Ctrl K', 'Cut at the playhead'], ['Q', 'Ripple trim the cut\'s start to the playhead'], ['W', 'Ripple trim the cut\'s end to the playhead'],
    ['Delete', 'Delete the clip (with its linked sound) or note'], ['Shift Delete', 'Ripple delete the in–out section (else the selected clip): everything after moves up, no gap'], ['Ctrl Shift Delete', 'Ripple delete the selected clip\'s length on every track, as if I and O were on its edges'], ['Ctrl Shift K', 'Cut every unlocked track'], ['Ctrl Shift S', 'Save As'], ['Ctrl S', 'Save: finish typing and check every change is in the files'], [', .', 'Insert / overwrite the source clip at the playhead'], ['Over the source', 'Space J K L ← → Home End I O and Esc act on the source monitor'], ['Ctrl L', 'Link / unlink picture and sound'], ['Alt click', 'One side of a linked pair'], ['Alt drag', 'Slip a clip: shows its first and last frame (Esc cancels)'], ['Alt drag sound edge', 'J/L cut: the sound starts before or ends after its picture'],
    ['= −', 'Zoom in / out'], ['\\', 'Fit the whole video'], ['Alt wheel', 'Zoom at the mouse'], ['Ctrl Z', 'Undo'], ['Ctrl Y / Ctrl Shift Z', 'Redo'], ['F', 'Fullscreen'], ['Ctrl `', 'Maximise the panel under the mouse'], ['Esc', 'Close, deselect'], ['?', 'This list']];
  function shortcuts() {
    const display = key => mac
      ? key.replace('Ctrl Y / Ctrl Shift Z', 'Ctrl Shift Z').replaceAll('Ctrl Shift ', 'Shift Ctrl ').replaceAll('Ctrl', '⌘').replaceAll('Alt', '⌥').replaceAll('Shift', '⇧')
      : key;
    dialog({ title: 'Shortcuts', wide: true },
      ST.mode !== 'edit' && h('p.muted', 'Choose View → Switch to Edit Mode to use the timeline shortcuts.'),
      h('div.ed-keys', KEYS.map(([key, what]) =>
        h('div', h('span.ed-kbd', display(key).split(' ').map(x => h('kbd', x))), h('span', what)))));
  }
  // arrows: one tap = one step; a second tap within 300 ms = 4 steps, a third = 8 (and it stays 8). Holding the key keeps the multiplier
  // for the repeats; a pause or the other direction goes back to 1.
  const tap = { dir: 0, at: 0, n: 0 }; let tapTimer = 0;
  function tapSpeed(dir, repeat) {
    const now = performance.now();
    if (!repeat) tap.n = dir === tap.dir && now - tap.at < 300 ? Math.min(3, tap.n + 1) : 1;
    else if (dir !== tap.dir) tap.n = 1;
    tap.dir = dir; tap.at = now; const mult = [1, 4, 8][tap.n - 1];
    ST.tapX = mult > 1 ? mult : 0; clearTimeout(tapTimer); if (ST.tapX) tapTimer = setTimeout(() => { ST.tapX = 0; drawBar(); }, 900);
    return mult;
  }
  function selectAllClips() {
    const group = groupAt(0, 'fwd');
    ST.tool = 'select';
    ST.sel = group.ids.length || group.aids.length ? { ...group, dir: 'picked' } : null;
    drawBar(); drawTimeline(); drawSide();
  }
  // Resolve availability when the menu opens, using the same handlers as the timeline.
  ST.commands = () => {
    const edit = ST.mode === 'edit';
    return {
      edit, shortcuts, switchMode: () => setMode(edit ? 'simple' : 'edit'),
      undo: edit && ST.doc.undo && (() => run([{ op: 'undo' }])),
      redo: edit && ST.doc.redo && (() => run([{ op: 'redo' }])),
      cut: edit && ST.sel && hasSel(ST.sel) && !cutLocked() && cutSelection,
      copy: edit && ST.sel && hasSel(ST.sel) && copySelection,
      paste: edit && clipboard() && (() => pasteAt(ST.t)),
      selectAll: edit && selectAllClips, note: edit && addNote,
      split: edit && cutsUnder().length && addEdit, splitAll: edit && (() => razorAll(ST.t)),
      fit: edit && fitZoom, zoomIn: edit && (() => setZoom(pf.zoom * 1.25)),
      zoomOut: edit && (() => setZoom(pf.zoom * 0.8)),
    };
  };
  function onKey(e) {
    if (ctxEl || e.defaultPrevented || !el.isConnected || !ST.doc) return;
    // Ctrl+S saves even with a dialog open (the Export dialog says "Save this project before exporting" and covers the Save button)
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's' && !(e.shiftKey && document.querySelector('.backdrop, .dialog'))) {
      e.preventDefault(); e.stopPropagation(); dismissPopover(); saveNow(e.shiftKey); return;
    }
    if (document.querySelector('.backdrop, .dialog')) return;
    if (ST.mode !== 'edit' || document.querySelector('.popover') || e.target.closest?.('#top')) return;
    // only real text fields keep the keys: a number box, a list, a checkbox or a button that has the focus (a clip panel click leaves it there) lets the
    // editor's keys through (Space plays); a number box still takes its digits and editing keys, a list its arrows
    { const t = e.target, tag = t.tagName, ty = String(t.type || '').toLowerCase();
      if (tag === 'TEXTAREA' || t.isContentEditable || (tag === 'INPUT' && !/^(number|range|checkbox|radio|button|color)$/.test(ty))) return;
      if (tag === 'INPUT' && ty === 'number' && (/^[0-9.,\-+e]$/i.test(e.key) || /^(Backspace|Delete|Arrow\w+|Home|End|Enter|Tab|Escape)$/.test(e.key) || e.ctrlKey || e.metaKey)) return;
      if (tag === 'SELECT' && /^(Arrow\w+|Enter|Home|End|Tab|Escape)$/.test(e.key)) return;
      if ((tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON') && !(e.ctrlKey || e.metaKey) && e.key !== 'Tab') t.blur(); }   // the key is the editor's: the control lets go of it (Space won't press the button too)
    const d = ST.doc, k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey, done = () => { e.preventDefault(); e.stopPropagation(); };
    if (mod && !e.shiftKey && !e.altKey) {
      if ((k === 'c' || k === 'x') && ST.sel && hasSel(ST.sel) && !e.target.ownerDocument.getSelection()?.toString()) {
        done(); if (!e.repeat) { if (k === 'x') cutSelection(); else copySelection(); } return;
      }
      if (k === 'v' && clipboard()) {
        done(); if (!e.repeat) pasteAt(ST.t); return;
      }
    }
    if (mod && k === 'a' && !e.altKey) {
      done(); return selectAllClips();
    }
    if (mod && k === 'z') { done(); return run([{ op: e.shiftKey ? 'redo' : 'undo' }]); }
    if (mod && k === 'y') { done(); return run([{ op: 'redo' }]); }
    if (mod && e.shiftKey && k === 'm') { done(); return gotoNote(-1); }
    if (mod && k === 'k') { done(); return e.shiftKey ? razorAll(ST.t) : addEdit(); }
    const onSrc = !!ST.source && (ST.overSrc || (!!pops.source && e.target.ownerDocument === $source.ownerDocument));   // the source monitor's keys: the mouse over it, or its own window in front
    if (mod && e.shiftKey && k === 'x') { done(); if (onSrc) return srcClear(); ST.range = null; return drawRange(); }
    if (mod && e.code === 'Backquote') { done(); return maximise(); }
    if (mod && k === 'l') { done(); return toggleLink(); }
    if (!e.altKey && mod && e.shiftKey && (k === 'delete' || k === 'backspace')) { done(); return rippleDeleteSpan(); }
    if (mod || e.altKey) return;
    if (k === ',' || k === '.') { done(); return placeSource(k === ','); }
    if (onSrc) {
      const s = ST.source, f = srcFps();
      switch (k) {
        case ' ': done(); return srcShuttle(s.rate ? 0 : 1);
        case 'k': done(); return srcShuttle(0);
        case 'l': done(); return srcShuttle(s.rate > 0 ? Math.min(4, s.rate * 2) : 1);
        case 'j': done(); return srcShuttle(s.rate < 0 ? Math.max(-4, s.rate * 2) : -1);
        case 'arrowleft': case 'arrowright': done(); return srcStep((k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 5 : 1));
        case 'home': done(); srcShuttle(0); return srcSeek(0);
        case 'end': done(); srcShuttle(0); return srcSeek(s.len - 1 / f);
        case 'i': done(); return srcMark('in');
        case 'o': done(); return srcMark('out');
        case 'escape': done(); return closeSource();
      }
    }
    if (e.shiftKey && k === 'm') { done(); return gotoNote(1); }
    if (e.shiftKey && (k === 'delete' || k === 'backspace')) { done(); return rippleDeleteAny(); }
    if (k === '?') { done(); return shortcuts(); }
    if (k === 'escape' && el.dataset.max) { done(); return maximise(); }
    if (k === 'escape') { if (ST.range) { ST.range = null; drawRange(); } else if (ST.sel) { ST.sel = null; drawTimeline(); drawSide(); } return; }
    const edges = () => [...new Set(d.clips.flatMap((c) => [c.start_s, c.end_s]))].sort((a, b) => a - b);
    const go = (t) => { shuttle(0); seek(clamp(t, 0, d.duration)); placeHead(); reveal(); };
    switch (k) {
      case ' ': done(); shuttle(ST.rate || ST.playing ? 0 : 1); break;
      case 'k': done(); shuttle(0); break;
      case 'l': done(); shuttle(ST.rate > 0 ? Math.min(4, ST.rate * 2) : ST.playing ? 2 : 1); break;
      case 'j': done(); shuttle(ST.rate < 0 ? Math.max(-4, ST.rate * 2) : -1); break;
      case 'arrowleft': case 'arrowright': { done(); const dir = k === 'arrowleft' ? -1 : 1; stepFrames(dir * (e.shiftKey ? 5 : 1) * tapSpeed(dir, e.repeat)); break; }
      case 'q': done(); rippleTrim('start'); break;
      case 'w': done(); rippleTrim('end'); break;
      case 'arrowup': done(); go(edges().filter((t) => t < ST.t - 0.02).pop() ?? 0); break;
      case 'arrowdown': done(); go(edges().find((t) => t > ST.t + 0.02) ?? d.duration); break;
      case 'home': done(); go(0); break;
      case 'end': done(); go(d.duration); break;
      case 'i': done(); setMark('in', ST.t); break;
      case 'o': done(); setMark('out', ST.t); break;
      case 'm': done(); addNote(); break;
      case 'f': done(); toggleFull(); break;
      case 'v': ST.tool = 'select'; drawBar(); break;
      case 'a': done(); ST.tool = e.shiftKey ? 'back' : 'fwd'; drawBar(); break;
      case 'c': ST.tool = 'razor'; drawBar(); break;
      case 'b': ST.tool = 'ripple'; drawBar(); break;
      case 'n': ST.tool = 'roll'; drawBar(); break;
      case 'u': ST.tool = 'slide'; drawBar(); break;
      case 'y': ST.tool = 'slip'; drawBar(); break;
      case 's': pf.snap = !pf.snap; savePrefs(); drawBar(); break;
      case '=': case '+': setZoom(pf.zoom * 1.25); break;
      case '-': setZoom(pf.zoom * 0.8); break;
      case '\\': fitZoom(); break;
      case 'g': done(); selectNextGap(); break;
      case 'delete': case 'backspace': { if (ST.sel?.type === 'gap') { done(); closeGap(); break; } if (ST.sel?.type === 'multi') { done(); deleteGroup(); break; } const c = selClip(); if (c && !ST.locks[c.track]) { done(); run([{ op: 'delete', clip: c.id, ...(pf.linkSel === false || ST.sel?.solo ? { linked: false } : {}) }]); } else if (selA()) { done(); run([{ op: 'audio_delete', clip: ST.sel.id }]); } else if (ST.sel?.type === 'note') { done(); run([{ op: 'marker_delete', id: ST.sel.id }]); } break; }
    }
  }
  document.addEventListener('keydown', onKey, true);
  function reveal() { const x = X(ST.t), l = $scroll.scrollLeft, w = $scroll.clientWidth; if (x < l + 20 || x > l + w - 40) $scroll.scrollLeft = Math.max(0, x - w * 0.3); }

  // ----- the clock: follow the player -----
  // J K L: K stops; L plays, again 2x, again 4x; J the same backward. 1x forward is the player's own playback with sound; every other
  // speed moves the playhead from here, frame by frame, without sound.
  let lastTick = 0;
  /** The frame the playhead is on (the player's own time, rounded), plus n frames. A step is always exactly 1 / fps from a frame. */
  function frameTime(n = 0) { const fps = ST.doc?.fps || 30, p = PL(); return clamp((Math.round((p ? p.t : ST.t) * fps + 1e-6) + n) / fps, 0, ST.doc ? ST.doc.duration : 1e9); }
  function shuttle(rate) {
    const was = ST.rate || ST.playing; ST.rate = rate === 1 ? 0 : rate; togglePlay(rate === 1); lastTick = 0;
    if (rate && ST.source?.rate) srcShuttle(0);   // one picture plays at a time
    if (rate === 0 && was && ST.doc) { seek(frameTime()); placeHead(); }   // a stop lands on a frame, never between two
    drawBar();
  }
  /** The source monitor's clock: J steps backward, the clip's end stops it, the time and the scrub follow. */
  function srcTick() {
    const s = ST.source, v = s.v, now = performance.now();
    if (s.rate < 0 && !v.seeking) { if (s.last) { const t = srcT() + s.rate * (now - s.last) / 1000; if (t <= 0) { srcSeek(0); srcShuttle(0); } else v.currentTime = s.off + t; } s.last = now; }
    if (s.len && !v.paused && v.currentTime - s.off >= s.len - 1e-3) { v.pause(); s.rate = 0; srcSeek(s.len); drawSrcPlay(); }   // the item is a part of its file: it ends at its own end
    if (v.currentTime !== s.shown) { s.shown = v.currentTime; drawSrcTime(); }
    if (v.paused !== s.paused) { s.paused = v.paused; drawSrcPlay(); }
  }
  let lastPlaying = null, seen = false, shownT = -1, shuttleT = 0; const born = Date.now();
  // the editor's clock (playhead, J/L, play state) runs on the frames of every window it shows in: a window that is covered or minimised gets
  // none, so with a monitor in its own window the controls there keep working while the main window is behind something else
  const nextFrame = (fn) => { let done = false; const go = () => { if (!done) { done = true; fn(); } }; requestAnimationFrame(go); for (const p of Object.values(pops)) { try { if (!p.w.closed) p.w.requestAnimationFrame(go); } catch { /* gone */ } } };
  nextFrame(function tick() {
    if (el.isConnected) seen = true; else if (!seen && Date.now() - born < 5000) return nextFrame(tick);
    if (!el.isConnected) { closeCtx(); es.close(); unkeep(); document.removeEventListener('keydown', onKey, true); document.removeEventListener('fullscreenchange', onFull); window.removeEventListener('resize', applySplit); dropFootage(); thumbs.disconnect(); for (const p of Object.values(pops)) { p.quiet = true; try { p.w.close(); } catch { /* gone */ } } root.dataset.dead = '1'; return; }
    watchPops(); if (ST.source) srcTick();
    const p = PL();
    if (p && ST.rate && ST.doc) { const now = performance.now(); if (!lastTick) shuttleT = ST.t; else { const t = shuttleT = shuttleT + ST.rate * (now - lastTick) / 1000;   // its own position: the player's drawn time runs a frame or two behind, which held x8 near x5
      if (t <= 0 || t >= ST.doc.duration - 0.05) { seek(clamp(t, 0, ST.doc.duration)); ST.rate = 0; drawBar(); } else seek(t); reveal(); } lastTick = now; }
    if (playerStale) { if (!ST.playing && !ST.rate && !ST.drag && !document.querySelector('.backdrop')) reloadPlayer(); else $pstale.hidden = false; }
    if (p && wantT != null && !frameLoading) { seek(wantT); wantT = null; shownT = -1; }   // restore playback after a reload
    if (p) {
      applyHidden();
      const t = p.t, playing = !!W().CP.playing;
      if (t !== shownT) { ST.t = shownT = t; placeHead(); const tcEl = document.getElementById('ed-tc'), txt = hmsf(t, ST.doc?.fps); if (tcEl) tcEl.textContent = txt; $hudTc.textContent = txt + (ST.doc ? ' / ' + hmsf(ST.doc.duration, ST.doc.fps) : ''); if (ST.doc) $seekFill.style.width = (t / ST.doc.duration * 100) + '%'; if (playing) reveal(); }
      if (playing !== lastPlaying) { lastPlaying = ST.playing = playing; if (ST.doc) drawBar(); }
      followNotes();
    }
    nextFrame(tick);
  });
  refresh();
}
