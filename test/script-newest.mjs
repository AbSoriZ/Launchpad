// An open script page hears about a newer version saved beside its file, on a spare port with a scratch profile.
//   node test/script-newest.mjs        env: LAUNCHPAD_TEST_PORT (4499), KEEP=1 leaves the app up and prints a sign-in link
import { testClient } from './local-client.mjs';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.LAUNCHPAD_TEST_PORT) || 4499, BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-script-'));
const video = path.join(tmp, 'Channels', 'Test Channel', 'Videos', 'Demo'), dir = path.join(video, 'script'), data = path.join(tmp, 'data');
const file = (v) => path.join(dir, `demo_en_script_v00${v}.md`), save = (v) => fs.writeFileSync(file(v), `# Demo\n\n## Intro\n\nThis is version ${v}.\n`);
fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(data); save(1); save(2);
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ workspaceRoots: [path.join(tmp, 'Channels').replace(/\\/g, '/')] }));
const env = { ...process.env, LAUNCHPAD_PORT: String(PORT), LAUNCHPAD_DATA: data, LAUNCHPAD_BUILTIN_AI: 'off', LAUNCHPAD_EDITOR_CACHE: path.join(tmp, 'cache') };
const client = testClient(env), app = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env, stdio: 'ignore', windowsHide: true });
const until = async (fn, what) => { for (const end = Date.now() + 15000; Date.now() < end;) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 100)); } throw new Error('timed out: ' + what); };
let ws;
try {
  await until(async () => (await client.request(BASE + '/api/app/about')).ok, 'the app starts');
  const r = await client.request(BASE + '/api/workspace/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ videoDir: video }) });
  const made = await r.json(); assert.ok(r.ok, JSON.stringify(made));
  const id = made.project?.id || made.id;
  const project = async () => (await client.request(`${BASE}/api/projects/${id}`)).json();
  const signIn = await fetch(client.launch(), { redirect: 'manual' });
  const seen = [];
  ws = new WebSocket(`ws://127.0.0.1:${PORT}/live?project=${id}&file=demo_en_script_v002.md`, { headers: { cookie: signIn.headers.get('set-cookie').split(';')[0], origin: BASE } });
  ws.on('message', (d) => { const t = d.toString('utf8'), i = t.indexOf('{"t":"files"'); if (i >= 0) seen.push(JSON.parse(t.slice(i))); });
  const newest = (n) => until(() => seen.at(-1)?.newest === `demo_en_script_v00${n}.md`, `the page hears of v00${n}`);
  await newest(2); console.log('  ok  a page that connects gets the file list');
  save(5); await newest(5);
  assert.equal(seen.at(-1).files.length, 3); console.log('  ok  a newer version saved by another program is announced');
  await until(async () => { const p = await project(); return JSON.stringify(p).includes('This is version 5.'); }, 'the project copy'); console.log('  ok  the project copy follows the newest version');
  if (process.env.KEEP) { console.log(JSON.stringify({ id, dir, link: client.launch(), page: `${BASE}/#/p/${id}/script` })); await new Promise((res) => process.once('SIGTERM', res)); }
} finally { ws?.close(); app.kill(); if (!process.env.KEEP) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); }
