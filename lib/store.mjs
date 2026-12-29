import {confined,contains} from './paths.mjs';
import { formatSelection } from '../shared/format.mjs';
// Project, channel and settings storage: plain JSON files in the active library. Everything stays on this PC.
// Both the web server and the stdio MCP process use this module, so every change is read-modify-write
// with an atomic rename, and the server watches the folder to refresh open browser tabs.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeTags } from '../shared/analyze.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Every entry point, including clients starting stdio directly, uses the same profile.
import { MAC_APP_NAME } from '../shared/app-name.mjs';
export { MAC_APP_NAME };
export function dataFolderFor(_root, home = os.homedir(), platform = process.platform, env = process.env) {
  if (env.LAUNCHPAD_DATA) return path.resolve(env.LAUNCHPAD_DATA);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', MAC_APP_NAME);
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Launchpad');
  }
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'launchpad');
}
export const DATA = path.resolve(dataFolderFor(ROOT));
const P = {
  projects: path.join(DATA, 'projects'),
  channels: path.join(DATA, 'channels'),
  cache: path.join(DATA, 'cache'),
  trash: path.join(DATA, 'trash'),
  settings: path.join(DATA, 'settings.json'),
  channelsFile: path.join(DATA, 'channels.json'),
};
export const PATHS = P;

fs.mkdirSync(DATA,{recursive:true,mode:0o700});
for(const dir of [P.projects,P.channels,P.cache,P.trash]) fs.mkdirSync(confined(DATA,dir),{recursive:true,mode:0o700});
export function checkData(file){
  const rel=path.relative(DATA,file);
  if(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep))confined(DATA,file,true);
  return file;
}

export const newId = (prefix) => prefix + '_' + crypto.randomBytes(5).toString('hex');
const now = () => new Date().toISOString();

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(checkData(file), 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; } // tolerate a BOM from hand edits
}
export function writeJson(file, value) {
  checkData(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2),{mode:0o600,flag:'wx'});
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      // Windows refuses a rename while another process has the target open; retry briefly.
      if (attempt >= 5) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}

const safeId = (id) => { if (!/^[\w-]{1,64}$/.test(String(id))) throw httpError(400, 'Invalid id'); return String(id); };
export function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

// ---------- Settings ----------
const DEFAULT_SETTINGS = {
  workspaceRoots: [],
  region: 'US',
  language: 'en',
};
export function getSettings() { return { ...DEFAULT_SETTINGS, ...(readJson(P.settings, {}) || {}) }; }
export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  writeJson(P.settings, next);
  return next;
}

// ---------- Channels ----------
export function listChannels() { return readJson(P.channelsFile, []) || []; }
export function getChannel(id) { return listChannels().find((c) => c.id === id) || null; }
export function saveChannel(channel) {
  const list = listChannels();
  const c = { ...channel };
  if (!c.id) c.id = newId('ch');
  safeId(c.id);
  c.name = String(c.name || 'My channel').slice(0, 100);
  c.updatedAt = now();
  const i = list.findIndex((x) => x.id === c.id);
  if (i >= 0) list[i] = { ...list[i], ...c }; else list.push({ createdAt: now(), ...c });
  writeJson(P.channelsFile, list);
  return list.find((x) => x.id === c.id);
}
export function deleteChannel(id) {
  writeJson(P.channelsFile, listChannels().filter((c) => c.id !== id));
}
export function channelDir(id) { const d = confined(DATA,path.join(P.channels, safeId(id))); fs.mkdirSync(d, { recursive: true }); return d; }

// ---------- Projects ----------
export function projectDir(id) { return confined(DATA,path.join(P.projects, safeId(id))); }
const projectFile = (id) => path.join(projectDir(id), 'project.json');

export function blankProject(init = {}) {
  const settings = getSettings();
  return {
    id: newId('p'),
    name: 'Untitled video',
    createdAt: now(), updatedAt: now(),
    channelId: null,
    language: settings.language, region: settings.region,
    idea: { topic: '', keyword: '', audience: '', angle: '', thumbText: '', notes: '' },
    title: '',
    titles: [],            // candidates: { id, text, source, note, starred }
    thumbnails: [],        // { id, label, file, w, h, bytes, type, sourcePath, addedAt }
    activeThumb: null,
    description: '',
    tags: [],
    chapters: [],          // { t: seconds, title }
    durationSec: null,
    script: { text: '', sourcePath: '' },
    slot: 1,
    competitors: null,     // the YouTube results shown around the draft in Preview: { query, at, videos }
    suggestions: [],       // from LLMs: { id, kind, value, rationale, source, status, createdAt }
    requests: [],          // asks for an LLM: { id, kind, prompt, status, createdAt, doneAt, response }
    feedback: [],          // critiques: { id, target, rating, text, source, createdAt }
    checklist: {},
    source: null,          // where it was imported from (a workspace video folder)
    ...init, ...formatSelection(init),
  };
}

