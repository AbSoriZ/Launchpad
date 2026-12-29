// Portable media pool. Relink missing originals using explicit folder mappings,
// then check size and a fingerprint before updating project references.
import {confined,contains,sidecar} from './paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import * as store from './store.mjs';
import { isProject, roots as workspaceRoots } from './workspace.mjs';

const WIN = process.platform === 'win32';
const fwd = (p) => String(p).replace(/\\/g, '/');
const isFile = (p) => { try { return fs.lstatSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const same = (a, b) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
const segs = (p) => fwd(p).split('/').filter((s, i) => s || i === 0);
const writeJson = (f, o) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(o, null, 1) + '\n'); fs.renameSync(t, f); };

// --- this machine's folders -----------------------------------------------------------------------------------------------------------------
let memo;
export function remaps() {
  const stat = fs.statSync(store.PATHS.settings, { throwIfNoEntry: false });
  const version = stat && [stat.ino, stat.mtimeMs, stat.size].join(':');
  if (memo?.version === version) return memo?.value || [];
  const records = store.getSettings().mediaRemaps;
  const value = Array.isArray(records) ? records.filter(r =>
    typeof r?.from === 'string' && /^(?:[a-z]:)?\//i.test(fwd(r.from)) &&
    typeof r.to === 'string' && path.isAbsolute(r.to) &&
    path.resolve(r.to) !== path.parse(path.resolve(r.to)).root
  ) : [];
  memo = { version, value };
  return value;
}

function remapped(file) {
  const source = fwd(file);
  if (source.split('/').some(part => part === '..' || part === '.')) return null;
  let best;
  for (const {from,to} of remaps()) {
    const base = fwd(from).replace(/\/+$/, '');
    if (base && (!best || base.length > best.base.length) &&
        (same(source,base) || same(source.slice(0, base.length+1), base+'/'))) best = {base,to};
  }
  if (!best) return null;
  const target = path.join(best.to, source.slice(best.base.length));
  return contains(best.to, target, true) ? target : null;
}

// --- paths written on another computer -----------------------------------------------------------------------------------------------------
// A project made on another computer names its media by that computer's paths (D:/Media/x.mp4, /Volumes/Drive/Media/x.mp4). The same folders
// are in a workspace folder here under another drive letter or mount point, so the path is rebuilt from each approved workspace folder.
const rebuilt = new Map();   // stored path -> {at, key, value}: a timeline asks for hundreds of paths on every refresh
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
// A project can keep its heavy media apart, under the same path in a sibling folder: Work/Show/One and WorkMedia/Show/One, both inside one
// workspace folder or each added as its own. The other folder counts only when it holds media and no project, so another video's clips are never used.
const MEDIA_DIRS = ['animation', 'audio-clips', 'final-media', 'footage', 'renders', 'video-source'];
const pairs = new Map();   // project folder -> {at, key, value}
function mediaPair(file) {
  const f = path.resolve(file), roots = workspaceRoots(), key = roots.join('|');
  // the widest workspace folder that holds the file sees the most siblings
  const from = roots.filter((r) => contains(r, f)).sort((a, b) => a.length - b.length)[0]; if (!from) return null;
  let project = f; while (!isProject(project)) { project = path.dirname(project); if (!contains(from, project)) return null; }
  let hit = pairs.get(project);
  if (!hit || hit.key !== key || Date.now() - hit.at > 5000) {
    const found = new Set(), check = (root, dir) => { if (dir !== project && contains(root, dir) && isDir(dir) && !isProject(dir) && MEDIA_DIRS.some((n) => isDir(path.join(dir, n)))) found.add(dir); };
    for (const r of roots) if (contains(r, project)) for (const to of roots) if (to !== r) check(to, path.join(to, path.relative(r, project)));
    const [top, ...rest] = path.relative(from, project).split(path.sep);
    if (rest.length) { let names = []; try { names = fs.readdirSync(from, { withFileTypes: true }); } catch { /* unreadable */ } for (const e of names) if (e.isDirectory() && e.name !== top && !/^[.$]/.test(e.name)) check(from, path.join(from, e.name, ...rest)); }
    hit = { at: Date.now(), key, value: found.size === 1 ? [...found][0] : null };   // two candidates: not a guess to make
    pairs.set(project, hit);
  }
  return hit.value ? path.join(hit.value, path.relative(project, f)) : null;
}
/** Where a path from another computer is inside the workspace folders: the file itself, else where it would be when some of its folders are here. Null when nothing matches. */
export function inWorkspace(file) {
  const source = fwd(file);
  if (!/^(?:[a-z]:)?\/(?!\/)/i.test(source)) return null;
  const rest = source.replace(/^(?:[a-z]:\/|\/Volumes\/[^/]+\/|\/(?:run\/)?media\/[^/]+\/[^/]+\/|\/mnt\/[^/]+\/|\/)/i, '').split('/').filter(Boolean);
  if (!rest.length || rest.some((s) => s === '.' || s === '..')) return null;
  const roots = workspaceRoots(), key = roots.join('|'), hit = rebuilt.get(source);
  if (hit && hit.key === key && Date.now() - hit.at < 5000) return hit.value;
  let best = null;
  for (const root of roots) {
    const own = segs(root), tails = [{ shared: 0, tail: rest }];
    // The workspace folder can be anywhere along the stored path: match its own last names (D:/Work/Media/x.mp4 in /Users/me/Media).
    for (let i = 0; i < rest.length - 1; i++) {
      let shared = 0; while (shared <= i && shared < own.length && rest[i - shared].toLowerCase() === own[own.length - 1 - shared].toLowerCase()) shared++;
      if (shared) tails.push({ shared, tail: rest.slice(i + 1) });
    }
    for (const { shared, tail } of tails) {
      const target = path.join(root, ...tail);
      let found = tail.length; if (!exists(target)) { found = 0; while (found < tail.length - 1 && exists(path.join(root, ...tail.slice(0, found + 1)))) found++; }
      const whole = found === tail.length, depth = shared + found;
      if (!depth || (best && (best.whole > whole || (best.whole === whole && best.depth >= depth)))) continue;
      if (contains(root, target)) best = { whole, depth, value: fwd(target) };
    }
  }
  if (!best?.whole && best) { const pair = mediaPair(best.value); if (pair && exists(pair)) best = { value: fwd(pair) }; }
  if (rebuilt.size > 20000) rebuilt.clear();
  rebuilt.set(source, { at: Date.now(), key, value: best?.value || null });
  return best?.value || null;
}

