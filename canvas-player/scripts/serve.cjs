// serve.cjs: static server for the canvas player.   node scripts\serve.cjs [--port <n>]
// Serves the video folder (player.config.js: videoRoot) as the site root on 127.0.0.1, so the page is http://localhost:<port>/animation/index.html.
// Audio and video (mp4, webm, wav, ...) answer byte ranges (206 + Content-Range, 416 when unsatisfiable): Chrome cannot seek an MP4 without them, and the narration master streams and seeks. /channel-library/ serves config.channelLibrary (optional).
// /animation/__manifest.json lists the files of sets2d/, scenes2d/, flat/, explainer/ (the player loads them by itself; names starting with "_" are templates).
// Never kills or replaces another server: a port in use ends this one with a message.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const APP = path.resolve(__dirname, '..'), CFG = require('./config.cjs').load(APP);
const ROOT = path.resolve(CFG.videoRoot && fs.existsSync(CFG.videoRoot) ? CFG.videoRoot : path.resolve(APP, '..'));
const LIB = CFG.channelLibrary && fs.existsSync(CFG.channelLibrary) ? path.resolve(CFG.channelLibrary) : null;
const pi = process.argv.indexOf('--port'), PORT = +(pi > 0 ? process.argv[pi + 1] : process.env.PORT || CFG.port), FRAMES = process.env.CP_FRAMES_DIR ? path.resolve(process.env.CP_FRAMES_DIR) : null; // FRAMES: toolsexport.cjs serves its decoded footage frames at __frames/
const FOOT = ((CFG.footage && CFG.footage.roots) || []).map((r) => path.resolve(r)); // folders outside the video whose files a cut may name by absolute path (src: 'E:/...'), served at __abs/<path>
const REL = path.relative(ROOT, APP).split(path.sep).join('/'), BASE = '/' + REL + '/';
if (!(PORT >= 0)) { console.error('no port: set port in player.config.js or pass --port <n>'); process.exit(1); }
if (CFG.videoRoot && !fs.existsSync(CFG.videoRoot)) console.warn('videoRoot "' + CFG.videoRoot + '" does not exist; serving ' + ROOT + ' instead (fix player.config.js)');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.ogv': 'video/ogg',
  '.aac': 'audio/aac', '.opus': 'audio/ogg', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.map': 'application/json' };

// ---- manifest: what the player loads by itself, in load order ----
const CUT_FILE = /^S\d\d-s\d{3}-c\d\d\.js$/i, SCENE_FILE = /^S\d\d\.js$/i;
function listJs(dir, helperFirst) {
  let names = []; try { names = fs.readdirSync(path.join(APP, dir)).filter((f) => /\.js$/i.test(f) && !f.startsWith('_') && fs.statSync(path.join(APP, dir, f)).isFile()); } catch (e) { return []; }
  const first = (CFG.loadFirst || []).filter((p) => p.split('/')[0] === dir).map((p) => p.split('/').slice(1).join('/')), rank = (f) => (first.includes(f) ? 0 : helperFirst(f) ? 1 : 2);
  return names.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? first.indexOf(a) - first.indexOf(b) : a.localeCompare(b, 'en', { numeric: true })));
}
const manifest = () => ({
  sets2d: listJs('sets2d', () => false),
  scenes2d: listJs('scenes2d', (f) => !SCENE_FILE.test(f)),       // shared helper files (not SNN.js) first, then SNN.js in order
  flat: listJs('flat', (f) => !CUT_FILE.test(f)),                  // helpers first, then the SNN-sNNN-cNN.js cut files
  explainer: listJs('explainer', () => false).filter((f) => SCENE_FILE.test(f)).map((f) => f.replace(/\.js$/i, '')), // painter files: scene ids
});

function send(req, res, file) {
  const st = fs.statSync(file), type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', h = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  let start = 0, end = st.size - 1, code = 200;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') { start = Math.max(0, st.size - +m[2]); } else { start = +m[1]; if (m[2] !== '') end = Math.min(end, +m[2]); }
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); return res.end(); }
      code = 206; h['Content-Range'] = 'bytes ' + start + '-' + end + '/' + st.size;
    }
  }
  h['Content-Length'] = st.size === 0 ? 0 : end - start + 1;
  res.writeHead(code, h);
  if (req.method === 'HEAD' || st.size === 0) return res.end();
  const rs = fs.createReadStream(file, { start, end });
  rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy()); rs.pipe(res);
}

function resolve(p) { // URL path -> file inside the allowed roots, or null
  let base = ROOT, rel = p;
  if (LIB && p.startsWith('/channel-library/')) { base = LIB; rel = p.slice('/channel-library'.length); }
  const t = path.resolve(base, '.' + rel);
  if (t !== base && !t.startsWith(base + path.sep)) return null;
  return t;
}

const server = http.createServer((req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { res.writeHead(400); return res.end('bad url'); }
    if (p === '/' || p === '') { res.writeHead(302, { Location: BASE + 'index.html' }); return res.end(); }
    if (p === BASE + '__manifest.json') { const b = Buffer.from(JSON.stringify(manifest())); res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store', 'Content-Length': b.length }); return res.end(req.method === 'HEAD' ? undefined : b); }
    if (FRAMES && p.startsWith(BASE + '__frames/')) { const t2 = path.resolve(FRAMES, p.slice((BASE + '__frames/').length)); if (t2.startsWith(FRAMES + path.sep) && fs.existsSync(t2) && fs.statSync(t2).isFile()) return send(req, res, t2); res.writeHead(404); return res.end('no frame'); }
    if (p.startsWith(BASE + '__abs/')) { const f = path.resolve(p.slice((BASE + '__abs/').length)); if (FOOT.some((r) => f.startsWith(r + path.sep)) && fs.existsSync(f) && fs.statSync(f).isFile()) return send(req, res, f); res.writeHead(404); return res.end('not in footage.roots: ' + f); }
    let t = resolve(p);
    if (!t) { res.writeHead(403); return res.end('forbidden'); }

    if (fs.existsSync(t) && fs.statSync(t).isDirectory()) t = path.join(t, 'index.html');
    if (!fs.existsSync(t) || !fs.statSync(t).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found: ' + p); }
    send(req, res, t);
  } catch (e) { if (!res.headersSent) res.writeHead(500); res.end('error'); }
});
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? 'port ' + PORT + ' is already in use (another server is running there; this one was not started and the other is left alone): pass --port <n> or change port in player.config.js' : 'server error: ' + e.message); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => console.log('canvas player: http://localhost:' + server.address().port + BASE + 'index.html   (root ' + ROOT + ')')); // --port 0 = any free port
