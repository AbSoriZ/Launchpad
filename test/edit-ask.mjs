// End to end: the editor's notes reach the AI and come back (lib/edit-ask.mjs through lib/ai.mjs), timed like Ask AI.
// A real app process on the spare port 4495 with scratch data (a scratch workspace video, its plan, graphics plan,
// footage made by ffmpeg when it is there) and a scripted MCP client over the real stdio bridge playing the responder:
// wait_for_request -> edit_command -> wait_for_request with the reply. No AI, no Claude session, nothing on the internet.
//   node test/edit-ask.mjs          (smoke.mjs runs it too)     env: LAUNCHPAD_TEST_PORT (4495), LAUNCHPAD_TEST_TMP
import {testClient} from './local-client.mjs';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import net from 'node:net';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.LAUNCHPAD_TEST_PORT) || 4495;
if (PORT === 4477) throw new Error('Never on 4477: that is the creator\'s app.');
// something else on the port would answer the test's calls with its own data: stop at once instead
const free = await new Promise((res) => { const t = net.createServer().once('error', () => res(false)).once('listening', () => t.close(() => res(true))); t.listen(PORT, '127.0.0.1'); });
if (!free) { console.error(`FAIL  port ${PORT} is in use (another app or test run?): free it, or set LAUNCHPAD_TEST_PORT to another spare port (never 4477)`); process.exit(1); }
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-edit-'));
const DATA = path.join(tmp, 'data'), VIDEO = path.join(tmp, 'Channels', 'Test Channel', 'Videos', 'Scratch Video');
const ENV = { ...process.env, LAUNCHPAD_BUILTIN_AI: 'off', LAUNCHPAD_PORT: String(PORT), LAUNCHPAD_DATA: DATA, LAUNCHPAD_EDITOR_CACHE: path.join(tmp, 'cache'), LAUNCHPAD_TRASH_DIR: path.join(tmp, 'trash') };
const client=testClient(ENV);
const procs = [];
let passed = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (err) { failed++; console.error('FAIL  ' + name + '\n      ' + (err.stack || err).toString().split('\n').slice(0, 5).join('\n      ')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 8000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch { v = null; } if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(10); } };
const api = async (method, url, body) => { const res = await client.request(BASE + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await res.json().catch(() => null); if (!res.ok) throw new Error(`${method} ${url}: ${j?.error || res.status}`); return j; };
const ms = (x) => Math.round(x * 10) / 10 + ' ms';

// ---------- a scratch workspace video ----------
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
write(path.join(DATA, 'settings.json'), { workspaceRoots: [path.join(tmp, 'Channels').replace(/\\/g, '/')] });
write(path.join(VIDEO, 'animation', 'plan.json'), { title: 'Scratch Video', fps: 30, narration: { file: '', duration_s: 60 }, scenes: [{ id: 'S01', start_s: 0, end_s: 60 }],
  cuts: [{ id: 'E001', scene_id: 'S01', start_s: 0, end_s: 5, mode: 'footage', src: 'footage/a.mp4', in_s: 0, speed: 1, fit: 'cover', shows: 'a test pattern' },
    { id: 'E002', scene_id: 'S01', start_s: 5, end_s: 10, mode: 'footage', src: 'footage/b.mp4', in_s: 1, speed: 1, fit: 'cover', shows: 'a colour bar' }] });
write(path.join(VIDEO, 'storyboard', 'edit', 'scratch_motion-graphics-plan_v001.json'), { version: 1, entries: [{ id: 'M01', kind: 'overlay', phrase: 'one', start_s: 2, end_s: 4, dur_s: 2, describe: 'A counter', beats: [], status: 'planned' }] });
const CAT = path.join(tmp, 'Footage', 'Game');
write(path.join(CAT, 'catalog.csv'), 'file,name,type,length,description\r\nchase.mp4,Night chase,Video,0:12,A car chase at night through the city\r\nboss.mp4,Boss fight,Video,1:30,The lava boss fight\r\n');
const ffmpeg = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const clip = (file, src) => spawnSync(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `${src}=size=320x180:rate=10:duration=12`, '-pix_fmt', 'yuv420p', file], { stdio: 'ignore' });
fs.mkdirSync(path.join(VIDEO, 'animation', 'footage'), { recursive: true });
if (ffmpeg) { clip(path.join(VIDEO, 'animation', 'footage', 'a.mp4'), 'testsrc'); clip(path.join(VIDEO, 'animation', 'footage', 'b.mp4'), 'smptebars'); clip(path.join(CAT, 'chase.mp4'), 'testsrc2'); }
else for (const f of [path.join(VIDEO, 'animation', 'footage', 'a.mp4'), path.join(VIDEO, 'animation', 'footage', 'b.mp4'), path.join(CAT, 'chase.mp4')]) write(f, 'not a real video');

// ---------- the app and a scripted MCP client over the real stdio bridge ----------
function startApp() {
  const p = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; });
  p.log = () => log; procs.push(p); return p;
}
function mcpClient(name) {
  const p = spawn(process.execPath, [path.join(ROOT, 'mcp-stdio.mjs')], { cwd: ROOT, env: ENV, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  procs.push(p);
  let buf = '', seq = 0; const waiting = new Map();
  p.stderr.on('data', () => {});
  p.stdout.on('data', (d) => {
    const at = performance.now(); buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const msg = JSON.parse(line); const w = waiting.get(msg.id); if (w) { waiting.delete(msg.id); w({ msg, at }); } }
  });
  const rpc = (method, params) => new Promise((res) => { const id = ++seq; waiting.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const call = async (tool, args = {}) => {
    const { msg, at } = await rpc('tools/call', { name: tool, arguments: args });
    if (msg.error) throw new Error(msg.error.message);
    const text = msg.result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (msg.result.isError) { const e = new Error(text); e.isError = true; throw e; }
    return { text, content: msg.result.content, at };
  };
  const ready = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } }).then(() => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'));
  return { p, call, ready };
}
/** The app's event stream: resolves each 'editor' event for `id` with the time it arrived. */
function events() {
  const ac = new AbortController(), seen = [];
  client.request(BASE + '/api/events', { signal: ac.signal }).then(async (res) => {
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true });
      for (let i; (i = buf.indexOf('\n\n')) >= 0;) { const frame = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.*)$/m.exec(frame)?.[1], data = /^data: (.*)$/m.exec(frame)?.[1]; if (ev) seen.push({ ev, data: data ? JSON.parse(data) : null, at: performance.now() }); } }
  }).catch(() => {});
  return { seen, close: () => ac.abort() };
}
const jobOf = (text) => { const m = /request_id "(er_[\w-]+|r_[\w-]+)"/.exec(text); return m && m[1]; };

