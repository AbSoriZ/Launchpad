// smart-web.cjs: Smart Re-Export for export.cjs (WebKit and Chrome). Every output frame gets a key: what its picture is made of. A later export copies the H.264 of the frames whose key
// did not change out of the previous MP4 and draws only the rest. Copied frames follow the frame they followed before, or start at a key frame, so no picture refers to one that is gone.
//   key    = the clips on screen (their fields, their files' size and date, the frame within the clip, the clip's length)
//   stamp  = everything else a frame depends on: the player, this exporter, the project's own code and assets, the settings, the encoder
// PROJECT CODE (player.config.js: project, flat/, scenes2d/, sets2d/, explainer/) is asked for more, because its hooks are given the time of the whole video:
//   - every file says "launchpad:clip-time" in a comment: each frame depends only on the clips, graphics-plan entries and chapter cards on screen and the time since they started.
//     Frames are reused also after they moved.
//   - "launchpad:entry-files project/<folder>/<file>.json <key>" beside it: <key> in that JSON holds one item per graphics-plan entry, chapter card or clip, by id, and only that one draws
//     the item and the files of the folder it names. A changed picture is then drawn again where its graphic is, and nowhere else.
//   - otherwise, code that cannot be seen to look past (t, cut, X) keeps its frames only where they were; code that reads the plan, other clips, a clock or random numbers reuses nothing.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { createHash } = require('crypto'), { spawnSync } = require('child_process');
const VERSION = 2, ENGINE = 'web', MARK = /launchpad:clip-time\b/, FILES = /launchpad:entry-files\s+(project\/[^\s*]+\/[^\s*]+\.json)\s+([\w-]+)/g;
const LOOKS = /\bCP\s*\.\s*(?:plan|cuts|overlays|cutAt|footage|frameNo|lastKind|preview|playing|stage|_x)\b|\boverlays\b(?!At)|\.\s*(?:clipList|clipsAt|clipsOf|start_s|end_s)\b|Math\s*\.\s*random|\bDate\b|\bperformance\b|\bcrypto\b|\bfetch\b|loadJSON|XMLHttpRequest|\bSCENE\b|\bRFX|\bKIT|localStorage|\bCP\s*\[|\.\.\//;
const sha = (x) => createHash('sha256').update(typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x)).digest('hex');
const stat = (f) => { try { return fs.statSync(f); } catch (e) { return null; } };
const identity = (f) => { const s = stat(f); return s ? s.size + '/' + Math.round(s.mtimeMs) : null; };
const digest = (file) => { const h = createHash('sha256'), fd = fs.openSync(file, 'r'), b = Buffer.allocUnsafe(8 << 20); try { for (let n; (n = fs.readSync(fd, b, 0, b.length, null));) h.update(b.subarray(0, n)); return h.digest('hex'); } finally { fs.closeSync(fd); } };
const SKIP = /^[.$]|^node_modules$/;
function walk(dir, rel = '', out = []) { // links are followed: the render folder is made of them
  let names = []; try { names = fs.readdirSync(dir).filter((n) => !SKIP.test(n)).sort(); } catch (e) { return out; }
  for (const n of names) { const f = path.join(dir, n), r = rel ? rel + '/' + n : n, s = stat(f); if (!s) continue; if (s.isDirectory()) walk(f, r, out); else out.push([r, f, s]); }
  return out;
}
const fileKey = (f, s) => (s.size > 64e6 ? identity(f) : sha(fs.readFileSync(f)));

