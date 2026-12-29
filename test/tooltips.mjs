// Every icon explains itself.
// Headless: an app on a spare port with scratch data, each step of a scratch project and the editor (simple and edit mode) rendered in a
// headless Chrome; fails when a visible icon-only button, status icon, pulse or badge has no tooltip (a title, plus an aria-label on buttons),
// or when anything over the picture (the player stage, the click shield) carries a tooltip, or a hidden fullscreen bar can show its tooltips.
// It also saves one 1900x1090 screenshot of the editor with a tooltip showing when asked.
//   node test/tooltips.mjs        env: LAUNCHPAD_TEST_PORT (4497), LAUNCHPAD_TEST_TMP, CHROME, LAUNCHPAD_SHOT (a png path)
import {testClient} from './local-client.mjs';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.LAUNCHPAD_TEST_PORT) || 4497;
if (PORT === 4477) throw new Error('Never on 4477: that is the creator\'s app.');
const free = await new Promise((res) => { const t = net.createServer().once('error', () => res(false)).once('listening', () => t.close(() => res(true))); t.listen(PORT, '127.0.0.1'); });
if (!free) { console.error(`FAIL  port ${PORT} is in use: set LAUNCHPAD_TEST_PORT to another spare port (never 4477)`); process.exit(1); }
const puppeteer = await import('puppeteer-core');
const chrome = process.env.CHROME;
const template = path.join(ROOT, 'canvas-player');
if (!chrome || !fs.existsSync(chrome) || !fs.existsSync(path.join(template, 'index.html'))) { console.log('SKIP  no headless Chrome / puppeteer-core / player template here'); process.exit(0); }

const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-tips-'));
const DATA = path.join(tmp, 'data'), VIDEO = path.join(tmp, 'Channels', 'Test Channel', 'Videos', 'Tips Video'), CORE = path.join(tmp,'player');
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
write(path.join(DATA, 'settings.json'), { workspaceRoots: [path.join(tmp, 'Channels').replace(/\\/g, '/')] });
fs.cpSync(template, CORE, { recursive: true, filter: (s) => !/[\\/]node_modules([\\/]|$)/.test(s) });
write(path.join(VIDEO, 'animation', 'plan.json'), { title: 'Tips Video', fps: 30, narration: { file: '', duration_s: 60 }, scenes: [{ id: 'S01', start_s: 0, end_s: 60 }],
  cuts: [{ id: 'E001', scene_id: 'S01', start_s: 0, end_s: 30, mode: 'flat', shows: 'one' }, { id: 'E002', scene_id: 'S01', start_s: 30, end_s: 60, mode: 'flat', shows: 'two' }] });
write(path.join(VIDEO, 'final-media', 'CURRENT.json'), { delivery_stem: 'TipsVideo', language: 'en' });
write(path.join(VIDEO, 'animation', 'footage', 'clip-a.mp4'), 'a stand-in clip: listed in the footage drawer, never played');
const graphics = path.join(VIDEO,'storyboard','edit','tips_motion-graphics-plan_v001.json');
write(graphics, { entries: [2,8].map((start_s,i)=>({ id:'M0'+(i+1),kind:'overlay',start_s,end_s:start_s+4,dur_s:4,phrase:'Graphic '+i })) });
const PROGRESS = path.join(VIDEO, 'animation', '.export-progress.json');
// a second video whose sound is a clip list (audio-timeline.json), with a stand-in generator that merges audio-overrides.json last
const SOUND = path.join(tmp, 'Channels', 'Test Channel', 'Videos', 'Sound Video'), SA = path.join(SOUND, 'animation');
write(path.join(SA, 'plan.json'), { title: 'Sound Video', fps: 30, narration: { file: '', duration_s: 20 }, scenes: [{ id: 'S01', start_s: 0, end_s: 20 }],
  cuts: [{ id: 'C1', scene_id: 'S01', start_s: 0, end_s: 10, mode: 'flat', shows: 'one' }, { id: 'C2', scene_id: 'S01', start_s: 10, end_s: 20, mode: 'flat', shows: 'two' }] });
{ const rate = 8000, n = rate * 20, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36, 'latin1'); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 7) * 14000 * Math.abs(Math.sin(i / 4000))), 44 + i * 2); fs.mkdirSync(path.join(SOUND, 'audio-src'), { recursive: true }); fs.writeFileSync(path.join(SOUND, 'audio-src', 'n.wav'), b); }
const aclip = (id, src, start, inn, out, more = {}) => ({ id, src, start_s: start, in_s: inn, out_s: out, gain_db: 0, label: id, ...more }), WAVSRC = { url: '../audio-src/n.wav', frames: 20 * 48000, channels: 1 };
write(path.join(SA, 'audio-base.json'), { generated_at: '2026-12-14T00:00:00Z', schema: 'canvas-player/audio-timeline@1', generated_by: 'animation/scripts/make-audio-timeline.cjs', sample_rate: 48000, duration_s: 20,
  sources: { narration: WAVSRC, score: WAVSRC, 'sfx:pop': WAVSRC, 'game:C2': WAVSRC },
  tracks: [{ id: 'narration', label: 'Narration', gain_db: 0, envelopes: [], clips: [aclip('N-1', 'narration', 0, 0, 8, { fade_out_s: 0.5 }), aclip('N-2', 'narration', 11, 11, 18)] },
    { id: 'music', label: 'Music', gain_db: -18, envelopes: [], clips: [aclip('M-01', 'score', 0, 0, 20, { fade_in_s: 2, fade_out_s: 3 })] },
    { id: 'sfx', label: 'SFX', gain_db: 0, envelopes: [], clips: [aclip('S-pop', 'sfx:pop', 4, 0, 0.6, { link: { slot: 'C1' } })] },
    { id: 'game', label: 'Game', gain_db: -6, envelopes: [], clips: [aclip('G-C2', 'game:C2', 10, 2, 12, { link: { cut: 'C2', offset_s: 0 } })] }] });