export function listProjects() {
  const out = [];
  for (const entry of fs.readdirSync(P.projects, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const p = readJson(path.join(P.projects, entry.name, 'project.json'));
    if (p && p.id) out.push(p);
  }
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
export function projectSummary(p) {
  const thumb = (p.thumbnails || []).find((t) => t.id === p.activeThumb) || (p.thumbnails || [])[0];
  return {
    id: p.id, name: p.name, title: p.title, channelId: p.channelId, updatedAt: p.updatedAt,
    ...formatSelection(p), thumbSize:thumb ? {w:thumb.w,h:thumb.h} : null,
    thumb: thumb ? `/media/projects/${p.id}/${thumb.file}` : null,
    openRequests: (p.requests || []).filter((r) => r.status === 'open').length,
    newSuggestions: (p.suggestions || []).filter((s) => s.status === 'new' && !s.seen).length,
  };
}
export function getProject(id) {
  const p = readJson(projectFile(id));
  if (!p) throw httpError(404, `No project with id "${id}". Use list_projects to see the ids.`);
  return { ...blankProject(), ...p };
}
export function createProject(init = {}) {
  const p = blankProject(init);
  fs.mkdirSync(projectDir(p.id), { recursive: true });
  writeJson(projectFile(p.id), p);
  return p;
}
/** Read, change, write. `fn` receives the project and may mutate it or return a new one. */
export function mutateProject(id, fn) {
  const p = getProject(id);
  const next = fn(p) || p;
  next.id = p.id; next.createdAt = p.createdAt; next.updatedAt = now();
  writeJson(projectFile(id), next);
  return next;
}
/** Fields the browser and MCP may set directly. Lists that others append to are merged elsewhere. */
const EDITABLE = ['name', 'channelId', 'language', 'region', 'idea', 'title', 'titles', 'activeThumb', 'description', 'tags', 'chapters', 'chaptersDraft',
  'durationSec', 'script', 'slot', 'checklist', 'thumbnails'];
const text = (v, max) => (v == null ? '' : String(v)).slice(0, max);
const plainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
/** Every field is brought to the type and size the app expects, so a wrong value from any client cannot break a project. */
export function cleanPatch(patch) {
  const out = {};
  if (!plainObject(patch)) return out;
  for (const key of EDITABLE) {
    if (!(key in patch)) continue;
    const v = patch[key];
    if (key === 'name') out.name = text(v, 120).trim() || 'Untitled video';
    else if (key === 'title') out.title = text(v, 500).replace(/[\r\n]+/g, ' ');
    else if (key === 'description') out.description = text(v, 20000);
    else if (key === 'chaptersDraft') out.chaptersDraft = text(v, 20000);   // the chapter box exactly as typed, so unfinished lines survive
    else if (key === 'language') out.language = text(v, 5).trim().toLowerCase();
    else if (key === 'region') out.region = text(v, 2).trim().toUpperCase();
    else if (key === 'channelId' || key === 'activeThumb') out[key] = v == null || v === '' ? null : text(v, 64);
    else if (key === 'tags') out.tags = normalizeTags(Array.isArray(v) ? v.map((t) => text(t, 500)) : text(v, 5000).split(',')).slice(0, 200);
    else if (key === 'chapters') out.chapters = (Array.isArray(v) ? v : []).filter((c) => plainObject(c) && Number.isFinite(Number(c.t))).slice(0, 200).map((c) => ({ t: Math.max(0, Math.round(Number(c.t))), title: text(c.title, 200) }));
    else if (key === 'durationSec') out.durationSec = v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.round(Number(v)));
    else if (key === 'slot') out.slot = Math.max(1, Math.min(500, Math.round(Number(v)) || 1));
    else if (key === 'idea') { if (plainObject(v)) out.idea = Object.fromEntries(['topic', 'keyword', 'audience', 'angle', 'thumbText', 'notes'].map((k) => [k, text(v[k], 5000)])); }
    else if (key === 'script') { if (plainObject(v)) out.script = { text: text(v.text, 400000), sourcePath: text(v.sourcePath, 500) }; }
    else if (key === 'titles') { if (Array.isArray(v)) out.titles = v.filter((t) => plainObject(t) && text(t.text, 500).trim()).slice(0, 100).map((t) => ({ ...t, id: text(t.id, 40) || newId('c'), text: text(t.text, 500), source: text(t.source, 60) || 'me' })); }
    else if (key === 'checklist') { if (plainObject(v)) out.checklist = Object.fromEntries(Object.entries(v).slice(0, 60).map(([k, x]) => [text(k, 40), !!x])); }
    else if (key === 'thumbnails') { if (Array.isArray(v)) out.thumbnails = v.filter(plainObject).slice(0, 60); }
  }
  return out;
}
export function patchProject(id, patch) {
  const clean = cleanPatch(patch);
  return mutateProject(id, (p) => {
    // Thumbnails can only be reordered and relabelled here. Files are added and removed through their own calls,
    // so no client can point an entry at a file of its choosing.
    if (clean.thumbnails) {
      const mine = new Map(p.thumbnails.map((t) => [t.id, t]));
      const kept = [];
      for (const t of clean.thumbnails) { const own = mine.get(t.id); if (own) { kept.push({ ...own, label: text(t.label, 4).trim() || own.label }); mine.delete(t.id); } }
      clean.thumbnails = [...kept, ...mine.values()];
    }
    Object.assign(p, clean);
    if (p.activeThumb && !p.thumbnails.some((t) => t.id === p.activeThumb)) p.activeThumb = p.thumbnails[0]?.id || null;
  });
}
/** A full copy (thumbnails included) under a new id, to try another direction without losing this one. */
export function duplicateProject(id, timeline=null) {
  const src = getProject(id);
  const copy = { ...structuredClone(src), id: newId('p'), name: `${src.name} (copy)`.slice(0, 120), createdAt: now(), updatedAt: now(), requests: [] };
  if(timeline){
    copy.timelineId=timeline.id; copy.name=timeline.name;
    // Retain the script text without granting this copy a write path to the original source folder.
    copy.source=null; copy.script={text:src.script?.text||'',sourcePath:''};
    if(timeline.videoFormat) Object.assign(copy,formatSelection(timeline));
  }
  fs.cpSync(projectDir(id), projectDir(copy.id), { recursive: true });
  writeJson(projectFile(copy.id), copy);
  return copy;
}
/** Deleting moves the folder to data/trash, so nothing is lost by a wrong click. */
export function deleteProject(id) {
  const from = projectDir(id);
  if (!fs.existsSync(from)) throw httpError(404, 'No such project');
  fs.renameSync(from, path.join(P.trash, `${safeId(id)}_${Date.now()}`));
}
const TRASHED = /^([\w-]{1,64})_(\d{10,})$/;
/** Deleted projects still in data/trash, newest first: { key, id, name, title, channelId, deletedAt }. */
export function listTrash() {
  const out = [];
  for (const entry of fs.readdirSync(P.trash, { withFileTypes: true })) {
    const m = entry.isDirectory() && TRASHED.exec(entry.name);
    const p = m && readJson(path.join(P.trash, entry.name, 'project.json'));
    if (p && p.id === m[1]) out.push({ key: entry.name, id: p.id, name: p.name, title: p.title || '', channelId: p.channelId || null, deletedAt: Number(m[2]) });
  }
  return out.sort((a, b) => b.deletedAt - a.deletedAt);
}
/** Puts a deleted project back as it was. */
export function restoreProject(key) {
  const m = TRASHED.exec(String(key));
  const from = m && confined(DATA, path.join(P.trash, m[0]));
  if (!from || !readJson(path.join(from, 'project.json'))) throw httpError(404, 'That project is no longer in Recently deleted.');
  const to = projectDir(m[1]);
  if (fs.existsSync(to)) throw httpError(409, 'A project with this id is already in the library.');
  fs.renameSync(from, to);
  return getProject(m[1]);
}
/** Erases everything in data/trash for good: deleted projects and removed thumbnail files. Returns how many projects went. */
export function emptyTrash() {
  const projects = listTrash().length;
  for (const entry of fs.readdirSync(P.trash)) fs.rmSync(confined(DATA, path.join(P.trash, entry)), { recursive: true, force: true });
  return { projects };
}

// ---------- Assets ----------
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
export const imageType = (file) => IMAGE_TYPES[path.extname(String(file)).toLowerCase()] || null;

/** PNG, JPEG, GIF or WebP width and height, read from the file header (no image library needed). */
export function imageSize(buf) {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), type: 'image/png' };
    if (buf.slice(0, 3).toString('latin1') === 'GIF') return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8), type: 'image/gif' };
    if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') {
      const kind = buf.slice(12, 16).toString('latin1');
      if (kind === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3), type: 'image/webp' };
      if (kind === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff, type: 'image/webp' };
      if (kind === 'VP8L') { const b = buf.readUInt32LE(21); return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff), type: 'image/webp' }; }
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5), type: 'image/jpeg' };
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch { /* fall through */ }
  return null;
}

