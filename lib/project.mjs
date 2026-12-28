// The project folder of a video's edit: <video>/edit/<video folder name>.lpproj/.
// It travels with the video folder and holds what used to live in Launchpad's own data folder:
//   project.json  the manifest: which files of the video folder are the edit's parts (paths relative to the video folder), the sequence settings
//   undo.json + blobs/  the undo history (editor.mjs: E.state)        state.json  track locks, sync, hidden tracks
//   media.json    the media pool (media.mjs): every file the edit uses, stored relative to a named root, with a fingerprint to find it again
//   backups/<time>/  the parts as they were, one copy a minute while editing, the last BACKUPS kept
// The parts themselves (animation/plan.json, the graphics plan, the sound list and its edits, the notes) stay where the player and the export read
// them: one copy of every fact, no views.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { confined, contains } from './paths.mjs';
import path from 'node:path';

export const SCHEMA = 'launchpad/project@1';
const BACKUPS = 10, BACKUP_EVERY_MS = 60000;
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const fwd = (p) => String(p).replace(/\\/g, '/');
const rel = (root, f) => (f ? fwd(path.relative(root, f)) : null);

/** The project folder of a video folder. */
export const projectDir = (root) => confined(root, path.join(root, 'edit', path.basename(root) + '.lpproj'));

function copyTree(from, to) {
  if (fs.lstatSync(from).isSymbolicLink() || fs.lstatSync(to,{throwIfNoEntry:false})?.isSymbolicLink())
    throw Object.assign(Error('Project history cannot use linked files.'),{status:403});
  if (isFile(from)) {
    if (!fs.existsSync(to)) fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
  } else if (isDir(from)) {
    fs.mkdirSync(to,{recursive:true});
    for (const name of fs.readdirSync(from)) copyTree(path.join(from,name),path.join(to,name));
  }
}

/** The project folder of edit E, made the first time: today's history (Launchpad's data/edits/<id>) is COPIED in; the old folder stays as it was. */
export function ensure(E, oldStateDir) {
  const dir = projectDir(E.root), man = confined(dir, path.join(dir, 'project.json'));
  if (!isFile(man)) {
    fs.mkdirSync(dir, { recursive: true });
    if (oldStateDir && isDir(oldStateDir)) for (const n of ['undo.json','state.json','blobs']) {
      const file = confined(oldStateDir,path.join(oldStateDir,n));
      if (fs.existsSync(file)) copyTree(file,path.join(dir,n));
    }
    write(man, manifest(E, null));
  }
  return dir;
}
/** The manifest as it is now (the parts can change: a new graphics plan). */
export function manifest(E, old) {
  return {
    schema: SCHEMA, name: E.name, videoFormat:E.videoFormat, platforms:E.platforms, created: old?.created || new Date().toISOString(),
    about: 'A Launchpad edit. The parts are files of the video folder (relative to it); the undo history, track state, media pool and backups are in this folder. Move the whole video folder to move the edit; missing media is relinked when it opens.',
    sequence: { width: E.cfg.width || 1920, height: E.cfg.height || 1080, fps: E.cfg.fps || 30 },
    parts: { picture: rel(E.root, E.planFile), graphics: rel(E.root, E.gfxFile), notes: rel(E.root, E.notesFile), sound: E.audioFile ? rel(E.root, E.audioFile) : null, sound_edits: E.aovFile ? rel(E.root, E.aovFile) : null, picture_edits: E.overridesFile ? rel(E.root, E.overridesFile) : null },
    media: 'media.json',
  };
}
export function refreshManifest(E) {
  const f = confined(E.root,path.join(projectDir(E.root), 'project.json')); let old = null; try { old = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* new */ }
  const now = manifest(E, old); if (JSON.stringify({ ...now, created: 0 }) !== JSON.stringify({ ...(old || {}), created: 0 })) write(f, now);
}
function write(f, obj) { const t = f + '.' + randomUUID() + '.tmp'; fs.writeFileSync(t, JSON.stringify(obj, null, 1) + '\n', {flag:'wx',mode:0o600}); fs.renameSync(t, f); }

const lastBackup = new Map();   // project dir -> ms
/** A copy of the parts, at most one a minute (called after a change was written); the last BACKUPS are kept. */
export function backup(E) {
  const dir = projectDir(E.root); if (!isDir(dir)) return;
  const now = Date.now(); if (now - (lastBackup.get(dir) || 0) < BACKUP_EVERY_MS) return; lastBackup.set(dir, now);
  const bdir = path.join(dir, 'backups'), stamp = new Date(now).toISOString().replace(/[:.]/g, '-').slice(0, 19), to = path.join(bdir, stamp);
  const files = [E.planFile, E.gfxFile, E.notesFile, E.audioFile, E.aovFile, E.overridesFile, path.join(E.root, 'storyboard', 'footage', 'sources.json'), path.join(dir, 'state.json')].filter(Boolean);
  setTimeout(async () => {   // after the step has answered, off the edit's path
    try {
      confined(E.root,to);
      confined(dir,to);
      await fs.promises.mkdir(to, { recursive: true });
      for (const f of files) if (contains(E.root,f)) await fs.promises.copyFile(f, path.join(to, path.basename(f)), fs.constants.COPYFILE_EXCL).catch(() => {});
      const all = (await fs.promises.readdir(bdir, { withFileTypes: true })).filter(d => d.isDirectory() && /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d$/.test(d.name)).map((d) => d.name).sort();
      for (const n of all.slice(0, Math.max(0, all.length - BACKUPS))) await fs.promises.rm(path.join(bdir, n), { recursive: true, force: true });   // only its own old backups
    } catch (err) { console.error('[launchpad project] backup failed: ' + err.message); }
  }, 2000).unref?.();
}
