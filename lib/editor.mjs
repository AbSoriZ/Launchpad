import { workerEnv } from './credentials.mjs';
import {confined,contains,sidecar} from './paths.mjs';
import { videoFormats, formatSelection, videoFormat as preset } from '../shared/format.mjs';
// Timelines are either attached to a project folder or stored in app data.
// The UI and integrations share one set of commands and undo history.
// Changes apply to the current file on disk to preserve concurrent edits.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as store from './store.mjs';
import * as ws from './workspace.mjs';
import * as project from './project.mjs';
import * as mpool from './media.mjs';
import * as voicefx from './voicefx.mjs';

const { httpError } = store;
const EDITS = path.join(store.DATA, 'edits');
const INDEX = path.join(EDITS, 'index.json');
const fwd = (p) => String(p).replace(/\\/g, '/');
const norm = (p) => fwd(path.resolve(String(p)));
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const q4 = (x) => Math.round(Number(x) * 1e4) / 1e4;
const clone = (x) => (x == null ? null : JSON.parse(JSON.stringify(x)));
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv)$/i;
const mapped = file => contains(store.DATA, file, true) ? file : mpool.mediaPath(file);
const media = file => file && (contains(store.DATA, file, true) ? file : mpool.place(file));
const inside = contains;

/** The canvas player's core (index.html + player/): the bundled player or LAUNCHPAD_PLAYER. Null when there is none. */
export function coreDir() {
  const cands = [process.env.LAUNCHPAD_PLAYER, path.join(store.ROOT,'canvas-player')].filter(Boolean);
  return cands.find((d) => isFile(path.join(d, 'index.html'))) || null;
}
/** The canvas player's hdr-view.cjs (tools/): an HDR source is shown through hdr.cjs's own tone-map (a cached SDR proxy), as the export shows it. Null when missing. */
let hv;
function hdrView() {
  if (hv !== undefined) return hv;
  const f = coreDir() && path.join(coreDir(), 'tools', 'hdr-view.cjs');
  try { hv = f && isFile(f) ? requireCjs(f) : null; } catch (err) { console.error('[launchpad editor] hdr-view', err.message); hv = null; }
  return hv;
}
const viewable = async (f) => (hdrView() ? hdrView().viewable(f) : f);
const quickView = async (f) => (hdrView()?.quick ? hdrView().quick(f) : { file: await viewable(f), ready: true });   // no wait: the raw HDR file until its proxy is made
/** Whether a footage file's page copy is final (an HDR source: its tone-mapped proxy is made). The source monitor swaps to it when it is. */
// The source conversion precedes the editable grade. Derive it for each clip
// from the same probe as preview and export, including splits and relinks.
export async function sourceEffects(id) {
  const E = get(id), hv = hdrView();
  if (!hv) return {effects:[],sources:0};
  const clips = clipsOf(planDoc(E).data, gfxDoc(E).data).filter(c => c.src);
  const files = new Map();
  for (const c of clips) {
    try {
      const file = allowedFile(E, srcFile(E, String(c.src)));
      if (!files.has(file)) files.set(file, []);
      files.get(file).push(c);
    } catch { /* offline media */ }
  }
  const queue = [...files], effects = [];
  async function scan() {
    while (queue.length) {
      const [file, uses] = queue.shift();
      const {effect} = await hv.colour(file);
      if (effect) for (const clip of uses) effects.push({id:clip.id, src:clip.src, effect});
    }
  }
  await Promise.all(Array.from({length: Math.min(3, queue.length)}, scan));
  return {effects, sources: files.size};
}
export async function viewState(id, file) { const E = get(id), f = allowedFile(E, path.isAbsolute(String(file)) ? file : srcFile(E, String(file))); return { ready: (await quickView(f)).ready }; }   // what a page gets for a footage file: an HDR one -> its BT.709 proxy
/**
 * The shared timeline model (canvas-player core, player/timeline-model.js): the ONE
 * reader of a video's clips for the player, this editor and the export. The editor's clips and sound clips come from it; it reloads when the file changes.
 */
const requireCjs = createRequire(import.meta.url), HERE = path.dirname(fileURLToPath(import.meta.url));
let tm = null;   // { file, sig, at, mod }
export function model() {
  if (tm && Date.now() - tm.at < 2000) return tm.mod;
  const file = [process.env.LAUNCHPAD_TIMELINE_MODEL, coreDir() && path.join(coreDir(), 'player', 'timeline-model.js'),
    path.join(store.ROOT, 'canvas-player', 'player', 'timeline-model.js')].filter(Boolean).find(isFile);
  if (!file) throw httpError(503, 'The bundled timeline model is missing. Check the Launchpad installation.');
  let st; try { st = fs.statSync(file); } catch { st = { mtimeMs: 0, size: 0 }; }
  const sig = file + '|' + st.mtimeMs + '|' + st.size;
  if (!tm || tm.sig !== sig) { const k = requireCjs.resolve(file); delete requireCjs.cache[k]; tm = { file, sig, mod: requireCjs(k) }; }
  tm.at = Date.now(); return tm.mod;
}
/** Thumbnails and waveform peaks belong to this installation. */
export function cacheDir() {
  const dir = process.env.LAUNCHPAD_EDITOR_CACHE || confined(store.DATA, path.join(store.DATA,'cache','editor'));
  fs.mkdirSync(dir, { recursive: true }); return dir;
}

// ---------- which edits exist ----------
const readIndex = () => store.readJson(INDEX, {}) || {};
const videoId = (dir) => 'v_' + sha(norm(dir).toLowerCase()).slice(0, 12);
function remember(id, entry) { const idx = readIndex(); if (JSON.stringify(idx[id]) !== JSON.stringify({ ...idx[id], ...entry })) { idx[id] = { ...idx[id], ...entry }; store.writeJson(INDEX, idx); } }

/** The edit of a workspace video folder (made known on first use). */
export function openVideo(videoDir) {
  const dir = norm(videoDir);
  if (!ws.insideWorkspace(dir) || !isDir(dir)) throw httpError(400, 'That folder is not a video folder inside the workspace.');
  const id = videoId(dir); remember(id, { videoDir: dir }); return id;
}
/** A new edit with no video: its plan lives in the app's data folder. */
export function createEdit({ name = 'Untitled edit', id = null, videoFormat, platforms } = {}) {
  const f=preset(videoFormat);
  id = id || store.newId('e');
  const dir = path.join(EDITS, id);
  if (!isFile(path.join(dir, 'edit.json'))) store.writeJson(path.join(dir, 'edit.json'), { name: String(name).slice(0, 120) || 'Untitled edit', createdAt: new Date().toISOString(), ...formatSelection({videoFormat,platforms}), width:f.width, height:f.height });
  return id;
}
/** The edit of a Launchpad project: its video folder's, or one of its own when the project has no folder. */
export function forProject(project) {
  if(project.timelineId && /^[ve]_[\w-]+$/.test(project.timelineId)) return resolve(project.timelineId);
  if (project.source?.videoDir) {
    const dir = project.source.videoDir;
    if (!isDir(dir)) throw httpError(404, 'Project folder unavailable. Reconnect the drive and reopen this project.');
    if (!ws.insideWorkspace(dir)) throw httpError(403, 'Reapprove this project folder in Settings → Workspace to open its timeline.');
    return openVideo(dir);
  }
  return createEdit({ name: project.name, ...formatSelection(project), id: 'e_' + project.id });
}
/** An edit id, a project id or a video folder -> the edit id. */
export function resolve(ref) {
  ref = String(ref || '').trim();
  if (!ref) throw httpError(400, 'Say which edit: an edit id from edit_list, a project id, or a video folder.');
  if (/^[ve]_[\w-]{1,60}$/.test(ref) && (readIndex()[ref] || isFile(path.join(EDITS, ref, 'edit.json')))) return ref;
  if (/^p_[\w-]+$/.test(ref)) return forProject(store.getProject(ref));
  if (/[\\/]/.test(ref)) return openVideo(ref);
  throw httpError(404, `No edit "${ref}". edit_list shows them.`);
}
export function listEdits() {
  const out = [], idx = readIndex();
  for (const [id, e] of Object.entries(idx)) if (e.videoDir && ws.insideWorkspace(e.videoDir) && isDir(e.videoDir)) out.push({ id, kind: 'video', branch: !!e.branch, name: e.branch || path.basename(e.videoDir), videoDir: e.videoDir });
  let own = []; try { own = fs.readdirSync(EDITS, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.startsWith('e_')).map((d) => d.name); } catch { /* none yet */ }
  for (const id of own) { const j = store.readJson(path.join(EDITS, id, 'edit.json')); if (j) out.push({ id, kind: 'own', name: j.name, ...formatSelection(j), createdAt: j.createdAt }); }
  return out.map(e => {
    const file = notesFileOf(e);
    const notes = file && store.readJson(file)?.notes;
    return { ...e, openNotes: Array.isArray(notes) ? notes.filter(n => n.status !== 'done').length : 0 };
  });
}
function notesFileOf(e) {
  // Read the same working copy as the timeline, including Save As branches.
  try { return get(e.id, { notesOnly: true }).notesFile; } catch { return null; }
}
export function deleteEdit(id) {
  if (!/^e_[\w-]+$/.test(id)) throw httpError(400, 'Only an edit with no video can be deleted here.');
  fs.rmSync(path.join(EDITS, id), { recursive: true, force: true });
}

// ---------- one edit: its files and config ----------
import loadConfig from './player-config.cjs';
function wavInfo(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size, head = Buffer.alloc(12); fs.readSync(fd, head, 0, 12, 0);
    if (head.toString('latin1', 0, 4) !== 'RIFF' && head.toString('latin1', 0, 4) !== 'RF64') return null;
    let pos = 12, fmt = null; const b = Buffer.alloc(40);
    for (let guard = 0; guard < 64 && pos + 8 <= size; guard++) {
      fs.readSync(fd, b, 0, 40, pos); const id = b.toString('latin1', 0, 4); let len = b.readUInt32LE(4);
      if (id === 'fmt ') fmt = { format: b.readUInt16LE(8) === 0xfffe && len >= 26 ? b.readUInt16LE(32) : b.readUInt16LE(8), channels: b.readUInt16LE(10), rate: b.readUInt32LE(12), bits: b.readUInt16LE(22) };   // WAVE_FORMAT_EXTENSIBLE: its sub-format (float sound clips)
      else if (id === 'data' && fmt) { if (len === 0xffffffff || pos + 8 + len > size) len = size - pos - 8; const frame = fmt.channels * fmt.bits / 8; return { ...fmt, dataStart: pos + 8, dataLen: len, frame, duration: len / frame / fmt.rate }; }
      pos += 8 + len + (len & 1);
    }
  } catch { /* unreadable */ } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* closed */ } }
  return null;
}
/** Any sound file as a 24-bit PCM WAV at `rate`, made by ffmpeg (null rate: the file's own). Every page can read that; a browser may refuse any other format. */
function toWav(file, out, rate) {
  fs.mkdirSync(path.dirname(out), { recursive: true }); const part = out + '.' + process.pid + '.part';
  const r = spawnSync(FFMPEG, ['-hide_banner', '-v', 'error', '-nostdin', '-y', '-i', file, '-vn', '-map', '0:a:0', ...(rate ? ['-ar', String(rate)] : []), '-c:a', 'pcm_s24le', '-f', 'wav', part], { env: workerEnv(), encoding: 'utf8', timeout: 300000, windowsHide: true });
  if (r.status === 0 && isFile(part)) { fs.renameSync(part, out); return out; }
  try { fs.rmSync(part, { force: true }); } catch { /* none */ }
  if (r.error?.code === 'ENOENT') throw httpError(500, 'ffmpeg is not available.');
  throw httpError(400, /matches no streams|does not contain any stream/i.test(r.stderr || '') ? `${path.basename(file)} has no sound in it.` : `${path.basename(file)} is not a sound file ffmpeg can read: ` + String(r.stderr || r.error?.message || '').trim().split(/\r?\n/).pop());
}
/** The WAV twin of a sound the page could not decode (livemix.js asks with ?pcm=1): made once, in Launchpad's own cache. */
function pcmTwin(file) {
  const st = fs.statSync(file), out = path.join(cacheDir(), 'pcm', sha(`${file}|${st.size}|${st.mtimeMs}`) + '.wav');
  return isFile(out) ? out : toWav(file, out, null);
}
/** A sound file's {rate, channels, frames}: a PCM / float WAV (wavInfo) or a FLAC (its STREAMINFO block); null when neither. */
export function audioFileInfo(file) {
  if (/\.wav$/i.test(file)) { const w = wavInfo(file); return w && w.frame > 0 && ((w.format === 1 && [16, 24, 32].includes(w.bits)) || (w.format === 3 && [32, 64].includes(w.bits))) ? { rate: w.rate, channels: w.channels, frames: Math.round(w.dataLen / w.frame) } : null; }
  let fd = null;
  try { fd = fs.openSync(file, 'r'); const b = Buffer.alloc(42); fs.readSync(fd, b, 0, 42, 0); if (b.toString('latin1', 0, 4) !== 'fLaC' || (b[4] & 0x7f) !== 0) return null;
    const s = b.subarray(8 + 10), rate = (s[0] << 12) | (s[1] << 4) | (s[2] >> 4), channels = ((s[2] >> 1) & 7) + 1, frames = (s[3] & 0x0f) * 2 ** 32 + s.readUInt32BE(4);
    return rate > 0 && frames > 0 ? { rate, channels, frames } : null;
  } catch { return null; } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* closed */ } }
}
/** A footage cut's blur boxes (footage.js): [{keys: [{t, x, y, w, h}, ...], strength?}]; throws a 400 that says what is wrong. */
function checkBlur(v) {
  const bad = (m) => { throw httpError(400, 'set: blur ' + m + ' ' + COMMANDS.set); };
  if (!Array.isArray(v)) bad('must be a list of boxes.');
  v.forEach((b, i) => { if (!b || typeof b !== 'object' || !Array.isArray(b.keys) || !b.keys.length) bad(`box ${i}: keys [{t, x, y, w, h}, ...] is required.`);
    for (const k of b.keys) if (!k || ['t', 'x', 'y', 'w', 'h'].some((p) => !Number.isFinite(Number(k[p])))) bad(`box ${i}: every key needs numbers t, x, y, w, h.`);
    if (b.strength != null && !Number.isFinite(Number(b.strength))) bad(`box ${i}: strength must be a number.`); });
}
const cache = new Map();   // id -> { at, edit }
export function mediaChanged(id) { cache.delete(id); changedNow(id); }
//   // edits whose project.json was brought up to date this run (once, never on a refresh)
/** Everything about one edit that the routes need: folders, files, config, narration, stems. Cached for two seconds. */
export function get(id, { notesOnly = false } = {}) {
  if(!/^[ev]_[\w-]+$/.test(id))throw httpError(400,'Invalid edit id.');
  const hit = cache.get(id); if (hit && hit.edit.kind==='own' && contains(store.DATA,hit.edit.root) && hit.edit.dirty === isDir(recovery(id)) && Date.now() - hit.at < 2000) return hit.edit;
  const idx = readIndex()[id] || {};
  let E;
  if (id.startsWith('v_')) {
    if (!idx.videoDir || !isDir(idx.videoDir)) throw httpError(404, 'That video folder is gone.');
    if(!ws.insideWorkspace(idx.videoDir)) throw httpError(403,'Reapprove the project folder in Settings.');
    const root = path.resolve(idx.videoDir), app = path.join(root, 'animation'), cfgFile = path.join(app, 'player.config.js');
    confined(root,cfgFile);
    confined(root,path.join(root,'edit'));
    let cfg = null, hasPlayer = false;
    if (isFile(cfgFile)) { try { cfg = loadConfig(cfgFile); hasPlayer = true; } catch (err) { throw httpError(500, `The video's player.config.js cannot be read: ${err.message}`); } }
    if (!cfg) {   // no player copy yet: Launchpad hosts one with a default config; the plan still goes beside where a copy would put it
      const dir = mapped(path.join(root, 'final-media'));
      const wavs = isDir(dir) ? fs.readdirSync(dir).filter((f) => /\.wav$/i.test(f) && !sidecar(f)).map((f) => ({ f, s: (/master/i.test(f) ? 2 : 0) + (/narration/i.test(f) ? 1 : 0), m: mtime(path.join(dir, f)) })).sort((a, b) => b.s - a.s || b.m - a.m) : [];
      cfg = { title: path.basename(root), width: 1920, height: 1080, fps: 30, narration: wavs.length ? '../final-media/' + wavs[0].f : '', plan: 'plan.json', project: null, footage: { pool: 4, preloadSeconds: 12 } };
    }
    E = { id, kind: 'video', name: cfg.title || path.basename(root), root, app, cfg, hasPlayer, state: path.join(EDITS, id) };
  } else {
    const dir = path.join(EDITS, id), j = store.readJson(path.join(dir, 'edit.json'));
    if (!j) throw httpError(404, 'No such edit.');
    E = { id, kind: 'own', name: j.name, ...formatSelection(j), root: dir, app: dir, hasPlayer: false, state: dir,
      cfg: { title: j.name, width: j.width || 1920, height: j.height || 1080, fps: j.fps || 30,
        narration: j.transfer?.narration || '', graphicsPlan: j.transfer?.graphicsPlan || null,
        audioTimeline: j.transfer?.audioTimeline === true, plan: 'plan.json', project: null, footage: { pool: 4, preloadSeconds: 12 } } };
  }
  const cfg = E.cfg;
  if(E.kind==='own')confined(store.DATA,E.root);
  E.planFile = confined(E.root,path.resolve(E.app,cfg.plan||'plan.json'));
  E.notesFile = path.join(path.dirname(E.planFile), 'edit-notes.json');
  // Listing projects must never create a project manifest or load media.
  if (notesOnly) {
    const dir = isDir(recovery(id)) ? confined(store.DATA, recovery(id))
      : idx.branch ? confined(E.root, path.join(E.root, 'edit', idx.branch + '.lpproj')) : null;
    const file = dir ? path.join(dir, 'parts', path.relative(E.root, E.notesFile)) : E.notesFile;
    return { notesFile: confined(dir || E.root, file) };
  }
  E.narrationFile = cfg.narration ? media(path.resolve(E.app, cfg.narration)) : null;
  if (E.narrationFile && !isFile(E.narrationFile)) E.narrationFile = null;
  // the motion-graphics plan: named by the config, else the newest storyboard/edit/*motion-graphics-plan*.json
  E.gfxFile = cfg.graphicsPlan ? path.resolve(E.app, cfg.graphicsPlan) : null;
  if (!E.gfxFile && E.kind === 'video') { const d = path.join(E.root, 'storyboard', 'edit'); try { const f = fs.readdirSync(d).filter((n) => /motion-graphics-plan.*\.json$/i.test(n)).sort().pop(); if (f) E.gfxFile = path.join(d, f); } catch { /* none */ } }
  // A project's config may name a catalog or media directory, but cannot
  // grant itself access to arbitrary files on this computer.
  const external = E.kind === 'video' ? mpool.remaps().map(r => path.resolve(r.to)).filter(isDir) : [];
  const projectMedia = E.kind === 'video' ? mapped(E.root) : E.root;
  const granted = [E.root, projectMedia, ...external, ...(E.kind === 'video' ? ws.roots() : [])];
  const configured = values => [].concat(values || []).filter(v => typeof v === 'string' && v)
    .map(v => path.resolve(E.app, mpool.place(v)))
    .filter(f => granted.some(root => contains(root, f, true)));
  E.catalogs = [...new Set([...configured(cfg.footage?.catalog), ...(idx.catalogs || []).map(c => path.resolve(mpool.place(c)))])];
  E.roots = [E.root, projectMedia, ...configured(cfg.footage?.roots), ...external, ...(E.kind === 'video' ? ws.roots() : []), ...E.catalogs.map(c => path.dirname(c))];   // a workspace folder the creator approved gives access to the media in it
  for(const f of [E.notesFile,E.gfxFile])if(f)confined(E.root,f);
  if(E.narrationFile&&!E.roots.some(r=>contains(r,E.narrationFile)))throw httpError(403,'Narration outside media folders.');
  E.stems = findStems(E);
  E.audioFile = confined(E.root,audioFile(E));
  E.aovFile = confined(E.root,aovFile(E));
  E.overridesFile = confined(E.root,overridesFile(E));
  if (E.kind === 'video') {   // the project folder (<video>/edit/<name>.lpproj) holds the history and the track state: they travel with the video folder
    E.state = E.projectDir = idx.branch ? confined(E.root,path.join(E.root,'edit',idx.branch+'.lpproj')) : project.ensure(E,confined(store.DATA,path.join(EDITS,id)));
  }
  E.original={...E};
  if(idx.branch){
    E.name=idx.branch; redirect(E,E.state);
    const saved=store.readJson(path.join(E.state,'project.json'));
    if(!saved) throw httpError(404,'This project copy is missing.');
    const seq=saved.sequence;
    if(seq?.width>0 && seq?.height>0) E.cfg={...E.cfg,width:seq.width,height:seq.height,fps:seq.fps||E.cfg.fps};
    if(saved.videoFormat) Object.assign(E,formatSelection(saved));
  }
  if(!E.videoFormat) E.videoFormat=videoFormats.find(f=>Math.abs(E.cfg.width/E.cfg.height-f.width/f.height)<0.001)?.id;
  E.saved={...E};
  E.dirty=isDir(recovery(id));
  if(E.dirty) redirect(E,recovery(id));
  if(E.dirty)confined(store.DATA,E.state);
  else confined(E.root,E.state,true);
  cache.set(id, { at: Date.now(), edit: E });
  return E;
}
// Recovery is independent of Save. The draft is updated by commands, and
// the server checkpoints changed drafts even after the editor tab closes.
export const recoveryDefaults = {snapshotMinutes:5, snapshotCount:10};
export function recoverySettings(settings=store.getSettings()) {
  const out={...recoveryDefaults};
  for(const [key,max] of [['snapshotMinutes',60],['snapshotCount',50]]) {
    const value=settings[key];
    if(Number.isInteger(value) && value>=1 && value<=max) out[key]=value;
  }
  return out;
}
const recoveryBase=path.join(store.DATA,'recovery');
function markPending(E) {
  const file=path.join(E.state,'snapshot.pending');
  try { if(!isFile(file)) writeAtomic(file,String(Date.now())); }
  catch(err) { console.warn('Could not schedule recovery snapshot:',err.message); }
}
export function checkpointDrafts(now=Date.now()) {
  if(!contains(store.DATA,recoveryBase) || !isDir(recoveryBase)) return;
  const {snapshotMinutes,snapshotCount}=recoverySettings();
  for(const id of fs.readdirSync(recoveryBase)) {
    if(!/^[ve]_[\w-]{1,60}$/.test(id)) continue;
    const draft=path.join(recoveryBase,id), pending=path.join(draft,'snapshot.pending');
    if (!contains(store.DATA,draft) || !contains(draft,pending) || fs.lstatSync(draft).isSymbolicLink()) continue;
    if(!isFile(pending) || now-mtime(pending)<snapshotMinutes*60000) continue;
    const archive=path.join(recoveryBase,'snapshots',id);
    const temp=path.join(archive,'.pending');
    try {
      confined(store.DATA,archive);
      confined(archive,temp);
      fs.mkdirSync(archive,{recursive:true});
      if(fs.lstatSync(archive).isSymbolicLink() || fs.lstatSync(draft).isSymbolicLink()) continue;
      if(isDir(temp)) fs.rmSync(temp,{recursive:true,force:true});
      fs.cpSync(draft,temp,{recursive:true,filter:f=>f!==pending && !fs.lstatSync(f).isSymbolicLink()});
      fs.renameSync(temp,path.join(archive,String(now)));
      fs.unlinkSync(pending);
      const all=fs.readdirSync(archive).filter(n=>/^\d{13}$/.test(n)).sort();
      for(const name of all.slice(0,-snapshotCount)) fs.rmSync(path.join(archive,name),{recursive:true,force:true});
    } catch(err) { console.warn('Could not rotate recovery snapshots:',err.message); }
  }
}


const recovery = id => confined(store.DATA,path.join(recoveryBase,id));
const parts = ['planFile','notesFile','gfxFile','audioFile','aovFile','overridesFile'];
function redirect(E,dir) {
  E.state=dir;
  if(E.kind==='video') E.projectDir=dir;
  E.partsRoot=confined(dir,path.join(dir,'parts'));
  for(const k of parts) if(E.original[k]){
    if(!inside(E.root,E.original[k])) throw httpError(409,'Project file outside the video folder.');
    E[k]=confined(E.partsRoot,path.join(E.partsRoot,path.relative(E.root,E.original[k])));
  }
}
function copyEdit(from,to) {
  function copy(a,b) {
    if(a===b || !fs.existsSync(a)) return;
    if (!(contains(from.root,a) || contains(from.state,a)) || !(contains(to.root,b) || contains(to.state,b)) ||
        fs.lstatSync(a).isSymbolicLink() || fs.lstatSync(b,{throwIfNoEntry:false})?.isSymbolicLink())
      throw httpError(403,'Save requires project files without linked folders or files.');
    if(isDir(a)) {
      for(const n of fs.readdirSync(a)) copy(path.join(a,n),path.join(b,n));
    } else if(!isFile(b) || !fs.readFileSync(a).equals(fs.readFileSync(b))) writeAtomic(b,fs.readFileSync(a));
  }
  for(const k of parts) if(from[k]) copy(from[k],to[k]);
  for(const n of ['steps','blobs','state.json','media.json','undo.json']) copy(path.join(from.state,n),path.join(to.state,n));
  copy(timelineFile(from),timelineFile(to));
  const cues=planDoc(from).data.cues;
  if(typeof cues==='string' && cues){
    const a=path.resolve(path.dirname(from.planFile),cues), b=path.resolve(path.dirname(to.planFile),cues);
    if(inside(from.partsRoot||from.root,a) && inside(to.partsRoot||to.root,b) && isFile(a)){
      copy(a,b);
      const orig=store.readJson(a)?.editor_original;
      if(orig && path.basename(orig)===orig) copy(path.join(path.dirname(a),orig),path.join(path.dirname(b),orig));
    }
  }
  const dir=e=>path.join(e.partsRoot||e.root,path.relative(e.root,e.app),'audio','sfx','cues');
  if(isDir(dir(from))) for(const n of fs.readdirSync(dir(from))) if(/\.json$/i.test(n)) copy(path.join(dir(from),n),path.join(dir(to),n));
}
function stamp(E){ return JSON.stringify(parts.map(k=>E[k] ? [E[k],mtime(E[k])] : null)); }
function working(id) {
  const E=get(id);
  if(E.dirty) return E;
  const dir=recovery(id), tmp=dir+'.'+crypto.randomUUID(), draft={...E};
  fs.mkdirSync(tmp,{recursive:true});
  redirect(draft,tmp);
  writeAtomic(path.join(tmp,'base.json'),stamp(E));
  copyEdit(E,draft);
  fs.renameSync(tmp,dir);
  cache.delete(id);
  return get(id);
}
/** Whether someone else changed the project files under this draft. A file that already holds what the draft holds is Launchpad's own save (one that stopped half way), never an outside change. */
function changedOutside(E,dest) {
  const base=JSON.parse(fs.readFileSync(path.join(E.state,'base.json'),'utf8')), now=JSON.parse(stamp(dest));
  return parts.some((k,i)=>{
    if(JSON.stringify(base[i])===JSON.stringify(now[i])) return false;
    return !(E[k] && dest[k] && isFile(E[k]) && isFile(dest[k]) && fs.readFileSync(E[k]).equals(fs.readFileSync(dest[k])));
  });
}
/** Moves a saved draft aside as <id>.previous. The older one goes only after the move worked. False: Windows refuses it while a file in the draft is open. */
function retireDraft(id) {
  const draft=recovery(id), previous=draft+'.previous', next=draft+'.previous.new';
  if(isDir(next)) fs.rmSync(next,{recursive:true,force:true});
  try { fs.renameSync(draft,next); }
  catch(err) { if(['EPERM','EBUSY','EACCES'].includes(err.code)) return false; throw err; }
  try { fs.rmSync(previous,{recursive:true,force:true}); fs.renameSync(next,previous); }
  catch(err) { console.warn('Could not keep the previous draft:',err.message); }
  return true;
}
const draftState = id => JSON.stringify(['undo.json','state.json','media.json','steps','parts/animation/plan.json','parts/animation/audio-overrides.json'].map(n=>mtime(path.join(recovery(id),n))));
/** Save for the app and the agents: waits (without blocking the reads that hold the draft open) and finishes the move. */
export async function saveEditWhenFree(id,name=null,selection={},{tries=25,wait=200}={}) {
  try { return saveEdit(id,name,selection); }
  catch(err) {
    if(!err.draftBusy) throw err;
    for(let i=0;i<tries;i++) {
      await new Promise(r=>setTimeout(r,wait));
      if(!isDir(recovery(id))) return err.saved;
      if(draftState(id)!==err.draftState) return err.saved;   // edited again meanwhile: that is a new unsaved change, it stays
      if(retireDraft(id)) { cache.delete(id); changedNow(id); return err.saved; }
    }
    throw err;
  }
}
/** Clips per sound track in the saved list, so a save that drops sounds says so. */
function soundCounts(E) {
  const doc=E.audioFile && store.readJson(E.audioFile);
  return Array.isArray(doc?.tracks) ? Object.fromEntries(doc.tracks.map(t=>[t.id,(t.clips||[]).length])) : null;
}
export function saveEdit(id,name=null,selection={}) {
  const requested=selection.videoFormat;
  if(requested && (name===null || !videoFormats.some(f=>f.id===requested))) throw httpError(400,'Choose a valid format for Save As.');
  const r=regens.get(id);
  if(r?.state==='waiting'){clearTimeout(r.timer);startRegen(id);}
  if(r?.state==='failed') throw httpError(409,r.error);
  const E=get(id);
  let dest={...E.saved}, next=id;
  if(name!==null){
    name=String(name).trim().replace(/\.lpproj$/i,'');
    if(!name || name.length>100 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name)) throw httpError(400,'Choose a valid project name.');
    if(E.kind==='video'){
      const dir=confined(E.root,path.join(E.root,'edit',name+'.lpproj'));
      if(fs.existsSync(dir)) throw httpError(409,'That project already exists.');
      fs.mkdirSync(dir);
      redirect(dest,dir); dest.name=name; next=store.newId('v');
      if(requested){
        const {width,height}=preset(requested);
        dest.cfg={...E.cfg,width,height};
        Object.assign(dest,formatSelection(selection));
      }
    }else{
      if(listEdits().some(e=>e.kind==='own' && e.name.toLowerCase()===name.toLowerCase())) throw httpError(409,'That project already exists.');
      next=createEdit({name,...formatSelection(requested?selection:E)});
      const file=path.join(EDITS,next,'edit.json'), info=store.readJson(file);
      const old=store.readJson(path.join(E.root,'edit.json'));
      if(old?.transfer) {
        store.writeJson(file,{...info,transfer:old.transfer,fps:E.cfg.fps,...(!requested?{width:E.cfg.width,height:E.cfg.height}:{})});
      }
      dest=get(next);
    }
  }
  if(E.dirty && next===id && changedOutside(E,dest)) throw httpError(409,'Project files changed outside Launchpad. Use Save As to keep both versions.');
  if(next!==id && E.kind==='own' && isDir(path.join(E.root,'footage')))
    fs.cpSync(path.join(E.root,'footage'),path.join(dest.root,'footage'),{recursive:true,filter:file=>{if(fs.lstatSync(file).isSymbolicLink())throw httpError(403,"Save As requires local footage without linked files or folders.");return true;},mode:fs.constants.COPYFILE_FICLONE});
  if(next!==id && E.kind==='own') {
    for(const n of ['transfer-index.json','cues.json']) {
      const source=confined(E.root,path.join(E.root,n));
      if(isFile(source)) fs.copyFileSync(source,path.join(dest.root,n),fs.constants.COPYFILE_EXCL);
    }
  }
  const soundBefore=next===id ? soundCounts(dest) : null;
  if(E.dirty || next!==id) copyEdit(E,dest);
  if(!isFile(dest.planFile)) writeAtomic(dest.planFile,JSON.stringify(blankPlan(dest)));
  const man=path.join(dest.state,'project.json');
  writeAtomic(man,JSON.stringify(project.manifest(dest,store.readJson(man)),null,2));
  if(next!==id && E.kind==='video') remember(next,{...readIndex()[id],branch:name});
  const saved={id:next,name:dest.name,videoFormat:dest.videoFormat,platforms:dest.platforms||[]};
  const soundAfter=soundBefore && soundCounts(dest);
  if(soundAfter && JSON.stringify(soundBefore)!==JSON.stringify(soundAfter)) saved.soundClips={before:soundBefore,after:soundAfter};
  if(E.dirty && !retireDraft(id)) {
    if(next===id) writeAtomic(path.join(E.state,'base.json'),stamp(dest));   // the files are saved: the next Save starts from them
    cache.delete(id); changedNow(id);
    throw Object.assign(httpError(503,'Your changes are saved in the project files, but another program is reading the draft, so Launchpad still shows them as unsaved. Save again in a moment.'),{draftBusy:true,saved,draftState:draftState(id)});
  }
  cache.delete(id); changedNow(id);
  return saved;
}

