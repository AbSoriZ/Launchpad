// Export the current timeline, archiving an existing final and restoring it
// on failure or cancellation. Preview ranges are kept in the app's cache.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { contains, confined } from './paths.mjs';
import { workerEnv } from './credentials.mjs';
import { renderBackend, renderEngine } from './engines.mjs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { mediaPath, place } from './media.mjs';
import { trustedProject } from './workspace.mjs';
import * as store from './store.mjs';
import { httpError } from './store.mjs';

const WIN = process.platform === 'win32', FFMPEG = process.env.FFMPEG || 'ffmpeg';
/** Estimated CPU threads per export worker. */
export const THREADS_PER_PART = 4;
const PROBE_MAX = 12;                       // the session probe stops counting here (a card without a session limit)
const BITRATE = 10;                         // Mbps, the workspace's normal-quality finals (1080p30)
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return null; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const stamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;

let listener = () => {};
/** The server's broadcast: one 'export' event per change (progress at most once a second). */
export function onChange(fn) { listener = fn; }
const changed = () => { try { listener(view()); } catch { /* a closed stream */ } };

function rootsFor() {
  return {
    CACHE: process.env.LAUNCHPAD_EXPORT_CACHE ? path.resolve(process.env.LAUNCHPAD_EXPORT_CACHE) : confined(store.DATA,path.join(store.DATA,'cache')),
    player: path.resolve(process.env.LAUNCHPAD_PLAYER || path.join(store.ROOT,'canvas-player')),
  };
}

import readPlayerConfig from './player-config.cjs';
function loadConfig(file) {
  try { return readPlayerConfig(file); } catch { return null; }
}

/** Everything the button needs to know about one video folder. */
// A saved copy owns its render workspace, progress, audio master and output.
// Source video files remain inputs. Never pass the original app to the renderer.
const copies = new Map();
import { standaloneInfo, prepare } from './standalone.mjs';
import { stage, stageRoot, clearMix } from './stage-export.mjs';
const WEBKIT_DRIVER = path.join(store.ROOT, 'canvas-player', 'tools', 'webkit-driver.cjs');   // drives the Mac host when no browser is installed
const standalone=new Map();
export function exportRoot(edit) {
  if(edit.kind==='own'){
    const root=confined(store.DATA,path.join(store.DATA,'cache','renders',edit.id));
    standalone.set(root,edit.id);
    return root;
  }
  const saved = edit.saved;
  if (!saved?.partsRoot) return edit.root;
  if (!/^v_[\w-]+$/.test(edit.id)) throw httpError(400,'Invalid video edit.');
  const root = path.join(rootsFor().CACHE,'launchpad-projects',edit.id);
  copies.set(root,saved);
  return root;
}

function copyInfo(root, edit) {
  const source = videoInfo(edit.root);
  const folder = confined(edit.state,path.join(edit.state,'exports'));
  fs.mkdirSync(folder,{recursive:true});
  if(fs.lstatSync(folder).isSymbolicLink()) throw httpError(409,'The project export folder cannot be a link.');
  const name = edit.name + '.mp4';
  return {...source, ...(source.staged ? {staged:false,exporter:path.join(source.R.player,'tools','export.cjs')} : {}), width:edit.cfg.width, height:edit.cfg.height, fps:edit.cfg.fps||source.fps, videoDir:root, stem:edit.id, slug:edit.id.replaceAll("_","-"), originalOut:source.out, finalMedia:folder,
    out:outputPath(folder,name), master:edit.narrationFile, stale:[], copy:edit};
}

function stageCopy(root, edit, R) {
  if (!isFile(edit.planFile)) throw httpError(409,'Save the project timeline before exporting.');
  const parent = path.join(R.CACHE,'launchpad-projects');
  if (path.dirname(root)!==parent || path.basename(root)!==edit.id) throw httpError(400,'Invalid export workspace.');
  confined(R.CACHE, root);
  fs.mkdirSync(root,{recursive:true});
  for(const dir of [parent,root]) if(fs.lstatSync(dir).isSymbolicLink()) throw httpError(409,'Export workspace cannot be a link.');
  // Rebuild inputs only. The segment cache and final indexes belong to this copy.
  const marker=path.join(root,'.launchpad-export');
  if(fs.readdirSync(root).length && fs.readFileSync(marker,'utf8')!==edit.id) throw httpError(409,'Unrecognized export workspace.');
  fs.writeFileSync(marker,edit.id);
  for(const entry of fs.readdirSync(root)) {
    if(entry==='cache' || entry==='.launchpad-export') continue;
    if(!['animation','final-media','storyboard','voice','video-source','assets','audio','footage'].includes(entry)) throw httpError(409,'Unexpected files in the render workspace.');
    fs.rmSync(path.join(root,entry),{recursive:true,force:true});
  }
  const app = path.join(root,'animation');
  const config = {...edit.cfg,videoRoot:root,title:edit.id};
  const local = file => path.relative(edit.partsRoot,file).split(path.sep).join('/');
  config.plan=path.relative(app,path.join(root,local(edit.planFile))).split(path.sep).join('/');
  if(edit.gfxFile) config.graphicsPlan=path.relative(app,path.join(root,local(edit.gfxFile))).split(path.sep).join('/');
  const owned = new Set(['planFile','notesFile','gfxFile','audioFile','aovFile','overridesFile']
    .map(k=>edit[k]).filter(Boolean).map(local));
  const audio = isFile(edit.audioFile);
  const ext = path.extname(edit.cfg.narration||'') || '.flac';
  config.narration='../final-media/master'+ext;
  fs.mkdirSync(path.join(root,'final-media'),{recursive:true});
  function input(file,dest) {
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    // Only immutable media can share storage. Generated files are private copies.
    if(/\.(mp4|mov|webm|mkv|wav|flac|mp3|ogg|png|jpg|webp)$/i.test(file)) {
      try { fs.linkSync(file,dest); return; } catch { /* cross-volume */ }
    }
    fs.copyFileSync(file,dest);
  }
  function mirror(base,rel,project=false) {
    const file=path.join(base,rel), dest=path.join(root,rel);
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!st || st.isSymbolicLink()) return;
    if(st.isDirectory()) {
      for(const name of fs.readdirSync(file)) {
        if(['node_modules','.git','_archive','.cache'].includes(name)) continue;
        mirror(base,rel?rel+'/'+name:name,project);
      }
    } else if(st.isFile() && !isFile(dest)) {
      if(!project && (owned.has(rel) || ['animation/player.config.js','animation/.export-progress.json',
        'animation/tools/render-audio.cjs','animation/audio-timeline.json'].includes(rel))) return;
      input(file,dest);
    }
  }
  for(const name of fs.readdirSync(edit.partsRoot)) {
    if(!['animation','storyboard','voice','video-source','assets','audio','footage'].includes(name)) throw httpError(409,'Unsupported project parts folder: '+name);
    mirror(edit.partsRoot,name,true);
  }
  for(const base of new Set([edit.root,mediaPath(edit.root)])) {
    for(const dir of ['animation','storyboard','voice','video-source','assets','audio','footage']) mirror(base,dir);
  }
  if(!audio) {
    if(!edit.narrationFile) throw httpError(409,'This copy needs a narration master or an audio timeline.');
    fs.copyFileSync(edit.narrationFile,path.resolve(app,config.narration));
  }
  fs.writeFileSync(path.join(app,'player.config.js'),'window.CANVAS_PLAYER = '+JSON.stringify(config)+';\n');
}



