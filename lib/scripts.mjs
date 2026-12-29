// The video's script on disk. The .md files in <video folder>/script are the only copy that counts: agents read and
// write them too. Launchpad reads them fresh and writes only inside that one folder: the file itself, script/_archive
// (the old file when a new version is saved) and script/_archive/history (automatic snapshots). Every write checks
// that the file is still what the app last read (its hash), so a file an agent changed is never overwritten.
// Live editing (lib/live.mjs) keeps an open script in a shared document and writes it through the helpers here;
// it merges an outside change into that document instead of refusing the write.
// The older copies in _archive and _archive/history are kept as reverse diffs against the next copy (lib/history.mjs);
// the file in script/ itself is always whole. Reading a version or snapshot rebuilds it byte for byte.

import {confined,contains,sidecar} from './paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as store from './store.mjs';
import * as ws from './workspace.mjs';
import * as history from './history.mjs';

const { httpError } = store;
const MAX_BYTES = 8 * 1024 * 1024;
export const SNAPSHOT_EVERY_MS = 10 * 60e3;
let clock = () => Date.now();
/** Tests move the clock to check the 10-minute snapshot rule. */
export const _test = { setClock: (fn) => { clock = fn || (() => Date.now()); } };

const NAME_RE = /^(?!\.)[^\\/:*?"<>|\x00-\x1f]{1,200}\.md$/i;
const VERSIONED = /^(.+)_v(\d{2,})\.md$/i;                     // <base>_v008.md: a file that can get a next version
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !sidecar(e.name)); } catch { return []; } };
const hashOf = (buf) => crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stamp = (t = clock()) => { const d = new Date(t), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
const norm = (p) => p.replace(/\\/g, '/');

/** The project's script folder, or null when the project was not made from a video folder. */
export function scriptDir(project) {
  if (project?.localScript === true) {
    const dir = store.projectDir(project.id);
    return confined(dir,path.join(dir,'script'));
  }
  const dir = project?.source?.videoDir;
  if (!dir) return null;
  if (!ws.insideWorkspace(dir)) throw httpError(403, 'This video\'s folder is outside the workspace folders set in Settings.');
  const script=confined(dir,path.join(path.resolve(dir),'script'));
  confined(script,path.join(script,'_archive','history'));
  return script;
}

/** A path inside the script folder: "name.md", "_archive/name.md" or "_archive/history/name.md". Anything else is refused. */
function resolveIn(dir, rel) {
  const parts = String(rel || '').replace(/\\/g, '/').split('/');
  const name = parts.pop();
  const sub = parts.join('/');
  if (!NAME_RE.test(name) || !['', '_archive', '_archive/history'].includes(sub)) throw httpError(400, 'Only .md files in the video\'s script folder (or its _archive) can be opened here.');
  const full = path.resolve(dir, sub, name);
  const rel2 = path.relative(path.resolve(dir), full);
  if (!rel2 || rel2.startsWith('..') || path.isAbsolute(rel2)) throw httpError(400, 'That file is outside the video\'s script folder.');
  return confined(dir,full);
}

function readState(file) {
  let buf;
  try { const st = fs.statSync(file); if (st.size > MAX_BYTES) throw httpError(413, 'That script is larger than 8 MB.'); buf = fs.readFileSync(file); } catch (err) { if (err.status) throw err; return null; }
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const st = fs.statSync(file);
  return { buf, bom, text: buf.toString('utf8').replace(/^﻿/, ''), hash: hashOf(buf), mtimeMs: st.mtimeMs, size: st.size };
}
const encode = (text, bom) => Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(String(text), 'utf8')]);

