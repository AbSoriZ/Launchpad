// Script step: the video's script file, read comfortably and edited right where it is read, live with the others.
// The page shows the script block by block; a click turns one block into a box with its raw Markdown (Enter keeps it,
// Esc cancels). Underneath, the script is one shared live document in the app (lib/live.mjs) that the creator's other
// windows and agents (MCP script_ tools) edit at the same time: their changes re-render the blocks in place, each
// party's name tag sits on the block it is in, and an agent's edit flashes in its color. The block open in a box is
// locked to everyone else: nobody can change it until the box closes, so nothing is ever typed
// over. The app writes the .md about a second after a change and keeps snapshots and versions (lib/scripts.mjs).
import { shortcut, h, mount, icon, btn, toast, dialog, confirmDialog, promptDialog, segmented, copyText, autoGrow } from './ui.js';
import { S, api, attempt, savePrefs } from './state.js';
import { scriptLayout, blockHtml, cleanEdit, WPM, lineDiff, wordDiff, paragraphDeletion, removesParagraph } from '/shared/script.mjs';
import * as deps from '/vendor/live-yjs.js';
import { liveProvider, createUndoManager, LIVE_COLORS } from '/shared/live-sync.mjs';

const { Y } = deps;
const RENDER_AFTER_MS = 60, FLASH_MS = 2600;
const $main = document.getElementById('main');
let V = null;   // the open script view: one at a time, kept (and connected) while the creator visits the other steps
let suppressClick = 0;

const enc = encodeURIComponent;
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const when = (ms) => new Date(ms).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const kb = (n) => `${Math.max(1, Math.round(n / 1024))} KB`;
const color = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#888');

/** Who this window is to the others: a name and a color, kept per browser. */
function me() {
  if (!S.prefs.liveColor) { S.prefs.liveColor = LIVE_COLORS[Math.floor(Math.random() * LIVE_COLORS.length)]; savePrefs(); }
  return { name: S.prefs.liveName || 'Creator', color: S.prefs.liveColor };
}

/** The step's page. The same element comes back on every visit, so an open box, the reading place and the undo list survive. */
export function scriptStep() {
  const p = S.project;
  if (V && V.pid === p.id) {
    const y = V.scrollTop;
    requestAnimationFrame(() => { $main.style.scrollBehavior = 'auto'; $main.scrollTop = y; $main.style.scrollBehavior = ''; });
    return V.root;
  }
  if (V) closeLive(V, true);
  V = { pid: p.id, root: h('div.page.script-page', { dataset: { scriptFor: p.id } }), scrollTop: 0, notesOpen: false, kept: [] };
  if (!p.source?.videoDir && !p.localScript) mount(V.root, empty('This project stores its script in Idea.',
    h('a.link', { href: '#/p/' + p.id + '/idea' }, 'Open the script or transcript in Idea')));
  else { mount(V.root, h('p.muted.sc-empty', 'Opening the script…')); open(null, { chosen: chosenFile(p.id) }); }
  return V.root;
}
const empty = (text, hint) => h('div.sc-empty', h('h1', 'Script'), h('p', text), hint && h('p.muted', hint));

/**
 * For the app menu's Restart and Reload: what an open box holds that is not in the script yet (null when nothing).
 * commit() puts it in, as Enter would.
 */
export function scriptPending() {
  const v = V, ed = v?.editing;
  const open = !!ed && cleanEdit(ed.ta.value) !== cleanEdit(ed.original), kept = v?.kept?.length || 0;
  if (!open && !kept) return null;
  // commit: true once the box's text is in the shared script (false: it stays in the box, or was set aside)
  return { open, kept, where: open ? sectionOf(v, ed.k) : '', commit: () => { if (!open) return true; const n = v.kept.length; commitEditor(v); return !v.editing && v.kept.length === n; } };
}
/** True once every edit of this window has reached the app (the app writes the file about a second later). */
export const scriptSynced = () => !V?.editing && V?.status !== 'offline';
export const scriptNeedsSave = () => V && V.pid === S.project?.id && (scriptPending() || V.pending || V.failed);

// ---------- opening a file: its live document ----------
/**
 * An older file the creator picked is remembered only while the newest version is still the one it was picked over.
 * A version saved later always opens instead.
 */
const chosenFile = (pid) => { const c = S.prefs.scriptFile?.[pid]; return c?.name && c.over ? c : null; };
function chooseFile(pid, name, over) {
  S.prefs.scriptFile = { ...(S.prefs.scriptFile || {}) };
  if (name && over && name !== over) S.prefs.scriptFile[pid] = { name, over }; else delete S.prefs.scriptFile[pid];
  savePrefs();
}
/** The newest version changed in the folder: open it, unless this window holds text that is not in a file yet (then a notice offers it). */
function goToNewest(v, newest) {
  chooseFile(v.pid, null);
  if (!newest || newest === v.name) return false;
  if (v.editing || v.kept.length || v.pending || v.failed) { v.newer = newest; return false; }
  toast(`Now showing ${newest}, the newest script.`, 'ok', 6000);
  open(newest);
  return true;
}
async function open(name, { at = null, chosen = null } = {}) {
  const v = V;
  let r;
  const get = (n) => api.get(`/api/projects/${v.pid}/script${n ? '?name=' + enc(n) : ''}`);
  try {
    r = await get(chosen?.name || name);
    if (chosen && r.linked && r.defaultName !== chosen.over) { if (V === v) chooseFile(v.pid, null); r = await get(null); }
  }
  catch (err) { if (V === v) mount(v.root, empty('The script could not be opened.', err.message)); return; }
  if (V !== v) return;
  if (!r.linked) return mount(v.root, empty('This video is not linked to a folder.'));
  if (!r.name) {
    mount(v.root, empty(`There is no script file in ${r.dir} yet.`, 'Add a Markdown (.md) file to this folder. It opens here by itself.'));
    setTimeout(() => { if (V === v && !v.provider) open(null); }, 3000);
    return;
  }
  closeLive(v);
  Object.assign(v, { name: r.name, path: r.path, files: r.files || [], defaultName: r.defaultName, canVersion: !!r.canVersion, dir: r.dir, mtimeMs: r.mtimeMs,
    savedAt: null, pending: false, moved: null, newer: null, error: null, failed: null, status: 'connecting', mergedAt: null, lastSnapshot: null, snapshotShown: false,
    text: null, L: null, els: [], editing: null, renderPending: false, flashes: [], tagged: new Set(), tocKey: '' });
  render(v);
  connect(v, at);
}