fs.copyFileSync(path.join(SA, 'audio-base.json'), path.join(SA, 'audio-timeline.json'));
write(path.join(SA, 'scripts', 'make-audio-timeline.cjs'), `const fs = require('fs'), path = require('path'), app = path.join(process.cwd(), 'animation');
const doc = JSON.parse(fs.readFileSync(path.join(app, 'audio-base.json'), 'utf8')), cuts = JSON.parse(fs.readFileSync(path.join(app, 'plan.json'), 'utf8')).cuts; let o = {};
try { o = JSON.parse(fs.readFileSync(path.join(app, 'audio-overrides.json'), 'utf8')); } catch {}
for (const t of doc.tracks) { t.clips = t.clips.flatMap((c) => { if (c.link?.offset_s == null) return [c]; const k = cuts.find((x) => x.id === c.link.cut); return k ? [{ ...c, start_s: k.start_s + c.link.offset_s }] : []; }).filter((c) => !(o.deleted || []).includes(c.id));
  for (const c of t.clips) for (const [k, v] of Object.entries((o.clips || {})[c.id] || {})) { if (v === null) delete c[k]; else c[k] = v; }
  for (const [id, a] of Object.entries(o.added || {})) if (a.track === t.id && !t.clips.some((c) => c.id === id)) { const { track, ...r } = a; t.clips.push({ ...r, id }); }
  Object.assign(t, (o.tracks || {})[t.id] || {}); t.clips.sort((a, b) => a.start_s - b.start_s); }
doc.generated_at = new Date().toISOString(); fs.writeFileSync(path.join(app, 'audio-timeline.json'), JSON.stringify(doc));`);

const ENV = { ...process.env, LAUNCHPAD_BUILTIN_AI: 'off', LAUNCHPAD_PORT: String(PORT), LAUNCHPAD_DATA: DATA, LAUNCHPAD_EDITOR_CACHE: path.join(tmp, 'cache'), LAUNCHPAD_TRASH_DIR: path.join(tmp, 'trash') };
const client=testClient(ENV);
for (const k of ['LAUNCHPAD_RESTARTING', 'LAUNCHPAD_ADOPT_WINDOW', 'LAUNCHPAD_RESTART_NOTE', 'LAUNCHPAD_WATCH', 'LAUNCHPAD_PLAYER']) delete ENV[k];
ENV.LAUNCHPAD_PLAYER = CORE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 20000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch { v = null; } if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(150); } };
const api = async (method, url, body) => { const r = await client.request(BASE + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(url + ': ' + (j.error || r.status)); return j; };
let passed = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (err) { failed++; console.error('FAIL  ' + name + '\n      ' + String(err.stack || err).split('\n').slice(0, 30).join('\n      ')); } };

/** Runs in the page: what is visible and explains nothing. */
function audit() {
  const shown = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; if (el.closest('[hidden], [inert]')) return false; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false; } return true; };
  const hasTip = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { if ((e.getAttribute('title') || '').trim()) return true; } return !!el.querySelector?.(':scope > title'); };
  const textOf = (el) => { const c = el.cloneNode(true); c.querySelectorAll('svg, .sr-only').forEach((x) => x.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); };
  const where = (el) => { const p = []; for (let e = el; e && e !== document.body && p.length < 4; e = e.parentElement) p.push(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '')); return p.join(' < '); };
  const bad = [], seen = new Set(), add = (why, el) => { if (!seen.has(el)) { seen.add(el); bad.push(`${why}: ${where(el)}${textOf(el) ? ' "' + textOf(el).slice(0, 24) + '"' : ''}`); } };
  let count = 0;
  const CONTROL = 'button, a[href], [role="button"], summary, input[type="range"], input[type="checkbox"], input[type="radio"], .ed-seek, .ed-split, .ed-scrub, .tl-fold, .clip, .note';
  for (const el of document.querySelectorAll(CONTROL)) {
    if (!shown(el) || el.closest('.toasts, iframe')) continue;
    const text = textOf(el), iconOnly = !!el.querySelector('svg, .pulse') && !text || (text.length <= 2 && !el.querySelector('svg') && el.tagName === 'BUTTON' && !/^[A-Za-z0-9]{2}$/.test(text) && !text);
    if (!iconOnly) continue;
    count++;
    const own = (el.getAttribute('title') || '').trim();
    if (!own) add('icon-only control has no title', el);
    else if (el.matches('button, a, [role="button"], summary') && !(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || '').trim()) add('icon-only control has no aria-label', el);
  }
  for (const el of document.querySelectorAll('svg.icon, .pulse, .badge, .tag.new')) {
    if (!shown(el) || el.closest('.toasts, iframe')) continue;
    if (el.closest(CONTROL) && !el.matches('.badge, .pulse')) continue;          // a control with words (or an icon-only one, audited above) names its icon
    if (el.closest('.menu-item, .btn, .chip-btn, h1, h2, h3, label, .step, .ed-pick')) continue;
    count++;
    if (!hasTip(el)) add('status icon has no tooltip', el);
  }
  // nothing over the picture explains itself
  for (const el of document.querySelectorAll('.ed-frame, .ed-shield, .ed-stage, .ed-stage *')) if (el.getAttribute('title') && !el.closest('.ed-hud')) bad.push('tooltip on the picture: ' + where(el));
  return { bad, count };
}