/** The project's own code: how far its pictures may be reused ('clip' also moved, 'place' where they were, 'none'), its files' digest. */
function project(app, cfg) {
  const code = [], files = [], seen = new Set();
  for (const p of [].concat(cfg.project || [])) { const f = path.resolve(app, p); code.push(f); if (!stat(f)) return { scope: 'none', why: 'missing ' + p, hash: '' }; }
  for (const d of ['project', 'flat', 'scenes2d', 'sets2d', 'explainer']) for (const [r, f, s] of walk(path.join(app, d))) {
    files.push([d + '/' + r, fileKey(f, s)]); seen.add(f);
    if (d !== 'project' && /\.js$/i.test(r) && !/(^|\/)_/.test(r)) code.push(f);
  }
  for (const f of code) if (!seen.has(f)) files.push([path.basename(f), fileKey(f, stat(f))]);
  let scope = 'clip', why = null;
  for (const f of new Set(code)) {
    const text = fs.readFileSync(f, 'utf8'); if (MARK.test(text)) continue;
    const m = LOOKS.exec(text);
    if (m) { scope = 'none'; why = path.basename(f) + ' uses ' + m[0].replace(/\s+/g, '') + ' and does not say launchpad:clip-time'; break; }
    scope = 'place'; why = path.basename(f) + ' does not say launchpad:clip-time';
  }
  const items = scope === 'clip' ? entryFiles(app, [...new Set(code)].map((f) => fs.readFileSync(f, 'utf8')).join('\n')) : { own: new Map(), skip: new Set(), rest: [] };
  const kept = files.filter(([r]) => !items.skip.has(r));
  return { scope, why, hash: sha([kept, items.rest]), files: [...kept, ...items.rest.map(([r, x]) => [r, sha(x)])], items: items.own };
}

/** The items that code declares with launchpad:entry-files: {own: id -> digest, skip: files that count only there, rest: what else those JSON files say}. A file the code also names itself counts everywhere. */
function entryFiles(app, text) {
  const own = new Map(), skip = new Set(), rest = [], done = new Set();
  for (const [, file, key] of text.matchAll(FILES)) {
    const f = path.resolve(app, file), dir = path.dirname(f), rel = (x) => path.relative(app, x).split(path.sep).join('/');
    if (done.has(f) || !rel(dir).startsWith('project/')) continue;
    let json, table; try { json = JSON.parse(fs.readFileSync(f, 'utf8')); table = json[key]; } catch (e) { continue; }   // cannot be read: its files count everywhere
    if (!table || typeof table !== 'object' || Array.isArray(table)) continue;
    done.add(f);
    const names = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(names) : []);
    for (const [id, v] of Object.entries(table)) {
      const used = names(v).map((n) => { const p = path.resolve(dir, n), s = p.startsWith(dir + path.sep) && !n.includes('\0') ? stat(p) : null; return [n, s && s.isFile() ? fileKey(p, s) : null]; });
      own.set(id, sha([own.get(id) || null, v, used]));
    }
    const { [key]: _t, ...other } = json; rest.push([rel(f), other]); skip.add(rel(f));
    for (const [, p] of walk(dir)) if (p !== f && !text.includes(path.basename(p))) skip.add(rel(p));
  }
  return { own, skip, rest };
}

