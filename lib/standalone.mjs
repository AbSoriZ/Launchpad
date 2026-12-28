import {confined} from './paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {workerEnv} from './credentials.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import * as store from './store.mjs';
import {httpError} from './store.mjs';
import {get,audioLive} from './editor.mjs';

const exec = promisify(execFile);
const MiB = 1024 ** 2;
const reserve = 512 * MiB;
const configured = Number(process.env.LAUNCHPAD_IMPORT_MAX_BYTES);
const maxBytes = Number.isSafeInteger(configured) && configured > 0 ? configured : 32 * 1024 * MiB;
const noSpace = () => httpError(507, 'Free up space on the project drive. Imports keep 512 MiB available.');
const tooLarge = () => httpError(413, 'This video exceeds the per-file limit of ' + (maxBytes / MiB).toLocaleString() + ' MiB.');

function available(dir) {
  const { bavail, bsize } = fs.statfsSync(dir);
  const bytes = bavail * bsize - reserve;
  if (bytes <= 0) throw noSpace();
  return bytes;
}

// Check both the advertised size and bytes actually written, including chunked uploads.
// Leave the HTTP socket open on refusal so the client can read the error.
async function* bounded(req, dir, length) {
  let size = 0, nextCheck = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge();
    if (length != null && size > length) throw httpError(400, 'The file size changed during import.');
    if (size >= nextCheck) {
      const free = available(dir);
      if (free < chunk.length) throw noSpace();
      nextCheck = size + Math.min(32 * MiB, free - chunk.length);
    }
    yield chunk;
  }
  if (!size || (length != null && size !== length)) throw httpError(400, 'The upload was incomplete. Choose the video again.');
}

// Wait until the process closes its files before cleanup, including on Windows.
async function mediaTool(command, args, signal, timeout, outputDir) {
  signal.throwIfAborted();
  const task = exec(command, args, { env:workerEnv(), windowsHide: true, timeout, killSignal: 'SIGKILL' });
  let diskError;
  const stop = () => task.child.kill('SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  const check = outputDir && setInterval(() => {
    try { available(outputDir); } catch (err) { diskError = err; stop(); }
  }, 500);
  try {
    return await task;
  } finally {
    clearInterval(check);
    signal.removeEventListener('abort', stop);
    if (diskError) throw diskError;
    signal.throwIfAborted();
  }
}

export function fingerprint(file) {
  const fd = fs.openSync(file,'r');
  try {
    const buffer = Buffer.alloc(65536);
    const n = fs.readSync(fd,buffer,0,buffer.length,0);
    return createHash('sha256').update(buffer.subarray(0,n)).digest('hex');
  } finally { fs.closeSync(fd); }
}

export async function extractClipAudio(upload,sound,dir,signal) {
  const budget = Math.min(maxBytes, available(dir));
  await mediaTool(process.env.FFMPEG || 'ffmpeg',
    ['-v','error','-nostdin','-n','-protocol_whitelist','file','-i',upload,'-map','0:a:0','-ar','48000','-ac','2','-c:a','flac','-fs',String(budget),sound],
    signal, 2 * 60 * 60 * 1000, dir);
  // FFmpeg reports success when -fs cuts a stream short. Never attach truncated audio.
  if (fs.statSync(sound).size >= budget) throw budget === maxBytes ? tooLarge() : noSpace();
  available(dir);
}

