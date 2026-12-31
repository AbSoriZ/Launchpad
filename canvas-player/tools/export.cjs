// export.cjs: render the whole video (or a stretch) to ONE final mp4, exact frames, GPU hardware H.264 (NVENC through Chrome WebCodecs).
//   node tools\export.cjs [--from <s>] [--to <s>] [--out <file.mp4>] [--bitrate <Mbps, default 10>] [--keep] [--no-audio-render]
// Everything comes from player.config.js (size, fps, narration, plan, project file). Nothing else to prepare: footage clips are decoded by ffmpeg into numbered JPEGs, one per OUTPUT frame
// (sample k = media time in_s + k / fps * speed, nearest source frame; cut by cut, just ahead of the render, deleted behind it) and served to the page, so footage frames are exact and need no
// <video> seeking; the page draws every frame with the SAME code as the live player (footage -> afterFootage hooks -> graphics hooks), Chrome's hardware encoder makes the H.264, ffmpeg
// copies it and the narration master (aac 192k) into the mp4. COLOUR: every frame is converted RGB -> I420 BT.709 limited range by a WebGL2 shader here, never by Chrome (Chrome converts a canvas
// frame with BT.709 on the GPU but with libyuv BT.601 as soon as the canvas is CPU-backed, e.g. after a getImageData readback in a hook: the encoder then reports smpte170m, and a stream could
// switch matrix mid-way). The frames carry colorSpace bt709 / limited and the mp4 is tagged bt709 / tv. --canvas-frames = hand the canvas to the encoder instead (diagnosis): the tags then
// follow what the encoder reports, BT.709 or BT.601 SDR, and a change of matrix mid-stream aborts.
// Launchpad provides the browser, cache folder, mixed audio and output path.
// --parts <n>: draw n stretches at the same time, each in its own process, and join their streams without encoding again. WebKit draws one frame at a time and spends most of it waiting for
// copies to and from the GPU, so one page leaves most of a Mac idle: with WebKit several parts are the default. Stretches meet on the two-second key frame grid of a whole export.
// --smart <previous mp4>: copy the frames that did not change out of it and draw the others (smart-web.cjs).  --smart-index <folder>: where the record of a finished MP4's frames is kept.
// --smart-check (with those two): only says how many frames would be drawn, and why; writes no MP4.
'use strict';
const fs = require('fs'), path = require('path'), { spawn, spawnSync } = require('child_process'), { performance } = require('perf_hooks');
const appArg = process.argv.indexOf('--app');
const APP = appArg>1 ? path.resolve(process.argv[appArg+1]) : path.resolve(__dirname,'..');
if(appArg>1) process.env.LP_AUDIO_APP=APP;
const V = path.resolve(APP, '..'), CFG = require(path.join(APP, 'scripts', 'config.cjs')).load(APP);
const PUPPETEER = process.env.LP_BROWSER_DRIVER || 'puppeteer-core', CHROME = process.env.CHROME;
const SCRATCH = path.join(process.env.LP_RENDER_CACHE || require('node:os').tmpdir(), 'canvas-player-export'), FFMPEG = process.env.FFMPEG || 'ffmpeg';
const CHECK = process.argv.includes('--smart-check');
const args = process.argv.slice(2), flag = (n) => { const i = args.indexOf(n); return i < 0 ? null : args[i + 1]; };
const die = (m) => { try { wp({ phase: 'failed', error: String(m).slice(0, 300) }); } catch (e) { /* before the progress file exists */ } console.error('export: ' + m); process.exit(1); };
const fps = CFG.fps || 30, W = CFG.width || 2520, H = CFG.height || 1080, BITRATE = Math.round((+flag('--bitrate') || 10) * 1e6);
const PLAN = path.resolve(APP, CFG.plan || 'plan.json'); let AUDIO = CFG.narration ? path.resolve(APP, CFG.narration) : null;
if (!fs.existsSync(PLAN)) die('no plan: ' + PLAN);
const plan = JSON.parse(fs.readFileSync(PLAN, 'utf8'));
const model=path.join(__dirname,'../player/timeline-model.js');
const DUR = (appArg>1 && fs.existsSync(model) && require(model).load(APP).duration_s) || +plan.narration.duration_s, TOTAL = Math.ceil(DUR * fps - 1e-6);
const FIRST = flag('--from') ? Math.round(+flag('--from') * fps) : 0, END = Math.min(TOTAL, flag('--to') ? Math.round(+flag('--to') * fps) : TOTAL), FRAMES = END - FIRST;
if (!(FRAMES > 0)) die('nothing to render (frames ' + FIRST + '-' + END + ' of ' + TOTAL + ')');
const slug = String(CFG.title || path.basename(V)).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'video';
let OUT = flag('--out') ? path.resolve(flag('--out')) : null;
if (!OUT) { const dir = path.join(V, 'exports'); fs.mkdirSync(dir, { recursive: true }); let n = 1; while (fs.existsSync(path.join(dir, slug + '_final_v' + String(n).padStart(3, '0') + '.mp4'))) n++; OUT = path.join(dir, slug + '_final_v' + String(n).padStart(3, '0') + '.mp4'); }
else if (!CHECK && fs.existsSync(OUT)) die('output exists, never overwritten: ' + OUT);
if (!CHECK) fs.mkdirSync(path.dirname(OUT), { recursive: true });
const JOB = path.join(SCRATCH, slug + '-' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)), FR = path.join(JOB, 'frames'); fs.mkdirSync(FR, { recursive: true });
// The Launchpad mix is a full-length WAV, even for range exports.