// Used for separate media directories and destinations that do not exist yet.
export function mediaPath(file) { return remapped(file) || mediaPair(file) || file; }
export function place(file) {
  const local = fwd(file);
  if (exists(local)) return local;
  const relinked = remapped(local) || mediaPair(local);
  if (relinked && exists(relinked)) return fwd(relinked);
  return inWorkspace(local) || fwd(relinked || local);
}
/** Where a stored path is on this machine: {path, online}. */
export function resolve(p, roots = null) {
  const approved = file => !roots || roots.some(root => contains(root, file, true)) || remaps().some(r => contains(r.to, file, true));
  const a = fwd(p); if (approved(a) && isFile(a)) return { path: a, online: true };
  const b = remapped(a); if (b && approved(b) && isFile(b)) return { path: fwd(b), online: true, via: 'relink' };
  const c = inWorkspace(a); if (c && approved(c) && isFile(c)) return { path: c, online: true, via: 'workspace' };
  return { path: a, online: false };
}
function addRemap(from, to) {
  const f = fwd(from).replace(/\/$/, ''), t = fwd(to).replace(/\/$/, ''); if (!f || same(f, t)) return;
  const list = remaps().filter((r) => !same(fwd(r.from).replace(/\/$/, ''), f)); list.push({ from: f, to: t, at: new Date().toISOString() });
  store.saveSettings({ mediaRemaps: list }); memo = null; pools.clear();
}

// --- fingerprints --------------------------------------------------------------------------------------------------------------------------
function head(f) { let fd; try { fd = fs.openSync(f, 'r'); const b = Buffer.alloc(65536); const n = fs.readSync(fd, b, 0, b.length, 0); return crypto.createHash('sha1').update(b.subarray(0, n)).digest('hex').slice(0, 16); } catch { return null; } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* closed */ } } }
/** Does file f match item it? 'yes' | 'no' | 'unsure' (nothing to compare). */
function matches(it, f, len) {
  let st; try { st = fs.statSync(f); } catch { return 'no'; }
  if (it.size != null) return st.size === it.size && (!it.head || head(f) === it.head) ? 'yes' : 'no';
  const d = len ? len(f) : null;
  if (it.duration_s != null && d != null) return Math.abs(d - it.duration_s) < 0.2 ? 'yes' : 'no';
  return 'unsure';
}

