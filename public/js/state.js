// App state, server calls, autosave and live updates.
import { analyzeProject, activeThumbnail } from '/shared/analyze.mjs';
import { estimateFromScript, durationOf } from '/shared/duration.mjs';
import { applyOrder } from '/shared/order.mjs';
import { thumbRatio } from '/shared/format.mjs';
import { debounce, toast } from './ui.js';

export const S = {
  app: null,          // /api/state: projects, channels, settings, mcp...
  project: null,      // the open project (full)
  analysis: null,     // analyzeProject(project)
  step: 'video',
  localVideos: [],    // the channel's other videos found on disk
  prefs: loadPrefs(),
};

// ---------- preferences (per browser) ----------
function loadPrefs() {
  const defaults = { theme: 'dark', preview: { surface: 'home', device: 'desktop', scale: 'fit', highlight: false, safeZones: false, grayscale: false, blur: 0, vision: 'none', guides: 'off' }, seeds: {}, lastProject: null };
  try {
    const saved = JSON.parse(localStorage.getItem('launchpad.prefs') || '{}');
    const theme = (saved.theme || saved.preview?.theme) === 'light' ? 'light' : 'dark';
    return { ...defaults, ...saved, theme, preview: { ...defaults.preview, ...(saved.preview || {}), ...(saved.preview?.v ? {} : { surface: 'home', v: 2 }), highlight: false } };
  } catch { return defaults; }
}
export function savePrefs() { localStorage.setItem('launchpad.prefs', JSON.stringify(S.prefs)); }
export function setTheme(theme) { S.prefs.theme = theme === 'light' ? 'light' : 'dark'; document.documentElement.dataset.theme = S.prefs.theme; savePrefs(); }

// ---------- server ----------
async function request(method, url, body, headers = {}) {
  let res;
  try { res = await fetch(url, { method, headers: body && !(body instanceof Blob) ? { 'content-type': 'application/json', ...headers } : headers, body: body == null ? undefined : body instanceof Blob ? body : JSON.stringify(body) }); }
  catch { throw new Error('The app is not answering. Is its window still running?'); }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) { const err = new Error(data?.error || `Request failed (${res.status})`); err.status = res.status; throw err; }
  return data;
}
export const api = {
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body ?? {}),
  put: (url, body) => request('PUT', url, body),
  del: (url) => request('DELETE', url),
  upload: (url, blob) => request('POST', url, blob, { 'content-type': blob.type || 'application/octet-stream' }),
};
/** Runs an async action and shows its error as a toast instead of throwing. */
export async function attempt(fn, okMessage) {
  try { const out = await fn(); if (okMessage) toast(okMessage); return out; }
  catch (err) { toast(err.message, 'bad'); return undefined; }
}

// ---------- events ----------
const listeners = new Set();
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (what, detail) => { for (const fn of listeners) fn(what, detail); };

export async function refreshApp() { S.app = await api.get('/api/state'); emit('app'); }

export async function openProject(id) {
  await flushSave();
  S.project = await api.get('/api/projects/' + id);
  reanalyze();
  loadPace(id);
  S.prefs.lastProject = id; savePrefs();
  S.localVideos = [];
  emit('project');
  reloadLocalVideos();
  ensurePreviews();
}
/** The channel's other videos on disk (for the Channel page and to fill a thin feed). Call again after the channel changes. */
export async function reloadLocalVideos() {
  const id = S.project?.id; if (!id) return;
  await flushSave();
  const r = await api.get(`/api/projects/${id}/channel-videos`).catch(() => null);
  if (r && S.project?.id === id) { S.localVideos = r.videos; emit('project'); ensureLocalSmall(); }
}
// ---------- the video's length: typed by hand, else estimated from the script (shared/duration.mjs) ----------
// The channel's pace comes from the app once per project; the estimate itself is made here, so it follows the
// script as it changes (the project's copy of the live script).
const paces = {};
let lastEst = { text: null, wpm: 0, est: null };
function estimateNow(p) {
  const text = p?.script?.text || '', rate = paces[p?.id] || {};
  if (text !== lastEst.text || rate.wpm !== lastEst.wpm) lastEst = { text, wpm: rate.wpm, est: estimateFromScript(text, rate) };
  return lastEst.est;
}
function reanalyze() { if (!S.project) return; S.project.durationEst = estimateNow(S.project); S.analysis = analyzeProject(S.project); }
async function loadPace(id) {
  const r = await api.get(`/api/projects/${id}/pace`).catch(() => null);
  if (!r || S.project?.id !== id) return;
  paces[id] = r; reanalyze(); emit('edit', ['durationSec']);
}
/** The length every preview and check uses (typed by hand, else the estimate), in seconds or null. */
export const videoLength = (p = S.project) => durationOf(p);
export function closeProject() { S.project = null; S.analysis = null; emit('project'); }