function findStems(E) {
  const out = Object.create(null), add = (k, f) => {
    if (out[k] || typeof f !== 'string' || !/\.(wav|flac|mp3|m4a|aac|ogg|opus|aif|aiff|webm|mp4)$/i.test(f)) return;
    const file = media(f);
    if (E.roots.some(root => contains(root,file)) && isFile(file)) out[k] = file;
  };
  for (const [k, f] of Object.entries(E.cfg.stems || {})) add(k, path.resolve(E.app, f));
  if (E.kind === 'video') {
    const dir = [mapped(path.join(E.root, 'final-media')), path.join(E.root, 'final-media')].find(isDir);
    if (dir) {
      const cur = store.readJson(path.join(dir, 'CURRENT.json'), {}) || {};
      add('narration', cur.spaced_narration || cur.narration || cur.narration_mix); add('music', cur.music); add('sfx', cur.sfx); add('game', cur.game);
      const lang = /_([a-z]{2})\.wav$/i.exec(E.cfg.narration || '')?.[1];
      for (const f of fs.readdirSync(dir)) { const m = /_(narration|music|sfx|game)(?:_mix)?(?:_([a-z]{2}))?\.wav$/i.exec(f); if (m && !sidecar(f) && (!m[2] || !lang || m[2].toLowerCase() === lang.toLowerCase())) add(m[1].toLowerCase(), path.join(dir, f)); }
    }
  }
  // a video with nothing but its narration master: that file is the one audio track
  if (!Object.keys(out).length && E.narrationFile) out.narration = E.narrationFile;
  return out;
}

// ---------- JSON files kept as they are written ----------
/** Reads a JSON file with its style (indent, line ends, BOM, last newline) so writing it back changes only what changed. */
function loadDoc(file, fallback) {
  if (!file || !isFile(file)) return { file, data: fallback(), text: null, indent: 1, eol: '\n', bom: false, tail: '\n' };
  const raw = fs.readFileSync(file, 'utf8'), bom = raw.charCodeAt(0) === 0xfeff, text = bom ? raw.slice(1) : raw;
  let data; try { data = JSON.parse(text); } catch (err) { throw httpError(409, `${path.basename(file)} is not valid JSON right now (${err.message}). Nothing was changed.`); }
  const m = /^[{[]\r?\n([ \t]+)/.exec(text);
  return { file, data, text: raw, bom, eol: text.includes('\r\n') ? '\r\n' : '\n', indent: m ? m[1] : /\n/.test(text.trim()) ? 1 : 0, tail: /\r?\n$/.test(text) ? (text.includes('\r\n') ? '\r\n' : '\n') : '' };
}
/** The doc's data as text in the file's own style (indent, line ends, BOM, last line end). */
function docText(doc) {
  let out = JSON.stringify(doc.data, null, doc.indent); if (doc.eol !== '\n') out = out.replace(/\n/g, doc.eol);
  return (doc.bom ? '﻿' : '') + out + doc.tail;
}
function saveDoc(doc) {
  const out = docText(doc); if (out === doc.text) return false;
  writeAtomic(doc.file, out); doc.text = out; return true;
}
/** Text to a file through a temp file and a rename, so a reader never sees half of it. */
function writeAtomic(file, out) {
  store.checkData(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp';
  fs.writeFileSync(tmp,out,{flag:'wx'});
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, file); break; } catch (err) {
      if (attempt >= 5) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}
function planDuration(E, plan) {
  const d = Number(plan?.narration?.duration_s); if (d > 0) return d;
  const w = E.narrationFile && wavInfo(E.narrationFile); return w ? q4(w.duration) : 60;
}
/** The plan a video has before anyone wrote one: nothing on the timeline, as long as its narration. */
export function blankPlan(E) {
  const w = E.narrationFile && wavInfo(E.narrationFile), dur = w ? q4(w.duration) : 60;
  return { title: E.name, fps: E.cfg.fps || 30, narration: { file: E.cfg.narration || '', duration_s: dur }, scenes: [{ id: 'S01', start_s: 0, end_s: dur }], cuts: [] };
}
const planDoc = (E) => loadDoc(E.planFile, () => blankPlan(E));
const gfxDoc = (E) => loadDoc(E.gfxFile, () => ({ entries: [] }));
const notesDoc = (E) => { const d = loadDoc(E.notesFile, () => ({ notes: [] })); if (!Array.isArray(d.data.notes)) d.data.notes = []; return d; };
const stateFile = (E) => path.join(E.state, 'state.json');
const undoFile = (E) => path.join(E.state, 'undo.json');
const readState = (E) => store.readJson(stateFile(E), {}) || {};
/** A track's sync lock and targeting (state.json "tracks": {id: {sync_lock, targeted}}). Premiere's defaults: sync lock on for every track, graphics included; V1 and the clip audio targeted. */
const TARGETS = ['v1', 'a:game'];
const flagOf = (st, id) => { const t = st?.tracks?.[id] || {}; return { sync_lock: t.sync_lock !== false, targeted: t.targeted != null ? !!t.targeted : TARGETS.includes(id) }; };
// the undo history: undo.json is a small index ({format: 2, undo: [{k, by, at, label, f}], redo: [...]}); each step's items are in steps/<k>.json, written
// once. A step's items load when they are first read (undo/redo, joining the top step).
// An index of the old kind (every step inline) is converted the first time it is read; the old file stays as undo.v1.json.
const undoMem = new Map(), bodies = new Map();   // index file -> {k, u}; step file -> items
const undoKey = (f) => { try { const st = fs.statSync(f); return st.mtimeMs + ':' + st.size; } catch { return null; } };
const stepsDir = (f) => path.join(path.dirname(f), 'steps');
const newKey = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
const blobsOf = (items) => { const out = []; for (const it of items || []) if (it.kind === 'file') { if (it.before) out.push(it.before); if (it.after) out.push(it.after); } return out; };
function stepEntry(f, st) {   // an index entry with lazy items
  const e = { k: st.k, by: st.by, at: st.at, label: st.label, f: st.f || [], ...(st.churn ? { churn: st.churn } : {}) }; let items = null;
  Object.defineProperty(e, 'items', { enumerable: false, configurable: true,
    get() { if (items) return items; const sf = path.join(stepsDir(f), st.k + '.json'); items = bodies.get(sf); if (!items) { try { items = JSON.parse(fs.readFileSync(sf, 'utf8')).items || []; } catch { items = []; } bodies.set(sf, items); } return items; },
    set(v) { items = v; } });
  return e;
}
function convertUndo(f, old) {   // every step inline -> index + one file per step
  const dir = stepsDir(f); fs.mkdirSync(dir, { recursive: true });
  const idx = (list) => list.map((e) => { const k = newKey(); writeAtomic(path.join(dir, k + '.json'), JSON.stringify({ items: e.items || [] })); return { k, by: e.by, at: e.at, label: e.label, f: blobsOf(e.items) }; });
  const u = { format: 2, undo: idx(old.undo || []), redo: idx(old.redo || []) };
  try { fs.copyFileSync(f, path.join(path.dirname(f), 'undo.v1.json')); } catch { /* kept as it is */ }
  writeAtomic(f, JSON.stringify(u)); return u;
}
const readUndo = (E) => {
  const f = undoFile(E), k = undoKey(f); let c = undoMem.get(f);
  if (!c || c.k !== k) {
    let u = k && store.readJson(f); if (u && Array.isArray(u.undo) && u.format !== 2) u = convertUndo(f, u);
    const list = (l) => (Array.isArray(l) ? l.map((st) => stepEntry(f, st)) : []);
    c = { k: undoKey(f), u: { undo: list(u?.undo), redo: list(u?.redo) } }; undoMem.set(f, c);
  }
  return { ...c.u, undo: c.u.undo.slice(), redo: c.u.redo.slice() };
};
const writeUndo = (E, u) => {
  const f = undoFile(E), dir = stepsDir(f); fs.mkdirSync(dir, { recursive: true });
  for (const e of [...u.undo, ...u.redo]) if (!e.k || e.dirty) {   // a new step (or the top step a join changed): its items once, in its own file
    if (!e.k) { const items = e.items; e.k = newKey(); delete e.items; Object.defineProperty(e, 'items', { value: items, writable: true, enumerable: false, configurable: true }); }
    writeAtomic(path.join(dir, e.k + '.json'), JSON.stringify({ items: e.items })); bodies.set(path.join(dir, e.k + '.json'), e.items); e.f = blobsOf(e.items); delete e.dirty;
  }
  const index = { format: 2, undo: u.undo.map((e) => ({ k: e.k, by: e.by, at: e.at, label: e.label, f: e.f || [], ...(e.churn ? { churn: e.churn } : {}) })), redo: u.redo.map((e) => ({ k: e.k, by: e.by, at: e.at, label: e.label, f: e.f || [], ...(e.churn ? { churn: e.churn } : {}) })) };
  const tmp = f + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(index));
  for (let i = 0; ; i++) { try { fs.renameSync(tmp, f); break; } catch (err) { if (i >= 5) { try { fs.rmSync(tmp, { force: true }); } catch { /* none */ } throw err; } const t = Date.now() + 40; while (Date.now() < t) { /* Windows: the file is open elsewhere, a moment */ } } }
  const was = undoMem.get(f)?.u; undoMem.set(f, { k: undoKey(f), u: { undo: u.undo.slice(), redo: u.redo.slice() } });
  if (was) { const keep = new Set(index.undo.concat(index.redo).map((x) => x.k)); for (const e of [...was.undo, ...was.redo]) if (e.k && !keep.has(e.k)) { const sf = path.join(dir, e.k + '.json'); bodies.delete(sf); fs.promises.unlink(sf).catch(() => {}); } }   // steps that left the history (past 200, or a redo replaced)
};

// ---------- the timeline as clips on tracks (what the UI draws and edit_inspect returns) ----------
const FIELDS = ['crop', 'zoom', 'push', 'pos', 'scale', 'opacity', 'fit', 'focus', 'pan', 'zoomKeys'];
// a cut's color (the whole cut, both clips of a split; player/treatments.js COLOR): {bright, contrast, sat (1 = as shot, 0..3), hue (degrees, -180..180), gray, sepia, invert (0..1)}
const COLOR_RANGE = { bright: [0, 3], contrast: [0, 3], sat: [0, 3], hue: [-180, 180], gray: [0, 1], sepia: [0, 1], invert: [0, 1] };
function checkColor(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw httpError(400, 'set: color is {bright, contrast, sat, hue, gray, sepia, invert} or null.');
  for (const [k, x] of Object.entries(v)) { const r = COLOR_RANGE[k]; if (!r) throw httpError(400, `set: color has no "${k}" (it has ${Object.keys(COLOR_RANGE).join(', ')}).`); if (typeof x !== 'number' || !(x >= r[0] && x <= r[1])) throw httpError(400, `set: color.${k} is a number from ${r[0]} to ${r[1]}.`); }
}
const SECOND = { in_s: 'in2_s', speed: 'speed2', src: 'src2', crop: 'crop2', zoom: 'zoom2', push: 'push2', pos: 'pos2', scale: 'scale2', opacity: 'opacity2', focus: 'focus2', pan: 'pan2', zoomKeys: 'zoomKeys2' };
const spec = (cut) => cut.footage || cut;
/** A chapter card's id as the model names it (a card without id: card-<chapter>, else card-<n>). */
const cardId = (k, i) => (k.id != null ? String(k.id) : 'card-' + (k.chapter != null ? k.chapter : i + 1));
/**
 * The picture clips as the page draws them, read through the shared timeline model (its V tracks and G1) and put in the editor's shape.
 * One card per id: when a plan chapter card and a graphics-plan entry share an id, the plan's card is the one shown and edited
 * (the player draws it); the graphics-plan entry is its twin and follows every change (twinCards in run()).
 */
function clipsOf(plan, gfx) {
  const M = model(), seq = M.build({ plan, graphics: gfx }), out = [], cards = new Set(seq.clips.filter((k) => k.kind === 'card').map((k) => String(k.id)));
  for (const k of seq.clips) {
    if (k.kind === 'audio' || !(k.end_s > k.start_s)) continue;
    const r = k.rec || {}, track = k.track === 'G1' ? 'gfx' : k.track.toLowerCase(), base = { id: k.id, track };
    if (k.kind === 'card') { out.push({ ...base, kind: 'card', start_s: k.start_s, end_s: k.end_s, label: k.label, ...(gfx?.entries || []).some((e) => e && String(e.id) === String(k.id)) ? { twin: true } : {} }); continue; }
    if (k.kind === 'graphic') { if (!cards.has(String(k.id))) out.push({ ...base, kind: k.role, start_s: k.start_s, end_s: k.end_s, label: k.label, describe: k.describe, beats: k.beats }); continue; }
    const F = spec(r), p = M.playable(k), mo = (k.fx || []).find((x) => x.type === 'motion'), op = (k.fx || []).find((x) => x.type === 'opacity'), fields = {};
    if (k.kind === 'footage') { for (const f of FIELDS) { if (f === 'fit' && k.of) continue; const v = f === 'opacity' ? op?.value : mo?.[f]; if (v !== undefined) fields[f] = v; } if (!k.of && F.blur !== undefined) fields.blur = F.blur; if (F.color !== undefined) fields.color = F.color; }   // blur: the cut's boxes over the whole frame (footage.js)   // a split's second clip shares fit with the first: not its own field here
    else for (const f of FIELDS) if (F[f] !== undefined) fields[f] = F[f];
    if (k.of) { out.push({ ...base, of: k.of, kind: 'footage', start_s: k.start_s, end_s: k.end_s, label: k.label, src: p ? p.path : null, in_s: p ? p.in_s : 0, speed: p ? p.speed : 1, fields }); continue; }
    out.push({ ...base, kind: k.kind, mode: k.mode, start_s: k.start_s, end_s: k.end_s, label: k.label, src: p ? p.path : F.src || null, in_s: p ? p.in_s : +F.in_s || 0, speed: p ? p.speed : F.speed == null ? 1 : +F.speed,
      split: F.layout === 'split' || undefined, scene: r.scene_id, fields, for_words: r.for_words, edit_file: r.edit_file });
  }
  return out;
}
function tracksOf(E, clips, au = null, vmin = 0) {
  const maxV = Math.max(2, +vmin || 0, ...clips.filter((c) => c.track[0] === 'v').map((c) => +c.track.slice(1)));
  // top to bottom = drawn on top to drawn first, as the player paints a frame: V1, then V2 and up over it, then the graphics over everything
  const tracks = [{ id: 'gfx', kind: 'graphics', label: 'Graphics' }];
  for (let n = maxV; n >= 1; n--) tracks.push({ id: 'v' + n, kind: 'video', label: 'V' + n });
  if (au) {   // the sound as clips (audio-timeline.json): its four tracks; a stem file, when final-media has one, is only the fallback the player plays without its live mix
    for (const t of au.tracks) tracks.push({ id: t.id, kind: 'audio', label: t.label, clips: true, key: t.key, gain_db: t.gain_db, mute: t.mute, voice_fx: t.voice_fx, ...(E.stems[t.key] ? { stem: t.key, file: fwd(E.stems[t.key]) } : {}) });
    return tracks;
  }
  for (const k of ['narration', 'music', 'sfx', 'game']) if (E.stems[k]) tracks.push({ id: 'a:' + k, kind: 'audio', label: k === 'game' ? 'Clip audio' : k === 'sfx' ? 'SFX' : k[0].toUpperCase() + k.slice(1), stem: k, file: fwd(E.stems[k]) });
  for (const k of Object.keys(E.stems)) if (!tracks.some((t) => t.stem === k)) tracks.push({ id: 'a:' + k, kind: 'audio', label: k, stem: k, file: fwd(E.stems[k]) });
  return tracks;
}
/** What a note covers: the clips under it and the files an agent would edit for them. */
function covered(E, note, clips) {
  const a = +note.start_s, b = note.end_s == null ? a : +note.end_s;
  const hit = clips.filter((c) => (b > a ? c.start_s < b && c.end_s > a : c.start_s <= a && a < c.end_s));
  const files = new Set(); const dir = E.gfxFile ? path.dirname(E.gfxFile) : null;
  for (const c of hit) { if (c.track === 'gfx' && c.kind !== 'card' && E.gfxFile) files.add(fwd(E.gfxFile)); else files.add(fwd(E.planFile)); if (c.edit_file && dir && isFile(path.join(dir, c.edit_file))) files.add(fwd(path.join(dir, c.edit_file))); if (c.src) { let f = c.src; try { f = srcFile(E, c.src); } catch { /* its folder is not approved here: the clip is offline, the edit still opens */ } files.add(fwd(f)); } }
  if (!hit.length) files.add(fwd(E.planFile));
  return { clips: hit.map((c) => ({ id: c.id, track: c.track, kind: c.kind, start_s: c.start_s, end_s: c.end_s, src: c.src || undefined, shows: c.kind === 'footage' || c.kind === 'cut' ? c.label : undefined, describe: c.describe })), files: [...files] };
}
const srcFile = (E, src) => {
  const absolute = path.isAbsolute(src) || /^[a-z]:[\\/]/i.test(src);
  const file = absolute ? src : path.resolve(E.app,src);
  const local = E.kind === 'own' ? file : media(file);
  if (!E.roots.some(root => inside(root,local))) throw httpError(403,`"${path.basename(fwd(file))}" is outside the workspace folders. Add the folder that holds it in Settings → Workspace.`);
  return local;
};
/** The source of footage a command puts in: a relative path, or a full one in this video's folders. A path from a computer with drive letters counts where its file is on this one. */
const footageSrc = (E, value, op) => {
  const src = fwd(String(value)), drive = /^([a-z]:|\/\/)/i;
  if (!path.isAbsolute(src) && !drive.test(src)) return src;
  const local = path.isAbsolute(src) || E.kind === 'own' ? src : media(src);
  if (!path.isAbsolute(local) || !E.roots.some((r) => inside(r, path.resolve(local)))) throw httpError(400, `${op}: that file is outside this video's footage folders (its catalog, footage.roots, or the video folder), or is not on this computer.`);
  return src;
};
const clock = (s) => { s = Math.max(0, +s || 0); return Math.floor(s / 60) + ':' + (s % 60).toFixed(2).padStart(5, '0'); };

/** The whole edit for the page (and, trimmed, for edit_inspect). */
export function describe(id) {
  const E = get(id); touch(id);
  const trust = needsTrust(E), notes = syncNotes(E), plan = planDoc(E), gfx = gfxDoc(E), st = readState(E), u = readUndo(E), warning = notes.data.timeline?.warning || null, pr = playerRev(E);
  const clips = clipsOf(plan.data, gfx.data), duration = planDuration(E, plan.data), audio = audioDescribe(E, plan.data);
  { const srcs = sourcesOf(E), byId = new Map((plan.data.cuts || []).map((k) => [String(k.id), k])); for (const c of clips) { const k = !c.of && c.src && byId.get(String(c.id)), R = k && footRoom(E, k, srcs); if (R) c.room = [q6(R.lo - R.base), q6(R.hi - R.base)]; } }
  { const pins = new Map((gfx.data.entries || []).filter((e) => e && e.pin).map((e) => [String(e.id), e.pin])); if (pins.size) for (const c of clips) if (c.track === 'gfx' && pins.has(String(c.id))) c.pin = { clip: pins.get(String(c.id)).clip, kind: pins.get(String(c.id)).kind }; }
  return {
    id, videoFormat:E.videoFormat, platforms:E.platforms||[], dirty:E.dirty, needsTrust: trust, kind: E.kind, name: E.name, videoDir: E.kind === 'video' ? fwd(E.root) : null, hasPlayer: E.hasPlayer, core: !!coreDir(), audio,
    player: `/player/${id}/animation/index.html`, width: E.cfg.width || 1920, height: E.cfg.height || 1080, fps: E.cfg.fps || 30, duration,
    files: { plan: fwd(E.planFile), planExists: !!plan.text, overrides: plan.data.built_by || isFile(overridesFile(E)) ? fwd(overridesFile(E)) : null, overridesMerged: !!plan.data.editor_overrides || !plan.data.built_by, graphics: E.gfxFile ? fwd(E.gfxFile) : null, notes: fwd(E.notesFile), builtBy: plan.data.built_by || null },
    scenes: (plan.data.scenes || []).map((s) => ({ id: s.id, title: s.title || '', start_s: +s.start_s, end_s: +s.end_s })),
    tracks: tracksOf(E, clips, audio, plan.data.video_tracks).map((t) => ({ ...t, ...flagOf(st, t.id) })), hidden: st.hidden || {}, clips,
    notesWarning: warning, notes: notes.data.notes.map((n) => ({ ...n, covers: n.status === 'done' ? undefined : covered(E, n, clips).clips.map((c) => c.id) })),
    catalogs: E.catalogs.map(fwd), undo: u.undo.length, redo: u.redo.length, lastBy: u.undo.at(-1)?.by || null,
    revs: { plan: sha(plan.text || ''), gfx: sha(gfx.text || ''), notes: sha(notes.text || ''), audio: audio ? audio.rev : '' }, playerRev: pr, footage: recuts.get(E.app)?.state || null,
    rev: sha([E.dirty, trust, plan.text, gfx.text, notes.text, JSON.stringify(st), u.undo.length, u.redo.length, pr, audio ? audio.rev : ''].join('|')),
  };
}
/** Open notes of one edit (or of all), each with what it covers: the editing agent's to-do list. */
/** A note's conversation after its text (his first message): [{by, text, at, done?}]. A note from before threads shows its reply as the first agent message. */
export const noteThread = (n) => (Array.isArray(n?.thread) ? n.thread : n?.reply ? [{ by: n.done_by || 'Agent', text: n.reply, at: n.done_at || n.created, done: true }] : []);
const threadOf = (n) => { if (!Array.isArray(n.thread)) n.thread = noteThread(n).map((m) => ({ ...m })); return n.thread; };
export function openNotes(id = null) {
  const out = [];
  for (const e of id ? [{ id }] : listEdits().filter((x) => x.openNotes)) {
    const E = get(e.id), clips = clipsOf(planDoc(E).data, gfxDoc(E).data);
    for (const n of syncNotes(E).data.notes) if (n.status !== 'done' && !n.result) {   // a note the agent couldn't fully do waits on him, not on an agent
      const c = covered(E, n, clips);
      out.push({ edit: E.id, video: E.name, note_id: n.id, at: clock(n.start_s) + (n.end_s != null ? ' - ' + clock(n.end_s) : ''), start_s: n.start_s, end_s: n.end_s ?? null, comment: n.text, by: n.by, created: n.created, thread: noteThread(n), ...(n.moved ? { moved: n.moved } : {}), covers: c.clips, files: c.files });
    }
  }
  return out;
}

// ---------- notes ripple with the timeline, as markers do in Premiere ----------
// Time inserted
// at X moves every note at or after X by its length (a note across X grows); a stretch A..B removed moves the notes after it back by
// B-A, and a note inside it goes to A and is flagged (moved), never squeezed or dropped. Where time went is read from the data, so no
// tool has to remember to say it: the narration is the spine every rebuild keeps. Each read compares the narration's timing now (the
// word cue file the plan names in "cues", else the plan's cut para / word ids) and its spaces (let-plays, breaks) with the timing the
// notes were placed on (its rev in the notes file, the timings beside it in edit-notes.timeline.json). Launchpad's own ripple edits
// send the shift with their clip moves (notes_ripple). A change that cannot be read safely (too few points in common, points out of
// order, a plan without word or space ids) moves nothing and raises one warning. Every move is a line in the note's thread and one
// undo step.
const MOVED = 'its stretch was removed';
const WARN = 'The timeline changed in a way notes can\'t follow; check them.';
const NO_SPINE = 'This plan has no narration word or space ids, so notes can\'t follow its timeline changes; check them.';
const timelineFile = (E) => E.notesFile.replace(/\.json$/i, '') + '.timeline.json';
const spineCache = new Map();   // cue file -> { sig, spine }
function cueSpine(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  const sig = st.mtimeMs + ':' + st.size, hit = spineCache.get(file); if (hit && hit.sig === sig) return hit.spine;
  let j; try { j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
  const sp = { words: {}, hash: {}, spaces: {} }; Object.defineProperty(sp, 'ends', { value: {}, enumerable: false });   // word ends: not part of the notes' timing rev
  for (const p of Array.isArray(j?.paragraphs) ? j.paragraphs : []) {
    const id = p.script_id ?? p.id ?? p.para, ws = Array.isArray(p.words) ? p.words : []; if (id == null || !ws.length) continue;
    sp.words[id] = ws.map((w) => q4(w.s ?? w.start_s ?? w.start)); sp.ends[id] = ws.map((w) => q4(w.e ?? w.end_s ?? w.end ?? w.s ?? w.start_s ?? w.start)); sp.hash[id] = sha(ws.map((w) => w.w ?? w.word ?? w.text ?? '').join(' ')).slice(0, 10);
  }
  for (const s of Array.isArray(j?.spaces) ? j.spaces : []) if (s?.id != null && Number.isFinite(+s.start_s) && Number.isFinite(+s.end_s)) sp.spaces[s.id] = [q4(s.start_s), q4(s.end_s)];
  sp.changed = st.mtimeMs; spineCache.set(file, { sig, spine: sp }); return sp;
}
/** The narration's timing on this plan: { words: {para: [start of each word]}, hash: {para: its words}, spaces: {id: [start, end]}, rev }, or null. */
function spineOf(E, plan) {
  const cf = typeof plan?.cues === 'string' && plan.cues ? path.resolve(path.dirname(E.planFile), plan.cues) : null;
  let sp = cf && isFile(cf) ? cueSpine(cf) : null;
  if (!sp || !Object.keys(sp.words).length) {   // no cue file: the plan's own cuts carry para / word ids, and its spaces
    sp = { words: {}, hash: {}, spaces: {} };
    for (const c of plan?.cuts || []) { if (c.track > 1 || c.para == null || !Number.isInteger(+c.word)) continue; const a = (sp.words[c.para] ||= []); if (a[+c.word] == null || +c.start_s < a[+c.word]) a[+c.word] = q4(c.start_s); }
    for (const k in sp.words) sp.words[k] = Array.from(sp.words[k], (x) => (x == null ? null : x));
    for (const s of plan?.spaces || []) if (s?.id != null && Number.isFinite(+s.start_s) && Number.isFinite(+s.end_s)) sp.spaces[s.id] = [q4(s.start_s), q4(s.end_s)];
    sp.changed = mtime(E.planFile);
  }
  if (!Object.keys(sp.words).length && !Object.keys(sp.spaces).length) return null;
  sp.rev ||= sha(JSON.stringify([sp.words, sp.hash, sp.spaces])).slice(0, 16);   // the timing only: `changed` (when its file was written) is not part of it
  return sp;
}
/** What happened to the time between two spines: { edits: [{kind: 'insert' | 'delete', at (old seconds), len}] } or { ambiguous }. */
export function timeEdits(a, b) {
  const pairs = [[0, 0]], oldOnly = [], newOnly = []; let nOld = 0, nNew = 0;
  for (const p of new Set([...Object.keys(a.words || {}), ...Object.keys(b.words || {})])) {
    const x = a.words?.[p] || [], y = b.words?.[p] || [], same = !!(a.words?.[p] && b.words?.[p]) && (a.hash?.[p] || '') === (b.hash?.[p] || '');
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const u = x[i] ?? null, v = y[i] ?? null; if (u != null) nOld++; if (v != null) nNew++;
      if (same && u != null && v != null) pairs.push([u, v]); else { if (u != null) oldOnly.push(u); if (v != null) newOnly.push(v); }
    }
  }
  for (const id of new Set([...Object.keys(a.spaces || {}), ...Object.keys(b.spaces || {})])) {
    const u = a.spaces?.[id], v = b.spaces?.[id]; if (u) nOld += 2; if (v) nNew += 2;
    if (u && v) pairs.push([u[0], v[0]], [u[1], v[1]]); else { if (u) oldOnly.push(...u); if (v) newOnly.push(...v); }
  }
  const matched = pairs.length - 1;
  if (matched < 3 || matched < 0.5 * Math.min(nOld, nNew)) return { ambiguous: `only ${matched} of ${nOld} narration points are still there` };
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]); oldOnly.sort((p, q) => p - q); newOnly.sort((p, q) => p - q);
  const edits = [];
  for (let k = 1; k < pairs.length; k++) {
    const [op, np] = pairs[k - 1], [oq, nq] = pairs[k];
    if (nq < np - 0.01) return { ambiguous: `the narration at ${clock(oq)} now comes before what was before it` };
    const d = (nq - np) - (oq - op); if (Math.abs(d) < 0.002) continue;
    if (d > 0) { const f = newOnly.find((t) => t > np + 1e-4 && t < nq - 1e-4), x = f != null ? op + (f - np) : (op + oq) / 2; edits.push({ kind: 'insert', at: q4(Math.min(Math.max(x, op), oq)), len: q4(d) }); }
    else { const L = -d, f = oldOnly.find((t) => t > op + 1e-4 && t < oq - 1e-4), A = f != null ? Math.min(f, oq - L) : op + (oq - op - L) / 2; edits.push({ kind: 'delete', at: q4(Math.max(op, A)), len: q4(L) }); }
  }
  return { edits };
}
/** Where a second of the old timeline is after the edits (sorted, old seconds): { t, removed? }. An end point at X stays before X. */
export function mapTime(edits, t, isEnd = false) {
  const E3 = 1e-3; let d = 0;
  for (const e of edits) {
    if (e.kind === 'insert') { if (isEnd ? t > e.at + E3 : t >= e.at - E3) { d += e.len; continue; } break; }
    const A = e.at, B = e.at + e.len;
    if (isEnd ? t > B + E3 : t >= B - E3) { d -= e.len; continue; }
    if (isEnd ? t > A + E3 : t >= A - E3) return { t: A + d, removed: true };
    break;
  }
  return { t: t + d };
}
// ---------- the narration's own files follow a ripple (design section 4: one time map moves the word cues too) ----------
// A ripple that moves the narration track moves the video's word-cue file (the plan's "cues") by the same time map, so a rebuild of
// the plan agrees with the edit: later words, paragraphs, chapters, cards and spaces shift, the length too. The words inside a
// removed stretch stay in their paragraph (word ids stay valid) but leave the timeline: cut: true, start = end = the edit point.
// The first ripple keeps the file as it was beside it (its name in editor_original): the sound generator cuts the narration
// clips in the take from that one, which no edit moves. The SFX cue files (animation/audio/sfx/cues/*.json, "t" in master
// seconds) move with the SFX track. Each file written is one undo item (kind "file": content hashes, texts in data/edits/<id>/blobs).
const q6t = (x) => Math.round(x * 1e6) / 1e6;
/** The word-cue doc after one ripple (edits: [{kind: 'insert' | 'delete', at, len}], old seconds, sorted). Changes `d` in place. */
export function rippleCueDoc(d, edits) {
  const m = (o, k, end) => { if (!o || !(k in o) || !Number.isFinite(+o[k])) return; const x = +o[k], r = mapTime(edits, x, end).t; if (r !== x) o[k] = q6t(r); };
  const dels = edits.filter((e) => e.kind === 'delete');
  for (const p of Array.isArray(d.paragraphs) ? d.paragraphs : []) {
    for (const w of Array.isArray(p.words) ? p.words : []) {
      const ks = 's' in w ? 's' : 'start_s', ke = 'e' in w ? 'e' : 'end_s', s = +w[ks], e = Number.isFinite(+w[ke]) ? +w[ke] : s;
      if (!Number.isFinite(s)) continue;
      if (w.cut) { m(w, ks); if (ke in w) w[ke] = w[ks]; continue; }   // gone already: it stays at its point
      const hit = dels.find((x) => s < x.at + x.len - 1e-6 && e > x.at + 1e-6);   // a word the removed stretch takes (as the narration sound is cut: whole words)
      if (hit) { const t = q6t(mapTime(edits, hit.at, false).t); w[ks] = t; if (ke in w) w[ke] = t; w.cut = true; continue; }
      m(w, ks); m(w, ke, true);
    }
    m(p, 'start_s'); m(p, 'end_s', true);
  }
  for (const c of Array.isArray(d.chapters) ? d.chapters : []) { m(c, 'start_s'); m(c, 'end_s', true); if (c.card && typeof c.card === 'object') { m(c.card, 'start_s'); m(c.card, 'end_s', true); } }
  for (const sp of Array.isArray(d.spaces) ? d.spaces : []) { m(sp, 'start_s'); m(sp, 'end_s', true); }   // at_s and dur_s are in the take: they stay
  m(d, 'master_duration_s', true); m(d, 'narration_end_s', true);
  return d;
}
/** The cue files after this step's ripples (jobs: [{edits, words, sfx}], each in its moment's old seconds): [{file, before (null: new), after}] texts. */
function cueFilesAfter(E, plan, jobs) {
  const out = [], wj = jobs.filter((j) => j.words), sj = jobs.filter((j) => j.sfx);
  const cf = typeof plan?.cues === 'string' && plan.cues ? path.resolve(path.dirname(E.planFile), plan.cues) : null;
  if (wj.length && cf && isFile(cf) && inside(E.partsRoot||E.root, cf)) {
    const doc = loadDoc(cf, () => ({})), d = doc.data;
    if (!d.editor_original) {   // the file as its build script wrote it, for the sound generator
      const name = path.basename(cf).replace(/\.json$/i, '') + '.before-editor-' + sha(doc.text).slice(0, 8) + '.json', f = path.join(path.dirname(cf), name), was = isFile(f) ? fs.readFileSync(f, 'utf8') : null;
      if (was !== doc.text) out.push({ file: f, before: was, after: doc.text });
      d.editor_original = name;
    }
    for (const j of wj) rippleCueDoc(d, j.edits);
    const after = docText(doc); if (after !== doc.text) out.push({ file: cf, before: doc.text, after });
  }
  if (sj.length) {
    const dir = path.join(E.partsRoot||E.root,path.relative(E.root,E.app), 'audio', 'sfx', 'cues'); let names = []; try { names = fs.readdirSync(dir).filter((n) => /\.json$/i.test(n) && !sidecar(n)).sort(); } catch { /* none */ }
    for (const n of names) {
      const f = path.join(dir, n), text = fs.readFileSync(f, 'utf8');
      const after = text.replace(/("t"\s*:\s*)(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g, (all, k, v) => { let x = +v; for (const j of sj) x = mapTime(j.edits, x, false).t; x = q6t(x); return x === +v ? all : k + String(x); });   // only the numbers: the file keeps its own layout
      if (after !== text) out.push({ file: f, before: text, after });
    }
  }
  return out;
}
const blobDir = (E) => path.join(E.state, 'blobs');
function putBlob(E, text) { const h = sha(text), f = path.join(blobDir(E), h + '.gz'); if (!isFile(f)) { fs.mkdirSync(blobDir(E), { recursive: true }); writeAtomic(f, zlib.gzipSync(Buffer.from(text, 'utf8'))); } return h; }
const getBlob = (E, h) => zlib.gunzipSync(fs.readFileSync(path.join(blobDir(E), h + '.gz'))).toString('utf8');
/** A file item back (undo) or forward (redo): only when the file is still as this step left it (a rebuild since keeps its own). */
function restoreFile(E, it, dir) {
  if(E.partsRoot){ if(!inside(E.root,it.id)) return false; it={...it,id:path.join(E.partsRoot,path.relative(E.root,it.id))}; }
  const want = dir === 'undo' ? it.before : it.after, from = dir === 'undo' ? it.after : it.before;
  const cur = isFile(it.id) ? sha(fs.readFileSync(it.id, 'utf8')) : null; if (cur !== from) return false;
  if (want == null) fs.unlinkSync(it.id); else writeAtomic(it.id, getBlob(E, want));
  return true;
}
function pruneBlobs(E, u) {
  const keep = new Set(); for (const e of [...u.undo, ...u.redo]) for (const h of e.f || blobsOf(e.items)) keep.add(h);   // from the index: no step file is read
  let names = []; try { names = fs.readdirSync(blobDir(E)); } catch { return; }
  for (const n of names) if (n.endsWith('.gz') && !keep.has(n.slice(0, -3))) { try { fs.unlinkSync(path.join(blobDir(E), n)); } catch { /* in use */ } }
}
const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const signed = (x) => (x > 0 ? '+' : '−') + Math.abs(x).toFixed(1).replace(/\.0$/, '') + ' s';
/** Moves notes by the edits (old seconds, sorted): each moved note gets a thread line; `mark(id)` is called before a note changes. */
function rippleNotes(notes, edits, { ids = null, mark = () => {} } = {}) {
  const out = []; if (!edits.length) return out;
  edits.sort((p, q) => p.at - q.at); let acc = 0; for (const e of edits) { e.newAt = e.at + acc; acc += e.kind === 'insert' ? e.len : -e.len; }
  for (const n of notes) {
    if (ids && !ids.has(n.id)) continue;
    const a = +n.start_s, b = n.end_s == null ? null : +n.end_s, len = b == null ? 0 : b - a;
    const s = mapTime(edits, a, false), e = b == null ? null : mapTime(edits, b, true);
    let na = s.t, nb = e ? e.t : null;
    if (b != null) { if (s.removed && e.removed) nb = na + len; else if (nb < na + Math.min(len, MIN_NOTE_S)) nb = na + Math.min(len, MIN_NOTE_S); }   // inside a removed stretch: at A, as long as it was
    na = q4(Math.max(0, na)); if (nb != null) nb = q4(nb);
    const removed = !!(s.removed || e?.removed); if (na === n.start_s && nb === (n.end_s ?? null) && !removed) continue;
    mark(n.id);
    const ds = q4(na - a), dl = b == null ? 0 : q4(nb - na - len), hit = edits.filter((x) => x.at < (b ?? a) + 1e-3).slice(0, 3);
    const what = [ds ? 'moved ' + signed(ds) : '', Math.abs(dl) >= 0.05 ? (dl > 0 ? 'grew ' : 'shrank ') + Math.abs(dl).toFixed(1).replace(/\.0$/, '') + ' s' : ''].filter(Boolean).join(', ') || 'moved';
    const why = hit.map((x) => (x.kind === 'insert' ? 'an insert at ' : 'a removal at ') + mmss(x.newAt)).join(' and ');
    n.start_s = na; if (b != null) n.end_s = nb; if (removed) n.moved = MOVED;
    threadOf(n).push({ by: 'Launchpad', text: removed ? `${MOVED}: now at ${mmss(na)}` + (why ? ` (${why})` : '') : what + (why ? ' with ' + why : ''), at: new Date().toISOString(), system: true });
    out.push(n.id);
  }
  return out;
}
const readTimelines = (E) => store.readJson(timelineFile(E), {})?.revs || {};
function keepTimeline(E, sp) {
  const revs = readTimelines(E); if (revs[sp.rev]) return;
  const keep = Object.entries(revs).slice(-2); const { rev, changed, ...data } = sp;
  store.writeJson(timelineFile(E), { about: 'The narration timing (word starts, spaces) the notes in edit-notes.json were placed on, by rev, so Launchpad can move them with the timeline.', revs: Object.fromEntries([...keep, [rev, data]]) });
}
function pushUndo(E, by, label, items) {
  if (!items.length) return; const u = readUndo(E);
  u.undo.push({ by, at: new Date().toISOString(), label, items }); u.undo = u.undo.slice(-200); u.redo = []; writeUndo(E, u);
}
/**
 * The notes doc with every note moved to where the timeline has it now. `adopt`: the timeline as it is now is the notes' timeline,
 * nothing moves (Launchpad's own edits, after they sent their own shift).
 */
function syncNotes(E, { adopt = false } = {}) {
  const nd = notesDoc(E); if (!nd.data.notes.length) return nd;
  let stale = false; for (const n of nd.data.notes) if (n.status === 'done' && n.result) { clearResult(n); stale = true; }   // closed by a Launchpad that did not know results yet: green is green
  const pd = planDoc(E), sp = spineOf(E, pd.data), rev = sp ? sp.rev : 'plan:' + sha(pd.text ?? JSON.stringify(pd.data)).slice(0, 16), tl = nd.data.timeline || null;
  if (tl?.rev === rev) { if (stale && E.dirty) { try { saveDoc(nd); } catch { /* the next read tries again */ } } return nd; }
  let edits = null, warn = null;
  if (tl?.rev && !adopt) {
    if (!sp) warn = NO_SPINE;
    else { const old = readTimelines(E)[tl.rev]; const r = old ? timeEdits(old, sp) : { ambiguous: 'the timing the notes were placed on is not on record' }; if (r.ambiguous) warn = WARN; else edits = r.edits; }
  }
  // a note created after the new timing was written was placed on it already (e.g. by a Launchpad that did not move notes yet): it stays
  const placedBefore = sp?.changed ? new Set(nd.data.notes.filter((n) => !(Date.parse(n.created) > sp.changed)).map((n) => n.id)) : null;
  const before = new Map(); if (edits?.length) rippleNotes(nd.data.notes, edits, { ids: placedBefore, mark: (nid) => { if (!before.has(nid)) before.set(nid, clone(nd.data.notes.find((x) => x.id === nid))); } });
  const w = warn || tl?.warning; nd.data.timeline = { rev, at: adopt && tl?.at ? tl.at : new Date().toISOString(), ...(w ? { warning: w } : {}) };   // adopted (Launchpad's own step, its undo): the time it was placed stays, so an undo gives the file back as it was
  try {
    if (!E.dirty) {
      if (!before.size && !warn) return nd;
      // Rebuilds move notes in recovery only. Include that change in Undo.
      Object.assign(E, working(E.id));
      nd.file = E.notesFile;
    }
    if (sp) keepTimeline(E, sp);
    if (isFile(nd.file) && fs.readFileSync(nd.file, 'utf8') !== nd.text) return notesDoc(E);   // someone wrote it meanwhile: the next read does this again
    saveDoc(nd);
    if (before.size) pushUndo(E, 'Launchpad', 'Notes moved with the timeline', [...before].map(([nid, b]) => ({ kind: 'note', id: nid, before: b, after: clone(nd.data.notes.find((x) => x.id === nid)) })));
  } catch { /* busy or read-only: the next read tries again */ }
  return nd;
}

// ---------- a plan that a script rebuilds (plan.built_by, e.g. make-plan.cjs from the chapter edit files) ----------
// The chapter edit files anchor cuts to spoken words and name sources by id, so a change made here in master seconds cannot be
// written back into them without loss. Instead every change the editor makes to such a plan is ALSO kept, by cut id, in
// editor-overrides.json beside the plan, and the build script merges that file last (OVERRIDES_MERGE below, one block before it
// writes the plan). A rebuild then gives the same plan the creator left. Undo and redo keep the file in step.
const overridesFile = (E) => path.join(path.dirname(E.planFile), 'editor-overrides.json');
function recordOverrides(E, plan, changes) {   // changes: [{kind, id, from, to}] (from / to = the item before / after, null = absent)
  const mine = changes.filter((c) => (c.kind === 'cut' || c.kind === 'card') && JSON.stringify(c.from) !== JSON.stringify(c.to));
  if (!mine.length || !(plan.built_by || isFile(overridesFile(E)))) return;
  const o = store.readJson(overridesFile(E)) || {}; o.version = 1; o.about = 'Changes made in Launchpad\'s editor, by cut id. The plan build script merges them last; delete an entry to give that cut back to the edit files.';
  o.cuts ||= {}; o.added ||= {}; o.deleted ||= []; o.cards ||= {};
  for (const c of mine) {
    if (c.kind === 'card') { if (c.from && c.to) { const s = (o.cards[c.id] ||= {}); for (const k of new Set([...Object.keys(c.from), ...Object.keys(c.to)])) if (JSON.stringify(c.from[k]) !== JSON.stringify(c.to[k])) s[k] = c.to[k] === undefined ? null : c.to[k]; } continue; }
    if (!c.from) { if (o.deleted.includes(c.id)) o.deleted = o.deleted.filter((x) => x !== c.id); else o.added[c.id] = c.to; }           // added (or a deleted built cut brought back: keep it whole)
    else if (!c.to) { if (o.added[c.id]) delete o.added[c.id]; else o.deleted.push(c.id); }   // its field changes stay on record: an undo brings the cut back as it was
    else if (o.added[c.id]) o.added[c.id] = c.to;
    else { const s = (o.cuts[c.id] ||= {}); for (const k of new Set([...Object.keys(c.from), ...Object.keys(c.to)])) if (JSON.stringify(c.from[k]) !== JSON.stringify(c.to[k])) s[k] = c.to[k] === undefined ? null : c.to[k]; }
  }
  o.updated = new Date().toISOString(); store.writeJson(overridesFile(E), o);
}
/** The block a plan build script runs just before it writes the plan (`plan`, `OUT`, `fs`, `path` are the script's own). */
export const OVERRIDES_MERGE = `// Launchpad editor: the creator's timeline changes (editor-overrides.json beside the plan), merged last so a rebuild keeps them
{ const f = path.join(path.dirname(OUT), 'editor-overrides.json'); if (fs.existsSync(f)) { const o = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\\uFEFF/, '')), put = (c, s) => { for (const k in s) { if (s[k] === null) delete c[k]; else c[k] = s[k]; } }, gone = new Set(o.deleted || []);
  let n = 0; plan.cuts = plan.cuts.filter((c) => !gone.has(c.id)); const by = new Map(plan.cuts.map((c) => [c.id, c]));
  for (const id in o.cuts || {}) { if (by.has(id)) { put(by.get(id), o.cuts[id]); n++; } }
  for (const id in o.added || {}) if (!by.has(id)) { plan.cuts.push(o.added[id]); n++; }
  for (const k of plan.chapter_cards || []) if ((o.cards || {})[k.id]) { put(k, o.cards[k.id]); n++; }
  plan.cuts.sort((a, b) => a.start_s - b.start_s); plan.editor_overrides = { file: 'editor-overrides.json', applied: n, deleted: gone.size };
  console.log('  editor overrides: ' + n + ' applied, ' + gone.size + ' cut(s) deleted (' + f + ')'); } }`;

// ---------- the sound as clips ----------
// A video with animation/audio-timeline.json (schema canvas-player/audio-timeline@1: written by the video's generator, mixed live by the player) shows its
// sound as clips on its four audio tracks. The editor never writes that file. A change goes to audio-overrides.json beside the plan
// ({clips: {id: {field: value | null}}, deleted: [ids], added: {id: {track, ...clip}}, tracks: {id: {gain_db, mute}}}, merged last by the generator),
// then the generator runs again (animation/scripts/make-audio-timeline.cjs, which takes the video's rebuild lock). Until it has, the timeline shows the
// change from the overrides themselves; a step that takes an override away (an undo) leaves a "pin" with what the clip was, until the next run.
const AFIELDS = { gain_db: [-60, 24], fade_in_s: [0, 600], fade_out_s: [0, 600], pan: [-1, 1] }, EDGE_FADE = 0.01, MIN_ACLIP = 0.02, NARR_MIN = 0.35;   // NARR_MIN: no ripple leaves a narration piece shorter
const audioFile = (E) => E.audioFile || path.join(E.app, 'audio-timeline.json');
const aovFile = (E) => path.join(path.dirname(E.planFile), 'audio-overrides.json');
/** The clip list's own generator (its generated_by, a script inside the video folder), else animation/scripts/make-audio-timeline.cjs. */
const audioGen = (E) => { const g = audioBase(E)?.generated_by; if (typeof g === 'string' && /\.c?js$/i.test(g)) { const f = path.resolve(E.root, g); if (inside(E.root, f) && isFile(f)) return f; } return path.join(E.app, 'scripts', 'make-audio-timeline.cjs'); };
const q6 = (x) => Math.round(Number(x) * 1e6) / 1e6;
const aend = (c) => q6(+c.start_s + (+c.out_s - +c.in_s));
const audioDocs = new Map();   // file -> { sig, doc }
/** The generated clip list as it is on disk (cached by size and time), or null: no file, another schema, or an edit with no video. */
function audioBase(E, plan) {
  if (E.kind==='own' && !E.cfg.audioTimeline) {
    const sources={}, clips=[];
    for(const cut of (plan || planDoc(E).data).cuts || []){
      const f=spec(cut), g=cut.game_audio;
      if(!g || !f.src) continue;
      const url=f.src+'.flac', file=path.resolve(E.app,url);
      if(!isFile(file)) continue;
      const src='source-'+sha(url).slice(0,12), offset=+g.from_s||0;
      sources[src]={path:file,url,channels:2};
      const start=Math.max(0,(+f.in_s||0)+offset);
      clips.push({id:'G-'+cut.id,src,start_s:+cut.start_s+offset,in_s:start,out_s:start+g.to_s-offset,
        gain_db:+g.gain_db||0,link:{cut:cut.id,offset_s:offset}});
    }
    return {schema:'canvas-player/audio-timeline@1',sample_rate:48000,sources,tracks:[
      {id:'game',label:'Clip audio',gain_db:0,envelopes:[],clips},
      {id:'music',label:'Music',gain_db:0,envelopes:[],clips:[]}]};
  }
  const f = audioFile(E); let st; try { st = fs.statSync(f); } catch { return null; }
  const sig = st.mtimeMs + ':' + st.size, hit = audioDocs.get(f); if (hit?.sig === sig) return hit.doc;
  let doc; try { doc = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return hit?.doc || null; }   // being rewritten: the last good one
  if (!/^canvas-player\/audio-timeline@1$/.test(doc?.schema || '') || !Array.isArray(doc.tracks)) doc = null;
  if (doc) {   // the written list plays the processed copies (voice effects): here every clip is on its own file again
    for (const t of doc.tracks) for (const c of t.clips || []) if (c?.dry_src) { c.src = c.dry_src; delete c.dry_src; }
    for (const k of Object.keys(doc.sources || {})) if (k.startsWith('fx:')) delete doc.sources[k];
  }
  audioDocs.set(f, { sig, doc }); return doc;
}
const aovDoc = (E) => loadDoc(aovFile(E), () => ({}));
/** audio-overrides.json as records, one per clip or track: {id, ...fields, '~deleted'?: true, '~added'?: {track, ...clip}}; a track's is "track:<id>". */
function aovRecords(doc) {
  if (doc.records) return doc.records;
  const o = doc.data && typeof doc.data === 'object' && !Array.isArray(doc.data) ? doc.data : {}, out = new Map(), rec = (id) => { if (!out.has(id)) out.set(id, { id }); return out.get(id); };
  for (const [id, s] of Object.entries(o.clips || {})) if (s && typeof s === 'object') Object.assign(rec(id), s, { id });
  for (const id of Array.isArray(o.deleted) ? o.deleted : []) rec(String(id))['~deleted'] = true;
  for (const [id, c] of Object.entries(o.added || {})) if (c && typeof c === 'object') rec(id)['~added'] = c;
  for (const [t, s] of Object.entries(o.tracks || {})) if (s && typeof s === 'object') Object.assign(rec('track:' + t), s, { id: 'track:' + t });
  return (doc.records = [...out.values()]);
}
/** The records back into the file's shape, in id order (its other keys kept). */
function aovWrite(doc) {
  if (!doc.records) return;
  const clips = {}, deleted = [], added = {}, tracks = {};
  for (const r of [...doc.records].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))) {
    const { id, '~deleted': del, '~added': add, ...f } = r;
    if (id.startsWith('track:')) { if (Object.keys(f).length) tracks[id.slice(6)] = f; continue; }
    if (add) { added[id] = add; continue; }
    if (Object.keys(f).length) clips[id] = f;
    if (del) deleted.push(id);
  }
  const o = doc.data && typeof doc.data === 'object' && !Array.isArray(doc.data) ? doc.data : {};
  doc.data = { about: 'Changes made in Launchpad\'s editor to the sound clips, by clip id; the audio timeline generator merges them last. Delete an entry to give that clip back to the generator.', ...o, clips, deleted, added, tracks };
}
// pins: what a step left on screen until the generator has run again (edit id -> Map(clip id | "track:<id>" -> { p: {gone} | {full: clip} | {fields}, at }))
const apins = new Map(); let pinClock = 0;
/** What the display needs, until the generator runs, when a record goes from `from` to `to` (`view`: the clip or track as it is after). */
function pinOf(from, to, view) {
  from ||= {}; to ||= {};
  if (from['~added'] && !to['~added']) return { gone: true };                      // a piece the editor added goes: the generated list may hold it
  if (from['~deleted'] && !to['~deleted']) return view ? { full: view } : null;    // a deleted clip comes back: the generated list lacks it
  const f = {}; for (const k in from) if (k !== 'id' && k[0] !== '~' && !(k in to)) f[k] = view && view[k] !== undefined ? view[k] : null;
  return Object.keys(f).length ? { fields: f } : null;
}
const aview = (c, track, extra) => ({ ...c, track, end_s: aend(c), ...extra });
/** The sound as the timeline shows it: the generated list, the overrides on top, then the pins. { base, sr, tracks, byId, ids }.
 *  A sound clip linked to a cut ({cut, offset_s}) starts offset_s after the cut as the plan has it now (the model's rule; the generator places it the same); a start the editor gives it becomes its offset. */