export function videoInfo(videoDir) {
  if(standalone.has(videoDir)) return standaloneInfo(videoDir,standalone.get(videoDir),renderEngine(isFile));
  if(copies.has(videoDir)) return copyInfo(videoDir,copies.get(videoDir));
  if (!videoDir || !isDir(videoDir)) throw httpError(404, 'This project has no video folder to export from.');
  const R = rootsFor();
  const app = path.join(videoDir,'animation');
  const native = path.join(R.player, 'tools', 'export-fast.cjs');
  const web = renderBackend()==='webcodecs' || (!isFile(native) && process.env.LAUNCHPAD_RENDERER!=='native');
  const fast = web ? path.join(R.player,'tools','export.cjs') : native;
  const required = ['index.html','player.config.js','scripts/config.cjs','player/timeline.js'];
  const supported = isFile(fast) && required.every(f => isFile(path.join(app,f)) && contains(videoDir,path.join(app,f)));
  const engine = web ? renderEngine(isFile) : { program: null, webkit: false }, chrome = engine.program;
  let unavailable = null, needsTrust = false;
  if (supported && !trustedProject(videoDir)) {
    needsTrust = true;
    unavailable = 'This export runs the project\'s own scripts. Trust the project in Launchpad first.';
  } else if (web && supported) {
    if (!chrome) unavailable='Install Chrome or Edge with hardware acceleration enabled.';
  }
  const driver = path.join(store.ROOT, 'browser.cjs');
  const env = { LP_RENDER_CACHE:R.CACHE, LP_BROWSER_DRIVER:engine.webkit ? WEBKIT_DRIVER : isFile(driver) ? driver : 'puppeteer-core' };
  const layered = supported && !web && ['treatments.js','timeline-model.js'].every(f=>isFile(path.join(app,'player',f)));
  const staged = web && supported;   // rendered from a folder of links with this computer's paths (stage-export.mjs)
  const exporter = supported ? fast : null;
  const finalMedia = [mediaPath(path.join(videoDir, 'final-media')), path.join(videoDir, 'final-media')].find(isDir) || mediaPath(path.join(videoDir, 'final-media'));
  if (fs.lstatSync(finalMedia, {throwIfNoEntry:false})?.isSymbolicLink()) throw httpError(403, 'Choose an unlinked final-media folder.');
  const cur = readJson(confined(finalMedia, path.join(finalMedia, 'CURRENT.json'))) || {};
  // a video never exported before has no CURRENT.json yet: its video.json names the delivery
  const own = readJson(confined(videoDir, path.join(videoDir, 'project.json'))) || readJson(confined(videoDir, path.join(videoDir, 'video.json'))) || {};
  const validStem = s => typeof s === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,120}$/u.test(s);
  const stem = [cur.delivery_stem, own.delivery_stem].find(validStem) || null;
  const lang = [cur.language, own.voice?.language].find(s => typeof s === 'string' && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(s) && s.length <= 35) || 'en';
  const cfg = loadConfig(path.join(videoDir, 'animation', 'player.config.js')) || {};
  const local = (p) => (!p ? null : isFile(String(p)) ? String(p) : place(String(p)));   // a stored absolute path, on this machine
  // a stem written after the master wav: the master may not contain it yet (warning only; nothing is rebuilt here)
  const master = local(cur.master), mm = master && mtime(master), stale = [];
  if (mm) for (const [name, key] of [['narration', 'native_narration'], ['music', 'music'], ['game', 'game'], ['sfx', 'sfx']]) {
    const f = local(cur[key]), t = f && mtime(f);
    if (t && t > mm + 2000) stale.push({ stem: name, file: f, newer_s: Math.round((t - mm) / 1000) });
  }
  return {
    videoDir, R, env, exporter, staged, needsTrust, parallel: false, fast: supported && !web, web, chrome, unavailable, layered, finalMedia, stem, lang,
    out: stem ? path.join(finalMedia, `${stem}_final_${lang}.mp4`) : null,
    master, stale, width: cfg.width || null, height: cfg.height || null, fps: cfg.fps || null,
    // export.cjs names its scratch folder after this (the export cache/canvas-player-export/<slug>-<time>)
    slug: String(cfg.title || path.basename(videoDir)).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'video',
  };
}

