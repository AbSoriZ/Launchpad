// Discover project folders and optional local profiles. Scanning is read-only.
import { contains, sidecar } from './paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { getSettings, saveSettings, readJson, imageType, httpError } from './store.mjs';
import { parseChapters, normalizeTags } from '../shared/analyze.mjs';

const norm = (p) => path.resolve(String(p)).replace(/\\/g, '/');
const isDir = (p) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.lstatSync(p).isFile(); } catch { return false; } };
const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !sidecar(e.name)); } catch { return []; } };
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };

export function roots() {
  const folders = getSettings().workspaceRoots;
  return Array.isArray(folders)
    ? [...new Set(folders.filter(f => typeof f === 'string' && path.isAbsolute(f)).map(norm).filter(isDir))]
    : [];
}

// Selecting a folder for editing does not authorize running scripts from it. The creator trusts one project folder at a
// time, in the desktop app (settings.trustedProjects) or with LAUNCHPAD_TRUSTED_PROJECTS.
export function trustedProject(folder) {
  const saved = getSettings().trustedProjects;
  return (process.env.LAUNCHPAD_TRUSTED_PROJECTS || '').split(path.delimiter).concat((Array.isArray(saved) ? saved : []).filter(p => typeof p === 'string' && insideWorkspace(p)))
    .some(p => path.isAbsolute(p) && path.relative(p, folder) === '' && isDir(p));
}
export function trustProject(folder) {
  const dir = path.resolve(folder);
  if (!insideWorkspace(dir) || !isProject(dir)) throw httpError(400, 'Choose a project inside a workspace folder.');
  const saved = getSettings().trustedProjects, list = Array.isArray(saved) ? saved : [];
  if (!list.includes(dir)) saveSettings({ trustedProjects: [...list, dir] });
}

/** True when `file` is inside one of the configured workspace roots (guards every local read). */
export function insideWorkspace(file) {
  return roots().some(root=>contains(root,file,true));
}

const folders = dir => list(dir).filter(e => e.isDirectory() && !/^[._]/.test(e.name) && e.name !== 'node_modules');
function metadata(dir, name) {
  const file = path.join(dir, name);
  return isFile(file) && contains(dir,file) ? readJson(file) : null;
}
const newest = (files) => files.sort((a, b) => mtime(b) - mtime(a))[0] || null;

function scanVideo(dir, name) {
  const json = metadata(dir, 'project.json') || metadata(dir, 'video.json') || {};
  const entries = list(dir);
  const thumbs = [];
  for (const e of entries) {
    if (!e.isDirectory() || !/thumb|^covers?$|^artwork$/i.test(e.name)) continue;
    for (const f of list(path.join(dir, e.name))) {
      const full = path.join(dir, e.name, f.name);
      if (f.isFile() && imageType(f.name)) {
        const st = fs.statSync(full);
        thumbs.push({ path: norm(full), name: f.name, bytes: st.size, mtime: st.mtimeMs });
      }
    }
  }
  thumbs.sort((a, b) => b.mtime - a.mtime);
  const metaFiles = entries.filter((e) => e.isFile() && /^(?:metadata|description)\.txt$/i.test(e.name)).map((e) => norm(path.join(dir, e.name)));
  const scriptDir = path.join(dir, 'script');
  const scripts = (isDir(scriptDir) ? list(scriptDir) : []).filter((e) => e.isFile() && /\.(md|txt)$/i.test(e.name) && !e.name.startsWith('.')).map((e) => path.join(scriptDir, e.name));
  // The live script is the newest <stem>_script_vNNN.md (older versions sit in script/_archive), as in lib/scripts.mjs.
  const version = (s) => Number(/_script_v(\d+)[^/\\]*\.md$/i.exec(path.basename(s))?.[1] || -1);
  const script = scripts.filter((s) => version(s) >= 0).sort((a, b) => version(b) - version(a) || mtime(b) - mtime(a))[0]
    || scripts.filter((s) => /current/i.test(path.basename(s))).sort((a, b) => mtime(b) - mtime(a))[0] || newest(scripts);
  // The finished video, when one exists: its header gives the real length for the duration badge.
  const finals = [];
  for (const e of entries) {
    if (!e.isDirectory() || !/^(?:exports?|final(?:-media)?)$/i.test(e.name)) continue;
    for (const f of list(path.join(dir, e.name))) {
      if (f.isFile() && /\.(mp4|mov|m4v|webm)$/i.test(f.name)) finals.push(path.join(dir, e.name, f.name));
    }
  }
  const finalVideo = newest(finals);
  return { key: norm(dir), name, title: json.title || json.name || name, jsonTitle: json.title || json.name || null, dir: norm(dir), language: json.voice?.language || json.language || null,
    thumbs, metaFiles, scriptFile: script ? norm(script) : null, finalVideo: finalVideo ? norm(finalVideo) : null };
}

