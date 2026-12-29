// Exporting a workspace project: trust, the render folder made of links, and the sound mixed from the timeline. Uses a disposable profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testClient } from './local-client.mjs';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'lp-export-')));
const ROOT = fileURLToPath(new URL('..', import.meta.url)), port = String(20000 + Math.floor(Math.random() * 20000));
Object.assign(process.env, { LAUNCHPAD_DATA: path.join(tmp, 'data'), LAUNCHPAD_BUILTIN_AI: 'off', LAUNCHPAD_PORT: port });
delete process.env.LAUNCHPAD_TRUSTED_PROJECTS;
const store = await import('../lib/store.mjs'), ws = await import('../lib/workspace.mjs'), editor = await import('../lib/editor.mjs');
const { stage, clearMix } = await import('../lib/stage-export.mjs');

const fwd = (p) => p.replace(/\\/g, '/');
const put = (f, s = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
const ff = (...a) => { const r = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', '-y', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
const drive = path.join(tmp, 'drive'), video = path.join(drive, 'Work', 'Shows', 'Demo', 'Videos', 'One'), app = path.join(video, 'animation');
const clip = put(path.join(drive, 'WorkMedia', 'Topics', 'Clips', 'a.mp4')), foreign = 'Q:/WorkMedia/Topics/Clips/a.mp4';
const tone = path.join(drive, 'WorkMedia', 'Shows', 'Demo', 'Videos', 'One', 'audio-clips', 'tone.flac');
fs.mkdirSync(path.dirname(tone), { recursive: true }); ff('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-ac', '2', tone);
put(path.join(app, 'player.config.js'), 'window.CANVAS_PLAYER = ' + JSON.stringify({ title: 'One', width: 1920, height: 1080, fps: 30, plan: 'plan.json', narration: '', project: ['project/titles.js'], footage: { roots: ['Q:/WorkMedia'] } }) + ';');
put(path.join(app, 'project', 'titles.js'), '/* titles */'); put(path.join(app, 'project', '._titles.js'), 'side file');
put(path.join(video, 'final-media', 'old.mp4'));
const planFile = put(path.join(app, 'plan.json'), JSON.stringify({ title: 'One', fps: 30, narration: { file: '', duration_s: 6 }, scenes: [{ id: 'S01', start_s: 0, end_s: 6 }],
  cuts: [{ id: 'C1', scene_id: 'S01', mode: 'footage', src: foreign, start_s: 0, end_s: 6, in_s: 0 }] }));
put(path.join(app, 'audio-timeline.json'), JSON.stringify({ schema: 'canvas-player/audio-timeline@1', sample_rate: 48000, generated_at: '1', duration_s: 6, sources: { t: { path: 'Q:/WorkMedia/Shows/Demo/Videos/One/audio-clips/tone.flac', channels: 2, duration_s: 1 } },
  tracks: [{ id: 'A1', label: 'Sounds', gain_db: 0, clips: [{ id: 'a1', src: 't', start_s: 1, in_s: 0, out_s: 1, gain_db: 0 }] }] }));
const tree = (d) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const f = path.join(e.parentPath, e.name); return f + fs.statSync(f).size + '/' + fs.statSync(f).mtimeMs; }).sort();
let server;
try {
  store.saveSettings({ workspaceRoots: [fwd(drive)] });
  const id = editor.openVideo(video);
  assert.equal(editor.describe(id).needsTrust, fwd(video), 'the editor asks before the scripts run');
  assert.equal(ws.trustedProject(video), false);

  const before = tree(drive), player = path.join(ROOT, 'canvas-player'), cache = path.join(tmp, 'cache');
  const { root } = stage(video, { cache, player });
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'animation', 'plan.json'), 'utf8')).cuts[0].src, fwd(clip), 'the path of the other computer is rebuilt');
  assert.ok(fs.lstatSync(path.join(root, 'animation', 'project')).isSymbolicLink() && fs.lstatSync(path.join(root, 'audio-clips')).isSymbolicLink(), 'project and media are links');
  assert.ok(!fs.existsSync(path.join(root, 'final-media')));
  stage(video, { cache, player }); clearMix(root);
  assert.deepEqual(tree(drive), before, 'the project and its media are untouched, also when the folder is made again');
  const plan = fs.readFileSync(planFile, 'utf8');
  fs.writeFileSync(planFile, plan.replace('a.mp4', 'gone.mp4')); editor.mediaChanged(id);
  assert.throws(() => stage(video, { cache, player }), /offline: gone\.mp4/);
  fs.writeFileSync(planFile, plan);
  console.log('  ok  the render folder links to the project, rebuilds its paths and names offline clips');

  // the sound: more clips than one FFmpeg run takes, brought to the project's loudness
  const mixRoot = path.join(tmp, 'mix'), driver = put(path.join(tmp, 'driver.cjs'), "require('node:fs').writeFileSync(process.env.DONE, process.argv.slice(2).join(' '))");
  fs.mkdirSync(path.join(mixRoot, 'animation'), { recursive: true });
  const clips = Array.from({ length: 110 }, (_, i) => ({ id: 'a' + i, src: 't', start_s: i / 10, in_s: 0, out_s: 0.1, gain_db: -20 }));
  store.writeJson(path.join(mixRoot, 'mix.json'), { end: 12, master: { gain: 'target', target_lufs: -16, peak_ceiling_dbtp: -1 }, sound: { sources: { t: { path: tone, channels: 2 } }, tracks: [{ id: 'A1', clips }] } });
  const done = path.join(tmp, 'done.txt');
  const run = spawnSync(process.execPath, [path.join(ROOT, 'lib', 'mix-render.cjs'), '--app', path.join(mixRoot, 'animation')], { env: { ...process.env, LP_RENDER_DRIVER: driver, DONE: done }, encoding: 'utf8', timeout: 60e3 });
  assert.equal(run.status, 0, run.stderr); assert.ok(fs.existsSync(done), 'the render follows the mix');
  const heard = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-nostats', '-i', path.join(mixRoot, 'animation', 'master.wav'), '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  assert.match(heard, /Duration: 00:00:12\.00/);
  const lufs = +/Summary:[\s\S]*?I:\s+(-?[\d.]+) LUFS/.exec(heard)[1];
  assert.ok(Math.abs(lufs + 16) < 0.6, 'loudness ' + lufs);
  console.log('  ok  110 sounds are mixed at the target loudness');

  server = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: process.env, stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port, client = testClient(process.env);
  for (let i = 0; i < 80; i++) { try { await fetch(base + '/api/ping'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const post = (url, body, how = client.request) => how(base + url, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
  const saved = () => JSON.parse(fs.readFileSync(path.join(process.env.LAUNCHPAD_DATA, 'settings.json'), 'utf8')).trustedProjects || [];
  assert.ok((await post(`/api/export/${id}/trust`, { trust: true }, fetch)).status >= 401, 'only the desktop app can trust a project');
  assert.equal((await post(`/api/export/${id}/trust`, {})).status, 400);
  await post('/api/settings', { trustedProjects: [video] }); assert.deepEqual(saved(), [], 'the settings request cannot set it');
  const answer = await post(`/api/export/${id}/trust`, { trust: true }); assert.equal(answer.status, 200, await answer.clone().text());
  assert.equal((await answer.json()).needs_trust, null); assert.deepEqual(saved().map(fwd), [fwd(video)]);
  const manifest = await (await client.request(`${base}/player/${id}/animation/__manifest.json`)).text(); assert.ok(!manifest.includes('._'));
  assert.equal((await client.request(`${base}/player/${id}/animation/project/titles.js`)).status, 200, 'its scripts run in the preview');
  console.log('  ok  only the desktop app can trust a project, one folder at a time');
} finally { server?.kill(); await new Promise((r) => setTimeout(r, 300)); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); }