// ---------- the GPU encoder and how many parts this machine sustains ----------
let gpuInfo = null;
export function gpu({ fresh = false } = {}) {
  if (gpuInfo && !fresh) return gpuInfo;
  const enc = spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if(renderBackend()==='webcodecs') return gpuInfo={ffmpeg:enc.status===0,nvenc:false,name:null,driver:null};
  const smi = spawnSync('nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  const [name, driver] = (smi.status === 0 ? smi.stdout.trim().split(/\r?\n/)[0] : '').split(',').map((s) => s.trim());
  gpuInfo = { ffmpeg: enc.status === 0, nvencInFfmpeg: /\bh264_nvenc\b/.test(enc.stdout || ''), name: name || null, driver: driver || null };
  gpuInfo.nvenc = gpuInfo.nvencInFfmpeg && !!gpuInfo.name;
  return gpuInfo;
}
let inUseOverride = null;
/** For tests: a stand-in GPU (and the encoder sessions in use), so the job logic runs on any machine. */
export function useGpu(info, inUse = 0) { gpuInfo = info; inUseOverride = info ? inUse : null; }
function sessionsInUse() {
  if (inUseOverride != null) return inUseOverride;
  const r = spawnSync('nvidia-smi', ['--query-gpu=encoder.stats.sessionCount', '--format=csv,noheader'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  return r.status === 0 ? Number(r.stdout.trim().split(/\r?\n/)[0]) || 0 : 0;
}
const probeFile = () => path.join(store.DATA, 'export-probe.json');
/** NVENC sessions the driver allows, measured: PROBE_MAX tiny ffmpeg h264_nvenc encodes at once, counted, plus the sessions already open. */
export async function probeSessions({ fresh = false } = {}) {
  const g = gpu(); if (!g.nvenc) return null;
  const key = `${g.name} | ${g.driver}`, saved = readJson(probeFile()) || {};
  if (!fresh && saved[key]) return saved[key];
  if (job?.state === 'running' || (await outsideExports()).length) return null;   // never while an export holds sessions
  const before = sessionsInUse();
  const one = () => new Promise((res) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'color=black:s=320x240:r=30', '-t', '3', '-c:v', 'h264_nvenc', '-f', 'null', '-'], { stdio: 'ignore', windowsHide: true });
    p.on('error', () => res(false)); p.on('close', (code) => res(code === 0));
  });
  const ok = (await Promise.all(Array.from({ length: PROBE_MAX }, one))).filter(Boolean).length;
  const r = { max: ok >= PROBE_MAX ? null : ok + before, opened: ok, in_use_before: before, unlimited: ok >= PROBE_MAX, at: new Date().toISOString(), gpu: g.name, driver: g.driver };
  saved[key] = r; fs.mkdirSync(path.dirname(probeFile()), { recursive: true }); fs.writeFileSync(probeFile(), JSON.stringify(saved, null, 2));
  return r;
}
/** The part count: bounded by the CPU threads and by the NVENC sessions free right now. */
export async function autoParts() {
  const threads = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  const byCpu = Math.max(1, Math.floor(threads / THREADS_PER_PART));
  const probe = await probeSessions().catch(() => null);
  const inUse = probe ? sessionsInUse() : 0;
  const byNvenc = probe ? (probe.unlimited ? Infinity : Math.max(1, probe.max - inUse)) : null;
  const parts = Math.max(1, Math.min(byCpu, byNvenc ?? byCpu));
  const why = `${threads} CPU threads / ${THREADS_PER_PART} per part = ${byCpu}` + (probe ? `; NVENC ${probe.unlimited ? `${PROBE_MAX}+ sessions (no limit found)` : `${probe.max} sessions${inUse ? `, ${inUse} in use` : ''}`}` : '; NVENC sessions not measured yet');
  return { parts, by_cpu: byCpu, by_nvenc: byNvenc === Infinity ? null : byNvenc, threads, nvenc_sessions: probe?.max ?? null, why };
}

// ---------- one export at a time, also against exports started outside the app ----------
/** Node processes running a canvas-player exporter (export-fast.cjs, export-parallel.cjs or tools/export.cjs), with their pid and command line (kept 3 s). */
let scanned = null;
export function outsideExports({ fresh = false } = {}) {
  if (!fresh && scanned && Date.now() - scanned.at < 3000) return scanned.p;
  scanned = { at: Date.now(), p: scan() };
  return scanned.p;
}
function scan() {
  const only = process.env.LAUNCHPAD_EXPORT_SCAN_ROOT ? process.env.LAUNCHPAD_EXPORT_SCAN_ROOT.replace(/\\/g, '/').toLowerCase() : null;
  return new Promise((resolve) => {
    const done = (out) => resolve(String(out || '').split(/\r?\n/).map((l) => /^\s*(\d+)\s+(.*)$/.exec(l)).filter(Boolean)
      .map((m) => ({ pid: Number(m[1]), cmd: m[2].trim() }))
      .filter((p) => p.pid !== process.pid && !ours.has(p.pid) && /export-fast\.cjs|export-parallel\.cjs|[\\/]tools[\\/]export\.cjs/i.test(p.cmd) && (!only || p.cmd.replace(/\\/g, '/').toLowerCase().includes(only))));
    if (WIN) execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }"], { windowsHide: true, timeout: 20000, maxBuffer: 4 << 20 }, (err, out) => done(err ? '' : out));
    else execFile('ps', ['-axo', 'pid=,command='], { timeout: 20000, maxBuffer: 4 << 20 }, (err, out) => done(err ? '' : out));
  });
}

// ---------- the job ----------
let job = null;                 // the running export, or the last one (kept to show its result)
const ours = new Set();         // pids of our own exporter, never counted as an outside export
const RANGE_DIR = (R) => confined(R.CACHE, path.join(R.CACHE, 'launchpad-export'));

export function view() {
  if (!job) return null;
  const { child, timer, R, fpsVideo, ...rest } = job;
  const end = job.endedAt ? Date.parse(job.endedAt) : Date.now();
  return { ...rest, parts: job.parts.map((p) => ({ ...p })), elapsed_s: Math.round((end - Date.parse(job.startedAt)) / 1000), video_s: job.total && fpsVideo ? Math.round(job.total / fpsVideo * 10) / 10 : null };
}

// ---------- the exporter's own progress file (animation/.export-progress.json), so an export started outside the app shows the same numbers ----------
const progressFile = (videoDir) => {   // a staged render keeps its own, in the export cache; the newer one is this video's last run
  const own = path.join(videoDir, 'animation', '.export-progress.json'), staged = path.join(stageRoot(rootsFor().CACHE, videoDir), 'animation', '.export-progress.json');
  return (mtime(staged) || 0) > (mtime(own) || 0) ? staged : own;
};
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** One shape for the Export card and the editor's chip, from our own job or the progress file: { state: running|done|failed|cancelled|stopped, outside, pid, phase, done, total,
 *  fps, left_s, elapsed_s, video_s, speed_x (video seconds per second of work), started_at, ended_at, out, error }. A run of ours wins, except an outside run that is live now. */