/** Writes through a temporary file in the same folder and a rename, so a reader never sees half a script. */
function writeAtomic(file, buf) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`);
  fs.writeFileSync(tmp,buf,{flag:'wx'});
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      if (attempt >= 6) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw httpError(423, `The script could not be written (${err.code || err.message}). Is it open in another program?`); }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
    }
  }
}

/** The .md files directly in the script folder (reading copies and temporary files left out). */
export function scriptFiles(dir) {
  return list(dir).filter((e) => e.isFile() && NAME_RE.test(e.name) && !/_reading\b/i.test(e.name)).map((e) => {
    const st = fs.statSync(path.join(dir, e.name));
    const m = /_script_v(\d+)/i.exec(e.name) || /_v(\d+)/i.exec(e.name);
    return { name: e.name, mtimeMs: st.mtimeMs, size: st.size, version: m ? Number(m[1]) : null, script: /_script_v\d+/i.test(e.name) };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
/** The live script: the newest <stem>_script_vNNN.md (highest version), else a CURRENT file, else the newest .md. */
export function defaultScript(files) {
  const scripts = files.filter((f) => f.script).sort((a, b) => b.version - a.version || b.mtimeMs - a.mtimeMs);
  if (scripts.length) return scripts[0].name;
  const current = files.filter((f) => /current/i.test(f.name)).sort((a, b) => b.mtimeMs - a.mtimeMs);
  return (current[0] || [...files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0])?.name || null;
}

/** Keeps the project's own copy (used by the copy-and-paste AI prompt) equal to the live script file. */
function syncCopy(project, file, text) {
  if (!project?.id || (project.script?.text === text && project.script?.sourcePath === norm(file))) return;
  try { store.mutateProject(project.id, (p) => { p.script = { text: text.slice(0, 400000), sourcePath: norm(file) }; }); } catch { /* the copy is a convenience */ }
}

/**
 * Opens a script file of the project (by name; default: the live script). Returns everything the Script step needs.
 * `sync` also refreshes the project's copy when the file is the live script (off for read-only MCP calls).
 */
export function openScript(project, name, { sync = true } = {}) {
  const dir = scriptDir(project);
  if (!dir) return { linked: false };
  const files = scriptFiles(dir);
  const live = defaultScript(files);
  const pick = name && files.some((f) => f.name === name) ? name : live;
  const base = { linked: true, dir: norm(dir), files, defaultName: live };
  if (!pick) return { ...base, name: null };
  const file = resolveIn(dir, pick);
  const s = readState(file);
  if (!s) return { ...base, name: null };
  if (sync && pick === live) syncCopy(project, file, s.text);
  return { ...base, name: pick, path: norm(file), text: s.text, hash: s.hash, mtimeMs: s.mtimeMs, size: s.size, canVersion: VERSIONED.test(pick) };
}

const hashCache = new Map();
/** Cheap check of the file on disk: its hash (recomputed only when its time or size changed) and the live script's name. */
export function statScript(project, name) {
  const dir = scriptDir(project);
  if (!dir) throw httpError(400, 'This video is not linked to a folder.');
  const file = resolveIn(dir, name);
  let st;
  try { st = fs.statSync(file); } catch { return { exists: false, newest: defaultScript(scriptFiles(dir)) }; }
  const key = file.toLowerCase(), c = hashCache.get(key);
  if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return { exists: true, hash: c.hash, mtimeMs: st.mtimeMs };
  const hash = hashOf(fs.readFileSync(file));
  hashCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, hash });
  return { exists: true, hash, mtimeMs: st.mtimeMs };
}

function current(dir, name, baseHash) {
  const file = resolveIn(dir, name);
  const s = readState(file);
  if (!s) throw httpError(409, `"${name}" is no longer in the script folder (another program may have moved it or saved a newer version). Nothing was written.`);
  if (!baseHash || s.hash !== baseHash) throw httpError(409, `"${name}" changed on disk after you opened it (another program or an agent wrote it). Nothing was written: reload it first.`);
  return { file, s };
}

/**
 * Copies the file's current bytes to script/_archive/history/<stem>_<YYYYMMDD-HHMMSS>.md; skipped when the newest
 * snapshot of it is identical. The snapshot before it then becomes a diff against it (lib/history.mjs).
 */
function snapshot(dir, name, s) {
  return history.writeSnapshot(dir, name, s.buf, stamp(), { waitMs: 0 });
}

/** A file of the script folder, or an older copy rebuilt from its diffs: the same fields as readState. null: not there. */
function readAny(dir, rel) {
  const file = resolveIn(dir, rel), sub = norm(path.relative(dir, path.dirname(file)));
  if (!sub || isFile(file)) return readState(file);
  let buf;
  try { buf = history.readStored(dir, `${sub}/${path.basename(file)}`); } catch (err) { if (err.status === 404 && !isFile(file + history.DIFF)) return null; throw httpError(err.status || 500, err.message); }
  const st = history.statStored(dir, `${sub}/${path.basename(file)}`);
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  return { buf, bom, text: buf.toString('utf8').replace(/^\uFEFF/, ''), hash: hashOf(buf), mtimeMs: st.mtimeMs, size: buf.length, stored: 'diff' };
}
// Editing sessions: the first save of a session, and the first after 10 minutes, snapshots the file before writing.
const sessions = new Map();
function dueSnapshot(session, file) {
  const key = `${String(session || crypto.randomUUID())}|${file.toLowerCase()}`, now = clock(), last = sessions.get(key);
  if (sessions.size > 500) for (const [k, t] of sessions) if (now - t > 24 * 3600e3) sessions.delete(k);
  return { due: last == null || now - last >= SNAPSHOT_EVERY_MS, mark: () => sessions.set(key, now) };
}

/** Saves the edited text over the file it was read from, if the file is unchanged since (baseHash). */
export function saveScript(project, { name, text, baseHash, session }) {
  if (typeof text !== 'string') throw httpError(400, 'text must be the whole script as text.');
  const dir = scriptDir(project);
  if (!dir) throw httpError(400, 'This video is not linked to a folder, so there is no script file to save.');
  const { file, s } = current(dir, name, baseHash);
  const buf = encode(text, s.bom);
  if (buf.equals(s.buf)) return { hash: s.hash, mtimeMs: s.mtimeMs, snapshot: null, written: false };
  const snap = dueSnapshot(session, file);
  let snapName = null;
  if (snap.due) { snapName = snapshot(dir, name, s); snap.mark(); }
  writeAtomic(file, buf);
  const st = fs.statSync(file);
  if (name === defaultScript(scriptFiles(dir))) syncCopy(project, file, text);
  return { hash: hashOf(buf), mtimeMs: st.mtimeMs, snapshot: snapName, written: true };
}

/** The script's vNNN files (in script/ and script/_archive) and its snapshots, newest first. */
export function listVersions(project, name) {
  const dir = scriptDir(project);
  if (!dir) throw httpError(400, 'This video is not linked to a folder.');
  resolveIn(dir, name);
  const stem = name.replace(/\.md$/i, '');
  const base = (VERSIONED.exec(name) || [])[1] || stem;
  const verRe = new RegExp(`^${escRe(base)}_v(\\d+)(?:[_-][^/\\\\]*)?\\.md$`, 'i');
  const snapRe = new RegExp(`^(${escRe(base)}_v\\d+[^/\\\\]*?|${escRe(stem)})_(\\d{8})-(\\d{6})(?:-\\d+)?\\.md$`, 'i');
  // an older copy stored as a diff is listed by its .md name, with the size and date of the copy it rebuilds
  const entry = (sub, e) => { const st = sub ? history.statStored(dir, `${sub}/${e.name}`) : fs.statSync(path.join(dir, e.name)); return { rel: sub ? `${sub}/${e.name}` : e.name, name: e.name, mtimeMs: st.mtimeMs, size: st.size }; };
  const files = (sub) => (sub ? history.storedIn(dir, sub).map((it) => ({ name: it.name, isFile: () => true })) : list(dir));
  const versions = [];
  for (const sub of ['', '_archive']) {
    for (const e of files(sub)) {
      const m = e.isFile() && !/_reading\b/i.test(e.name) && verRe.exec(e.name);
      if (m) versions.push({ ...entry(sub, e), version: Number(m[1]), where: sub ? 'archive' : 'script', current: !sub && e.name === name });
    }
  }
  if (!versions.some((v) => v.current) && isFile(path.join(dir, name))) versions.push({ ...entry('', { name }), version: null, where: 'script', current: true });
  const snapshots = [];
  for (const e of files('_archive/history')) {
    const m = e.isFile() && snapRe.exec(e.name);
    if (!m) continue;
    const [, of, d, t] = m;
    const at = new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6)).getTime();
    snapshots.push({ ...entry('_archive/history', e), of: `${of}.md`, at });
  }
  versions.sort((a, b) => (b.version ?? 1e9) - (a.version ?? 1e9) || b.mtimeMs - a.mtimeMs);
  snapshots.sort((a, b) => b.at - a.at || b.mtimeMs - a.mtimeMs || b.name.length - a.name.length);
  return { name, versions, snapshots };
}

export function readVersion(project, rel) {
  const dir = scriptDir(project);
  if (!dir) throw httpError(400, 'This video is not linked to a folder.');
  const s = readAny(dir, rel);
  if (!s) throw httpError(404, 'That version is no longer there.');
  return { rel, text: s.text, mtimeMs: s.mtimeMs };
}

/** Puts a version's or snapshot's text into the file, after snapshotting what the file holds now. */
export function restoreVersion(project, { name, rel, baseHash, session }) {
  const dir = scriptDir(project);
  if (!dir) throw httpError(400, 'This video is not linked to a folder.');
  const { file, s } = current(dir, name, baseHash);
  const from = readAny(dir, rel);
  if (!from) throw httpError(404, 'That version is no longer there.');
  const snapName = snapshot(dir, name, s);
  dueSnapshot(session, file).mark();
  writeAtomic(file, encode(from.text, s.bom));
  return { ...openScript(project, name), snapshot: snapName };
}

/**
 * The file live editing opens (lib/live.mjs): a .md directly in the script folder, by name; default the live script.
 * `isLive` says whether it is the live script (the project's copy follows only that one).
 */
export function liveFile(project, name) {
  const dir = scriptDir(project);
  if (!dir) throw httpError(400, 'This video is not linked to a folder, so there is no script file.');
  const files = scriptFiles(dir), live = defaultScript(files);
  const pick = name || live;
  if (!pick) throw httpError(404, `There is no script file in ${norm(dir)} yet.`);
  if (String(pick).includes('/') || String(pick).includes('\\')) throw httpError(400, 'Only a .md directly in the video\'s script folder can be edited live.');
  const file = resolveIn(dir, pick);
  if (!isFile(file)) throw httpError(404, `"${pick}" is not in the video's script folder${live ? ` (the live script is ${live})` : ''}.`);
  return { dir, file, name: pick, isLive: pick === live };
}
/** Pieces the live editor shares with the saves above. */
export { readState, readAny, writeAtomic, encode, snapshot, syncCopy, hashOf };
export const now = () => clock();