// GRAPHICS THAT ARE NOT CLIPS: the entries of the graphics plan and the chapter cards. A frame's key has the ones on screen: what they say, how far into them it is, their length, where
// their neighbours are (a pair of graphics may be drawn together) and a card's place among the cards (its number). NEAR: how far before and after its own time a graphic may draw.
const NEAR = 2;
function graphics(app, cfg, plan, fps, items) {
  let file = cfg.graphicsPlan ? path.resolve(app, cfg.graphicsPlan) : null, list = [];
  if (!file) { const d = path.join(app, '..', 'storyboard', 'edit'); try { const n = fs.readdirSync(d).filter((x) => !SKIP.test(x) && /motion-graphics-plan.*\.json$/i.test(x)).sort().pop(); if (n) file = path.join(d, n); } catch (e) { /* none */ } }
  let other = null; // whatever else the file says, and one that cannot be read
  if (file && stat(file)) try { const { entries, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8')); list = Array.isArray(entries) ? entries : []; other = rest; } catch (e) { other = fileKey(file, stat(file)); }
  const cards = (plan.chapter_cards || []).slice().sort((a, b) => a.start_s - b.start_s), ok = (e) => e && Number.isFinite(+e.start_s) && Number.isFinite(+e.end_s);
  const all = [...list.map((e, i) => ({ e, order: i })), ...cards.map((e, i) => ({ e, order: i, card: true }))].filter((x) => ok(x.e)).map(({ e, order, card }) => {
    const { start_s, end_s, ...rest } = e, a = +start_s, b = +end_s + (+e.hold_after_s || 0);
    return { a, b, from: a - NEAR, to: b + NEAR, own: sha([rest, items.get(String(e.id)) || null, Math.round((+end_s - a) * fps * 1e3), card ? [order, Math.round((Math.round(a * 1e3) / 1e3 - a) * 1e6)] : null]) };   // cards are placed to the millisecond
  });
  const unplaced = [...list, ...cards].filter((e) => !ok(e));
  for (const g of all) g.key = sha([g.own, all.filter((o) => o !== g && o.a <= g.to && o.b >= g.from).map((o) => [o.own, Math.round((o.a - g.a) * fps * 1e3)])]);
  all.sort((p, q) => p.from - q.from);
  const cues = [cfg.cues ? path.resolve(app, cfg.cues) : null, ...walk(path.join(app, '..', 'storyboard', 'cues')).map((x) => x[1])].filter((f) => f && /\.json$/i.test(f) && stat(f)).map((f) => fileKey(f, stat(f)));
  return { stamp: [other, unplaced, cues], at: (t) => all.filter((g) => g.from <= t + 1e-6 && t + 1e-6 < g.to).map((g) => g.key + ':' + Math.round((t - g.a) * fps * 1e3)) };
}

/** {version, engine, bitrate (Mbps, as the export dialog has it), stamp, scope, why, keys[]} of the whole video; the argument is in bits per second. */
function describe({ app, plan, cfg, W, H, fps, bitrate, total, chrome }) {
  const own = project(app, cfg), player = path.join(app, 'player');
  const { videoRoot, port, narration, audio, plan: planName, storyboard, stems, channelLibrary, graphicsPlan, footage, ...look } = cfg;   // where things are, and the sound
  const { cuts: _c, scenes, narration: _n, holes, title, chapter_cards: _k, ...planLook } = plan, gfx = graphics(app, cfg, plan, fps, own.items);
  const { roots, catalog, pool, preloadSeconds, preroll, ...footageLook } = footage || {};
  const ffv = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-version'], { encoding: 'utf8' }).stdout || '';
  const stamp = sha([VERSION, W, H, fps, bitrate, os.platform(), os.arch(), os.release(), chrome || null, ffv.split('\n')[0], own.hash, look, footageLook, planLook, gfx.stamp,
    walk(player).filter(([r]) => /\.js$/.test(r)).map(([r, f, s]) => [r, fileKey(f, s)]), ...[path.join(app, 'index.html'), path.join(__dirname, 'export.cjs'), __filename].map((f) => sha(fs.readFileSync(f)))]);
  const cuts = (plan.cuts || []).slice().sort((a, b) => a.start_s - b.start_s), base = cuts.filter((c) => !(c.track > 1)), over = cuts.filter((c) => c.track > 1).sort((a, b) => a.track - b.track || a.start_s - b.start_s);
  const sources = new Map(), source = (p) => { if (!p) return null; if (!sources.has(p)) { const f = path.resolve(app, p); sources.set(p, identity(f)); } return sources.get(p); };
  const made = new Map(); // a clip's own part of the key
  const own1 = (c) => { let v = made.get(c); if (v === undefined) {
    const { id, scene_id, start_s, end_s, src, footage: F, ...rest } = c, G = F ? Object.assign({}, F) : null, S = [source(src || (F && F.src)), source(c.src2 || (F && F.src2))];
    delete rest.src2; if (G) { delete G.src; delete G.src2; }
    const offline = (src || (F && F.src)) && !S[0];
    made.set(c, v = offline ? null : sha([rest, own.items.get(String(id)) || null, G, S, Math.round((end_s - start_s) * fps * 1e3)]));
  } return v; };
  const part = (c, t) => { const v = own1(c), k = (t - c.start_s) * fps; return v && v + ':' + Math.round(k) + ':' + Math.round(k * 1e3); };
  const T = require(path.join(player, 'transitions.js')), wins = T.windows(cuts, fps), scenesKey = sha(scenes || []);
  const keys = new Array(total); let at = 0;
  for (let n = 0; n < total; n++) {
    const t = n / fps; let b = null;
    while (at < base.length - 1 && base[at + 1].start_s <= t) at++;
    if (base.length && base[at].start_s <= t && t < base[at].end_s) b = base[at];
    if (own.scope === 'none') { keys[n] = null; continue; }
    const list = over.filter((c) => c.start_s <= t && t < c.end_s), w = T.at(wins, n);
    const bits = [own.scope === 'place' ? n : '', b ? part(b, t) : 'hole', ...list.map((c) => part(c, t)), 'graphics', ...gfx.at(t)];
    if (b && !(b.mode === 'footage' || (!b.mode && (b.src || (b.footage && b.footage.src))))) bits.push(b.id, b.scene_id || '', scenesKey, n);   // a drawn scene: only where it was
    if (w) bits.push('trans', w.fx, n - w.n0, w.n1 - w.n0, w.a ? part(w.a, t) : 'black', w.b ? part(w.b, t) : 'black');
    keys[n] = bits.includes(null) ? null : sha(bits).slice(0, 20);
  }
  return { version: VERSION, engine: ENGINE, bitrate: bitrate / 1e6, stamp, scope: own.scope, why: own.why, files: own.files || [], keys };
}

/** Names the project files that are not the same in two records; '' when it was something else, or the older record does not have them. */
function changed(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return '';
  const A = new Map(a), B = new Map(b), l = [...new Set([...A.keys(), ...B.keys()])].filter((k) => A.get(k) !== B.get(k)).sort();
  return l.slice(0, 5).join(', ') + (l.length > 5 ? ' and ' + (l.length - 5) + ' more' : '');
}
const integrity = (s) => sha([s.version, s.engine, s.bitrate, s.stamp, s.keys, s.digest]);
const indexFile = (dir, file) => { const s = fs.statSync(file); return path.join(dir, s.size + '_' + Math.round(s.mtimeMs) + '.json'); };
/** Remembers what the frames of a finished MP4 were made of (Launchpad's cache; the newest 60 are kept). */
function save(dir, file, info, fps) {
  fs.mkdirSync(dir, { recursive: true });
  const smart = Object.assign({}, info, { digest: digest(file) }); smart.integrity = integrity(smart);
  const out = indexFile(dir, file), tmp = out + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify({ smart, file: path.basename(file), fps, frames: smart.keys.length })); fs.renameSync(tmp, out);
  const all = fs.readdirSync(dir).filter((n) => /^\d+_\d+\.json$/.test(n)).map((n) => path.join(dir, n)).map((f) => [f, stat(f)]).filter((x) => x[1]).sort((a, b) => b[1].mtimeMs - a[1].mtimeMs);
  for (const [f] of all.slice(60)) fs.rmSync(f, { force: true });
  return out;
}
function load(dir, file, now, fps) {
  const map = JSON.parse(fs.readFileSync(indexFile(dir, file), 'utf8')), s = map.smart;
  if (!s || s.version !== VERSION || s.engine !== ENGINE || !Array.isArray(s.keys) || map.fps !== fps) throw new Error('the previous MP4 has no usable frame record');
  if (s.stamp !== now.stamp) { const was = changed(s.files, now.files); throw new Error((was ? 'these files of the project\'s graphics changed: ' + was : 'the player, the project\'s graphics code or the export settings changed') + ' since the previous MP4'); }
  if (integrity(s) !== s.integrity || digest(file) !== s.digest) throw new Error('the previous MP4 is not the file that was exported');
  return s.keys;
}

/** The video packets of an MP4: [{pos, size, key}] in order. Refuses reordered or irregular streams. */
function packets(file, frames, fps) {
  const probe = (process.env.FFMPEG || 'ffmpeg').replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
  const r = spawnSync(probe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,has_b_frames,time_base:packet=pts,dts,pos,size,flags', '-of', 'json=c=1', file], { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (r.status) throw new Error('the previous MP4 could not be read');
  const j = JSON.parse(r.stdout), s = j.streams[0], [a, b] = s.time_base.split('/').map(Number), step = b / a / fps;
  if (s.codec_name !== 'h264' || s.has_b_frames || j.packets.length !== frames) throw new Error('the previous MP4 has another codec, frame order or length');
  return j.packets.map((p, i) => { if (+p.pts !== i * step || +p.dts !== i * step || !(+p.pos > 0)) throw new Error('the previous MP4 has irregular timing'); return { pos: +p.pos, size: +p.size, key: /K/.test(p.flags) }; });
}
const nals = (b) => { const out = []; for (let o = 0; o < b.length;) { if (o + 4 > b.length) throw new Error('unreadable H.264 packet'); const n = b.readUInt32BE(o); if (!n || o + 4 + n > b.length) throw new Error('unreadable H.264 packet'); out.push(b.subarray(o + 4, o + 4 + n)); o += 4 + n; } return out; };
const START = Buffer.from([0, 0, 0, 1]);
const annexb = (b) => Buffer.concat(nals(b).flatMap((n) => [START, n]));
const read = (fd, p) => { const b = Buffer.allocUnsafe(p.size); if (fs.readSync(fd, b, 0, p.size, p.pos) !== p.size) throw new Error('unreadable H.264 packet'); return b; };
/** The parameter sets in a key frame's packet, or null when it is not a picture everything can start from. */
function sets(b) { const l = nals(b), t = l.map((n) => n[0] & 31); return t.includes(5) && t.includes(7) && t.includes(8) ? sha(Buffer.concat(l.filter((n) => [7, 8].includes(n[0] & 31)))) : null; }

/** For every new frame, the old frame to copy, or -1. */
function match(old, now, pk, startable) {
  const starts = new Map(), out = new Int32Array(now.length).fill(-1), ok = new Map();
  pk.forEach((p, k) => { if (p.key && old[k] && !starts.has(old[k])) starts.set(old[k], k); });
  for (let i = 0; i < now.length; i++) {
    const key = now[i]; if (!key) continue;
    if (i && out[i - 1] >= 0 && old[out[i - 1] + 1] === key) { out[i] = out[i - 1] + 1; continue; }
    const k = starts.get(key); if (k === undefined) continue;
    if (!ok.has(k)) ok.set(k, startable(k)); if (ok.get(k)) out[i] = k;
  }
  return out;
}
/** Runs of copied and drawn frames. A short copy between two drawn runs is drawn too: a page of its own costs more than it saves. Long drawn runs are cut on their two-second grid. */
function runs(ix, gop, most, short = gop) {
  const list = []; for (let a = 0; a < ix.length;) { let b = a + 1; while (b < ix.length && (ix[a] < 0 ? ix[b] < 0 : ix[b] === ix[a] + b - a)) b++; list.push({ a, b, old: ix[a] }); a = b; }
  const out = [];
  list.forEach((r, i) => {
    const draw = r.old < 0 || (r.b - r.a < short && i > 0 && i < list.length - 1 && list[i - 1].old < 0 && list[i + 1].old < 0), last = out[out.length - 1];
    if (draw && last && last.old < 0) last.b = r.b; else out.push({ a: r.a, b: r.b, old: draw ? -1 : r.old });
  });
  return out.flatMap((r) => { if (r.old >= 0 || r.b - r.a <= most) return [r]; const n = Math.ceil((r.b - r.a) / most), size = Math.ceil((r.b - r.a) / n / gop) * gop, l = []; for (let a = r.a; a < r.b; a += size) l.push({ a, b: Math.min(r.b, a + size), old: -1 }); return l; });
}
/** Every key frame of a finished file has to carry the same parameter sets: many players read them only once. */
function sameSets(file, frames, fps) {
  const pk = packets(file, frames, fps), fd = fs.openSync(file, 'r'); try { let one = null; for (const p of pk) if (p.key) { const s = sets(read(fd, p)); if (!s || (one && s !== one)) return false; one = s; } return true; } finally { fs.closeSync(fd); }
}
module.exports = { describe, save, load, packets, match, runs, sets, read, annexb, sameSets, indexFile, project, digest };