// Persist only the launch settings and outcome. The exporter owns the frame counters.
function receiptPath(dir) {
  const absolute = path.resolve(dir);
  const key = createHash('sha256').update(WIN ? absolute.toLowerCase() : absolute).digest('hex');
  return path.join(store.DATA, 'export-status', key + '.json');
}
function diagnostic(raw) {
  return String(raw || '').replace(/[\r\n\t]+/g,' ').replace(/(?:bearer\s+|(?:password|token|key|secret)=)\S+/gi,'[redacted]').slice(0,500);
}
function remember() {
  if (!job || job.range) return;
  const {state, phase, done, total, cachedFrames, pid, out, fast, bitrate, error, startedAt, endedAt, archived, restored, exitCode, signal} = job;
  try {
    store.writeJson(receiptPath(job.videoDir), {state,phase,done,total,cachedFrames,pid,out,fast,bitrate,error,
      started_at:startedAt, ended_at:endedAt, archived, restored, exitCode, signal, partCount:job.parts.length});
  } catch (err) { console.warn('Export status could not be saved:', err.code); }
}
function describeRun(r) {
  if (!r || !['failed','stopped'].includes(r.state)) return r;
  return {...r, resumable:!!(r.fast && r.out && !r.range),
    error:diagnostic(r.error) || (r.state==='stopped'
      ? 'The export process ended without recording a cause.'
      : 'The exporter reported a failure without an explanation.')};
}

export function runOf(videoDir) {
  const file = readJson(progressFile(videoDir));
  let fromFile = null;
  if (file && typeof file === 'object' && file.started_at) {
    const alive = Number.isSafeInteger(file.pid) && file.pid > 0 && pidAlive(file.pid);
    const state = file.phase === 'done' ? 'done' : file.phase === 'failed' ? 'failed' : alive ? 'running' : 'stopped';
    const t0 = Date.parse(file.started_at), t1 = file.ended_at ? Date.parse(file.ended_at) : null;
    const elapsed = state === 'running' ? (Date.now() - t0) / 1000 : file.elapsed_s ?? (t1 ? (t1 - t0) / 1000 : null);
    fromFile = { state, fast:file.exporter === 'export-fast', updated_at:file.updated_at, outside: state === 'running' && !ours.has(file.pid), pid: file.pid || null, phase: file.phase || null, done: file.done ?? 0, total: file.total ?? null, fps: file.fps ?? null,
      left_s: state === 'running' ? file.left_s ?? null : 0, elapsed_s: elapsed == null ? null : Math.round(elapsed), video_s: file.video_s ?? null,
      speed_x: state === 'done' && elapsed && file.video_s ? Math.round(file.video_s / elapsed * 10) / 10 : null, started_at: file.started_at, ended_at: file.ended_at || null, out: file.out || null, error: file.error || null };
  }
  const j = viewFor(videoDir);
  const saved = readJson(receiptPath(videoDir));
  const active = j && {...j, outside:false, started_at:j.startedAt, ended_at:j.endedAt, partCount:j.parts.length,
    speed_x:j.state==='done' && j.elapsed_s && j.video_s ? Math.round(j.video_s/j.elapsed_s*10)/10 : null};
  // A newer external run supersedes a previous Launchpad result. Match by pid AND start time.
  const same = (r) => r && file && r.pid===file.pid && Math.abs(Date.parse(r.started_at)-Date.parse(file.started_at))<60000;
  if (active && (active.state==='running' || same(active) || !fromFile || Date.parse(active.started_at)>=Date.parse(file.started_at))) {
    const {lines,args,parts,R,...summary} = active;
    return describeRun(summary);
  }
  if (!saved || (!same(saved) && fromFile && Date.parse(file.started_at)>=Date.parse(saved.started_at))) return describeRun(fromFile);
  if (saved.state==='running') {
    if (same(saved)) return describeRun({...saved,...fromFile,fast:saved.fast});
    const alive = !!saved.pid && pidAlive(saved.pid);
    return describeRun({...saved, state:alive?'running':'stopped', outside:alive});
  }
  return describeRun({...(same(saved) ? fromFile : {}), ...saved, outside:false,
    elapsed_s: saved.ended_at ? Math.round((Date.parse(saved.ended_at)-Date.parse(saved.started_at))/1000) : null});
}
/** About how long a full export takes here: the video's frame count over the speed of the last finished export of this video (null before there is one). */
export function estimateFor(videoDir) {
  const f = readJson(progressFile(videoDir));
  if (!f || f.phase !== 'done' || !(f.fps > 0) || !(f.total >= 300) || f.reused) return null;   // a smart re-export's speed says nothing about a full one
  const cfg = loadConfig(path.join(videoDir, 'animation', 'player.config.js')) || {};
  const plan = readJson(path.join(videoDir, 'animation', cfg.plan || 'plan.json')), fps = cfg.fps || f.fps_video || 30;
  const frames = plan?.narration?.duration_s ? Math.ceil(plan.narration.duration_s * fps) : f.total;
  return { seconds: Math.round(frames / f.fps), fps: f.fps, frames };
}
const viewFor = (videoDir) => (job && path.resolve(job.videoDir) === path.resolve(videoDir) ? view() : null);
export const jobFor = viewFor;

/** Where the records of finished MP4s are: the native exporter's beside the video, the WebCodecs exporter's in Launchpad's cache (it never writes to the project). */
const finalsDir = (v) => v.web ? path.join(v.R.CACHE, 'export-finals') : mediaPath(path.join(v.videoDir, 'cache', 'export-finals'));
/** The newest archived finals, for when the current one is gone (an export that was stopped from outside the app). */
function archivedFinals(v) {
  try {
    const base = path.join(v.finalMedia, '_archive');
    return fs.readdirSync(base).filter((n) => /_final$/.test(n) && !n.startsWith('.')).sort().reverse().slice(0, 6)
      .flatMap((n) => fs.readdirSync(path.join(base, n)).filter((f) => /\.mp4$/i.test(f) && !f.startsWith('.')).map((f) => path.join(base, n, f)));
  } catch { return []; }
}
const RECORD = { web: 2, native: 1 };   // the version each exporter writes (web: VERSION in canvas-player/tools/smart-web.cjs)
export function smartReference(v, bitrate) {
  if (!v.fast && !v.web) return null;
  const saved = readJson(receiptPath(v.videoDir));
  for (const file of new Set([saved?.state === 'done' && saved.out, v.out, ...(v.web ? [...(saved?.out ? [saved.out] : []), ...archivedFinals(v)] : [])])) {
    if (!file || !isFile(file)) continue;
    const stat = fs.statSync(file);
    const dir = finalsDir(v);
    const map = readJson(path.join(dir, stat.size + '_' + Math.round(stat.mtimeMs) + '.json'));
    const index = map?.smart;
    if (index?.version === (v.web ? RECORD.web : RECORD.native) && index.digest && index.integrity && (index.engine === 'web') === !!v.web && index.keys?.length === map.frames &&
        (!bitrate || index.bitrate === bitrate) && (!v.fps || +v.fps === map.fps))
      return { file, bitrate: index.bitrate };
  }
  return null;
}

