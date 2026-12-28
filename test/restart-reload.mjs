// A restart updates every open window by itself. Headless: an app on a spare port with scratch data and a scratch copy of the player template, one editor page
// in a headless Chrome (no window on the desktop), three cases:
//   1. an agent's restart (the handshake): the page and its player come back with the new code, in the same place
//      (playhead, timeline scroll, the selected note, the maximised panel; fullscreen as a "Back to fullscreen (F)" button);
//   2. a restart the window missed (its server was replaced while it slept): the newer build in the stream's hello reloads it;
//      the same build again reloads nothing;
//   3. the player's code changes on disk: never mid-play (a chip says it waits), the player reloads at the pause.
//   node test/restart-reload.mjs        env: LAUNCHPAD_TEST_PORT (4496), LAUNCHPAD_TEST_TMP, CHROME
import {testClient} from './local-client.mjs';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.LAUNCHPAD_TEST_PORT) || 4496;
if (PORT === 4477) throw new Error('Never on 4477: that is the creator\'s app.');
const free = await new Promise((res) => { const t = net.createServer().once('error', () => res(false)).once('listening', () => t.close(() => res(true))); t.listen(PORT, '127.0.0.1'); });
if (!free) { console.error(`FAIL  port ${PORT} is in use: set LAUNCHPAD_TEST_PORT to another spare port (never 4477)`); process.exit(1); }
const puppeteer = await import('puppeteer-core');
const chrome = process.env.CHROME;
const template = path.join(ROOT, 'canvas-player');
if (!chrome || !fs.existsSync(chrome) || !fs.existsSync(path.join(template, 'index.html'))) { console.log('SKIP  no headless Chrome / puppeteer-core / player template here'); process.exit(0); }

const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-reload-'));
const DATA = path.join(tmp, 'data'), VIDEO = path.join(tmp, 'Channels', 'Test Channel', 'Videos', 'Reload Video'), CORE = path.join(tmp,'player');
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
write(path.join(DATA, 'settings.json'), { workspaceRoots: [path.join(tmp, 'Channels').replace(/\\/g, '/')] });
fs.cpSync(template, CORE, { recursive: true, filter: (s) => !/[\\/]node_modules([\\/]|$)/.test(s) });
write(path.join(VIDEO, 'animation', 'plan.json'), { title: 'Reload Video', fps: 30, narration: { file: '', duration_s: 60 }, scenes: [{ id: 'S01', start_s: 0, end_s: 60 }],
  cuts: [{ id: 'E001', scene_id: 'S01', start_s: 0, end_s: 30, mode: 'flat', shows: 'one' }, { id: 'E002', scene_id: 'S01', start_s: 30, end_s: 60, mode: 'flat', shows: 'two' }] });
const ENV = { ...process.env, LAUNCHPAD_PORT: String(PORT), LAUNCHPAD_DATA: DATA, LAUNCHPAD_EDITOR_CACHE: path.join(tmp, 'cache'), LAUNCHPAD_TRASH_DIR: path.join(tmp, 'trash') };
const client=testClient(ENV);
for (const k of ['LAUNCHPAD_RESTARTING', 'LAUNCHPAD_ADOPT_WINDOW', 'LAUNCHPAD_RESTART_NOTE', 'LAUNCHPAD_WATCH', 'LAUNCHPAD_PLAYER']) delete ENV[k];
ENV.LAUNCHPAD_PLAYER = CORE;
const pids = new Set();
const startApp = (build) => { const p = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env: { ...ENV, LAUNCHPAD_BUILD_STAMP: build }, stdio: 'ignore', windowsHide: true }); pids.add(p.pid); return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 20000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch { v = null; } if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(150); } };
const about = () => client.request(BASE + '/api/app/about', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
const api = async (method, url, body) => { const r = await client.request(BASE + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status + ' ' + JSON.stringify(j)); return j; };
let passed = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (err) { failed++; console.error('FAIL  ' + name + '\n      ' + String(err.stack || err).split('\n').slice(0, 4).join('\n      ')); } };