if (!CHECK && (!AUDIO || !fs.existsSync(AUDIO))) die('narration wav not found: ' + AUDIO);
const logf = path.join(JOB, 'export.log'), log = (m) => { console.log(m); fs.appendFileSync(logf, new Date().toISOString() + ' ' + m + '\n'); };
// progress for Launchpad's Export card and anything else that watches: JOB/progress.json and, beside the player config, animation/.export-progress.json (the last result stays there). Not written when export-parallel runs this as one of its parts: it writes the whole export's.
const T0 = Date.now(), PART = !!process.env.CP_EXPORT_PART, STREAM = PART ? flag('--stream') : null; // --stream: a part writes its bare H.264 there; the parent adds the sound
if (PART && process.connected) { process.on('disconnect', () => { cleanup().finally(() => process.exit(1)); setTimeout(() => process.exit(1), 4000).unref(); }); process.channel.unref(); } // cancelled: no part outlives the export
const wp = (o) => { if (PART || CHECK) return; try { const s = JSON.stringify(Object.assign({ pid: process.pid, started_at: new Date(T0).toISOString(), total: FRAMES, video_s: FRAMES / fps, fps_video: fps, out: OUT, job: JOB, updated_at: new Date().toISOString() }, o)); fs.writeFileSync(path.join(APP, '.export-progress.json'), s); if (fs.existsSync(JOB)) fs.writeFileSync(path.join(JOB, 'progress.json'), s); } /* the video's file first: the job folder is gone after a good join */ catch (e) { /* progress is a courtesy */ } };
let lastWp = 0; wp({ phase: 'starting', done: 0 });

// ---- footage clips in range: ffmpeg extraction, one clip at a time, ahead of the render. The clip list (main clips + split-screen second clips) comes from the page (CP.footage.clipList()),
//      so the export and the live player read the cut fields with the same code ----
let cuts = []; // clips: {id, src, in_s, speed, start_s, end_s}
const extraction = new Map(); let extractChain = Promise.resolve();
function extract(c) {
  const F = c, src = path.resolve(APP, F.src), sp = F.speed, dir = path.join(FR, c.id); fs.mkdirSync(dir, { recursive: true });
  if (/^https?:/i.test(F.src) || !fs.existsSync(src)) die('footage source not found: ' + F.src + ' (clip ' + c.id + ')');
  const k0 = Math.max(0, Math.round((FIRST / fps - c.start_s) * fps)), k1 = Math.round((Math.min(END / fps, c.end_s) - c.start_s) * fps), n = sp === 0 ? 1 : Math.max(1, k1 - k0 + 1);
  const media0 = (+F.in_s || 0) + (sp === 0 ? 0 : (k0 / fps) * sp);
  // a short pre-roll (delta media seconds before the first sample) keeps the source frame AT or just before in_s as the first picture (an accurate -ss would drop it)
  const delta = Math.min(media0, 0.25), vf = 'setpts=(PTS-' + delta + '/TB)/' + (sp === 0 ? 1 : sp) + ',fps=' + fps + ':start_time=0:round=near';
  const a = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(media0 - delta), '-i', src, '-an', '-sn', '-vf', vf, '-frames:v', String(n), '-q:v', '2', '-start_number', String(sp === 0 ? 1 : k0 + 1), path.join(dir, '%06d.jpg')];
  return new Promise((resolve, reject) => {
    const t0 = performance.now(), p = spawn(FFMPEG, a, { stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''; p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject); p.on('close', (code) => {
      if (code) return reject(new Error('ffmpeg decode of ' + c.id + ' failed: ' + err.slice(-400)));
      const files = fs.readdirSync(dir).filter((f) => /\.jpg$/.test(f)).length; if (!files) return reject(new Error('ffmpeg produced no frames for ' + c.id + ' (in_s ' + F.in_s + ' beyond the clip?)'));
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ first: sp === 0 ? 0 : k0, count: files }));
      log('decoded ' + c.id + ': ' + files + ' frames in ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s'); resolve();
    });
  });
}
const startExtract = (c) => { if (!extraction.has(c.id)) extraction.set(c.id, (extractChain = extractChain.then(() => extract(c)))); return extraction.get(c.id); };
async function ensureCut(id) { // called by the page when a footage cut first needs frames: decode it (if not yet), start the next two, free the finished ones
  const i = cuts.findIndex((c) => c.id === id); if (i < 0) throw new Error('unknown footage cut ' + id);
  const p = startExtract(cuts[i]); for (const c of cuts.slice(i + 1, i + 3)) startExtract(c);
  for (const c of cuts.slice(0, Math.max(0, i - 1))) { if (c.end_s > cuts[i].start_s) continue; const d = path.join(FR, c.id); if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true }); }
  await p;
}