/** What the button shows: the defaults, the output, warnings, whether something else runs, and this video's job. */
export async function status(videoDir) {
  const v = videoInfo(videoDir), g = gpu(), auto = await autoParts();
  const outside = job?.state === 'running' ? [] : await outsideExports();
  return {
    smart: smartReference(v), exporter: v.exporter, needs_trust: v.needsTrust ? v.videoDir : null, parallel: v.parallel, fast: v.fast, layered: v.layered, out: v.out, final_media: v.finalMedia, previous: v.out && isFile(v.out) ? { file: v.out, bytes: fs.statSync(v.out).size, at: new Date(mtime(v.out)).toISOString() } : null,
    stale: v.stale, master: v.master,
    defaults: { encoder: v.web ? 'webcodecs' : g.nvenc ? 'nvenc' : null, gpu: g.name, driver: g.driver, bitrate: BITRATE, parts: v.parallel ? auto.parts : 1, size: v.width && v.height ? `${v.width}x${v.height}` : null, fps: v.fps, threads: auto.threads, by_cpu: auto.by_cpu, by_nvenc: auto.by_nvenc, nvenc_sessions: auto.nvenc_sessions, why: auto.why, frame_retries: true },
    gpu_missing: v.unavailable || (v.web ? (!g.ffmpeg ? 'Install FFmpeg for export.' : null) : g.nvenc ? null : !g.name ? 'No NVIDIA GPU found (nvidia-smi).' : !g.ffmpeg ? 'ffmpeg was not found.' : 'This ffmpeg has no h264_nvenc encoder.'),
    busy: job?.state === 'running' ? (path.resolve(job.videoDir) === path.resolve(videoDir) ? null : { by: 'app', video: path.basename(job.videoDir) }) : outside.length ? { by: 'outside', pids: outside.map((p) => p.pid), cmd: outside[0].cmd.slice(0, 300) } : null,
    job: viewFor(videoDir), run: runOf(videoDir), estimate: estimateFor(videoDir),
  };
}

export function outputPath(folder, name) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || !isDir(folder))
    throw httpError(400, 'Choose an existing output folder.');
  const dir = fs.realpathSync.native(folder);
  if (typeof name !== 'string' || /[\\/:*?"<>|\x00-\x1f]|^[ .]|[ .]\.mp4$/i.test(name) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) || !/^.+\.mp4$/i.test(name) || name.length > 255)
    throw httpError(400, 'Enter a valid MP4 file name without a folder path.');
  const file = path.join(dir, name);
  const entry = fs.lstatSync(file, {throwIfNoEntry:false});
  if (entry && !entry.isFile()) throw httpError(400, 'Choose a different file name.');
  return file;
}

// External destinations require a second, path-specific confirmation in the
// desktop dialog. MCP calls never receive this authority, even with Full access.
export function exportDestination(v, opts = {}, desktop = false) {
  const custom = opts.folder != null || opts.name != null;
  const out = custom ? outputPath(opts.folder, opts.name) : v.out;
  if (!out) throw httpError(400, 'Choose an output name and folder or set delivery_stem in the project.');
  if (fs.lstatSync(v.finalMedia, {throwIfNoEntry:false})?.isSymbolicLink())
    throw httpError(403, 'The project export folder cannot be a link.');
  const entry = fs.lstatSync(out, {throwIfNoEntry:false});
  if (entry && !entry.isFile()) throw httpError(400, 'Choose a different file name.');
  // The native picker returns a canonical directory. macOS can name the
  // same parent through /var and /private/var, including in a temporary profile.
  const canonical = dir => isDir(dir) ? fs.realpathSync.native(dir) : dir;
  if (!contains(custom ? canonical(v.finalMedia) : v.finalMedia, out)) {
    if (!custom || !desktop) throw httpError(403, 'Choose a destination in this project’s export folder.');
    if ([store.ROOT, store.DATA].some(root => contains(canonical(root), out)))
      throw httpError(403, 'Choose a folder outside the application and its private data.');
    if (opts.approvedOutput !== out) return {confirmOutput:out};
  }
  return {out};
}

export async function browseOutput(folder, name) {
  if (process.platform === 'darwin') {
    // Keep project paths out of the script. Cancel returns an empty selection.
    const script = `on run argv
      set initialName to item 1 of argv
      set initialFolder to (POSIX file (item 2 of argv)) as alias
      try
        set destination to choose file name with prompt "Export MP4" default name initialName default location initialFolder
        return POSIX path of destination
      on error number -128
        return ""
      end try
    end run`;
    const dir = typeof folder === 'string' && path.isAbsolute(folder) && isDir(folder) ? folder : os.homedir();
    return new Promise((resolve, reject) => execFile('/usr/bin/osascript',
      ['-e', script, String(name || 'Video.mp4'), dir], (err, out) => {
        if (err) return reject(httpError(500, 'Could not open Save As. Enter the folder and name directly.'));
        resolve({ file: out.replace(/\r?\n$/, '') });
      }));
  }
  if (!WIN) throw httpError(400, 'Enter the output folder directly on this platform.');
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$d = New-Object System.Windows.Forms.SaveFileDialog',
    "$d.Filter = 'MP4 video (*.mp4)|*.mp4'",
    '$d.OverwritePrompt = $false',
    '$d.InitialDirectory = $env:LP_FOLDER',
    '$d.FileName = $env:LP_FILE',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'if ($d.ShowDialog() -eq "OK") { [Console]::Write($d.FileName) }'
  ].join('; ');
  return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-STA','-Command',script],
    {windowsHide:true,env:{...workerEnv(),LP_FOLDER:String(folder),LP_FILE:String(name)}},
    (err,out)=>err ? reject(httpError(500,'Could not open Save As. Enter the folder and name directly.')) : resolve({file:out})));
}