let browser = null;
try {
  startApp('build-A');
  await until(async () => (await about())?.build === 'build-A', 'the app on ' + PORT);
  const id = (await api('POST', '/api/editor', { videoDir: VIDEO.replace(/\\/g, '/') })).id;
  const nid = (await api('POST', `/api/editor/${id}/run`, { commands: [{ op: 'marker_add', start_s: 12, end_s: 14, text: '' }] })).results[0].id;
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(tmp, 'chrome'), args: ['--window-size=1900,1090', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage(); await page.setViewport({ width: 1900, height: 1090 });
  await page.goto(client.launch()); await page.goto(`${BASE}/#/editor/${id}`, { waitUntil: 'domcontentloaded' });
  const ready = () => until(() => page.evaluate(() => { const f = document.querySelector('.ed-frame'); return !!(f?.contentWindow?.READY && document.querySelector('.ed-host')?.__editor?.doc); }), 'the editor and its player');
  const ed = (fn, arg) => page.evaluate(fn, arg);
  const mark = () => ed(() => { window.__old = 1; document.querySelector('.ed-frame').contentWindow.__old = 1; });
  const marks = () => ed(() => [window.__old ?? null, document.querySelector('.ed-frame')?.contentWindow?.__old ?? null]).catch(() => ['?', '?']);
  const stateNow = () => ed(() => { const S = document.querySelector('.ed-host').__editor; return { t: S.t, sel: S.sel, scroll: document.querySelector('.tl-scroll').scrollLeft, max: document.querySelector('.ed').dataset.max || '', hint: !!document.querySelector('.ed-fs-hint'), toast: [...document.querySelectorAll('.toast')].map((x) => x.textContent).join(' | ') }; });
  await ready();

  await test('an agent\'s restart: the page and its player reload with the new code, in the same place', async () => {
    for (let i = 0; i < 5; i++) await page.keyboard.press('Equal');   // zoom in, so the timeline scrolls
    await ed(() => document.querySelector('.ed-frame').contentWindow.PLAYER.seek(7.25));
    await until(async () => Math.abs((await stateNow()).t - 7.25) < 0.02, 'the playhead at 7.25');
    await ed((n) => { const S = document.querySelector('.ed-host').__editor; S.sel = { type: 'note', id: n }; document.querySelector('.tl-scroll').scrollLeft = 240; document.querySelector('.ed').dataset.max = 'tl'; }, nid);
    await page.keyboard.press('f'); const full = await until(() => ed(() => !!document.fullscreenElement), 'fullscreen', 3000).catch(() => false);
    const before = await stateNow(); assert.ok(before.scroll > 100, 'the timeline scrolled (zoomed in)');
    await mark(); const pid = (await about()).pid;
    const r = await api('POST', '/api/app/restart', { from: 'agent', reason: 'Reload test', by: 'test', wait_seconds: 30 });   // the keys just pressed count as typing for 5 s: it waits for the quiet
    assert.equal(r.ok, true, r.error);
    await until(async () => { const a = await about(); return a && a.pid !== pid; }, 'the new process', 30000);
    pids.add((await about()).pid);
    await until(async () => (await marks())[0] === null, 'the page to reload by itself');
    await ready(); await sleep(600);
    assert.deepEqual(await marks(), [null, null], 'the page and its player both run the new load');
    const after = await stateNow();
    assert.ok(Math.abs(after.t - 7.25) < 0.05, 'the playhead: ' + after.t);
    assert.deepEqual(after.sel, { type: 'note', id: nid }); assert.equal(after.max, 'tl'); assert.ok(Math.abs(after.scroll - before.scroll) < 2, `the timeline scroll: ${after.scroll} (was ${before.scroll})`);
    if (full) assert.ok(after.hint, '"Back to fullscreen (F)" after a reload from fullscreen');
    assert.match(after.toast, /Launchpad updated: Reload test/);
    console.log(`      back at ${after.t.toFixed(2)} s, scroll ${after.scroll}, note ${nid} selected, ${full ? 'fullscreen hint shown' : 'fullscreen not available headless'}`);
  });

  await test('a restart the window missed: the newer build in the stream\'s hello reloads it in place; the same build reloads nothing', async () => {
    await ed(() => document.querySelector('.ed-fs-hint')?.remove());
    await ed(() => document.querySelector('.ed-frame').contentWindow.PLAYER.seek(3.5)); await until(async () => Math.abs((await stateNow()).t - 3.5) < 0.02, 'the playhead at 3.5');
    await sleep(5200);   // no "typing" left from the keys above
    await mark();
    const old = (await about()).pid; process.kill(old); await until(async () => !(await about()), 'the old server gone');   // no restart event: the window just loses its stream
    startApp('build-B');
    await until(async () => (await about())?.build === 'build-B', 'the new server');
    await until(async () => (await marks())[0] === null, 'the page to see the newer build and reload');
    await ready(); await sleep(400);
    assert.ok(Math.abs((await stateNow()).t - 3.5) < 0.05, 'the playhead kept');
    await mark();
    process.kill((await about()).pid); await until(async () => !(await about()), 'the server gone again');
    startApp('build-B'); await until(async () => (await about())?.build === 'build-B', 'the same build again');
    await sleep(3500);   // the stream reconnects (retry 2 s) and says hello
    assert.deepEqual(await marks(), [1, 1], 'nothing reloads for the same build');
  });

  await test('the player\'s code changes on disk: never mid-play (a chip waits), it reloads at the pause and keeps the time', async () => {
    await ed(() => document.querySelector('.ed-frame').contentWindow.PLAYER.play());
    await until(() => ed(() => document.querySelector('.ed-host').__editor.playing), 'playing');
    const f = path.join(CORE, 'player', 'timeline.js'); fs.appendFileSync(f, '\n// changed by test/restart-reload.mjs\n');
    await until(() => ed(() => !document.querySelector('.ed-pstale').hidden), 'the "Player updated, reloads when paused" chip');
    assert.equal((await marks())[1], 1, 'not reloaded while playing');
    await ed(() => document.querySelector('.ed-frame').contentWindow.PLAYER.pause());
    await sleep(100); const t = (await stateNow()).t;
    await until(async () => (await marks())[1] === null, 'the player to reload at the pause');
    await until(() => ed(() => !!document.querySelector('.ed-frame').contentWindow.READY), 'the player ready');
    await sleep(400);
    const s = await stateNow(); assert.ok(Math.abs(s.t - t) < 0.1, `the time kept: ${s.t} (paused at ${t})`); assert.equal((await marks())[0], 1, 'only the player reloaded, not the page');
    assert.ok(await ed(() => document.querySelector('.ed-pstale').hidden), 'the chip is gone');
  });
} finally {
  try { await browser?.close(); } catch { /* gone */ }
  try { const a = await about(); if (a?.pid) pids.add(a.pid); } catch { /* gone */ }
  for (const pid of pids) { try { process.kill(pid); } catch { /* ended */ } }
  await sleep(500);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a process still holds a file: left for the OS */ }
}
console.log(failed ? `\n${failed} restart-reload test${failed === 1 ? '' : 's'} failed.` : `\nAll ${passed} restart-reload tests passed.`);
if (failed) process.exitCode = 1;