// --- the pool ------------------------------------------------------------------------------------------------------------------------------
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
const sourcesFile = (E) => path.join(E.root, 'storyboard', 'footage', 'sources.json');
/** The originals edit E uses, from its own files: [{id, kind, name, stored, uses}] */
function originals(E) {
  const out = [], plan = readJson(E.planFile) || {}, used = new Map();
  for (const c of plan.cuts || []) { const s = c.clip?.src_id; if (s) used.set(s, (used.get(s) || 0) + 1); }
  for (const s of readJson(sourcesFile(E)) || []) if (s && s.file && used.has(s.id)) out.push({ id: 'rec:' + s.id, kind: 'recording', name: path.basename(fwd(s.file)), stored: fwd(s.file), uses: used.get(s.id), duration_s: s.duration_s ?? null });
  const au = E.audioFile ? readJson(E.audioFile) : null;
  if (au?.sources) {
    const n = new Map(); for (const t of au.tracks || []) for (const c of t.clips || []) n.set(c.src, (n.get(c.src) || 0) + 1);
    for (const [k, v] of Object.entries(au.sources)) if (v?.path && n.has(k)) out.push({ id: 'snd:' + k, kind: 'sound', name: path.basename(fwd(v.path)), stored: fwd(v.path), uses: n.get(k), duration_s: v.frames && au.sample_rate ? v.frames / au.sample_rate : null });
  }
  return out;
}
const pools = new Map();   // project dir -> {at, key, items}: built again when the edit's files change, else every 30 s (a file can go offline)
/** The pool with this machine's places: items + {path, online}; media.json keeps the fingerprints (taken while a file is online). */
export function pool(E, dir) {
  const mt = (f) => { try { return f ? fs.statSync(f).mtimeMs : 0; } catch { return 0; } }, key = [mt(E.planFile), mt(sourcesFile(E)), mt(E.audioFile), mt(store.PATHS.settings)].join('|');
  const hit = pools.get(dir); if (hit && hit.key === key && Date.now() - hit.at < 30000) return hit.items;
  const mf = path.join(dir, 'media.json'), saved = readJson(mf)?.items || {}, items = [];
  let dirty = false;
  for (const o of originals(E)) {
    const r = resolve(o.stored, E.roots), s = saved[o.id] && same(saved[o.id].stored || '', o.stored) ? saved[o.id] : null;
    const it = { ...o, path: r.path, online: r.online, size: s?.size ?? null, head: s?.head ?? null };
    if (r.via && s?.size != null && matches(s, r.path) === 'no') { it.online = false; it.mismatch = fwd(r.path); }   // found through a relink but not the same file: still offline
    if (it.online && (it.size == null || !it.head)) { try { it.size = fs.statSync(r.path).size; it.head = head(r.path); dirty = true; } catch { /* gone */ } }
    else if (!s) dirty = true;
    items.push(it);
  }
  if (dirty || Object.keys(saved).length !== items.length) {
    const doc = { schema: 'launchpad/media@1', about: 'The originals this edit uses: the path the edit stores and a fingerprint (size, first-64-KB hash, length) to find each again. Written by Launchpad.', items: {} };
    for (const it of items) doc.items[it.id] = { kind: it.kind, name: it.name, stored: it.stored, size: it.size, head: it.head, duration_s: it.duration_s };
    try { writeJson(mf, doc); } catch (err) { console.error('[launchpad media] media.json: ' + err.message); }
  }
  pools.set(dir, { at: Date.now(), key, items }); return items;
}
export const forget = (dir) => pools.delete(dir);
export function status(E, dir) {
  const items = pool(E, dir), off = items.filter((i) => !i.online);
  return { total: items.length, offline: off.length, items: off.slice(0, 200).map(({ id, kind, name, stored, uses, mismatch }) => ({ id, kind, name, stored, uses, mismatch })) };
}

// --- writing a link into the edit's own files -----------------------------------------------------------------------------------------------
function writeLinks(E, links) {   // links: Map item id -> new path
  if (!links.size) return;
  const sf = sourcesFile(E), src = readJson(sf);
  if (Array.isArray(src)) { let n = 0; for (const s of src) { const p = links.get('rec:' + s.id); if (p) { s.file = fwd(p); n++; } } if (n) writeJson(sf, src); }
  if (E.audioFile) { const au = readJson(E.audioFile); if (au?.sources) { let n = 0; for (const [k, v] of Object.entries(au.sources)) { const p = links.get('snd:' + k); if (p) { v.path = fwd(p); n++; } } if (n) fs.writeFileSync(E.audioFile + '.tmp', JSON.stringify(au, null, 1) + '\n'), fs.renameSync(E.audioFile + '.tmp', E.audioFile); } }
}