/** Length in whole seconds of an .mp4/.mov, read from its header (the mvhd box). Null when it cannot be read. */
export function mp4Duration(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(16);
    let pos = 0;
    for (let guard = 0; guard < 64 && pos + 8 <= size; guard++) {
      if (fs.readSync(fd, head, 0, 16, pos) < 8) break;
      let boxSize = head.readUInt32BE(0), headerLen = 8;
      const type = head.toString('latin1', 4, 8);
      if (boxSize === 1) { boxSize = Number(head.readBigUInt64BE(8)); headerLen = 16; } else if (boxSize === 0) boxSize = size - pos;
      if (boxSize < headerLen) break;
      if (type === 'moov') {
        const moov = Buffer.alloc(Math.min(boxSize - headerLen, 1 << 20));
        fs.readSync(fd, moov, 0, moov.length, pos + headerLen);
        const i = moov.indexOf('mvhd', 0, 'latin1');
        if (i < 0 || i + 36 > moov.length) return null;
        const v1 = moov[i + 4] === 1;
        const timescale = moov.readUInt32BE(i + (v1 ? 24 : 16));
        const duration = v1 ? Number(moov.readBigUInt64BE(i + 28)) : moov.readUInt32BE(i + 20);
        return timescale && duration ? Math.round(duration / timescale) : null;
      }
      pos += boxSize;
    }
  } catch { /* unreadable file: no length */ } finally { if (fd != null) { try { fs.closeSync(fd); } catch { /* already closed */ } } }
  return null;
}

export function isProject(dir) {
  if (isFile(path.join(dir, 'project.json')) || isFile(path.join(dir, 'video.json'))) return true;
  const app = path.join(dir, 'animation');
  return isDir(app) && ['plan.json', 'player.config.js'].some(f => isFile(path.join(app, f)));
}

export function scanWorkspace(rootDirs = roots()) {
  const overrides = getSettings().channelNameOverrides || {};
  const channels = [], seen = new Set();
  function profile(dir, direct = []) {
    const entries = folders(dir);
    const info = metadata(dir, 'profile.json') || metadata(dir, 'channel.json');
    const grouped = entries.filter(e => /^(projects|videos)$/i.test(e.name)).map(e => path.join(dir, e.name));
    if (!info && !grouped.length && !direct.length) return;
    const videos = [];
    for (const project of [...direct, ...grouped.flatMap(g => folders(g).map(e => path.join(g, e.name)))]) {
      if (seen.has(norm(project))) continue;
      seen.add(norm(project));
      videos.push(scanVideo(project, path.basename(project)));
    }
    if (!videos.length && !info) return;
    const artwork = list(dir).filter(e => e.isFile() && imageType(e.name));
    const picture = re => {
      const file = artwork.find(e => re.test(e.name));
      return file ? norm(path.join(dir, file.name)) : null;
    };
    const folder = path.basename(dir);
    channels.push({
      key: norm(dir), folder, name: overrides[folder] || info?.name || folder,
      language: info?.language || null, handle: info?.handle || '',
      iconPath: picture(/^(avatar|icon|logo)\./i), bannerPath: picture(/^banner\./i), videos,
    });
  }
  for (const root of rootDirs) {
    const children = folders(root).map(e => path.join(root, e.name));
    const direct = isProject(root) ? [root] : children.filter(isProject);
    profile(root, direct);
    for (const dir of children) {
      if (!direct.includes(dir) && !/^(projects|videos)$/i.test(path.basename(dir))) profile(dir);
    }
  }
  return { roots: rootDirs, channels };
}