/** What Smart Re-Export would draw, without exporting: {total, draw, copy, why, stretches: [[from_s, to_s]]}. draw === total: every frame. */
export async function check(videoDir, opts = {}) {
  if (job?.child || job?.state === 'running') throw httpError(409, `An export is running (${path.basename(job.videoDir)}). Check again when it ends.`);
  const v = videoInfo(videoDir), g = gpu();
  if (!v.exporter || !v.web) throw httpError(400, 'This check works where Launchpad exports with WebCodecs, such as the Mac app.');
  if (v.unavailable || !g.ffmpeg) throw httpError(409, v.unavailable || 'Install FFmpeg for export.');
  const smart = smartReference(v, Math.min(50, Math.max(2, Number(opts.bitrate) || BITRATE)));
  if (!smart) return { total: null, draw: null, copy: 0, every_frame: true, why: 'there is no previous MP4 that Smart Re-Export can copy from at this bitrate' };
  if (v.portable) prepare(v);
  if (v.copy) stageCopy(videoDir, v.copy, v.R);
  const render = v.staged ? stage(videoDir, { cache: v.R.CACHE, player: v.R.player }) : null;
  const args = [v.exporter, '--app', path.join(render?.root || videoDir, 'animation'), '--smart', smart.file, '--smart-index', finalsDir(v), '--smart-check', '--bitrate', String(smart.bitrate), '--out', path.join(v.R.CACHE, 'smart-check.mp4')];
  const out = await new Promise((resolve, reject) => execFile(process.execPath, args, { cwd: render?.root || videoDir, env: { ...workerEnv(), CHROME: v.chrome, ...v.env }, windowsHide: true, timeout: 120000, maxBuffer: 1 << 24 },
    (err, stdout, stderr) => (err ? reject(httpError(500, diagnostic(String(stderr || err.message)))) : resolve(String(stdout)))));
  const line = /^smart-check (.+)$/m.exec(out); if (!line) throw httpError(500, 'The exporter did not answer the check.');
  const r = JSON.parse(line[1]); return { ...r, why: r.why ? diagnostic(r.why) : null, every_frame: r.draw >= r.total };
}