function audioState(E, recs, plan = null) {
  let base = audioBase(E,plan); if (!base) return null;
  { const extra = recs.filter((r) => r.id.startsWith('track:') && r.added && !base.tracks.some((t) => 'track:' + t.id === r.id)).map((r) => ({ id: r.id.slice(6), label: r.label || r.id.slice(6), gain_db: 0, envelopes: [], clips: [] }));
    if (extra.length) base = { ...base, tracks: [...base.tracks, ...extra] }; }   // tracks added in the editor (track_add), until the generator has them too
  const R = new Map(recs.map((r) => [r.id, r])), P = apins.get(E.id), tracks = [], byId = new Map(), ids = new Set(recs.map((r) => r.id)), sr = +base.sample_rate || 48000;
  const cutAt = new Map((plan?.cuts || []).map((k) => [String(k.id), +k.start_s]));
  // Follow the source interval specified on the cut, including J/L edits.
  const gameSpan = cut => {
    const start = +cut.start_s + +cut.game_audio.from_s;
    const end = +cut.start_s + +cut.game_audio.to_s;
    return end - start >= 0.05 ? [start,end] : null;
  };
  /** a linked audio clip c (its file holds the source from source_s[0] - in_s) laid out for the cut as it is now; null when nothing of it plays */
  const gameShape = (c, cut) => {
    // any speed: the file plays the source at the speed it was made at (link.speed), so it is laid out like a speed-1 one with source time = file time × speed
    //
    const k = +(cut.speed ?? 1), ks = +(c.link?.speed ?? 1); if (!Array.isArray(c.link?.source_s) || !(k > 0) || Math.abs(k - ks) > 1e-6) return c;   // made at another speed than the cut has now: as the generator made it
    const sp = gameSpan(cut); if (!sp) return null; let [t0, t1] = sp;
    const cl = cut.clip && typeof cut.clip === 'object' ? cut.clip : {}, cs = +cut.start_s;
    const sIn = cut.source_id && cl.src_id === cut.source_id && cl.start_s != null && cut.in_s != null ? +cl.start_s + +cut.in_s : cut.source_id ? +cut.source_in_s : +(cut.in_s || 0);
    const f0 = +c.link.source_s[0] - +c.in_s * k, flen = (+base.sources?.[c.src]?.frames || 0) / sr || Infinity;   // f0: the source second at file second 0
    let inn = (sIn + (t0 - cs) * k - f0) / k; if (inn < 0) { t0 -= inn; inn = 0; }
    if (inn + (t1 - t0) > flen) t1 = t0 + (flen - inn);
    if (t1 - t0 < 0.05) return null;
    const s0 = f0 + inn * k;
    return { ...c, start_s: q6(t0), in_s: q6(inn), out_s: q6(inn + (t1 - t0)), link: { ...c.link, offset_s: q6(t0 - cs), source_s: [q6(s0), q6(s0 + (t1 - t0) * k)] } };
  };
  const gameOf = plan?.cuts ? new Map(plan.cuts.filter((k) => k.mode === 'footage').map((k) => [String(k.id), k.game_audio ? k : null])) : null;   // a footage cut -> itself while it has game_audio, null when it lost it
  const pinned = (id, c) => { const p = P?.get(id)?.p; if (!p) return c; if (p.gone) return null; if (p.full) return { ...p.full }; if (!c) return null; const x = { ...c }; for (const k in p.fields) { if (p.fields[k] === null) delete x[k]; else x[k] = p.fields[k]; } return x; };
  // a sound clip linked to a cut (link {cut, offset_s}) sits offset_s after that cut as the plan has it now: the model's rule, applied again to what a pin shows
  const place = (c) => { const L = c?.link, a = L && L.cut != null && Number.isFinite(+L.offset_s) ? cutAt.get(String(L.cut)) : undefined; if (a !== undefined) return { ...c, start_s: Math.round((a + +L.offset_s) * sr) / sr, follows: true }; if (!c?.follows) return c; const { follows, ...x } = c; return x; };
  // 1. the clip list as its generator writes it with these overrides merged last (its apply_overrides: deleted, clip fields, added, track gain and mute)
  const merged = { ...base, tracks: [] }, own = new Map();
  for (const t of base.tracks) {
    if (!t?.id) continue;
    const clips = [], here = new Set();
    for (const c0 of t.clips || []) {
      if (!c0?.id) continue; here.add(c0.id); ids.add(c0.id);
      const r = R.get(c0.id);
      if (r?.['~added']) { const { track, ...a } = r['~added']; clips.push({ ...a, id: c0.id }); own.set(c0.id, { own: true, added: true }); continue; }
      if (r?.['~deleted']) continue;
      const m = { ...c0 }; let o = false;
      if (r) for (const k in r) if (k !== 'id' && k[0] !== '~') { o = true; if (r[k] === null) delete m[k]; else m[k] = r[k]; }
      if (r && r.start_s != null && !('link' in r) && m.link?.cut != null && Number.isFinite(+m.link.offset_s) && cutAt.has(String(m.link.cut))) m.link = { ...m.link, offset_s: q6(+r.start_s - cutAt.get(String(m.link.cut))) };   // a start override on a linked clip: it stays linked at that offset (the generator does the same)
      clips.push(m); if (o) own.set(c0.id, { own: true });
    }
    for (const r of recs) if (r['~added']?.track === t.id && !here.has(r.id)) { const { track, ...a } = r['~added']; clips.push({ ...a, id: r.id }); own.set(r.id, { own: true, added: true }); }
    merged.tracks.push({ ...t, clips });
  }
  // 2. read by the shared model: every clip on its track, linked ones placed from their cut
  const seq = model().build({ plan: plan || {}, audio: merged }), keyOf = new Map(seq.tracks.filter((t) => t.kind === 'audio').map((t) => [t.id, t.key]));
  for (const t of base.tracks) {
    if (!t?.id) continue;
    const tr = { ...t, ...(R.get('track:' + t.id) || {}) }, tv = pinned('track:' + t.id, { gain_db: +tr.gain_db || 0, mute: !!tr.mute, voice_fx: tr.voice_fx || null });
    tracks.push({ id: 'a:' + t.id, key: t.id, label: t.label || t.id, gain_db: +tv.gain_db || 0, mute: !!tv.mute, voice_fx: tv.voice_fx || null, envelopes: (t.envelopes || []).map((e) => ({ id: e.id, label: e.label })) });
  }
  for (const k of seq.clips) {
    if (k.kind !== 'audio' || !k.rec) continue;
    const key = keyOf.get(k.track); if (!key) continue;
    let c = aview({ ...k.rec, start_s: k.start_s }, key, { ...own.get(k.id), ...(k.link ? { follows: true } : {}) });
    c = pinned(k.id, c); if (!c) continue; c = place(c);
    if (key === 'game' && c.follows && !own.get(k.id)?.added && c.link?.cut != null && gameOf) {   // a cut's own clip audio: reshaped from the cut as it is now (a trim, split or ripple plays at once; the generator remakes its level later)
      const cut = gameOf.get(String(c.link.cut)); if (cut === null) continue;
      if (cut) { c = gameShape(c, cut); if (!c) continue; }
    }
    byId.set(k.id, aview(c, key));
  }
  if (gameOf) for (const cut of gameOf.values()) {   // a cut with game_audio and no sound yet (the right half of a split): from a file of the same source that holds its span
    if (!cut || byId.has('G-' + cut.id) || R.get('G-' + cut.id)?.['~deleted']) continue;   // a deleted one stays deleted
    for (const g of byId.values()) {
      if (g.track !== 'game' || !g.follows || g.added || !String(g.src).startsWith('game:')) continue;
      const o = gameOf.get(String(g.link?.cut)); if (!o || (o.source_id || o.src) !== (cut.source_id || cut.src) || Math.abs(+(g.link?.speed ?? 1) - +(cut.speed ?? 1)) > 1e-6) continue;   // a file made at this cut's speed
      const c = gameShape({ ...g, id: 'G-' + cut.id, label: cut.id, link: { ...g.link, cut: cut.id } }, cut);
      const want = gameSpan(cut); if (c && want && (want[1] - want[0]) - (aend(c) - c.start_s) < 0.05) { byId.set(c.id, aview(c, 'game', { follows: true })); ids.add(c.id); break; }   // its whole span is in that file
    }
  }
  if (P) for (const [id, { p }] of P) if (p.full && !byId.has(id) && tracks.some((t) => t.key === p.full.track)) byId.set(id, aview(place(p.full), p.full.track));   // back from a delete, before the generator has it again
  return { base, sr, tracks, byId, ids };
}
/** The source file of a clip: its page-relative url inside the video folder (the mapped media folder for heavy files), else its path inside the video's folders. */
export function audioSource(E, srcId) {
  let s = audioBase(E)?.sources?.[srcId]; if (!s && String(srcId).startsWith('add:')) { try { s = aovDoc(E).data?.sources?.[srcId]; } catch { /* unreadable overrides */ } }   // a file audio_add brought in: in the overrides until the generator has it
  if (!s) return null;
  if (s.url) { const f = path.resolve(E.app, String(s.url)); if (inside(E.root, f)) { const g = media(f); if (E.roots.some(root => inside(root,g)) && isFile(g)) return g; } }
  if (s.path) { const f = path.resolve(media(String(s.path))); if (E.roots.some(root => inside(root,f)) && isFile(f)) return f; }
  return null;
}
// ---------- voice effects (voicefx.mjs) ----------
// A track's voice_fx {preset, amount}, or a clip's own ({preset: 'off'}: none), plays the clip from a processed copy of its file in <mapped media folder>/audio-clips/fx.
// The written clip list names that copy at once; the live mix gets it when it is made (the dry sound until then); an export waits for it (voiceReady).
const fxErrors = new Map();   // processed file -> why it could not be made
const fxOf = (c, tr) => { try { return voicefx.clean(c.voice_fx || tr?.voice_fx); } catch { return null; } };
/** The processed copies the sound needs now: { of(clip, track) -> plan | null, all: [plans] }. */
function fxPlans(E) {
  const seen = new Map(), dir = mapped(path.join(E.root, 'audio-clips', 'fx'));
  return { all: () => [...seen.values()].filter(Boolean), of(c, tr) {
    const fx = fxOf(c, tr); if (!fx) return null; const k = JSON.stringify([c.src, fx]); if (seen.has(k)) return seen.get(k);
    let p = null; const file = audioSource(E, c.src);
    if (file) try { let s = audioBase(E)?.sources?.[c.src]; if (!s) s = aovDoc(E).data?.sources?.[c.src]; p = voicefx.plan({ file, scale: s?.scale, dir }, fx);
      const url = fwd(path.relative(E.app, path.join(E.root, 'audio-clips', 'fx', path.basename(p.file)))); p.id = `fx:${fx.preset}-${fx.amount}:${c.src}`; p.source = { path: fwd(p.file), url, frames: s?.frames, channels: s?.channels, of: fwd(file), voice_fx: fx }; } catch { p = null; }
    seen.set(k, p); return p;
  } };
}
function fxMake(E, plans) {
  for (const p of plans) { if (p.ready || fxErrors.has(p.file)) continue; const id = E.id;
    voicefx.make(p).then(() => fxErrors.delete(p.file), (err) => { fxErrors.set(p.file, String(err?.message || err)); console.error('[launchpad editor] voice effect:', err?.message || err); }).finally(() => { cache.delete(id); changedNow(id); }); }
}
/** Before an export: every processed copy the sound plays is there (made now when it is missing). */
export async function voiceReady(id) {
  const E = get(id); if (!audioBase(E)) return;
  const au = audioState(E, aovRecords(aovDoc(E)), planDoc(E).data), F = fxPlans(E); for (const c of au.byId.values()) F.of(c, au.tracks.find((t) => t.key === c.track));
  try { for (const p of F.all()) if (!p.ready) { await voicefx.make(p); fxErrors.delete(p.file); } } catch (err) { throw httpError(500, 'The voice effect could not be made: ' + err.message); }
}
// after every change (debounced): the timeline's sound is written as the clip list
const regens = new Map();   // edit id -> { seq, child, state: waiting | running | ok | failed, error, at, took_s }
function scheduleRegen(E) {
  if(E.kind==='own') return; // Standalone mixes are derived directly from the current cuts.
  if (!audioBase(E)) return;
  let r = regens.get(E.id); if (!r) regens.set(E.id, (r = { seq: 0, state: 'idle' }));
  r.seq++; if (!r.child) r.state = 'waiting'; clearTimeout(r.timer); r.timer = setTimeout(() => startRegen(E.id), 300); r.timer.unref?.();
}
function startRegen(id) {   // writes the timeline's sound clips (audioLive: the list + the editor's changes + pins) as the clip list the player and the export read
  const r = regens.get(id); if (!r) return;
  let E; try { cache.delete(id); E = get(id); } catch { return; }
  const upTo = pinClock, t0 = Date.now();
  try {
    const live = audioLive(id, true); if (!live) return;
    const { live: _l, live_rev: _r, ...doc } = live, sr = +doc.sample_rate || 48000;
    let end = +doc.duration_s || 0; for (const t of doc.tracks || []) for (const c of t.clips || []) end = Math.max(end, +c.start_s + (+c.out_s - +c.in_s));
    for (const k of (planDoc(E).data.cuts || [])) end = Math.max(end, +k.end_s || 0);   // as long as the timeline: the last clip, sound or picture
    doc.generated_at = new Date().toISOString(); doc.written_by = 'Launchpad editor (the timeline\'s sound clips as they play)';
    doc.duration_s = q6(end); doc.frames = Math.round(end * sr);
    doc.about = 'Times in master seconds (frame = round(t * sample_rate)). A clip plays source [in_s, out_s) from start_s, gain_db, linear or hann fades, pan (constant power); envelopes [t, dB] interpolate linearly in dB ([t, dB, "lin"]: linear in amplitude). '
      + 'Written by Launchpad\'s editor after every change: the timeline\'s sound exactly as it plays (the export renders it). Edit it in the editor, never this file.';
    writeAtomic(audioFile(E), JSON.stringify(doc, null, 1) + '\n');
    r.state = 'ok'; r.error = null;
  } catch (err) { r.state = 'failed'; r.error = String(err?.message || err).slice(0, 2000); console.error(`[launchpad editor] writing the sound clip list failed for ${id}: ${r.error}`); }
  r.at = new Date().toISOString(); r.took_s = Math.round((Date.now() - t0) / 100) / 10;
  const P = apins.get(id); if (P) for (const [k, v] of P) if (v.at <= upTo) P.delete(k);   // the written list has these changes now
  cache.delete(id); changedNow(id);
}
/** The clip list exactly as the timeline shows it now (audio-timeline@1), for the player's live mix: an edit sounds at once, the generator's file follows later.
 *  written: for the file (a voice effect's processed copy is named even while it is being made). */