/**
 * "Save as new version": writes the text as <base>_v(N+1).md beside the file and moves the old file (and its
 * _reading.html copy, if any) into script/_archive, the workspace convention. Returns the new file opened.
 */
export function newVersion(project, { name, text, baseHash }) {
  if (typeof text !== 'string') throw httpError(400, 'text must be the whole script as text.');
  const dir = scriptDir(project);
  if (!dir) throw httpError(400, 'This video is not linked to a folder.');
  const m = VERSIONED.exec(String(name || ''));
  if (!m) throw httpError(400, 'Only a file named like <name>_v001.md can get a next version.');
  const { file, s } = current(dir, name, baseHash);
  const [, base, num] = m;
  const re = new RegExp(`^${escRe(base)}_v(\\d+)`, 'i');
  const top = Math.max(Number(num), ...['', '_archive'].flatMap((sub) => list(path.join(dir, sub)).map((e) => Number(re.exec(e.name)?.[1] || 0))));
  const nextName = `${base}_v${String(top + 1).padStart(Math.max(3, num.length), '0')}.md`;
  const target = path.join(dir, nextName);
  try { fs.writeFileSync(target, encode(text, s.bom), { flag: 'wx' }); } catch (err) { throw httpError(409, err.code === 'EEXIST' ? `${nextName} already exists. Nothing was written.` : `${nextName} could not be written (${err.code || err.message}).`); }
  const archive = path.join(dir, '_archive');
  fs.mkdirSync(archive, { recursive: true });
  const moveAside = (from) => {
    let to = path.join(archive, path.basename(from));
    if (fs.existsSync(to) || fs.existsSync(to + history.DIFF)) { const ext = path.extname(from); to = path.join(archive, `${path.basename(from, ext)}_moved-${stamp()}${ext}`); }
    fs.renameSync(from, to);
    return `_archive/${path.basename(to)}`;
  };
  let archived = null, warning = null;
  try {
    archived = moveAside(file);
    try { history.settle(dir, archived, { waitMs: 0 }); } catch (err) { console.error('[launchpad history]', err.message); }   // the copy before it becomes a diff
    const reading = path.join(dir, `${name.replace(/\.md$/i, '')}_reading.html`);
    if (isFile(reading)) moveAside(reading);
  } catch (err) { warning = `${nextName} was written, but ${name} could not be moved into _archive (${err.code || err.message}); move it by hand.`; }
  return { ...openScript(project, nextName), archived, warning };
}