/** Starts the export. opts: { parts, bitrate, full (skip video segment cache), force (export despite newer stems), range: [from_s, to_s] (a test stretch into the export cache, never final-media) } */
export async function start(videoDir, opts = {}, { by = 'Creator', desktop = false } = {}) {
  if (opts.check === true) return { ok: true, check: await check(videoDir, opts) };
  if (job?.child || job?.state === 'running') throw httpError(409, `An export is already running (${path.basename(job.videoDir)}). One at a time.`);
  const v = videoInfo(videoDir), g = gpu();
  if (!v.exporter) throw httpError(400, 'This folder needs a complete Canvas Player project and a compatible exporter.');
  if(v.unavailable || (v.web && !g.ffmpeg)) throw httpError(409,v.unavailable || 'Install FFmpeg for export.');
  if (!v.web && !g.nvenc) throw httpError(409, `No GPU video encoder: ${!g.name ? 'no NVIDIA GPU found' : 'this ffmpeg has no h264_nvenc'}. The video's exporter needs NVENC.`);
  const range = Array.isArray(opts.range) && opts.range.length === 2 && opts.range.every((x) => Number.isFinite(+x)) && +opts.range[1] > +opts.range[0] ? opts.range.map(Number) : null;
  if (v.staged && !range && (opts.folder == null || path.resolve(String(opts.folder)) === path.resolve(v.finalMedia))) fs.mkdirSync(v.finalMedia, { recursive: true });   // a video never exported before
  const destination = range ? null : exportDestination(v, opts, desktop);
  if (destination?.confirmOutput) return {ok:false, ...destination};
  if(v.copy && !range) {
    const target = destination.out;
    if(v.originalOut && path.resolve(target).toLowerCase()===path.resolve(v.originalOut).toLowerCase()) throw httpError(409,'Choose a different file from the original project final.');
    if(isFile(target) && path.dirname(target).toLowerCase()!==fs.realpathSync.native(v.finalMedia).toLowerCase()) throw httpError(409,'Choose a new file name outside this copy’s export folder.');
  }
  const outside = await outsideExports({ fresh: true });
  if (outside.length) throw httpError(409, `Another export is running outside the app (pid ${outside.map((p) => p.pid).join(', ')}). Wait until it ends.`);
  if (v.stale.length && !opts.force) return { ok: false, stale: v.stale };
  const bitrate = Math.min(50, Math.max(2, Number(opts.bitrate) || BITRATE));
  const single = true, parts = 1;
  if (job?.child || job?.state === 'running') throw httpError(409, 'Another export has started.');
  // The process scan above yields to other requests. Recheck before writing.
  if (!range && exportDestination(v,opts,desktop).out !== destination.out)
    throw httpError(409, 'The output folder changed. Choose it again.');
  if(v.portable) prepare(v);
  if(v.copy) stageCopy(videoDir,v.copy,v.R);
  const render = v.staged ? stage(videoDir, { cache:v.R.CACHE, player:v.R.player }) : null;
  if (render?.mix) Object.assign(v, { exporter:fileURLToPath(new URL('./mix-render.cjs',import.meta.url)), env:{...v.env,LP_RENDER_DRIVER:v.exporter} });
  const smart = !range && !opts.full && opts.smart !== false && smartReference(v, bitrate);
  let out, archived = null;
  if (range) {
    fs.mkdirSync(RANGE_DIR(v.R), { recursive: true });
    out = path.join(RANGE_DIR(v.R), `${v.stem || 'video'}_range_${range[0]}-${range[1]}_${stamp()}.mp4`);
  } else {
    const custom = opts.folder != null || opts.name != null;
    out = destination.out;
    if (custom && isFile(out) && opts.archive !== true) return { ok:false, conflict:out };
    if (isFile(out)) {       // the previous final goes to the archive first (never deleted); it comes back if this export is cancelled or fails
      const base = confined(path.dirname(out), path.join(path.dirname(out), '_archive'));
      fs.mkdirSync(base, {recursive:true});
      if (fs.lstatSync(base).isSymbolicLink()) throw httpError(400, 'The archive folder cannot be a link.');
      const dir = path.join(base, stamp() + '_final');
      fs.mkdirSync(dir);
      archived = path.join(dir, path.basename(out));
      try { fs.renameSync(out, archived); }
      catch (err) {
        try { fs.rmdirSync(dir); } catch { /* not empty: keep it */ }
        if (['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw httpError(409, `${path.basename(out)} is open in another program (a video player?). Close it, then press Export again.`);
        throw err;
      }
    }
  }
  const source = smart && archived && path.resolve(out).toLowerCase() === path.resolve(smart.file).toLowerCase()
    ? archived : smart?.file;
  const args = [v.exporter, ...(v.copy ? ['--no-archive-prune'] : []), '--app', path.join(render?.root || videoDir, 'animation'),
    ...(opts.compositor === 'resident' ? ['--resident','--jobs','4','--compositor','gpu'] :
      v.layered && opts.compositor !== 'hybrid' ? ['--compositor','gpu'] : []),
    ...(source ? ['--smart', source] : []),
    ...(v.web && !range ? ['--smart-index', finalsDir(v)] : []),
    ...(!range && opts.full === true ? ['--no-cache'] : []),
    ...(range ? ['--from', String(range[0]), '--to', String(range[1])] : []),
    '--bitrate', String(bitrate), '--out', out];
  const child = spawn(process.execPath, args, { cwd: render?.root || videoDir, env:v.web ? {...workerEnv(),CHROME:v.chrome,...v.env} : workerEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  ours.add(child.pid);
  job = {
    id: 'x' + Date.now().toString(36), videoDir, video: path.basename(videoDir), slug: v.slug, by, out, archived, range, single, fast: v.fast, bitrate, encoder: v.web?'webcodecs':'nvenc', gpu: g.name,
    fpsVideo: v.fps || 30, state: 'running', phase: 'starting', startedAt: new Date().toISOString(), endedAt: null, total: null, done: 0, fps: null, left_s: null,
    parts: [], jobDir: null, error: null, bytes: null, pid: child.pid, args: args.slice(1), R: v.R, child, lines: [], stageDir: render?.root || null,
  };
  job.parts = Array.from({ length: parts }, (_, i) => ({ i: i + 1, first: null, end: null, done: 0 }));
  const take = (d) => {
    for (const line of String(d).split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (line.startsWith('CUDA resident ')) {
        try { job.deviceReport = JSON.parse(line.slice('CUDA resident '.length)); } catch { /* log may be split */ }
      }
      if (line.includes('OpenCL unavailable, using reference compositing')) job.compositorFallback = true;
      job.lines.push(line.slice(0, 400)); if (job.lines.length > 12) job.lines.shift();
      let m;
      if ((m = /Smart Re-Export: (\d+) frames reused/.exec(line))) { job.copiedFrames = +m[1]; if (v.web) { job.cachedFrames = +m[1]; remember(); } }
      if (v.web && line.includes('Smart Re-Export unavailable')) { job.smartFallback = diagnostic(line.replace(/^.*unavailable, drawing every frame: /, '')); job.cachedFrames = job.copiedFrames = undefined; }
      if (job.fast && (m = /segments, \d+ cached \((\d+) frames\)/.exec(line))) {
        job.cachedFrames = +m[1] + (job.copiedFrames || 0); remember();
      }
      if ((m = /^\s*job (.+)$/.exec(line))) job.jobDir = m[1].trim();
      if ((m = /(\d+) frames in (\d+) parts/.exec(line))) { job.total = +m[1]; if (+m[2] !== job.parts.length) job.parts = Array.from({ length: +m[2] }, (_, i) => ({ i: i + 1, first: null, end: null, done: 0 })); }
      if (single && (m = /frames (\d+)-(\d+) of (\d+)/.exec(line))) { Object.assign(job.parts[0], { first: +m[1], end: +m[2] }); job.total = +m[2] - +m[1]; }
      if (single && (m = /^frame (\d+) /.exec(line)) && job.parts[0].first != null) job.parts[0].done = Math.min(job.parts[0].end - job.parts[0].first, +m[1] - job.parts[0].first + 1);
    }
  };
  child.stdout.on('data', take); child.stderr.on('data', take);
  job.timer = setInterval(tick, 1000);
  child.once('error', err => { job.spawnError = diagnostic(err.message); });
  child.once('close', (code,signal) => finish(code,signal));
  remember();
  changed();
  return { ok: true, job: view() };
}

// a part's log: "export <video>: frames FIRST-END of TOTAL (...)" first, then "frame n ..." lines
function readPart(p) {
  const f = path.join(job.jobDir, `part_${p.i}.log`);
  let fd = null;
  try {
    fd = fs.openSync(f, 'r'); const size = fs.fstatSync(fd).size;
    if (p.first == null) { const b = Buffer.alloc(Math.min(size, 600)); fs.readSync(fd, b, 0, b.length, 0); const m = /frames (\d+)-(\d+) of (\d+)/.exec(b.toString('utf8')); if (m) Object.assign(p, { first: +m[1], end: +m[2] }); }
    const n = Math.min(size, 8192), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n);
    const all = [...b.toString('utf8').matchAll(/^frame (\d+) /gm)];
    if (all.length && p.first != null) p.done = Math.min(p.end - p.first, +all.at(-1)[1] - p.first + 1);
  } catch { /* not written yet */ } finally { if (fd !== null) fs.closeSync(fd); }
}
function tick() {
  if (!job || job.state !== 'running') return;
  if (job.fast) {   // export-fast keeps its own numbers (probe, render, join; cached frames count as done) in <job>/progress.json
    const p = job.jobDir && readJson(path.join(job.jobDir, 'progress.json'));
    if (p && p.pid === job.pid) {
      if (p.total) job.total = p.total;
      if (p.phase === 'failed') return; // Keep the last phase and counters until the exit event.
      job.done = job.parts[0].done = p.done ?? job.done; job.fps = p.fps ?? null; job.left_s = p.left_s ?? null;
      job.phase = { probe: 'probing', render: 'rendering', join: 'joining' }[p.phase] || (p.phase === 'done' ? 'cleanup' : 'starting');
    }
    changed(); return;
  }
  if (job.jobDir && !job.single) for (const p of job.parts) readPart(p);
  job.done = job.parts.reduce((s, p) => s + p.done, 0);
  const el = (Date.now() - Date.parse(job.startedAt)) / 1000;
  job.fps = el > 0 && job.done ? Math.round((job.done / el) * 10) / 10 : null;
  job.left_s = job.total && job.fps ? Math.round((job.total - job.done) / job.fps) : null;
  job.phase = job.total && job.done >= job.total ? (job.single ? 'writing' : 'joining') : job.done ? 'rendering' : 'starting';
  changed();
}

function finish(code,signal) {
  if (!job) return;
  clearInterval(job.timer); ours.delete(job.pid);
  if (job.stageDir) try { clearMix(job.stageDir); } catch { /* removed by the next export */ }
  const ok = code === 0 && isFile(job.out) && fs.statSync(job.out).size > 0 && job.state === 'running';
  if (ok) { tick(); Object.assign(job, { state: 'done', phase: 'done', bytes: fs.statSync(job.out).size, done: job.total ?? job.done }); }
  else {
    if (job.state === 'running') {
      const progress = readJson(progressFile(job.videoDir));
      const own = !!progress && progress.pid === job.pid && Date.parse(progress.started_at) >= Date.parse(job.startedAt)-1000;
      job.state = 'failed'; job.exitCode = code; job.signal = signal || null;
      if (own) {
        if (progress.phase !== 'failed') job.phase = progress.phase || job.phase;
        job.done = progress.done ?? job.done; job.total = progress.total ?? job.total;
      }
      const reason = job.spawnError || (own && progress.error) ||
        job.lines.filter(l=>/export(?:-fast|-parallel)?: |error|failed|no space left|permission denied/i.test(l)).at(-1);
      job.error = diagnostic(reason || (signal ? 'Exporter terminated by ' + signal :
        code === 0 ? 'The exporter exited without writing a nonempty MP4.' : 'Exporter exited with code ' + code + '. No further detail was recorded.'));
    }
    try { cleanUp(); } catch (err) {
      job.error = diagnostic((job.error || '') + ' Could not clean up or restore the previous output (' + err.code + ').');
    }
  }
  job.endedAt = new Date().toISOString(); job.child = null;
  remember();
  changed();
}

// a killed Chrome lets go of its profile files a few seconds later: try again for about 30 s
const rmLater = (d, n = 0) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still locked */ } if (fs.existsSync(d) && n < 15) setTimeout(() => rmLater(d, n + 1), 2000).unref(); };
/** After a cancel or a failure: no half-written final, the previous one back in place, the scratch of this run gone (the export cache only). */
function cleanUp() {
  if (isFile(job.out)) fs.rmSync(job.out, { force: true });     // written by this run (a previous final was moved to the archive first)
  if (job.archived && isFile(job.archived) && !isFile(job.out)) {
    fs.renameSync(job.archived, job.out);
    try { fs.rmdirSync(path.dirname(job.archived)); } catch { /* not empty: keep it */ }
    job.restored = job.out;
  }
  // export-fast's job folder (the export cache/export-fast/<slug>-<time>; its segment cache in the media directory stays: valid for the next export)
  if (job.fast && job.jobDir && contains(path.resolve(job.R.CACHE, 'export-fast'), job.jobDir)) rmLater(job.jobDir);
  // this run's scratch only: export-parallel's job folder and export.cjs's "<slug>-<time>" folders made since the start
  const scratch = path.join(job.R.CACHE, 'canvas-player-export'), since = Date.parse(job.startedAt) - 2000;
  try {
    for (const d of fs.readdirSync(scratch, { withFileTypes: true })) {
      const full = path.join(scratch, d.name);
      const mine = (job.jobDir && path.resolve(full) === path.resolve(job.jobDir)) || (d.name.startsWith(job.slug + '-') && fs.statSync(full).birthtimeMs >= since);
      if (d.isDirectory() && mine) fs.rmSync(full, { recursive: true, force: true });
    }
  } catch { /* no scratch */ }
}

/** Stops the exporter and its whole process tree (pages, servers, encoders); the previous final comes back. */
export function cancel() {
  if (!job || job.state !== 'running') throw httpError(409, 'No export is running.');
  if (job.fast) {
    tick();
    if (job.phase === 'cleanup') throw httpError(409,'The MP4 is complete. Cache cleanup is still in progress.');
  }
  job.state = 'cancelled'; job.phase = 'cancelled'; remember();
  const pid = job.pid;
  if (WIN) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  changed();
  return { ok: true };
}

/** Opens the finished file's folder (with the file selected) or plays the file, with the system's own programs. Only the job's own output. */
export function open(what) {
  if (!job || !job.out || !isFile(job.out)) throw httpError(404, 'No finished export to open.');
  const f = path.resolve(job.out);
  const [cmd, args] = WIN ? ['explorer.exe', [what === 'folder' ? `/select,"${f}"` : `"${f}"`]] : process.platform === 'darwin' ? ['open', what === 'folder' ? ['-R', f] : [f]] : ['xdg-open', [what === 'folder' ? path.dirname(f) : f]];
  const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: WIN });
  c.on('error', () => {}); c.unref();
  return { ok: true, file: f };
}

/** Per cent done of the export this app is running, else undefined (also while a finished one only tidies its cache). */
export function exporting() {
  if (job?.state !== 'running') return undefined;
  try { tick(); } catch { /* the last numbers do */ }
  return job.state !== 'running' || job.phase === 'cleanup' ? undefined : Math.min(99, Math.floor(100 * (job.done || 0) / (job.total || Infinity)));
}
/** The app is ending: cancels the running export and waits (12 s at most) until the previous final is back. */
export async function end() {
  if (exporting() === undefined) return;
  cancel();
  for (let i = 0; i < 60 && job?.child; i++) await new Promise((r) => setTimeout(r, 200));
}

/** For tests: forget the last job. */
export function reset() { if (job?.child || job?.state === 'running') throw httpError(409, 'An export is running.'); job = null; }