// ---------- editing with autosave ----------
let pending = {}; let saving = null;
const SAVE_STATE = { text: '' };
export const saveState = SAVE_STATE;
/** Change fields of the open project: updates the screen now, saves half a second later. */
export function patch(fields) {
  Object.assign(S.project, fields); Object.assign(pending, fields);
  reanalyze();
  SAVE_STATE.text = 'Saving…'; scheduleSave();
  emit('edit', Object.keys(fields));
}
async function doSave() {
  if (!S.project || !Object.keys(pending).length) return;
  const body = pending; pending = {}; const id = S.project.id;
  saving = api.put('/api/projects/' + id, body).then((p) => { if (S.project?.id === id) S.project.updatedAt = p.updatedAt; SAVE_STATE.text = 'Saved'; })
    .catch((err) => { pending = { ...body, ...pending }; SAVE_STATE.text = 'Not saved'; toast('Could not save: ' + err.message, 'bad'); })
    .finally(() => { saving = null; emit('saved'); });
  await saving;
}
const scheduleSave = debounce(doSave, 500);
export async function flushSave() { scheduleSave.flush(); if (saving) await saving; }
// Closing the tab mid-edit: send what is still unsaved.
addEventListener('beforeunload', () => {
  if (S.project && Object.keys(pending).length) fetch('/api/projects/' + S.project.id, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(pending) });
});

/** Take a project the server returned after one of its own changes (accepting a suggestion, adding a thumbnail...). */
export function adopt(serverProject) {
  if (!serverProject || serverProject.id !== S.project?.id) return;
  S.project = { ...serverProject, ...pending };
  reanalyze();
  emit('project');
  ensurePreviews();
}
/** Server-side action on the open project; flushes pending edits first so nothing typed is lost. */
export async function act(fn, okMessage) {
  await flushSave();
  const result = await attempt(fn, okMessage);
  if (result?.id) adopt(result); else if (result?.project?.id) adopt(result.project);
  return result;
}

// ---------- restore state across a reload (a restart, new code): each view says what to keep, and takes it back once it is drawn ----------
const placeSavers = new Map(); let placesBack = {};
/** A view keeps its place (playhead, zoom, scroll, open panels) across a reload: `save()` returns a plain object. Returns the undo. */
export function keepPlace(name, save) { placeSavers.set(name, save); return () => { if (placeSavers.get(name) === save) placeSavers.delete(name); }; }
export function savePlaces() { const out = {}; for (const [k, f] of placeSavers) { try { const v = f(); if (v) out[k] = v; } catch (err) { console.error(err); } } return out; }
export function placesAfterReload(p) { placesBack = p && typeof p === 'object' ? p : {}; }
/** What a view kept before the reload (once), or null. */
export function takePlace(name) { const v = placesBack[name] ?? null; delete placesBack[name]; return v; }

// ---------- live updates from the server (MCP edits, other tabs) ----------
const refreshAppSoon = debounce(() => refreshApp().catch(() => {}), 300);
/** Other modules' handlers for app events on the same stream (appmenu.js: restart checks). */
export const liveHandlers = {};
export function connectLive() {
  const es = new EventSource('/api/events');
  for (const name of ['hello', 'app-restart-check', 'app-restarting']) es.addEventListener(name, (e) => { try { liveHandlers[name]?.(JSON.parse(e.data)); } catch (err) { console.error(err); } });
  es.addEventListener('project', async (e) => {
    refreshAppSoon();
    const { id } = JSON.parse(e.data);
    if (!S.project || id !== S.project.id) return;
    if (saving) await saving;
    const remote = await api.get('/api/projects/' + id).catch(() => null);
    if (remote && remote.updatedAt !== S.project.updatedAt) adopt(remote);
  });
  for (const name of ['channels', 'settings', 'activity']) es.addEventListener(name, refreshAppSoon);
  es.onerror = () => { SAVE_STATE.text = 'Reconnecting…'; emit('saved'); };
  es.onopen = () => { if (SAVE_STATE.text === 'Reconnecting…') { SAVE_STATE.text = ''; emit('saved'); refreshAppSoon(); } };
}

// ---------- derived data ----------
export const channelOf = (p = S.project) => S.app?.channels.find((c) => c.id === p?.channelId) || null;
export const thumbUrl = (p, t) => (t ? `/media/projects/${p.id}/${t.file}` : null);
export const NO_THUMB = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#2b2f3a"/><text x="160" y="96" font-family="Arial" font-size="15" fill="#8b93a5" text-anchor="middle">Add a thumbnail</text></svg>');