/** Relink: item id -> the file the creator located. {linked: [{id, name, path}], confirm: [{id, name, path}], still: n} (force: link a mismatch). */
export function relink(E, dir, id, file, { force = false, len = null } = {}) {
  const items = pool(E, dir), it = items.find((i) => i.id === id); if (!it) throw Object.assign(new Error('That media is not in this edit.'), { status: 404 });
  const f = fwd(path.resolve(file)); if (!isFile(f)) throw Object.assign(new Error('That file is not there: ' + f), { status: 400 });
  const m = matches(it, f, len);
  if (m === 'no' && !force) return { linked: [], confirm: [{ id: it.id, name: it.name, path: f, why: 'size or length differs' }], still: items.filter((i) => !i.online).length };
  const links = new Map([[it.id, f]]), linked = [{ id: it.id, name: it.name, path: f }], confirm = [];
  // the move: compare from the end; the differing fronts are the old and new folders
  const a = segs(it.stored), b = segs(f); let k = 0;
  while (k < a.length - 1 && k < b.length - 1 && same(a[a.length - 1 - k], b[b.length - 1 - k])) k++;
  if (same(a[a.length - 1], b[b.length - 1])) { k = Math.max(k, 1); addRemap(a.slice(0, a.length - k).join('/'), b.slice(0, b.length - k).join('/')); }
  else addRemap(a.join('/'), f);   // the file was renamed: this one only
  const still = [];
  for (const o of items) {
    if (o.online || o.id === it.id) continue;
    const r = resolve(o.stored, E.roots);
    if (r.online && !o.mismatch) { const mm = matches(o, r.path, len); if (mm === 'no') confirm.push({ id: o.id, name: o.name, path: fwd(r.path), why: 'size or length differs' }); else { links.set(o.id, r.path); linked.push({ id: o.id, name: o.name, path: fwd(r.path) }); } }
    else still.push(o);
  }
  if (still.length) {   // by name under the picked file's folder (bounded: depth 5, 50 000 entries)
    const want = new Map(); for (const o of still) { const n = o.name.toLowerCase(); if (!want.has(n)) want.set(n, []); want.get(n).push(o); }
    let seen = 0; const walk = (d, depth) => {
      let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) { if (++seen > 50000) return; const p = path.join(d, e.name);
        if (e.isDirectory()) { if (depth < 5 && !e.name.startsWith('.')) walk(p, depth + 1); }
        else if (e.isFile()) { const os_ = want.get(e.name.toLowerCase()); if (!os_) continue; for (const o of os_) { if (links.has(o.id)) continue; const mm = matches(o, p, len);
          if (mm === 'no') { if (!confirm.some((c) => c.id === o.id)) confirm.push({ id: o.id, name: o.name, path: fwd(p), why: 'same name, size or length differs' }); }
          else { links.set(o.id, fwd(p)); linked.push({ id: o.id, name: o.name, path: fwd(p) }); } } } }
    };
    walk(path.dirname(f), 0);
  }
  writeLinks(E, links); forget(dir);
  return { linked, confirm, still: pool(E, dir).filter((i) => !i.online).length };
}
/** On open: offline files that this machine's relinks already find (fingerprint matching) are linked at once. */
export function autoLink(E, dir, len) {
  const links = new Map();
  for (const o of pool(E, dir)) if (!o.online) { const r = resolve(o.stored, E.roots); if (r.online && matches(o, r.path, len) !== 'no') links.set(o.id, r.path); }
  if (links.size) { writeLinks(E, links); forget(dir); }
  return links.size;
}