export function audioLive(id, written = false) {
  const E = get(id); if (!audioBase(E)) return null;
  let doc = null; try { doc = aovDoc(E); } catch { /* unreadable overrides: the generated list */ }
  const au = audioState(E, doc ? aovRecords(doc) : [], planDoc(E).data); if (!au) return null;
  const all = [...au.byId.values()], F = fxPlans(E), fxs = {}, strip = ({ end_s, track, own, added, follows, ...c }) => {
    const p = F.of(c, au.tracks.find((x) => x.key === track)); if (!p || !(written || p.ready)) return c;
    fxs[p.id] = p.source; return { ...c, src: p.id, dry_src: c.src };
  };
  const out = { ...au.base, live: true, sources: { ...(au.base.sources || {}), ...(doc?.data?.sources || {}) },
    tracks: au.base.tracks.map((t) => { const tv = au.tracks.find((x) => x.key === t.id); return { ...t, gain_db: tv ? tv.gain_db : t.gain_db, mute: tv ? tv.mute : t.mute, voice_fx: tv?.voice_fx || undefined, clips: all.filter((c) => c.track === t.id).sort((a, b) => a.start_s - b.start_s).map(strip) }; }) };
  if(E.kind==='own') {
    for(const [id,source] of Object.entries(out.sources)) {
      if(source.url && /^footage\/[\w. -]+$/.test(source.url))
        out.sources[id]={...source,path:confined(E.root,path.resolve(E.app,source.url))};
    }
  }
  fxMake(E, F.all()); Object.assign(out.sources, fxs);
  out.live_rev = sha(JSON.stringify([out.tracks, out.sources])).slice(0, 16); return out;
}
/** The sound for the page and edit_inspect, or null when the video has no clip list. */
function audioDescribe(E, plan = null) {
  if (!audioBase(E)) return null;
  let doc = null, error = null; try { doc = aovDoc(E); } catch (err) { error = err.message; }
  const au = audioState(E, doc ? aovRecords(doc) : [], plan || planDoc(E).data); if (!au) return null;
  const r = regens.get(E.id), regen = r && r.state !== 'idle' ? { state: r.state, error: r.error || null, at: r.at || null, took_s: r.took_s ?? null } : null;
  const clips = [...au.byId.values()].sort((a, b) => a.start_s - b.start_s);
  const F = fxPlans(E); for (const c of clips) F.of(c, au.tracks.find((t) => t.key === c.track));
  const wait = F.all().filter((p) => !p.ready), bad = wait.find((p) => fxErrors.has(p.file)), voice = wait.length ? { pending: wait.filter((p) => !fxErrors.has(p.file)).length, error: bad ? fxErrors.get(bad.file) : null } : null;
  return {
    voice,
    file: fwd(audioFile(E)), overrides: fwd(aovFile(E)), overridesError: error, generated_at: au.base.generated_at || null, sample_rate: au.sr, generator: isFile(audioGen(E)) ? fwd(path.relative(E.root, audioGen(E))) : null,
    tracks: au.tracks, clips, sources: Object.fromEntries(Object.entries(au.base.sources || {}).map(([k, s]) => [k, { length_s: q4((+s.frames || 0) / au.sr), channels: s.channels }])), regen,
    rev: sha([au.base.generated_at, doc?.text || '', JSON.stringify([regen, voice]), [...(apins.get(E.id)?.keys() || [])].join()].join('|')).slice(0, 16),
  };
}

// ---------- commands ----------
let noteHook = null;
/** The app<->agent channel hooks in here: `fn({edit, note, change})` is called after a note is added, changed, reopened, done or deleted (change = the command's op). */
export function onNote(fn) { noteHook = fn; }
const MIN_NOTE_S = 1;
const nextNoteId = list => 'N' + String(list.reduce((m,x) => Math.max(m,+String(x.id).slice(1) || 0),0) + 1).padStart(3,'0');
// How an agent's work on a note went: only "done" closes it (green); "partly" / "not_done" keep it open as "Couldn't fully do it", waiting on him, with the
// agent's reason. Agents must say which; his own Mark done is "done".
export const RESULTS = ['done', 'partly', 'not_done'];
export const RESULT_RULE = 'result "done" only when every part of the request was done as asked; if any part couldn\'t be done, or you did something other than what was asked, "partly" or "not_done", and say in reply what is missing.';
const clearResult = (n) => { delete n.result; delete n.result_by; delete n.result_at; };
// Keep the timeline records in this process. A page can choose existing clip IDs,
// but never supplies a plan, media path, override or graphics record to paste.
const clipboard = new Map();
const copyLimit = 1000, clipboardLifetime = 2 * 60 * 60 * 1000;
function rememberClipboard(snapshot, token = crypto.randomUUID()) {
  while (clipboard.size >= 8) clipboard.delete(clipboard.keys().next().value);
  clipboard.set(token,{...snapshot,expires:Date.now()+clipboardLifetime});
  return {token,tracks:snapshot.tracks};
}
export function copyTimeline(id, selection) {
  return rememberClipboard(snapshotClips(id,selection));
}
function snapshotClips(id, selection) {
  const {ids = [], aids = []} = selection || {};
  if (!Array.isArray(ids) || !Array.isArray(aids) || ids.length + aids.length > copyLimit ||
      !(ids.length + aids.length) || ![...ids,...aids].every(k => typeof k === 'string' && k.length))
    throw httpError(400, 'Select between 1 and ' + copyLimit + ' clips to copy.');
  const E = get(id), plan = planDoc(E).data, gfx = gfxDoc(E).data;
  const clips = new Map(clipsOf(plan, gfx).map(k => [String(k.id),k]));
  const cuts = new Map((plan.cuts || []).map(k => [String(k.id),k]));
  const cards = new Map((plan.chapter_cards || []).map((k,i) => [cardId(k,i),k]));
  const graphics = new Map((gfx.entries || []).map(k => [String(k.id),k]));
  const copied = [], tracks = new Set();
  const add = (id, track, start, end, records) => {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !records.length)
      throw httpError(409, 'A selected clip is unavailable. Select the clips again.');
    copied.push({id,track,start,end,records});
    tracks.add(track);
  };
  // Both halves of a split screen belong to one cut. A card and its graphics
  // twin likewise share an ID, but each document needs its own record.
  for (const key of new Set(ids.map(k => String(clips.get(k)?.of ?? k)))) {
    const clip = clips.get(key);
    if (!clip) throw httpError(404, 'A selected picture is no longer on the timeline.');
    const parts = clip.track === 'gfx' ? [['card',cards.get(key)],['gfx',graphics.get(key)]] : [['cut',cuts.get(key)]];
    add(key,clip.track,clip.start_s,clip.end_s,parts.filter(([,v]) => v));
  }
  if (aids.length) {
    const audio = audioState(E,aovRecords(aovDoc(E)),plan);
    for (const key of new Set(aids)) {
      const a = audio?.byId.get(key);
      if (!a) throw httpError(404, 'A selected audio clip is no longer on the timeline.');
      // A standalone edit derives its original audio sources from the cuts.
      // Remember that reference even if the original cut is deleted later.
      const source = E.kind === 'own' && !E.cfg.audioTimeline ? audio.base.sources?.[a.src] : null;
      add(key,'a:' + a.track,a.start_s,a.end_s,[['aud',a,source]]);
    }
  }
  const data = JSON.stringify(copied);
  if (Buffer.byteLength(data) > 2 * 1024 * 1024) throw httpError(413,'Copy fewer clips at a time.');
  return {id,root:E.root,tracks:[...tracks],data};
}

// Validate the entire placement before creating a recovery draft or changing
// any documents. All offsets are relative to the earliest selected clip.
function preparePaste(id,c) {
  const snapshot = clipboard.get(c.token);
  if (!snapshot || snapshot.id !== id || snapshot.expires <= Date.now())
    throw httpError(409,'Copy clips from this timeline again before pasting.');
  if (!Number.isFinite(c.start_s) || c.start_s < 0 || (c.locked != null && !Array.isArray(c.locked)))
    throw httpError(400,'Choose a valid paste position.');
  const E = get(id);
  if (E.root !== snapshot.root) throw httpError(409,'The project location changed. Copy the clips again.');
  if (snapshot.note) return {note:clone(snapshot.note)};
  const rows = JSON.parse(snapshot.data), plan = planDoc(E).data, clips = clipsOf(plan,gfxDoc(E).data);
  const audio = rows.some(x => x.track.startsWith('a:')) ? audioState(E,aovRecords(aovDoc(E)),plan) : null;
  const lanes = tracksOf(E,clips,audio,plan.video_tracks).filter(t => t.kind !== 'audio' || t.clips);
  const dest = new Map(rows.map(x => [x.track,x.track]));
  if (c.track != null) {
    const target = lanes.find(t => t.id === c.track);
    if (!target) throw httpError(409,'Choose an available destination track.');
    const group = lanes.filter(t => t.kind === target.kind).map(t => t.id);
    const primary = [...dest.keys()].find(t => group.includes(t));
    if (!primary) throw httpError(409,'Choose the same type of track as the copied clips.');
    const offset = group.indexOf(c.track) - group.indexOf(primary);
    for (const key of dest.keys()) if (group.includes(key)) dest.set(key,group[group.indexOf(key) + offset]);
  }
  const occupied = [...clips,...[...(audio?.byId.values() || [])].map(a => ({track:'a:'+a.track,start_s:a.start_s,end_s:a.end_s}))];
  const fps = +E.cfg.fps || +plan.fps || 30, anchor = model().snap(c.start_s,fps);
  const first = Math.min(...rows.map(x => x.start));
  const shift = t => anchor + (+t - first);
  const ids = new Map(), aids = new Map(), starts = new Map();
  let end = 0;
  for (const x of rows) {
    const track = dest.get(x.track), lane = lanes.find(t => t.id === track);
    if (!lane || (!E.gfxFile && x.records.some(([kind]) => kind === 'gfx')))
      throw httpError(409,'There are not enough matching tracks for this selection.');
    if (c.locked?.includes(track)) throw httpError(409,lane.label + ' is locked.');
    const a = shift(x.start), b = shift(x.end);
    if (occupied.some(y => y.track === track && +y.start_s < b - 1e-6 && +y.end_s > a + 1e-6))
      throw httpError(409,'Pasting would overlap a clip on ' + lane.label + '. Choose an empty stretch.');
    end = Math.max(end,b);
    const sound = lane.kind === 'audio';
    // Keep a moved picture's identity for custom graphics and external references.
    // Undoing the cut or pasting again must never replace an existing item.
    const reuse = !sound && snapshot.cut && !clips.some(other => other.id === x.id);
    (sound ? aids : ids).set(x.id,reuse ? x.id : (sound ? 'A-' : 'C-') + crypto.randomUUID());
    if (!sound) starts.set(x.id,a);
  }
  if (!Number.isSafeInteger(Math.ceil(end * fps)) || (E.kind !== 'own' && end > planDuration(E,plan) + 1e-6))
    throw httpError(409,'The selection extends past the end of this timeline.');
  const parts = [];
  for (const x of rows) for (const [kind,item,source] of x.records) {
    const track = dest.get(x.track);
    item.start_s = shift(item.start_s);
    if (kind === 'aud') {
      item.id = aids.get(x.id);
      item.track = track.slice(2);
      if (item.link) {
        const {cut,slot,offset_s,was_cut,was_slot,sync_s0,...rest} = item.link;
        const parent = String(cut ?? slot);
        item.link = rest;
        if (ids.has(parent)) {
          if (cut != null) Object.assign(rest,{cut:ids.get(parent),offset_s:q6(item.start_s - starts.get(parent)),sync_s0});
          else rest.slot = ids.get(parent);
        }
        if (!Object.keys(rest).length) delete item.link;
      }
    } else {
      item.id = ids.get(x.id);
      item.end_s = shift(item.end_s);
      if (kind === 'cut') {
        item.track = Number(track.slice(1));
        // The copied audio has its own override. Do not synthesize it twice.
        delete item.game_audio;
      }
      for (const beat of Array.isArray(item.beats) ? item.beats : []) if (Number.isFinite(beat?.at)) beat.at = shift(beat.at);
      if (item.pin) {
        const ref = (item.pin.kind === 'aud' ? aids : ids).get(String(item.pin.clip));
        if (ref) item.pin.clip = ref;
        else delete item.pin;
      }
    }
    parts.push({kind,item,source});
  }
  return {parts,end,ids:[...ids.values()],aids:[...aids.values()]};
}

export const COMMANDS = {
  cut: 'Cut a selection into the timeline clipboard: {ids?, aids?, locked?} or {note}. Run alone. Returns a paste token.',
  paste: 'Paste a selection copied in this timeline: {token, start_s, track?, locked?}. Run this command alone.',
  pin: 'Pin a graphic to a clip under its start (a footage cut or a sound clip): {clip, to: clip id | null}. It keeps to that moment of the clip: moving, trimming or splitting the clip takes it along; moving the graphic by hand pins it to its new moment. The moment cut away or the clip deleted: the pin is dropped, the graphic stays. to null unpins.',
  move: 'Move a clip: {clip, start_s, track?, linked?} (track: "v1", "v2", ... for footage). Keeps its length. Its linked sound moves with it; linked: false moves the picture alone (the sound stays, still linked).',
  trim: 'Trim a clip: {clip, start_s?, end_s?, mode?}. Trimming the start of footage moves in_s with it, so the picture stays where it was. mode "ripple" (one side): the later clips on the sync-locked tracks, the sound and the notes move by the change, as a ripple trim does.',
  roll: 'Roll an edit point: {clip, side: "end" | "start", to_s}: the clip\'s end (or start) and the touching neighbour\'s start (or end) move together; footage in_s follows. Nothing else moves.',
  slide: 'Slide a cut between its neighbours: {clip, start_s}: it keeps its length and content; the clip before it ends, and the one after it starts, where it now does.',
  place: 'Insert or overwrite from the source viewer: {src, in_s?, out_s | duration_s, at_s, insert: true | false, track?: "v1" ... (default the targeted video track), speed?, shows?, audio?: true | false}. audio true, or (left out) the clip audio track targeted: the clip\'s own sound comes along on the clip audio track, linked (game_audio); false: the picture alone. insert: everything on the sync-locked tracks (and that track) at and after at_s moves later by its length, a clip across at_s is split; overwrite: what is under it on that track is trimmed, split or removed.',
  ripple: 'One ripple for the whole timeline (a time map): {edits: [{at_s, len_s}], tracks?: ["v1", "gfx", "a:music", ...], except?: [clip ids], notes?: false} (seconds before the change; len_s > 0 = time inserted at at_s, < 0 = the stretch at_s .. at_s + |len_s| removed). Every clip on the sync-locked tracks (default), the sound and the notes move; a clip across the point is cut there (footage split, a graphic grows or shrinks). The narration is cut only between words, and an insert inside a word moves to the nearest gap.',
  remove: 'Take a stretch out of the video and close the gap: {from_s, to_s, except?: [clip ids]}. THE way to drop a segment. Pictures, graphics, narration, music, sound and notes on the sync-locked tracks go together and everything after moves up; nothing else changes (a ripple with one negative edit).',
  chapter_add: 'Start a chapter: {title, start_s}. The chapter there now ends at start_s. No clip moves.',
  chapter_set: 'Rename a chapter or move its start: {id, title?, start_s?} (ids: scenes in edit_inspect). The chapter before it ends where it starts. No clip moves.',
  chapter_delete: 'Delete a chapter mark: {id}. Its time joins the chapter before it (the first one: the next). No clip is touched.',
  slip: 'Slip footage inside its clip: {clip, in_s} (the media second shown at the clip start).',
  split: 'Razor: {clip, at_s} cuts a footage clip in two at that master second.',
  add: 'Add a footage cut: {src, start_s, end_s | duration_s, in_s?, speed?, track?, fields?, shows?, audio?: true} (audio true: its own sound comes along on the clip audio track, linked, as place does). src is page-relative ("footage/x.mp4") or an absolute file. With track "gfx": an overlay slot in the motion-graphics plan {track: "gfx", start_s, end_s, describe, phrase?, kind?} (planned; the graphics agent draws it).',
  replace: 'Put other footage in a clip, same place and length: {clip, src, in_s?, speed?, shows?} (src as for add; in_s = the media second at the clip start).',
  delete: 'Delete a clip: {clip, linked?}. Its linked sound goes with it; linked: false deletes the picture alone (the sound stays, unlinked).',
  link: 'Link sound clips to a picture clip: {clip, audio: [sound clip ids]}: they move and delete with it (to a cut: at their offset from its start).',
  unlink: 'Unlink sound from its picture: {audio: [sound clip ids]} or {clip} (all of its sound). Each stays where it is.',
  set: 'Set fields of a clip: {clip, fields: {crop, zoom, push, pos, scale, opacity, fit, speed, shows, blur, color, ...}} (color: {bright, contrast, sat: 1 = as shot, 0..3; hue: degrees -180..180; gray, sepia, invert: 0..1}, the whole cut; speed: the clip keeps the same stretch of footage and gets shorter or longer from its start, as Premiere\'s Speed/Duration: nothing after it moves, a longer one stops at the next clip) (null removes a field). Transform: crop {x,y,w,h} 0..1, zoom, push, pos [dx,dy] fractions of the frame, scale, opacity 0..1. Blur boxes (hide gore): blur [{keys: [{t, x, y, w, h}, ...], strength?}] on a footage clip: t = seconds into the clip, x / y / w / h = fractions 0..1 of the output frame, linear between keys (held before the first and after the last), strength 1 = 32 px cells at 1080p (0.25..4); a strong pixelate + blur, soft edge outside the box, the same in the player and the export.',
  marker_add: 'Add a note for the editing agent: {start_s, end_s?, text}.',
  marker_set: 'Change a note: {id, text?, start_s?, end_s?}.',
  marker_done: 'Finish a note: {id, reply, result} (the reply is also the last message of its thread). ' + 'Give ' + 'result: "done" only when every part of the request was done as asked (the note turns green); "partly" or "not_done" when any part couldn\'t be done, or you did something other than what was asked: say in reply what is missing, and the note stays open for the creator as "Couldn\'t fully do it". Required from an agent.',
  marker_say: 'Add a message to a note\'s thread without closing it: {id, text}. A message from the creator reopens a done note.',
  marker_reopen: 'Reopen a done note: {id}.',
  marker_delete: 'Delete a note: {id}.',
  notes_ripple: 'Move the notes as a ripple edit moves the timeline: {at_s, len_s} or {edits: [{at_s, len_s}, ...]} (seconds before the change; len_s > 0 = time inserted at at_s, < 0 = the stretch at_s .. at_s + |len_s| removed), notes?: [ids] (default all). Launchpad\'s ripple delete and trim send it with their clip moves; a rebuilt plan needs nothing, the notes follow its narration.',
  notes_checked: 'Clear the "notes can\'t follow the timeline" warning: {}.',
  track: 'A track\'s switches, delete nothing: {track: "v1" | "v2" | "gfx" | "a:music" ..., on?, sync_lock?, targeted?}. on: preview eye / speaker. sync_lock (default on for every track): ripple edits move its clips. targeted (default V1 and the clip audio): where insert and overwrite put a source clip.',
  audio_move: 'Sound clips (a video with animation/audio-timeline.json; ids as edit_inspect lists them, e.g. "N-3.2", "M-01", "S-E01@0.2-pop_soft", "G-C00-c002"). Every audio_* change goes to audio-overrides.json and the clip list is generated again. Move: {clip, start_s, track?: another sound track (narration, music, sfx, game); a generated clip comes back there as an added copy with a new id, the result names it; a cut\'s own clip audio stays on game until unlinked}. A footage cut\'s clip audio and a graphic\'s SFX move with their picture by themselves.',
  audio_trim: 'Trim a sound clip: {clip, start_s?, end_s?} (master seconds). Trimming the start moves its in point with it, so the sound stays where it was. On a sound linked to a cut this is a J/L cut: the sound may start before or end after its picture (a cut\'s clip audio: the cut\'s game_audio span changes and the sound is made again).',
  audio_slip: 'Slip the sound inside its clip: {clip, in_s} (the source second at the clip start; its length stays).',
  audio_split: 'Cut a sound clip in two: {clip, at_s}.',
  // audio_recover {cut, src, file_s0, s0, speed?}: the file from POST /cut-sound {cut, speed?}; a clip at another speed gets its sound stretched to it (pitch follows the speed, as Premiere does by default)
  audio_restore_game: 'Restore a generated linked audio clip to its original cut using a saved audio timeline record: {clip: cut id, record: original linked audio record}.',
  audio_set: 'Set fields of a sound clip: {clip, fields: {gain_db, fade_in_s, fade_out_s, fade_shape: "linear" | "hann", pan -1..1, mute: true | false, label, voice_fx: {preset: "warm" | "podcast" | "radio" | "off", amount 0.1..1.5}}} (null removes a field; voice_fx null: as its track).',
  audio_delete: 'Delete a sound clip: {clip}.',
  audio_detach: 'Make a cut\'s own clip audio (G-<cut>) a sound clip of its own, still linked to the cut: {clip, src, file_s0, start_s?, end_s?} (src: a FLAC of the cut\'s source made by POST /api/editor/<id>/cut-sound, which also gives file_s0, the source second at the file\'s start). Same place, gain and fades; start_s / end_s trim it in the same step, so it can reach past its picture or a narration pause (up to the source\'s start or end); the cut no longer makes its own sound. The editor does this by itself when a clip audio\'s edge is dragged outwards.',
  audio_recover: 'Give a picture clip the sound of its own footage back, as a sound clip linked to it, in step with the picture (any video clip whose file has sound, on any video track): {cut, src, file_s0, s0, track?} (src/file_s0/s0 from POST /api/editor/:id/cut-sound {cut}). Track: the one given, else the footage-sound track (Clip audio when there is one), else the first track that is not narration, music or SFX, else SFX. Level: the median of the clips already on that track.',
  audio_sync: 'Put a detached sound back in step with its picture: {clip} (a clip made by audio_detach). Its in point is set so it plays what the cut shows at that moment (start and length stay), and it is linked to the cut again.',
  audio_add: 'A new sound clip from a file (e.g. a narration retake): {src: absolute path of any sound or video file inside the video folder or its mapped media folder (a WAV is made from it when it is not a PCM WAV or FLAC at the clip list\'s rate), track: "narration" | "music" | "sfx" | "game", start_s, in_s? (default 0), out_s? (default the file\'s end), gain_db?, label?}. Goes to audio-overrides.json (added + sources) as clip A-<n>: the live mix plays it, the export\'s master and that track\'s stem include it; audio_move / trim / slip / set / delete work on it.',
  track_add: 'A new empty track: {kind: "video" | "audio", label?}. Video: one more V track on top (plan video_tracks). Audio: a sound track under the others (audio-overrides.json tracks {id: {added: true, label}}; the generator and the export mix it like the others).',
  audio_track: 'A sound track\'s gain, mute and voice effect, in the mix and the export: {track: "narration" | "music" | "sfx" | "game", gain_db?, mute?, voice_fx?: {preset: "warm" | "podcast" | "radio", amount? 0.1..1.5 (default 1)} | null}. voice_fx: how the voice sounds (warm: light; podcast: close to the microphone; radio: strong), non-destructive, same loudness and timing; null takes it off.',
  audio_ripple: 'Sync-lock: shift the sound clips as a ripple edit shifts the timeline: {at_s, len_s} or {edits: [{at_s, len_s}, ...]} (as notes_ripple: len_s > 0 = time inserted at at_s, < 0 = the stretch removed), tracks?: ["music", ...] (default all four). A clip across the edit point is cut there. Launchpad\'s ripple delete and trim send it with notes_ripple.',
};
const need = (c, ...keys) => { for (const k of keys) if (c[k] === undefined || c[k] === null || c[k] === '') throw httpError(400, `${c.op}: "${k}" is required. ${COMMANDS[c.op]}`); };
const num = (c, k) => { const v = Number(c[k]); if (!Number.isFinite(v)) throw httpError(400, `${c.op}: "${k}" must be a number of seconds.`); return v; };

// ---------- a finished timeline is edited, never rebuilt ----------
// An agent that deletes a timeline's clips and adds its own list again throws away shots the creator approved. These limits only
// apply to agents; a new timeline (under REBUILD_FROM pictures) and commands that keep the rest in place are free.
const REBUILD_FROM = 40, REBUILD_WINDOW = 60 * 60e3;
const THROWS = new Set(['delete', 'replace', 'move', 'cut', 'audio_delete', 'audio_move']);
const rebuildError = (what) => httpError(409, `Refused: ${what}. That is a rebuild, and agents may not rebuild an existing timeline: it loses shots the creator already approved. Nothing was changed. ` +
  'Edit what is there: "remove" takes a segment out and closes the gap, "ripple" adds or removes time, "replace" swaps the footage of single shots, "audio_track" sets a whole track\'s volume, "set" / "trim" / "slip" adjust a clip. ' +
  'Do not split the job into smaller calls or edit the project files. If the creator asked for a new cut of the whole video, build it on a new timeline and leave this one as it is.');
// What counts is what is lost. Closing an empty stretch takes nothing out, and a selection that is cut and then pasted is only moved.
// asked = the creator's own request for a larger change, in their words: the hourly limits are higher then. The limit of a single step stays, so a
// script that goes wrong is still stopped, and so does the refusal of a real rebuild.
const REBUILD_HOUR = { clips: 0.25, seconds: 0.35 }, REBUILD_ASKED = { clips: 0.6, seconds: 0.6 };
const overlapS = (spans, a, b) => {   // seconds of [a, b) that hold a clip
  let end = a, sum = 0;
  for (const [s, e] of spans.map(([s, e]) => [Math.max(a, s), Math.min(b, e)]).filter(([s, e]) => e > s).sort((x, y) => x[0] - y[0])) { if (e > end) { sum += e - Math.max(s, end); end = e; } }
  return sum;
};
/** Clips a step throws away or moves by hand, and the seconds of the video it takes out. Throws when an agent's step, or its steps of the last hour together, amount to a rebuild. */
function rebuildGuard(commands, { pictures, clips, length, undo, items, asked = false }) {
  const ids = new Set(), touched = new Set(); let gone = 0;
  const on = (tracks) => items.filter((x) => x.track !== 'a:music' && (!tracks || tracks.has(x.track)));
  for (const c of commands) {
    const named = new Set([c?.clip, ...(c?.ids || []), ...(c?.aids || [])].filter((x) => x != null).map(String));
    if (THROWS.has(c?.op)) for (const x of named) ids.add(x);
    if (c?.op === 'cut' || c?.op === 'delete') { const p = items.filter((x) => x.track[0] === 'v' && named.has(x.id)); if (p.length) gone += overlapS(p.map((x) => [x.start_s, x.end_s]), 0, Infinity); }
    if (c?.op === 'ripple') {
      const tracks = Array.isArray(c.tracks) ? new Set(c.tracks.map(String)) : null, keep = new Set((c.except || []).map(String));
      const known = !touched.has('*') && (tracks ? ![...tracks].some((k) => touched.has(k)) : !touched.size);   // an earlier command of this step moved these tracks: the times are not those of the list any more
      const spans = on(tracks).filter((x) => !keep.has(x.id)).map((x) => [x.start_s, x.end_s]), musicOnly = tracks?.size === 1 && tracks.has('a:music');
      for (const x of c.edits || []) if (+x?.len_s < 0) gone += known && !musicOnly ? overlapS(spans, +x.at_s, +x.at_s - +x.len_s) : -+x.len_s;
      if (tracks) for (const k of tracks) touched.add(k); else touched.add('*');
    } else touched.add('*');
  }
  const own = { clips: ids.size, gone_s: q6(gone) };
  if (pictures < REBUILD_FROM) return own;
  const last = undo.filter((u) => u.churn && Date.now() - Date.parse(u.at) < REBUILD_WINDOW).map((u) => u.churn), pasted = new Set(last.map((x) => x.pasted).filter(Boolean));
  const recent = last.filter((x) => !x.cut || !pasted.has(x.cut)), max = asked ? REBUILD_ASKED : REBUILD_HOUR;
  const n = ids.size + recent.reduce((a, x) => a + (+x.clips || 0), 0), t = gone + recent.reduce((a, x) => a + (+x.gone_s || 0), 0);
  const more = asked ? '' : '. If the creator asked for a change this large, send their request in creator_asked';
  if (ids.size > Math.max(12, clips * 0.1)) throw rebuildError(`this step deletes, replaces or moves ${ids.size} of ${clips} clips one by one`);
  if (ids.size && n > Math.max(24, clips * max.clips)) throw rebuildError(`agents have deleted, replaced or moved ${n} of about ${clips} clips in the last hour${more}`);
  if (gone > 0 && t > length * max.seconds) throw rebuildError(`agents would have removed ${Math.round(t)} of ${Math.round(length + t - gone)} seconds in the last hour${more}`);
  return own;
}