/** The draft as a card for the preview renderer. */
export function draftVideo({ thumbId, title } = {}) {
  const p = S.project; const ch = channelOf(p);
  const t = (thumbId && p.thumbnails.find((x) => x.id === thumbId)) || activeThumbnail(p);
  return { id: 'draft', isDraft: true, coverRatio:thumbRatio(t,p.videoFormat), title: (title ?? p.title) || 'Your title goes here', thumbUrl: thumbUrl(p, t) || NO_THUMB,
    channelName: ch?.name || '', channelAvatarUrl: ch?.avatarUrl || null, durationSec: durationOf(p), views: 'No views', age: 'Just now', stats: 'No views · Just now',
    description: (p.description || '').split(/\n\s*\n/)[0].slice(0, 200) };
}
/** Compare covers with selected local projects. The selection is local to this window's preferences. */
export function localCards() {
  const projects = S.app.projects.filter(p => p.id !== S.project.id).map(p => ({
    id: p.id, title: p.title || p.name, thumbUrl: p.thumb || NO_THUMB,
    channelName: channelOf(p)?.name || '', channelAvatarUrl: channelOf(p)?.avatarUrl,
    coverRatio: thumbRatio(p.thumbSize,p.videoFormat), durationSec: p.durationSec,
  }));
  const ids = new Set([S.project.id, ...projects.map(p => p.id)]);
  return [...projects, ...S.localVideos.filter(v => !ids.has(v.id) && !ids.has(v.projectId))];
}
export function comparisonVideos() {
  if (S.prefs.preview.surface === 'channel') return { found: false, videos: localCards().filter(v => v.channelName === (channelOf()?.name || '')) };   // a channel page holds its own videos only
  const selection = S.prefs.comparisons?.[S.project.id];
  const results = (S.project.competitors?.videos || []).map(v => ({ ...v, link: 'https://www.youtube.com/watch?v=' + v.id, thumbUrl: '/media/youtube/' + v.id, channelAvatarUrl: v.avatar ? '/media/youtube-avatar?url=' + encodeURIComponent(v.avatar) : null, stats: [v.views, v.age].filter(Boolean).join(' · ') }));
  // Search results are shown alone, like the page they come from; without a search, the other local projects.
  return { found: results.length > 0, videos: results.length ? results : localCards().filter(v => !selection || selection.includes(v.id)) };
}
function mulberry(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/**
 * Same order every time for a given seed, so thumbnail A and B are judged in an identical feed. An order made by
 * dragging the videos (per project and per page: Home, Search, Suggested) wins until Shuffle.
 */
export function orderedVideos(videos, surface) {
  const seed = S.prefs.seeds[S.project.id];
  let out = [...videos];
  if (seed) { const rand = mulberry(seed); for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; } }
  return applyOrder(out, surface && S.prefs.orders?.[S.project.id]?.[surface]);   // videos new since then go after, in the seeded order

}
/** Saves the order of the videos on one page, as made by dragging. */
export function saveOrder(surface, ids) { const all = (S.prefs.orders ||= {}); (all[S.project.id] ||= {})[surface] = ids.map(String); savePrefs(); }
/** Shuffle: a new random order for the videos around the draft; orders made by dragging are dropped (the bar then moves the draft too). */
export function reshuffle() { S.prefs.seeds[S.project.id] = Math.floor(Math.random() * 1e9) + 1; if (S.prefs.orders) delete S.prefs.orders[S.project.id]; savePrefs(); }
export const channelCard = () => channelOf();

/** Puts the real YouTube results for `q` around the draft; without `q`, takes them away. An order made by dragging belonged to the old videos. */
export async function searchYouTube(q) {
  const url = `/api/projects/${S.project.id}/youtube-search`;
  return act(async () => {
    const p = await (q ? api.post(url, { q }) : api.del(url));
    if (S.prefs.orders) delete S.prefs.orders[p.id];
    if (q && S.prefs.preview.surface === 'channel') S.prefs.preview.surface = 'home';   // a channel page shows no results; every other page keeps its place
    savePrefs();
    return p;
  });
}

// ---------- thumbnails ----------
export async function addThumbnailFiles(files) {
  for (const file of [...files].filter((f) => f.type.startsWith('image/')).slice(0, 9)) {
    await act(() => api.upload(`/api/projects/${S.project.id}/thumbnails?name=${encodeURIComponent(file.name)}`, file));
  }
}
/** Small JPEG copies so an LLM can look at a thumbnail through MCP without receiving a multi-megabyte PNG. */
const previewed = new Set();
async function ensurePreviews() {
  const p = S.project; if (!p) return;
  for (const t of p.thumbnails) {
    if (t.preview || previewed.has(t.id)) continue;
    previewed.add(t.id);
    try { await api.upload(`/api/projects/${p.id}/thumbnails/${t.id}/preview`, await shrink(thumbUrl(p, t), 640)); } catch { /* preview is optional */ }
  }
}
async function shrink(url, maxWidth) {
  const img = new Image(); img.src = url; await img.decode();
  const w = Math.min(maxWidth, img.naturalWidth), hgt = Math.round((w / img.naturalWidth) * img.naturalHeight);
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: hgt });
  canvas.getContext('2d').drawImage(img, 0, 0, w, hgt);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.84));
}
/** Thumbnails can be multi-megabyte PNGs: keep a small copy of each so their feed loads at once next time. */
const shrunk = new Set();
async function ensureLocalSmall() {
  for (const v of S.localVideos) {
    if (v.small || !v.thumbPath || shrunk.has(v.thumbPath)) continue;
    shrunk.add(v.thumbPath);
    try { await api.upload('/api/local-image/small?path=' + encodeURIComponent(v.thumbPath), await shrink(v.thumbUrl, 854)); } catch { /* optional */ }
  }
}