const liveUrl = (v) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live?project=${enc(v.pid)}&file=${enc(v.name)}`;
/** The file list of the picker, read again (after a new version); only the picker is redrawn. */
async function refreshFiles(v) {
  const r = await api.get(`/api/projects/${v.pid}/script?name=${enc(v.name)}`).catch(() => null);
  if (!r || V !== v || r.name !== v.name) return;
  Object.assign(v, { files: r.files || v.files, defaultName: r.defaultName || v.defaultName });
  const ctl = fileControl(v); v.fileCtl?.replaceWith(ctl); v.fileCtl = ctl;
}
function connect(v, at) {
  const doc = new Y.Doc(), ytext = doc.getText('md');
  const awareness = new deps.awarenessProtocol.Awareness(doc);
  const u = me();
  awareness.setLocalStateField('user', { name: u.name, color: u.color });
  const undo = createUndoManager(deps, ytext), origin = { page: true };
  undo.addTrackedOrigin(origin);   // only this window's own block edits are in its undo list
  const url = liveUrl(v);
  const provider = liveProvider(deps, { url, doc, awareness, onControl: (m) => onControl(v, provider, m), onStatus: (s) => { v.status = s; renderStatus(v); } });
  Object.assign(v, { doc, ytext, awareness, undo, origin, provider, seenFlash: new Map() });
  ytext.observe(() => scheduleRender(v));
  awareness.on('change', () => { if (V !== v || v.provider !== provider) return; renderPresence(v); lockRace(v); noteFlashes(v); renderTags(v); });
  undo.on('stack-item-added', () => renderUndo(v));
  undo.on('stack-item-popped', () => renderUndo(v));
  doc.on('update', (_u, o) => { if (o !== provider && !v.pending) { v.pending = true; renderStatus(v); } });
  renderPresence(v);
  provider.whenSynced.then(() => {
    if (V !== v || v.provider !== provider) return;
    v.paper.classList.remove('loading');
    renderPaper(v);
    if (at != null) jumpToPos(v, at);
  });
}
function closeLive(v, leaving = false) {
  if (v.editing) { if (leaving) commitEditor(v); else keepBox(v, 'the script was reopened'); }
  clearTimeout(v.renderTimer); clearTimeout(v.flashTimer);
  v.provider?.destroy(); v.undo?.destroy(); v.awareness?.destroy(); v.doc?.destroy();
  v.provider = v.undo = v.awareness = v.doc = v.ytext = null;
}

/** Notes from the app about the file: written, merged, held, moved, or a new document after a restart. */
function onControl(v, provider, m) {
  if (V !== v || v.provider !== provider) return;
  if (m.t === 'hello') { v.path = m.path || v.path; v.savedAt ||= m.savedAt; }
  else if (m.t === 'files') {
    const changed = m.newest !== v.defaultName;
    v.files = m.files || v.files; v.defaultName = m.newest || v.defaultName;
    if (changed && goToNewest(v, m.newest)) return;
    if (v.newer && v.newer !== m.newest) v.newer = m.newest === v.name ? null : m.newest;
    if (document.activeElement !== v.fileCtl) { const ctl = fileControl(v); v.fileCtl?.replaceWith(ctl); v.fileCtl = ctl; }
  }
  else if (m.t === 'saved') {
    Object.assign(v, { savedAt: m.at, pending: false, failed: null });
    if (m.snapshot) { v.lastSnapshot = m.snapshot; if (!v.snapshotShown) { v.snapshotShown = true; toast('The file as it was before these edits is kept in script/_archive/history', 'info', 4500); } }
  } else if (m.t === 'unsaved') v.failed = m.message;
  else if (m.t === 'merged') { v.mergedAt = m.at; toast('Another program changed the script file; its change is merged in', 'info'); }
  else if (m.t === 'held') { if (v.editing && m.names?.includes(me().name)) toast('Another program changed the block you have open; its change is merged when you close the box.', 'info', 6000); }
  else if (m.t === 'reset') { open(v.name, { at: topPos(v) }); return; }   // the app restarted: a fresh copy of the document
  else if (m.t === 'renamed') {
    // "Save as new version": the same document carries on in the new file. Only the name changes on the page; the
    // text, the place, an open box and its caret stay exactly as they are.
    chooseFile(v.pid, null);
    v.files = [...v.files.filter((f) => f.name !== m.from && f.name !== m.name), { name: m.name }];
    Object.assign(v, { name: m.name, path: m.path || v.path, defaultName: m.name });
    provider.setUrl(liveUrl(v));
    const ctl = fileControl(v); v.fileCtl?.replaceWith(ctl); v.fileCtl = ctl;
    toast(`Now editing ${m.name}. ${m.from} is in script/_archive.`, 'ok', 6000);
    refreshFiles(v);
  } else if (m.t === 'moved') {
    if (m.reason === 'new-version' && m.newest) {
      chooseFile(v.pid, null);
      toast(`Now editing ${m.newest}. ${m.name} is in script/_archive.`, 'ok', 6000);
      open(m.newest, { at: topPos(v) });
      return;
    }
    if (goToNewest(v, m.newest)) return;
    v.moved = { newest: m.newest };
    if (v.editing) keepBox(v, 'the file was moved');
  } else if (m.t === 'error') {
    if (m.status === 404) v.moved = { newest: m.newest };
    else v.error = m.message;
  }
  renderStatus(v); renderNotice(v);
}

// ---------- drawing ----------
function render(v) {
  const solo = !!S.prefs.scriptSolo;
  v.statusEl = h('span.sc-status');
  v.presenceEl = h('span.sc-presence');
  v.undoBtn = h('button.icon-btn', { type: 'button', title: shortcut('Undo your last edit (Ctrl+Z). Only your own edits: never what the others or an agent changed.'), 'aria-label': 'Undo', onclick: () => undoOwn(v) }, icon('undo', 17));
  const fileCtl = v.fileCtl = fileControl(v);
  v.notice = h('div.sc-notices');
  v.tocEl = h('nav.sc-toc', { 'aria-label': 'Sections' });
  v.metaEl = h('div.sc-meta');
  v.titleBox = h('div.sc-run');
  v.spokenBox = h('div.sc-run');
  v.notesBox = h('div.sc-run');
  v.headerLabel = h('div.sc-group-label', 'Draft header');
  v.notesEl = h('details.sc-notes', { open: v.notesOpen, hidden: true, ontoggle: (e) => { v.notesOpen = e.currentTarget.open; } },
    h('summary', 'Production notes', h('small.muted', ' · non-spoken annotations')), v.notesBox);
  v.paper = h('article.sc-paper.loading' + (solo ? '.solo' : ''), { onmousedown: onPaperDown, onclick: onPaperClick }, v.titleBox, v.metaEl, v.spokenBox, v.notesEl);
  mount(v.root,
    h('div.sc-bar', icon('doc', 17), fileCtl, v.presenceEl, h('span.spacer'),
      viewSwitch(solo),
      v.undoBtn,
      btn('Versions', versionsDialog, { ic: 'history', kind: 'small', title: 'Earlier versions and automatic snapshots of this script, with what changed; restore one' }),
      v.canVersion && keepFocus(btn('Save as new version', saveAsNew, { ic: 'plus', kind: 'small', title: 'Write the text as the next _vNNN file and move this one into script/_archive. Nothing on the page moves; an open box stays open.' })),
      v.statusEl),
    v.notice, h('div.sc-layout', v.tocEl, v.paper));
  renderStatus(v); renderUndo(v); renderNotice(v);
}

/** A button that does not take the focus from an open box when pressed (so the box is not kept and closed by it). */
const keepFocus = (b) => { b.addEventListener('mousedown', (e) => { if (V?.editing) e.preventDefault(); }); return b; };
/** The file name in the bar, or the picker when the folder has several .md files. */
function fileControl(v) {
  return v.files.length > 1
    ? h('select.sc-file', { title: `${v.path}\nThe newest script version opens by default.`, onchange: (e) => switchFile(e.target.value), 'aria-label': 'Script file' },
      v.files.map((f) => h('option', { value: f.name, selected: f.name === v.name }, f.name + (f.name === v.defaultName ? '  (newest script)' : ''))))
    : h('span.sc-file-name', { title: v.path }, v.name);
}

function scheduleRender(v) { if (!v.renderTimer) v.renderTimer = setTimeout(() => { v.renderTimer = null; if (V === v) renderPaper(v); }, RENDER_AFTER_MS); }
function flushRender(v) { if (v.renderTimer) { clearTimeout(v.renderTimer); v.renderTimer = null; renderPaper(v); } }

/**
 * Draws the script as it is in the live document. Blocks whose text did not change keep their element (so nothing
 * flickers and the reading place stays); the block open in a box is never touched.
 */
function renderPaper(v, { force = false } = {}) {
  if (!v.ytext || !v.paper) return;
  const text = v.ytext.toString();
  if (text === v.text && !force) { renderTags(v); applyFlashes(v); return; }
  const L = scriptLayout(text), o = L.outline, ed = v.editing;
  let boxK = -1;
  if (ed) {
    const r = lockRange(v);
    boxK = r ? L.blocks.findIndex((b) => b.from === r.from) : -1;
    const box = boxK < 0 ? null : containerFor(v, L, boxK);
    if (!box || !box.contains(ed.el)) { v.renderPending = true; return; }   // the open block changed place: draw again when it closes
  }
  const anchor = readingAnchor(v);
  const pools = new Map();
  for (const el of v.els) { if (el === ed?.el || !el._key) continue; const list = pools.get(el._key); if (list) list.push(el); else pools.set(el._key, [el]); }
  const els = L.blocks.map((b, k) => {
    if (k === boxK) { ed.el.dataset.i = k; ed.k = k; return ed.el; }
    const key = keyOf(b, L.zone[k]);
    const el = pools.get(key)?.shift() || blockEl(b, L.zone[k]);
    el.dataset.i = k;
    return el;
  });
  place(v.titleBox, o.titleIdx >= 0 ? [els[o.titleIdx]] : [], ed?.el);
  place(v.spokenBox, o.sections.flatMap((s) => [s.head, ...s.blocks]).filter((k) => k != null).map((k) => els[k]), ed?.el);
  const howto = o.howto.flatMap((s) => [s.head, ...s.blocks]).filter((k) => k != null);
  const notes = [...(o.header.length ? [v.headerLabel] : []), ...o.header.map((k) => els[k]), ...howto.map((k) => els[k]), ...o.notes.map((k) => els[k])];
  place(v.notesBox, notes, ed?.el);
  v.notesEl.hidden = !notes.length;
  Object.assign(v, { text, L, els, renderPending: false });
  mount(v.metaEl, o.status && h('span.sc-meta-status', o.status),
    h('span', { title: 'Estimated duration based on the spoken paragraphs.' }, `${o.words.toLocaleString()} spoken words · about ${Math.round(o.minutes)} min at ${WPM} words a minute`));
  renderToc(v);
  restoreReading(anchor);
  renderTags(v);
  applyFlashes(v);
}
const keyOf = (b, zone) => `${zone}\u0001${b.type}\u0001${b.text}`;
function containerFor(v, L, k) {
  const o = L.outline;
  if (k === o.titleIdx) return v.titleBox;
  return L.zone[k] === 'notes' ? v.notesBox : v.spokenBox;
}
/** Puts `els` into `box` in this order, moving as little as possible and never the element `keep` (the open box). */
function place(box, els, keep) {
  const want = new Set(els);
  for (const c of [...box.children]) if (!want.has(c) && c !== keep) c.remove();
  let ref = box.firstElementChild;
  for (const el of els) {
    if (el === ref) { ref = ref.nextElementSibling; continue; }
    if (el === keep) { while (ref && ref !== keep) { const next = ref.nextElementSibling; keep.after(ref); ref = next; } ref = keep.nextElementSibling; continue; }
    box.insertBefore(el, ref);
  }
}
function blockEl(b, zone) {
  const body = h('div.sc-body');
  body.innerHTML = blockHtml(b, zone);
  const el = h('div.sc-b.t-' + b.type, { dataset: { zone } },
    h('button.sc-pen', { type: 'button', title: 'Edit this block (or click its text)', 'aria-label': 'Edit this block', tabIndex: -1 }, icon('edit', 14)), body, h('div.sc-tags'));
  el._key = keyOf(b, zone);
  return el;
}

/** Contents and word count; redrawn only when they change. */
function renderToc(v) {
  const o = v.L.outline;
  const heads = o.sections.filter((s) => s.head != null);
  const hasNotes = o.header.length || o.howto.length || o.notes.length;
  const key = [o.words, hasNotes ? 1 : 0, ...heads.map((s) => s.title)].join('\u0001');
  if (key === v.tocKey) return;
  v.tocKey = key;
  mount(v.tocEl,
    h('div.sc-toc-stats', h('b', `${o.words.toLocaleString()} words`), h('span.muted', ` · about ${Math.round(o.minutes)} min`)),
    heads.length > 0 && h('ol', heads.map((s) => h('li', h('button', { type: 'button', title: s.title, onclick: () => jumpToTitle(v, s.title) }, s.title)))),
    hasNotes && h('button.sc-toc-notes', { type: 'button', onclick: () => { v.notesOpen = true; v.notesEl.open = true; v.notesEl.scrollIntoView({ block: 'start' }); } }, 'Production notes'));
}
/** A section by its title in the text as it is now (the contents may be a moment behind). */
function jumpToTitle(v, title) {
  flushRender(v);
  const s = v.L.outline.sections.find((x) => x.title === title && x.head != null);
  if (s) v.els[s.head]?.scrollIntoView({ block: 'start' });
}
function jumpToPos(v, pos) {
  const k = blockAt(v.L, pos);
  const el = v.els[k];
  if (!el) return;
  if (v.L.zone[k] === 'notes') { v.notesOpen = true; v.notesEl.open = true; }
  requestAnimationFrame(() => el.scrollIntoView({ block: 'start' }));
}
/** The block that holds offset `pos` (the last one starting at or before it). */
function blockAt(L, pos) {
  const B = L?.blocks || [];
  let lo = 0, hi = B.length - 1, k = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (B[mid].from <= pos) { k = mid; lo = mid + 1; } else hi = mid - 1; }
  return Math.max(0, k);
}

// ---------- keeping the reading place ----------
function readingAnchor(v) {
  const top = $main.getBoundingClientRect().top + 60;
  for (const el of v.els) { if (!el.isConnected) continue; const r = el.getBoundingClientRect(); if (r.height && r.bottom > top) return { el, top: r.top }; }
  return null;
}
function restoreReading(a) {
  if (!a?.el?.isConnected || !a.el.getClientRects().length) return;
  const d = a.el.getBoundingClientRect().top - a.top;
  if (Math.abs(d) < 0.5) return;
  $main.style.scrollBehavior = 'auto'; $main.scrollTop += d; $main.style.scrollBehavior = '';
}
/** The text offset of the block at the top of the reading area, to come back to after a reopen. */
function topPos(v) { const a = v?.L && readingAnchor(v); return a ? v.L.blocks[+a.el.dataset.i]?.from ?? null : null; }
$main.addEventListener('scroll', () => { if (V?.root.isConnected) V.scrollTop = $main.scrollTop; }, { passive: true });

// ---------- who is where: name tags on blocks, locks, flashes ----------
const rel = (v, i, assoc) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(v.ytext, i, assoc));
function abs(v, json) {
  if (!json) return null;
  try { const p = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), v.doc); return p && p.type === v.ytext ? p.index : null; } catch { return null; }
}
/** The range of the block in my box, in the text as it is now. */
function lockRange(v) {
  const l = v.editing?.lock, from = abs(v, l?.from), to = abs(v, l?.to);
  return from == null || to == null ? null : { from, to };
}
/** The others' open boxes: [{from, to, name, color, client, at}]. */
function othersLocks(v) {
  const out = [];
  for (const [client, st] of v.awareness?.getStates() || []) {
    if (client === v.doc.clientID || !st?.lock) continue;
    const from = abs(v, st.lock.from), to = abs(v, st.lock.to);
    if (from != null && to != null) out.push({ from, to, name: st.user?.name || 'Someone', color: color(st.user?.color), client, at: st.lock.at || 0 });
  }
  return out;
}
function renderTags(v) {
  if (!v.L || !v.awareness) return;
  for (const el of v.tagged) { el.classList.remove('sc-locked'); el.removeAttribute('data-locked-by'); el.querySelector(':scope > .sc-tags')?.replaceChildren(); }
  v.tagged.clear();
  for (const [client, st] of v.awareness.getStates()) {
    const u = st?.user;
    if (client === v.doc.clientID || !u?.name) continue;
    const locked = !!st.lock;
    const pos = abs(v, st.lock?.from) ?? abs(v, st.here) ?? abs(v, st.cursor?.head);
    if (pos == null) continue;
    const el = v.els[blockAt(v.L, pos)];
    const tags = el?.querySelector(':scope > .sc-tags');
    if (!tags) continue;
    tags.append(h('span.sc-tag' + (locked ? '.editing' : ''), { style: `--who: ${color(u.color)}`, title: locked ? `${u.name} is editing this block: it opens for you when they close it` : u.agent ? `${u.name} (an AI agent) last worked here` : `${u.name} is here` }, locked && icon('edit', 11), u.name));
    if (locked) { el.classList.add('sc-locked'); el.dataset.lockedBy = u.name; el.style.setProperty('--who', color(u.color)); }
    v.tagged.add(el);
  }
}
/** Two windows opened the same block at the same moment: the later one gives way (nothing of it was written yet). */
function lockRace(v) {
  const ed = v.editing, mine = ed && lockRange(v);
  if (!mine) return;
  const first = othersLocks(v).find((l) => l.from <= mine.to && l.to >= mine.from && (l.at < ed.at || (l.at === ed.at && l.client < v.doc.clientID)));
  if (!first) return;
  keepBox(v, `${first.name} opened this block a moment before you`);
  toast(`${first.name} opened this block a moment before you, so your box was closed. What you typed is kept above to copy back.`, 'bad', 7000);
}
/** An agent's (or anyone's) changed text: the block flashes in their color. */
function noteFlashes(v) {
  for (const [client, st] of v.awareness.getStates()) {
    const f = st?.flash;
    if (client === v.doc.clientID || !f || v.seenFlash.get(client) === f.id) continue;
    v.seenFlash.set(client, f.id);
    if (Date.now() - f.at > 4000) continue;   // an old one, still in the state of someone who was here before
    v.flashes.push({ from: f.from, to: f.to, color: color(st.user?.color), until: Date.now() + FLASH_MS });
  }
  applyFlashes(v);
}
function applyFlashes(v) {
  if (!v.L) return;
  const now = Date.now();
  v.flashes = v.flashes.filter((f) => f.until > now);
  const on = new Map();
  for (const f of v.flashes) {
    const a = abs(v, f.from), b = abs(v, f.to);
    if (a == null || b == null) continue;
    for (let k = blockAt(v.L, a); k < v.L.blocks.length && v.L.blocks[k].from <= Math.max(a, b); k++) if (v.L.blocks[k].to >= a) on.set(v.els[k], f.color);
  }
  for (const el of v.paper.querySelectorAll('.sc-flash')) if (!on.has(el)) el.classList.remove('sc-flash');
  for (const [el, c] of on) { if (!el || el.classList.contains('sc-flash')) continue; el.style.setProperty('--flash', c); el.classList.add('sc-flash'); }
  clearTimeout(v.flashTimer);
  if (v.flashes.length) v.flashTimer = setTimeout(() => applyFlashes(v), Math.max(50, Math.min(...v.flashes.map((f) => f.until)) - now + 20));
}

function renderPresence(v) {
  if (V !== v || !v.presenceEl || !v.awareness) return;
  const self = me(), others = [], seen = new Set();
  for (const [id, st] of v.awareness.getStates()) {
    const u = st?.user;
    if (!u?.name || id === v.doc.clientID || seen.has(u.name + u.color)) continue;
    seen.add(u.name + u.color); others.push(u);
  }
  const css = (c) => `--who: ${color(c)}`;   // a string: custom properties do not survive Object.assign(el.style)
  mount(v.presenceEl, h('span.sc-who-label', 'Editing now:'),
    h('button.sc-who.me', { type: 'button', style: css(self.color), title: `The others see you as "${self.name}". Click to change your name.`, onclick: () => rename(v) }, h('i'), 'You'),
    others.map((u) => h('span.sc-who', { style: css(u.color), title: u.agent ? `${u.name}: an AI agent editing through MCP` : u.name }, h('i'), u.name)));
}
async function rename(v) {
  const name = await promptDialog('Your name', 'Shown to the others on the block you are in', me().name, { maxLength: 40 });
  if (!name) return;
  S.prefs.liveName = name; savePrefs();
  v.awareness?.setLocalStateField('user', { ...(v.awareness.getLocalState()?.user || {}), name });
  renderPresence(v);
}

// ---------- editing a block ----------
const blockOf = (target) => target.closest?.('.sc-b');
const ignoreTarget = (t) => t.closest?.('a, summary, textarea, select, input, .sc-editing, .sc-tag');
function onPaperDown(e) {
  // A press on another block while one is open: keep that one first, then open the pressed one.
  const v = V, el = blockOf(e.target);
  if (!v.editing || e.button !== 0 || !el || el === v.editing.el || ignoreTarget(e.target)) return;
  e.preventDefault();
  const k = +el.dataset.i, b = v.L.blocks[k];
  if (!b) return;
  const caret = caretFor(b.text, e), at = rel(v, b.from, 0);   // the pressed block's place survives the edit above or below it
  commitEditor(v);
  suppressClick = performance.now() + 600;
  if (v.editing) return;   // the box could not be closed (not connected)
  flushRender(v);
  const pos = abs(v, at);
  if (pos != null) openEditor(v, blockAt(v.L, pos), caret);
}
function onPaperClick(e) {
  const v = V;
  if (performance.now() < suppressClick || e.button !== 0) return;
  const el = blockOf(e.target);
  if (!el || ignoreTarget(e.target)) return;
  const onPen = !!e.target.closest('.sc-pen');
  const sel = getSelection();
  if (!onPen && sel && !sel.isCollapsed && el.contains(sel.anchorNode)) return;   // selecting words to copy, not editing
  const caretEv = { clientX: e.clientX, clientY: e.clientY };
  flushRender(v);
  if (!el.isConnected) return;   // it changed this very moment; click again
  const k = +el.dataset.i;
  openEditor(v, k, onPen ? null : caretFor(v.L.blocks[k].text, caretEv));
}
/** Where in the raw text the click landed: the words around the click are looked up in the block's Markdown. */
function caretFor(raw, ev) {
  const r = document.caretRangeFromPoint?.(ev.clientX, ev.clientY);
  const node = r?.startContainer;
  if (!node || node.nodeType !== 3) return raw.length;
  const s = node.textContent, o = r.startOffset;
  for (const len of [24, 12, 6]) {
    const before = s.slice(Math.max(0, o - len), o), after = s.slice(o, o + len);
    for (const [needle, shift] of [[before + after, before.length], [before, before.length], [after, 0]]) {
      if (needle.trim().length < 4) continue;
      const at = raw.indexOf(needle);
      if (at >= 0 && raw.indexOf(needle, at + 1) < 0) return at + shift;
    }
  }
  return raw.length;
}
function openEditor(v, k, caret) {
  if (v.editing?.k === k) return;
  if (v.editing) { commitEditor(v); if (v.editing) return; }
  if (v.moved) return;
  if (v.status !== 'connected') return toast('Not connected to the app right now; the script opens for editing again when it is back.', 'bad');
  flushRender(v);
  const el = v.els[k], b = v.L?.blocks[k];
  if (!el || !b) return;
  const holder = othersLocks(v).find((l) => l.from <= b.to && l.to >= b.from);
  if (holder) return toast(`${holder.name} is editing this block right now. It opens for you when they close it.`, 'info');
  const ta = h('textarea.sc-ta' + (['table', 'code'].includes(b.type) ? '.mono' : '') + (b.type === 'heading' ? '.head' : ''), { value: b.text, spellcheck: true, 'aria-label': 'Edit this block' });
  // locked to everyone else while it is open: the edges sit on the text around the block, so the lock grows with what is typed
  const lock = { from: rel(v, b.from, -1), to: rel(v, b.to, 0), at: Date.now() };
  v.awareness.setLocalStateField('lock', lock);
  v.awareness.setLocalStateField('here', lock.from);
  el._key = null;   // this element holds the box now: never reused for another block
  el.classList.add('editing');
  mount(el, h('div.sc-editing', ta, h('div.sc-ta-hint', 'Enter keeps it · Shift+Enter new line · an empty line makes two paragraphs · Esc cancels · nobody else can change this block while it is open')));
  autoGrow(ta);
  ta.focus({ preventScroll: true });
  const at = caret == null ? b.text.length : caret;
  ta.setSelectionRange(at, at);
  v.editing = { k, el, ta, original: b.text, lock, at: lock.at };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEditor(v); }
    else if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing) { e.preventDefault(); commitEditor(v); }
  });
  // Leaving the box keeps the edit; switching to another window does not (the box stays open for when focus returns).
  // (not while "Save as new version" asks its question: the box stays open through it)
  ta.addEventListener('blur', () => setTimeout(() => { if (V?.editing?.ta === ta && !v.holdBox && document.hasFocus() && document.activeElement !== ta) commitEditor(v); }, 0));
  renderStatus(v); renderUndo(v);
}
/** Closes the box: its block unlocks and is drawn again. */
function closeBox(v) {
  const ed = v.editing;
  v.editing = null;
  v.awareness?.setLocalStateField('lock', null);
  if (ed) {
    const b = v.L?.blocks[ed.k];
    if (b && v.els[ed.k] === ed.el && ed.el.isConnected) { const fresh = blockEl(b, v.L.zone[ed.k]); fresh.dataset.i = ed.k; ed.el.replaceWith(fresh); v.els[ed.k] = fresh; }
    else ed.el.remove();
  }
  renderPaper(v, { force: true });
  renderStatus(v); renderUndo(v);
}
function cancelEditor(v) { if (v.editing) closeBox(v); }
/** Puts the box's text into the live document (one step of this window's undo list) and closes the box. */
function commitEditor(v) {
  const ed = v.editing;
  if (!ed) return;
  const value = cleanEdit(ed.ta.value);
  if (value === cleanEdit(ed.original)) return closeBox(v);
  if (v.status !== 'connected') { toast('Not connected to the app right now: your text stays in the box until the connection is back.', 'bad'); return; }
  const r = lockRange(v);
  const cur = r ? v.ytext.toString().slice(r.from, r.to) : null;
  if (cur !== ed.original) return keepBox(v, 'the block changed while the connection was away');   // never typed over
  const text = v.ytext.toString(), L = scriptLayout(text), j = L.blocks.findIndex((b) => b.from === r.from);
  // A paragraph whose text is gone (an empty box, or only its cue lines left) goes with its blank lines and with the
  // picture notes under it, in this one edit, so one undo brings all of it back (shared/script.mjs paragraphDeletion).
  // A cue block somebody else has open stays.
  const busy = othersLocks(v);
  const del = j >= 0 && removesParagraph(ed.original, value) ? paragraphDeletion(text, j, { skip: (b) => busy.some((l) => l.from <= b.to && l.to >= b.from) }) : null;
  v.doc.transact(() => {
    if (del) { for (const x of del.ranges) v.ytext.delete(x.from, x.to - x.from); return; }
    if (!value) { v.ytext.delete(r.from, r.to - r.from); return; }
    writeWords(v, r.from, cur, value);
  }, v.origin);
  if (del?.cues) toast(`Paragraph deleted with its ${del.cues} picture note${del.cues === 1 ? '' : 's'}. ${shortcut('Ctrl+Z')} brings them back.`);
  v.undo.stopCapturing();
  closeBox(v);
}
/** Turns `cur` at `from` into `value`, changing only the words that differ (the document's history stays small). */
function writeWords(v, from, cur, value) {
  const parts = wordDiff(cur, value);
  if (!parts) { v.ytext.delete(from, cur.length); v.ytext.insert(from, value); return; }
  let at = from;
  for (const p of parts) {
    if (p.t === '=') at += p.s.length;
    else if (p.t === '-') v.ytext.delete(at, p.s.length);
    else { v.ytext.insert(at, p.s); at += p.s.length; }
  }
}
/**
 * Puts what is typed in the open box into the document and leaves the box open, caret and all ("Save as new
 * version" saves it without closing anything). False when it cannot be written right now (not connected).
 */
function keepInBox(v) {
  const ed = v.editing;
  if (!ed) return true;
  const value = cleanEdit(ed.ta.value);
  if (value === cleanEdit(ed.original) || !value) return true;   // an empty box removes its block only when kept with Enter
  if (v.status !== 'connected') { toast('Not connected to the app right now: nothing was saved, and your text stays in the box.', 'bad'); return false; }
  const r = lockRange(v);
  const cur = r ? v.ytext.toString().slice(r.from, r.to) : null;
  if (cur !== ed.original) { keepBox(v, 'the block changed while the connection was away'); return true; }
  v.doc.transact(() => writeWords(v, r.from, cur, value), v.origin);
  v.undo.stopCapturing();
  ed.original = value;
  return true;
}
/** Closes the box without writing it, keeping what was typed on screen to copy back. */
function keepBox(v, why) {
  const ed = v.editing;
  if (!ed) return;
  const value = cleanEdit(ed.ta.value);
  if (value !== cleanEdit(ed.original)) { v.kept.push({ where: sectionOf(v, ed.k), before: ed.original, after: value, why }); renderNotice(v); }
  closeBox(v);
}
function sectionOf(v, k) {
  const o = v.L?.outline;
  if (!o) return '';
  const s = o.sections.find((x) => x.head === k || x.blocks.includes(k));
  return s?.title || (k === o.titleIdx ? 'Title' : 'Production notes');
}

/** Takes back this window's last edit, never one in a block somebody else has open. */
export function scriptUndo() {
  const v = V;
  return v?.root.isConnected && !v.editing && v.undo?.undoStack.length ? () => undoOwn(v) : null;
}
function undoOwn(v) {
  if (v.editing) return cancelEditor(v);
  if (!v.undo?.undoStack.length) return;
  const text0 = v.ytext.toString(), locks = othersLocks(v).map((l) => ({ ...l, text: text0.slice(l.from, l.to) }));
  v.undo.undo();
  const text1 = v.ytext.toString(), now = othersLocks(v);
  if (locks.some((l) => { const n = now.find((x) => x.client === l.client); return n && text1.slice(n.from, n.to) !== l.text; })) {
    v.undo.redo();
    toast('That edit is in a block someone has open right now; undo it when they have closed it.', 'bad');
    return;
  }
  toast('Last edit undone');
}
function renderUndo(v) { if (V === v && v.undoBtn) v.undoBtn.disabled = !v.editing && !v.undo?.undoStack.length; }

function renderStatus(v) {
  if (V !== v || !v.statusEl) return;
  const [cls, label] = v.moved ? ['bad', 'The file was moved']
    : v.error ? ['bad', 'Could not open']
      : v.failed ? ['bad', 'Not saved yet']
        : v.status === 'connecting' ? ['busy', 'Opening…']
          : v.status === 'offline' ? ['warn', 'Reconnecting…']
            : v.editing ? ['busy', 'Editing']
              : v.pending ? ['busy', 'Saving…']
                : ['ok', `Saved ${clock(v.savedAt || v.mtimeMs)}`];
  v.statusEl.className = 'sc-status ' + cls;
  mount(v.statusEl, cls === 'ok' && icon('check', 14), label);
  v.statusEl.title = [v.path, 'Live: every edit (yours, the others\' and the agents\') is written to this file about a second after it is made.',
    v.savedAt && `Last written ${when(v.savedAt)}`, v.mergedAt && `A change another program made to the file was merged in at ${clock(v.mergedAt)}`,
    v.lastSnapshot && `Snapshot from before these edits: script/_archive/history/${v.lastSnapshot}`, v.failed && `The last write failed: ${v.failed}. It is tried again every 2 seconds.`,
    v.status === 'offline' && 'The connection to the app dropped; blocks cannot be opened until it is back.'].filter(Boolean).join('\n');
}
function renderNotice(v) {
  if (V !== v || !v.notice) return;
  mount(v.notice,
    v.moved && h('div.sc-notice', icon('warn', 16), h('span.grow', `${v.name} is no longer in the script folder (another program moved it or saved a newer version). The edits up to that moment are in it.`),
      v.moved.newest ? btn(`Open ${v.moved.newest}`, () => open(v.moved.newest), { kind: 'primary small' }) : null),
    v.newer && !v.moved && h('div.sc-notice', icon('warn', 16), h('span.grow', `A newer script was saved: ${v.newer}. Keep or copy your open edit, then switch to it.`),
      btn(`Open ${v.newer}`, () => switchFile(v.newer), { kind: 'primary small' })),
    v.error && h('div.sc-notice', icon('warn', 16), h('span.grow', v.error)),
    v.kept.length > 0 && h('div.sc-kept',
      h('div.sc-kept-head', h('b', `Your edits that were not saved (${v.kept.length})`), h('span.muted', ' Copy each one back where it belongs.'), h('span.spacer'), btn('Dismiss', () => { v.kept = []; renderNotice(v); }, { kind: 'ghost small' })),
      v.kept.map((e) => h('div.sc-kept-item',
        h('div.grow', h('small.muted', [e.where, e.why].filter(Boolean).join(' · ')), h('pre', e.after || '(you deleted this block)'), e.before && h('details', h('summary', 'What it said before'), h('pre.muted', e.before))),
        e.after && btn('Copy', () => copyText(e.after), { ic: 'copy', kind: 'ghost small' })))));
}

/** a clear on/off for the picture notes: the page as it is (script + pictures) or the spoken words only. */
function viewSwitch(solo) {
  return h('span.sc-solo', segmented([
    ['all', 'Full script', 'Show the script with visual cues and notes'],
    ['solo', 'Spoken text', 'Show narration without production notes'],
  ], solo ? 'solo' : 'all', (val) => setSolo(val === 'solo'), { label: 'What the script shows' }));
}
function setSolo(on) {
  const v = V;
  if (!!S.prefs.scriptSolo === on) return;
  S.prefs.scriptSolo = on; savePrefs();
  v.root.querySelector('.sc-solo')?.replaceWith(viewSwitch(on));
  const a = readingAnchor(v);
  v.paper.classList.toggle('solo', on);
  restoreReading(a);
}

addEventListener('hashchange', () => { if (V?.editing && !/\/script$/.test(location.hash)) commitEditor(V); });
addEventListener('beforeunload', () => { if (V?.editing) commitEditor(V); });
addEventListener('keydown', (e) => {
  // Ctrl+Z on the page outside a box takes back one's own last edit
  if (!V?.root.isConnected || V.editing || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || e.shiftKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.querySelector('.backdrop')) return;
  e.preventDefault(); undoOwn(V);
});

// ---------- files, versions and snapshots ----------
function switchFile(name) {
  const v = V;
  if (v.editing) commitEditor(v);
  chooseFile(v.pid, name, v.defaultName);
  open(name);
}

async function saveAsNew() {
  const v = V;
  if (v.moved) return toast('This file is no longer in the script folder.', 'bad');
  // Nothing on the page moves: an open box stays open with its caret, and what is typed in it
  // so far goes into the new version.
  const ed = v.editing, sel = ed && { s: ed.ta.selectionStart, e: ed.ta.selectionEnd };
  const back = () => { if (ed && v.editing === ed) { ed.ta.focus({ preventScroll: true }); try { ed.ta.setSelectionRange(sel.s, sel.e); } catch { /* gone */ } } };
  v.holdBox = true;   // until the caret is back in the box (a late blur check must not keep and close it)
  try {
    const ok = await confirmDialog(`The text is written as the next version (${v.name.replace(/_v(\d+)\.md$/i, (_, n) => `_v${String(+n + 1).padStart(n.length, '0')}.md`)} or higher if the archive has one) in the script folder, and ${v.name} moves into script/_archive. Everyone editing it, you included, carries on in the new file where they are.`, { title: 'Save as a new version?', ok: 'Save new version' });
    if (!ok || !keepInBox(v)) return;
    // The app writes the live text and archives this file; the same document carries on as the new file ('renamed').
    await attempt(() => api.post(`/api/projects/${v.pid}/script/new-version`, { name: v.name, live: true, clientId: v.doc?.clientID }));
  } finally { back(); v.holdBox = false; }
}

async function versionsDialog() {
  const v = V;
  if (!v?.name) return;
  if (v.editing) commitEditor(v);
  const listEl = h('div.vr-list', h('p.muted', 'Looking for versions…')), view = h('div.vr-view');
  const d = dialog({ title: 'Versions and snapshots', drawer: true },
    h('p.muted.vr-lead', 'Pick one to see what differs from the text as it is now. Snapshots are made by the app in script/_archive/history: before the first change each time the script is opened, and every 10 minutes while it is edited.'),
    listEl, view);
  const r = await attempt(() => api.get(`/api/projects/${v.pid}/script/versions?name=${enc(v.name)}`));
  if (!r) return d.close();
  let picked = null;
  const label = (x) => (x.at ? `Snapshot of ${x.of.replace(/\.md$/i, '')}` : x.name);
  const row = (x) => {
    const el = h('button.vr-row' + (x.current ? '.current' : ''), { type: 'button', onclick: () => pick(x, el) },
      h('span.vr-name', label(x), x.current && h('span.tag', 'this file')),
      h('span.vr-meta', `${x.where === 'archive' ? '_archive · ' : ''}${when(x.at || x.mtimeMs)} · ${kb(x.size)}`));
    return el;
  };
  const pick = async (x, el) => {
    picked = x;
    for (const r2 of listEl.querySelectorAll('.vr-row')) r2.classList.toggle('on', r2 === el);
    mount(view, h('p.muted', 'Comparing…'));
    const got = x.current ? { text: null } : await attempt(() => api.get(`/api/projects/${v.pid}/script/version?rel=${enc(x.rel)}`));
    if (!got || picked !== x) return;
    if (x.current) return mount(view, h('p.muted', 'This is the file being edited; every edit is written to it about a second after it is made.'));
    const ops = lineDiff(got.text, v.ytext?.toString() ?? '');
    const removed = ops.filter((o) => o.t === '-').length, added = ops.filter((o) => o.t === '+').length;
    mount(view,
      h('div.vr-head', h('div.grow', h('b', label(x)), h('div.muted', removed + added ? [h('span.df-minus', `−${removed}`), ' ', h('span.df-plus', `+${added}`), ' lines: − only in it, + only in the text as it is now'] : 'Same text as now.')),
        btn('Restore this', () => restore(x, d), { kind: 'primary small', title: `Put this text into ${v.name} for everyone editing it. What the file holds now is snapshotted first.` })),
      diffEl(ops));
  };
  mount(listEl,
    h('div.vr-group', 'Versions'), r.versions.length ? r.versions.map(row) : h('p.muted.vr-none', 'No other versions.'),
    h('div.vr-group', `Snapshots (${r.snapshots.length})`), r.snapshots.length ? r.snapshots.map(row) : h('p.muted.vr-none', 'None yet: the first is made at the first change.'));
}

async function restore(x, d) {
  const v = V;
  const ok = await confirmDialog(`${v.name} gets the text of ${x.at ? `the snapshot from ${when(x.at)}` : x.name}, for everyone editing it. What it holds now is saved as a snapshot first, so you can come back to it from this list.`, { title: 'Restore this version?', ok: 'Restore' });
  if (!ok) return;
  if (v.editing) commitEditor(v);
  const r = await attempt(() => api.post(`/api/projects/${v.pid}/script/restore`, { name: v.name, rel: x.rel, live: true, clientId: v.doc?.clientID }));
  if (!r) return;
  d.close();
  toast(r.snapshot ? `Restored. The text from before is snapshot ${r.snapshot}` : 'Restored. The text from before was already a snapshot.', 'ok', 6000);
}

/** Changed lines with one line of context; a replaced line shows which words changed. */
function diffEl(ops) {
  const out = h('div.df');
  if (!ops.some((o) => o.t !== '=')) return out;
  const keep = ops.map(() => false);
  ops.forEach((o, i) => { if (o.t !== '=') for (let k = Math.max(0, i - 1); k <= Math.min(ops.length - 1, i + 1); k++) keep[k] = true; });
  let skipped = 0, shown = 0;
  const gap = () => { if (skipped) out.append(h('div.df-gap', `${skipped.toLocaleString()} unchanged line${skipped === 1 ? '' : 's'}`)); skipped = 0; };
  for (let i = 0; i < ops.length; i++) {
    if (!keep[i]) { skipped++; continue; }
    gap();
    if (shown > 800) { out.append(h('div.df-gap', 'More differences follow; the list stops here.')); break; }
    if (ops[i].t === '-') {
      let j = i; while (j < ops.length && ops[j].t === '-') j++;
      let k = j; while (k < ops.length && ops[k].t === '+') k++;
      const dels = ops.slice(i, j), adds = ops.slice(j, k), pairs = Math.min(dels.length, adds.length);
      dels.forEach((o, p) => out.append(lineEl('-', o.a, p < pairs ? adds[p].b : null)));
      adds.forEach((o, p) => out.append(lineEl('+', o.b, p < pairs ? dels[p].a : null)));
      shown += k - i; i = k - 1; continue;
    }
    out.append(lineEl(ops[i].t, ops[i].t === '+' ? ops[i].b : ops[i].a)); shown++;
  }
  gap();
  return out;
}
function lineEl(t, line, other) {
  const el = h('div.df-line.' + (t === '-' ? 'del' : t === '+' ? 'add' : 'same'), h('span.df-sign', t === '-' ? '−' : t === '+' ? '+' : ''));
  const parts = other != null && line.trim() && other.trim() ? wordDiff(t === '-' ? line : other, t === '-' ? other : line) : null;
  if (parts) for (const part of parts) { if (part.t === '=') el.append(part.s); else if (part.t === t) el.append(h(t === '-' ? 'del' : 'ins', part.s)); }
  else el.append(line || ' ');
  return el;
}