export async function importMedia(edit, req, name, signal = new AbortController().signal) {
  if (edit.kind !== 'own') throw httpError(400, 'Use Import video in a standalone project.');
  const ext = path.extname(name || '').toLowerCase();
  if (!/^\.(mp4|mov|m4v|webm|mkv)$/.test(ext)) throw httpError(400, 'Choose an MP4, MOV, M4V, WebM or MKV video.');
  const raw = req.headers?.['content-length'], length = raw == null ? null : Number(raw);
  if (length > maxBytes) throw tooLarge();
  if (length != null && (!Number.isSafeInteger(length) || length < 1)) throw httpError(400, 'Choose a non-empty video.');
  signal.throwIfAborted();
  const src = 'footage/' + randomUUID() + ext;
  const file = confined(edit.root, path.join(edit.root, src)), dir = path.dirname(file);
  confined(edit.root, file + '.flac');
  fs.mkdirSync(dir, { recursive: true });
  if (available(dir) < (length || 1)) throw noSpace();

  // The media drawer never sees a half-written video or its companion audio.
  const tmp = fs.mkdtempSync(path.join(dir, '.import-'));
  const upload = path.join(tmp, 'clip' + ext), sound = upload + '.flac';
  let audioMoved = false;
  try {
    await pipeline(bounded(req, dir, length), fs.createWriteStream(upload, { flags: 'wx' }), { signal });
    const probe = await mediaTool(process.env.FFPROBE || 'ffprobe',
      ['-v','error','-protocol_whitelist','file','-show_entries','stream=codec_type,duration:format=duration','-of','json',upload], signal, 60000);
    const { streams, format } = JSON.parse(probe.stdout);
    const video = streams.find(s => s.codec_type === 'video'), duration_s = +video?.duration || +format?.duration;
    if (!video || !Number.isFinite(duration_s) || duration_s <= 0) throw Error('Invalid video');
    const audio = streams.some(s => s.codec_type === 'audio');
    if (audio) {
      await extractClipAudio(upload,sound,dir,signal);
      fs.renameSync(sound, file + '.flac');
      audioMoved = true;
    }
    fs.renameSync(upload, file);
    // Keep the original display name for Link Media without retaining the source directory.
    try {
      const index=confined(edit.root,path.join(edit.root,'transfer-index.json'));
      const items=store.readJson(index)?.items || [], label=path.basename(name.replaceAll('\\','/'));
      const record=(suffix='')=>items.push({name:'timeline/'+src+suffix,label:label+suffix,size:fs.statSync(file+suffix).size,hash:fingerprint(file+suffix)});
      record();
      if(audio) record('.flac');
      store.writeJson(index,{items});
    } catch { /* the media remains usable by its local name */ }
    return { src, shows: path.basename(name), duration_s, audio };
  } catch (err) {
    if (audioMoved) fs.rmSync(file + '.flac', { force: true });
    if (err.status) throw err;
    if (err.code === 'ENOSPC' || err.code === 'EDQUOT') throw noSpace();
    if (signal.aborted || req.aborted) throw httpError(400, 'Import canceled.');
    if (err.killed) throw httpError(408, 'Media processing timed out. Try a shorter clip.');
    throw httpError(400, err.code === 'ENOENT' ? 'Install FFmpeg and ffprobe, then restart Launchpad.' : 'Could not read this video. Try an H.264 MP4 file.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function standaloneInfo(videoDir,id,engine){
  const chrome=engine.program;
  const edit=get(id),core=path.join(store.ROOT,'canvas-player'),driver=path.join(store.ROOT,'browser.cjs');
  const renderer=core && path.join(core,'tools','export.cjs');
  const finalMedia=path.join(store.DATA,'exports',id);
  confined(store.DATA,finalMedia);
  fs.mkdirSync(finalMedia,{recursive:true});
  // Match outputPath's filename checks, including names reserved by Windows.
  let stem = [...edit.name.replace(/[^\p{L}\p{N}_ -]/gu, '').trim()].slice(0, 90).join('').trimEnd() || 'Video';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) stem += ' video';
  while (Buffer.byteLength(stem + '.mp4') > 255) stem = [...stem].slice(0, -1).join('').trimEnd();
  const cache=path.join(store.DATA,'cache');
  const [major,minor]=process.versions.node.split('.').map(Number);
  const unavailable=major<22 || major===22 && minor<12?'Install Node.js LTS (22.12 or newer) to export.':!chrome?'Install Chrome or Edge with hardware acceleration enabled.':
    !renderer || !fs.existsSync(renderer)?'Reinstall the complete Launchpad package.':null;
  return {portable:true,videoDir,id,core,web:true,fast:false,parallel:false,layered:false,
    R:{CACHE:cache},chrome,unavailable,finalMedia,stem,slug:id,stale:[],master:null,
    out:path.join(finalMedia,stem+'.mp4'),width:edit.cfg.width,height:edit.cfg.height,fps:edit.cfg.fps,
    exporter:fileURLToPath(new URL('./mix-render.cjs',import.meta.url)),
    env:{LP_RENDER_CACHE:cache,LP_RENDER_DRIVER:renderer,LP_BROWSER_DRIVER:engine.webkit?path.join(core,'tools','webkit-driver.cjs'):fs.existsSync(driver)?driver:'puppeteer-core'}};
}

// Freeze the saved edit before the renderer starts. The editor can keep working during export.
export function prepare(v){
  const edit=get(v.id), plan=store.readJson(edit.planFile), sound=audioLive(v.id);
  if(edit.dirty) throw httpError(409,'Save before exporting.');
  if(!plan?.cuts?.length) throw httpError(400,'Import a video and save the project before exporting.');
  const app=path.join(v.videoDir,'animation');
  confined(store.DATA,path.join(app,'footage'));
  fs.mkdirSync(path.join(app,'footage'),{recursive:true});
  for(const f of ['index.html','scripts/config.cjs','scripts/serve.cjs','player'])
    fs.cpSync(path.join(v.core,f),path.join(app,f),{recursive:true});
  let end=0;
  const copyAsset = src => {
    if(!/^footage\/[\w. -]+\.(mp4|mov|m4v|webm|mkv|png|webp|jpg|jpeg|gif|avif)$/i.test(src))
      throw httpError(400,'Import this media into the project before exporting.');
    const file=confined(edit.root,path.join(edit.root,src)),target=confined(app,path.join(app,src));
    if(!fs.existsSync(file)) throw httpError(409,'A clip is offline. Use File → Link Media.');
    if(!fs.existsSync(target)){
      try{fs.linkSync(file,target);}catch{fs.copyFileSync(file,target);}
    }
  };
  for(const cut of plan.cuts){
    const footage=cut.footage || cut;
    copyAsset(footage.src);
    if(footage.src2) copyAsset(footage.src2);
    end=Math.max(end,+cut.end_s);
  }
  if(edit.gfxFile){
    const gfx=store.readJson(edit.gfxFile);
    for(const item of gfx?.entries||[]) for(const key of ['src','image','poster']) {
      if(typeof item[key]==='string' && item[key]) copyAsset(item[key]);
    }
    if(gfx) store.writeJson(path.join(app,'graphics.json'),gfx);
  }
  if(plan.cues==='cues.json') fs.copyFileSync(confined(edit.root,path.join(edit.root,'cues.json')),confined(app,path.join(app,'cues.json')));
  for(const t of sound.tracks) for(const c of t.clips) end=Math.max(end,c.start_s+c.out_s-c.in_s);
  plan.narration={file:'master.wav',duration_s:end};
  plan.scenes=[{id:'S01',start_s:0,end_s:end}];
  store.writeJson(path.join(app,'plan.json'),plan);
  store.writeJson(path.join(v.videoDir,'mix.json'),{sound,end});
  fs.writeFileSync(path.join(app,'player.config.js'),'window.CANVAS_PLAYER = '+JSON.stringify({...edit.cfg,videoRoot:v.videoDir,narration:'master.wav'})+';');
}