export function addThumbnail(projectId, { buffer, filename, label, sourcePath }) {
  const size = imageSize(buffer);
  // A header alone is not a picture: require a plausible size too, so a cut-off file is not stored as a thumbnail.
  if (!size || buffer.length < 200 || !(size.w >= 16 && size.h >= 16 && size.w <= 20000 && size.h <= 20000)) throw httpError(400, 'That file is not a PNG, JPG, GIF or WebP image.');
  if (getProject(projectId).thumbnails.length >= 30) throw httpError(400, 'A video can hold 30 thumbnail variants. Remove one first.');
  label = String(label || '').trim().slice(0, 4); filename = String(filename || '').slice(0, 200);
  const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }[size.type];
  const id = newId('t');
  const file = `thumb_${id}${ext}`;
  fs.mkdirSync(projectDir(projectId), { recursive: true });
  fs.writeFileSync(path.join(projectDir(projectId), file), buffer);
  let entry;
  const project = mutateProject(projectId, (p) => {
    // first letter no thumbnail holds: counting would repeat a letter after a removal
    const used = new Set(p.thumbnails.map((t) => t.label));
    const letter = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find((c) => !used.has(c));
    entry = { id, label: (label && !used.has(label) ? label : '') || letter || `#${p.thumbnails.length + 1}`, file,   // a taken label falls back too name: filename || file,
      w: size.w, h: size.h, bytes: buffer.length, type: size.type, sourcePath: sourcePath || null, addedAt: now() };
    p.thumbnails.push(entry);
    if (!p.activeThumb) p.activeThumb = id;
  });
  return { project, thumbnail: entry };
}
export function removeThumbnail(projectId, thumbId) {
  return mutateProject(projectId, (p) => {
    const t = p.thumbnails.find((x) => x.id === thumbId);
    if (!t) throw httpError(404, 'No such thumbnail.');
    p.thumbnails = p.thumbnails.filter((x) => x.id !== thumbId);
    if (p.activeThumb === thumbId) p.activeThumb = p.thumbnails[0]?.id || null;
    if (/^thumb_[\w-]+\.\w+$/.test(String(t.file))) { try { fs.renameSync(path.join(projectDir(projectId), t.file), path.join(P.trash, `${projectId}_${t.file}`)); } catch { /* already gone */ } }
  });
}

// ---------- Change notifications ----------
/** Calls `onChange(kind, id)` when any process edits a project, the channels or the settings. */
export function watchData(onChange) {
  let timer = null; const pending = new Map();
  const flush = () => { timer = null; for (const [key, v] of pending) onChange(v.kind, v.id); pending.clear(); };
  const note = (kind, id) => { pending.set(kind + ':' + id, { kind, id }); if (!timer) timer = setTimeout(flush, 120); };
  try {
    fs.watch(DATA, { recursive: true }, (_event, file) => {
      if (!file) return;
      const rel = String(file).replace(/\\/g, '/');
      if (rel.endsWith('.tmp') || rel.startsWith('cache/') || rel.startsWith('trash/')) return;
      const m = /^projects\/([\w-]+)\/project\.json$/.exec(rel);
      if (m) note('project', m[1]);
      else if (rel === 'channels.json') note('channels', '');
      else if (rel === 'settings.json' || rel === 'secrets.json') note('settings', '');
      else if (rel === 'mcp-activity.json' || rel.startsWith('mcp-clients/') || rel === 'edit-requests.json') note('activity', '');   // edit requests: lib/edit-ask.mjs
    });
  } catch (err) { console.error('[launchpad] file watching unavailable:', err.message); }
}
