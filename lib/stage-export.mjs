// The render folder of a workspace video for the WebCodecs exporter. It holds only what has to differ from the project: the bundled player,
// the plan with this computer's media paths, the settings and the sound list. Everything else is a link to the project and its media folder,
// so no footage is copied and the project folder is never written to.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as store from './store.mjs';
import { httpError } from './store.mjs';
import { confined, contains } from './paths.mjs';
import { mediaPath, place } from './media.mjs';
import { audioLive, audioSource, get, resolve } from './editor.mjs';

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const SKIP = /^(?:[.$].*|_archive|node_modules)$/i;   // not inputs of a render ("._name": macOS's side files on exFAT drives)
const OUTPUTS = /^(?:animation|cache|edit|exports|final-media|renders)$/i;   // of the video folder: made here, or made by an export
const MARK = '.launchpad-stage';

export const stageRoot = (cache, videoDir) => path.join(cache, 'launchpad-projects', 'stage_' + crypto.createHash('sha256').update(path.resolve(videoDir)).digest('hex').slice(0, 16));

function link(source, dest, dir) {
  try { fs.symlinkSync(source, dest, dir ? 'junction' : 'file'); return; } catch (err) { if (dir) throw err; }
  try { fs.linkSync(source, dest); } catch { fs.copyFileSync(source, dest); }   // Windows without the right to make file links
}
/** Links the entries of `sources` (the first has priority) into dest; a folder both have is made here and filled from both. */
function merge(sources, dest, skip = () => false) {
  fs.mkdirSync(dest, { recursive: true });
  const names = new Set(sources.flatMap((d) => fs.readdirSync(d)));
  for (const name of names) {
    if (SKIP.test(name) || skip(name)) continue;
    const found = sources.map((d) => path.join(d, name)).filter((f) => { const st = fs.lstatSync(f, { throwIfNoEntry: false }); return st && !st.isSymbolicLink(); });
    if (!found.length) continue;
    const dirs = found.filter(isDir), target = path.join(dest, name);
    if (isDir(found[0]) && dirs.length > 1) merge(dirs, target);
    else link(found[0], target, isDir(found[0]));
  }
}

/** Makes the render folder of a video and returns { root, mix } (mix: the sound is mixed from the timeline's clips). */
export function stage(videoDir, { cache, player }) {
  const edit = get(resolve(videoDir)), root = stageRoot(cache, videoDir), app = path.join(root, 'animation');
  if (edit.dirty) throw httpError(409, 'Save this project before exporting.');
  confined(cache, root);
  const old = fs.lstatSync(root, { throwIfNoEntry: false });
  if (old) {
    if (old.isSymbolicLink() || fs.readFileSync(path.join(root, MARK), 'utf8') !== path.resolve(videoDir)) throw httpError(409, 'Unrecognized export workspace.');
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });   // links are removed, never followed
  }
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(root, MARK), path.resolve(videoDir));

  const bases = [...new Set([path.resolve(edit.root), path.resolve(mediaPath(edit.root))])].filter(isDir);
  merge(bases, root, (n) => OUTPUTS.test(n));
  const own = new Set(['index.html', 'player', 'scripts', 'tools', 'plan.json', 'player.config.js', 'audio-timeline.json', 'audio-overrides.json', 'edit-notes.json', 'edit-notes.timeline.json', 'master.wav']);
  merge(bases.map((d) => path.join(d, 'animation')).filter(isDir), app, (n) => own.has(n));
  for (const f of ['index.html', 'player', 'scripts']) fs.cpSync(path.join(player, f), path.join(app, f), { recursive: true });

  // the plan with the media where it is on this computer; every missing clip is named before the render starts
  const plan = store.readJson(edit.planFile), missing = new Set();
  if (!plan?.cuts?.length) throw httpError(400, 'This project has no timeline to export.');
  const local = (src) => {
    const absolute = path.isAbsolute(src) || /^[a-z]:[\\/]/i.test(src), here = absolute ? place(src) : src;
    const file = absolute ? path.resolve(here) : path.resolve(app, src);
    if (!isFile(file)) missing.add(path.basename(src));
    else if (absolute ? !edit.roots.some((r) => contains(r, file)) : path.relative(root, file).startsWith('..')) throw httpError(403, `"${path.basename(src)}" is outside the workspace folders. Add the folder that holds it in Settings → Workspace.`);
    return here;
  };
  for (const cut of plan.cuts) for (const part of [cut, cut.footage]) if (part && typeof part === 'object') for (const key of ['src', 'src2']) if (typeof part[key] === 'string' && part[key] && /\.\w{2,5}$/.test(part[key])) part[key] = local(part[key]);
  if (missing.size) throw httpError(409, `${missing.size} ${missing.size === 1 ? 'clip is' : 'clips are'} offline: ${[...missing].slice(0, 3).join(', ')}${missing.size > 3 ? '…' : ''}. Use File → Link Media.`);

  const config = { ...edit.cfg, videoRoot: root, plan: 'plan.json', narration: 'master.wav', channelLibrary: null };
  if (edit.gfxFile) config.graphicsPlan = path.relative(edit.app, edit.gfxFile).split(path.sep).join('/');
  if (config.footage) config.footage = { ...config.footage, roots: [].concat(config.footage.roots || []).map(place), catalog: null };

  const sound = audioLive(edit.id, true);
  if (sound) {
    for (const t of sound.tracks) {
      if (t.mute) continue;
      if (t.limiter || t.envelopes?.some((e) => e.points?.length)) throw httpError(409, `The ${t.label || t.id} track uses volume curves or a limiter that this exporter cannot reproduce.`);
      for (const c of t.clips) {
        if (c.mute) continue;
        const file = audioSource(edit, c.src) || (sound.sources[c.src]?.path && place(sound.sources[c.src].path));
        if (!file || !isFile(file)) missing.add(sound.sources[c.src]?.path?.split(/[\\/]/).pop() || c.src); else sound.sources[c.src] = { ...sound.sources[c.src], path: file };
      }
    }
    if (missing.size) throw httpError(409, `${missing.size} sound ${missing.size === 1 ? 'file is' : 'files are'} offline: ${[...missing].slice(0, 3).join(', ')}${missing.size > 3 ? '…' : ''}. Use File → Link Media.`);
    const end = Math.max(+plan.narration?.duration_s || 0, ...plan.cuts.map((c) => +c.end_s || 0));
    store.writeJson(path.join(root, 'mix.json'), { sound, end, master: sound.master });
    store.writeJson(path.join(app, 'audio-timeline.json'), sound);
  } else {
    if (!edit.narrationFile) throw httpError(409, 'This project needs its narration file or timeline sound clips to export.');
    config.narration = 'master' + path.extname(edit.narrationFile);
    link(edit.narrationFile, path.join(app, config.narration), false);
  }
  plan.narration = { ...plan.narration, file: config.narration };
  store.writeJson(path.join(app, 'plan.json'), plan);
  fs.writeFileSync(path.join(app, 'player.config.js'), 'window.CANVAS_PLAYER = ' + JSON.stringify(config) + ';\n');
  return { root, mix: !!sound };
}
/** The mixed sound is large: it goes once the MP4 is written or the export has stopped. */
export function clearMix(root) { for (const f of ['animation/master.wav', 'mix-parts', 'filters.txt']) fs.rmSync(path.join(root, f), { recursive: true, force: true }); }