/** Runs commands as one undoable step. Nothing is written when any of them fails. */
export function run(id, commands, { by = 'Creator', join = null, closeNote = false, label: named = null, agent = by !== 'Creator', asked = null } = {}) {   // join(top): true = this step joins the last undo step (the channel: an agent's reply joins its own change)
  let paste = null, cut = null, churn = null, cutKey = null;
  asked = typeof asked === 'string' && asked.trim().length >= 8 ? asked.trim().slice(0, 160) : null;
  if (Array.isArray(commands)) commands = commands.map((c) => {   // remove = a ripple with one negative edit
    if (c?.op !== 'remove') return c;
    need(c, 'from_s', 'to_s'); const a = num(c, 'from_s'), b = num(c, 'to_s');
    if (a < 0 || !(b > a)) throw httpError(400, 'remove: to_s must be after from_s.');
    return { op: 'ripple', edits: [{ at_s: a, len_s: q6(a - b) }], ...(c.except ? { except: c.except } : {}) };
  });
  if (Array.isArray(commands) && commands.some(c => c?.op === 'cut')) {
    const c = commands[0];
    if (commands.length !== 1 || (c.locked != null && !Array.isArray(c.locked)) ||
        (c.note != null && (typeof c.note !== 'string' || c.ids?.length || c.aids?.length)))
      throw httpError(400,'Cut a note or a clip selection in a single command.');
  }
  if (Array.isArray(commands) && commands.some(c => c?.op === 'paste')) {
    if (commands.length !== 1) throw httpError(400,'Paste must run as a separate command.');
    paste = preparePaste(id,commands[0]);
  }
  const E = working(id);
  if (!Array.isArray(commands) || !commands.length) throw httpError(400, 'Give at least one command: ' + Object.keys(COMMANDS).join(', ') + ', undo, redo.');
  if (commands.length === 1 && (commands[0].op === 'undo' || commands[0].op === 'redo')) return step(id, commands[0].op, by);
  if (agent) {
    const pd = planDoc(E).data; let sounds = []; try { sounds = [...(audioState(E, aovRecords(aovDoc(E)), pd)?.byId.values() || [])]; } catch { /* no sound list */ }
    const pictures = (pd.cuts || []).length + (pd.chapter_cards || []).length;
    churn = rebuildGuard(commands, { pictures, clips: pictures + sounds.length, length: planDuration(E, pd), undo: readUndo(E).undo, asked: !!asked,
      items: [...clipsOf(pd, gfxDoc(E).data).map((k) => ({ id: String(k.id), track: k.track, start_s: +k.start_s, end_s: +k.end_s })), ...sounds.map((a) => ({ id: String(a.id), track: 'a:' + a.track, start_s: +a.start_s, end_s: +a.end_s }))] });
    if (commands[0].op === 'cut') churn.cut = cutKey = crypto.randomUUID();
    if (commands[0].op === 'paste') churn.pasted = String(commands[0].token);
    if (!churn.clips && !churn.gone_s && !churn.pasted) churn = null;
  }
  syncNotes(E);   // the notes where the plan has them now, before anything is changed
  const docs = {}, D = (k) => (docs[k] ||= k === 'plan' ? planDoc(E) : k === 'gfx' ? gfxDoc(E) : k === 'aud' ? aovDoc(E) : notesDoc(E));
  const lists = { cut: () => (D('plan').data.cuts ||= []), card: () => (D('plan').data.chapter_cards ||= []), gfx: () => (D('gfx').data.entries ||= []), note: () => D('notes').data.notes, aud: () => aovRecords(D('aud')) };
  const before = new Map(), results = []; let state = null;
  // the sound clips (audio_* commands, and the sound linked to a picture): AU() = the sound as shown, changed in place as the commands go
  const restoredGame = new Set();
  let AS = null; const aNow = new Map(), aWas = new Map();   // clip / track record id -> as shown after this step / before it
  const AU = () => { if (!AS && !(AS = audioState(E, lists.aud(), (docs.plan || planDoc(E)).data))) throw httpError(400, 'This video has no sound clip list (animation/audio-timeline.json): its sound tracks are whole stems, not edited here.'); return AS; };
  const acur = (cid, op) => { const a = AU().byId.get(String(cid)); if (!a) throw httpError(404, `${op}: no sound clip "${cid}" on this timeline.`); return a; };
  const amark = (rid, view) => { if (!before.has('aud:' + rid)) { mark('aud', rid); aWas.set(rid, view ? clone(view) : null); } };
  const vfx = (v, op) => { try { return voicefx.clean(v); } catch (err) { throw httpError(400, `${op}: ${err.message}`); } };
  const arec = (rid) => { const recs = lists.aud(); let r = recs.find((x) => x.id === rid); if (!r) recs.push((r = { id: rid })); return r; };
  const asrcLen = (a) => { const s = AU().base.sources?.[a.src] || D('aud').data?.sources?.[a.src]; return s && +s.frames > 0 ? +s.frames / AU().sr : Infinity; };
  const aput = (cid, fields) => {   // fields of a clip (null removes one); its fades always fit inside it
    const a = acur(cid, 'audio'), now = { ...a }; amark(a.id, a);
    for (const [k, v] of Object.entries(fields)) { if (v === null) delete now[k]; else now[k] = v; }
    const len = now.out_s - now.in_s, fi = +now.fade_in_s || 0, fo = +now.fade_out_s || 0;
    if (fi + fo > len + 1e-6) { const k = len / (fi + fo); if (fi) fields.fade_in_s = now.fade_in_s = q6(fi * k); if (fo) fields.fade_out_s = now.fade_out_s = q6(fo * k); }
    const r = arec(a.id);
    if (r['~added']) { const x = { ...r['~added'] }; for (const [k, v] of Object.entries(fields)) { if (v === null) delete x[k]; else x[k] = v; } r['~added'] = x; }
    else Object.assign(r, fields);
    const shown = { ...now, end_s: aend(now), own: true }; AU().byId.set(a.id, shown); aNow.set(a.id, shown); return shown;
  };
  const adel = (cid) => {
    const a = acur(cid, 'audio_delete'); amark(a.id, a); const recs = lists.aud(), i = recs.findIndex((x) => x.id === a.id);
    if (i >= 0 && recs[i]['~added']) recs.splice(i, 1); else arec(a.id)['~deleted'] = true;
    AU().byId.delete(a.id); aNow.set(a.id, null);
  };
  const aadd = (from, piece) => {   // a new piece of a clip (a split): an "added" clip of the overrides
    let nid = from.id + '+2'; for (let n = 3; AU().ids.has(nid) || AU().byId.has(nid); n++) nid = from.id + '+' + n;
    amark(nid, null); AU().ids.add(nid);
    const { id, track, end_s, own, added, follows, ...c } = { ...from, ...piece }; for (const k in c) if (c[k] === null) delete c[k];
    if (c.link?.cut != null && Number.isFinite(+c.link.offset_s) && piece.start_s != null && !('link' in piece)) c.link = { ...c.link, offset_s: q6(+c.link.offset_s + (+piece.start_s - +from.start_s)) };   // a piece of a linked clip stays linked at its own offset
    lists.aud().push({ id: nid, '~added': { track: from.track, ...c } });
    const shown = aview({ ...c, id: nid }, from.track, { own: true, added: true }); AU().byId.set(nid, shown); aNow.set(nid, shown); return nid;
  };
  /** One ripple edit on the sound (old seconds): len > 0 inserts time at `at`, len < 0 removes [at, at - len). A clip across the edit point is cut there. */
  const aripple = (at, len, keys) => {
    let n = 0;
    const put = (c, f) => { if (c.follows && c.link?.cut != null && f.start_s != null) { const k = lists.cut().find((x) => x.id === String(c.link.cut)); if (k) f = { ...f, link: { ...c.link, offset_s: q6(+f.start_s - +k.start_s) } }; } return aput(c.id, f); };   // a linked sound sits at an offset from its cut (as the picture is now): a new start is a new offset
    const made = (x) => x.follows && !x.added && String(x.src || '').startsWith('game:');   // a cut's own clip audio, remade from the cut (its game_audio): it follows the picture already
    for (const c of [...AU().byId.values()].filter((x) => keys.has(x.track) && (!x.follows || (x.link?.cut != null && !made(x))))) {   // a recovered or added sound linked to a cut is a fixed piece of sound: the stretch is cut out of it like any clip; the split-link pass below links each piece to its picture piece
      const s = c.start_s, e = c.end_s, cutAt = (t) => q6(c.in_s + (t - s));
      if (len > 0) {
        if (s >= at - (c.track === 'narration' ? NARR_MIN : 1e-4)) { put(c, { start_s: q6(s + len) }); n++; }   // an insert just after a line starts moves the whole line (an insert has no word check: it once left a 0.1 s sliver of the first word behind)
        else if (c.track === 'narration' && e - at < NARR_MIN) continue;   // ...just before it ends: the line stays whole where it is
        else if (e > at + 1e-4 && c.track === 'music') { put(c, { out_s: q6(Math.min(asrcLen(c), c.out_s + len)) }); n++; }   // the score plays on through an insert (no silent hole)
        else if (e > at + 1e-4) { if (e - at >= MIN_ACLIP) aadd(c, { start_s: q6(at + len), in_s: cutAt(at), fade_in_s: EDGE_FADE }); put(c, { out_s: cutAt(at), fade_out_s: EDGE_FADE }); n++; }
        continue;
      }
      const A = at, B = at - len;
      if (e <= A + 1e-4) continue;
      n++;
      if (s >= B - 1e-4) { put(c, { start_s: q6(s + len) }); continue; }
      // a delete cuts the music exactly like every other track
      const wa = c.track === 'narration' && inWord(A), wb = c.track === 'narration' && inWord(B), A2 = wa ? wa[0] : A, B2 = wb ? wb[1] : B;   // the narration is cut between words only: a word the edge falls in goes whole
      const head = A2 - s, tail = e - B2;   // what is left before A and after B
      if (head < MIN_ACLIP && tail < MIN_ACLIP) { adel(c.id); continue; }
      if (head < MIN_ACLIP) { put(c, { start_s: q6(B2 + len), in_s: cutAt(B2), fade_in_s: EDGE_FADE }); continue; }
      if (tail >= MIN_ACLIP) aadd(c, { start_s: q6(B2 + len), in_s: cutAt(B2), fade_in_s: EDGE_FADE });
      put(c, { out_s: cutAt(A2), fade_out_s: EDGE_FADE });
    }
    return n;
  };
  const at = (kind, itemId) => lists[kind]().find((x, i) => (kind === 'card' ? cardId(x, i) : x.id) === itemId);   // a card without id: card-<chapter>, as the model names it
  const posOf = (kind, itemId) => lists[kind]().findIndex((x, i) => (kind === 'card' ? cardId(x, i) : x.id) === itemId);
  const mark = (kind, itemId) => { const k = kind + ':' + itemId; if (!before.has(k)) before.set(k, { kind, id: itemId, before: clone(at(kind, itemId)), pos: posOf(kind, itemId) }); };
  const find = (clipId) => {
    const s = String(clipId), second = s.endsWith('~2'), base = second ? s.slice(0, -2) : s;
    for (const kind of ['cut', 'card', 'gfx']) { if (kind === 'gfx' && !E.gfxFile) continue; const item = at(kind, base); if (item) { mark(kind, base); return { kind, item, second, key: base }; } }   // a card before a graphics-plan entry of the same id: one card per id
    throw httpError(404, `No clip "${clipId}" on this timeline.`);
  };
  const dur = (item) => { if (item.duration_s !== undefined) item.duration_s = Math.round((item.end_s - item.start_s) * 1000) / 1000; if (item.dur_s !== undefined) item.dur_s = Math.round((item.end_s - item.start_s) * 1000) / 1000; };
  const sceneAt = (t) => (D('plan').data.scenes || []).find((s) => t >= s.start_s && t < s.end_s)?.id;
  const unique = (want) => { const ids = new Set(lists.cut().map((c) => c.id)); if (!ids.has(want)) return want; for (let n = 2; ; n++) if (!ids.has(want + n)) return want + n; };
  // the frame grid (design section 1): every picture time written lands on a frame, as the model's snap() puts it
  let FPS = 0; const fps = () => (FPS ||= +E.cfg.fps || +(docs.plan || planDoc(E)).data.fps || 30), f1 = () => 1 / fps(), sf = (t) => model().snap(Math.max(0, +t), fps());
  const vtrack = (x) => (x.track > 1 ? x.track : 1);
  const advance = (item, d) => { const F = spec(item), sp = F.speed == null ? 1 : +F.speed; if (F.src) F.in_s = q6(Math.max(winOf(item) ? -+item.clip.start_s : 0, (+F.in_s || 0) + d * sp)); if (F.src2) F.in2_s = q6(Math.max(0, (+F.in2_s || 0) + d * (F.speed2 == null ? sp : +F.speed2))); };   // footage in point follows a start that moved by d
  /** A cut in two at `t` (master seconds): the right piece (new id) is returned; footage in points and a clip audio span follow. */
  const splitOrigin = new Map();
  const cutIn2 = (item, t) => {
    const right = clone(item), d = t - +item.start_s; right.id = unique(item.id + '-b'); right.start_s = t; item.end_s = t; advance(right, d);
    if (item.game_audio) { const g = item.game_audio, l = { ...g, to_s: q6(Math.min(+g.to_s, d)) }, r = { ...g, from_s: q6(Math.max(0, +g.from_s - d)), to_s: q6(+g.to_s - d) };   // each piece keeps the sound under it
      if (l.to_s - +l.from_s >= MIN_ACLIP) item.game_audio = l; else delete item.game_audio; if (r.to_s - r.from_s >= MIN_ACLIP) right.game_audio = r; else delete right.game_audio; }
    splitOrigin.set(String(right.id), splitOrigin.get(String(item.id)) ?? String(item.id));
    dur(item); dur(right); mark('cut', right.id); const list = lists.cut(); list.splice(list.indexOf(item) + 1, 0, right); return right;
  };
  // tracks: sync lock and targeting (state.json "tracks"; Premiere's defaults)
  const flags = () => { const st = state || readState(E); return (tid) => flagOf(st, tid); };
  const pictureIds = () => ['gfx', ...Array.from({ length: Math.max(1, ...lists.cut().map(vtrack)) }, (_, i) => 'v' + (i + 1))];
  /** The narration's words (master seconds, [start, end], sorted) from its cue file: a ripple cuts the narration only between words. */
  let WORDS = null; const words = () => { if (WORDS) return WORDS; const sp = spineOf(E, D('plan').data); WORDS = []; if (sp?.ends) for (const k in sp.words) sp.words[k].forEach((a, i) => { const b = sp.ends[k]?.[i]; if (a != null && b != null && b > a) WORDS.push([a, b]); }); WORDS.sort((p, q) => p[0] - q[0]); return WORDS; };
  const inWord = (t) => words().find(([a, b]) => t > a + 1e-3 && t < b - 1e-3);
  /** One ripple edit on the picture (old seconds): len > 0 inserts len at `at`, len < 0 removes [at, at - len). keys: picture track ids; except: clip ids left alone. */
  const pripple = (at0, len, keys, except) => {
    let n = 0; const e3 = 1e-4, L = Math.abs(len), A = at0, B = at0 + L, mv = (t, d) => sf(+t + d);
    const tmap = (t) => (len > 0 ? (t >= A - e3 ? t + L : t) : t >= B - e3 ? t - L : t > A ? A : t);
    for (const item of [...lists.cut()]) {
      if (!keys.has('v' + vtrack(item)) || except.has(item.id)) continue;
      const s = +item.start_s, e = +item.end_s, foot = !!spec(item).src;
      if (len > 0) {
        if (s >= A - e3) { mark('cut', item.id); item.start_s = mv(s, L); item.end_s = mv(e, L); n++; }
        else if (e > A + e3) { mark('cut', item.id); n++; if (foot) { const r = cutIn2(item, sf(A)); r.start_s = mv(r.start_s, L); r.end_s = mv(e, L); dur(r); } else { item.end_s = mv(e, L); dur(item); } }
        continue;
      }
      if (e <= A + e3) continue;
      mark('cut', item.id); n++;
      if (s >= B - e3) { item.start_s = mv(s, -L); item.end_s = mv(e, -L); continue; }
      if (s >= A - e3 && e <= B + e3) { lists.cut().splice(lists.cut().indexOf(item), 1); continue; }
      if (s < A && e <= B + e3) { item.end_s = sf(A); dur(item); continue; }
      if (s >= A - e3) { advance(item, B - s); item.start_s = sf(A); item.end_s = mv(e, -L); dur(item); continue; }
      if (foot) { const r = cutIn2(item, sf(B)); r.start_s = sf(A); r.end_s = mv(e, -L); dur(r); item.end_s = sf(A); dur(item);   // across the whole stretch: the stretch is cut out of it
        if (item.game_audio) { const g = item.game_audio, t = q6(Math.min(+g.to_s, +item.end_s - s)); if (t - +g.from_s >= MIN_ACLIP) item.game_audio = { ...g, to_s: t }; else delete item.game_audio; } }   // the left piece's sound ends with its picture, not at the far end of the removed stretch
      else { item.end_s = mv(e, -L); dur(item); }
    }
    if (keys.has('gfx')) for (const kind of ['card', 'gfx']) {
      if (kind === 'gfx' && !E.gfxFile) continue;
      const list = lists[kind]();
      for (const item of [...list]) {
        const k = kind === 'card' ? cardId(item, list.indexOf(item)) : item.id; if (except.has(k)) continue;
        const s = +item.start_s, e = +item.end_s; if (len > 0 ? e <= A + e3 : e <= A + e3) continue;
        mark(kind, k); n++;
        if (Array.isArray(item.beats)) for (const b of item.beats) if (b && Number.isFinite(+b.at)) b.at = q6(tmap(+b.at));
        if (len < 0 && s >= A - e3 && e <= B + e3) { list.splice(list.indexOf(item), 1); continue; }
        if (len > 0) { if (s >= A - e3) item.start_s = mv(s, L); item.end_s = mv(e, L); }
        else if (s >= B - e3) { item.start_s = mv(s, -L); item.end_s = mv(e, -L); }
        else if (s < A) item.end_s = sf(e <= B ? A : e - L);
        else { item.start_s = sf(A); item.end_s = mv(e, -L); }
        dur(item);
      }
    }
    return n;
  };
  /** The ripple primitive: one time map on every sync-locked track (or `tracks`), the sound and the notes, in one step. Returns the edits as done. */
  const rippleAll = (list, { tracks = null, also = [], except = new Set(), notes = true, gap = true } = {}) => {
    const fl = flags(), hasAud = !!audioBase(E), ids = [...pictureIds(), ...(hasAud ? AU().tracks.map((t) => t.id) : [])];
    const keys = new Set([...(tracks ? [].concat(tracks).map(String) : ids.filter((t) => fl(t).sync_lock)), ...also]);
    const edits = list.filter((x) => Math.abs(x.len) >= f1() / 2).map((x) => { let a = x.at; const w = x.len > 0 && gap && inWord(a); if (w) a = a - w[0] <= w[1] - a ? w[0] : w[1]; return { at: sf(a), len: Math.sign(x.len) * sf(Math.abs(x.len)) }; })   // an insert inside a word goes to the nearest gap
      .sort((p, q) => q.at - p.at);   // the latest first: the earlier points are still where they were
    let n = 0; const akeys = new Set([...keys].filter((k) => k.startsWith('a:')).map((k) => k.slice(2)));
    for (const x of edits) { n += pripple(x.at, x.len, keys, except); if (hasAud && akeys.size) n += aripple(q6(x.at), q6(x.len), akeys); }
    const tm = () => edits.map((x) => ({ kind: x.len > 0 ? 'insert' : 'delete', at: x.at, len: Math.abs(x.len) })).sort((p, q) => p.at - q.at);
    if (edits.length && hasAud && (akeys.has('narration') || akeys.has('sfx'))) cueJobs.push({ edits: tm(), words: akeys.has('narration'), sfx: akeys.has('sfx') });   // the narration's word cues, the SFX cues: written at the end of the step
    if (edits.length && hasAud && akeys.has('narration')) planMeta(tm());   // the plan's spaces, scenes and length follow the narration
    const moved = notes && edits.length ? rippleNotes(lists.note(), edits.map((x) => ({ kind: x.len > 0 ? 'insert' : 'delete', at: x.at, len: Math.abs(x.len) })), { mark: (nid) => mark('note', nid) }) : [];
    return { edits: edits.map((x) => ({ at_s: x.at, len_s: x.len })).reverse(), changed: n, notes: moved };
  };
  const solo = new Set();   // pictures edited without their sound (linked: false)
  const cueJobs = [];   // this step's ripples of the narration / SFX: their cue files move by them (cueFilesAfter)
  /** The plan's spaces, scenes and length through one ripple's time map (old seconds); each key whole is one undo item ("pkey"). */
  const planMeta = (tm) => {
    const pd = D('plan').data, pmark = (k) => { if (!before.has('pkey:' + k)) before.set('pkey:' + k, { kind: 'pkey', id: k, before: clone(pd[k]) }); };
    const m = (o, k, end) => { if (!o || !(k in o) || !Number.isFinite(+o[k])) return; const x = +o[k], r = mapTime(tm, x, end).t; if (r !== x) o[k] = q6(r); };
    for (const k of ['spaces', 'scenes']) if (Array.isArray(pd[k]) && pd[k].length) { pmark(k); for (const x of pd[k]) { m(x, 'start_s'); m(x, 'end_s', true); } }
    if (pd.narration && typeof pd.narration === 'object' && 'duration_s' in pd.narration) { pmark('narration'); m(pd.narration, 'duration_s', true); }
  };
  /** A new footage cut on V<n> (add, place). */
  const addCut = (c, start, end, n) => {
    const src = footageSrc(E, c.src, c.op);
    const plan = D('plan').data, list = lists.cut();
    const id = unique(c.id ? String(c.id).slice(0, 60) : 'E' + String(list.filter((x) => /^E\d+$/.test(x.id)).reduce((m, x) => Math.max(m, +x.id.slice(1)), 0) + 1).padStart(3, '0'));
    const cut = { id, ...(n > 1 ? {} : { scene_id: sceneAt(start) || plan.scenes?.[0]?.id }), start_s: sf(start), end_s: sf(end), mode: 'footage', src, in_s: q6(Math.max(0, Number(c.in_s) || 0)), speed: c.speed == null ? 1 : Number(c.speed), fit: 'cover',
      ...(c.shows ? { shows: String(c.shows).slice(0, 300) } : {}), ...(c.fields && typeof c.fields === 'object' ? c.fields : {}), ...(n > 1 ? { track: n } : {}) };
    mark('cut', id); const i = list.findIndex((x) => x.start_s > cut.start_s); list.splice(i < 0 ? list.length : i, 0, cut);
    if (E.kind === 'own' && cut.end_s > planDuration(E, plan) - 5) { const d = Math.ceil(cut.end_s + 30); plan.narration = { ...(plan.narration || {}), duration_s: d }; if (plan.scenes?.length) plan.scenes.at(-1).end_s = d; }   // an edit with no narration grows with its clips
    return cut;
  };
  const vnum = (t, op) => { const n = Number(String(t).replace(/^v/i, '')); if (!(n >= 1 && n <= 8)) throw httpError(400, `${op}: track must be "v1" to "v8".`); return n; };

  // A pasted sound and audio left behind by a picture-only cut both need
  // a durable source independent of the original cut's generated clip audio.
  function placeAudio(item,source,original=null) {
    const {id:key,track,end_s,own,added,follows,...piece} = item;
    amark(key,original);
    if (source?.url) {
      const ad = D('aud').data;
      piece.src = 'add:' + source.url;
      if (!ad.sources?.[piece.src]) {
        const record = {url:source.url, channels:source.channels};
        before.get('aud:' + key).addedSource = {key:piece.src,record};
        ad.sources = {...ad.sources,[piece.src]:record};
      }
    }
    const record = {id:key,'~added':{track,...piece}};
    const list = lists.aud(), i = list.findIndex(r => r.id === key);
    if (i >= 0) list[i] = record; else list.push(record);
    if (original) restoredGame.add(key);
    const view = aview({...piece,id:key},track,{own:true,added:true});
    AU().ids.add(key); AU().byId.set(key,view); aNow.set(key,view);
  }
  const extendForPaste = end => {
    const current = (docs.plan || planDoc(E)).data;
    if (!Number.isSafeInteger(Math.ceil(end * fps()))) throw httpError(400,'Invalid paste time.');
    if (end <= planDuration(E,current) + 1e-6) return;
    if (E.kind !== 'own') throw httpError(409,'The selection extends past the end of this timeline.');
    const plan = D('plan').data;
    const save = key => {
      if (!before.has('pkey:'+key)) before.set('pkey:'+key,{kind:'pkey',id:key,before:clone(plan[key])});
    };
    save('narration');
    plan.narration = {...plan.narration,duration_s:end};
    if (plan.scenes?.length) { save('scenes'); plan.scenes.at(-1).end_s = end; }
  };

  for (const c of commands) {
    if (!c || typeof c !== 'object' || !COMMANDS[c.op]) throw httpError(400, `Unknown command "${c?.op}". Commands: ${Object.keys(COMMANDS).join(', ')}, undo, redo.`);
    switch (c.op) {
      case 'cut': {
        if (c.note != null) {
          const list = lists.note(), index = list.findIndex(n => n.id === c.note);
          if (index < 0) throw httpError(404,'This note is no longer on the timeline.');
          cut = {id, root:E.root, tracks:[], note:clone(list[index])};
          mark('note',c.note);
          list.splice(index,1);
        } else {
          cut = snapshotClips(id,c);
          const rows = JSON.parse(cut.data), locked = new Set(c.locked || []);
          if (cut.tracks.some(key => locked.has(key))) throw httpError(409,'Unlock the selected tracks before cutting.');
          // Resolve clip audio while its source picture is still present.
          if (audioBase(E)) AU();
          for (const row of rows) if (row.track.startsWith('a:')) adel(row.id);
          if (E.kind === 'own' && !E.cfg.audioTimeline) {
            for (const row of rows) {
              if (!row.track.startsWith('v')) continue;
              const a = AU().byId.get('G-' + row.id);
              const source = a && AU().base.sources?.[a.src];
              if (!source || a.added) continue;
              const {link,...detached} = a;
              placeAudio(detached,source,a);
            }
          }
          for (const row of rows) {
            if (row.track.startsWith('a:')) continue;
            const {kind,item,key} = find(row.id);
            solo.add(key); // Audio outside the selection stays in place.
            lists[kind]().splice(lists[kind]().indexOf(item),1);
          }
        }
        break;
      }
      case 'paste': {
        if (paste.note) {
          const n = paste.note, list = lists.note(), start = sf(c.start_s);
          const end = n.end_s == null ? null : sf(start + n.end_s - n.start_s);
          extendForPaste(end ?? start + f1());
          // A later note may have taken this ID while the item was cut.
          if (list.some(item => item.id === n.id)) n.id = nextNoteId(list);
          mark('note',n.id);
          list.push({...n,start_s:start,end_s:end});
          results.push({op:'paste',id:n.id});
          break;
        }
        extendForPaste(paste.end);
        // Resolve the original sound list before inserting the picture records.
        if (paste.aids.length) AU();
        for (const {kind,item,source} of paste.parts) {
          const key = item.id;
          if (kind === 'aud') {
            placeAudio(item,source);
          } else {
            mark(kind,key);
            const list = lists[kind]();
            const pos = kind === 'cut' ? list.findIndex(k => +k.start_s > item.start_s) : -1;
            list.splice(pos < 0 ? list.length : pos,0,item);
          }
        }
        results.push({op:'paste',ids:paste.ids,aids:paste.aids});
        break;
      }
      case 'pin': {   // a graphic pinned to the moment of a clip under its start (footage or sound): it goes wherever that moment goes; to: null unpins
        need(c, 'clip'); const { kind, item } = find(c.clip); if (kind !== 'gfx') throw httpError(400, `pin: ${c.clip} is not a graphic.`);
        if (c.to == null || c.to === '') { delete item.pin; results.push({ op: 'pin', clip: c.clip, to: null }); break; }
        const t = +item.start_s, cut = at('cut', String(c.to));
        if (cut) { const F = spec(cut); if (!F.src) throw httpError(400, `pin: ${c.to} has no footage of its own to pin to.`); if (t < +cut.start_s - 1e-4 || t > +cut.end_s + 1e-4) throw httpError(400, `pin: ${c.to} is not under ${c.clip}'s start. Nothing was changed.`);
          item.pin = { kind: 'cut', clip: cut.id, src: F.src, track: vtrack(cut), src_s: q6((+F.in_s || 0) + (t - +cut.start_s) * (F.speed == null ? 1 : +F.speed)) }; }
        else { const a = AU().byId.get(String(c.to)); if (!a) throw httpError(404, `pin: no clip "${c.to}".`); if (t < +a.start_s - 1e-4 || t > +a.end_s + 1e-4) throw httpError(400, `pin: ${c.to} is not under ${c.clip}'s start. Nothing was changed.`);
          item.pin = { kind: 'aud', clip: a.id, src: a.src, track: a.track, src_s: q6((+a.in_s || 0) + (t - +a.start_s) * (+a.speed || 1)) }; }
        results.push({ op: 'pin', clip: c.clip, to: item.pin.clip, src_s: item.pin.src_s }); break;
      }
      case 'move': {
        need(c, 'clip', 'start_s'); const { kind, item, key } = find(c.clip), to = sf(num(c, 'start_s')), len = +item.end_s - +item.start_s;
        item.start_s = to; item.end_s = sf(to + len); if (c.linked === false) solo.add(key);
        if (kind === 'cut') {
          if (c.track !== undefined) { const n = vnum(c.track, 'move'); if (n > 1) { if (!(item.mode === 'footage' || spec(item).src)) throw httpError(400, `Only footage can go on V${n}.`); item.track = n; } else delete item.track; }
          if (item.scene_id !== undefined && !(item.track > 1)) item.scene_id = sceneAt(item.start_s) || item.scene_id;
        }
        results.push({ op: 'move', clip: c.clip, start_s: item.start_s, end_s: item.end_s }); break;
      }
      case 'trim': {
        need(c, 'clip'); const { kind, item, key } = find(c.clip), rip = c.mode === 'ripple', s0 = +item.start_s, e0 = +item.end_s, hold = kind === 'card' ? +item.hold_after_s || 0 : 0;
        if (rip && (c.start_s != null) === (c.end_s != null)) throw httpError(400, 'trim: a ripple trim moves one side: give start_s or end_s.');
        if (c.mode != null && !rip) throw httpError(400, 'trim: mode is "ripple" or left out.');
        let ripple = null;
        if (c.start_s != null) {
          const to = sf(num(c, 'start_s')), d = to - s0; if (kind === 'cut') advance(item, d);
          if (rip) { item.end_s = sf(e0 - d); ripple = { at: s0, len: -d }; } else item.start_s = to;   // a ripple trim of the in point: the clip stays where it starts, what follows moves
        }
        if (c.end_s != null) { item.end_s = sf(num(c, 'end_s') - hold); const d = +item.end_s - e0; if (rip) ripple = { at: d < 0 ? +item.end_s : e0, len: d }; }   // shorter: the stretch after its new end goes; longer: time is inserted at its old end
        dur(item);
        const r = ripple ? rippleAll([ripple], { except: new Set([key]), also: kind === 'cut' ? ['v' + vtrack(item)] : ['gfx'], gap: false }) : null;
        results.push({ op: 'trim', clip: c.clip, start_s: item.start_s, end_s: item.end_s, ...(r ? { ripple: r.edits, moved: r.changed } : {}) }); break;
      }
      case 'slip': {
        need(c, 'clip', 'in_s'); const { kind, item, second } = find(c.clip); if (kind !== 'cut' || !spec(item).src) throw httpError(400, 'slip: only footage can be slipped.');
        spec(item)[second ? 'in2_s' : 'in_s'] = q6(Math.max(!second && winOf(item) ? -+item.clip.start_s : 0, num(c, 'in_s'))); results.push({ op: 'slip', clip: c.clip, in_s: spec(item)[second ? 'in2_s' : 'in_s'] }); break;
      }
      case 'split': {
        need(c, 'clip', 'at_s'); const { kind, item } = find(c.clip), at = sf(num(c, 'at_s'));
        if (kind !== 'cut') throw httpError(400, 'split: only a cut on a video track can be split.');
        if (!(at > item.start_s + 0.03 && at < item.end_s - 0.03)) throw httpError(400, `split: ${at} s is not inside ${item.id}.`);
        const right = cutIn2(item, at); results.push({ op: 'split', clip: c.clip, new_clip: right.id }); break;
      }
      case 'add': {
        if (String(c.track ?? '').toLowerCase() === 'gfx') {   // an overlay slot: a planned entry of the motion-graphics plan
          need(c, 'start_s', 'describe'); if (!E.gfxFile) throw httpError(400, 'add: this video has no motion-graphics plan (storyboard/edit/*motion-graphics-plan*.json) to hold an overlay slot.');
          const list = lists.gfx(), a = sf(num(c, 'start_s')), b = sf(c.end_s != null ? num(c, 'end_s') : a + (Number(c.duration_s) > 0 ? Number(c.duration_s) : 3));
          const gid = c.id && !list.some((x) => x.id === c.id) ? String(c.id).slice(0, 40) : 'M' + String(list.reduce((m, x) => Math.max(m, /^M\d+$/.test(x.id) ? +x.id.slice(1) : 0), 0) + 1).padStart(2, '0');
          const entry = { id: gid, kind: String(c.kind || 'overlay').slice(0, 30), phrase: String(c.phrase || '').slice(0, 200), start_s: a, end_s: b, dur_s: q4(b - a), describe: String(c.describe).slice(0, 2000), beats: [], status: 'planned', added_by: by };
          mark('gfx', gid); const at = list.findIndex((x) => +x.start_s > a); list.splice(at < 0 ? list.length : at, 0, entry);
          results.push({ op: 'add', clip: gid, track: 'gfx', start_s: a, end_s: b }); break;
        }
        need(c, 'src', 'start_s'); const start = Math.max(0, num(c, 'start_s')), end = c.end_s != null ? num(c, 'end_s') : start + (Number(c.duration_s) > 0 ? Number(c.duration_s) : 4);
        const cut = addCut(c, start, end, Number(String(c.track ?? 1).replace(/^v/i, '')) || 1);
        const sound = c.audio === true && !!audioBase(E) && AU().tracks.some((t) => t.key === 'game');   // its own sound on the clip audio track, linked (the generator makes it from game_audio)
        if (sound) cut.game_audio = { from_s: 0, to_s: q6(cut.end_s - cut.start_s), gain_db: 0 };
        results.push({ op: 'add', clip: cut.id, start_s: cut.start_s, end_s: cut.end_s, sound }); break;
      }
      case 'replace': {
        need(c, 'clip', 'src'); const { kind, item, second } = find(c.clip), F = spec(item);
        if (kind !== 'cut' || !(item.mode === 'footage' || F.src)) throw httpError(400, `replace: ${c.clip} is not footage; delete it and add footage instead.`);
        const src = footageSrc(E, c.src, 'replace');
        F[second ? 'src2' : 'src'] = src; F[second ? 'in2_s' : 'in_s'] = q6(Math.max(0, Number(c.in_s) || 0));
        if (!second) for (const o of new Set([item, F])) for (const k of ['clip', 'source_in_s', 'source_out_s', 'src_id']) delete o[k];   // the old source's identity goes too, or its clip audio is cut from the OLD recording (same as a cut made by add/place)
        else for (const o of new Set([item, F])) for (const k of ['clip2', 'source2_in_s', 'src2_id']) delete o[k];
        if (c.speed != null) F[second ? 'speed2' : 'speed'] = Number(c.speed);
        if (c.shows !== undefined && !second) { if (c.shows) item.shows = String(c.shows).slice(0, 300); else delete item.shows; }
        results.push({ op: 'replace', clip: c.clip, src, in_s: F[second ? 'in2_s' : 'in_s'] }); break;
      }
      case 'delete': {
        need(c, 'clip'); const { kind, item, second, key } = find(c.clip); if (c.linked === false) solo.add(key);
        if (second) { const F = spec(item); for (const k of ['layout', 'gap', 'ratio', 'dir', ...Object.values(SECOND)]) delete F[k]; } else { const list = lists[kind](); list.splice(list.indexOf(item), 1); }
        results.push({ op: 'delete', clip: c.clip }); break;
      }
      case 'set': {
        need(c, 'clip', 'fields'); const { kind, item, second } = find(c.clip), target = kind === 'cut' ? spec(item) : item;
        const sp0 = kind === 'cut' && !second && 'speed' in c.fields ? (target.speed == null ? 1 : +target.speed) : null;
        for (const [k0, v] of Object.entries(c.fields)) { if (k0 === 'id') continue; if (k0 === 'blur' && v !== null) checkBlur(v); if (k0 === 'color' && v !== null) checkColor(v); const k = second ? (k0 === 'blur' || k0 === 'color' ? k0 : SECOND[k0]) : k0; if (!k) throw httpError(400, `set: "${k0}" cannot be set on a split screen's second clip.`); if (v === null) delete target[k]; else target[k] = v; }
        // a new speed keeps the same stretch of footage, as Premiere's Speed/Duration: the clip gets shorter or longer from its start; nothing after it moves
        // (shorter leaves a gap; longer stops at the next clip on its track). Speed 0 (a held frame) keeps its length.
        if (sp0 != null) { const sp1 = target.speed == null ? 1 : +target.speed;
          if (sp1 > 0 && sp0 > 0 && Math.abs(sp1 - sp0) > 1e-9) {
            const len0 = +item.end_s - +item.start_s, next = lists.cut().filter((x) => x !== item && vtrack(x) === vtrack(item) && +x.start_s >= +item.end_s - 1e-4).reduce((m, x) => Math.min(m, +x.start_s), Infinity);
            item.end_s = sf(Math.min(+item.start_s + len0 * sp0 / sp1, next)); if (item.end_s - item.start_s < f1()) item.end_s = sf(+item.start_s + f1());
          } }
        dur(item); results.push({ op: 'set', clip: c.clip, ...(sp0 != null ? { end_s: item.end_s } : {}) }); break;
      }
      case 'roll': {
        need(c, 'clip', 'to_s'); const { kind, item, key } = find(c.clip), side = c.side === 'start' ? 'start' : 'end', t0 = side === 'end' ? +item.end_s : +item.start_s, tol = f1() / 2 + 1e-4;
        const list = lists[kind](), edge = (x) => (side === 'end' ? +x.start_s : +x.end_s), same = (x) => (kind === 'cut' ? vtrack(x) === vtrack(item) : true);
        const nb = list.find((x, i) => x !== item && same(x) && Math.abs(edge(x) - t0) < tol), nk = nb && (kind === 'card' ? cardId(nb, list.indexOf(nb)) : nb.id);
        let to = sf(num(c, 'to_s'));
        if (side === 'end') to = Math.min(Math.max(to, sf(+item.start_s + f1())), nb ? sf(+nb.end_s - f1()) : Infinity); else to = Math.min(Math.max(to, nb ? sf(+nb.start_s + f1()) : 0), sf(+item.end_s - f1()));
        const d = to - t0; if (nb) mark(kind, nk);
        if (side === 'end') { item.end_s = to; if (nb) { if (kind === 'cut') advance(nb, d); nb.start_s = to; dur(nb); } }
        else { if (kind === 'cut') advance(item, d); item.start_s = to; if (nb) { nb.end_s = to; dur(nb); } }
        dur(item); results.push({ op: 'roll', clip: key, side, to_s: to, neighbour: nk || null }); break;
      }
      case 'slide': {
        need(c, 'clip', 'start_s'); const { kind, item, key } = find(c.clip); if (kind !== 'cut') throw httpError(400, 'slide: only a cut on a video track slides between its neighbours.');
        const s0 = +item.start_s, e0 = +item.end_s, len = e0 - s0, tol = f1() / 2 + 1e-4, mine = lists.cut().filter((x) => x !== item && vtrack(x) === vtrack(item));
        const prev = mine.find((x) => Math.abs(+x.end_s - s0) < tol), next = mine.find((x) => Math.abs(+x.start_s - e0) < tol);
        const lo = prev ? +prev.start_s + f1() : Math.max(0, ...mine.filter((x) => +x.end_s <= s0 + tol).map((x) => +x.end_s)), hi = (next ? +next.end_s - f1() : Math.min(Infinity, ...mine.filter((x) => +x.start_s >= e0 - tol).map((x) => +x.start_s))) - len;
        const to = Math.min(Math.max(sf(num(c, 'start_s')), sf(lo)), sf(hi)), d = to - s0;
        item.start_s = to; item.end_s = sf(to + len);
        if (prev) { mark('cut', prev.id); prev.end_s = to; dur(prev); }
        if (next) { mark('cut', next.id); advance(next, +item.end_s - +next.start_s); next.start_s = item.end_s; dur(next); }
        results.push({ op: 'slide', clip: key, start_s: to, end_s: item.end_s, moved_s: q6(d) }); break;
      }
      case 'place': {
        need(c, 'src', 'at_s'); const fl = flags(), inn = Math.max(0, Number(c.in_s) || 0), speed = c.speed == null ? 1 : Number(c.speed) || 1;
        const len = sf(c.out_s != null ? (num(c, 'out_s') - inn) / speed : Number(c.duration_s)); if (!(len >= f1())) throw httpError(400, 'place: give out_s after in_s, or duration_s (at least a frame).');
        const n = c.track != null ? vnum(c.track, 'place') : Math.min(...pictureIds().filter((t) => t[0] === 'v' && fl(t).targeted).map((t) => +t.slice(1)), 9) % 9 || 1;   // the lowest targeted video track
        let a = sf(num(c, 'at_s')), r = null;
        if (c.insert) { r = rippleAll([{ at: a, len }], { also: ['v' + n] }); a = r.edits[0]?.at_s ?? a; }
        else {   // overwrite: what is under it on that track makes room
          const b = a + len;
          for (const x of [...lists.cut()].filter((y) => vtrack(y) === n && +y.start_s < b - 1e-4 && +y.end_s > a + 1e-4)) {
            mark('cut', x.id); const s = +x.start_s, e = +x.end_s;
            if (s >= a - 1e-4 && e <= b + 1e-4) lists.cut().splice(lists.cut().indexOf(x), 1);
            else if (s < a && e > b) { const right = cutIn2(x, sf(b)); x.end_s = sf(a); dur(x); dur(right); }
            else if (s < a) { x.end_s = sf(a); dur(x); }
            else { advance(x, b - s); x.start_s = sf(b); dur(x); }
          }
        }
        const cut = addCut({ ...c, in_s: inn, speed }, a, a + len, n);
        const sound = (c.audio === true || (c.audio !== false && fl('a:game').targeted)) && !!audioBase(E) && AU().tracks.some((t) => t.key === 'game');   // audio true, or the clip audio track targeted: the clip's own sound comes along (its generator makes it from game_audio)
        if (sound) cut.game_audio = { from_s: 0, to_s: q6(cut.end_s - cut.start_s), gain_db: 0 };
        results.push({ op: 'place', clip: cut.id, track: 'v' + n, insert: !!c.insert, start_s: cut.start_s, end_s: cut.end_s, sound, ...(r ? { ripple: r.edits, moved: r.changed } : {}) }); break;
      }
      case 'ripple': {
        const list = (Array.isArray(c.edits) ? c.edits : [c]).map((x) => ({ at: Number(x?.at_s), len: Number(x?.len_s) }));
        if (!list.length || list.some((x) => !Number.isFinite(x.at) || !Number.isFinite(x.len) || x.at < 0)) throw httpError(400, 'ripple: give at_s and len_s (seconds). ' + COMMANDS.ripple);
        const r = rippleAll(list, { tracks: c.tracks || null, except: new Set([].concat(c.except || []).map(String)), notes: c.notes !== false });
        results.push({ op: 'ripple', edits: r.edits, changed: r.changed, notes: r.notes }); break;
      }
      case 'link': case 'unlink': {
        let ids = c.audio != null ? [].concat(c.audio).map(String) : null, pic = null;
        if (c.op === 'link' || !ids) { need(c, 'clip'); pic = find(c.clip); }
        if (!ids) ids = [...AU().byId.values()].filter((a) => a.link && (String(a.link.cut) === pic.key || String(a.link.slot) === pic.key)).map((a) => a.id);
        if (!ids.length) throw httpError(400, `${c.op}: give the sound clips (audio: [ids]).`);
        const done = [];
        for (const aid of ids) {
          const a = acur(aid, c.op), { cut, slot, offset_s, was_cut, was_slot, ...rest } = a.link || {};
          if (c.op === 'link') aput(a.id, { link: pic.kind === 'cut' ? { ...rest, cut: pic.key, offset_s: q6(a.start_s - +pic.item.start_s) } : { ...rest, slot: pic.key } });
          else if (cut != null || slot != null) aput(a.id, { link: { ...rest, ...(cut != null ? { was_cut: cut } : {}), ...(slot != null ? { was_slot: slot } : {}) }, start_s: q6(a.start_s) });   // it stays where it is
          else continue;
          done.push(a.id);
        }
        results.push({ op: c.op, clip: pic?.key ?? null, audio: done }); break;
      }
      case 'marker_add': {
        need(c, 'start_s'); const list = lists.note(), nid = nextNoteId(list);
        mark('note', nid); const a = sf(num(c, 'start_s')), b = c.end_s != null && num(c, 'end_s') > a + 0.01 ? sf(Math.max(num(c, 'end_s'), a + MIN_NOTE_S)) : null;   // a note over a stretch is at least a second long
        if (c.pasted === true) extendForPaste(b ?? a + f1());
        list.push({ id: nid, start_s: a, end_s: b, text: String(c.text || '').slice(0, 4000), status: 'open', reply: '', by, created: new Date().toISOString() }); results.push({ op: 'marker_add', id: nid }); break;
      }
      case 'marker_set': case 'marker_done': case 'marker_reopen': case 'marker_delete': case 'marker_say': {
        need(c, 'id'); mark('note', c.id); const list = lists.note(), n = list.find((x) => x.id === c.id); if (!n) throw httpError(404, `No note "${c.id}".`);
        if (c.op === 'marker_delete') list.splice(list.indexOf(n), 1);
        else if (c.op === 'marker_done') {
          const result = c.result == null || c.result === '' ? (by === 'Creator' ? 'done' : null) : String(c.result).trim().toLowerCase().replace(/[\s-]+/g, '_');
          if (!RESULTS.includes(result)) throw httpError(400, `marker_done on ${n.id}: say how it went with ${RESULT_RULE} Nothing was changed.`);
          const reply = String(c.reply || '').slice(0, 2000), at = new Date().toISOString(), t = threadOf(n), prev = n.reply;
          if (result !== 'done' && !reply.trim()) throw httpError(400, `marker_done on ${n.id}: with result "${result}", say in reply what is missing. Nothing was changed.`);
          n.reply = reply;
          if (result === 'done') { n.status = 'done'; n.done_by = by; n.done_at = at; clearResult(n); }
          else { n.status = 'open'; delete n.done_by; delete n.done_at; n.result = result; n.result_by = by; n.result_at = at; }   // open, waiting on him: "Couldn't fully do it"
          if (n.reply && (n.reply !== prev || result !== 'done')) t.push({ by, text: n.reply, at, ...(result === 'done' ? { done: true } : { result }) });   // a new reply is a message; his own "Mark done" (the old reply kept) is not
        }
        else if (c.op === 'marker_say') { const text = String(c.text || '').trim().slice(0, 2000); if (!text) throw httpError(400, 'marker_say: text is empty.'); threadOf(n).push({ by, text, at: new Date().toISOString() }); if (by === 'Creator') { clearResult(n); if (n.status === 'done') { n.status = 'open'; delete n.done_at; delete n.done_by; } } }   // his reply always opens it again, for the agent
        else if (c.op === 'marker_reopen') { n.status = 'open'; delete n.done_at; delete n.done_by; clearResult(n); }
        else { if (c.text !== undefined && String(c.text).slice(0, 4000) !== n.text && by === 'Creator') clearResult(n); if (c.text !== undefined) n.text = String(c.text).slice(0, 4000); if (c.start_s != null || c.end_s !== undefined) delete n.moved; if (c.start_s != null) n.start_s = sf(num(c, 'start_s')); if (c.end_s !== undefined) n.end_s = c.end_s === null ? null : sf(num(c, 'end_s')); if (n.end_s != null && n.end_s <= n.start_s) n.end_s = null; else if (n.end_s != null && n.end_s < n.start_s + MIN_NOTE_S) n.end_s = sf(n.start_s + MIN_NOTE_S); }
        results.push({ op: c.op, id: c.id }); break;
      }
      case 'notes_ripple': {
        const list = (c.edits || [c]).map((x) => ({ at: Number(x.at_s), len: Number(x.len_s) }));
        if (!list.length || list.some((x) => !Number.isFinite(x.at) || !Number.isFinite(x.len) || x.at < 0)) throw httpError(400, 'notes_ripple: give at_s and len_s (seconds). ' + COMMANDS.notes_ripple);
        const edits = list.filter((x) => Math.abs(x.len) >= 0.001).map((x) => ({ kind: x.len > 0 ? 'insert' : 'delete', at: q4(x.at), len: q4(Math.abs(x.len)) }));
        results.push({ op: 'notes_ripple', moved: rippleNotes(lists.note(), edits, { ids: c.notes ? new Set([].concat(c.notes).map(String)) : null, mark: (nid) => mark('note', nid) }) }); break;
      }
      case 'notes_checked': { const tl = D('notes').data.timeline; if (tl) delete tl.warning; results.push({ op: 'notes_checked' }); break; }
      case 'track': {
        need(c, 'track'); state ||= readState(E); const tid = String(c.track), sw = c.sync_lock !== undefined || c.targeted !== undefined;
        if (c.on !== undefined || !sw) { state.hidden = { ...(state.hidden || {}) }; if (c.on === false) state.hidden[tid] = true; else delete state.hidden[tid]; }
        if (sw) { state.tracks = { ...(state.tracks || {}) }; const t = { ...(state.tracks[tid] || {}) }; if (c.sync_lock !== undefined) t.sync_lock = !!c.sync_lock; if (c.targeted !== undefined) t.targeted = !!c.targeted; state.tracks[tid] = t; }
        results.push({ op: 'track', track: tid, on: !state.hidden?.[tid], ...flagOf(state, tid) }); break;
      }
      case 'chapter_add': case 'chapter_set': case 'chapter_delete': {
        const pd = D('plan').data, list = (pd.scenes ||= []).slice().sort((a, b) => a.start_s - b.start_s), title = c.title == null ? null : String(c.title).trim().slice(0, 200);
        if (!before.has('pkey:scenes')) before.set('pkey:scenes', { kind: 'pkey', id: 'scenes', before: clone(pd.scenes) });
        if (title === '') throw httpError(400, `${c.op}: title is empty.`);
        const end = Math.max(planDuration(E, pd), ...list.map((s) => +s.end_s)), free = (t, but) => { if (!(t >= 0) || t >= end - 0.03) throw httpError(400, `${c.op}: start_s is outside the video.`); if (list.some((s) => s !== but && Math.abs(s.start_s - t) < 0.03)) throw httpError(409, `${c.op}: a chapter already starts there.`); };
        let s;
        if (c.op === 'chapter_add') {
          need(c, 'title', 'start_s'); const t = sf(num(c, 'start_s')); free(t);
          let n = list.length + 1; const id = () => 'S' + String(n).padStart(2, '0'); while (list.some((x) => x.id === id())) n++;
          list.push((s = { id: id(), title, start_s: t, end_s: end }));
        } else {
          need(c, 'id'); s = list.find((x) => x.id === String(c.id)); if (!s) throw httpError(404, `${c.op}: no chapter "${c.id}".`);
          if (c.op === 'chapter_delete') { if (list.length < 2) throw httpError(400, 'chapter_delete: a video keeps at least one chapter.'); list.splice(list.indexOf(s), 1); }
          else { if (title == null && c.start_s == null) throw httpError(400, 'chapter_set: give title or start_s.'); if (title != null) s.title = title; if (c.start_s != null) { const t = sf(num(c, 'start_s')); if (list[0] === s && t > 0) throw httpError(400, 'chapter_set: the first chapter starts at 0.'); free(t, s); s.start_s = t; } }
        }
        list.sort((a, b) => a.start_s - b.start_s); list[0].start_s = 0; list.forEach((x, i) => { x.end_s = list[i + 1]?.start_s ?? end; }); pd.scenes = list;
        for (const k of lists.cut()) if (k.scene_id !== undefined && !(k.track > 1)) { const id = sceneAt(+k.start_s); if (id && id !== k.scene_id) { mark('cut', k.id); k.scene_id = id; } }
        results.push({ op: c.op, id: s.id, chapters: list.map((x) => ({ id: x.id, title: x.title || '', start_s: x.start_s })) }); break;
      }
      case 'track_add': {
        const kind = String(c.kind || '').toLowerCase();
        if (kind === 'video') {
          const pd = D('plan').data, have = Math.max(2, +pd.video_tracks || 0, ...lists.cut().map((k) => vtrack(k)));
          if (have >= 9) throw httpError(400, 'track_add: nine video tracks at most.');
          if (!before.has('pkey:video_tracks')) before.set('pkey:video_tracks', { kind: 'pkey', id: 'video_tracks', before: clone(pd.video_tracks) });
          pd.video_tracks = have + 1; results.push({ op: 'track_add', track: 'v' + (have + 1) }); break;
        }
        if (kind !== 'audio') throw httpError(400, 'track_add: kind is "video" or "audio".');
        const keys = new Set(AU().tracks.map((t) => t.key)); let n = AU().tracks.length + 1; while (keys.has('audio' + n)) n++;
        const key = 'audio' + n, rid = 'track:' + key, label = String(c.label || 'Audio ' + n).slice(0, 40);
        amark(rid, null); Object.assign(arec(rid), { added: true, label }); results.push({ op: 'track_add', track: 'a:' + key, label }); break;
      }
      case 'audio_move': {
        need(c, 'clip', 'start_s'); let a = acur(c.clip, c.op); const s = q6(Math.max(0, num(c, 'start_s'))), key = c.track == null ? a.track : String(c.track).replace(/^a:/, '');
        if (key !== a.track) {   // to another sound track: an added clip changes its track; a generated one goes and comes back as an added copy there (the generator keeps its own clips on the track it makes them on)
          if (!AU().tracks.some((t) => t.key === key)) throw httpError(404, `audio_move: no sound track "${c.track}".`);
          const gc = a.follows && !a.added && a.link?.cut != null ? at('cut', String(a.link.cut)) : null;
          if (gc?.game_audio) throw httpError(400, `audio_move: ${a.id} is ${gc.id}'s own clip audio, made from the cut on the clip audio track. Unlink it first (Ctrl+L) to put it on another track.`);
          const r = lists.aud().find((x) => x.id === a.id);
          if (r?.['~added']) { amark(a.id, a); r['~added'] = { ...r['~added'], track: key }; a = { ...a, track: key }; AU().byId.set(a.id, a); }
          else { const nid = aadd({ ...a, track: key }, {}); adel(a.id); a = acur(nid, c.op); }
        }
        const L = a.link, lc = a.added && L?.cut != null && Number.isFinite(+L.offset_s) ? at('cut', String(L.cut)) : null;   // an added clip linked to a cut keeps its place as an offset from it (a generated one: audioState does that)
        a = aput(a.id, { start_s: s, ...(lc ? { link: { ...L, offset_s: q6(s - +lc.start_s) } } : {}) });
        results.push({ op: c.op, clip: a.id, track: a.track, start_s: a.start_s, end_s: a.end_s, ...(a.id !== String(c.clip) ? { was: String(c.clip) } : {}) }); break;
      }
      case 'audio_trim': {
        need(c, 'clip'); let a = acur(c.clip, c.op);
        const gc = a.follows && !a.added && a.link?.cut != null ? at('cut', String(a.link.cut)) : null;
        if (gc?.game_audio) {   // a J/L cut on a cut's own clip audio: the generator makes it from the cut's game_audio span (master seconds from the cut's start)
          mark('cut', gc.id); const g = { ...gc.game_audio }, s = +gc.start_s;
          if (c.start_s != null) g.from_s = q6(Math.max(num(c, 'start_s'), 0) - s);
          if (c.end_s != null) g.to_s = q6(num(c, 'end_s') - s);
          if (!(g.to_s - g.from_s >= MIN_ACLIP)) throw httpError(400, `audio_trim: ${a.id} would be shorter than ${MIN_ACLIP} s.`);
          gc.game_audio = g; results.push({ op: c.op, clip: a.id, cut: gc.id, game_audio: g }); break;
        }
        if (c.start_s != null) { let s = Math.max(0, num(c, 'start_s')), inn = a.in_s + (s - a.start_s); if (inn < 0) { s -= inn; inn = 0; } if (s > a.end_s - MIN_ACLIP) throw httpError(400, `audio_trim: ${a.id} would be shorter than ${MIN_ACLIP} s.`); const lc = a.added && a.link?.cut != null && Number.isFinite(+a.link.offset_s) ? at('cut', String(a.link.cut)) : null; a = aput(a.id, { start_s: q6(s), in_s: q6(inn), ...(lc ? { link: { ...a.link, offset_s: q6(s - +lc.start_s) } } : {}) }); }
        if (c.end_s != null) { const out = Math.min(asrcLen(a), a.in_s + (num(c, 'end_s') - a.start_s)); if (out < a.in_s + MIN_ACLIP) throw httpError(400, `audio_trim: ${a.id} would be shorter than ${MIN_ACLIP} s.`); a = aput(a.id, { out_s: q6(out) }); }
        results.push({ op: c.op, clip: a.id, start_s: a.start_s, end_s: a.end_s, in_s: a.in_s, out_s: a.out_s }); break;
      }
      case 'audio_slip': { need(c, 'clip', 'in_s'); let a = acur(c.clip, c.op); const len = a.out_s - a.in_s, inn = Math.min(Math.max(0, num(c, 'in_s')), Math.max(0, asrcLen(a) - len)); a = aput(a.id, { in_s: q6(inn), out_s: q6(inn + len) }); results.push({ op: c.op, clip: a.id, in_s: a.in_s, out_s: a.out_s }); break; }
      case 'audio_split': {
        need(c, 'clip', 'at_s'); const a = acur(c.clip, c.op), at = num(c, 'at_s');
        if (!(at > a.start_s + MIN_ACLIP && at < a.end_s - MIN_ACLIP)) throw httpError(400, `audio_split: ${at} s is not inside ${a.id}.`);
        const cut = q6(a.in_s + (at - a.start_s)), nid = aadd(a, { start_s: q6(at), in_s: cut, fade_in_s: null }); aput(a.id, { out_s: cut, ...(a.fade_out_s ? { fade_out_s: null } : {}) });
        results.push({ op: c.op, clip: a.id, new_clip: nid }); break;
      }
      case 'audio_restore_game': {
        need(c, 'clip', 'record');
        const target = lists.cut().find(k => k.id === c.clip);
        const saved = clone(c.record), key = 'G-' + c.clip;
        const source = AU().base.sources?.[saved.src];
        const recs = lists.aud(), record = recs.find(r => r.id === key);
        if (!target?.game_audio || !source || saved.id !== key || saved.link?.cut !== target.id ||
            !String(saved.src).startsWith('game:') || !Number.isFinite(saved.link.offset_s) ||
            !Number.isFinite(saved.in_s) || !Number.isFinite(saved.out_s) || saved.in_s < 0 ||
            saved.out_s <= saved.in_s || saved.out_s * AU().sr > +source.frames + 1 ||
            !Array.isArray(saved.link.source_s) || !saved.link.source_s.every(Number.isFinite) ||
            record?.['~added'] || record?.['~deleted'] || !record?.link?.cut || record.link.cut === target.id)
          throw httpError(409, 'Expected a displaced linked audio clip and a matching saved source for ' + key);
        const was = AU().byId.get(key);
        if (was && was.src !== saved.src) throw httpError(409, 'The source changed for ' + key);
        amark(key, was);
        // Remove the stray reassignment. Keep unrelated user overrides and restore
        // the original source anchor, so later trims derive from the original take.
        delete record.link;
        if (Object.keys(record).length === 1) recs.splice(recs.indexOf(record),1);
        const now = aview({ ...saved, start_s: q6(+target.start_s + saved.link.offset_s) }, 'game', { follows: true });
        AU().byId.set(key, now); aNow.set(key, now); restoredGame.add(key);
        results.push({ op: c.op, clip: c.clip, audio: key }); break;
      }
      case 'audio_set': {
        need(c, 'clip', 'fields'); const a = acur(c.clip, c.op), f = {};
        if (typeof c.fields !== 'object' || Array.isArray(c.fields)) throw httpError(400, 'audio_set: fields must be an object. ' + COMMANDS.audio_set);
        for (const [k, v] of Object.entries(c.fields)) {
          if (v === null) { if (!(k in AFIELDS) && !['fade_shape', 'mute', 'label', 'voice_fx'].includes(k)) throw httpError(400, `audio_set: "${k}" cannot be removed.`); f[k] = null; }
          else if (AFIELDS[k]) { const x = Number(v); if (!Number.isFinite(x)) throw httpError(400, `audio_set: "${k}" must be a number.`); f[k] = Math.round(Math.min(AFIELDS[k][1], Math.max(AFIELDS[k][0], x)) * 1e4) / 1e4; }
          else if (k === 'fade_shape') { if (!['linear', 'hann'].includes(v)) throw httpError(400, 'audio_set: fade_shape is "linear" or "hann".'); f[k] = v; }
          else if (k === 'mute') f[k] = !!v;
          else if (k === 'voice_fx') f[k] = vfx(v, 'audio_set') || { preset: 'off' };
          else if (k === 'label') f[k] = String(v).slice(0, 200);
          else throw httpError(400, `audio_set: "${k}" is not set here (start, in and out: audio_move, audio_trim, audio_slip). ${COMMANDS.audio_set}`);
        }
        const len = a.out_s - a.in_s; if (f.fade_in_s > len) f.fade_in_s = q6(len); if (f.fade_out_s > len - (f.fade_in_s ?? a.fade_in_s ?? 0)) f.fade_out_s = q6(Math.max(0, len - (f.fade_in_s ?? a.fade_in_s ?? 0)));
        aput(a.id, f); results.push({ op: c.op, clip: a.id }); break;
      }
      case 'audio_delete': { need(c, 'clip'); adel(acur(c.clip, c.op).id); results.push({ op: c.op, clip: String(c.clip) }); break; }
      case 'audio_detach': {
        need(c, 'clip', 'src', 'file_s0'); const a = acur(c.clip, c.op), gc = a.follows && !a.added && a.link?.cut != null ? at('cut', String(a.link.cut)) : null;
        if (!gc?.game_audio) throw httpError(400, `audio_detach: ${a.id} is not a cut's own clip audio (it is already a clip of its own).`);
        if (Math.abs(+(a.link.speed ?? 1) - 1) > 1e-6) throw httpError(400, `audio_detach: ${gc.id} plays at another speed; its sound stays attached.`);
        const s0 = +a.link.source_s?.[0], f0 = num(c, 'file_s0'); if (!Number.isFinite(s0)) throw httpError(400, `audio_detach: ${a.id} has no source time.`);
        const f = path.resolve(String(c.src)), tw = mapped(E.root), inV = inside(E.root, f), inT = !inV && inside(tw, f), info = isFile(f) && (inV || inT) ? audioFileInfo(f) : null;
        if (!info || info.rate !== AU().sr) throw httpError(400, `audio_detach: ${fwd(f)} is not a ${AU().sr} Hz sound file in the video folder or its mapped media folder.`);
        const rel = fwd(path.relative(inV ? E.root : tw, f)), sid = 'add:' + rel, flen = info.frames / info.rate, len = a.end_s - a.start_s, inn = q6(Math.max(0, s0 - f0));
        const ad = D('aud'); lists.aud(); ad.data.sources = { ...(ad.data.sources || {}), [sid]: { path: fwd(f), url: fwd(path.relative(E.app, path.join(E.root, rel))), frames: info.frames, channels: info.channels } };
        let n = 1; const taken = (x) => AU().ids.has(x) || AU().byId.has(x) || lists.aud().some((r) => r.id === x); while (taken('A-' + n)) n++; const nid = 'A-' + n;
        let st = a.start_s, i0 = inn, o0 = Math.min(flen, inn + len);   // optional trim in the same step (an edge dragged past what the cut makes): never before or after the file
        if (c.start_s != null) { st = Math.max(0, num(c, 'start_s')); i0 = inn + (st - a.start_s); if (i0 < 0) { st -= i0; i0 = 0; } }
        if (c.end_s != null) o0 = Math.min(flen, inn + (num(c, 'end_s') - a.start_s));
        if (!(o0 - i0 >= MIN_ACLIP)) throw httpError(400, `audio_detach: ${a.id} would be shorter than ${MIN_ACLIP} s.`);
        const clip = { src: sid, start_s: q6(st), in_s: q6(i0), out_s: q6(o0), gain_db: a.gain_db || 0, label: `${gc.id} sound`, link: { cut: gc.id, offset_s: q6(st - +gc.start_s), sync_s0: q6(f0) },
          ...(a.fade_in_s ? { fade_in_s: a.fade_in_s } : {}), ...(a.fade_out_s ? { fade_out_s: a.fade_out_s } : {}), ...(a.fade_shape ? { fade_shape: a.fade_shape } : {}) };
        amark(nid, null); AU().ids.add(nid); lists.aud().push({ id: nid, '~added': { track: 'game', ...clip } });
        const shown = aview({ ...clip, id: nid }, 'game', { own: true, added: true }); AU().byId.set(nid, shown); aNow.set(nid, shown);
        mark('cut', gc.id); delete gc.game_audio;   // the generator no longer makes the cut's own sound: this clip is it now
        results.push({ op: c.op, clip: nid, was: a.id, cut: gc.id, start_s: clip.start_s, end_s: shown.end_s }); break;
      }
      case 'audio_recover': {
        need(c, 'cut', 'src', 'file_s0', 's0'); const gc = at('cut', String(c.cut)); if (!gc) throw httpError(404, `audio_recover: no clip "${c.cut}".`);
        const sp = +(gc.speed ?? 1); if (!(sp > 0)) throw httpError(400, `audio_recover: ${gc.id} holds a frame (speed 0): it has no sound.`);
        if (Math.abs(+(c.speed ?? sp) - sp) > 1e-6) throw httpError(400, `audio_recover: the sound file was made for ${c.speed}×, ${gc.id} plays at ${sp}×.`);
        const tk = recoverTrack(AU(), c.track); if (!tk) throw httpError(400, 'audio_recover: this edit has no sound track to put it on.');
        if (gc.game_audio && AU().byId.has('G-' + gc.id)) adel('G-' + gc.id);   // its own clip audio (made at another speed) goes as a delete of its own, so an undo brings it back
        if ([...AU().byId.values()].some((x) => x.link?.cut === gc.id && x.track === tk)) throw httpError(409, `audio_recover: ${gc.id} already has its sound on ${tk}.`);   // a second request (two windows, a double click) never stacks a copy
        const f = path.resolve(String(c.src)), tw = mapped(E.root), inV = inside(E.root, f), inT = !inV && inside(tw, f), info = isFile(f) && (inV || inT) ? audioFileInfo(f) : null;
        if (!info || info.rate !== AU().sr) throw httpError(400, `audio_recover: ${fwd(f)} is not a ${AU().sr} Hz sound file in the video folder or its mapped media folder.`);
        const rel = fwd(path.relative(inV ? E.root : tw, f)), sid = 'add:' + rel, flen = info.frames / info.rate, f0 = num(c, 'file_s0'), len = +gc.end_s - +gc.start_s;
        const i0 = q6(Math.max(0, (num(c, 's0') - f0) / sp)), o0 = q6(Math.min(flen, i0 + len));   // a stretched file: one of its seconds is one second of the timeline if (!(o0 - i0 >= MIN_ACLIP)) throw httpError(400, `audio_recover: the footage has no sound under ${gc.id}.`);
        const ad = D('aud'); lists.aud(); ad.data.sources = { ...(ad.data.sources || {}), [sid]: { path: fwd(f), url: fwd(path.relative(E.app, path.join(E.root, rel))), frames: info.frames, channels: info.channels } };
        let n = 1; const taken = (x) => AU().ids.has(x) || AU().byId.has(x) || lists.aud().some((r) => r.id === x); while (taken('A-' + n)) n++; const nid = 'A-' + n;
        const gains = [...AU().byId.values()].filter((x) => x.track === tk && Number.isFinite(+x.gain_db)).map((x) => +x.gain_db).sort((x, y) => x - y), gain = gains.length ? q6(gains[gains.length >> 1]) : 0;   // the usual level on that track
        const clip = { src: sid, start_s: q6(+gc.start_s), in_s: i0, out_s: o0, gain_db: gain, fade_in_s: 0.05, fade_out_s: 0.05, label: `${gc.id} sound`, link: { cut: gc.id, offset_s: 0, sync_s0: q6(f0), ...(Math.abs(sp - 1) > 1e-6 ? { speed: sp } : {}) } };
        if (gc.game_audio) { mark('cut', gc.id); delete gc.game_audio; }   // this clip is its sound now: the generator never makes a second one from the cut's span
        amark(nid, null); AU().ids.add(nid); lists.aud().push({ id: nid, '~added': { track: tk, ...clip } });
        const shown = aview({ ...clip, id: nid }, tk, { own: true, added: true }); AU().byId.set(nid, shown); aNow.set(nid, shown);
        results.push({ op: c.op, clip: nid, cut: gc.id, track: tk, start_s: clip.start_s, end_s: shown.end_s, gain_db: gain }); break;
      }
      case 'audio_sync': {
        need(c, 'clip'); const a = acur(c.clip, c.op), L = a.link || {}, cid = L.cut ?? L.was_cut, gc = cid != null ? at('cut', String(cid)) : null;
        if (!gc || L.sync_s0 == null) throw httpError(400, `audio_sync: ${a.id} is not a detached cut sound (audio_detach makes those).`);
        const cl = gc.clip && typeof gc.clip === 'object' ? gc.clip : {}, sp = +(gc.speed ?? 1);
        const fsp = +(L.speed ?? 1); if (Math.abs(sp - fsp) > 1e-6) throw httpError(400, `audio_sync: ${a.id} was made for ${fsp}×, ${gc.id} plays at ${sp}×: change its speed again to remake its sound.`);   // a stretched file: one of its seconds is one timeline second, sp source seconds
        const sIn = gc.source_id && cl.src_id === gc.source_id && cl.start_s != null && gc.in_s != null ? +cl.start_s + +gc.in_s : gc.source_id ? +gc.source_in_s : +(gc.in_s || 0);   // the source second the cut shows at its start (as the generator reads it)
        const len = a.out_s - a.in_s, want = (sIn - +L.sync_s0) / sp + (a.start_s - +gc.start_s), inn = q6(Math.min(Math.max(0, want), Math.max(0, asrcLen(a) - len)));
        aput(a.id, { in_s: inn, out_s: q6(inn + len), link: { ...Object.fromEntries(Object.entries(L).filter(([k]) => k !== 'was_cut')), cut: gc.id, offset_s: q6(a.start_s - +gc.start_s) } });
        results.push({ op: c.op, clip: a.id, cut: gc.id, in_s: inn, exact: Math.abs(inn - want) < 1e-3 }); break;
      }
      case 'audio_add': {
        need(c, 'src', 'track', 'start_s'); const key = String(c.track).replace(/^a:/, ''), t = AU().tracks.find((x) => x.key === key); if (!t) throw httpError(404, `audio_add: no sound track "${c.track}".`);
        let f = path.resolve(String(c.src)), inV = inside(E.root, f), inT = !inV && inside(mapped(E.root), f); const tw = mapped(E.root), name = path.basename(f);
        if (!path.isAbsolute(String(c.src))) throw httpError(400, 'audio_add: src must be an absolute path. ' + COMMANDS.audio_add);
        if (!inV && !inT) throw httpError(400, `audio_add: ${fwd(f)} is outside the video folder and its mapped media folder (the player can only load files there): copy it into the video's folder first.`);
        if (!isFile(f)) throw httpError(404, `audio_add: no file ${fwd(f)}.`);
        let info = audioFileInfo(f);
        if (!info || info.rate !== AU().sr) {   // any other sound (MP3, M4A, Opus, AIFF, a video's sound, another sample rate): a WAV of it is made once beside the video's media, the file itself is not touched
          const st = fs.statSync(f), wav = path.join(tw, 'audio-clips', 'added', path.parse(f).name.replace(/[^\w-]+/g, '-').slice(0, 60) + '-' + sha(`${f}|${st.size}|${st.mtimeMs}|${AU().sr}`).slice(0, 10) + '.wav');
          if (!isFile(wav)) toWav(f, wav, AU().sr); f = wav; inV = inside(E.root, f); inT = !inV; info = audioFileInfo(f);
          if (!info) throw httpError(400, `audio_add: ${name} has no sound that can be read.`);
        }
        const rel = fwd(path.relative(inV ? E.root : tw, f)), sid = 'add:' + rel, len = info.frames / info.rate;
        const inn = c.in_s == null ? 0 : Math.min(Math.max(0, num(c, 'in_s')), len), out = c.out_s == null ? len : Math.min(len, num(c, 'out_s'));
        if (!(out - inn >= MIN_ACLIP)) throw httpError(400, `audio_add: in_s .. out_s must hold at least ${MIN_ACLIP} s of the file (it is ${q6(len)} s long).`);
        const ad = D('aud'); lists.aud(); ad.data.sources = { ...(ad.data.sources || {}), [sid]: { path: fwd(f), url: fwd(path.relative(E.app, path.join(E.root, rel))), frames: info.frames, channels: info.channels } };
        let n = 1; const taken = (x) => AU().ids.has(x) || AU().byId.has(x) || lists.aud().some((r) => r.id === x); while (taken('A-' + n)) n++; const nid = 'A-' + n;
        const clip = { src: sid, start_s: q6(Math.max(0, num(c, 'start_s'))), in_s: q6(inn), out_s: q6(out), gain_db: c.gain_db == null ? 0 : Math.round(Math.min(24, Math.max(-60, Number(c.gain_db) || 0)) * 100) / 100, label: c.label ? String(c.label).slice(0, 120) : name };
        amark(nid, null); AU().ids.add(nid); lists.aud().push({ id: nid, '~added': { track: key, ...clip } });
        const shown = aview({ ...clip, id: nid }, key, { own: true, added: true }); AU().byId.set(nid, shown); aNow.set(nid, shown);
        results.push({ op: c.op, clip: nid, track: key, src: sid, start_s: clip.start_s, end_s: shown.end_s }); break;
      }
      case 'audio_track': {
        need(c, 'track'); const key = String(c.track).replace(/^a:/, ''), t = AU().tracks.find((x) => x.key === key); if (!t) throw httpError(404, `audio_track: no sound track "${c.track}".`);
        const f = {}; if (c.gain_db !== undefined) { const x = Number(c.gain_db); if (!Number.isFinite(x)) throw httpError(400, 'audio_track: gain_db must be a number.'); f.gain_db = Math.round(Math.min(24, Math.max(-60, x)) * 100) / 100; }
        if (c.mute !== undefined) f.mute = !!c.mute; if (c.voice_fx !== undefined) f.voice_fx = vfx(c.voice_fx, 'audio_track'); if (!Object.keys(f).length) throw httpError(400, 'audio_track: give gain_db, mute or voice_fx.');
        const rid = 'track:' + key; amark(rid, { gain_db: t.gain_db, mute: t.mute, voice_fx: t.voice_fx || null }); Object.assign(arec(rid), f); Object.assign(t, f); aNow.set(rid, { gain_db: t.gain_db, mute: t.mute, voice_fx: t.voice_fx || null });
        results.push({ op: c.op, track: key, gain_db: t.gain_db, mute: t.mute, voice_fx: t.voice_fx || null }); break;
      }
      case 'audio_ripple': {
        const list = (c.edits || [c]).map((x) => ({ at: Number(x.at_s), len: Number(x.len_s) }));
        if (!list.length || list.some((x) => !Number.isFinite(x.at) || !Number.isFinite(x.len) || x.at < 0)) throw httpError(400, 'audio_ripple: give at_s and len_s (seconds). ' + COMMANDS.audio_ripple);
        const keys = new Set(c.tracks ? [].concat(c.tracks).map((k) => String(k).replace(/^a:/, '')) : AU().tracks.map((t) => t.key));
        let n = 0; for (const x of list.filter((y) => Math.abs(y.len) >= 0.001).sort((p, q) => q.at - p.at)) n += aripple(q6(x.at), q6(x.len), keys);   // the latest first: the earlier points are still where they were
        results.push({ op: c.op, changed: n }); break;
      }
    }
  }
  // the sound linked to a picture goes with it, as in Premiere: a footage cut's clip audio (link.cut), a graphic's or card's SFX (link.slot). The picture
  // moved: the sound moves by as much; the picture deleted: its sound goes too. Not the sound this step already changed (a ripple shifted it already).
  // one card per id: a graphics-plan entry with a plan card's id is that card's twin and follows it
  if (E.gfxFile) for (const b of [...before.values()].filter((x) => x.kind === 'card')) {
    const card = at('card', b.id), tw = lists.gfx().find((x) => x.id === b.id); if (!tw) continue;
    const s = card ? +card.start_s : 0, e = card ? q6(+card.end_s + (+card.hold_after_s || 0)) : 0;
    if (card && +tw.start_s === s && +tw.end_s === e) continue;
    mark('gfx', tw.id); if (!card) { lists.gfx().splice(lists.gfx().indexOf(tw), 1); continue; }
    const d = s - +tw.start_s; if (Array.isArray(tw.beats)) for (const x of tw.beats) if (x && Number.isFinite(+x.at)) x.at = q6(+x.at + d);
    tw.start_s = s; tw.end_s = e; dur(tw);
  }
  // linked trim: a cut trimmed (start or length changed) keeps its own clip audio where it was; an edge they shared goes with the picture
  for (const b of [...before.values()].filter((x) => x.kind === 'cut' && x.before?.game_audio)) {
    const now = at('cut', b.id), was = b.before; if (!now?.game_audio || JSON.stringify(now.game_audio) !== JSON.stringify(was.game_audio)) continue;   // gone, or its span set in this step
    const ds = +now.start_s - +was.start_s, L0 = +was.end_s - +was.start_s, L1 = +now.end_s - +now.start_s; if (Math.abs(L1 - L0) < 1e-4) continue;   // moved whole: the sound moves with it
    const g = was.game_audio, f0 = +g.from_s, t0 = +g.to_s; let f = Math.abs(f0) < 1e-3 ? 0 : f0 - ds, t = Math.abs(t0 - L0) < 1e-3 ? L1 : t0 - ds;
    if (f0 >= 0 && f < 0) f = 0; if (t0 <= L0 + 1e-3 && t > L1) t = L1;
    if (t - f >= MIN_ACLIP) now.game_audio = { ...g, from_s: q6(f), to_s: q6(t) }; else delete now.game_audio;
  }
  // the sound linked to a picture goes with it, as in Premiere: a footage cut's sound (link.cut), a graphic's or card's SFX (link.slot). The picture moved: the
  // sound moves by as much (one placed from its cut needs nothing); deleted: its sound goes too; moved or deleted alone (linked: false): the sound stays where it is.
  // Not the sound this step already changed (a ripple shifted it already).
  const pics = [...before.values()].filter((b) => (b.kind === 'cut' || b.kind === 'gfx' || b.kind === 'card') && b.before);
  if (pics.length && audioBase(E)) {
    const moved = new Map();
    for (const b of pics) {
      const now = at(b.kind, b.id), was = b.before;
      if (!now) moved.set(b.id, { gone: true });
      else { const d = +now.start_s - +was.start_s; if (Math.abs(d) > 1e-6) moved.set(b.id, { d, whole: Math.abs((+now.end_s - +now.start_s) - (+was.end_s - +was.start_s)) < 1e-4 }); }
    }
    if (moved.size) for (const a of [...AU().byId.values()]) {
      const k = a.link?.cut ?? a.link?.slot, m = k != null && moved.get(String(k)); if (!m || before.has('aud:' + a.id)) continue;
      const alone = solo.has(String(k)), game = a.follows && !a.added && !!at('cut', String(a.link.cut))?.game_audio;   // a cut's own clip audio: made from the cut by the generator
      if (m.gone) { if (alone) { const { cut, slot, offset_s, ...rest } = a.link; aput(a.id, { link: { ...rest, ...(cut != null ? { was_cut: cut } : {}), ...(slot != null ? { was_slot: slot } : {}) }, start_s: q6(a.start_s) }); } else adel(a.id); continue; }
      if (a.follows) { if (!game && (alone || !m.whole)) aput(a.id, { link: { ...a.link, offset_s: q6(+a.link.offset_s - m.d) } }); continue; }   // placed from its cut: it stays put when the picture went alone or was trimmed
      if (m.whole && !alone) aput(a.id, { start_s: q6(Math.max(0, a.start_s + m.d)) });
    }
  }
  // PINNED GRAPHICS: a graphic pinned to a moment of a clip (entry.pin = {kind: 'cut' | 'aud', clip, src, src_s}: the second of the clip's own media at the
  // graphic's start) goes where that moment is now. The clip changed in this step (moved, trimmed, split, rippled): the graphic follows its moment; the graphic
  // moved by itself: the pin takes its new moment. That moment cut away or the clip deleted (and no split piece of it holds the moment): the pin is dropped and
  // the graphic stays where it is. All in this step, so undo puts both back.
  if (!paste && E.gfxFile && (lists.gfx() || []).some((e) => e && e.pin)) {
    const pinClip = (pin) => {
      if (pin.kind === 'cut') { const k = at('cut', pin.clip); if (!k) return null; const F = spec(k), sp = F.speed == null ? 1 : +F.speed; return { id: k.id, src: F.src, track: vtrack(k), start: +k.start_s, end: +k.end_s, in: +F.in_s || 0, sp }; }
      let a = null; try { a = AU().byId.get(pin.clip); } catch { return null; } if (!a) return null; const sp = +a.speed || 1; return { id: a.id, src: a.src, track: a.track, start: +a.start_s, end: +a.end_s, in: +a.in_s || 0, sp };
    };
    const holds = (k, m) => k && m >= k.in - 1e-4 && m <= k.in + (k.end - k.start) * k.sp + 1e-4;
    const pieces = (pin, track) => pin.kind === 'cut' ? lists.cut().filter((k) => spec(k).src === pin.src && vtrack(k) === track).map((k) => pinClip({ kind: 'cut', clip: k.id })) : (() => { try { return [...AU().byId.values()].filter((a) => a.src === pin.src && a.track === track).map((a) => pinClip({ kind: 'aud', clip: a.id })); } catch { return []; } })();
    for (const e of lists.gfx()) {
      if (!e || !e.pin) continue;
      const pin = e.pin, bk = (pin.kind === 'cut' ? 'cut:' : 'aud:') + pin.clip, clipChanged = before.has(bk), gb = before.get('gfx:' + e.id), gfxMoved = gb && gb.before && Math.abs(+gb.before.start_s - +e.start_s) > 1e-6;
      const k = pinClip(pin), track = k ? k.track : pin.track;
      if (gfxMoved && !clipChanged) { mark('gfx', e.id); const t = +e.start_s; if (k && t >= k.start - 1e-4 && t <= k.end + 1e-4) e.pin = { ...pin, src_s: q6(k.in + (t - k.start) * k.sp) }; else delete e.pin; continue; }   // moved by hand: pinned to its new moment, or off the clip: no pin
      if (!clipChanged) continue;   // nothing it follows changed (just pinned, or another clip): it stays exactly where it is
      let to = holds(k, +pin.src_s) ? k : null;
      if (!to) to = pieces(pin, track).find((x) => holds(x, +pin.src_s)) || null;   // a split: the piece that holds the moment
      if (!to) { mark('gfx', e.id); delete e.pin; continue; }   // the moment is gone: the pin goes, the graphic stays
      const raw = to.start + (+pin.src_s - to.in) / to.sp, len = +e.end_s - +e.start_s, go = Math.abs(raw - +e.start_s) >= 0.5 / fps();   // under half a frame: where it is (a split never nudges it)
      if (to.id !== pin.clip || go) { mark('gfx', e.id); if (to.id !== pin.clip) e.pin = { ...pin, clip: to.id }; if (go) { const t = sf(raw); e.start_s = t; e.end_s = sf(t + len); dur(e); } }
    }
  }
  // NO BLACK FLASHES: a gap under 0.10 s between two clips of one video track is never meant. Next to a clip this step changed, the clip before the gap grows to meet the next one, as far as its footage goes, else
  // the next one starts earlier; a chapter card never moves. The footage-window pass below then keeps both inside their recordings.
  if (!cut && !paste) { const touched = new Set([...before.values()].filter((b) => b.kind === 'cut').map((b) => String(b.id)));
    if (touched.size) {
      const srcs = sourcesOf(E), GAP = 0.1, rows = new Map(), sp = (k) => { const F = spec(k); return F.speed == null ? 1 : +F.speed; };
      for (const k of lists.cut()) { const t = vtrack(k); if (!rows.has(t)) rows.set(t, []); rows.get(t).push(k); }
      for (const k of lists.card()) { if (!rows.has(1)) rows.set(1, []); rows.get(1).push(k); }   // a chapter card sits on V1
      const isCut = (k) => lists.cut().includes(k);
      const fits = (k, a, b) => { const F = spec(k); if (!F.src) return true; const R = footRoom(E, k, srcs); if (!R) return true; const s = sp(k); if (!(s > 0)) return false;
        const i0 = R.base + (+F.in_s || 0) + (a - +k.start_s) * s, i1 = i0 + (b - a) * s; return i0 >= R.lo - 1e-3 && i1 <= R.hi + 1e-3; };
      for (const row of rows.values()) {
        row.sort((p, q) => +p.start_s - +q.start_s);
        for (let i = 1; i < row.length; i++) {
          const L = row[i - 1], R = row[i], g = +R.start_s - +L.end_s;
          if (!(g > 1e-3 && g < GAP) || !(touched.has(String(L.id)) || touched.has(String(R.id)))) continue;
          if (isCut(L) && fits(L, +L.start_s, +R.start_s)) { mark('cut', L.id); L.end_s = R.start_s; dur(L); touched.add(String(L.id)); continue; }
          if (isCut(R) && fits(R, +L.end_s, +R.end_s)) { mark('cut', R.id); advance(R, -g); R.start_s = L.end_s; dur(R); touched.add(String(R.id)); }
        }
      }
    }
  }
  // FOOTAGE WINDOWS: a clip never shows more than its footage has (else its picture freezes on the last frame). A cut cut from a recording
  // (clip window, see footRoom) stops at the recording's own ends and its window grows to what it shows; the video's cutter makes the file again.
  const recut = new Set();
  if (!cut && !paste) { const srcs = sourcesOf(E);
    for (const b of before.values()) {
      if (b.kind !== 'cut') continue; const k = at('cut', b.id), R = k && footRoom(E, k, srcs); if (!R) continue;
      const F = spec(k), sp = F.speed == null ? 1 : +F.speed; if (!(sp > 0)) continue;
      let a = R.base + (+F.in_s || 0);
      if (a < R.lo - 1e-4) { k.start_s = sf(+k.start_s + (R.lo - a) / sp); F.in_s = q6(R.lo - R.base); a = R.lo; dur(k); }   // the recording starts here
      let e = a + (+k.end_s - +k.start_s) * sp;
      if (e > R.hi + 1e-3) { k.end_s = Math.max(+k.start_s + f1(), sf(+k.start_s + (R.hi - a) / sp - 0.5 / fps())); e = a + (+k.end_s - +k.start_s) * sp; dur(k); }   // ...and ends here
      if (R.win && (a < +R.win.start_s - 1e-3 || e > +R.win.end_s + 1e-3)) {   // past its window: the window grows (half a second spare), in_s keeps counting from its start
        const s0 = q6(Math.max(R.lo, Math.min(+R.win.start_s, a - 0.5))), s1 = q6(Math.min(R.hi, Math.max(+R.win.end_s, e + 0.5))), shift = +R.win.start_s - s0;
        k.clip = { ...k.clip, start_s: s0, end_s: s1 }; F.in_s = q6(a - s0); recut.add(String(k.id));
        if (shift > 1e-6 && E.gfxFile) for (const g of lists.gfx()) if (g?.pin?.kind === 'cut' && g.pin.src === F.src) { mark('gfx', g.id); g.pin = { ...g.pin, src_s: q6(+g.pin.src_s + shift) }; }   // pins count in the file's seconds
      }
    }
  }
  // a cut and its sound cut in two: each sound piece links to the picture piece it starts under. A piece of a split sound keeps its parent's link; when it starts at or after the end of that cut, the
  // next cut on the same track that continues the same footage takes it, at the same place on the timeline.
  if (results.some((r) => r.op === 'split' || r.op === 'audio_split' || r.op === 'ripple') && audioBase(E) && AU()) {
    const cuts = lists.cut(), byId = new Map(cuts.map((k) => [String(k.id), k])), e3 = 0.5 / (E.cfg.fps || 30);   // half a frame: a sound cut is not snapped to frames
    const from = (k) => String(winOf(k)?.src_id ?? spec(k).src ?? '');   // the recording it shows (each piece has its own footage file)
    const audioHalves = new Set(results.filter(r => r.op === 'audio_split').map(r => r.new_clip));
    // Neighbouring shots can use the exact same recording. Only a split in
    // this transaction can transfer a link. A ripple alone never does.
    const next = (k, audio) => cuts.find((n) => n !== k &&
      (audioHalves.has(audio.id) || splitOrigin.get(String(n.id)) === (splitOrigin.get(String(k.id)) ?? String(k.id))) &&
      vtrack(n) === vtrack(k) && Math.abs(+n.start_s - +k.end_s) < e3 && from(n) === from(k));
    for (const a of [...AU().byId.values()]) {
      if (a.link?.cut == null) continue;   // a clip placed from its cut too (follows): it keeps its place, from its new cut
      const L = byId.get(String(a.link.cut)); if (!L) continue;
      // Generated clip audio belongs to its cut, even after a ripple longer
      // than that cut. Only split pieces can need a different parent.
      if (a.follows && !a.added && a.track === 'game' && L.game_audio) continue;
      const start = a.follows && Number.isFinite(a.link.offset_s)
        ? +L.start_s + a.link.offset_s : +a.start_s;
      let R = L; for (let g = 0; g < 50 && start >= +R.end_s - e3; g++) { const n = next(R, a); if (!n) break; R = n; }
      if (R !== L) aput(a.id, { link: { ...a.link, cut: R.id, offset_s: q6(start - +R.start_s) } });
    }
  }
  // THE VIDEO'S LENGTH is where its picture and narration end. Every step that moves picture or sound sets it again.
  if (!cut && !paste && [...before.values()].some((b) => b.kind === 'cut' || b.kind === 'card' || b.kind === 'aud' || b.kind === 'gfx') && docs.plan) {
    const pd = D('plan').data, ends = [...lists.cut(), ...lists.card()].map((k) => +k.end_s).filter(Number.isFinite);
    let au = null; try { au = AU(); } catch { /* a video with no sound list */ }
    if (au) for (const a of au.byId.values()) if (a.track === 'narration' && Number.isFinite(+a.end_s)) ends.push(+a.end_s);
    const L = ends.length ? q6(Math.max(...ends)) : 0, was = Number(pd.narration?.duration_s);
    if (L > 0 && pd.narration && typeof pd.narration === 'object' && !(Math.abs(was - L) < 1e-3)) {
      if (!before.has('pkey:narration')) before.set('pkey:narration', { kind: 'pkey', id: 'narration', before: clone(pd.narration) });
      pd.narration.duration_s = L;
      if (Array.isArray(pd.scenes) && pd.scenes.length) { if (!before.has('pkey:scenes')) before.set('pkey:scenes', { kind: 'pkey', id: 'scenes', before: clone(pd.scenes) }); pd.scenes.at(-1).end_s = L; }
    }
  }
  // two clips of one track never overlap, and a clip keeps at least a frame
  const items = [...before.values()].map(({ pos, ...b }) => {   // pos: where the item was and is in its list, so an undo or redo puts it back in its place
    if (b.kind === 'pkey') return { ...b, after: clone(D('plan').data[b.id]) };
    const after = clone(at(b.kind, b.id)); b.pos = [pos, posOf(b.kind, b.id)]; if (b.kind !== 'aud') return { ...b, after };
    if (restoredGame.has(b.id)) return { ...b, after, pa: {full:aNow.get(b.id)}, pb: aWas.get(b.id) ? {full:aWas.get(b.id)} : {gone:true} };
    const pa = pinOf(b.before, after, aNow.get(b.id) ?? null), pb = pinOf(after, b.before, aWas.get(b.id) ?? null);   // what the sound shows until the generator ran: now (and on redo), on undo
    return { ...b, after, ...(pa ? { pa } : {}), ...(pb ? { pb } : {}) };
  });
  for (const it of items) if (it.after && it.kind !== 'note' && it.kind !== 'aud' && it.kind !== 'pkey' && !(it.after.end_s - it.after.start_s >= 0.03)) throw httpError(400, `${it.id} would be shorter than a frame. Nothing was changed.`);
  const audTouched = items.some((i) => i.kind === 'aud');
  const changedCuts = new Set(items.filter((i) => i.kind === 'cut' && i.after).map((i) => i.id));
  if (changedCuts.size) {
    const sorted = lists.cut().slice().sort((a, b) => (a.track > 1 ? a.track : 1) - (b.track > 1 ? b.track : 1) || a.start_s - b.start_s);
    for (let i = 1; i < sorted.length; i++) { const a = sorted[i - 1], b = sorted[i]; if ((a.track > 1 ? a.track : 1) === (b.track > 1 ? b.track : 1) && a.end_s > b.start_s + 1e-3 && (changedCuts.has(a.id) || changedCuts.has(b.id))) throw httpError(409, `${a.id} and ${b.id} would overlap on V${a.track > 1 ? a.track : 1}. Nothing was changed.`); }
  }
  const fileOut = cueJobs.length ? cueFilesAfter(E, D('plan').data, cueJobs) : [];   // read and changed before anything is written: a broken cue file changes nothing
  let wrote = false; for (const [k, d] of Object.entries(docs)) { if (k === 'aud') { if (!audTouched) continue; aovWrite(d); } wrote = saveDoc(d) || wrote; }
  for (const f of fileOut) { items.push({ kind: 'file', id: fwd(path.resolve(E.root,path.relative(E.partsRoot,f.file))), before: f.before == null ? null : putBlob(E, f.before), after: putBlob(E, f.after) }); writeAtomic(f.file, f.after); wrote = true; }
  if (docs.plan) recordOverrides(E, docs.plan.data, items.map((i) => ({ kind: i.kind, id: i.id, from: i.before, to: i.after })));
  if (state) store.writeJson(stateFile(E), state);
  if (wrote && audTouched) {   // shown as this step left it until the generator has run
    let P = apins.get(id); if (!P) apins.set(id, (P = new Map()));
    for (const it of items) if (it.kind === 'aud') { const v = aNow.get(it.id); P.set(it.id, { p: it.id.startsWith('track:') ? { fields: v } : v ? { full: v } : { gone: true }, at: ++pinClock }); }
  }
  if (wrote && (audTouched || docs.plan || docs.gfx)) scheduleRegen(E);   // the clip list again: the overrides changed, or the picture its clip audio follows
  if (wrote && items.some((i) => JSON.stringify(i.before) !== JSON.stringify(i.after))) {
    const u = readUndo(E), label = (asked ? `asked: "${asked}" · ` : '') + (named ? String(named).slice(0, 200) : commands.map((c) => c.op + (c.clip ? ' ' + c.clip : c.id ? ' ' + c.id : '')).slice(0, 4).join(', ')), top = u.undo.at(-1);
    const closing = closeNote && commands.length === 1 && commands[0].op === 'marker_done';
    const sameChange = closing && top && top.by === by && Date.now() - Date.parse(top.at) < 15 * 60e3 &&
      top.items.every(i => i.kind !== 'note' || i.id === commands[0].id);
    if (sameChange || (join && top && join(top))) { top.dirty = true; for (const it of items) { const same = top.items.find((x) => x.kind === it.kind && x.id === it.id); if (same) { same.after = it.after; if (same.pos && it.pos) same.pos[1] = it.pos[1]; if (it.kind === 'aud') { const pa = pinOf(same.before, it.after, aNow.get(it.id) ?? null); if (pa) same.pa = pa; else delete same.pa; } } else top.items.push(it); } top.label = (top.label + ', ' + label).slice(0, 200); }
    else u.undo.push({ by, at: new Date().toISOString(), label, items, ...(churn ? { churn } : {}) });
    u.undo = u.undo.slice(-200); u.redo = []; writeUndo(E, u);
    if (fileOut.length) pruneBlobs(E, u);
  }
  if (wrote) syncNotes(E, { adopt: true });
  if (wrote || state) markPending(E);   // Launchpad's own changes sent their own shift: the timeline now is the notes' timeline
  cache.delete(id); changedNow(id);
  if (noteHook) for (const it of items) if (it.kind === 'note') { try { noteHook({ edit: id, note: it.after, before: it.before, change: !it.before ? 'marker_add' : !it.after ? 'marker_delete' : it.after.result && it.after.result_at !== it.before.result_at ? 'marker_done' : it.after.status !== it.before.status ? (it.after.status === 'done' ? 'marker_done' : 'marker_reopen') : 'marker_set', by }); } catch (err) { console.error('[launchpad editor] note hook', err); } }
  if (cut) results.push({op:'cut', ...rememberClipboard({...cut,cut:true}, cutKey || undefined)});
  if (recut.size) recutFootage(E, [...recut]);

  for (const r of results) if (['trim', 'set', 'add'].includes(r.op) && r.clip && r.end_s != null) {   // say what the timeline shows, not what was asked
    const k = docs.plan && at('cut', String(r.clip)); if (k && +k.end_s < r.end_s - 0.01) { r.end_s = +k.end_s; r.note = 'Stopped where the recording ends; the rest stays empty. Use another shot, an earlier in point or a lower speed to fill it.'; }
  }
  return { ok: true, by, results, ...(recut.size ? { footage: [...recut] } : {}) };
}
/** One step back or forward in the edit's shared history: each clip the step touched is put back as it was. */
function step(id, dir, by) {
  const E = get(id), u = readUndo(E), entry = (dir === 'undo' ? u.undo : u.redo).pop();
  if (!entry) throw httpError(400, dir === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.');
  const docs = { plan: planDoc(E), gfx: gfxDoc(E), notes: notesDoc(E), ...(entry.items.some((i) => i.kind === 'aud') ? { aud: aovDoc(E) } : {}) };
  const lists = { cut: () => (docs.plan.data.cuts ||= []), card: () => (docs.plan.data.chapter_cards ||= []), gfx: () => (docs.gfx.data.entries ||= []), note: () => docs.notes.data.notes, aud: () => aovRecords(docs.aud) };
  // undo: the last change first, so each item goes back into the list as it was when it changed; redo: what goes first, then what comes back, in its final order
  const order = dir === 'undo' ? [...entry.items].reverse() : [...entry.items.filter((i) => !i.after), ...entry.items.filter((i) => i.after).sort((a, b) => (a.pos?.[1] ?? 0) - (b.pos?.[1] ?? 0))];
  for (const it of order) {
    if (it.kind === 'aud' && it.addedSource) {
      const {key,record} = it.addedSource, ad = docs.aud.data;
      if (dir === 'redo') ad.sources = {...ad.sources,[key]:record};
      else if (ad.sources) {
        delete ad.sources[key];
        if (!Object.keys(ad.sources).length) delete ad.sources;
      }
    }
    if (it.kind === 'file') { restoreFile(E, it, dir); continue; }   // a cue file: back as it was, unless rebuilt since
    if (it.kind === 'pkey') { const want = dir === 'undo' ? it.before : it.after; if (want == null) delete docs.plan.data[it.id]; else docs.plan.data[it.id] = clone(want); continue; }
    const list = lists[it.kind](), i = list.findIndex((x, j) => (it.kind === 'card' ? cardId(x, j) : x.id) === it.id), want = dir === 'undo' ? it.before : it.after;
    const from = dir === 'undo' ? it.after : it.before;
    if (!want) { if (i >= 0) list.splice(i, 1); }
    else if (i >= 0 && from) { const cur = list[i]; for (const k of new Set([...Object.keys(want), ...Object.keys(from)])) if (JSON.stringify(want[k]) !== JSON.stringify(from[k])) { if (want[k] === undefined) delete cur[k]; else cur[k] = clone(want[k]); } }   // only the fields this step changed: what was changed since stays
    else if (i >= 0) list[i] = clone(want);
    else if (Array.isArray(it.pos) && it.pos[dir === 'undo' ? 0 : 1] >= 0) list.splice(Math.min(it.pos[dir === 'undo' ? 0 : 1], list.length), 0, clone(want));   // back in its place
    else if (it.kind === 'cut') { const at = list.findIndex((x) => x.start_s > want.start_s); list.splice(at < 0 ? list.length : at, 0, clone(want)); } else list.push(clone(want));
  }
  for (const k of ['plan', 'notes']) saveDoc(docs[k]); if (E.gfxFile) saveDoc(docs.gfx);
  if (docs.aud) {   // the sound clips' overrides back as they were; until the generator ran again, the timeline shows them as the step left them
    aovWrite(docs.aud); saveDoc(docs.aud); let P = apins.get(id); if (!P) apins.set(id, (P = new Map()));
    for (const it of entry.items) if (it.kind === 'aud') { const p = dir === 'undo' ? it.pb : it.pa; if (p) P.set(it.id, { p, at: ++pinClock }); else P.delete(it.id); }
  }
  if (entry.items.some((i) => i.kind !== 'note')) scheduleRegen(E);
  { const ids = entry.items.filter((i) => i.kind === 'cut' && JSON.stringify(i.before?.clip ?? null) !== JSON.stringify(i.after?.clip ?? null)).map((i) => String(i.id)); if (ids.length) recutFootage(E, ids); }
  recordOverrides(E, docs.plan.data, entry.items.map((i) => (dir === 'undo' ? { kind: i.kind, id: i.id, from: i.after, to: i.before } : { kind: i.kind, id: i.id, from: i.before, to: i.after })));
  (dir === 'undo' ? u.redo : u.undo).push(entry); writeUndo(E, u);
  syncNotes(E, { adopt: true });
  markPending(E);
  cache.delete(id); changedNow(id);
  return { ok: true, by, results: [{ op: dir, label: entry.label, was_by: entry.by }] };
}
export function addCatalog(id, file) {
  const f = path.resolve(String(file || '').trim().replace(/^"|"$/g, ''));
  if (!/\.csv$/i.test(f) || !isFile(f)) throw httpError(400, 'Give the full path of a catalog.csv file.');
  const idx = readIndex()[id] || {}; remember(id, { catalogs: [...new Set([...(idx.catalogs || []), fwd(f)])] }); cache.delete(id); changedNow(id);
}

// ---------- live: tell the pages when an edit's files change, whoever changed them ----------
const active = new Map();   // id -> { until, sig }
let notify = null, timer = null;
const signature = (E) => [E.planFile, E.gfxFile, E.notesFile, stateFile(E), undoFile(E), E.kind === 'video' && audioFile(E), E.kind === 'video' && aovFile(E)].map((f) => (f ? mtime(f) : 0)).join('|') + '|' + playerRev(E);
/**
 * The player's own code as it is on disk: the core template (index.html, player/, its assets) and a video's copy (animation/player/,
 * player.config.js). The editor reloads its player when this changes, at a pause, never mid-play.
 */
// ---------- footage windows ----------
// A plan cut with clip {src_id, start_s, end_s} shows footage/<cut>.mp4: that stretch of its recording (storyboard/footage/sources.json), cut by the video's own
// animation/scripts/cut-footage.cjs (it cuts again only what changed); the cut's in_s counts from the window's start.
const lens = new Map(), END_PAD = 0.07;   // a container's length runs a frame or two past its last picture
/** A media file's length in seconds (ffprobe, cached by size and time); null when unknown. */
const recLens = new Map();   // a recording's length by path: recordings never change, so a refresh asks the disk nothing (a relink names a new path)
function recLen(f) { if (recLens.has(f)) return recLens.get(f); const d = mediaLen(f); if (d != null) recLens.set(f, d); return d; }
function mediaLen(f) {
  let st; try { st = fs.statSync(f); } catch { return null; } const key = `${f}|${st.size}|${st.mtimeMs}`; if (lens.has(key)) return lens.get(key);
  let d = null; try { d = Number(execFileSync(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8', timeout: 20000, env:workerEnv(), windowsHide: true }).trim()) || null; } catch { /* no ffprobe */ }
  lens.set(key, d); return d;
}
const sourcesOf = (E) => { try { const j = JSON.parse(fs.readFileSync(path.join(E.root, 'storyboard', 'footage', 'sources.json'), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; } };
const cutterOf = E => {
  if (E.kind !== 'video' || !ws.trustedProject(E.root)) return null;
  const file = path.join(E.app, 'scripts', 'cut-footage.cjs');
  return inside(E.root, file) && isFile(file) ? file : null;
};
const winOf = (k) => (k && k.footage == null && k.clip && typeof k.clip === 'object' && k.clip.src_id && Number.isFinite(+k.clip.start_s) && Number.isFinite(+k.clip.end_s) ? k.clip : null);
/** What a cut's footage can show, in source seconds: {base (source second of in_s 0), lo, hi (the ends it may reach), win (a window that grows) | null}.
 *  A cut from a recording the cutter can cut again: the recording's ends; otherwise the ends of its own file. Null when not known. */
function footRoom(E, k, srcs) {   // a recording's length comes from sources.json (duration_s): a refresh never runs ffprobe
  const F = spec(k); if (!F.src) return null; const w = path.isAbsolute(String(F.src)) ? null : winOf(k);   // a cut that plays the whole recording counts in_s from the file's start, not its window
  if (w && cutterOf(E)) { const s = srcs.find((x) => x && x.id === w.src_id), L = s?.file && !s.sections ? (+s.duration_s > 0 ? +s.duration_s : recLen(path.resolve(String(s.file)))) : null; if (L) return { base: +w.start_s, lo: 0, hi: L - END_PAD, win: w }; }
  let f = null; try { f = srcFile(E, String(F.src)); } catch { /* not there */ } const L = f && mediaLen(f); return L ? { base: 0, lo: 0, hi: Math.max(0, L - END_PAD), win: null } : null;
}
const recuts = new Map();   // video app folder -> { busy, want: Set(chapter), ids: Set(edit id), state: {cutting: [cut ids]} | {error} | null }
/** Cut these cuts' footage again in the background (their chapters, the cutter skips what did not change); the player reloads when it is done. */
function recutFootage(E, cutIds) {
  const tool = cutterOf(E); if (!tool) return; let q = recuts.get(E.app); if (!q) recuts.set(E.app, (q = { busy: false, want: new Set(), ids: new Set(), cuts: new Set(), state: null }));
  let plan = null; try { plan = JSON.parse(fs.readFileSync(E.planFile, 'utf8')); } catch { /* read below */ }
  for (const i of cutIds) { q.want.add(plan?.cuts?.find((x) => String(x.id) === i)?.chapter || '*'); q.cuts.add(i); }
  q.ids.add(E.id); if (!q.busy) nextRecut(E, q, tool);
}
function nextRecut(E, q, tool) {
  const tell = () => { for (const i of q.ids) changedNow(i); };
  if (!q.want.size) { q.busy = false; if (!q.state?.error) q.state = null; footRevs.set(E.app, (footRevs.get(E.app) || 0) + 1); q.cuts.clear(); return tell(); }
  const ch = q.want.has('*') ? '*' : q.want.values().next().value; if (ch === '*') q.want.clear(); else q.want.delete(ch);
  q.busy = true; q.state = { cutting: [...q.cuts] }; tell(); let log = '';
  const p = spawn(process.execPath, [tool, ...(ch === '*' ? [] : ['--chapter', ch])], { cwd: path.dirname(tool), env:workerEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* fine */ }
  const keep = (d) => { log = (log + d).slice(-3000); }; p.stdout.on('data', keep); p.stderr.on('data', keep);
  p.on('error', (err) => { log += String(err); });
  p.on('close', (code) => { if (code !== 0) q.state = { error: `Cutting the footage failed (${path.basename(tool)}): ${log.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300)}` }; nextRecut(E, q, tool); });
}
const footRevs = new Map();   // video app folder -> how many times its footage was cut again (part of playerRev: the player reloads)
const playerRevs = new Map();   // key -> { at, rev }
function playerRev(E) { const n = footRevs.get(E.app); return playerRev0(E) + (n ? '.f' + n : ''); }
function playerRev0(E) {
  const core = coreDir(), key = (core || '') + '|' + E.app, hit = playerRevs.get(key); if (hit && Date.now() - hit.at < 1500) return hit.rev;
  const parts = [], walk = (p, depth) => { let st; try { st = fs.statSync(p); } catch { return; } if (st.isDirectory()) { if (depth < 4) for (const n of fs.readdirSync(p).sort()) if (n !== 'node_modules') walk(path.join(p, n), depth + 1); } else parts.push(p + ':' + Math.round(st.mtimeMs) + ':' + st.size); };
  if (core) walk(core, 0);
  if (E.kind === 'video') { walk(path.join(E.app, 'player'), 1); walk(path.join(E.app, 'player.config.js'), 1); walk(path.join(E.app, 'project'), 1); }   // project: the video's own graphics code and pictures
  const rev = sha(parts.join('|')).slice(0, 12); playerRevs.set(key, { at: Date.now(), rev }); return rev;
}
function touch(id) { const a = active.get(id); if (a) a.until = Date.now() + 30 * 60000; else { try { active.set(id, { until: Date.now() + 30 * 60000, sig: signature(get(id)) }); } catch { /* gone */ } } }
function changedNow(id) { const a = active.get(id); if (a) { try { a.sig = signature(get(id)); } catch { /* gone */ } } notify?.({ id }); }
/** server.mjs: start watching the open edits' files (plan, graphics plan, notes) and call `fn({id})` on a change. */
export function watch(fn) {
  notify = fn; if (timer) return;
  setInterval(()=>{ try { checkpointDrafts(); } catch(err){ console.warn('Recovery check failed:',err.message); } },10000).unref();
  timer = setInterval(() => {
    for (const [id, a] of active) {
      if (Date.now() > a.until) { active.delete(id); continue; }
      let sig; try { cache.delete(id); sig = signature(get(id)); } catch { active.delete(id); continue; }
      if (sig !== a.sig) { a.sig = sig; notify?.({ id }); }
    }
  }, 700); timer.unref();
}

// ---------- media pool: the media catalog and the video's own footage folder (never a folder listing of a footage drive) ----------
function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
    else if (ch === '"') quoted = true; else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const seconds = (s) => { const p = String(s || '').trim().split(':').map(Number); return p.length && p.every(Number.isFinite) ? p.reduce((a, b) => a * 60 + b, 0) : 0; };
const catalogs = new Map();   // file -> { mtime, items }
function catalogItems(file) {
  const m = mtime(file), hit = catalogs.get(file); if (hit && hit.mtime === m) return hit.items;
  let items = [];
  try {
    const rows = parseCsv(fs.readFileSync(file, 'utf8')), head = rows.shift().map((h) => h.trim().toLowerCase()), col = (r, name) => r[head.indexOf(name)] || '', dir = path.dirname(file);
    items = rows.filter((r) => col(r, 'file')).map((r, i) => ({ id: 'c' + sha(file).slice(0, 5) + i, source: 'catalog', name: col(r, 'name') || path.basename(col(r, 'file')), type: col(r, 'type'), length_s: seconds(col(r, 'length')), starts_s: seconds(col(r, 'starts at')),
      description: col(r, 'description'), subject: col(r, 'subject'), scene: col(r, 'scene'), tags: col(r, 'tags'), chapter: col(r, 'chapter'), recorded: col(r, 'recorded'), file: fwd(path.resolve(dir, col(r, 'file'))) }));
  } catch (err) { console.error('[launchpad editor] catalog', file, err.message); }
  catalogs.set(file, { mtime: m, items }); return items;
}
function ownFootage(E) {
  const out = [], seen = new Set();
  // Imported files are also available to standalone edits.
  const uses = new Map();   // what the plan says each of the video's own clips shows, and how long it is used
  try { for (const c of planDoc(E).data.cuts || []) { const F = spec(c); if (F.src && !uses.has(F.src)) uses.set(F.src, { shows: c.shows || '', len: c.clip && c.clip.end_s > c.clip.start_s ? c.clip.end_s - c.clip.start_s : (c.end_s - c.start_s) * (F.speed == null ? 1 : +F.speed) + (+F.in_s || 0), cut: c.id, words: c.for_words || '' }); } } catch { /* an unreadable plan: plain file names */ }
  for (const dir of [path.join(E.app, 'footage'), mapped(path.join(E.app, 'footage'))]) {
    let names = []; try { names = fs.readdirSync(dir).filter((f) => VIDEO_EXT.test(f) && !sidecar(f)); } catch { continue; }
    for (const f of names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) if (!seen.has(f)) { seen.add(f); const u = uses.get('footage/' + f); out.push({ id: 'f' + sha(f).slice(0, 8), source: 'video', name: u?.shows || f, type: u ? u.cut : 'Clip', length_s: u ? Math.round(u.len * 10) / 10 : 0, starts_s: 0, description: u?.words || '', file: fwd(path.join(dir, f)), src: 'footage/' + f, unused: !u || undefined }); }
  }
  return out;
}
/** The footage pool: catalog rows first, then the video's own clips; `q` filters on every word. */
export function mediaPool(id, { q = '', limit = 120 } = {}) {
  const E = get(id), all = [...E.catalogs.flatMap(catalogItems), ...ownFootage(E)];
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  const hit = words.length ? all.filter((it) => { const hay = `${it.name} ${it.type} ${it.description} ${it.subject || ''} ${it.scene || ''} ${it.tags || ''} ${it.chapter || ''} ${it.recorded || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); }) : all;
  return { total: all.length, found: hit.length, catalogs: E.catalogs.map(fwd), items: hit.slice(0, limit) };
}
/** Where a cut's picture comes from, for the source viewer ("Show in source"): the footage item of its original recording and the
 *  second in it that the cut shows at master time t (the cut's start when t is left out). */
// --- the media pool (media.mjs): offline files, relink, package ---
const needProject = (E) => { if (!E.projectDir) throw httpError(400, 'Only a video\'s edit has a media pool.'); return E.projectDir; };
/** The offline check: asked by the page once after the edit opens and after a relink, never on a refresh. Files this PC's relinks already find are linked first. clips: the timeline clips that cannot play. */
export function mediaStatus(id) {
  const E = get(id), dir = needProject(E); if (mpool.autoLink(E, dir, mediaLen)) cache.delete(id);
  const st = mpool.status(E, dir), off = new Set(st.items.map((i) => i.id)), clips = {};
  if (st.offline) for (const k of planDoc(E).data.cuts || []) { const w = winOf(k); if (!w || !off.has('rec:' + w.src_id)) continue; let f = null; try { f = srcFile(E, String(spec(k).src)); } catch { /* none */ } clips[k.id] = { media: 'rec:' + w.src_id, plays: !!(f && isFile(f)) }; }
  return { ...st, clips, remaps: mpool.remaps(), package: mpool.packageState(id) };
}
/** Relink one offline file (file: the located file; none = the system's Open dialog). The rest follow by folder structure, then by name. */
export async function mediaRelink(id, { item, file = null, force = false } = {}) {
  const E = get(id), dir = needProject(E), it = mpool.pool(E, dir).find((i) => i.id === item); if (!it) throw httpError(404, 'That media is not in this edit.');
  if (!file) { let d = path.dirname(it.path); while (d && !isDir(d) && path.dirname(d) !== d) d = path.dirname(d); file = await mpool.pick({ title: 'Locate ' + it.name, start: d, name: it.name }); if (!file) return { cancelled: true }; }
  const r = mpool.relink(E, dir, item, file, { force, len: mediaLen });
  cache.delete(id); if (r.linked.length) { recutMissing(E); changedNow(id); }
  return r;
}
/** Package the edit (dest: a folder; none = the system's folder dialog). dry: only what it would copy. */
export async function mediaPackage(id, { dest = null, dry = false } = {}) {
  const E = get(id), dir = needProject(E);
  if (!dest) { dest = await mpool.pick({ folder: true, title: 'Package "' + E.name + '" into this folder' }); if (!dest) return { cancelled: true }; }
  dest = path.resolve(dest); if (!dry && (contains(E.root,dest,true) || contains(store.DATA,dest,true) || contains(store.ROOT,dest,true))) throw httpError(400, 'Pick a folder outside the project, app and private data.');
  return mpool.packageEdit(E, dir, dest, { dry, footageDir: path.join(mapped(E.app), 'footage') });
}
function recutMissing(E) {   // footage pieces whose recording is back but whose piece is not there: cut them now
  const ids = []; for (const k of planDoc(E).data.cuts || []) { if (!winOf(k)) continue; let f = null; try { f = srcFile(E, String(spec(k).src)); } catch { /* none */ } if (!f || !isFile(f)) ids.push(String(k.id)); }
  if (ids.length) recutFootage(E, ids);
}
export function cutSource(id, cut, t = null) {
  const E = get(id); let plan = null; try { plan = JSON.parse(fs.readFileSync(E.planFile, 'utf8')); } catch { /* none */ }
  const gc = (plan?.cuts || []).find((x) => String(x.id) === String(cut)); if (!gc) throw httpError(404, `No cut "${cut}".`);
  const cl = gc.clip && typeof gc.clip === 'object' ? gc.clip : {}, sp = +(gc.speed ?? 1), dt = t == null ? 0 : Math.max(0, Math.min(+t, +gc.end_s) - +gc.start_s) * sp;
  let f = null, at = null;
  if (gc.source_id) {
    at = cl.src_id === gc.source_id && cl.start_s != null && gc.in_s != null ? +cl.start_s + +gc.in_s : +gc.source_in_s;
    let list = []; try { list = JSON.parse(fs.readFileSync(path.join(E.root, 'storyboard', 'footage', 'sources.json'), 'utf8')); } catch { /* none */ }
    f = list.find((x) => x.id === gc.source_id)?.file || null;
    if (f) f = media(String(f));
  }
  if (!f || !Number.isFinite(at)) { f = srcFile(E, String(gc.src || '')); at = +(gc.in_s || 0); }   // no original known: the cut's own footage file
  const file = path.resolve(f), want = at + dt, all = [...E.catalogs.flatMap(catalogItems), ...ownFootage(E)].filter((it) => path.resolve(String(it.file)) === file);
  const item = all.find((it) => want >= +(it.starts_s || 0) - 1e-3 && want < +(it.starts_s || 0) + (+it.length_s || Infinity)) || all[0]
    || { file: fwd(file), name: path.basename(file), starts_s: 0, length_s: 0, type: 'footage' };
  return { item, t: q6(Math.max(0, want - +(item.starts_s || 0))), source_s: q6(want) };
}
/** A footage file this edit may open: inside its folders or a catalog's folder. */
function allowedFile(E, file) {
  const f = path.resolve(srcFile(E, String(file))); if (!VIDEO_EXT.test(f) || !E.roots.some((r) => inside(r, f)) || !isFile(f)) throw httpError(404, 'That file is not part of this video\'s footage.');
  return f;
}
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const thumbQ = { n: 0, wait: [] };   // stills: four ffmpeg at a time (the timeline asks for a strip of frames per clip)
const thumbSlot = () => new Promise((res) => { if (thumbQ.n < 4) { thumbQ.n++; res(); } else thumbQ.wait.push(res); });
const thumbFree = () => { const next = thumbQ.wait.shift(); if (next) next(); else thumbQ.n--; };
/** A small still of a footage file at `t` seconds, made by ffmpeg on demand and cached. Null when ffmpeg is not there. */
export async function thumbnail(id, file, t = 0) {   // an HDR source gets hdr.cjs's chain first: the still looks as the export does
  const E = get(id), f = allowedFile(E, path.isAbsolute(String(file)) ? file : srcFile(E, String(file))), st = fs.statSync(f), sec = Math.max(0, Math.round((Number(t) || 0) * 2) / 2);
  const col = hdrView() ? await hdrView().colour(f) : { vf: '', sig: '' };
  const out = path.join(cacheDir(), 'thumbs', sha(`${f}|${st.size}|${st.mtimeMs}|${sec}${col.sig ? '|' + col.sig : ''}`) + '.jpg');
  if (isFile(out)) return Promise.resolve(out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const grab = (seek) => new Promise((res) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...seek, '-i', f, '-frames:v', '1', '-vf', [col.vf, 'scale=256:-2'].filter(Boolean).join(','), '-q:v', '5', out], { env:workerEnv(), stdio: 'ignore', windowsHide: true });
    const kill = setTimeout(() => p.kill(), 20000);
    p.on('error', () => { clearTimeout(kill); res(null); }); p.on('close', () => { clearTimeout(kill); res(isFile(out) ? out : null); });
  });
  return thumbSlot().then(async () => {
    if (isFile(out)) return out;
    return (await grab(['-ss', String(sec)])) || (sec > 0 ? await grab(['-sseof', '-0.25']) : null);   // at or past the file's end (a clip's last instant, a half-second rounded up): its last picture, never the grey placeholder
  }).finally(thumbFree);
}
/** A footage file's sound over [in_s, out_s) as a stereo FLAC at the clip list's rate, in the video's mapped media folder (<media>/audio-clips/added/<hash>.flac),
 *  made once per file and span: what the source monitor's "sound only" drag puts on a sound track (audio_add). Returns { file }. */
/** Where a picture's own sound goes back (audio_recover): the track asked for, else the footage-sound track (game), else the first that is not narration / music / SFX, else SFX. */
export function recoverTrack(au, want) {
  const keys = (au?.tracks || []).map((t) => t.key), w = want != null ? String(want).replace(/^a:/, '') : null;
  if (w && keys.includes(w)) return w;
  return keys.find((k) => k === 'game') || keys.find((k) => !['narration', 'music', 'sfx'].includes(k)) || keys.find((k) => k === 'sfx') || keys[0] || null;
}
/** The sound of a cut's source around a stretch, for audio_detach: {source | file, s0, s1} -> {file, file_s0} (120 s spare on each side, so the clip can grow; never past the source's own start or end). */
export async function cutSound(id, { source = null, file = null, s0, s1, cut = null, speed = null } = {}) {
  const E = get(id), PAD = 120; let f = file, at0 = null, sp = 1;
  if (cut != null) {   // a cut's own source under its picture (audio_recover): the source second it shows at its start, as the generator reads it
    let plan = null; try { plan = JSON.parse(fs.readFileSync(E.planFile, 'utf8')); } catch { /* none */ }
    const gc = (plan?.cuts || []).find((x) => String(x.id) === String(cut)); if (!gc) throw httpError(404, `No cut "${cut}".`);
    sp = speed != null ? +speed : +(gc.speed ?? 1); if (!(sp > 0)) throw httpError(400, `${cut} holds a frame (speed 0): it has no sound.`);   // a clip at another speed: its sound stretched with it (Premiere: pitch follows the speed)
    const cl = gc.clip && typeof gc.clip === 'object' ? gc.clip : {}, len = (+gc.end_s - +gc.start_s) * sp;
    if (gc.source_id) { source = gc.source_id; at0 = cl.src_id === gc.source_id && cl.start_s != null && gc.in_s != null ? +cl.start_s + +gc.in_s : +gc.source_in_s; }
    if (!gc.source_id || !Number.isFinite(at0)) { source = null; f = srcFile(E, String(gc.src || '')); at0 = +(gc.in_s || 0); }
    s0 = at0; s1 = at0 + len;
  }
  if (!f) { const sf_ = path.join(E.root, 'storyboard', 'footage', 'sources.json'); let list = []; try { list = JSON.parse(fs.readFileSync(sf_, 'utf8')); } catch { /* none */ } const s = list.find((x) => x.id === source); if (!s?.file) throw httpError(404, `No source "${source}" in storyboard/footage/sources.json.`); f = s.file; }
  const a = Math.max(0, (Number(s0) || 0) - PAD * sp), r = await extractAudio(id, { file: f, in_s: a, out_s: (Number(s1) || 0) + PAD * sp, speed: sp });
  const info = audioFileInfo(r.file); return { file: r.file, file_s0: q6(a), speed: sp, length_s: info ? q6(info.frames / info.rate) : null, ...(at0 != null ? { s0: q6(at0) } : {}) };
}
export async function extractAudio(id, { file, in_s = 0, out_s = null, speed = 1 } = {}) {
  const E = get(id), f = allowedFile(E, path.isAbsolute(String(file || '')) ? file : srcFile(E, String(file || ''))), st = fs.statSync(f);
  const a = q6(Math.max(0, Number(in_s) || 0)), b = out_s != null && Number(out_s) > a ? q6(Number(out_s)) : null, sr = +audioBase(E)?.sample_rate || 48000;
  const out = path.join(mapped(E.root), 'audio-clips', 'added', sha(`${f}|${st.size}|${st.mtimeMs}|${a}|${b}|${sr}` + (Math.abs(speed - 1) > 1e-6 ? `|x${speed}` : '')).slice(0, 20) + '.flac');
  if (isFile(out)) return { file: fwd(out), cached: true };
  fs.mkdirSync(path.dirname(out), { recursive: true }); const part = out + '.part';
  await new Promise((res, rej) => {
    let err = ''; const p = spawn(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-ss', String(a), '-i', f, ...(b != null ? ['-t', String(q6(b - a))] : []), '-vn', '-map', '0:a:0', '-ac', '2', '-ar', String(sr), ...(Math.abs(speed - 1) > 1e-6 ? ['-af', `aresample=${sr},asetrate=${q6(sr * speed)},aresample=${sr}`] : []), '-c:a', 'flac', '-f', 'flac', part], { env:workerEnv(), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    p.stderr.on('data', (d) => { err = (err + d).slice(-800); }); const kill = setTimeout(() => p.kill(), 120000);
    p.on('error', () => { clearTimeout(kill); rej(httpError(500, 'ffmpeg is not available.')); });
    p.on('close', (code) => { clearTimeout(kill); if (code === 0 && isFile(part)) { fs.renameSync(part, out); res(); } else { try { fs.rmSync(part, { force: true }); } catch { /* none */ } rej(httpError(400, /matches no streams|does not contain any stream/i.test(err) ? 'This clip has no sound.' : 'ffmpeg could not take the sound out: ' + err.trim().split(/\r?\n/).pop())); } });
  });
  return { file: fwd(out), cached: false };
}
/** Waveform peaks of an audio track: one byte (0..255) per 1/40 s, read straight from the wav and cached. */
// another format (a clip list's FLAC effects and clip audio): ffmpeg decodes it to 8 kHz mono, three at a time
const peakQ = { n: 0, wait: [] };
async function peaksDecoded(file, scale) {
  await new Promise((r) => { if (peakQ.n < 3) { peakQ.n++; r(); } else peakQ.wait.push(r); });
  try {
    return await new Promise((res, rej) => {
      const RATE = 40, per = 8000 / RATE, out = []; let i = 0, odd = null;
      const p = spawn(FFMPEG, ['-v', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { env:workerEnv(), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      p.stdout.on('data', (chunk) => {
        if (odd) { chunk = Buffer.concat([odd, chunk]); odd = null; }
        const end = chunk.length - (chunk.length % 2); if (end < chunk.length) odd = chunk.subarray(end);
        for (let o = 0; o < end; o += 2, i++) { const b = Math.floor(i / per), x = Math.min(255, Math.round(Math.sqrt(Math.min(1, Math.abs(chunk.readInt16LE(o)) / 32768 * scale)) * 255)); if (!(out[b] >= x)) out[b] = x; }
      });
      p.on('error', () => rej(httpError(415, 'No waveform: ffmpeg is not available.')));
      p.on('close', (code) => (code === 0 ? res({ rate: RATE, duration: q4(i / 8000), peaks: Buffer.from(out.map((x) => x || 0)).toString('base64') }) : rej(httpError(415, 'No waveform: ffmpeg could not read this file.'))));
    });
  } finally { const nx = peakQ.wait.shift(); if (nx) nx(); else peakQ.n--; }
}
export async function peaks(id, stem) {   // stem: a stem key, or "src:<source id>" of the sound clip list
  const E = get(id), src = String(stem).startsWith('src:') ? String(stem).slice(4) : null, file = src ? audioSource(E, src) : E.stems[stem]; if (!file) throw httpError(404, 'No such audio track.');
  const st = fs.statSync(file), out = path.join(cacheDir(), 'peaks', sha(`${file}|${st.size}|${st.mtimeMs}`) + '.json');
  const hit = store.readJson(out); if (hit) return hit;
  const w = wavInfo(file);
  if (!w && src) { const r = await peaksDecoded(file, Math.max(1, +audioBase(E)?.sources?.[src]?.scale || 1)); store.writeJson(out, r); return r; }
  if (!w || ![8, 16, 24, 32].includes(w.bits)) throw httpError(415, 'Only wav audio has a waveform.');
  const RATE = 40, per = Math.max(1, Math.round(w.rate / RATE)), n = Math.ceil(w.dataLen / w.frame / per), buf = Buffer.alloc(n);
  const bytes = w.bits / 8, float = w.format === 3 || (w.format === 65534 && w.bits === 32 && false), stride = Math.max(1, Math.floor(per / 64)) * w.frame;   // 64 samples per bucket are plenty for a picture
  await new Promise((res, rej) => {
    let pos = 0, carry = null;
    fs.createReadStream(file, { start: w.dataStart, end: w.dataStart + w.dataLen - 1, highWaterMark: 4 << 20 }).on('data', (chunk) => {
      if (carry) { chunk = Buffer.concat([carry, chunk]); carry = null; }
      const first = Math.ceil(pos / stride) * stride - pos; let o = first;
      for (; o + bytes <= chunk.length; o += stride) {
        const v = bytes === 2 ? Math.abs(chunk.readInt16LE(o)) / 32768 : bytes === 3 ? Math.abs(chunk.readIntLE(o, 3)) / 8388608 : bytes === 4 ? (float ? Math.abs(chunk.readFloatLE(o)) : Math.abs(chunk.readInt32LE(o)) / 2147483648) : Math.abs(chunk[o] - 128) / 128;
        const b = Math.min(n - 1, Math.floor((pos + o) / w.frame / per)), x = Math.min(255, Math.round(Math.sqrt(v) * 255)); if (x > buf[b]) buf[b] = x;
      }
      if (o < chunk.length && o + bytes > chunk.length) { carry = chunk.subarray(o); pos += o; } else pos += chunk.length;
    }).on('end', res).on('error', rej);
  });
  const result = { rate: RATE, duration: q4(w.duration), peaks: buf.toString('base64') };
  store.writeJson(out, result); return result;
}

// ---------- the hosted player: /player/<id>/... ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.flac': 'audio/flac', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2' };
/** A file with byte ranges (video and audio seek through them). */
export function sendRange(req, res, file, type) {
  const st = fs.statSync(file), h = { 'content-type': type || TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  let start = 0, end = st.size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (m && (m[1] !== '' || m[2] !== '')) {
    if (m[1] === '') start = Math.max(0, st.size - +m[2]); else { start = +m[1]; if (m[2] !== '') end = Math.min(end, +m[2]); }
    if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': 'bytes */' + st.size }); return res.end(); }
    code = 206; h['content-range'] = `bytes ${start}-${end}/${st.size}`;
  }
  h['content-length'] = st.size === 0 ? 0 : end - start + 1;
  res.writeHead(code, h);
  if (req.method === 'HEAD' || st.size === 0) return res.end();
  const rs = fs.createReadStream(file, { start, end }); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy()); rs.pipe(res);
}
const sendText = (res, body, type) => { const b = Buffer.from(body); res.writeHead(200, { 'content-type': type, 'content-length': b.length, 'cache-control': 'no-store' }); res.end(b); };
function silence(req, res, secs) {   // a quiet master for an edit with no narration: the player's clock needs one
  const rate = 8000, n = Math.ceil(secs * rate), b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36, 'latin1'); b.writeUInt32LE(n, 40);
  const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || '')); let s = 0, e = b.length - 1, code = 200; const h = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (m) { s = Math.min(+m[1], e); if (m[2] !== '') e = Math.min(e, +m[2]); code = 206; h['content-range'] = `bytes ${s}-${e}/${b.length}`; }
  h['content-length'] = e - s + 1; res.writeHead(code, h); res.end(b.subarray(s, e + 1));
}
/** The folder of a project whose own preview scripts are off until the creator trusts it, else null. */
const needsTrust = (E) => E.kind === 'video' && !ws.trustedProject(E.root) && ([].concat(E.cfg.project || []).length > 0 || Object.values(manifest(E, true)).some((l) => l.length)) ? fwd(E.root) : null;
function manifest(E, all = false) {
  const CUT = /^S\d\d-s\d{3}-c\d\d\.js$/i, SCENE = /^S\d\d\.js$/i, first = E.cfg.loadFirst || [];
  const listJs = (dir, helper) => { let names = []; try { names = fs.readdirSync(path.join(E.app, dir)).filter((f) => /\.js$/i.test(f) && !/^[._]/.test(f) && isFile(path.join(E.app, dir, f))); } catch { return []; }
    const mine = first.filter((p) => p.split('/')[0] === dir).map((p) => p.split('/').slice(1).join('/')), rank = (f) => (mine.includes(f) ? 0 : helper(f) ? 1 : 2);
    return names.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? mine.indexOf(a) - mine.indexOf(b) : a.localeCompare(b, 'en', { numeric: true }))); };
  if (E.kind !== 'video' || !(all || ws.trustedProject(E.root))) return { sets2d: [], scenes2d: [], flat: [], explainer: [] };
  return { sets2d: listJs('sets2d', () => false), scenes2d: listJs('scenes2d', (f) => !SCENE.test(f)), flat: listJs('flat', (f) => !CUT.test(f)), explainer: listJs('explainer', () => false).filter((f) => SCENE.test(f)).map((f) => f.replace(/\.js$/i, '')) };
}
/** Serves the hosted player of an edit: `rel` is the path after /player/<id>/. */
export function servePlayer(req, res, id, rel) {
  const E = get(id), core = coreDir(), fail = (code, msg) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(msg); };
  touch(id);
  if (rel === '' || rel === 'animation' || rel === 'animation/') { res.writeHead(302, { location: `/player/${id}/animation/index.html` }); return res.end(); }
  const plain = (file) => { try { return /[?&]pcm=1(&|$)/.test(String(req.url || '')) && isFile(file) ? pcmTwin(file) : file; } catch { return file; } };   // a sound the page could not decode: its WAV twin
  // Passive project files must not become active documents when opened directly.
  res.setHeader?.('Content-Security-Policy', "default-src 'none'; sandbox");
  if(E.kind==='own' && rel==='animation/audio-timeline.json') {
    const live=audioLive(id);
    return sendText(res,JSON.stringify(live),TYPES['.json']);
  }
  // Only the bundled player and the generated static configuration run by
  // default. A custom preview extension has the same trust boundary as export.
  const scripts = E.kind === 'video' && ws.trustedProject(E.root);
  const code = /\.(?:[mc]?js|jsx)$/i.test(rel);
  if (code && !scripts && rel !== 'animation/player.config.js') {
    const file = core && path.resolve(core, rel.slice('animation/'.length));
    if (!file || !rel.startsWith('animation/player/') || !inside(path.join(core, 'player'),file) || !isFile(file))
      return fail(403,'Custom preview scripts require a trusted project. Review the scripts, then trust the project from Export.');
    return sendRange(req, res, file);
  }
  if(E.partsRoot && rel!=='animation/index.html' && rel!=='animation/player.config.js' && rel!=='animation/__manifest.json'){ const f=path.resolve(E.partsRoot,rel); if(inside(E.partsRoot,f) && isFile(f)) return sendRange(req,res,f); }
  if (!rel.startsWith('animation/')) {   // the video folder beside animation/: final-media, storyboard, voice ... (mapped media)
    const f = path.resolve(E.root, rel); if (!inside(E.root, f)) return fail(403, 'forbidden');
    const g = media(f); return (inside(E.root,g) || inside(mapped(E.root),g)) && isFile(g) ? sendRange(req, res, plain(g)) : fail(404, 'not found: ' + rel);
  }
  const a = rel.slice('animation/'.length);
  if (a === 'index.html') {
    if (!core) return fail(503, 'The bundled player is missing. Reinstall the complete Launchpad package.');
    const nonce = crypto.randomBytes(18).toString('base64');
    res.setHeader?.('Content-Security-Policy', [
      "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'self'",
      "script-src 'self' 'nonce-" + nonce + "'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:", "media-src 'self' blob: data:", "worker-src 'self' blob:",
    ].join('; '));
    return sendText(res, fs.readFileSync(path.join(core, 'index.html'), 'utf8')
      .replaceAll('<script>', '<script nonce="' + nonce + '">').replace('</body>', '<script src="/js/editor-bridge.js"></script>\n</body>'), TYPES['.html']);
  }
  if (a === 'player.config.js') {
    // Legacy projects may use locally installed SVGs or their own artwork.
    const explainerAssets = E.cfg.explainerAssets ?? ['icons','icons2','people','places','maps','icons-b']
      .map(name => 'explainer/assets/' + name + '.svg')
      .filter(rel => [core, E.app].some(dir => dir && inside(dir, path.join(dir,rel)) && isFile(path.join(dir,rel))));
    return sendText(res, 'window.CANVAS_PLAYER = ' + JSON.stringify({ ...E.cfg, project:scripts ? E.cfg.project : null, explainerAssets, narration: E.narrationFile ? E.cfg.narration : '__silence.wav', videoRoot: fwd(E.root) }) + ';\n', TYPES['.js']);
  }
  if (path.resolve(E.app, a) === E.original.planFile) return sendText(res, isFile(E.planFile) ? fs.readFileSync(E.planFile) : JSON.stringify(blankPlan(E)), TYPES['.json']);
  if (a === '__manifest.json') return sendText(res, JSON.stringify(manifest(E)), TYPES['.json']);
  if (a === '__silence.wav') return silence(req, res, planDuration(E, planDoc(E).data) + 1);
  if (a.startsWith('__abs/')) { const f = allowedFile(E, a.slice(6)); return (plain(f) === f ? quickView(f) : Promise.resolve({ file: plain(f) })).then((r) => sendRange(req, res, r.file)); }   // a raw source: HDR ones as the export shows them once their proxy is made, the raw file until then
  if (a.startsWith('__stem/')) { const f = E.stems[a.slice(7)]; return f ? sendRange(req, res, plain(f)) : fail(404, 'no such stem'); }
  // the player's own code: always the package's (the newest core); what a video adds beside it is its own
  if (core && (a.startsWith('player/') || a.startsWith('explainer/assets/'))) { const f = path.resolve(core, a); if (inside(core, f) && isFile(f)) return sendRange(req, res, f); }
  const f = path.resolve(E.app, a); if (!inside(E.root, f) && !inside(E.app, f)) return fail(403, 'forbidden');
  const g = media(f); if ((!inside(E.root,g) && !inside(mapped(E.root),g)) || !isFile(g)) return fail(404, 'not found: ' + rel);
  return VIDEO_EXT.test(g) && plain(g) === g ? viewable(g).then((v) => sendRange(req, res, v)) : sendRange(req, res, plain(g));   // the video's own clips (cuts are SDR already: served as they are)
}
