// Preview: right-click on a real YouTube video opens it or copies its link. Drawn by the real WebKit page of the Mac app, against an app on a spare port with
// scratch data, a faked YouTube and a stand-in for the system's "open", so nothing leaves this computer and no browser opens.
//   node test/preview-links.mjs        env: LAUNCHPAD_TEST_PORT (4496), LAUNCHPAD_TEST_TMP
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testClient } from './local-client.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), app = path.join(ROOT, 'launcher', 'mac', 'LaunchpadWindow');
if (process.platform !== 'darwin' || !fs.existsSync(app)) { console.log('  --  skipped: needs the Mac app window (WebKit)'); process.exit(0); }
const PORT = Number(process.env.LAUNCHPAD_TEST_PORT) || 4496, BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'lp-links-')), bin = path.join(tmp, 'bin'), opened = path.join(tmp, 'opened.txt'), fake = path.join(tmp, 'fake.mjs');
fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'open'), '#!/bin/sh\necho "$@" >> "$OPENED"\n', { mode: 0o755 });
fs.writeFileSync(fake, `const video = (n) => ({ videoRenderer: { videoId: 'AAAAAAAAAA' + n, title: { simpleText: 'Video ' + n }, ownerText: { simpleText: 'Channel' }, lengthText: { simpleText: '1:02' } } });
globalThis.fetch = async (url) => String(url).includes('/youtubei/') ? Response.json({ list: [1, 2, 3, 4].map(video) }) : new Response('', { status: 404 });`);
const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, OPENED: opened, LAUNCHPAD_PORT: String(PORT), LAUNCHPAD_DATA: path.join(tmp, 'data'), LAUNCHPAD_BUILTIN_AI: 'off', LAUNCHPAD_TRASH_DIR: path.join(tmp, 'trash') };
for (const k of ['LAUNCHPAD_RESTARTING', 'LAUNCHPAD_ADOPT_WINDOW', 'LAUNCHPAD_RESTART_NOTE']) delete env[k];
const server = spawn(process.execPath, ['--import', pathToFileURL(fake).href, path.join(ROOT, 'server.mjs')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'] });
let browser;
try {
  await new Promise((ok, no) => { let s = ''; server.stdout.on('data', (d) => { if ((s += d).includes('is running')) ok(); }); server.once('exit', () => no(new Error('the test app ended'))); });
  const client = testClient(env), api = async (url, body) => { const r = await client.request(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), j = await r.json(); assert.ok(r.ok, url + ': ' + j.error); return j; };
  const made = await api('/api/projects', { name: 'Links' }), id = made.id || made.project.id;
  await api(`/api/projects/${id}/youtube-search`, { q: 'anything' });
  browser = await createRequire(import.meta.url)('../canvas-player/tools/webkit-driver.cjs').launch({ executablePath: app });
  const page = await browser.newPage(); await page.goto(client.launch());
  await page.goto(`${BASE}/?preview#/p/${id}/preview`);   // signed in now; opened there directly, so the app's own start cannot change the page afterwards
  await page.waitForFunction('document.querySelector(".mock-card[data-vid]")', { timeout: 15000 });
  // WebKit keeps the page's settings between runs on the same port: an earlier run ended on Suggested
  await page.evaluate(() => [...document.querySelectorAll('.pv-bar button')].find((b) => b.textContent === 'Home').click());
  await page.waitForFunction('document.querySelectorAll(".mock-card[data-vid]").length === 4', { timeout: 15000 });
  const press = (selector) => page.evaluate((s) => {
    const el = document.querySelector(s), r = el.getBoundingClientRect(), at = { bubbles: true, cancelable: true, button: 2, clientX: r.x + 5, clientY: r.y + 5 };
    const kept = el.dispatchEvent(new MouseEvent('mousedown', at)), native = el.dispatchEvent(new MouseEvent('contextmenu', at));
    return { kept, native, items: [...document.querySelectorAll('.popover .menu-item')].map((b) => b.textContent) };
  }, selector);
  const choose = (n) => page.evaluate((i) => { document.querySelectorAll('.popover .menu-item')[i].click(); return document.querySelectorAll('.popover').length; }, n);
  const ITEMS = ['Open on YouTube', 'Copy link'], third = '.mock-card[data-vid=AAAAAAAAAA3] .mock-title';

  assert.deepEqual(await press(third), { kept: false, native: false, items: ITEMS });
  assert.equal(await choose(0), 0, 'the menu closes');
  for (let i = 0; i < 50 && !fs.existsSync(opened); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readFileSync(opened, 'utf8'), 'https://youtu.be/AAAAAAAAAA3\n');
  console.log('  ok  right-click on a result opens that video in the browser');

  await page.evaluate(() => { window.copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.copied.push(t); } } }); });
  await press(third); await choose(1);
  assert.deepEqual(await page.evaluate(() => window.copied), ['https://www.youtube.com/watch?v=AAAAAAAAAA3']);
  console.log('  ok  Copy link gives the address of that video');

  assert.deepEqual(await press('.mock-draft .mock-title'), { kept: true, native: true, items: [] }, 'your own video is not on YouTube');
  assert.equal((await press('.mock-search input')).native, true, 'the search box keeps its own menu');
  await page.evaluate(() => [...document.querySelectorAll('.pv-bar button')].find((b) => b.textContent === 'Suggested').click());
  await page.waitForFunction('document.querySelector(".mock-player")');
  assert.deepEqual((await press('.mock-player')).items, ITEMS); await choose(1);
  assert.match((await page.evaluate(() => window.copied)).at(-1), /watch\?v=AAAAAAAAAA\d$/);
  console.log('  ok  the video being watched has the menu too; your own video and the search box do not');

  assert.equal((await client.request(BASE + '/api/youtube/not-a-real-id/open', { method: 'POST' })).status, 404);
  assert.equal((await fetch(BASE + '/api/youtube/AAAAAAAAAA1/open', { method: 'POST' })).ok, false, 'only the app itself opens links');
  assert.equal(fs.readFileSync(opened, 'utf8').trim().split('\n').length, 1);
  console.log('  ok  only video ids, and only from the app window');
} finally { await browser?.close(); server.kill(); await new Promise((r) => (server.exitCode != null || server.signalCode ? r() : server.once('exit', r))); fs.rmSync(tmp, { recursive: true, force: true }); }
