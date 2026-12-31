// Smart Re-Export of the WebCodecs exporter (canvas-player/tools/smart-web.cjs): what may be reused, what may not, and that copied H.264 decodes to the same pictures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), smart = createRequire(import.meta.url)('../canvas-player/tools/smart-web.cjs');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'lp-smart-'))), FF = process.env.FFMPEG || 'ffmpeg';
const ff = (args, input) => { const r = spawnSync(FF, ['-v', 'error', '-nostdin', '-y', ...args].filter((a) => !(input && a === '-nostdin')), { input, maxBuffer: 1 << 28, windowsHide: true }); assert.equal(r.status, 0, String(r.stderr)); return r.stdout; };
try {
  const app = path.join(tmp, 'animation'), put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  fs.cpSync(path.join(ROOT, 'canvas-player', 'player'), path.join(app, 'player'), { recursive: true }); fs.copyFileSync(path.join(ROOT, 'canvas-player', 'index.html'), path.join(app, 'index.html'));
  for (const n of ['a', 'b', 'c']) put(path.join(app, n + '.mp4'), n.repeat(9));
  const kit = path.join(app, 'project', 'kit.js'), MARKED = '/* launchpad:clip-time */ CP.afterFootage((c, t) => { for (const o of CP.overlaysAt(t)) draw(c, t - o.start_s, o.kit); });';
  put(kit, MARKED);
  const cut = (id, src, a, b, more) => ({ id, mode: 'footage', src: src + '.mp4', start_s: a / 30, end_s: b / 30, in_s: 1, ...more });
  const plan = { narration: { duration_s: 8 }, scenes: [], cuts: [cut('E1', 'a', 0, 60), cut('E2', 'b', 60, 150), cut('E3', 'c', 150, 240), { id: 'G1', track: 2, mode: 'title', src: 'project/kit.js', start_s: 3, end_s: 4, kit: { s: 'Hello' } }] };
  const cfg = { width: 1920, height: 1080, fps: 30, project: ['project/kit.js'], videoRoot: tmp };
  const D = (p = plan, over = {}) => smart.describe({ app, plan: p, cfg, W: 1920, H: 1080, fps: 30, bitrate: 1e7, total: Math.round(p.narration.duration_s * 30), chrome: 'x', ...over });
  const copy = (f) => { const p = structuredClone(plan); f(p); return p; }, same = (a, b) => a.keys.map((k, i) => (k === b.keys[i] ? i : -1)).filter((i) => i >= 0);
  const old = D();
  assert.equal(old.scope, 'clip'); assert.equal(old.bitrate, 10, 'Mbps: Launchpad compares it with the export dialog'); assert.deepEqual(D().keys, old.keys); assert.equal(D(plan, { cfg: { ...cfg, videoRoot: '/elsewhere', port: 9 } }).stamp, old.stamp);
  assert.notEqual(D(plan, { bitrate: 8e6 }).stamp, old.stamp);

  let now = D(copy((p) => { p.cuts[1].in_s = 2; })); assert.deepEqual([same(old, now).length, now.keys[59] === old.keys[59], now.keys[60] === old.keys[60]], [150, true, false], 'only the changed clip is drawn');
  now = D(copy((p) => { p.cuts[3].kit.s = 'Bye'; })); assert.equal(same(old, now).length, 210, 'a graphic and the picture under it');
  now = D(copy((p) => { p.cuts[2].trans_in = { fx: 'dissolve', dur_s: 1 }; })); assert.equal(now.keys[134], old.keys[134]); assert.notEqual(now.keys[136], old.keys[136], 'a transition reaches into the clip before it');
  now = D(copy((p) => { p.cuts.splice(2, 1); })); assert.equal(same(old, now).length, 150); assert.ok(now.keys[200], 'a gap is black');
  const shift = copy((p) => { for (const c of p.cuts) if (c.start_s >= 2) { c.start_s += 0.5; c.end_s += 0.5; } p.cuts.push(cut('N', 'a', 60, 75, { in_s: 9 })); p.narration.duration_s += 0.5; });
  assert.deepEqual(D(shift).keys.slice(75), old.keys.slice(60), 'moved clips keep their frames');
  put(path.join(app, 'c.mp4'), 'another take'); now = D(); assert.deepEqual([same(old, now).length, now.stamp === old.stamp], [150, true], 'a replaced file is drawn again'); put(path.join(app, 'c.mp4'), 'ccccccccc');
  put(path.join(app, 'project', 'photo.jpg'), 'x'); assert.notEqual(D().stamp, old.stamp, 'a project asset'); fs.rmSync(path.join(app, 'project', 'photo.jpg'));
  put(kit, 'CP.afterFootage((c, t, cut, X) => c.fillText(X.frame, 9, 9));'); now = D(); assert.equal(now.scope, 'place'); assert.ok(D(shift).keys.slice(75).every((k, i) => k !== now.keys[60 + i]), 'undeclared code may count the video\'s own time');
  for (const code of ['CP.afterFootage((c, t) => draw(CP.cutAt(t + 1)));', 'const r = Math.random();', 'CP.graphics((c, t) => old(Date.now()));']) { put(kit, code); assert.equal(D().scope, 'none', code); assert.ok(D().keys.every((k) => k === null)); }
  put(kit, MARKED); fs.rmSync(path.join(app, 'a.mp4')); assert.equal(D().keys[0], null, 'a missing file is never reused'); put(path.join(app, 'a.mp4'), 'aaaaaaaaa');

  // graphics that are not clips: the graphics plan's entries and the chapter cards
  const gfile = path.join(tmp, 'storyboard', 'edit', 'x_motion-graphics-plan_v001.json'), entry = (id, a, b, more) => ({ id, kind: 'overlay', start_s: a / 30, end_s: b / 30, ...more });
  const G = [entry('E1', 60, 75, { label: '1' }), entry('E2', 200, 215, { label: '2' })], write = (l) => put(gfile, JSON.stringify({ version: 1, entries: l })), edit = (f) => { const l = structuredClone(G); f(l); write(l); };
  const long = copy((p) => { p.cuts[2].end_s = 20; p.narration.duration_s = 20; p.chapter_cards = [{ id: 'T1', number: 1, title: 'One', start_s: 12, end_s: 13, hold_after_s: 1 }]; });
  write(G); const g0 = D(long), drawn = (n) => n.keys.map((k, i) => (k === g0.keys[i] ? -1 : i)).filter((i) => i >= 0); assert.equal(g0.scope, 'clip');
  edit((l) => { l[1].label = 'two'; }); now = D(long); assert.equal(now.stamp, g0.stamp); assert.deepEqual([drawn(now)[0], drawn(now).at(-1)], [140, 274], 'a changed graphic is drawn again, only around it');
  edit((l) => l.pop()); assert.deepEqual([drawn(D(long))[0], drawn(D(long)).at(-1)], [140, 274], 'a removed graphic');
  edit((l) => { l[1].start_s += 0.1; l[1].end_s += 0.1; }); assert.ok(drawn(D(long)).includes(205) && !drawn(D(long)).includes(100), 'a moved graphic');
  edit((l) => { l[1].start_s = 70 / 30; l[1].end_s = 85 / 30; }); assert.ok(drawn(D(long)).includes(62), 'graphics that are near each other may be drawn together');
  write(G); assert.deepEqual(drawn(D(long, { cfg: { ...cfg, graphicsPlan: '../storyboard/edit/x_motion-graphics-plan_v001.json' } })), [], 'the plan named by the config is the same one');
  const card = structuredClone(long); card.chapter_cards[0].title = 'Uno'; now = D(card); assert.equal(now.stamp, g0.stamp); assert.deepEqual([drawn(now)[0], drawn(now).at(-1)], [300, 479], 'a changed chapter card');
  const before = structuredClone(long); before.chapter_cards.unshift({ id: 'T0', number: 1, title: 'Zero', start_s: 0, end_s: 1 }); assert.ok(drawn(D(before)).includes(370), 'a card before it changes a card\'s number');
  { const p = structuredClone(long); for (const c of [...p.cuts, ...p.chapter_cards]) { if (c.start_s >= 2) { c.start_s += 0.5; } if (c.end_s > 2) c.end_s += 0.5; } p.cuts.push(cut('N', 'a', 60, 75, { in_s: 9 })); p.narration.duration_s += 0.5;
    edit((l) => { for (const e of l) { e.start_s += 0.5; e.end_s += 0.5; } }); assert.deepEqual(D(p).keys.slice(135), g0.keys.slice(120), 'graphics that moved with their clips keep their frames'); }
  put(path.join(tmp, 'storyboard', 'cues', 'c.json'), '{}'); write(G); assert.notEqual(D(long).stamp, g0.stamp, 'word cues'); fs.rmSync(path.join(tmp, 'storyboard'), { recursive: true });

  // pictures that belong to one graphic each (launchpad:entry-files): only that graphic's frames depend on them
  { const dir = path.join(app, 'project', 'maps'), DECL = MARKED.replace('clip-time */', 'clip-time\n launchpad:entry-files project/maps/maps.json items */'), items = { W1: { img: 'one.png' }, W2: { img: 'two.png', more: [['pin.png']] }, T1: { img: 'card.png' }, G1: { img: 'title.png' } };
    const maps = (f = () => {}) => { const j = structuredClone({ items, note: 'x' }); f(j); put(path.join(dir, 'maps.json'), JSON.stringify(j)); }, pics = { one: '1', two: '2', card: 'c', title: 't', pin: 'p' }, all = () => { for (const [n, s] of Object.entries(pics)) put(path.join(dir, n + '.png'), s); };
    write(G.map((e) => ({ ...e, id: e.id.replace('E', 'W') }))); all(); maps(); const code = (t) => { put(kit, t); fs.utimesSync(kit, 1e9, 1e9); }; code(DECL); const m0 = D(long), redrawn = (n) => n.keys.map((k, i) => (k === m0.keys[i] ? -1 : i)).filter((i) => i >= 0), at = (n) => [redrawn(n)[0], redrawn(n).at(-1), redrawn(n).length];
    const only = (a, b, why) => { const n = D(long); assert.equal(n.stamp, m0.stamp, why); assert.deepEqual(at(n), [a, b, b - a + 1], why); }, whole = (why) => assert.notEqual(D(long).stamp, m0.stamp, why), reset = () => { all(); maps(); code(DECL); assert.deepEqual([D(long).stamp === m0.stamp, redrawn(D(long)).length], [true, 0]); };
    put(path.join(dir, 'two.png'), 'other pixels'); only(140, 274, 'the same name with another picture'); reset();
    put(path.join(dir, 'pin.png'), 'other pixels'); only(140, 274, 'a picture named deeper in the item'); reset();
    maps((j) => { j.items.W2.pin = [1, 2]; }); only(140, 274, 'a changed item'); reset();
    maps((j) => { delete j.items.W2; }); only(140, 274, 'a removed item'); reset();
    put(path.join(dir, 'two_v2.png'), 'v2'); maps((j) => { j.items.W2.img = 'two_v2.png'; }); only(140, 274, 'a new version; the old picture stays in the folder'); fs.rmSync(path.join(dir, 'two_v2.png')); reset();
    fs.rmSync(path.join(dir, 'two.png')); only(140, 274, 'a picture that is gone'); reset();
    put(path.join(dir, 'card.png'), 'x'); only(300, 479, 'a chapter card\'s picture'); reset();
    put(path.join(dir, 'title.png'), 'x'); only(90, 119, 'a clip\'s picture'); reset();
    maps((j) => { j.items.E3 = { img: 'one.png' }; }); only(150, 599, 'an item for a footage clip'); reset();
    maps((j) => { j.items.W9 = { img: 'one.png' }; }); assert.deepEqual(redrawn(D(long)), [], 'an item no graphic has'); reset();
    maps((j) => { j.items.W2.img = 'one.png'; }); put(path.join(dir, 'one.png'), 'x'); assert.deepEqual([redrawn(D(long)).includes(60), redrawn(D(long)).includes(205), redrawn(D(long)).includes(400)], [true, true, false], 'two graphics with one picture'); reset();
    maps((j) => { j.note = 'y'; }); whole('the rest of that JSON'); reset();
    maps((j) => { j.items.W2.img = '../photo.png'; }); put(path.join(app, 'project', 'photo.png'), 'x'); whole('a picture outside the folder'); fs.rmSync(path.join(app, 'project', 'photo.png')); reset();
    put(path.join(dir, 'maps.json'), '{'); whole('a JSON that cannot be read'); reset();
    put(kit, DECL + ' const base = "pin.png";'); const b0 = D(long).stamp; put(path.join(dir, 'pin.png'), 'x'); assert.notEqual(D(long).stamp, b0, 'a picture the code names itself'); reset();
    put(kit, MARKED); const u0 = D(long).stamp; put(path.join(dir, 'two.png'), 'x'); assert.notEqual(D(long).stamp, u0, 'without the declaration'); reset();
    const film = path.join(tmp, 'film.mp4'), kept = path.join(tmp, 'why'); put(film, 'film'); smart.save(kept, film, m0, 30); put(kit, DECL + ' '); assert.throws(() => smart.load(kept, film, D(long), 30), /graphics changed: project\/kit\.js since/, 'the reason names the file');
    fs.rmSync(dir, { recursive: true }); fs.rmSync(path.join(tmp, 'storyboard'), { recursive: true }); put(kit, MARKED); }
  console.log('  ok  frames are reused only when the clips, files, graphics code and settings that make them are the same');

  // the streams: 240 old frames, 15 new ones put in at 60
  const x264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-bf', '0', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0'], mp4 = path.join(tmp, 'old.mp4'), out = path.join(tmp, 'new.mp4'), cache = path.join(tmp, 'finals');
  const video = (n, from) => ['-f', 'lavfi', '-i', `testsrc2=s=320x180:r=30,trim=start_frame=${from}:end_frame=${from + n},setpts=N/30/TB`];
  ff([...video(240, 0), ...x264, '-bsf:v', 'dump_extra=freq=keyframe', '-video_track_timescale', '30000', mp4]);
  const first = D(); smart.save(cache, mp4, first, 30);
  now = D(shift); assert.deepEqual(smart.load(cache, mp4, now, 30), first.keys); assert.throws(() => smart.load(cache, mp4, D(shift, { bitrate: 5e6 }), 30), /settings changed/);
  { // the app finds that record by itself: the newest export, also when it is only in the archive
    const { smartReference } = await import('../lib/export.mjs'), media = path.join(tmp, 'final-media'), v = { web: true, videoDir: path.join(tmp, 'video'), finalMedia: media, out: path.join(media, 'v.mp4'), fps: 30, R: { CACHE: path.join(tmp, 'app-cache') } }, dir = path.join(v.R.CACHE, 'export-finals');
    fs.mkdirSync(media); fs.copyFileSync(mp4, v.out); assert.equal(smartReference(v, 10), null, 'no record yet'); smart.save(dir, v.out, first, 30);
    assert.deepEqual(smartReference(v, 10), { file: v.out, bitrate: 10 }); assert.equal(smartReference(v, 8), null, 'another bitrate');
    const kept = path.join(media, '_archive', '2026-01-01_000000_final', 'v.mp4'); fs.mkdirSync(path.dirname(kept), { recursive: true }); fs.renameSync(v.out, kept); assert.equal(smartReference(v, 10)?.file, kept);
    const rec = smart.indexFile(dir, kept), j = JSON.parse(fs.readFileSync(rec, 'utf8')); j.smart.version = 1; fs.writeFileSync(rec, JSON.stringify(j)); assert.equal(smartReference(v, 10), null, 'an old record is not offered'); }
  const pk = smart.packets(mp4, 240, 30), fd = fs.openSync(mp4, 'r');
  const runs = smart.runs(smart.match(first.keys, now.keys, pk, (k) => !!smart.sets(smart.read(fd, pk[k]))), 60, 900);
  assert.deepEqual(runs, [{ a: 0, b: 60, old: 0 }, { a: 60, b: 75, old: -1 }, { a: 75, b: 255, old: 60 }]);
  const late = smart.runs(smart.match(first.keys, D(copy((p) => { p.cuts[1].start_s += 1 / 3; p.cuts[0].end_s += 1 / 3; })).keys, pk, () => true), 60, 900);
  assert.ok(late.every((r) => r.old < 0 || r.old % 60 === 0 || r.a === 0), 'after a change, copying starts at a key frame');
  const parts = runs.map((r) => r.old < 0 ? ff([...video(r.b - r.a, 500), ...x264, '-f', 'h264', '-']) : Buffer.concat(pk.slice(r.old, r.old + r.b - r.a).map((p) => smart.annexb(smart.read(fd, p)))));
  fs.closeSync(fd);
  ff(['-r', '30', '-f', 'h264', '-i', 'pipe:0', '-c', 'copy', '-bsf:v', 'setts=pts=N/(30*TB):dts=N/(30*TB):duration=1/(30*TB)', '-video_track_timescale', '30000', out], Buffer.concat(parts));
  const md5 = (f) => String(ff(['-i', f, '-f', 'framemd5', '-'])).split('\n').filter((l) => l && l[0] !== '#').map((l) => l.split(',').pop().trim());
  const A = md5(mp4), B = md5(out); assert.equal(B.length, 255); assert.deepEqual([...B.slice(0, 60), ...B.slice(75)], A, 'copied frames decode to the same pictures'); assert.ok(smart.sameSets(out, 255, 30));
  fs.appendFileSync(mp4, 'x'); assert.throws(() => smart.load(cache, mp4, now, 30), 'a changed file has no record');
  assert.deepEqual(smart.runs(Int32Array.from([...Array(70).fill(-1), ...Array(20).fill(0).map((_, i) => 60 + i), ...Array(70).fill(-1)]), 60, 900), [{ a: 0, b: 160, old: -1 }], 'a short copy between drawn stretches is drawn');
  console.log('  ok  an insert copies the frames before and after it without encoding them again');
} finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); }