// ---- main ----
let browser, server, mux;
const GOP = fps * 2, os = require('node:os');
function partCount() {
  if (PART || args.includes('--canvas-frames')) return 1;
  return Math.max(1, Math.min(workers(), Math.floor(FRAMES / (GOP * 5)))); // a part is worth its start-up time from about ten seconds
}
function workers() { return Math.max(1, Math.min(8, Math.round(+(flag('--parts') || process.env.LP_EXPORT_PARTS || 0) || (/webkit-driver/.test(PUPPETEER) ? Math.min(4, Math.floor(os.cpus().length / 3), Math.floor(os.totalmem() / 4e9)) : 1)))); }
async function renderParts(n, stretches) {
  // Two stretches per worker: a slow stretch does not leave the others waiting at the end.
  const want = Math.min(n * 2, Math.floor(FRAMES / (GOP * 5))), size = Math.ceil(FRAMES / want / GOP) * GOP, list = [];
  if (stretches) for (const s of stretches) list.push({ i: list.length, first: s.a, end: s.b, done: 0, file: s.file = path.join(JOB, 'part-' + list.length + '.h264') });
  else for (let a = FIRST; a < END; a += size) list.push({ i: list.length, first: a, end: Math.min(END, a + size), done: 0, file: path.join(JOB, 'part-' + list.length + '.h264') });
  const copied = stretches ? FRAMES - list.reduce((s, p) => s + p.end - p.first, 0) : 0, began = Date.now();
  log('drawing ' + list.length + ' stretches, ' + n + ' at a time');
  const live = new Set(); let failed = null, next = 0;
  const show = () => { const drawn = list.reduce((s, p) => s + p.done, 0), done = copied + drawn, el = (Date.now() - T0) / 1000, f = drawn / Math.max(0.01, (Date.now() - (copied ? began : T0)) / 1000);
    log('frame ' + (FIRST + done - 1) + '  ' + f.toFixed(1) + ' fps  ' + Math.round((FRAMES - done) / Math.max(0.01, f)) + ' s left');
    wp({ phase: 'render', done, fps: +f.toFixed(1), elapsed_s: Math.round(el), left_s: Math.round((FRAMES - done) / Math.max(0.01, f)), reused: copied || undefined }); };
  const one = (p) => new Promise((resolve, reject) => {
    const a = [__filename, ...(appArg > 1 ? ['--app', APP] : []), '--from', String(p.first / fps), '--to', String(p.end / fps), '--bitrate', String(BITRATE / 1e6), '--out', path.join(JOB, 'part-' + p.i + '.mp4'), '--stream', p.file, '--no-audio-render'];
    const c = spawn(process.execPath, a, { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true, env: Object.assign({}, process.env, { CP_EXPORT_PART: String(p.i + 1), LP_RENDER_CACHE: path.join(JOB, 'work-' + p.i) }) });
    let rest = '', err = ''; live.add(c);
    c.stdout.on('data', (d) => { const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) { const m = /^frame (\d+) /.exec(x); if (m) { p.done = +m[1] - p.first + 1; show(); } else fs.appendFileSync(logf, '[part ' + (p.i + 1) + '] ' + x + '\n'); } });
    c.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    c.on('error', (e) => { live.delete(c); reject(e); });
    c.on('close', (code) => { live.delete(c); if (code) return reject(new Error('part ' + (p.i + 1) + ': ' + (err.trim().split('\n').find((x) => /export/.test(x)) || err.trim() || 'ended with ' + code).slice(0, 600))); p.done = p.end - p.first; show(); resolve(); });
  });
  const worker = async () => { while (!failed && next < list.length) { try { await one(list[next++]); } catch (e) { if (!failed) { failed = e; for (const c of live) if (c.connected) c.disconnect(); } } } };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, worker));
  if (failed) throw failed;
  wp({ phase: 'join', done: FRAMES });
  return list.map((p) => p.file);
}
const cleanup = async () => { try { if (browser) await browser.close(); } catch (e) { /* ignore */ } try { if (server) server.kill(); } catch (e) { /* ignore */ } try { if (mux) mux.kill(); } catch (e) { /* ignore */ } };
// ---- Smart Re-Export ----
const SMART_DIR = flag('--smart-index'), WHOLE = !PART && FIRST === 0 && END === TOTAL && !args.includes('--canvas-frames'), smart = require('./smart-web.cjs');
const describe = () => smart.describe({ app: APP, plan: JSON.parse(fs.readFileSync(PLAN, 'utf8')), cfg: CFG, W, H, fps, bitrate: BITRATE, total: TOTAL, chrome: /webkit-driver/.test(PUPPETEER) ? 'webkit' : (() => { try { const s = fs.statSync(CHROME); return s.size + '/' + Math.round(s.mtimeMs); } catch (e) { return CHROME; } })() });
let frameInfo = null, reused = 0;
function smartPlan(file) { // the runs of an export that copies from `file`; null (with the reason in the log) when it has to be drawn whole
  try {
    if (!frameInfo) throw new Error('this video\'s frames could not be described');
    if (frameInfo.scope === 'none') throw new Error(frameInfo.why);
    const old = smart.load(SMART_DIR, file, frameInfo, fps), pk = smart.packets(file, old.length, fps), fd = fs.openSync(file, 'r');
    try {
      const runs = smart.runs(smart.match(old, frameInfo.keys, pk, (k) => !!smart.sets(smart.read(fd, pk[k]))), GOP, GOP * 15), n = runs.reduce((s, r) => s + (r.old < 0 ? 0 : r.b - r.a), 0);
      if (n < FRAMES * 0.1) throw new Error('only ' + n + ' of ' + FRAMES + ' frames are unchanged' + (frameInfo.why ? ' (' + frameInfo.why + ')' : ''));
      log('Smart Re-Export: ' + n + ' frames reused of ' + FRAMES); reused = n; return { file, pk, runs };
    } finally { fs.closeSync(fd); }
  } catch (e) { log('Smart Re-Export unavailable, drawing every frame: ' + e.message); return null; }
}
function remember() { // what this MP4's frames were made of, for the next export; not when something changed while it was drawn
  if (!frameInfo || !SMART_DIR) return;
  try { const now = describe(); if (now.stamp !== frameInfo.stamp || now.keys.some((k, i) => k !== frameInfo.keys[i])) throw new Error('something changed while it was drawn'); smart.save(SMART_DIR, OUT, now, fps); }
  catch (e) { log('no frame record for the next Smart Re-Export: ' + e.message); }
}
async function finishFile(secs, frames, encoder) {
  const pr = spawnSync(FFMPEG.replace(/ffmpeg(\.exe)?$/i, 'ffprobe'), ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_name,codec_type,width,height,r_frame_rate,nb_read_packets,duration', '-of', 'compact=p=0', OUT], { encoding: 'utf8' });
  log('done: ' + OUT + '  (' + (fs.statSync(OUT).size / 1e6).toFixed(1) + ' MB, ' + frames + ' frames in ' + secs.toFixed(1) + ' s = ' + (frames / secs).toFixed(1) + ' fps, encoder ' + encoder + ')');
  { const n = /codec_type=video.*nb_read_packets=(\d+)/.exec(pr.stdout || ''); if (n && +n[1] !== frames) throw new Error('the file has ' + n[1] + ' frames, expected ' + frames); }
  log((pr.stdout || '').trim().replace(/\n/g, '\n  '));
  remember();
  { const el = (Date.now() - T0) / 1000; wp({ phase: 'done', done: FRAMES, elapsed_s: Math.round(el), fps: +(FRAMES / el).toFixed(1), left_s: 0, reused: reused || undefined, ended_at: new Date().toISOString(), bytes: fs.statSync(OUT).size }); }
  await cleanup(); if (!args.includes('--keep')) fs.rmSync(JOB, { recursive: true, force: true });
}
// A cancel ends this process only (not on Windows, where the whole tree goes): close the page, the server and the muxer with it, or they hold the unfinished file.
if (process.platform !== 'win32') process.once('SIGTERM', () => { try { if (mux) mux.kill('SIGKILL'); } catch (e) { /* gone */ } cleanup().finally(() => process.exit(143)); setTimeout(() => process.exit(143), 4000).unref(); });
(async () => {
  log('export ' + path.basename(V) + ': frames ' + FIRST + '-' + END + ' of ' + TOTAL + ' (' + W + 'x' + H + ' @' + fps + ') -> ' + OUT);
  const YUV = !args.includes('--canvas-frames');
  // ffmpeg: the hardware H.264 stream is copied (no re-encode) with the narration master; timestamps are frame numbers. It starts with the FIRST encoded chunk, so the colour tags
  // are what the encoder reports (colorSpace of the first decoderConfig), not an assumption: an unset field is BT.709 (the HD default); full range -> -color_range pc.
  // Our own I420 frames are BT.709 limited range whatever the encoder writes into the stream about them (WebKit's marks every
  // stream full range and leaves the samples as given): the stream is made to say what the file's tags say.
  const OWN_FRAMES = 'h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1';
  const afrom = FIRST / fps; let muxDone, pipeErr, mErr = '', tagInfo = null;
  function startMux(range, tags) {
    const mArgs = ['-hide_banner', '-nostdin', '-n', '-loglevel', 'warning', '-fflags', '+genpts', '-r', String(fps), '-f', 'h264', '-i', 'pipe:0', '-ss', String(afrom), '-t', String(FRAMES / fps), '-i', AUDIO,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-bsf:v', (YUV ? OWN_FRAMES + ',' : '') + 'setts=pts=N/(' + fps + '*TB):dts=N/(' + fps + '*TB):duration=1/(' + fps + '*TB)', '-video_track_timescale', String(fps * 1000), '-c:a', 'aac', '-b:a', '192k',
      '-colorspace', tags.m, '-color_primaries', tags.p, '-color_trc', tags.tr, '-color_range', range, '-t', String(FRAMES / fps), '-movflags', '+faststart', OUT];
    mux = spawn(FFMPEG, mArgs, { stdio: ['pipe', 'ignore', 'pipe'] }); mux.stderr.on('data', (d) => { mErr += d; });
    muxDone = new Promise((res, rej) => { mux.on('error', rej); mux.on('close', (c) => (c ? rej(new Error('ffmpeg mux exited ' + c + ': ' + mErr.slice(-500))) : res())); });
    mux.stdin.on('error', (e) => { pipeErr = e; });
  }
  if (WHOLE && SMART_DIR) try { frameInfo = describe(); if (frameInfo.why) log('frame record: ' + frameInfo.why); } catch (e) { log('no frame record: ' + e.message); }
  if (CHECK) {
    let why = null; const say = console.log; console.log = (m) => { const x = /^Smart Re-Export unavailable, drawing every frame: ([\s\S]*)/.exec(m); if (x) why = x[1]; };
    const plan_ = SMART_DIR && flag('--smart') ? smartPlan(path.resolve(flag('--smart'))) : null; console.log = say;
    fs.rmSync(JOB, { recursive: true, force: true });
    say('smart-check ' + JSON.stringify({ total: FRAMES, draw: FRAMES - reused, copy: reused, why: plan_ ? null : why, stretches: plan_ ? plan_.runs.filter((r) => r.old < 0).map((r) => [+(r.a / fps).toFixed(2), +(r.b / fps).toFixed(2)]) : [[0, +(FRAMES / fps).toFixed(2)]] }));
    return;
  }
  const copy = WHOLE && SMART_DIR && flag('--smart') ? smartPlan(path.resolve(flag('--smart'))) : null;
  if (copy) {
    const t0 = performance.now(), { once } = require('node:events'), draw = copy.runs.filter((r) => r.old < 0);
    if (draw.length) await renderParts(workers(), draw);
    startMux('tv', { m: 'bt709', p: 'bt709', tr: 'bt709' });
    const put = async (b) => { if (pipeErr) throw pipeErr; if (!mux.stdin.write(b)) await Promise.race([once(mux.stdin, 'drain'), muxDone]); };
    const fd = fs.openSync(copy.file, 'r');
    try {
      for (const r of copy.runs) {
        if (r.old < 0) { for await (const b of fs.createReadStream(r.file, { highWaterMark: 1 << 20 })) await put(b); continue; }
        for (let k = r.old, end = r.old + r.b - r.a; k < end;) { const l = []; for (let n = 0; k < end && n < 1 << 20; k++) { const b = smart.annexb(smart.read(fd, copy.pk[k])); l.push(b); n += b.length; } await put(Buffer.concat(l)); }
      }
    } finally { fs.closeSync(fd); }
    mux.stdin.end(); await muxDone; mux = null;
    if (smart.sameSets(OUT, FRAMES, fps)) return finishFile((performance.now() - t0) / 1000, FRAMES, 'H.264 copied where unchanged');
    log('Smart Re-Export unavailable, drawing every frame: the encoder\'s settings differ from the previous MP4'); fs.rmSync(OUT, { force: true }); reused = 0; mErr = '';
  }
  const PARTS = partCount();
  if (PARTS > 1) {
    const t0 = performance.now(), files = await renderParts(PARTS), { once } = require('node:events');
    startMux('tv', { m: 'bt709', p: 'bt709', tr: 'bt709' });
    for (const f of files) for await (const b of fs.createReadStream(f, { highWaterMark: 1 << 20 })) { if (pipeErr) throw pipeErr; if (!mux.stdin.write(b)) await Promise.race([once(mux.stdin, 'drain'), muxDone]); }
    mux.stdin.end(); await muxDone; mux = null;
    return finishFile((performance.now() - t0) / 1000, FRAMES, 'VideoToolbox (WebKit), ' + PARTS + ' parts');
  }
  // the player's own server on a free port, plus the decoded frames at __frames/
  server = spawn(process.execPath, [path.join(APP, 'scripts', 'serve.cjs'), '--port', '0'], { env: Object.assign({}, process.env, { CP_FRAMES_DIR: FR }), stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await new Promise((res, rej) => { let b = ''; const to = setTimeout(() => rej(new Error('server did not start')), 8000); server.stdout.on('data', (d) => { b += d; const m = /(http:\/\/localhost:\d+\/\S+index\.html)/.exec(b); if (m) { clearTimeout(to); res(m[1]); } }); server.on('exit', (c) => rej(new Error('server exited ' + c))); });
  browser = await require(PUPPETEER).launch({ executablePath: CHROME, headless: /chrome-headless-shell/i.test(CHROME) ? 'shell' : true, userDataDir: path.join(JOB, 'profile'), protocolTimeout: 3600000, args: ['--enable-gpu', ...(process.platform==='win32'?['--use-gl=angle','--use-angle=d3d11']:[]), '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--autoplay-policy=no-user-gesture-required'] });
  const s0 = await browser.target().createCDPSession(), { gpu } = await s0.send('SystemInfo.getInfo'); await s0.detach();
  if (gpu.featureStatus['2d_canvas'] !== 'enabled' || gpu.featureStatus.video_encode !== 'enabled' || /swiftshader|software|basic render/i.test(gpu.auxAttributes.glRenderer)) throw new Error('hardware drawing and encoding required (GPU: ' + gpu.auxAttributes.glRenderer + '); no software fallback');
  log('GPU ' + gpu.auxAttributes.glRenderer);
  const page = await browser.newPage(), errors = [];
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push('Player resource ' + r.status() + ' (' + r.request().resourceType() + '): ' + path.basename(new URL(r.url()).pathname).slice(0, 100));
  });
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.exposeFunction('__cpEnsureCut', ensureCut);
  await page.goto(url + '?export=1', { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction('window.READY === true', { timeout: 120000 });
  const dims = await page.evaluate(() => ({ w: RFX.W, h: RFX.H, fps: SCENE.fps, dur: SCENE.duration }));
  cuts = (await page.evaluate(() => CP.footage.clipList().map((k) => ({ id: k.id, src: k.src, in_s: k.in_s, speed: k.speed, start_s: k.start_s, end_s: k.end_s })))).filter((c) => c.end_s > FIRST / fps && c.start_s < END / fps).sort((a, b) => a.start_s - b.start_s || (a.id < b.id ? -1 : 1));
  log(cuts.length + ' footage clip(s) in range');
  if (dims.w !== W || dims.h !== H || dims.fps !== fps || Math.abs(dims.dur - DUR) > 0.01) throw new Error('page and plan disagree: ' + JSON.stringify(dims) + ' vs ' + JSON.stringify({ W, H, fps, DUR }));

  // The colour space the hardware encoder reports for its output (VideoColorSpace of decoderConfig, logged once per distinct value). With our own I420 BT.709 frames (the default) the file is
  // tagged bt709 / tv whatever is reported (the YUV passes through the encoder untouched). With --canvas-frames the tags are what the encoder reports: BT.709 or BT.601 (smpte170m / bt470bg)
  // SDR, unset fields = BT.709, full range -> pc; HDR or an unknown space aborts, and so does a change of matrix mid-stream. A software encoder is refused by the platform-encoder check below.
  const judge = (c) => { c = c || {}; const nz = (v, d) => (v == null ? d : v), m = nz(c.matrix, 'bt709'), p = nz(c.primaries, 'bt709'), tr = nz(c.transfer, 'bt709');
    return { ok: ['bt709', 'smpte170m', 'bt470bg'].includes(m) && ['bt709', 'smpte170m', 'bt470bg'].includes(p) && ['bt709', 'smpte170m', 'iec61966-2-1'].includes(tr), m, p, tr, full: c.fullRange === true, text: JSON.stringify(c) }; };
  const seenCs = new Set(); let chunks = 0, bytes = 0;
  const stream = STREAM ? fs.createWriteStream(STREAM) : null; if (stream) stream.on('error', (e) => { pipeErr = e; });
  await page.exposeFunction('__cpChunk', async (b64, ts, csJson) => {
    if (ts !== Math.round(chunks * 1e6 / fps)) throw new Error('unexpected encoded frame timestamp ' + ts + ' (frame order changed)');
    if (csJson !== undefined) { // this chunk carries a decoderConfig
      const j = judge(JSON.parse(csJson)); if (!seenCs.has(j.text)) { seenCs.add(j.text); log('encoder colour space (frame ' + (FIRST + chunks) + '): ' + j.text + (YUV ? '  (our frames are I420 BT.709; the file is tagged bt709 / tv)' : j.ok ? '  accepted' : '  REFUSED')); }
      if (!YUV) {
        if (!j.ok) throw new Error('unexpected encoder colour space ' + j.text + ': not BT.709 / BT.601 SDR, refusing changed output');
        if (!mux) { tagInfo = j; startMux(j.full ? 'pc' : 'tv', j); } else if (j.m !== tagInfo.m || j.p !== tagInfo.p || j.tr !== tagInfo.tr || j.full !== tagInfo.full) throw new Error('the encoder changed its colour conversion mid-stream (' + tagInfo.text + ' -> ' + j.text + '; a CPU-backed canvas converts with BT.601): the file would be wrong; run without --canvas-frames');
      }
    }
    if (!mux && !stream) startMux('tv', { m: 'bt709', p: 'bt709', tr: 'bt709' }); // our own BT.709 limited frames (or a first chunk without a decoderConfig: the HD default)
    const buf = Buffer.from(b64, 'base64'); chunks++; bytes += buf.length; if (pipeErr) throw pipeErr;
    const to = stream || mux.stdin; if (!to.write(buf)) await new Promise((r) => to.once('drain', r));
  });
  const t0 = performance.now();
  const enc = await page.createCDPSession(), encoders = new Map(); await enc.send('Media.enable');
  enc.on('Media.playerPropertiesChanged', ({ playerId, properties }) => { const e = encoders.get(playerId) || {}; for (const { name, value } of properties) e[name] = value; encoders.set(playerId, e); });
  const hwEncoder = () => [...encoders.values()].find((e) => e.kVideoEncoderName && e.kIsPlatformVideoEncoder === 'true');
  await page.exposeFunction('__cpProgress', (n) => { const el = (performance.now() - t0) / 1000, done = n - FIRST + 1; log('frame ' + n + '  ' + (done / el).toFixed(1) + ' fps  ' + Math.round((END - n - 1) / Math.max(0.01, done / el)) + ' s left');
    { const now = Date.now(); if (now - lastWp > 2000) { lastWp = now; const f = done / el; wp({ phase: 'render', done, fps: +f.toFixed(1), elapsed_s: Math.round((now - T0) / 1000), left_s: Math.round((END - n - 1) / Math.max(0.01, f)) }); } }
    if (done > 100 && !hwEncoder()) throw new Error('no GPU video encoder after ' + done + ' frames (software fallback): ' + JSON.stringify([...encoders.values()].filter((e) => e.kVideoEncoderName))); }); // abort early on a genuine software fallback

  const result = await page.evaluate(async ({ fps, first, end, W, H, bitrate, yuv, viaBuffer }) => {
    const config = { codec: 'avc1.640032', width: W, height: H, framerate: fps, bitrate, bitrateMode: 'variable', hardwareAcceleration: 'prefer-hardware', latencyMode: 'quality', avc: { format: 'annexb' } };
    if (typeof VideoEncoder !== 'function' || !(await VideoEncoder.isConfigSupported(config)).supported) throw new Error('hardware H.264 WebCodecs configuration unavailable; no software fallback');
    await document.fonts.ready;
    const x = Object.assign(document.createElement('canvas'), { width: W, height: H }).getContext('2d');
    // RGB canvas -> I420 BT.709 limited range (WebGL2, one pass: (W/4) x (1.5 H) RGBA8 texels (alpha is data too, so the context keeps its alpha channel) = the planes Y, U, V back to back; chroma = the mean of each 2x2 block)
    const toI420 = !yuv ? null : (() => {
      if (W % 8 || H % 4) throw new Error('BT.709 conversion needs width % 8 == 0 and height % 4 == 0 (' + W + 'x' + H + ')');
      const c = Object.assign(document.createElement('canvas'), { width: W / 4, height: H * 3 / 2 });
      const gl = c.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
      if (!gl) throw new Error('WebGL2 is not available for the BT.709 conversion (use --canvas-frames to hand the canvas to the encoder)');
      const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(o)); return o; };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, '#version 300 es\nvoid main() { vec2 q = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(q * 2.0 - 1.0, 0.0, 1.0); }'));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, [
        '#version 300 es', 'precision highp float; precision highp int;', 'uniform sampler2D src; uniform ivec2 dim; out vec4 o;',
        'vec3 px(int x, int y) { return texelFetch(src, ivec2(x, y), 0).rgb; }',
        'float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }',
        'float comp(ivec2 p, int k) {',
        '  int W = dim.x, H = dim.y;',
        '  if (p.y < H) return 16.0 + 219.0 * luma(px(p.x * 4 + k, p.y));',
        '  int r = p.y - H, rows = H / 4; bool isV = r >= rows; if (isV) r -= rows;',
        '  int i = r * W + p.x * 4 + k, cw = W / 2, cx = i % cw, cy = i / cw;',
        '  vec3 a = (px(2 * cx, 2 * cy) + px(2 * cx + 1, 2 * cy) + px(2 * cx, 2 * cy + 1) + px(2 * cx + 1, 2 * cy + 1)) * 0.25; float y = luma(a);',
        '  return isV ? 128.0 + 224.0 * (a.r - y) / 1.5748 : 128.0 + 224.0 * (a.b - y) / 1.8556;',
        '}',
        'void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(comp(p, 0), comp(p, 1), comp(p, 2), comp(p, 3)) / 255.0; }'].join('\n')));
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('shader link: ' + gl.getProgramInfoLog(p));
      gl.useProgram(p); gl.uniform1i(gl.getUniformLocation(p, 'src'), 0); gl.uniform2i(gl.getUniformLocation(p, 'dim'), W, H); gl.viewport(0, 0, W / 4, H * 3 / 2);
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const out = new Uint8Array(W * H * 3 / 2);
      const draw = () => { gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, viaBuffer); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, x.canvas); gl.drawArrays(gl.TRIANGLES, 0, 3); };
      if (!viaBuffer) return { put() { draw(); gl.readPixels(0, 0, W / 4, H * 3 / 2, gl.RGBA, gl.UNSIGNED_BYTE, out); }, take: () => out, behind: 0 };
      // WebKit unpacks a compressed texture on one CPU thread when a page reads its pixels straight away: half the time of an export. Through a pixel buffer the GPU makes the copy, and
      // reading it a frame later leaves nothing to wait for. The finished frame is opaque, so its colours are the same with alpha multiplied in (no conversion on the way up).
      const ring = [0, 1].map(() => { const b = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, out.length, gl.STREAM_READ); return b; }); let puts = 0, takes = 0;
      return { behind: 1,
        put() { draw(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, ring[puts++ % 2]); gl.readPixels(0, 0, W / 4, H * 3 / 2, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.flush(); },
        take() { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, ring[takes++ % 2]); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out); if (gl.getError()) throw new Error('could not read the frame back from the GPU'); return out; } };
    })();
    let failure, outChain = Promise.resolve(), outPending = 0, outputs = 0; const waiters = new Set();
    const wake = () => { for (const r of waiters) r(); waiters.clear(); }, fail = (e) => { failure = e instanceof Error ? e : new Error(String(e)); wake(); };
    const until = async (cond) => { const dl = performance.now() + 30000; while (!cond()) { if (failure) throw failure; if (performance.now() > dl) throw new Error('encoder / output stalled'); await new Promise((r) => { const t = setTimeout(() => { waiters.delete(r); r(); }, 500); waiters.add(() => { clearTimeout(t); r(); }); }); } if (failure) throw failure; };
    const encoder = new VideoEncoder({ error: fail, output(chunk, meta) {
      const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); const ts = chunk.timestamp; outPending++; outputs++;
      outChain = outChain.then(async () => {
        const cs = meta.decoderConfig ? JSON.stringify(meta.decoderConfig.colorSpace ? (meta.decoderConfig.colorSpace.toJSON ? meta.decoderConfig.colorSpace.toJSON() : meta.decoderConfig.colorSpace) : {}) : undefined; // judged by node (judge())
        const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => rej(r.error); r.readAsDataURL(new Blob([b], { type: 'video/h264' })); });
        await window.__cpChunk(b64, ts, cs);
      }).catch(fail).finally(() => { outPending--; wake(); });
    } });
    encoder.addEventListener('dequeue', wake); encoder.configure(config);
    const encodeFrame = (i) => { // i: the frame's number in this stream
      const ts = Math.round(i * 1e6 / fps), init = { timestamp: ts, duration: Math.round((i + 1) * 1e6 / fps) - ts };
      const frame = toI420 ? new VideoFrame(toI420.take(), Object.assign({ format: 'I420', codedWidth: W, codedHeight: H, colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } }, init)) : new VideoFrame(x.canvas, init);
      try { encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 }); } finally { frame.close(); }
    };
    try {
      for (let n = first; n < end; n++) {
        if (failure) throw failure;
        await until(() => encoder.encodeQueueSize < 6 && outPending < 8);
        const t = n / fps, cut = CP.cutAt(t);
        for (const k of (CP.footage.clipsAt ? CP.footage.clipsAt(t) : cut ? CP.footage.clipsOf(cut) : [])) await CP_FRAMES.ensure(k, t);
        for (let attempt = 0; ; attempt++) { try { x.setTransform(1, 0, 0, 1, 0, 0); SCENE.prepare(t); SCENE.renderFrame(x, t); break; } catch (e) { if (attempt >= 3) throw new Error('frame ' + n + ': ' + (e.stack || e.message)); } }
        if (toI420) toI420.put();
        if (!toI420) encodeFrame(n - first); else if (n - first >= toI420.behind) encodeFrame(n - first - toI420.behind);
        if ((n - first) % 150 === 0) await window.__cpProgress(n);
      }
      if (toI420) for (let i = Math.max(0, end - first - toI420.behind); i < end - first; i++) encodeFrame(i);
      await encoder.flush(); await outChain; if (failure) throw failure;
      if (outputs !== end - first) throw new Error('encoded ' + outputs + ' frames, expected ' + (end - first));
      return { encodedFrames: outputs, config };
    } finally { if (encoder.state !== 'closed') encoder.close(); }
  }, { fps, first: FIRST, end: END, W, H, bitrate: BITRATE, yuv: YUV, viaBuffer: /webkit-driver/.test(PUPPETEER) && !args.includes('--direct-read') });
  // prefer-hardware is a hint: ask Chrome which encoder really ran
  let hw; for (let i = 0; i < 100 && !(hw = hwEncoder()); i++) await new Promise((r) => setTimeout(r, 50));
  // Chromium reports actual hardware acceleration via kIsPlatformVideoEncoder.
  // The implementation name can identify a platform API instead of a GPU vendor.
  if (!hw) throw new Error('No hardware H.264 encoder was reported by the browser.');
  if (stream) await new Promise((res, rej) => stream.end((e) => (e || pipeErr ? rej(e || pipeErr) : res()))); else { mux.stdin.end(); await muxDone; mux = null; }
  if (errors.length) throw new Error('page errors during export: ' + errors.slice(0, 3).join(' | '));
  if (stream) { await cleanup(); fs.rmSync(JOB, { recursive: true, force: true }); return; }
  await finishFile((performance.now() - t0) / 1000, result.encodedFrames, hw.kVideoEncoderName);
})().catch(async (e) => { console.error('export FAILED: ' + (e && e.stack || e)); wp({ phase: 'failed', error: String(e && e.message || e).slice(0, 300) }); await cleanup(); process.exitCode = 1; });