let app, R, ev, EDIT;
const timings = {};
try {
  app = startApp();
  await until(() => api('GET', '/api/ping').then((j) => j.ok), 'the app on ' + PORT, 15000);
  ev = events();
  EDIT = (await api('POST', '/api/editor', { videoDir: VIDEO.replace(/\\/g, '/') })).id;
  await api('POST', `/api/editor/${EDIT}/catalog`, { file: path.join(CAT, 'catalog.csv') });
  R = mcpClient('claude-code'); await R.ready;
  const responders = async () => (await api('GET', '/api/state')).mcp.ai.responders.length;
  // the scripted responder loops like a real one: each reply call is also its wait for the next request
  let pending = null;
  const nextJob = () => { const p = pending || R.call('wait_for_request', { wait_seconds: 60 }); pending = null; return p; };
  const answer = (rid, text, result = 'done') => (pending = R.call('wait_for_request', { request_id: rid, answer: text, result, model: 'scripted-test', wait_seconds: 60 }));
  const doc = () => api('GET', '/api/editor/' + EDIT);
  const noteOn = async (id) => (await doc()).notes.find((n) => n.id === id);

  await test('nobody waiting: the request waits in line (the editor says so) and goes to the responder the moment one asks; list_requests and complete_request work too', async () => {
    assert.equal(await responders(), 0);
    const { request } = await api('POST', `/api/editor/${EDIT}/ask`, { ask: 'fix', start_s: 0, end_s: 2 });
    let st = (await api('GET', '/api/state')).mcp.ai; assert.equal(st.edits.find((r) => r.id === request.id).state, 'waiting'); assert.equal(st.queued, 1);
    // it counts like any Ask AI request: in the top bar's badge (a video that is no project), or on its project (the project menu's badge)
    assert.equal((await api('GET', '/api/state')).mcp.editRequestsOutside, 1, 'the top-bar badge counts the waiting note');
    const proj = await api('POST', '/api/projects', { name: 'Badge test', title: 'A title' });
    const own = (await api('POST', '/api/editor', { projectId: proj.id })).id; assert.equal(own, 'e_' + proj.id);
    const { request: onProj } = await api('POST', `/api/editor/${own}/ask`, { ask: 'fix', start_s: 0 });
    const s2 = await api('GET', '/api/state');
    assert.equal(s2.projects.find((x) => x.id === proj.id).openRequests, 1, 'the project menu badge counts its edit\'s waiting note'); assert.equal(s2.mcp.editRequestsOutside, 1);
    await api('POST', `/api/editor/${own}/ask/${onProj.id}/cancel`, {});
    assert.equal((await api('GET', '/api/state')).projects.find((x) => x.id === proj.id).openRequests, 0);
    const list = JSON.parse((await R.call('list_requests')).text); const mine = list.find((x) => x.request_id === request.id);
    assert.equal(mine.kind, 'edit_note'); assert.equal(mine.user_note, 'Fix this range'); assert.match(mine.how_to_answer, /edit_at/);
    const t0 = performance.now(); const job = await nextJob(); timings.queuedToResponder = job.at - t0;
    assert.equal(jobOf(job.text), request.id); assert.match(job.text, /He asked you to fix this range/);
    // an agent that is not the responder can close it like any request: the note gets the reply
    const other = mcpClient('codex'); await other.ready;
    assert.match((await other.call('complete_request', { request_id: request.id, note: 'Nothing was wrong there: the cut lands on the beat.', result: 'done' })).text, /Reply shown on note/);
    st = (await api('GET', '/api/state')).mcp.ai; assert.equal(st.edits.find((r) => r.id === request.id).state, 'done');
    // a deleted note ends its request; cancel leaves the note open
    const { request: r2 } = await api('POST', `/api/editor/${EDIT}/ask`, { ask: 'fix', start_s: 7 });
    await api('POST', `/api/editor/${EDIT}/ask/${r2.id}/cancel`, {});
    assert.equal((await api('GET', '/api/state')).mcp.ai.edits.find((r) => r.id === r2.id).state, 'cancelled');
    const again = (await api('POST', `/api/editor/${EDIT}/ask`, { note: r2.note })).request; assert.notEqual(again.id, r2.id); assert.equal(again.ask, 'fix', 'asked again with the same button');
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_delete', id: r2.note }] });
    await until(async () => (await api('GET', '/api/state')).mcp.ai.edits.find((r) => r.id === again.id)?.state === 'cancelled', 'the request to end');
  });

  await test('a note written on the timeline reaches the waiting responder at once, the reply comes back on the note (Ask AI speed)', async () => {
    const waiting = nextJob();
    await until(async () => (await responders()) === 1, 'the responder waiting');
    // the editor's own flow: M drops an empty note, then the comment is saved (marker_set) — that is the "click"
    const add = await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_add', start_s: 1, end_s: 4, text: '' }] });
    const nid = add.results[0].id;
    const t0 = performance.now();
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_set', id: nid, text: 'E001 runs too long: end it at 3 s and let E002 start there.' }] });
    const job = await waiting;
    timings.clickToResponder = job.at - t0;
    const rid = jobOf(job.text);
    assert.match(rid, /^er_/); assert.match(job.text, /New video edit request/);
    for (const part of ['E001 runs too long', `edit "${EDIT}"`, 'E001 on v1, 0-5 s: footage footage/a.mp4', 'after it: E002 starts 5 s', 'M01 on gfx', 'edit_command', 'replace {clip, src', 'edit_footage']) assert.ok(job.text.includes(part), 'the prompt lacks: ' + part);
    const st = (await api('GET', '/api/state')).mcp.ai.edits.find((r) => r.id === rid);
    assert.equal(st.state, 'working'); assert.equal(st.by, 'claude-code'); assert.equal(st.modelHint, 'sonnet');
    // the responder does it in one edit_command call, then replies
    const tA = performance.now();
    await R.call('edit_command', { edit: EDIT, as: 'claude-code', commands: [{ op: 'trim', clip: 'E001', end_s: 3 }, { op: 'trim', clip: 'E002', start_s: 3 }] });
    const reply = 'Trimmed E001 to end at 3 s and moved E002\'s start to 3 s (its picture stays in step).';
    const tR = performance.now();
    answer(rid, reply);
    const shown = await until(async () => { const n = await noteOn(nid); return n.status === 'done' && n.reply === reply && performance.now(); }, 'the reply on the note');
    timings.replyToShown = shown - tR; timings.roundTrip = shown - t0; timings.agentChange = tR - tA;
    const evt = ev.seen.find((e) => e.ev === 'editor' && e.data?.id === EDIT && e.at >= tR); if (evt) timings.replyToEvent = evt.at - tR;
    const d = await doc();
    assert.equal(d.clips.find((c) => c.id === 'E001').end_s, 3); assert.equal(d.clips.find((c) => c.id === 'E002').start_s, 3);
    assert.equal(d.notes.find((n) => n.id === nid).done_by, 'claude-code');
    const done = (await api('GET', '/api/state')).mcp.ai.edits.find((r) => r.id === rid);
    assert.equal(done.state, 'done'); assert.equal(done.model, 'scripted-test');
    // one Undo takes back the agent's change and reopens the note (the reply joined the agent's step)
    const lastBy = d.lastBy, undoSteps = d.undo;
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'undo' }] });
    const u = await doc();
    assert.equal(u.clips.find((c) => c.id === 'E001').end_s, 5, 'the trim is undone');
    assert.equal(u.notes.find((n) => n.id === nid).status, 'open', 'and the note is open again');
    assert.equal(u.undo, undoSteps - 1); assert.equal(lastBy, 'claude-code');
    assert.ok(!(await api('GET', '/api/state')).mcp.ai.edits.some((r) => r.status === 'open'), 'an undo sends nothing to the agent again');
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'redo' }] });
  });

  await test('Ask AI on its own: the same responder, measured for comparison (a title request)', async () => {
    const p = await api('POST', '/api/projects', { name: 'Baseline', title: 'A working title' });
    const waiting = nextJob();
    await until(async () => (await responders()) === 1, 'the responder waiting');
    const t0 = performance.now();
    await api('POST', `/api/projects/${p.id}/requests`, { kind: 'titles', prompt: '' });
    const job = await waiting; timings.askAiClickToResponder = job.at - t0;
    const rid = jobOf(job.text); assert.match(rid, /^r_/);
    answer(rid, 'A Better Working Title\nThe Other Title');
    await until(async () => (await api('GET', '/api/projects/' + p.id)).suggestions.length === 2, 'the title options');
  });

  await test('"Ask AI" buttons: "Suggest a better clip here" makes the note and the request in one click; the responder swaps the clip from the catalog in two calls', async () => {
    const waiting = nextJob();
    await until(async () => (await responders()) === 1, 'the responder waiting');
    const t0 = performance.now();
    const { request } = await api('POST', `/api/editor/${EDIT}/ask`, { ask: 'clip', start_s: 6, clip: 'E002', text: 'something with a car' });
    const job = await waiting; timings.askButtonToResponder = job.at - t0;
    assert.equal(jobOf(job.text), request.id); assert.equal(request.ask, 'clip');
    assert.match(job.text, /Better clip here \(E002\): something with a car/); assert.match(job.text, /edit_footage/);
    if (ffmpeg) { const fr = await until(async () => (await api('GET', '/api/state')).mcp.ai.edits.find((r) => r.id === request.id)?.frame, 'the still'); assert.ok(fs.existsSync(fr)); }
    const found = JSON.parse((await R.call('edit_footage', { edit: EDIT, q: 'car chase' })).text);
    assert.equal(found.found, 1); const pick = found.items[0]; assert.match(pick.src, /chase\.mp4$/);
    await R.call('edit_command', { edit: EDIT, as: 'claude-code', commands: [{ op: 'replace', clip: 'E002', src: pick.src, in_s: 2, shows: pick.name }] });
    answer(request.id, 'Put the night car chase (from 2 s) in E002.');
    await until(async () => (await doc()).notes.find((n) => n.text.startsWith('Better clip'))?.status === 'done', 'the note resolved');
    const d = await doc(), c = d.clips.find((x) => x.id === 'E002');
    assert.match(c.src, /chase\.mp4$/); assert.equal(c.in_s, 2); assert.equal(c.label, 'Night chase'); assert.equal(c.start_s, 3, 'same place');
    assert.equal(d.notes.find((n) => n.text.startsWith('Better clip')).status, 'done');
    await assert.rejects(R.call('edit_command', { edit: EDIT, commands: [{ op: 'replace', clip: 'E002', src: path.join(tmp, 'elsewhere.mp4') }] }), /outside this video's footage folders/);
  });

  await test('easy edits for an agent: what is at a time (with a still), overlay slots, a transform, split, and undo of only its own step', async () => {
    const at = await R.call('edit_at', { edit: EDIT, at_s: 2.5, frame: ffmpeg });
    const j = JSON.parse(at.content[0].text);
    assert.deepEqual(j.clips.map((c) => c.id).sort(), ['E001', 'M01']); assert.match(j.summary, /after it: E002 starts 3 s/);
    if (ffmpeg) assert.ok(at.content.some((c) => c.type === 'image'), 'a still of the picture');
    const r = JSON.parse((await R.call('edit_command', { edit: EDIT, as: 'Claude', commands: [{ op: 'add', track: 'gfx', start_s: 6, end_s: 8, describe: 'A red arrow at the car', phrase: 'this car' }] })).text);
    const gid = r.results[0].clip; assert.equal(gid, 'M02');
    await api('POST', `/api/editor/${EDIT}/save`, {});
    const plan = JSON.parse(fs.readFileSync(path.join(VIDEO, 'storyboard', 'edit', 'scratch_motion-graphics-plan_v001.json'), 'utf8'));
    assert.deepEqual(plan.entries.map((e) => e.id), ['M01', 'M02']); assert.equal(plan.entries[1].status, 'planned');
    await R.call('edit_command', { edit: EDIT, as: 'Claude', commands: [{ op: 'set', clip: 'E001', fields: { zoom: 1.3, pos: [0.05, 0] } }, { op: 'split', clip: 'E001', at_s: 1.5 }, { op: 'delete', clip: gid }] });
    let d = await doc(); assert.equal(d.clips.find((c) => c.id === 'E001').fields.zoom, 1.3); assert.ok(d.clips.some((c) => c.id === 'E001-b')); assert.ok(!d.clips.some((c) => c.id === gid));
    // his step on top: the agent's undo refuses; once the top step is the agent's, it takes back exactly that
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'set', clip: 'E002', fields: { opacity: 0.9 } }] });
    await assert.rejects(R.call('edit_undo_mine', { edit: EDIT, as: 'Claude' }), /The last step is by Creator/);
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'undo' }] });
    assert.match((await R.call('edit_undo_mine', { edit: EDIT, as: 'Claude' })).text, /Undone: set E001, split E001, delete M02/);
    d = await doc(); assert.ok(!d.clips.some((c) => c.id === 'E001-b')); assert.ok(d.clips.some((c) => c.id === gid));
  });

  await test('he rewrites the note while the agent works: the reply goes on it, the note stays open and his new words go out as a new request', async () => {
    const waiting = nextJob();
    await until(async () => (await responders()) === 1, 'the responder waiting');
    const add = await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_add', start_s: 9, text: 'Zoom in a bit here.' }] });
    const nid = add.results[0].id, rid = jobOf((await waiting).text);
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_set', id: nid, text: 'Zoom in a lot here.' }] });
    const job2 = await answer(rid, 'Zoomed E002 to 1.1.'); pending = null; const n = await noteOn(nid);
    assert.equal(n.status, 'open'); assert.equal(n.reply, 'Zoomed E002 to 1.1.');
    assert.match(job2.text, /Zoom in a lot here/); assert.notEqual(jobOf(job2.text), rid);
    answer(jobOf(job2.text), 'Zoomed E002 to 1.4.');
    await until(async () => (await noteOn(nid)).status === 'done', 'the note resolved');
  });

  await test('"Answer all notes": the open notes go as ONE request; a scripted agent acknowledges, changes and closes each on its thread; his reply reopens a note and sends it back with the conversation; "could not" leaves it open', async () => {
    // nobody waiting: the responder session goes away, so the notes he writes wait in line
    R.p.kill(); pending = null;
    await until(async () => (await responders()) === 0, 'the responder gone');
    const add = await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_add', start_s: 0.5, text: 'E001 is too bright here.' }, { op: 'marker_add', start_s: 6, end_s: 8, text: 'Push in on E002.' }] });
    const [na, nb] = add.results.map((r) => r.id);
    let st = (await api('GET', '/api/state')).mcp.ai;
    const singles = st.edits.filter((r) => r.status === 'open' && [na, nb].includes(r.note)); assert.equal(singles.length, 2, 'each note waits as its own request');
    const open0 = (await doc()).notes.filter((n) => n.status !== 'done' && n.text.trim()).map((n) => n.id);
    const { request: all } = await api('POST', `/api/editor/${EDIT}/ask`, { ask: 'all' });
    assert.equal(all.kind, 'edit_notes'); assert.deepEqual(all.notes, open0); assert.ok(all.notes.includes(na) && all.notes.includes(nb)); assert.equal(all.state, 'waiting');
    st = (await api('GET', '/api/state')).mcp.ai;
    for (const r of singles) assert.equal(st.edits.find((x) => x.id === r.id).status, 'merged', 'the single requests fold into the one');
    assert.equal((await api('POST', `/api/editor/${EDIT}/ask`, { ask: 'all' })).request.id, all.id, 'asked twice: still one request');
    // a new agent session: list_requests shows the batch with each note and its thread; then it takes it as a responder
    const A = mcpClient('claude-code'); await A.ready;
    const listed = JSON.parse((await A.call('list_requests')).text).find((x) => x.request_id === all.id);
    assert.equal(listed.kind, 'edit_notes'); assert.equal(listed.notes.length, all.notes.length); assert.ok(Array.isArray(listed.notes[0].thread)); assert.match(listed.how_to_answer, /Got it: <what you will change>/);
    const t0 = performance.now(); const job = await A.call('wait_for_request', { wait_seconds: 30 }); timings.allQueuedToResponder = job.at - t0;
    assert.equal(jobOf(job.text), all.id);
    for (const part of ['answer all of the creator\'s timeline notes', `${na} at 0:00.50`, 'E001 is too bright here.', `${nb} at 0:06.00 to 0:08.00`, 'Push in on E002.', 'reply_edit_note', 'complete_edit_note', 'Got it: <what you will change>', 'E001 on v1']) assert.ok(job.text.includes(part), 'the batch prompt lacks: ' + part);
    assert.equal((await api('GET', '/api/state')).mcp.ai.edits.find((r) => r.id === all.id).state, 'working');
    // the protocol on each note: "Got it", the change, what it did (complete_edit_note closes it)
    const said = { [na]: ['Got it: I will lower E001\'s opacity a little.', 'Set E001 opacity to 0.8 (0:00 to 0:03, V1).'], [nb]: ['Got it: a slow push-in on E002.', 'Zoomed E002 to 1.2 (0:03 to 0:12, V1).'] };
    const change = { [na]: { op: 'set', clip: 'E001', fields: { opacity: 0.8 } }, [nb]: { op: 'set', clip: 'E002', fields: { zoom: 1.2 } } };
    for (const id of [na, nb]) {
      assert.match((await A.call('reply_edit_note', { edit: EDIT, note_id: id, text: said[id][0], as: 'Claude' })).text, /stays open/);
      assert.equal((await noteOn(id)).status, 'open', 'the acknowledgement does not close it');
      await A.call('edit_command', { edit: EDIT, as: 'Claude', commands: [change[id]] });
      await A.call('complete_edit_note', { edit: EDIT, note_id: id, reply: said[id][1], result: 'done', as: 'Claude' });
    }
    for (const id of [na, nb]) {
      const n = await noteOn(id);
      assert.equal(n.status, 'done'); assert.equal(n.reply, said[id][1]);
      assert.deepEqual(n.thread.map((m) => [m.by, m.text, !!m.done]), [['Claude', said[id][0], false], ['Claude', said[id][1], true]]);
      assert.ok(n.thread.every((m) => m.at), 'each message has its time');
    }
    await api('POST', `/api/editor/${EDIT}/save`, {});
    const notesFile = path.join(VIDEO, 'animation', 'edit-notes.json');
    assert.equal(JSON.parse(fs.readFileSync(notesFile, 'utf8')).notes.find((n) => n.id === na).thread.length, 2, 'the thread is stored with the marker');
    pending = A.call('wait_for_request', { request_id: all.id, answer: 'Handled both notes.', model: 'scripted-test', wait_seconds: 60 });
    await until(async () => (await api('GET', '/api/state')).mcp.ai.edits.find((r) => r.id === all.id)?.state === 'done', 'the batch closed');
    // one Undo takes back the last change and reopens its note (the closing message joined the agent's own step); Redo puts both back
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'undo' }] });
    let d = await doc(); const ub = d.notes.find((n) => n.id === nb);
    assert.equal(d.clips.find((c) => c.id === 'E002').fields?.zoom ?? 1, 1); assert.equal(ub.status, 'open'); assert.deepEqual(ub.thread.map((m) => m.text), [said[nb][0]]);
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'redo' }] });
    d = await doc(); assert.equal(d.clips.find((c) => c.id === 'E002').fields.zoom, 1.2); assert.equal(d.notes.find((n) => n.id === nb).thread.length, 2);
    assert.ok(!(await api('GET', '/api/state')).mcp.ai.edits.some((r) => r.status === 'open'), 'undo and redo send nothing to the agent');
    await assert.rejects(api('POST', `/api/editor/${EDIT}/ask`, { ask: 'all' }), /No open note to answer/);
    // his reply on a closed note: it reopens and goes back to the agent with the whole conversation
    const tR = performance.now();
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_say', id: na, text: 'Still too bright, go further.' }] });
    const back = await pending; pending = null; timings.replyToAgent = back.at - tR;
    assert.match(back.text, /"Answer all notes" closed: 2 of 2 notes done/);
    const rid = jobOf(back.text); assert.notEqual(rid, all.id);
    for (const part of ['The conversation on it so far', `Claude (`, said[na][0], said[na][1], 'He (', 'Still too bright, go further.', '"partly" or "not_done"']) assert.ok(back.text.includes(part), 'the follow-up prompt lacks: ' + part);
    assert.equal((await noteOn(na)).status, 'open');
    // it cannot: its answer goes on the thread and the note stays open
    pending = A.call('wait_for_request', { request_id: rid, answer: 'E001 is already at 0.8; going lower would make it a black frame. A colour grade needs a render.', could_not: true, model: 'scripted-test', wait_seconds: 60 });
    await until(async () => (await noteOn(na)).thread.length === 4, 'the agent\'s answer on the thread');
    const n = await noteOn(na); assert.equal(n.status, 'open'); assert.equal(n.thread.at(-1).by, 'claude-code'); assert.match(n.thread.at(-1).text, /colour grade/);
    assert.equal((await api('GET', '/api/state')).mcp.ai.edits.find((r) => r.id === rid).state, 'declined');
    // a note from before threads: its reply is the agent's first message in list_edit_notes, and his reply keeps it
    await api('POST', `/api/editor/${EDIT}/save`, {});
    const j = JSON.parse(fs.readFileSync(notesFile, 'utf8'));
    j.notes.push({ id: 'N090', start_s: 11, end_s: null, text: 'Old note', status: 'open', reply: 'An old reply.', by: 'Creator', done_by: 'Claude', created: new Date().toISOString() });
    fs.writeFileSync(notesFile, JSON.stringify(j, null, 2));
    const old = JSON.parse((await A.call('list_edit_notes', { edit: EDIT })).text).find((x) => x.note_id === 'N090');
    assert.deepEqual(old.thread.map((m) => [m.by, m.text]), [['Claude', 'An old reply.']]);
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_say', id: 'N090', text: 'And this one?' }] });
    assert.deepEqual((await noteOn('N090')).thread.map((m) => m.text), ['An old reply.', 'And this one?']);
    A.p.kill(); pending = null;
    await until(async () => (await responders()) === 0, 'the responder gone');
  });

  await test('an AI app that is not Claude (codex-mcp-client, no sampling): the note waits for it by name, it finds it with list_requests, talks on the note and closes it under its own name', async () => {
    const C = mcpClient('codex-mcp-client'); await C.ready;
    await until(async () => (await api('GET', '/api/state')).mcp.agents.some((a) => a.name === 'codex-mcp-client'), 'codex-mcp-client connected');
    const add = await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_add', start_s: 4, text: 'Fade E001 out a little before the cut.' }] });
    const nid = add.results[0].id;
    const st = await api('GET', '/api/state'), r = st.mcp.ai.edits.find((x) => x.note === nid && x.status === 'open');
    // what the editor shows from this state: "Waiting for codex-mcp-client" (connected, nothing that answers in seconds)
    assert.equal(r.state, 'waiting'); assert.equal(st.mcp.ai.responders.length, 0); assert.ok(!(st.mcp.ai.samplers || []).some((x) => /codex/.test(x.name)), 'no sampling');
    assert.ok(st.mcp.agents.some((a) => a.name === 'codex-mcp-client'), 'listed by its own name (the pill says "Waiting for" these names)');
    // "Answer my Launchpad requests": the note is in list_requests with the protocol, and nothing in what it reads assumes Claude
    const mine = JSON.parse((await C.call('list_requests')).text).find((x) => x.request_id === r.id);
    assert.equal(mine.kind, 'edit_note'); assert.match(mine.how_to_answer, /Got it/); assert.ok(!/claude|sonnet/i.test(JSON.stringify(mine)), 'the request assumes Claude');
    const tools = await new Promise((res) => { const p = C.p; let buf = ''; const on = (d) => { buf += d; const m = buf.split('\n').find((l) => l.includes('"id":999')); if (m) { p.stdout.off('data', on); res(JSON.parse(m).result.tools); } }; p.stdout.on('data', on); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 999, method: 'tools/list', params: {} }) + '\n'); });
    for (const name of ['list_requests', 'list_edit_notes', 'reply_edit_note', 'complete_edit_note', 'wait_for_request', 'edit_command']) {
      const t = tools.find((x) => x.name === name); assert.ok(t, name); assert.ok(!/claude code|sonnet|anthropic/i.test(t.description), name + ' description assumes Claude');
    }
    // its own name on the thread, from the client (no "as" passed)
    await C.call('reply_edit_note', { edit: EDIT, note_id: nid, text: 'Got it: a short fade at the end of E001.' });
    await C.call('edit_command', { edit: EDIT, commands: [{ op: 'set', clip: 'E001', fields: { opacity: 0.9 } }] });
    await C.call('complete_edit_note', { edit: EDIT, note_id: nid, reply: 'Lowered E001 to 0.9 before the cut (0:00 to 0:03, V1).', result: 'done' });
    const n = await noteOn(nid);
    assert.equal(n.status, 'done'); assert.equal(n.done_by, 'codex-mcp-client');
    assert.deepEqual(n.thread.map((m) => m.by), ['codex-mcp-client', 'codex-mcp-client']);
    assert.match((await C.call('complete_request', { request_id: r.id, note: 'Done.', result: 'done' })).text, /already|Reply shown|resolved/);
    assert.equal((await api('GET', '/api/state')).mcp.ai.edits.find((x) => x.id === r.id).status, 'done');
    C.p.kill();
  });

  await test('a note turns green only when the agent did all of it: result done / partly / not_done, refused without one; his reply opens a done note again', async () => {
    const D = mcpClient('test-agent'); await D.ready;
    const runAs = (by, commands) => api('POST', `/api/editor/${EDIT}/run`, { commands, by });
    const add = async (text = '') => (await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_add', start_s: 30, text }] })).results[0].id;
    const n1 = await add(), n2 = await add(), n3 = await add();
    // no result: refused, nothing changed (HTTP and MCP alike)
    await assert.rejects(runAs('Codex', [{ op: 'marker_done', id: n1, reply: 'Swapped the clip.' }]), /result "done" only when every part of the request was done as asked/);
    await assert.rejects(D.call('complete_edit_note', { edit: EDIT, note_id: n1, reply: 'Swapped the clip.' }), /result/);
    let n = await noteOn(n1); assert.equal(n.status, 'open'); assert.equal(n.result, undefined); assert.ok(!(n.thread || []).length);
    // partly: open, amber, the reason on the note; it waits on him, so it is no longer on the agents' to-do list
    assert.match((await D.call('complete_edit_note', { edit: EDIT, note_id: n1, reply: 'Swapped in more action; no recording shows her laughing.', result: 'partly', as: 'Codex' })).text, /stays open for the creator/);
    n = await noteOn(n1); assert.deepEqual([n.status, n.result, n.result_by, n.reply], ['open', 'partly', 'Codex', 'Swapped in more action; no recording shows her laughing.']); assert.equal(n.thread.at(-1).result, 'partly');
    assert.ok(!JSON.parse((await D.call('list_edit_notes', { edit: EDIT })).text).some((x) => x.note_id === n1), 'not on the agents\' to-do list');
    assert.ok((await api('GET', '/api/editor')).edits.find((e) => e.id === EDIT).openNotes >= 1, 'it still counts as open (waiting on him)');
    // not_done needs its reason; done turns it green
    await assert.rejects(runAs('Codex', [{ op: 'marker_done', id: n2, result: 'not_done', reply: '' }]), /say in reply what is missing/);
    await runAs('Codex', [{ op: 'marker_done', id: n2, result: 'not_done', reply: 'A new voice take is needed for this.' }]); n = await noteOn(n2); assert.deepEqual([n.status, n.result], ['open', 'not_done']);
    await runAs('Codex', [{ op: 'marker_done', id: n3, result: 'done', reply: 'Trimmed E002 to 0:08.' }]); n = await noteOn(n3); assert.deepEqual([n.status, n.result], ['done', undefined]);
    // his reply on a done note opens it again, and on a partly one it goes back to the agents (the result is cleared)
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_say', id: n3, text: 'Not quite, a bit later.' }] }); n = await noteOn(n3); assert.equal(n.status, 'open');
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_say', id: n1, text: 'Then use the bar scene.' }] }); n = await noteOn(n1); assert.deepEqual([n.status, n.result], ['open', undefined]);
    // his own Mark done needs no result
    await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_done', id: n2, reply: (await noteOn(n2)).reply }] }); assert.equal((await noteOn(n2)).status, 'done');
    // an edit request answered without result is refused and stays open; with "not_done" it closes as declined and the note waits on him
    const n4 = await add('Make her laugh here.'), r = (await api('GET', '/api/state')).mcp.ai.edits.find((x) => x.note === n4 && x.status === 'open');
    await assert.rejects(D.call('complete_request', { request_id: r.id, note: 'Done.' }), /result/);
    assert.equal((await api('GET', '/api/state')).mcp.ai.edits.find((x) => x.id === r.id).status, 'open');
    await D.call('complete_request', { request_id: r.id, note: 'No recording shows her laughing.', result: 'not_done' });
    n = await noteOn(n4); assert.deepEqual([n.status, n.result], ['open', 'not_done']); assert.equal((await api('GET', '/api/state')).mcp.ai.edits.find((x) => x.id === r.id).status, 'declined');
    // a note an older Launchpad closed (status done, the stale result left on it): it reads as plain done
    await api('POST', `/api/editor/${EDIT}/save`, {});
    const NF = path.join(VIDEO, 'animation', 'edit-notes.json'), nf = JSON.parse(fs.readFileSync(NF, 'utf8')); Object.assign(nf.notes.find((x) => x.id === n4), { status: 'done', done_by: 'Claude' }); fs.writeFileSync(NF, JSON.stringify(nf, null, 2));
    n = await noteOn(n4); assert.deepEqual([n.status, n.result], ['done', undefined]);
    for (const id of [n1, n2, n3, n4]) await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'marker_delete', id }] });
    const tools = fs.readFileSync(path.join(ROOT, 'lib', 'mcp.mjs'), 'utf8'); assert.match(tools, /required: \['edit', 'note_id', 'reply', 'result'\]/);
  });

  await test('notes ripple with the timeline: a rebuild that inserts time before notes, one that removes the paragraph under a note, a reorder they can\'t follow; Launchpad\'s ripple delete, undo, a drag', async () => {
    // a second scratch video whose plan names a word cue file (paragraphs of words, spaces), rebuilt from outside as a plan script would
    const V2 = path.join(tmp, 'Channels', 'Test Channel', 'Videos', 'Ripple Video'), A2 = path.join(V2, 'animation');
    const put = (paras, spaces, dur) => {
      write(path.join(A2, 'cues.json'), { paragraphs: paras.map(([id, t0, n]) => ({ script_id: id, start_s: t0, end_s: t0 + n, words: Array.from({ length: n }, (_, i) => ({ w: `p${id}w${i}`, s: t0 + i, e: t0 + i + 0.8 })) })), spaces });
      write(path.join(A2, 'plan.json'), { title: 'Ripple Video', fps: 30, narration: { file: '', duration_s: dur }, scenes: [{ id: 'S01', start_s: 0, end_s: dur }], cues: 'cues.json', spaces,
        cuts: paras.map(([id, t0, n]) => ({ id: 'R' + id, scene_id: 'S01', start_s: t0, end_s: t0 + n, mode: 'flat', para: id, word: 0, shows: 'paragraph ' + id })) });
    };
    put([['1', 0, 10], ['2', 10, 10], ['3', 20, 10], ['4', 30, 10]], [], 40);
    const E2 = (await api('POST', '/api/editor', { videoDir: V2.replace(/\\/g, '/') })).id;
    const run = (commands) => api('POST', `/api/editor/${E2}/run`, { commands });
    const add = async (start_s, end_s) => (await run([{ op: 'marker_add', start_s, ...(end_s != null ? { end_s } : {}), text: '' }])).results[0].id;
    const na = await add(15, 17), nb = await add(25), nc = await add(5), nd = await add(33, 36);
    const get = async () => { const d = await api('GET', '/api/editor/' + E2); return { d, at: (id) => d.notes.find((n) => n.id === id) }; };
    const span = (n) => [n.start_s, n.end_s ?? null];
    let { d, at } = await get(); assert.deepEqual(span(at(na)), [15, 17]); assert.equal(d.notesWarning, null);
    // 1. the rebuild puts a 3 s let-play before paragraph 2: every note at or after 0:10 moves +3 s, the one before stays
    await api('POST', `/api/editor/${E2}/save`, {});
    put([['1', 0, 10], ['2', 13, 10], ['3', 23, 10], ['4', 33, 10]], [{ id: 'L1', start_s: 10, end_s: 13 }], 43);
    ({ d, at } = await get());
    assert.deepEqual([span(at(na)), span(at(nb)), span(at(nc)), span(at(nd))], [[18, 20], [28, null], [5, null], [36, 39]]);
    assert.equal(at(na).thread.at(-1).text, 'moved +3 s with an insert at 0:10'); assert.ok(at(na).thread.at(-1).system); assert.ok(!at(nc).thread, 'the note before the insert is left alone');
    assert.equal(d.lastBy, 'Launchpad', 'the move is one undo step');
    ({ d, at } = await get()); assert.deepEqual(span(at(na)), [18, 20], 'reading again moves nothing twice');
    // undo puts the notes back and they stay there; redo moves them again
    await run([{ op: 'undo' }]); ({ at } = await get()); assert.deepEqual(span(at(nd)), [33, 36]);
    await run([{ op: 'redo' }]); ({ at } = await get()); assert.deepEqual(span(at(nd)), [36, 39]);
    // 2. the next rebuild drops paragraph 3 (0:23-0:33): the note inside it goes to where the stretch was and says so, the later one moves back 10 s
    await api('POST', `/api/editor/${E2}/save`, {});
    put([['1', 0, 10], ['2', 13, 10], ['4', 23, 10]], [{ id: 'L1', start_s: 10, end_s: 13 }], 33);
    // a note written after the rebuild (a Launchpad that did not move notes yet) was placed on the new timing: it stays
    await sleep(30); const nf = path.join(A2, 'edit-notes.json'), raw = JSON.parse(fs.readFileSync(nf, 'utf8'));
    raw.notes.push({ id: 'N050', start_s: 30, end_s: null, text: '', status: 'open', reply: '', by: 'Creator', created: new Date().toISOString() }); fs.writeFileSync(nf, JSON.stringify(raw, null, 2));
    ({ d, at } = await get()); assert.equal(at('N050').start_s, 30, 'placed on the new timing: not moved');
    assert.deepEqual([span(at(na)), span(at(nb)), span(at(nd))], [[18, 20], [23, null], [26, 29]]);
    assert.equal(at(nb).moved, 'its stretch was removed'); assert.match(at(nb).thread.at(-1).text, /^its stretch was removed: now at 0:23/); assert.ok(!at(nd).moved);
    // dragging it puts it again: no more flag
    await run([{ op: 'marker_set', id: nb, start_s: 24 }]); ({ at } = await get()); assert.equal(at(nb).moved, undefined); assert.equal(at(nb).start_s, 24);
    // 3. Launchpad's own ripple delete sends the shift with its clip moves: 2 s gone at 0:01, one undo step with them
    const r = await run([{ op: 'notes_ripple', at_s: 1, len_s: -2 }]); assert.deepEqual(r.results[0].moved.sort(), [na, nb, nc, nd, 'N050'].sort());
    ({ at } = await get()); assert.deepEqual([span(at(nc)), span(at(na))], [[3, null], [16, 18]]);
    await run([{ op: 'undo' }]); ({ at } = await get()); assert.deepEqual([span(at(nc)), span(at(na))], [[5, null], [18, 20]]);
    // 4. a rebuild that swaps paragraphs: the map runs backwards, nothing moves, one warning until he says he checked
    await api('POST', `/api/editor/${E2}/save`, {});
    put([['1', 0, 10], ['4', 13, 10], ['2', 23, 10]], [{ id: 'L1', start_s: 10, end_s: 13 }], 33);
    ({ d, at } = await get()); assert.deepEqual([span(at(na)), span(at(nd))], [[18, 20], [26, 29]]); assert.match(d.notesWarning, /can't follow/);
    await run([{ op: 'notes_checked' }]); ({ d } = await get()); assert.equal(d.notesWarning, null);
    // 5. a plan without word or space ids changed from outside: no guess, the warning
    await api('POST', `/api/editor/${EDIT}/save`, {});
    const p1 = JSON.parse(fs.readFileSync(path.join(VIDEO, 'animation', 'plan.json'), 'utf8'));
    if ((await api('GET', '/api/editor/' + EDIT)).notes.length) { p1.title = 'Scratch Video, rebuilt'; write(path.join(VIDEO, 'animation', 'plan.json'), p1); assert.match((await api('GET', '/api/editor/' + EDIT)).notesWarning, /no narration word or space ids/); await api('POST', `/api/editor/${EDIT}/run`, { commands: [{ op: 'notes_checked' }] }); }
    // agents' messages still land
    await run([{ op: 'marker_say', id: na, text: 'Still here.' }]); ({ at } = await get()); assert.equal(at(na).thread.at(-1).text, 'Still here.');
    const host = fs.readFileSync(path.join(ROOT, 'public', 'js', 'editor.js'), 'utf8');
    assert.match(host, /op: 'ripple', edits/, 'ripple delete sends one ripple: clips, sound and notes'); assert.match(host, /mode: 'ripple'/, 'ripple trims (Q / W, the ripple tool) too'); assert.match(host, /ed-note-warn/, 'the warning chip'); assert.match(host, /n\.moved/, 'the moved flag on a note');
  });

  await test('the editor page carries the AI state in the words of every Ask AI (chip, buttons, the pill on each note, Answer all, threads), no tooltip on the picture', async () => {
    const js = await (await client.request(BASE + '/js/editor-ai.js')).text();
    for (const part of ['No AI connected', 'Nobody can answer this right now', 'Waiting for ${who()}', 'Sending to ${w.name}…', 'Tell your assistant: ', 'Answer my Launchpad requests.', 'Ask AI to fix this range', 'Suggest a better clip here', 'is working', 'export function answerAll', 'export function noteThread', 'Answer all', 'Show all', "op: 'marker_say'"]) assert.ok(js.includes(part), 'editor-ai.js lacks ' + part);
    // the notes speak like every other Ask AI: no responder words or prompt
    assert.ok(!/No responder|responderHint|Copy responder prompt|until a responder|responder session|ai-help\.js/.test(js), 'editor-ai.js still talks about responders');
    // the steps' own Ask AI keeps its compact hint
    const help = await (await client.request(BASE + '/js/ai-help.js')).text();
    for (const part of ['Copy responder prompt', 'claude --model sonnet', 'Luna']) assert.ok(help.includes(part), 'ai-help.js lacks ' + part);
    assert.ok(!/responder-help|Start a responder for/.test(js), 'the editor still writes the responder prompt out as a paragraph');
    const steps = fs.readFileSync(path.join(ROOT, 'public', 'js', 'steps.js'), 'utf8');
    assert.match(steps, /from '\.\/ai-help\.js'/, 'the other steps\' Ask AI uses the same hint');
    assert.ok(!steps.includes('Start a responder for answers'), 'steps.js still writes the responder prompt out as a paragraph');
    const host = fs.readFileSync(path.join(ROOT, 'public', 'js', 'editor.js'), 'utf8');
    assert.match(host, /from '\.\/editor-ai\.js'/, 'the editor mounts it');
    assert.match(host, /answerAll\(id, d\.notes\)/, 'the Notes header has "Answer all"'); assert.match(host, /noteThread\(id, n\)/, 'each note shows its conversation');
    assert.ok(!host.includes("p.ed-reply"), 'the old one-line reply is replaced by the thread');
    assert.match(host, /\$shield = h\('div\.ed-shield', \{ onclick/, 'no native tooltip on the picture');
  });
} finally {
  ev?.close();
  for (const p of procs) { try { p.kill(); } catch { /* gone */ } }
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a process still holds a file: left for the OS */ }
}
const t = timings;
console.log(`\nTimings on port ${PORT} (scratch data, scripted responder over the stdio bridge):`);
if (t.clickToResponder != null) console.log(`  note saved -> responder has the prompt: ${ms(t.clickToResponder)}   (Ask AI Generate -> responder: ${t.askAiClickToResponder != null ? ms(t.askAiClickToResponder) : 'n/a'})`);
if (t.askButtonToResponder != null) console.log(`  "Ask AI" button -> responder: ${ms(t.askButtonToResponder)}   queued request -> a responder that asks: ${t.queuedToResponder != null ? ms(t.queuedToResponder) : 'n/a'}`);
if (t.allQueuedToResponder != null) console.log(`  "Answer all" waiting -> a responder that asks: ${ms(t.allQueuedToResponder)}   his reply on a thread -> the agent has it: ${t.replyToAgent != null ? ms(t.replyToAgent) : 'n/a'}`);
if (t.replyToShown != null) console.log(`  reply sent -> shown on the note: ${ms(t.replyToShown)}${t.replyToEvent != null ? ` (the editor's event after ${ms(t.replyToEvent)})` : ''}   note saved -> reply shown (scripted agent, ${ms(t.agentChange)} on its edit): ${ms(t.roundTrip)}`);
console.log(failed ? `\n${failed} edit-request test${failed === 1 ? '' : 's'} failed.` : `\nAll ${passed} edit-request tests passed.`);
if (failed) { if (app) console.error('--- app log ---\n' + app.log().slice(-3000)); process.exitCode = 1; }