// --- native pickers --------------------------------------------------------------------------------------------------------------------------
/** The system's own Open dialog: a file (folder false) or a folder. Resolves the chosen path or null. */
export function pick({ folder = false, title = 'Locate media', start = null, name = null } = {}) {
  return new Promise((done) => {
    let cmd, args;
    if (WIN) {
      const q = (s) => "'" + String(s || '').replace(/'/g, "''") + "'";
      const ps = folder
        ? `Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description=${q(title)}; $d.UseDescriptionForTitle=$true; if(${q(start)} -and (Test-Path ${q(start)})){$d.SelectedPath=${q(start)}}; $o=New-Object System.Windows.Forms.Form; $o.TopMost=$true; if($d.ShowDialog($o) -eq 'OK'){[Console]::Out.Write($d.SelectedPath)}`
        : `Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.OpenFileDialog; $d.Title=${q(title)}; $d.FileName=${q(name)}; if(${q(start)} -and (Test-Path ${q(start)})){$d.InitialDirectory=${q(start)}}; $o=New-Object System.Windows.Forms.Form; $o.TopMost=$true; if($d.ShowDialog($o) -eq 'OK'){[Console]::Out.Write($d.FileName)}`;
      cmd = 'powershell.exe'; args = ['-NoProfile', '-STA', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + ps];
    } else if (process.platform === 'darwin') { cmd = 'osascript'; args = ['-e', `POSIX path of (choose ${folder ? 'folder' : 'file'} with prompt ${JSON.stringify(title)})`]; }
    else { cmd = 'zenity'; args = ['--file-selection', '--title=' + title, ...(folder ? ['--directory'] : [])]; }
    let out = ''; const ch = spawn(cmd, args, { windowsHide: false });
    ch.stdout.on('data', (d) => { out += d; }); ch.on('error', () => done(null)); ch.on('close', () => done(out.trim() || null));
  });
}

// --- package --------------------------------------------------------------------------------------------------------------------------------
// Keep the project intact. Separate original media by source directory without
// reproducing absolute paths or exposing usernames in package folder names.
function packed(dest, file, root) {
  if (contains(root, file)) return path.join(dest, 'Project', path.relative(root, file));
  const folder = crypto.createHash('sha256').update(path.dirname(file)).digest('hex').slice(0, 16);
  return path.join(dest, 'Media', folder, path.basename(file));
}
const jobs = new Map();   // edit id -> {state, done_bytes, total_bytes, files, copied, skipped, missing, dest, error}
export const packageState = (id) => jobs.get(id) || null;
/** Package edit E into dest: the video folder (small files: everything but renders), the project folder, and every original + footage piece it uses. dry: only count. */
export function packageEdit(E, dir, dest, { dry = false, footageDir = null } = {}) {
  const files = [];
  const add = (f) => {
    if (f && (E.roots.some(root => contains(root, f, true)) || remaps().some(r => contains(r.to, f, true))) && isFile(f)) files.push(path.resolve(f));
  };
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (/^\.|^(?:node_modules|renders|secrets\.json|credentials\.json)$|\.(pem|key|pfx)$/i.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.push(file);
    }
  }
  walk(E.root);
  const missing = [];
  for (const it of pool(E, dir)) { if (it.online) add(it.path); else missing.push(it.name); }
  if (footageDir && isDir(footageDir)) for (const n of fs.readdirSync(footageDir)) if (/\.(mp4|webm|mov)$/i.test(n) && !sidecar(n)) add(path.join(footageDir, n));   // the cut pieces: no re-cut needed after the move
  const uniq = [...new Set(files)]; let total = 0; for (const f of uniq) { try { total += fs.statSync(f).size; } catch { /* gone */ } }
  const plan = { dest: fwd(dest), files: uniq.length, total_bytes: total, missing };
  if (dry) return plan;
  if (jobs.get(E.id)?.state === 'copying') throw Object.assign(new Error('A package of this edit is being written.'), { status: 409 });
  const J = { state: 'copying', ...plan, done_bytes: 0, copied: 0, skipped: 0, error: null, started: new Date().toISOString() }; jobs.set(E.id, J);
  (async () => {
    try {
      for (const f of uniq) {
        const to = confined(dest,packed(dest, f, E.root)); let st; try { st = fs.statSync(f); } catch { continue; }
        try { const t = fs.statSync(to); if (t.size === st.size && t.mtimeMs >= st.mtimeMs - 2000) { J.skipped++; J.done_bytes += st.size; continue; } } catch { /* not there */ }
        await fs.promises.mkdir(path.dirname(to), { recursive: true }); await fs.promises.copyFile(f, to); J.copied++; J.done_bytes += st.size;
      }
      fs.writeFileSync(confined(dest,path.join(dest, 'README.txt')), `Launchpad package of "${E.name}" (${new Date().toISOString()}).\r\nOpen the Project folder in Launchpad. If an original is offline, locate it in Media to relink the other files in its folder.\r\n`);
      J.state = 'done';
    } catch (err) { J.state = 'failed'; J.error = err.message; }
    J.finished = new Date().toISOString();
  })();
  return J;
}