/**
 * The workspace folders that make a chosen folder's projects visible. The folder may be one video project,
 * a profile folder, or a folder up to three levels above the profiles (a drive, say). Reads folder names only.
 */
export function locateProjects(folder) {
  const chosen = norm(folder);
  if (!isDir(chosen)) return { roots: [], videoDir: null };
  if (isProject(chosen)) {
    const parent = path.dirname(chosen);
    return { roots: [/^(projects|videos)$/i.test(path.basename(parent)) ? norm(path.dirname(parent)) : chosen], videoDir: chosen };
  }
  const found = dir => scanWorkspace([dir]).channels.some(c => c.videos.length);
  // A profile's own "Videos" folder: the profile is the workspace, so its name and logo come along.
  let level = [/^(projects|videos)$/i.test(path.basename(chosen)) ? norm(path.dirname(chosen)) : chosen];
  for (let depth = 0; depth <= 3 && level.length; depth++) {
    const hits = level.filter(found);
    // Folders with real project files win over ones that only hold a project's media.
    const real = hits.filter(dir => scanWorkspace([dir]).channels.some(c => c.videos.some(v => isProject(v.dir))));
    if (hits.length) return { roots: (real.length ? real : hits).slice(0, 10), videoDir: null };
    level = level.flatMap(dir => folders(dir).map(e => norm(path.join(dir, e.name)))).slice(0, 400);
  }
  return { roots: [], videoDir: null };
}

/** Read the title, description, chapters and tags from a project's metadata text. */
export function parseMetaFile(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const title = (lines.find((l) => l.trim()) || '').trim();
  const find = (re, from = 0) => { for (let i = from; i < lines.length; i++) if (re.test(lines[i])) return i; return -1; };
  const dStart = find(/^\s*(?:[\w-]+\s+)?DESCRIPTION\b/i);
  let description = '', tags = [];
  if (dStart >= 0) {
    let dEnd = find(/^\s*(END OF (?:[\w-]+ )?DESCRIPTION|TAGS\b|UPLOAD METADATA)/i, dStart + 1);
    if (dEnd < 0) dEnd = lines.length;
    description = lines.slice(dStart + 1, dEnd).join('\n').trim();
  }
  const tStart = find(/^\s*TAGS\b/i);
  if (tStart >= 0) {
    let tEnd = find(/^\s*[A-Z][A-Z ]{6,}(—|-|:|$)/, tStart + 1);
    if (tEnd < 0) tEnd = lines.length;
    tags = normalizeTags(lines.slice(tStart + 1, tEnd).join(','));
  }
  const chapters = parseChapters(description);
  // Keep the chapter list in one place: the Chapters editor re-inserts it when the description is composed.
  if (chapters.length >= 3) {
    const kept = description.split('\n').filter((l) => !/^\s*CHAPTERS\s*$/i.test(l) && !parseChapters(l).length);
    description = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  // The first line is a title only when it reads like one: a note such as "TITLES IN COMPARISON — CHOICE PENDING"
  // or a heading ending in a colon is a working note, not the video's title.
  const letters = title.match(/\p{L}/gu) || [];
  const shouting = letters.length >= 10 && !/\p{Ll}/u.test(title);
  const isNote = /\[\[/.test(title) || /[:：]$/.test(title) || [...title].length > 110 || (shouting && /[—–:|]/.test(title))
    || /^(t[ií]tulos?|titles?|title options|opciones|options|metadata|upload)\b/i.test(title);
  return { title: isNote ? '' : title, description, tags, chapters: chapters.length >= 3 ? chapters : [] };
}

export function readLocalText(file, maxBytes = 400000) {
  if (!file || !insideWorkspace(file)) throw httpError(403, 'That file is outside the workspace folders set in Settings.');
  if (!isFile(file)) throw httpError(404, 'That file does not exist.');
  const buf = fs.readFileSync(file);
  return buf.slice(0, maxBytes).toString('utf8').replace(/^\uFEFF/, '');
}
export function readLocalImage(file) {
  if (!file || !insideWorkspace(file) || !imageType(file)) throw httpError(403, 'Only images inside the workspace folders can be read.');
  if (!isFile(file)) throw httpError(404, 'That image does not exist.');
  return fs.readFileSync(file);
}