const pids = new Set();
let browser = null;
try {
  const server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env: ENV, stdio: 'ignore', windowsHide: true }); pids.add(server.pid);
  await until(async () => (await client.request(BASE + '/api/app/about')).ok, 'the app on ' + PORT);
  const imported = await api('POST', '/api/workspace/import', { videoDir: VIDEO.replace(/\\/g, '/') });
  const pid = imported.id || imported.project?.id;
  await api('PATCH', `/api/projects/${pid}`, { title: 'A scratch title for the tooltip test', description: 'A scratch description.\n\n0:00 Intro\n0:30 Middle', tags: ['one', 'two'] }).catch(() => {});
  const edit = (await api('POST', '/api/editor', { videoDir: VIDEO.replace(/\\/g, '/') })).id;
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(tmp, 'chrome'), args: ['--window-size=1900,1090', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage(); await page.setViewport({ width: 1900, height: 1090 });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  const check = async (label) => { const r = await page.evaluate(audit); assert.deepEqual(r.bad, [], `${label}: ${r.bad.join(', ')}`); console.log(`      ${label}: ${r.count} icons, all explained`); };
  const settle = async () => { await sleep(900); };
  await page.goto(client.launch(), { waitUntil: 'domcontentloaded' }); await settle();
  await test('the video list (top bar, cards)', () => check('list'));
  for (const step of ['idea', 'script', 'package', 'preview', 'details', 'publish']) {
    await test(`the ${step} step`, async () => { await page.goto(`${BASE}/#/p/${pid}/${step}`, { waitUntil: 'domcontentloaded' }); await settle(); await check(step); });
  }
  await test('the Export card shows an export started outside Launchpad, then its result and time', async () => {
    fs.writeFileSync(PROGRESS, JSON.stringify({ pid: process.pid, started_at: new Date(Date.now() - 125e3).toISOString(), phase: 'render', total: 18000, video_s: 600, fps_video: 30, done: 4500, fps: 36, left_s: 375, out: 'x.mp4' }));
    await page.goto(`${BASE}/#/p/${pid}/publish`); await until(() => page.evaluate(() => /outside Launchpad/.test(document.querySelector('.xp')?.innerText || '')), 'the outside export in the card');
    const live = await page.evaluate(() => document.querySelector('.xp').innerText);
    assert.match(live, /25% · 4,500 \/ 18,000 frames · 2:\d\d elapsed · 36 fps · about 6:15 left/); assert.doesNotMatch(live, /Another export is running outside the app/);
    await check('publish with an outside export');
    fs.writeFileSync(PROGRESS, JSON.stringify({ pid: process.pid, started_at: new Date(Date.now() - 300e3).toISOString(), phase: 'done', total: 18000, video_s: 600, fps_video: 30, done: 18000, fps: 60, elapsed_s: 300, left_s: 0, ended_at: new Date().toISOString(), out: 'x.mp4' }));
    await until(() => page.evaluate(() => /Rendered in 5:00 \(10:00 of video, 2× real time\)/.test(document.querySelector('.xp')?.innerText || '')), 'the last result in the card (the card updates by itself)', 8000);
    await check('publish with the last result');
    fs.rmSync(PROGRESS);
  });
  await test('projects have one row of step links or a compact step picker', async () => {
    await page.goto(BASE + '/#/p/' + pid + '/package'); await settle();
    const labels = await page.$$eval('.step-tabs a', els => els.map(el => el.textContent));
    assert.deepEqual(labels, ['Idea','Script','Video','Title & thumbnail','Preview','Details','Publish']);
    assert.equal(await page.$eval('.project-tab[aria-current]', el => el.textContent), 'Title & thumbnail');
    await page.click('.project-tab[href$="/details"]');
    await page.waitForSelector('.project-tab[aria-current][href$="/details"]');
    try {
      await page.setViewport({ width: 780, height: 740 });
      await page.waitForSelector('.step-picker', {visible:true});
      await page.click('.step-picker');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
      await until(() => page.evaluate(() => location.hash.endsWith('/preview')), 'compact step switch');
      assert.equal(await page.$eval('#top', el => el.offsetHeight === 52 && el.scrollWidth <= el.clientWidth), true);
    } finally { await page.setViewport({width:1900,height:1090}); }
    await page.click('.view-btn');
    await page.click('[data-command="all-projects"]');
    await until(() => page.evaluate(() => location.hash === '#/' && !document.querySelector('.project-nav, .drawer-btn')), 'Home');
  });
  await test('the Home button returns to the projects from a project, a timeline and a small window', async () => {
    try {
      for (const width of [1900, 1000, 780, 480, 400]) {
        await page.setViewport({ width, height: 740 });
        for (const route of [...['idea', 'script', 'video', 'package', 'preview', 'details', 'publish'].map(s => `#/p/${pid}/${s}`), '#/editor', '#/editor/' + edit]) {
          await page.goto(BASE + '/' + route);
          await page.waitForSelector('.home-btn', { visible: true });
          assert.equal(await page.$eval('#top', el => el.offsetHeight === 52 && el.scrollWidth <= el.clientWidth), true, `${route} fits at ${width}`);
          assert.equal(await page.$eval('.home-btn', el => el.nextElementSibling.matches('.file-btn')), true, 'left of File');
          await page.click('.home-btn');
          await until(() => page.evaluate(() => location.hash === '#/' && document.body.classList.contains('no-project') && !document.querySelector('.home-btn:not([hidden]), .project-nav')), `Home from ${route} at ${width}`);
        }
      }
    } finally { await page.setViewport({ width: 1900, height: 1090 }); }
  });
  await test('command menus switch with the arrow keys and restore focus without editing', async () => {
    await page.goto(BASE + '/#/editor/' + edit);
    await until(() => page.evaluate(() => !!document.querySelector('.ed-host')?.__editor?.doc), 'the editor');
    await page.click('.file-btn');
    await page.click('.edit-btn');
    await page.waitForSelector('.edit-menu');
    await page.keyboard.press('ArrowLeft');
    await page.waitForSelector('.file-menu');
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector('.edit-menu');
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.command), 'settings');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.matches('.help-btn[aria-expanded=false]') && !document.querySelector('.popover')), true);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role=dialog][aria-label="Getting Started"]');
    await page.keyboard.press('Escape');
    await page.click('.file-btn');
    await page.click('.file-btn');
    assert.equal(await page.$('.popover'), null);
  });
  async function chooseContext(label) {
    const items = '.ed-ctx button[role="menuitem"]:enabled';
    await page.waitForSelector(items, { visible: true, timeout: 2500 });
    for (const button of await page.$$(items)) {
      if (await button.evaluate((b, name) => b.firstElementChild.textContent.toLowerCase().startsWith(name), label)) {
        await button.click();
        return;
      }
    }
    assert.fail('No enabled menu item for ' + label);
  }
  await test('right-click menus follow the note, empty track or track header under the pointer', async () => {
    const { id } = await api('POST', '/api/editor', { name: 'Context menu test' });
    const url = '/api/editor/' + id;
    await api('POST', url + '/run', { commands: [
      { op: 'marker_add', start_s: 3, text: 'Point note' },
      { op: 'marker_add', start_s: 8, end_s: 12, text: 'Range note' },
    ] });
    await page.goto(BASE + '/#/editor/' + id);
    const point = '.tl-notes .note:not(.span)', range = '.tl-notes .note.span';
    await page.waitForSelector(range, { visible: true, timeout: 6000 });
    const items = '.ed-ctx button[role="menuitem"]';
    const open = async (target, expected) => {
      await page.click(target, { button: 'right' });
      await page.waitForSelector(items, { visible: true, timeout: 2500 });
      const labels = await page.$$eval(items, buttons => buttons.map(b => b.textContent.toLowerCase()));
      for (const label of expected) assert.ok(labels.some(s => s.includes(label)), target + ' missing ' + label + ' in ' + labels.join(', '));
    };
    const dismiss = async () => {
      await page.keyboard.press('Escape');
      assert.equal(await page.$('.ed-ctx'), null);
    };
    const actions = ['edit note', 'mark done', 'delete note'];
    await open(point, actions);
    await dismiss();
    const notes = async () => (await api('GET', url)).notes.map(n => [n.text, n.status, n.start_s, n.end_s ?? null]);
    const original = [['Point note', 'open', 3, null], ['Range note', 'open', 8, 12]];
    assert.deepEqual(await notes(), original);
    await open(point, actions);
    await chooseContext('edit note');
    await until(()=>page.evaluate(()=>document.activeElement.matches('.ed-note.open textarea')), 'note text field focused');
    await open(range, actions);
    await chooseContext('mark done');
    await page.waitForSelector(range + '.done', { timeout: 3500 });
    assert.deepEqual(await notes(), [original[0], ['Range note', 'done', 8, 12]]);
    await open(range, ['reopen note', 'delete note']);
    await chooseContext('reopen note');
    await page.waitForSelector(range + ':not(.done)', { timeout: 3500 });
    await open('.tl-row[data-track="v1"]', ['add note here']);
    await dismiss();
    await open('.tl-head[data-track="v1"]', ['collapse track', 'add video track']);
    await dismiss();
    assert.deepEqual(await notes(), original);
  });
  await test('Paste uses the clicked gap for notes and the playhead for keyboard clip paste', async () => {
    // Copy only the generated fixture files. Leave a gap from 12s to 30s across all tracks.
    const videoDir = path.join(path.dirname(VIDEO), 'Clipboard fixture');
    const plan = JSON.parse(fs.readFileSync(path.join(VIDEO, 'animation', 'plan.json'), 'utf8'));
    write(path.join(videoDir, 'animation', 'plan.json'), { ...plan, cuts: plan.cuts.slice(1) });
    write(path.join(videoDir, path.relative(VIDEO, graphics)), fs.readFileSync(graphics, 'utf8'));
    const { id } = await api('POST', '/api/editor', { videoDir: videoDir.replaceAll('\\', '/') });
    const url = '/api/editor/' + id;
    const created = await api('POST', url + '/run', { commands: [{ op: 'marker_add', start_s: 4, end_s: 6, text: 'Check pacing' }] });
    await api('POST', url + '/run', { commands: [{ op: 'marker_say', id: created.results[0].id, text: 'Preserve this reply' }] });
    await page.goto(BASE + '/#/editor/' + id);
    const clip = '.clip[data-id="M01"]';
    await page.waitForSelector(clip, { visible: true, timeout: 6000 });
    const doc = () => page.evaluate(() => document.querySelector('.ed-host').__editor.doc);
    await until(() => page.evaluate(() => !!document.querySelector('.ed-frame')?.contentWindow?.READY), 'clipboard fixture player', 7000);
    const initial = await doc();
    const ctrl = async (key, modifier = 'Control') => {
      await page.focus('.ed');
      await page.keyboard.down(modifier);
      try { await page.keyboard.press(key); } finally { await page.keyboard.up(modifier); }
    };
    const clickTime = async (selector, time, button) => {
      const { x, y, seconds } = await page.$eval(selector, (el, t) => {
        const zoom = parseFloat(document.querySelector('.clip[data-id="E002"]').style.left) / 30; // E002 stays at 30s when graphics are cut
        const left = document.querySelector('.tl-inner').getBoundingClientRect().left;
        const row = el.getBoundingClientRect(), x = Math.round(left + t * zoom);
        return { x, y: row.top + row.height / 2, seconds: (x - left) / zoom };
      }, time);
      await page.mouse.click(x, y, { button });
      return seconds;
    };
    const count = async (field, n) => until(async () => (await doc())[field].length === n, field + ' count ' + n, 5000);
    await page.click('.tl-notes .note.span', { button: 'right' });
    await chooseContext('copy note');
    const clicked = await clickTime('.tl-row[data-track="v1"]', 17.2, 'right');
    assert.ok(Math.abs(clicked - await page.evaluate(() => document.querySelector('.ed-host').__editor.t)) > 1);
    await chooseContext('paste');
    await count('notes', 2);
    const note = (await doc()).notes.find(n => n.id !== initial.notes[0].id);
    assert.equal(note.text, 'Check pacing');
    assert.ok(Math.abs(note.start_s - clicked) <= 0.5 / initial.fps + 0.0001);
    assert.ok(Math.abs(note.end_s - note.start_s - 2) < 0.001);
    await ctrl('z');
    await count('notes', 1);
    assert.deepEqual((await doc()).notes, initial.notes);
    await page.click(clip);
    await ctrl('c');
    await clickTime('.tl-ruler', 23, 'left');
    const playhead = await page.evaluate(() => document.querySelector('.ed-host').__editor.t);
    assert.ok(Math.abs(playhead - 23) < 0.1);
    // Check native text shortcuts without reading or writing the operating system clipboard.
    assert.ok(await page.$eval('.tl-tc', input => {
      input.focus();
      return ['c', 'x', 'v'].every(key => input.dispatchEvent(new KeyboardEvent('keydown',
        {key, ctrlKey:true, bubbles:true, cancelable:true})));
    }));
    await ctrl('v');
    await count('clips', initial.clips.length + 1);
    const copied = (await doc()).clips.find(c => !initial.clips.some(original => original.id === c.id));
    assert.equal(copied.track, 'gfx');
    assert.ok(Math.abs(copied.start_s - playhead) < 0.001);
    assert.ok(Math.abs(copied.end_s - copied.start_s - 4) < 0.001);
    await ctrl('z');
    await count('clips', initial.clips.length);
    assert.deepEqual((await doc()).clips, initial.clips);
    await page.click(clip, { button: 'right' });
    await chooseContext('copy clip');
    const frame = await clickTime('.tl-row[data-track="gfx"]', 15.18, 'right');
    await chooseContext('paste');
    await count('clips', initial.clips.length + 1);
    const placed = (await doc()).clips.find(c => !initial.clips.some(o => o.id === c.id));
    assert.equal(placed.track,'gfx');
    assert.ok(Math.abs(placed.start_s - frame) <= 0.5 / initial.fps + 0.0001);
    await ctrl('z');
    await count('clips', initial.clips.length);

    // Cut and paste are separate undo steps. The destination is in the gap,
    // away from both the source selection and the playhead.
    const cutPaste = async (modifier, field, size, row, at, verify) => {
      const total = initial[field].length;
      await ctrl('x', modifier);
      await count(field, total - size);
      const afterCut = (await api('GET', url))[field];
      assert.equal(afterCut.length, total - size);
      const clicked = await clickTime(row, at, 'right');
      await chooseContext('paste');
      await count(field, total);
      const frame = Math.round(clicked * initial.fps) / initial.fps;
      verify((await api('GET', url))[field], frame);
      await ctrl('z');
      await count(field, total - size);
      assert.deepEqual((await api('GET', url))[field], afterCut, 'Undo paste leaves the cut in place');
      await ctrl('z');
      await count(field, total);
      const byId = list => [...list].sort((a, b) => a.id.localeCompare(b.id));
      assert.deepEqual(byId((await api('GET', url))[field]), byId(initial[field]), 'Undo cut restores the originals');
    };
    const span = '.tl-notes .note.span';
    await checkMenu(span, ['Cut note']);
    for (const modifier of ['Control', 'Meta']) {
      await page.click(span);
      await cutPaste(modifier, 'notes', 1, '.tl-row[data-track="v1"]', 19.4, ([moved], frame) => {
        const source = initial.notes[0];
        for (const key of ['id', 'text', 'status', 'thread', 'by', 'created']) assert.deepEqual(moved[key], source[key], key);
        assert.ok(Math.abs(moved.start_s - frame) < 0.001);
        assert.ok(Math.abs(moved.end_s - frame - 2) < 0.001);
      });
    }
    await checkMenu(clip, ['Cut clip']);
    for (const modifier of ['Control', 'Meta']) {
      await page.click(clip);
      const multi = modifier === 'Meta';
      if (multi) {
        await page.keyboard.down('Shift');
        try { await page.click('.clip[data-id="M02"]'); } finally { await page.keyboard.up('Shift'); }
        await checkMenu(clip, ['Cut selected clips']);
      }
      await cutPaste(modifier, 'clips', multi ? 2 : 1, '.tl-row[data-track="gfx"]', multi ? 14 : 18, (clips, frame) => {
        const starts = clips.filter(c => c.track === 'gfx').map(c => c.start_s).sort((a,b) => a - b);
        assert.deepEqual(starts, multi ? [frame, frame + 6] : [8, frame]);
      });
    }
  });
  for (const mode of ['edit', 'simple']) {
    await test(`the editor in ${mode} mode`, async () => {
      await page.goto(`${BASE}/#/editor/${edit}`, { waitUntil: 'domcontentloaded' });
      await until(() => page.evaluate(() => { const f = document.querySelector('.ed-frame'); return !!(f?.contentWindow?.READY && document.querySelector('.ed-host')?.__editor?.doc); }), 'the editor and its player');
      await page.evaluate((m) => { const b = [...document.querySelectorAll('.seg button')].find((x) => x.textContent.trim().toLowerCase() === m); b?.click(); }, mode); await settle();
      await check('editor ' + mode);
    });
  }
  await test('the app\'s drawer in the editor: closed on load; the ☰ at the top bar\'s right end opens the footage over the picture (nothing moves); a drag from it keeps it open; a click elsewhere or Esc closes it', async () => {
    await page.goto(`${BASE}/#/editor/${edit}`, { waitUntil: 'domcontentloaded' }); await until(() => page.evaluate(() => !!document.querySelector('.ed-host')?.__editor?.doc), 'the editor');
    await page.evaluate(() => { const b = [...document.querySelectorAll('.seg button')].find((x) => x.textContent.trim().toLowerCase() === 'edit'); b?.click(); }); await settle();
    const st = () => page.evaluate(() => { const d = document.getElementById('nav'), r = d.getBoundingClientRect(), bar = document.querySelector('.ed-bar').getBoundingClientRect(), tl = document.querySelector('.ed-tl').getBoundingClientRect();
      return { open: document.body.classList.contains('drawer-out'), shown: getComputedStyle(d).visibility === 'visible' && r.left < innerWidth - 10, right: Math.round(innerWidth - r.right), top: Math.round(r.top - bar.bottom), bottom: Math.round(tl.top - r.bottom),
        stage: Math.round(document.querySelector('.ed-stage').getBoundingClientRect().width), side: Math.round(document.querySelector('.ed-side').getBoundingClientRect().width), tl: Math.round(tl.height), items: d.querySelectorAll('.ed-mitem').length, tab: d.querySelector('.drawer-tabs .on')?.textContent }; });
    const s0 = await st(); assert.equal(s0.open, false, 'closed on load'); assert.equal(s0.shown, false);
    const last = await page.evaluate(() => { const bs = [...document.querySelectorAll('#top button')].filter((b) => b.offsetParent); return bs.at(-1).classList.contains('drawer-btn') && !!bs.at(-1).title && !document.querySelector('.ed-drawer-btn, #nav-edge'); });
    assert.ok(last, 'the ☰ is the last button in the top bar, with a tooltip; no editor-only button, no left-edge strip');
    const click = async (sel) => { const r = await page.evaluate((q) => { const b = document.querySelector(q).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, sel); await page.mouse.click(r.x, r.y); };
    await click('.drawer-btn'); await until(async () => { const s = await st(); return s.open && s.shown && s.items === 1 && s.tab === 'Footage'; }, 'the drawer open on the footage with the clip listed', 5000); await sleep(300);
    const s1 = await st(); assert.deepEqual([s1.right, s1.stage, s1.side, s1.tl], [0, s0.stage, s0.side, s0.tl], 'at the right edge, over the picture and the side: nothing moved'); assert.ok(Math.abs(s1.top) <= 1 && Math.abs(s1.bottom) <= 6, 'between the bar and the timeline');
    await check('editor with the footage drawer');
    if (process.env.LAUNCHPAD_SHOT) await page.screenshot({ path: process.env.LAUNCHPAD_SHOT.replace(/(\.png)?$/i, '-drawer.png') });
    // typing in its search field and a drag from its list onto the timeline: it stays open
    await click('#nav .ed-media input'); await page.keyboard.type('clip'); await sleep(400); assert.ok((await st()).open, 'the search field keeps it open');
    const it = await page.evaluate(() => { const b = document.querySelector('.ed-mitem').getBoundingClientRect(); return { x: b.x + 30, y: b.y + b.height / 2 }; }), row = await page.evaluate(() => { const b = document.querySelector('.tl-row[data-track="v1"]').getBoundingClientRect(); return { x: b.x + 300, y: b.y + b.height / 2 }; });
    await page.mouse.move(it.x, it.y); await page.mouse.down(); for (let i = 1; i <= 10; i++) await page.mouse.move(it.x + (row.x - it.x) * i / 10, it.y + (row.y - it.y) * i / 10); await page.mouse.up(); await sleep(300);
    assert.ok((await st()).open, 'a drag that starts in the drawer keeps it open');
    // a click anywhere else closes it; Esc too; the button again too
    await click('.ed-tl .tl-ruler'); await until(async () => !(await st()).open, 'closed by a click on the timeline', 3000);
    await click('.drawer-btn'); await until(async () => (await st()).open, 'open again', 3000); await page.keyboard.press('Escape'); await until(async () => !(await st()).open, 'closed by Esc', 3000);
    await click('.drawer-btn'); await until(async () => (await st()).open, 'open again', 3000); await click('.drawer-btn'); await until(async () => !(await st()).open, 'closed by its button', 3000);
    await click('.drawer-btn'); await until(async () => (await st()).open, 'open again', 3000); await page.reload({ waitUntil: 'domcontentloaded' });
    await until(() => page.evaluate(() => !!document.querySelector('.ed-host')?.__editor?.doc), 'the editor again'); await settle(); assert.equal((await st()).open, false, 'closed again after a reload');
    // Leaving the editor removes the drawer. Project steps are visible directly.
    await page.goto(`${BASE}/#/p/${pid}/package`); await settle();
    assert.equal(await page.$('.drawer-btn'), null);
    await click('.project-tab[href$="/preview"]');
    await until(() => page.evaluate(() => location.hash.endsWith('/preview') && !document.querySelector('.launchpad-menu, .drawer-btn')), 'preview without a drawer');



  });

  await test('the editor with a note and the video step', async () => {
    await page.goto(`${BASE}/#/editor/${edit}`); await until(() => page.evaluate(() => !!document.querySelector('.ed-host')?.__editor?.doc), 'the editor');
    await api('POST', `/api/editor/${edit}/run`, { commands: [{ op: 'marker_add', start_s: 12, end_s: 14, text: 'a note' }] }); await settle();
    await page.evaluate(() => { const b = [...document.querySelectorAll('.seg button')].find((x) => x.textContent.trim().toLowerCase() === 'edit'); b?.click(); }); await settle();
    await page.evaluate(() => document.querySelector('.note')?.click()); await settle();
    await check('editor with a note');
    await page.goto(`${BASE}/#/p/${pid}/video`); await until(() => page.evaluate(() => !!document.querySelector('.ed-host')?.__editor?.doc), 'the video step'); await settle();
    await check('video step');
  });
  await test('the editor bar\'s Export chip shows an outside export: percent, elapsed, time left, fps', async () => {
    fs.writeFileSync(PROGRESS, JSON.stringify({ pid: process.pid, started_at: new Date(Date.now() - 125e3).toISOString(), phase: 'render', total: 18000, video_s: 600, fps_video: 30, done: 4500, fps: 36, left_s: 375, out: 'x.mp4' }));
    await page.goto(`${BASE}/#/editor/${edit}`); const chip = await until(() => page.evaluate(() => { const c = document.querySelector('.ed-xp'); return c && !c.hidden ? c.innerText : null; }), 'the chip', 8000);
    assert.match(chip, /25%/); assert.match(chip, /2:\d\d/); assert.match(chip, /~6:15 left/); assert.match(chip, /36 fps/);
    await check('editor with an outside export'); fs.rmSync(PROGRESS);
  });
  async function checkMenu(selector, expected, absent = []) {
    await page.locator(selector).setTimeout(3500).click({button:'right'});
    await page.waitForSelector('.ed-ctx',{visible:true,timeout:2500});
    const labels = await page.$$eval('.ed-ctx button', rows => rows.map(b=>b.firstElementChild.textContent));
    for (const label of expected) assert.ok(labels.includes(label), selector + ' missing ' + label + ' in ' + labels);
    for (const label of absent) assert.ok(!labels.includes(label), selector + ' unexpectedly offers ' + label);
    await page.keyboard.press('ArrowDown');
    assert.ok(await page.evaluate(()=>document.activeElement.matches('.ed-ctx button:enabled')));
    await page.keyboard.press('Delete');
    await page.keyboard.press('Escape');
    assert.equal(await page.$('.ed-ctx'),null);
  }
  await test('multi-select and move two graphics, save and reopen at the new positions', async () => {
    await page.goto(BASE + '/#/editor/' + edit);
    const graphic = id => '.clip[data-id="' + id + '"]';
    await page.waitForSelector(graphic('M02'), {visible:true,timeout:6000});
    const selected = () => page.$$eval('.clip.sel', list => list.map(x => x.dataset.id).sort());
    const dirty = async expected => until(async () => {
      const label = await page.$eval('.ed-save', el => el.textContent);
      return label === (expected ? 'Save *' : 'Save') && (await api('GET','/api/editor/'+edit)).dirty === expected;
    }, 'matching server and Save button', 5000);
    const toggle = async key => {
      await page.keyboard.down(key);
      try { await page.click(graphic('M02')); } finally { await page.keyboard.up(key); }
    };
    await checkMenu(graphic('E001'),['Split here','Mark clip In and Out'],['Mute clip']);
    await checkMenu(graphic('M01'),['Add note over clip','Delete clip'],['Split here','Mute clip']);
    await page.click(graphic('M01'));
    await toggle('Shift');
    assert.deepEqual(await selected(), ['M01','M02']);
    await checkMenu(graphic('M01'),['Mark selection In and Out','Delete selected clips'],['Delete clip']);
    assert.deepEqual(await selected(), ['M01','M02']);
    await toggle('Control');
    assert.deepEqual(await selected(), ['M01']);
    await toggle('Meta');
    assert.deepEqual(await selected(), ['M01','M02']);
    const read = () => JSON.parse(fs.readFileSync(graphics,'utf8')).entries.map(c=>c.start_s);
    const drag = async () => {
      const b = await page.$eval(graphic('M01'), el => { const r=el.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2]; });
      await page.mouse.move(...b); await page.mouse.down();
      await page.mouse.move(b[0]+ 40, b[1], {steps:8}); await page.mouse.up();
      await dirty(true);
    };
    await drag();
    assert.deepEqual(read(), [2,8]);
    await page.click('.ed-save'); await dirty(false);
    const first = read();
    assert(first[0]>2); assert.equal(first[1]-first[0],6);
    await drag();
    await page.click('.file-btn');
    await page.click('.file-menu [data-command="save"]');
    await dirty(false);
    const saved = read();
    assert(saved[0]>first[0]); assert.equal(saved[1]-saved[0],6);
    await page.reload({waitUntil:'domcontentloaded'});
    await dirty(false);
    const times = await page.evaluate(()=>document.querySelector('.ed-host').__editor.doc.clips.filter(c=>c.track==='gfx').map(c=>c.start_s));
    assert.deepEqual(times,saved);
    await page.click(graphic('M01'));
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
    assert.deepEqual(await selected(),['E001','E002','M01','M02']);
  });
  await test('the sound as clips: drawn per track, selected with its picture, dragged, deleted, undone, rippled; changes in audio-overrides.json', async () => {
    const sedit = (await api('POST', '/api/editor', { videoDir: SOUND.replace(/\\/g, '/') })).id;
    const draft = path.join(DATA, 'recovery', sedit, 'parts', 'animation', 'audio-overrides.json');
    const aov = () => fs.existsSync(draft) ? JSON.parse(fs.readFileSync(draft, 'utf8')) : null;
    await page.goto(`${BASE}/#/editor/${sedit}`, { waitUntil: 'domcontentloaded' });
    await until(() => page.evaluate(() => !!document.querySelector('.ed-host')?.__editor?.doc), 'the editor');
    await page.evaluate(() => { const b = [...document.querySelectorAll('.seg button')].find((x) => x.textContent.trim().toLowerCase() === 'edit'); b?.click(); });
    await until(() => page.evaluate(() => document.querySelectorAll('.clip[data-aid]').length === 5), 'five sound clips on four tracks');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.tl-row[data-track^="a:"]')].map((r) => r.dataset.track + ':' + r.querySelectorAll('.clip[data-aid]').length)), ['a:narration:2', 'a:music:1', 'a:sfx:1', 'a:game:1']);
    await check('editor with sound clips');
    await checkMenu('.clip[data-aid="N-2"]',['Mute clip','Split audio here'],['Copy attributes']);
    await checkMenu('.tl-head[data-track="a:music"]',['Mute track','Solo in preview'],['Lock track']);
    const box = (sel) => page.evaluate((q) => { const el = document.querySelector(q); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);
    // select the game clip: its cut is marked as linked, its panel and handles show
    let b = await box('.clip[data-aid="G-C2"]'); await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2);
    await until(() => page.evaluate(() => document.querySelector('.ed-host').__editor.sel?.id === 'G-C2' && !!document.querySelector('.clip[data-id="C2"].linked') && !!document.querySelector('.clip.sel .gl')), 'the selected sound and its linked cut');
    await check('a selected sound clip');
    if (process.env.LAUNCHPAD_SHOT) { await page.mouse.move(b.x + 20, b.y + 4); await sleep(1500); await page.screenshot({ path: process.env.LAUNCHPAD_SHOT.replace(/(\.png)?$/i, '-sound.png') }); }
    // drag N-2 to the right: a move in audio-overrides.json
    b = await box('.clip[data-aid="N-2"]'); const y = b.y + b.h / 2, x0 = b.x + b.w / 2;
    await page.mouse.move(x0, y); await page.mouse.down(); for (let i = 1; i <= 8; i++) await page.mouse.move(x0 + i * 6, y); await page.mouse.up();
    await until(() => aov()?.clips?.['N-2']?.start_s > 11, 'the move in audio-overrides.json', 8000); const moved = aov().clips['N-2'].start_s;
    await page.keyboard.press('Delete'); await until(() => aov()?.deleted?.includes('N-2'), 'the delete', 8000);
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
    await until(() => aov() && !aov().deleted.includes('N-2') && aov().clips['N-2']?.start_s === moved, 'the undo', 8000);
    // ripple-delete the first cut: every sound track closes the gap with it (sync-lock); the game clip goes with its cut
    b = await box('.clip[data-id="C1"]'); await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2);
    await page.keyboard.down('Shift'); await page.keyboard.press('Delete'); await page.keyboard.up('Shift');
    await until(() => aov()?.deleted?.includes('N-1') && Math.abs(aov().clips['N-2']?.start_s - (moved - 10)) < 1e-6, 'the ripple on the sound', 8000);
    await until(() => page.evaluate(() => { const g = document.querySelector('.ed-host').__editor.doc.audio.clips.find((c) => c.id === 'G-C2'); return g?.start_s === 0; }), 'the game clip with its cut', 8000);
    await until(async () => (await api('GET', `/api/editor/${sedit}`)).audio?.regen?.state === 'ok', 'the clip list made again', 20000);
    assert.equal(fs.existsSync(path.join(SA, 'audio-overrides.json')), false, 'unsaved audio stays in recovery');
    await page.keyboard.down('Control'); await page.keyboard.press('s'); await page.keyboard.up('Control');
    await until(() => fs.existsSync(path.join(SA, 'audio-overrides.json')) && !fs.existsSync(draft), 'explicit Save', 8000);
    assert.equal(JSON.parse(fs.readFileSync(path.join(SA, 'audio-timeline.json'), 'utf8')).tracks[0].clips.some((c) => c.id === 'N-1'), false, 'the generator has the change');
  });
  await test('the hidden fullscreen bar cannot show tooltips; the picture never has one', async () => {
    const r = await page.evaluate(() => { const hud = document.querySelector('.ed-hud'); if (!hud) return { none: true }; const cs = getComputedStyle(hud); return { vis: cs.visibility, pe: cs.pointerEvents, op: cs.opacity, titled: [...hud.querySelectorAll('button')].every((b) => b.title && b.getAttribute('aria-label')) }; });
    if (r.none) return;
    assert.ok(r.titled, 'every bar button has a title and an aria-label');
    assert.ok(r.vis === 'hidden' || r.pe === 'none' || r.op !== '0', `bar hidden but hoverable (visibility ${r.vis}, pointer-events ${r.pe}, opacity ${r.op})`);
  });
  if (process.env.LAUNCHPAD_SHOT) await test('screenshot: the editor with a tooltip showing', async () => {
    await page.goto(`${BASE}/#/editor/${edit}`); await until(() => page.evaluate(() => !!document.querySelector('.ed-host')?.__editor?.doc), 'the editor'); await settle();
    const box = await page.evaluate(() => { const b = document.querySelector('.ed-bar button[title^="Snap"]') || document.querySelector('.ed-bar .icon-btn'); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await page.mouse.move(box.x, box.y); await page.mouse.move(box.x + 1, box.y + 1); await sleep(1800);
    fs.mkdirSync(path.dirname(process.env.LAUNCHPAD_SHOT), { recursive: true }); await page.screenshot({ path: process.env.LAUNCHPAD_SHOT });
  });
  await test('new projects open on empty tracks even after Simple mode and reopen at their chosen size', async () => {
    await page.evaluate(() => {
      const p = JSON.parse(localStorage.getItem('launchpad.prefs') || '{}');
      p.editor = {...p.editor,mode:'simple'};
      localStorage.setItem('launchpad.prefs',JSON.stringify(p));
    });
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector('.file-btn');
    await page.click('.file-btn');
    await page.click('[data-command="new-project"]');
    await page.click('.dialog .format-choice:nth-child(2)');
    await page.click('.dialog button[type="submit"]');
    const inspectEmpty = async () => {
      await page.waitForSelector('.ed-empty-timeline button',{visible:true,timeout:6000});
      await page.waitForSelector('.tl-row',{visible:true,timeout:6000});
      return page.evaluate(() => {
        const {doc,id} = document.querySelector('.ed-host').__editor;
        return [id,doc.width,doc.height,doc.clips.length,doc.audio?.clips?.length||0,
          JSON.parse(localStorage.getItem('launchpad.prefs')).editor.mode];
      });
    };
    const result = await inspectEmpty();
    assert.deepEqual(result,['e_'+new URL(page.url()).hash.split('/')[2],1080,1920,0,0,'simple']);
    const saved = page.waitForResponse(r=>r.url().endsWith('/'+result[0]+'/save'),{timeout:6000});
    await page.click('.file-btn');
    await page.click('[data-command="save"]');
    assert.ok((await saved).ok());
    await page.reload({waitUntil:'domcontentloaded'});
    assert.deepEqual(await inspectEmpty(),result);
  });
  assert.deepEqual(errors, [], 'page errors');
} finally {
  try { await browser?.close(); } catch { /* gone */ }
  for (const p of pids) { try { process.kill(p); } catch { /* ended */ } }
  await sleep(500);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* left for the OS */ }
}
console.log(failed ? `\n${failed} tooltip test${failed === 1 ? '' : 's'} failed.` : `\nAll ${passed} tooltip tests passed.`);
if (failed) process.exitCode = 1;
