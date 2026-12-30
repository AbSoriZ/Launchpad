// Offline smoke test: storage, checks, workspace import and every MCP method. Sends nothing to the internet.
// Runs against a throwaway data folder:  node test/smoke.mjs
import os from 'node:os';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-test-'));
process.env.LAUNCHPAD_DATA = tmp;
// Offline MCP tests must never send commands to a user's open editor.
// Hold a private loopback port and drop connections to exercise the offline path.
const offline = net.createServer(socket => socket.destroy());
await new Promise((resolve,reject) => offline.once('error',reject).listen(0,'127.0.0.1',resolve));
offline.unref();
process.env.LAUNCHPAD_PORT = String(offline.address().port);
process.env.LAUNCHPAD_TRASH_DIR = path.join(tmp, 'trash');   // replaced script copies go here, never into the real Recycle Bin

process.env.LAUNCHPAD_BUILTIN_AI = 'off';   // never start Claude Code or OpenCode: a real run would use the creator's plan

const store = await import('../lib/store.mjs');
assert.deepEqual(store.getSettings().workspaceRoots, []);

assert.equal((await import('../lib/access.mjs')).accessStatus().stdio, 'full');
const act = await import('../lib/actions.mjs');
const ws = await import('../lib/workspace.mjs');
const { handleMessage, toolNames } = await import('../lib/mcp.mjs');
const A = await import('../shared/analyze.mjs');
const F = await import('../shared/format.mjs');

/** A real (single-colour) PNG of the given size, built without any image library. */
function makePng(w, h) {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0); return Buffer.concat([len, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3, 0x55); row[0] = 0;
  const pixels = Buffer.concat(Array.from({ length: h }, (_, y) => { const r = Buffer.from(row); r[1 + ((y * 7) % (w * 3))] = y % 251; return r; }));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (err) { console.error('FAIL  ' + name + '\n      ' + (err.stack || err).toString().split('\n').slice(0, 4).join('\n      ')); process.exitCode = 1; } };
let rpcId = 0;
const rpc = async (method, params) => { const r = await handleMessage({ jsonrpc: '2.0', id: ++rpcId, method, params }, {}); if (r.error) throw new Error(r.error.message); return r.result; };
const call = async (name, args = {}) => { const r = await rpc('tools/call', { name, arguments: args }); const t = r.content.find((c) => c.type === 'text')?.text || ''; if (r.isError) throw new Error(t); try { return JSON.parse(t); } catch { return t; } };

await test('format helpers', () => {
  assert.equal(F.compactNumber(999), '999'); assert.equal(F.compactNumber(1234), '1.2K'); assert.equal(F.compactNumber(15300), '15K');
  assert.equal(F.compactNumber(999999), '999K'); assert.equal(F.compactNumber(2400000), '2.4M');
  assert.equal(F.formatDuration(754), '12:34'); assert.equal(F.formatDuration(3723), '1:02:03');
  assert.equal(F.parseDuration('PT1H2M3S'), 3723); assert.equal(F.parseDuration('12:34'), 754); assert.equal(F.parseDuration('abc'), null);
  assert.equal(F.formatAge(Date.now() - 3 * 86400e3), '3 days ago'); assert.equal(F.formatAge(Date.now() - 400 * 86400e3), '1 year ago');

});

await test('title checks', () => {
  assert.equal(A.analyzeTitle('').checks[0].level, 'bad');
  assert.ok(!A.analyzeTitle('x'.repeat(101)).checks.some(c => c.level === 'bad'));
  assert.ok(A.analyzeTitle('THIS IS A VERY LOUD TITLE ABOUT GAMES').checks.some((c) => c.id === 'title-caps'));
  assert.ok(A.analyzeTitle('Why Elden Ring works', { keyword: 'elden ring' }).checks.some((c) => c.id === 'title-keyword' && c.level === 'ok'));
  assert.ok(A.analyzeTitle('A game about dying', { keyword: 'elden ring' }).checks.some((c) => c.id === 'title-keyword' && c.level === 'warn'));
  assert.ok(!A.analyzeTitle('a < b').checks.some(c => c.level === 'bad'));
});

await test('description, tags and chapter checks', () => {
  const chapters = A.parseChapters('0:00 Intro\n0:31 First\n2:43 - Second\n1:02:03 Finale');
  assert.deepEqual(chapters.map((c) => c.t), [0, 31, 163, 3723]);
  assert.ok(A.analyzeChapters(chapters, 4000).checks[0].level === 'ok');
  assert.ok(A.analyzeChapters([{ t: 5, title: 'a' }, { t: 9, title: 'b' }],100).checks.every(c => c.level !== 'bad'));
  assert.ok(A.analyzeChapters([{ t: 5, title: 'a' }, { t: 4, title: 'b' }],100).checks.some(c => c.id === 'ch-order'));

  assert.equal(A.chaptersToText([{ t: 0, title: 'Intro' }, { t: 3723, title: 'End' }]), '0:00:00 Intro\n1:02:03 End');
  assert.equal(A.tagsCharCount(['elden ring', 'souls']), 'elden ring, souls'.length);
  assert.ok(!A.analyzeTags(Array.from({ length: 60 }, (_, i) => 'some tag ' + i)).checks.some(c => c.level === 'bad'));

  const d = A.analyzeDescription('Short.\n\n#a #b', { chapters });
  assert.ok(d.checks.some((c) => c.id === 'desc-chapters-missing')); assert.equal(d.hashtags.length, 2);
  assert.ok(A.analyzeThumbnail({ w: 1280, h: 720, bytes: 500000, type: 'image/png' }).checks.every((c) => c.level === 'ok'));
  assert.ok(A.analyzeThumbnail({ w: 600, h: 600, bytes: 3e6, type: 'image/webp' }).checks.some(c => c.id === 'th-ratio' && c.level === 'warn'));
});

await test('Format selection needs no destination or account', () => {
  for (const f of F.videoFormats) {
    assert.deepEqual(F.formatSelection({videoFormat:f.id}), {videoFormat:f.id,platforms:[]});
    assert.equal(F.videoFormat(f.id).width, f.width);
  }
});

let projectId;
await test('project lifecycle and thumbnails', () => {
  const p = store.createProject({ name: 'Test video', title: 'My first title' }); projectId = p.id;
  assert.equal(store.getProject(p.id).title, 'My first title');
  store.patchProject(p.id, { tags: ['one', 'two'], id: 'hacked' });
  assert.equal(store.getProject(p.id).id, p.id); assert.deepEqual(store.getProject(p.id).tags, ['one', 'two']);
  const header = Buffer.alloc(33); header.writeUInt32BE(0x89504e47, 0); header.writeUInt32BE(1280, 16); header.writeUInt32BE(720, 20);
  assert.throws(() => store.addThumbnail(p.id, { buffer: header, filename: 'cut-off.png' }), /not a PNG/);   // a header alone is not a picture
  const { thumbnail } = store.addThumbnail(p.id, { buffer: makePng(1280, 720), filename: 'a.png' });
  assert.equal(thumbnail.w, 1280); assert.equal(thumbnail.label, 'A'); assert.equal(store.getProject(p.id).activeThumb, thumbnail.id);
  assert.throws(() => store.addThumbnail(p.id, { buffer: Buffer.from('not an image') }));
  assert.throws(() => store.getProject('../../etc'));
  assert.throws(() => store.removeThumbnail(p.id, 't_missing'), /No such thumbnail/);
});

await test('thumbnail letters never repeat', () => {
  const p = store.createProject({ name: 'Letters' }); const png = () => makePng(64, 36);
  const add = (label) => store.addThumbnail(p.id, { buffer: png(), filename: 'x.png', label }).thumbnail;
  const [, b] = [add(), add(), add()];                       // A B C
  store.removeThumbnail(p.id, b.id); add(); add();           // B freed: the next two get B and D, never a second C
  add('A');                                                  // an upload asking for a taken letter gets a free one
  const labels = store.getProject(p.id).thumbnails.map((t) => t.label);
  assert.equal(new Set(labels).size, labels.length, 'duplicate letters: ' + labels.join(' '));
  assert.deepEqual(labels, ['A', 'C', 'B', 'D', 'E']);
});

await test('MCP: add a thumbnail to an existing project and choose it', async () => {
  const image = ws.scanWorkspace().channels.flatMap((c) => c.videos).flatMap((v) => v.thumbs)[0]?.path;
  if (!image) return console.log('      (no workspace images on this PC)');
  const p = store.createProject({ name: 'Thumb tools' });
  store.addThumbnail(p.id, { buffer: png(), filename: 'x.png' });                                   // A, chosen by itself
  const b = await call('add_thumbnail', { project_id: p.id, file: image });
  assert.equal(b.added, true); assert.equal(b.label, 'B'); assert.equal(b.chosen, false);           // adding alone chooses nothing
  const again = await call('add_thumbnail', { project_id: p.id, file: image, use: true });
  assert.equal(again.added, false); assert.equal(again.chosen, true); assert.equal(store.getProject(p.id).thumbnails.length, 2);
  await call('use_thumbnail', { project_id: p.id, label: 'a' });
  const now = store.getProject(p.id); assert.equal(now.activeThumb, now.thumbnails[0].id);
  await assert.rejects(call('use_thumbnail', { project_id: p.id, label: 'Z' }), /No thumbnail labelled/);
  await assert.rejects(call('add_thumbnail', { project_id: p.id, file: 'C:/Windows/win.ini' }), /inside the workspace/);
  assert.equal(store.getProject(p.id).thumbnails.length, 2);
});

await test('MCP: remove a thumbnail, but never the chosen one', async () => {
  const p = store.createProject({ name: 'Thumb cleanup' });
  for (let i = 0; i < 3; i++) store.addThumbnail(p.id, { buffer: makePng(64, 36), filename: 'x.png' });   // A B C, A chosen
  await assert.rejects(call('remove_thumbnail', { project_id: p.id, label: 'A' }), /chosen one/);
  await assert.rejects(call('remove_thumbnail', { project_id: p.id, label: 'Z' }), /No thumbnail labelled/);
  assert.deepEqual(await call('remove_thumbnail', { project_id: p.id, label: 'b' }), { removed: 'B', left: ['A', 'C'], chosen: 'A' });
  assert.deepEqual(store.getProject(p.id).thumbnails.map((t) => t.label), ['A', 'C']);
});

await test('wrong input cannot break or leak a project', async () => {
  const before = store.getProject(projectId);
  // A crafted thumbnail entry must not replace the real one (it used to let get_thumbnail read any file).
  store.patchProject(projectId, { thumbnails: [{ id: 't_x', label: 'A', file: '../../settings.json', w: 1, h: 1, bytes: 1, type: 'image/png' }], activeThumb: 't_x' });
  let p = store.getProject(projectId);
  assert.deepEqual(p.thumbnails.map((t) => t.file), before.thumbnails.map((t) => t.file)); assert.equal(p.activeThumb, before.activeThumb);
  const shown = await rpc('tools/call', { name: 'get_thumbnail', arguments: { project_id: projectId } });
  assert.ok(!shown.isError); assert.equal(shown.content.find((c) => c.type === 'image').mimeType, 'image/png');
  // Wrong types are coerced or dropped, never stored as they came.
  store.patchProject(projectId, { title: 5, tags: 'a, b', chapters: 'x', durationSec: 'abc', name: 123, checklist: 'yes', idea: null });
  p = store.getProject(projectId);
  assert.equal(p.title, '5'); assert.deepEqual(p.tags, ['a', 'b']); assert.deepEqual(p.chapters, []); assert.equal(p.durationSec, null); assert.equal(p.name, '123'); assert.equal(typeof p.checklist, 'object'); assert.equal(typeof p.idea.topic, 'string');
  store.patchProject(projectId, { title: before.title, tags: before.tags, name: before.name });
  // MCP: a wrong call gets a clear refusal and changes nothing.
  await assert.rejects(call('create_project', {}), /name is required/);
  await assert.rejects(call('suggest', { project_id: projectId, kind: 'title', items: [{ value: { a: 1 } }] }), /must be text/);
  await assert.rejects(call('suggest', { project_id: projectId, kind: 'title', items: [{ value: 'Good one' }], request_id: 'r_missing' }), /No request/);
  await assert.rejects(call('update_project', { project_id: projectId, chapters: [{ title: 'no time' }] }), /time is required/);
  await assert.rejects(call('update_project', { project_id: projectId, duration: 'abc' }), /duration must look like/);
  await assert.rejects(call('update_project', { project_id: projectId, tags: [1, null, {}] }), /must be a string|is empty/);
  await assert.rejects(call('add_feedback', { project_id: projectId, target: 'nonsense', text: 'x' }), /must be one of/);
  await assert.rejects(call('check_metadata', { titles: 'one title' }), /must be an array/);
  assert.equal(store.getProject(projectId).suggestions.length, 0);
  assert.equal((await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: null }, {})).error.code, -32602);
  assert.equal((await handleMessage([], {})).error.code, -32600);
  // Chapters go where the description asks for them, or above the closing hashtags.
  const ch = [{ t: 0, title: 'Intro' }, { t: 60, title: 'A' }, { t: 120, title: 'B' }];
  assert.equal(A.composeDescription({ description: 'Hook.\n\nMore.\n\n#one #two', chapters: ch }), 'Hook.\n\nMore.\n\n0:00 Intro\n1:00 A\n2:00 B\n\n#one #two');
  assert.equal(A.composeDescription({ description: 'Hook.\n\n{chapters}\n\nLinks', chapters: ch }), 'Hook.\n\n0:00 Intro\n1:00 A\n2:00 B\n\nLinks');
  assert.equal(A.composeDescription({ description: 'Hook.\n\n{chapters}\n\nLinks', chapters: [] }), 'Hook.\n\nLinks');
  assert.ok(A.analyzeChapters(ch).checks.some(c => c.id === 'ch-valid'));
  // Unfinished text and title habits the first reviewers got past the checks.
  assert.deepEqual(A.placeholders('Music: TO ADD (creator and link)\nSource [link]\nThings to add later are fine. {chapters}'), ['TO ADD (creator and link)', '[link]']);
  assert.ok(A.analyzeDescription('A real opening line that is long enough to fill the visible part of it.\n\nCredits: TO ADD (creator and link)').checks.some((c) => c.id === 'desc-placeholder' && c.level === 'bad'));
  const loud = A.analyzeTitle('This is NOT CLICKBAIT I SWEAR #demo #part2', { durationSec: 1412 }).checks.map((c) => c.id);
  assert.ok(loud.includes('title-caps-words'), loud.join(','));
  assert.ok(!A.analyzeTitle('Why Elden Ring works').checks.some((c) => /caps|placeholder/.test(c.id)));
  // A typed line that is not a chapter yet is kept and reported, and the checklist does not call the chapters done.
  store.patchProject(projectId, { chapters: ch, chaptersDraft: '0:00 Intro\n1:00 A\nEnding without a time\n2:00 B' });
  let view = A.analyzeProject(store.getProject(projectId));
  assert.ok(view.chapters.checks.some((c) => c.id === 'ch-ignored')); assert.equal(view.readiness.items.find((i) => i.id === 'chapters').done, false);
  const whole = await call('check_metadata', { project_id: projectId });
  assert.ok(whole.chapters_problems.some((x) => /not a chapter yet/.test(JSON.stringify(x)))); assert.match(whole.readiness, /Still to do/);
  store.patchProject(projectId, { chapters: [], chaptersDraft: '' });
  assert.equal(ws.parseMetaFile('TÍTULOS EN COMPARACIÓN — ELECCIÓN PENDIENTE\n\ntext').title, '');
});

await test('MCP handshake, tools, prompts, resources', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'smoke' }, capabilities: {} });
  assert.equal(init.protocolVersion, '2025-06-18'); assert.equal(init.serverInfo.name, 'launchpad');
  assert.equal(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, {}), null);
  const { tools } = await rpc('tools/list');
  assert.equal(tools.length, toolNames().length);
  for (const t of tools) { assert.ok(t.description.length > 30, t.name); assert.equal(t.inputSchema.type, 'object'); assert.ok(!('run' in t)); }
  assert.ok((await rpc('prompts/list')).prompts.length >= 3);
  assert.ok((await rpc('prompts/get', { name: 'title_options', arguments: { project_id: 'p_x' } })).messages[0].content.text.includes('p_x'));
  assert.ok((await rpc('resources/read', { uri: 'launchpad://guide' })).contents[0].text.includes('Launchpad'));
  assert.equal((await handleMessage({ jsonrpc: '2.0', id: 9, method: 'nope' }, {})).error.code, -32601);
});

await test('MCP: an LLM answers an Ask AI request', async () => {
  const { request } = act.addRequest(projectId, { kind: 'titles', prompt: 'shorter please' });
  const open = await call('list_requests');
  assert.equal(open.length, 1); assert.equal(open[0].request_id, request.id);
  const checked = await call('check_metadata', { titles: ['A fine title', 'x'.repeat(120)] });
  assert.ok(checked.titles.every(t => !t.problems.length));
  await call('suggest', { project_id: projectId, kind: 'title', request_id: request.id, items: [{ value: 'A fine title', why: 'clear' }, { value: 'Another angle' }, { value: 'A fine title' }] });
  await call('suggest', { project_id: projectId, kind: 'tags', items: [{ value: ['alpha', 'beta gamma'] }] });
  await call('suggest', { project_id: projectId, kind: 'chapters', items: [{ value: [{ time: '0:00', title: 'Intro' }, { time: '1:00', title: 'Middle' }, { time: '2:30', title: 'End' }] }] });
  let p = store.getProject(projectId);
  assert.equal(p.suggestions.filter((s) => s.kind === 'title').length, 2); assert.equal(p.requests[0].status, 'done');
  assert.equal(await call('list_requests'), 'No open requests.');
  for (const s of p.suggestions) if (s.value !== 'Another angle') act.resolveSuggestion(projectId, s.id, 'accept');
  p = store.getProject(projectId);
  assert.equal(p.title, 'A fine title'); assert.ok(p.titles.some((t) => t.text === 'My first title')); assert.deepEqual(p.tags, ['alpha', 'beta gamma']);   // a tag set replaces the tags by default assert.equal(p.chapters.length, 3);
  await call('add_feedback', { project_id: projectId, target: 'thumbnail', label: 'A', rating: 7, text: 'Subject is clear.' });
  await call('update_project', { project_id: projectId, duration: '3:10', keyword: 'fine title', description: 'This is a description that is long enough to fill the visible part of the fold nicely.' });
  const view = await call('get_project', { project_id: projectId, include: ['feedback', 'paste_ready'] });
  assert.equal(view.duration, 190); assert.equal(view.feedback.length, 1); assert.ok(view.paste_ready_description.includes('0:00 Intro')); assert.ok(view.thumbnails[0].file.endsWith('.png'));
  await assert.rejects(call('get_project', { project_id: 'p_missing' }), /No project/);
  assert.ok(!toolNames().includes('get_trending'));

});

await test('AI only through a connected MCP agent: who is connected, the prompt, no AI service of its own', async () => {
  const presence = await import('../lib/presence.mjs');
  assert.deepEqual(presence.connectedAgents(), []);
  // The stdio bridge announces its client only after initialization.
  let introduced = 0;
  const s = { transport: 'stdio', onIntroduced: ({ client, version, sampling }) => {
    introduced++;
    presence.announce({ name: client, version, sampling });
  } };
  await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: { sampling: {} }, clientInfo: { name: 'Test agent', version: '1.2' } } }, s);
  assert.equal(introduced, 1);
  const [agent] = presence.connectedAgents();
  assert.equal(agent.name, 'Test agent'); assert.equal(agent.version, '1.2'); assert.equal(agent.transport, 'stdio'); assert.equal(agent.sampling, true);
  presence.withdraw(); assert.deepEqual(presence.connectedAgents(), []);
  // over stdio: the bridge process itself is the proof; a file left by a process that is gone does not count
  presence.announce({ name: 'Bridge agent', version: '2' });
  assert.deepEqual(presence.connectedAgents().map((a) => [a.name, a.transport]), [['Bridge agent', 'stdio']]);
  presence.withdraw(); assert.deepEqual(presence.connectedAgents(), []);
  const ghost = path.join(tmp, 'mcp-clients', '999999.json');
  fs.writeFileSync(ghost, JSON.stringify({ pid: 999999, name: 'Ghost', transport: 'stdio', since: 1 }));
  assert.deepEqual(presence.connectedAgents(), []); assert.ok(!fs.existsSync(ghost));
  // the copy-and-paste prompt and the reading of a pasted answer
  const Q = await import('../shared/ask.mjs');
  const prompt = Q.buildPrompt({ language: 'en', title: 'Current', titles: [{ text: 'Saved one' }], suggestions: [{ status: 'new', kind: 'title', value: 'Fresh one' }], idea: {}, description: '', chapters: [] }, { name: 'My Channel' }, 'titles', 'shorter');
  for (const part of [/Profile: My Channel/, /Current title: Current/, /- Saved one/, /- Fresh one/, /Extra instruction: shorter/]) assert.match(prompt, part);
  assert.deepEqual(Q.parseAnswer('titles', 'Sure! Here are some options:\n1. **First title**\n2. "Second title"\nLet me know if you want more.')[0].items, ['First title', 'Second title']);
  assert.equal(Q.ratingOf('I give it 7/10.'), 7); assert.equal(Q.ratingOf('15/10'), null);
  // Launchpad must never reach an AI service or read an AI key by itself
  const root = fileURLToPath(new URL('..', import.meta.url));
  const sources = ['server.mjs', 'mcp-stdio.mjs', ...['lib', 'shared', 'public/js'].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => /\.m?js$/.test(f)).map((f) => d + '/' + f))];
  const banned = /generativelanguage|GEMINI_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|api\.openai\.com|api\.anthropic\.com/;
  assert.deepEqual(sources.filter((f) => banned.test(fs.readFileSync(path.join(root, f), 'utf8'))), []);
});

await test('new suggestions stop counting as new once they have been seen', () => {
  const p = store.createProject({ name: 'Seen check' });
  const { project } = act.addSuggestions(p.id, { kind: 'title', items: ['One title', 'Another title'], source: 'check' });
  const [a, b] = project.suggestions;
  assert.equal(store.projectSummary(store.getProject(p.id)).newSuggestions, 2);
  const after = act.markSuggestionsSeen(p.id, [a.id, 'no-such-id']);
  assert.deepEqual(after.suggestions.map((s) => [s.status, !!s.seen]), [['new', true], ['new', false]], 'seen ones stay on the list');
  assert.equal(store.projectSummary(store.getProject(p.id)).newSuggestions, 1);
  const stamp = store.getProject(p.id).updatedAt;
  assert.equal(act.markSuggestionsSeen(p.id, [a.id]).updatedAt, stamp, 'nothing is written when nothing changes');
  act.markSuggestionsSeen(p.id, [b.id]); assert.equal(store.projectSummary(store.getProject(p.id)).newSuggestions, 0);
  assert.equal(act.resolveSuggestion(p.id, a.id, 'accept').title, 'One title', 'a seen option can still be used');
  assert.throws(() => act.markSuggestionsSeen('p_nope000000', [a.id]), /No project with id/);
  store.deleteProject(p.id);
});

await test('Optional project writing tips and free-form metadata', async () => {
  const P = await import('../shared/playbook.mjs');
  assert.match(P.playbookMarkdown({topic:'tags'}), /## Tags/);
  assert.doesNotMatch(P.playbookMarkdown({topic:'tags'}), /## Titles/);
  assert.match(await call('get_playbook'), /## Thumbnails/);
  const labels = Array.from({length:80},(_,i) => 'Asset collection ' + i);
  assert.deepEqual(A.fitTags(labels), labels);
  assert.deepEqual(A.fitTags(labels, 20), labels.slice(0,1));
  assert.equal(A.composeDescription({description:'Intro', chapters:[{t:4,title:'Demo'}]}),'Intro\n\n0:04 Demo');
});

await test('Mac version: where things live, which browser draws the window, and a bundle whose launcher is marked as a program', async () => {
  const E = await import('../lib/engines.mjs'); const M = await import('../tools/make-mac-app.mjs');
  const slash = (x) => x.replace(/\\/g, '/');
  const home = '/Users/me';
  for (const root of ['/Applications/Launchpad.app/Contents/Resources/app', '/Users/me/code/Launchpad']) {
    assert.equal(slash(store.dataFolderFor(root, home,'darwin',{})), '/Users/me/Library/Application Support/Launchpad');
    assert.equal(slash(store.dataFolderFor(root,home,'linux',{XDG_DATA_HOME:'/vol/data'})), '/vol/data/launchpad');
  }
  assert.equal(slash(store.dataFolderFor('F:/Programs/Launchpad','C:/Users/me','win32',{})), 'C:/Users/me/AppData/Local/Launchpad');
  assert.equal(slash(store.dataFolderFor('F:/Programs/Launchpad','C:/Users/me','win32',{LOCALAPPDATA:'E:/UserData'})), 'E:/UserData/Launchpad');
  assert.equal(store.dataFolderFor('unused',home,'win32',{LAUNCHPAD_DATA:tmp}), path.resolve(tmp));
  const mac = E.engineCandidates('darwin', {}, '/Users/me');
  assert.equal(mac[0], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'); assert.ok(mac.includes('/Users/me/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'));
  assert.ok(E.engineCandidates('win32', { ProgramFiles: 'C:\\Program Files' }, 'x')[0].endsWith('Microsoft\\Edge\\Application\\msedge.exe'), 'Windows still prefers Edge');
  assert.deepEqual(E.openCommand('http://127.0.0.1:4477/', 'darwin'), ['open', ['http://127.0.0.1:4477/']]);
  const entries = M.bundleEntries(); const names = entries.map((e) => e.name); const at = (n) => entries.find((e) => e.name === `${M.BUNDLE}/Contents/${n}`);
  for (const n of ['Info.plist', 'MacOS/launchpad', 'Resources/Launchpad.icns', 'Resources/app/app.mjs', 'Resources/app/server.mjs', 'Resources/app/mcp-stdio.mjs', 'Resources/app/lib/store.mjs', 'Resources/app/shared/playbook.mjs', 'Resources/app/public/index.html']) assert.ok(at(n), 'the bundle lacks ' + n);
  assert.equal(at('MacOS/launchpad').mode & 0o111, 0o111, 'the launcher must be marked as a program'); assert.equal(at('Info.plist').mode & 0o111, 0);
  const sh = at('MacOS/launchpad').data.toString(); assert.ok(sh.startsWith('#!/bin/sh\n') && !sh.includes('\r') && sh.includes('/opt/homebrew/bin/node') && sh.includes('Resources/app'));
  assert.ok(at('Info.plist').data.toString().includes('<key>CFBundleExecutable</key><string>launchpad</string>'));
  // The Mac needs no other browser: the bundle carries its own window program, for both chips, and says so to the system.
  assert.equal(at('MacOS/LaunchpadWindow').mode & 0o111, 0o111, 'the window program must be marked as a program');
  assert.equal(at('MacOS/LaunchpadWindow').data.readUInt32BE(0), 0xcafebabe, 'the window program must be built for both chips');
  assert.ok(sh.includes('exec "$WINDOW" "$NODE" "$APP/app.mjs"') && sh.includes('Ready (built in)'));
  assert.ok(at('Info.plist').data.toString().includes('<key>LSArchitecturePriority</key><array><string>arm64</string>') && !at('Info.plist').data.toString().includes('LSUIElement'));
  { const have = (...files) => (f) => files.includes(f), chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', host = '/Applications/Launchpad.app/Contents/MacOS/LaunchpadWindow';
    assert.deepEqual(E.renderEngine(have(chrome, host), 'darwin', { LAUNCHPAD_WEBKIT: host }), { program: chrome, webkit: false }, 'an installed browser renders first');
    assert.deepEqual(E.renderEngine(have(host), 'darwin', { LAUNCHPAD_WEBKIT: host }), { program: host, webkit: true }, 'else the Mac host renders');
    assert.deepEqual(E.renderEngine(have(host), 'linux', { LAUNCHPAD_WEBKIT: host }), { program: null, webkit: false });
    assert.deepEqual(E.renderEngine(have(), 'darwin', {}), { program: null, webkit: false }); }
  assert.ok(!names.some((n) => /\/data\/|secrets|app-window|\.exe$|\/test\//.test(n)), 'no data, secrets or Windows files in the bundle');
  const icns = at('Resources/Launchpad.icns').data; assert.equal(icns.subarray(0, 4).toString('latin1'), 'icns'); assert.equal(icns.readUInt32BE(4), icns.length);
  // the zip: every entry is there, says it comes from Unix, and carries its mode
  const z = M.zip(entries); const end = z.length - 22; assert.equal(z.readUInt32LE(end), 0x06054b50); assert.equal(z.readUInt16LE(end + 10), entries.length);
  let pos = z.readUInt32LE(end + 16); const modes = new Map();
  for (let i = 0; i < entries.length; i++) { assert.equal(z.readUInt32LE(pos), 0x02014b50); assert.equal(z[pos + 5], 3); const len = z.readUInt16LE(pos + 28); modes.set(z.subarray(pos + 46, pos + 46 + len).toString(), z.readUInt32LE(pos + 38) >>> 16); pos += 46 + len; }
  assert.equal(modes.get(`${M.BUNDLE}/Contents/MacOS/launchpad`), 0o100755); assert.equal(modes.get(`${M.BUNDLE}/Contents/Info.plist`), 0o100644); assert.equal(modes.get(`${M.BUNDLE}/`), 0o040755);
});

await test('Empty workspace by default and explicit project discovery', () => {
  assert.deepEqual(ws.scanWorkspace().channels, []);
  const folder = path.join(tmp,'sample-folder'), project = path.join(folder, 'Film');
  fs.mkdirSync(project, {recursive:true});
  fs.writeFileSync(path.join(project, 'video.json'), JSON.stringify({title:'Sample'}));
  store.saveSettings({workspaceRoots:[folder]});
  try {
    assert.ok(ws.scanWorkspace().channels.flatMap(c => c.videos).some(v => path.resolve(v.dir) === project));
    assert.throws(() => ws.readLocalText(path.join(tmp,'settings.json')), /outside/);
  } finally { store.saveSettings({workspaceRoots:[]}); }
});

await test('script blocks: exact round trip, one-block edits, outline and diff', async () => {
  const SC = await import('../shared/script.mjs');
  const crlf = '# Title\r\n\r\n> **Draft v002, test.** header\r\n\r\n## How to read this draft\r\n\r\n- Plain paragraphs are spoken.\r\n\r\n## 0 — Hook\r\n\r\nFirst line of the hook. *⟳ L1* And more [VERIFY: a fact].\r\n\r\n[PICTURE: a clip]\r\n[IMAGE: a image]\r\n\r\n```\r\ncode\r\n\r\nstill code\r\n```\r\n## 1 — Next\r\nSecond paragraph, right under its heading.\r\n\r\n| a | b |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\n# NOT SPOKEN\r\n\r\nNotes here.\r\n';
  const doc = SC.parseScript(crlf);
  assert.equal(SC.rebuild(doc), crlf); assert.equal(doc.eol, '\r\n');
  assert.deepEqual(doc.blocks.map((b) => b.type), ['heading', 'quote', 'heading', 'list', 'heading', 'para', 'cue', 'code', 'heading', 'para', 'table', 'heading', 'para']);
  const o = SC.outline(doc);
  assert.equal(o.title, 'Title'); assert.equal(o.status, 'Draft v002, test.'); assert.equal(o.sections.length, 2); assert.equal(o.howto.length, 1);
  assert.equal(o.words, 8 + 5, 'spoken words leave out loop tags and [notes]');
  // editing one block changes only that block; the file keeps its CRLF line ends; a blank line splits a paragraph
  const k = doc.blocks.findIndex((b) => b.text.startsWith('First line'));
  const edited = SC.replaceBlock(doc, k, 'First line, changed. *⟳ L1*\n\nA new paragraph.');
  assert.equal(edited, crlf.replace('First line of the hook. *⟳ L1* And more [VERIFY: a fact].', 'First line, changed. *⟳ L1*\r\n\r\nA new paragraph.'));
  assert.equal(SC.parseScript(edited).blocks.length, doc.blocks.length + 1);
  assert.equal(SC.replaceBlock(doc, k, '   \n'), crlf.replace('First line of the hook. *⟳ L1* And more [VERIFY: a fact].\r\n\r\n', ''), 'an emptied block is removed with its blank line');
  const last = doc.blocks.length - 1;
  assert.ok(SC.replaceBlock(doc, last, '').endsWith('# NOT SPOKEN\r\n'), 'removing the last block keeps the file ending');
  const lf = 'One\n\nTwo\n'; const d2 = SC.parseScript(lf);
  assert.equal(SC.rebuild(d2), lf); assert.equal(SC.replaceBlock(d2, 1, 'Two!'), 'One\n\nTwo!\n');
  assert.equal(SC.parseScript('').blocks.length, 0); assert.equal(SC.rebuild(SC.parseScript('\n\n')), '\n\n');
  const diff = SC.lineDiff('a\nb\nc', 'a\nB\nc').filter((x) => x.t !== '=');
  assert.deepEqual(diff, [{ t: '-', a: 'b' }, { t: '+', b: 'B' }]);
  assert.deepEqual(SC.wordDiff('one two three', 'one 2 three').filter((x) => x.t !== '='), [{ t: '-', s: 'two' }, { t: '+', s: '2' }]);
  const sample = '# Example\r\n\r\n## 1 — Intro\r\n\r\nOpening. [VERIFY: source]\r\n';
  assert.equal(SC.rebuild(SC.parseScript(sample)), sample);
});

await test('script file on disk: load, save, snapshots, conflict, versions, restore, new version (temp copy)', async () => {
  const SF = await import('../lib/scripts.mjs');
  const SC = await import('../shared/script.mjs');
  const wsRoot = path.join(tmp, 'ws'), vdir = path.join(wsRoot, 'Chan', 'Videos', 'Vid'), sdir = path.join(vdir, 'script');
  fs.mkdirSync(path.join(sdir, '_archive'), { recursive: true });
  const original = '# Vid\r\n\r\n## 0 — Hook\r\n\r\nHello there.\r\n\r\n## 1 — Two\r\n\r\nSecond.\r\n';
  fs.writeFileSync(path.join(sdir, 'vid_en_script_v002.md'), original);
  fs.writeFileSync(path.join(sdir, 'vid_en_script_v002_reading.html'), '<html></html>');
  fs.writeFileSync(path.join(sdir, 'vid_en_hook_v001.md'), 'hook');
  fs.writeFileSync(path.join(sdir, '_archive', 'vid_en_script_v001.md'), 'old version\n');
  const before = store.getSettings().workspaceRoots;
  store.saveSettings({ workspaceRoots: [wsRoot.replace(/\\/g, '/')] });
  try {
    const { project } = act.importWorkspaceVideo({ videoDir: vdir });
    assert.ok(project.script.sourcePath.endsWith('vid_en_script_v002.md'), 'the newest _script_vNNN.md is the live script');
    let s = SF.openScript(project);
    assert.equal(s.name, 'vid_en_script_v002.md'); assert.equal(s.text, original); assert.ok(s.canVersion);
    assert.deepEqual(s.files.map((f) => f.name), ['vid_en_hook_v001.md', 'vid_en_script_v002.md'], 'reading copies are not listed');
    // a block edit, saved: snapshot first, then only that block changes in the file
    const doc = SC.parseScript(s.text), k = doc.blocks.findIndex((b) => b.type === 'para');
    const text1 = SC.replaceBlock(doc, k, doc.blocks[k].text + ' EDITED');
    let t0 = Date.now(); SF._test.setClock(() => t0);
    const r1 = SF.saveScript(project, { name: s.name, text: text1, baseHash: s.hash, session: 'one' });
    assert.ok(r1.written && r1.snapshot, 'the first save of a session snapshots the file');
    const file = path.join(sdir, s.name), hist = path.join(sdir, '_archive', 'history');
    assert.equal(fs.readFileSync(file, 'utf8'), text1);
    assert.equal(fs.readFileSync(path.join(hist, r1.snapshot), 'utf8'), original, 'the snapshot holds the text from before the edit');
    assert.match(r1.snapshot, /^vid_en_script_v002_\d{8}-\d{6}\.md$/);
    assert.equal(store.getProject(project.id).script.text, text1, 'the project copy follows the live script');
    const text2 = text1.replace('EDITED', 'EDITED TWICE');
    const r2 = SF.saveScript(project, { name: s.name, text: text2, baseHash: r1.hash, session: 'one' });
    assert.equal(r2.snapshot, null, 'no second snapshot within 10 minutes');
    t0 += SF.SNAPSHOT_EVERY_MS + 1000;
    const r3 = SF.saveScript(project, { name: s.name, text: text2 + 'x', baseHash: r2.hash, session: 'one' });
    assert.ok(r3.snapshot, 'a snapshot again after 10 minutes of editing');
    assert.equal(fs.readFileSync(path.join(hist, r3.snapshot), 'utf8'), text2);
    // another program writes the file: a save based on the old state is refused and nothing is overwritten
    const theirs = original + '\r\nAn agent added this.\r\n';
    fs.writeFileSync(file, theirs);
    assert.equal(SF.statScript(project, s.name).hash === r3.hash, false, 'the disk check sees the change');
    assert.throws(() => SF.saveScript(project, { name: s.name, text: 'mine', baseHash: r3.hash, session: 'one' }), (e) => e.status === 409);
    assert.equal(fs.readFileSync(file, 'utf8'), theirs);
    // MCP reads the file on disk, fresh
    const got = await call('get_script', { project_id: project.id, max_chars: 60000 });
    assert.equal(got.source.replace(/\\/g, '/'), file.replace(/\\/g, '/')); assert.ok(got.live_script); assert.ok(got.other_files.includes('vid_en_hook_v001.md'));
    assert.equal(got.text, theirs.slice(0, 60000));
    assert.equal((await call('get_script', { project_id: project.id, file: 'vid_en_hook_v001.md' })).text, 'hook');
    // versions: the vNNN files (script folder and _archive) and the snapshots
    s = SF.openScript(project);
    const v = SF.listVersions(project, s.name);
    assert.deepEqual(v.versions.map((x) => [x.name, x.where, x.current]), [['vid_en_script_v002.md', 'script', true], ['vid_en_script_v001.md', 'archive', false]]);
    assert.equal(v.snapshots.length, 2); assert.ok(v.snapshots.every((x) => x.of === 'vid_en_script_v002.md'));
    assert.equal(SF.readVersion(project, '_archive/vid_en_script_v001.md').text, 'old version\n');
    // restore: what the file holds now is snapshotted first
    const rr = SF.restoreVersion(project, { name: s.name, rel: '_archive/vid_en_script_v001.md', baseHash: s.hash, session: 'two' });
    assert.equal(fs.readFileSync(file, 'utf8'), 'old version\n'); assert.equal(fs.readFileSync(path.join(hist, rr.snapshot), 'utf8'), theirs);
    // save as new version: v003 beside it, v002 and its reading copy into _archive
    const nv = SF.newVersion(project, { name: s.name, text: 'version three\n', baseHash: rr.hash });
    assert.equal(nv.name, 'vid_en_script_v003.md'); assert.equal(nv.archived, '_archive/vid_en_script_v002.md'); assert.equal(nv.warning, null);
    assert.equal(fs.readFileSync(path.join(sdir, 'vid_en_script_v003.md'), 'utf8'), 'version three\n');
    assert.ok(!fs.existsSync(file) && fs.existsSync(path.join(sdir, '_archive', 'vid_en_script_v002.md')) && fs.existsSync(path.join(sdir, '_archive', 'vid_en_script_v002_reading.html')));
    assert.deepEqual(SF.statScript(project, 'vid_en_script_v002.md'), { exists: false, newest: 'vid_en_script_v003.md' }, 'an open old file reports where the live script went');
    assert.equal(SF.openScript(project).name, 'vid_en_script_v003.md');
    assert.equal(SF.listVersions(project, 'vid_en_script_v003.md').versions.length, 3);
    // writes stay inside the video's script folder
    for (const bad of ['../x.md', '..\\x.md', '_archive/../../x.md', 'x.txt', '_other/x.md', 'C:/x.md']) assert.throws(() => SF.saveScript(project, { name: bad, text: 'x', baseHash: 'x' }), (e) => e.status === 400, bad);
    assert.throws(() => SF.readVersion(project, '../../Vid/../x.md'), (e) => e.status === 400);
    assert.throws(() => SF.newVersion(project, { name: 'vid_en_hook.md', text: 'x', baseHash: 'x' }), (e) => e.status === 400);
    assert.ok(fs.readdirSync(vdir).every((n) => n === 'script'), 'nothing written beside the script folder');
    assert.deepEqual(fs.readdirSync(sdir).filter((n) => n.endsWith('.tmp')), [], 'no temporary files left');
    console.log(`      saved, snapshotted (${SF.listVersions(project, 'vid_en_script_v003.md').snapshots.length}), refused a stale save, restored v001 and made v003 in a temp copy`);
  } finally { SF._test.setClock(null); store.saveSettings({ workspaceRoots: before }); }
});

await test('script history: older copies become reverse diffs (save, snapshot, new version, restore, agent helper, pack), each rebuilt byte for byte', async () => {
  const SF = await import('../lib/scripts.mjs'), H = await import('../lib/history.mjs'), { spawnSync } = await import('node:child_process');
  const wsRoot = path.join(tmp, 'ws-hist'), vdir = path.join(wsRoot, 'Chan', 'Videos', 'Hist'), sdir = path.join(vdir, 'script'), trashDir = process.env.LAUNCHPAD_TRASH_DIR;
  fs.mkdirSync(sdir, { recursive: true });
  const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
  const body = (eol, edits = {}) => Array.from({ length: 80 }, (_, i) => edits[i] ?? `Line ${i}: the narration of paragraph ${i}, long enough to be a real line of a script.`).join(eol);
  const c0 = body('\r\n'), c1 = body('\r\n', { 10: 'Line 10 CHANGED.' }), c2 = body('\n', { 10: 'Line 10 CHANGED.', 30: 'Line 30 changed by an agent whose tool writes LF.' }), c3 = c2 + '\n\nA new last paragraph.\n';
  const bytes = (t) => Buffer.concat([BOM, Buffer.from(t, 'utf8')]);
  const live = path.join(sdir, 'hist_en_script_v001.md'), hist = path.join(sdir, '_archive', 'history');
  fs.writeFileSync(live, bytes(c0));   // BOM, CR LF, no line break at the end
  const before = store.getSettings().workspaceRoots;
  store.saveSettings({ workspaceRoots: [wsRoot.replace(/\\/g, '/')] });
  const trashed = () => (fs.existsSync(trashDir) ? fs.readdirSync(trashDir).filter((n) => n.includes('hist_en_script')).length : 0);
  const t0 = trashed();
  try {
    const { project } = act.importWorkspaceVideo({ videoDir: vdir });
    let t = Date.now() - 3600e3;   // snapshots an hour ago, a minute apart (their time is in their name)
    SF._test.setClock(() => t);
    let s = SF.openScript(project);
    const save = (text, session) => { const r = SF.saveScript(project, { name: s.name, text, baseHash: s.hash, session }); s = { ...s, hash: r.hash }; t += 61e3; return r.snapshot; };
    const S1 = save(c1, 'a'), S2 = save(c2, 'b'), S3 = save(c3, 'c');
    const has = (name) => fs.existsSync(path.join(hist, name)), hasDiff = (name) => fs.existsSync(path.join(hist, name + '.diff'));
    assert.ok(hasDiff(S1) && !has(S1) && hasDiff(S2) && !has(S2), 'the older snapshots are diffs; their full files went to the trash');
    assert.ok(has(S3) && !hasDiff(S3), 'the newest snapshot is a whole file');
    assert.equal(trashed() - t0, 2);
    const head2 = H.readHeader(fs.readFileSync(path.join(hist, S2 + '.diff')));
    assert.equal(head2.eol, 'crlf', 'a copy that differs only in line ends is compared line by line and its CR LF put back');
    assert.ok(fs.statSync(path.join(hist, S2 + '.diff')).size < bytes(c1).length / 3, 'the diff is much smaller than the copy');
    // save as new version: the old file goes to _archive whole, and the snapshot before it becomes a diff against it
    const nv = SF.newVersion(project, { name: s.name, text: c3 + 'Version two.\n', baseHash: s.hash });
    assert.equal(nv.name, 'hist_en_script_v002.md');
    assert.ok(fs.existsSync(path.join(sdir, '_archive', 'hist_en_script_v001.md')) && hasDiff(S3) && !has(S3));
    assert.equal(fs.readFileSync(path.join(sdir, 'hist_en_script_v002.md'), 'utf8'), '﻿' + c3 + 'Version two.\n', 'the live file is always whole');
    const want = { [`_archive/history/${S1}`]: bytes(c0), [`_archive/history/${S2}`]: bytes(c1), [`_archive/history/${S3}`]: bytes(c2), '_archive/hist_en_script_v001.md': bytes(c3) };
    for (const [rel, buf] of Object.entries(want)) assert.ok(H.readStored(sdir, rel).equals(buf), `${rel} rebuilds byte for byte`);
    // the Versions panel: the same names, sizes and texts as before
    const v = SF.listVersions(project, 'hist_en_script_v002.md');
    assert.deepEqual(v.versions.map((x) => x.name), ['hist_en_script_v002.md', 'hist_en_script_v001.md']);
    assert.deepEqual(v.snapshots.map((x) => [x.name, x.size]), [[S3, bytes(c2).length], [S2, bytes(c1).length], [S1, bytes(c0).length]]);
    assert.equal(SF.readVersion(project, `_archive/history/${S1}`).text, c0, 'CR LF and the missing last line break are kept');
    // restore the oldest snapshot: it is put into the live file exactly, and what the file held is snapshotted first
    fs.utimesSync(path.join(sdir, '_archive', 'hist_en_script_v001.md'), new Date(t), new Date(t)); t += 61e3;   // keep the test's timeline an hour back
    const cur = SF.openScript(project, 'hist_en_script_v002.md');
    const rr = SF.restoreVersion(project, { name: 'hist_en_script_v002.md', rel: `_archive/history/${S1}`, baseHash: cur.hash, session: 'r' });
    assert.ok(fs.readFileSync(path.join(sdir, 'hist_en_script_v002.md')).equals(bytes(c0)), 'restored byte for byte');
    assert.ok(has(rr.snapshot) && fs.existsSync(path.join(sdir, '_archive', 'hist_en_script_v001.md.diff')), 'v001 is now a diff against the newer snapshot');
    want[`_archive/history/${rr.snapshot}`] = bytes(c3 + 'Version two.\n');
    assert.deepEqual(H.verify(sdir), { ok: true, copies: 5, problems: [] });
    // the agents' helper: a snapshot from the command line, then show and verify
    const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../tools/script-history.mjs', import.meta.url)), ...args], { env: process.env, encoding: 'buffer' });
    fs.writeFileSync(path.join(sdir, 'hist_en_script_v002.md'), bytes(c0 + '\r\nAn agent added this.'));
    const snapOut = cli('snapshot', path.join(sdir, 'hist_en_script_v002.md')).stdout.toString();
    assert.match(snapOut, /^Snapshot: .*hist_en_script_v002_\d{8}-\d{6}(-\d+)?\.md\n$/);
    assert.match(cli('snapshot', path.join(sdir, 'hist_en_script_v002.md')).stdout.toString(), /No snapshot needed/, 'an unchanged file is not copied twice');
    assert.ok(hasDiff(rr.snapshot) && !has(rr.snapshot), 'the snapshot before it became a diff');
    assert.ok(cli('show', path.join(hist, S2 + '.diff')).stdout.equals(bytes(c1)), 'show prints the copy byte for byte');
    const ver = cli('verify', sdir);
    assert.equal(ver.status, 0); assert.match(ver.stdout.toString(), /all 6 stored copies rebuild/);
    for (const [rel, buf] of Object.entries(want)) assert.ok(H.readStored(sdir, rel).equals(buf), `${rel} still rebuilds`);
    // a damaged diff or a missing base copy is reported, never returned wrong
    const d1 = path.join(hist, S1 + '.diff'), good = fs.readFileSync(d1);
    fs.writeFileSync(d1, Buffer.from(good.toString('latin1').replace('+Line 10:', '+Line 11:'), 'latin1'));
    assert.throws(() => H.readStored(sdir, `_archive/history/${S1}`), (e) => e.status === 500);
    fs.writeFileSync(d1, good);
    const a1 = path.join(sdir, '_archive', 'hist_en_script_v001.md.diff');
    fs.renameSync(a1, a1 + '.away');
    assert.throws(() => SF.readVersion(project, `_archive/history/${S3}`), (e) => e.status === 404 && /Recycle Bin/.test(e.message));
    fs.renameSync(a1 + '.away', a1);
    // pack: full copies an agent made by hand become diffs, but only after every copy rebuilds; dry run writes nothing
    const p2 = path.join(wsRoot, 'Chan', 'Videos', 'Pack', 'script'), copies = { '_archive/pk_v001.md': c0, '_archive/history/pk_v002_20261201-100000.md': c1, '_archive/history/pk_v002_20261201-110000.md': body('\n', { 5: 'mixed\r' }), '_archive/pk_v002.md': c2 };
    fs.mkdirSync(path.join(p2, '_archive', 'history'), { recursive: true });
    fs.writeFileSync(path.join(p2, 'pk_v003.md'), c3);
    let when = Date.parse('2026-12-01T08:00:00');
    for (const [rel, text] of Object.entries(copies)) { fs.writeFileSync(path.join(p2, rel), text); if (!rel.includes('history')) { fs.utimesSync(path.join(p2, rel), new Date(when), new Date(when)); when += 5 * 3600e3; } }
    const dry = H.pack(p2, { dryRun: true });
    // the copy before the mixed-line-end one cannot drop its CRs, so its diff is no smaller and it stays whole
    assert.deepEqual(dry.converted.sort(), ['_archive/history/pk_v002_20261201-110000.md', '_archive/pk_v001.md']); assert.equal(fs.readdirSync(path.join(p2, '_archive', 'history')).filter((n) => n.endsWith('.diff')).length, 0, 'a dry run writes nothing');
    const packed = H.pack(p2);
    assert.equal(packed.trashed.length, 2); assert.deepEqual(packed.left, []);
    for (const [rel, text] of Object.entries(copies)) assert.equal(H.readStored(p2, rel).toString('utf8'), text, `${rel} rebuilds after pack`);
    assert.ok(fs.existsSync(path.join(p2, '_archive', 'pk_v002.md')), 'the newest copy stays whole');
    assert.equal(fs.readFileSync(path.join(p2, 'pk_v003.md'), 'utf8'), c3, 'the live file is never touched');
    console.log(`      ${Object.keys(want).length + 1} copies in a CR LF + BOM script stored as diffs, rebuilt, restored; ${packed.converted.length} hand-made copies packed`);
  } finally { SF._test.setClock(null); store.saveSettings({ workspaceRoots: before }); }
});

// ---------- live editing: a real WebSocket server on a free port, two clients built from the page's own sync code ----------
const callAs = async (session, name, args) => { const r = await handleMessage({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }, session); const t = r.result.content.find((c) => c.type === 'text')?.text || ''; if (r.result.isError) throw new Error(t); try { return JSON.parse(t); } catch { return t; } };
const waitFor = async (fn, what, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 40)); } throw new Error('Timed out waiting for ' + what); };
/** A temp video folder with one script, a live server for it, and clients that sync like the Script step's page. */
async function liveBench(original) {
  const live = await import('../lib/live.mjs'), D = await import('../lib/vendor/live-deps.mjs'), LS = await import('../shared/live-sync.mjs'), http = await import('node:http');
  const wsRoot = path.join(tmp, 'ws-live-' + Math.random().toString(36).slice(2, 7)), vdir = path.join(wsRoot, 'Chan', 'Videos', 'Live'), sdir = path.join(vdir, 'script');
  fs.mkdirSync(sdir, { recursive: true });
  const file = path.join(sdir, 'live_en_script_v001.md');
  fs.writeFileSync(file, original);
  const roots = store.getSettings().workspaceRoots;
  store.saveSettings({ workspaceRoots: [wsRoot.replace(/\\/g, '/')] });
  const { project } = act.importWorkspaceVideo({ videoDir: vdir });
  const server = http.createServer((_q, s) => { s.writeHead(404); s.end(); });
  live.attach(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `ws://127.0.0.1:${server.address().port}/live?project=${project.id}&file=live_en_script_v001.md`;
  const clients = [];
  const client = (name, opts = {}) => {
    const doc = new D.Y.Doc(), awareness = new D.awarenessProtocol.Awareness(doc);
    awareness.setLocalStateField('user', { name, color: '#1c7ed6' });
    const c = { doc, text: doc.getText('md'), awareness, provider: LS.liveProvider(D, { url, doc, awareness, ...opts }) };
    clients.push(c); return c;
  };
  const done = async () => {
    for (const c of clients) { c.provider.destroy(); c.awareness.destroy(); c.doc.destroy(); }
    live.closeAll(); server.closeAllConnections?.(); await new Promise((r) => server.close(r));
    store.saveSettings({ workspaceRoots: roots });
  };
  return { live, D, LS, project, file, sdir, client, done, url };
}

await test('live script: two clients, an agent\'s MCP edits and an outside write to the file all converge, and the file equals the document', async () => {
  const original = '# Live test\r\n\r\n## 0 — Hook\r\n\r\nFirst paragraph of the hook.\r\n\r\n[PICTURE: a clip]\r\n\r\n## 1 — Body\r\n\r\nSecond paragraph in the body.\r\n\r\nThird paragraph, the end.\r\n';
  const L = await liveBench(original);
  try {
    const A = L.client('Tab A'), B = L.client('Tab B');
    await Promise.all([A.provider.whenSynced, B.provider.whenSynced]);
    assert.equal(A.text.toString(), original.replace(/\r\n/g, '\n'), 'the document holds the file with LF line ends');
    // both type at the same time, in different places
    A.doc.transact(() => A.text.insert(A.text.toString().indexOf('First paragraph'), 'Alpha says hi. '), 'typing');
    B.doc.transact(() => B.text.insert(B.text.toString().indexOf('Third paragraph'), 'Bravo was here. '), 'typing');
    // an agent edits through the MCP tools, under its own name
    const agent = { client: 'Smoke agent' };
    const joined = await callAs(agent, 'script_join', { project_id: L.project.id, name: 'Claude – picture gaps' });
    assert.equal(joined.joined_as, 'Claude – picture gaps'); assert.ok(joined.live_script);
    assert.ok((await callAs(agent, 'script_replace', { project_id: L.project.id, old_text: 'Second paragraph in the body.', new_text: 'Second paragraph, rewritten by the agent.' })).changed);
    await assert.rejects(callAs(agent, 'script_replace', { project_id: L.project.id, old_text: 'paragraph', new_text: 'x' }), /occurs \d+ times/);
    await assert.rejects(callAs(agent, 'script_replace', { project_id: L.project.id, old_text: 'Not in the script at all', new_text: 'x' }), /not found/);
    await callAs(agent, 'script_insert_after', { project_id: L.project.id, anchor: '[PICTURE: a clip]', text: '\n[IMAGE: added by the agent]' });
    const read = (f) => fs.readFileSync(f, 'utf8');
    await waitFor(() => ['Alpha says hi.', 'Bravo was here.', 'rewritten by the agent', 'added by the agent'].every((s) => read(L.file).includes(s)), 'the edits in the file');
    // another program (an agent's own Write tool) reads the file and writes it back changed, while Tab A types words not written yet
    const disk = read(L.file);
    A.doc.transact(() => A.text.insert(A.text.length, 'Late words from A.\n'), 'typing');
    fs.writeFileSync(L.file, disk.replace('the end.', 'the very end.') + 'Added by an outside program.\r\n');
    await waitFor(() => { const a = A.text.toString(); return a === B.text.toString() && a.includes('the very end.') && a.includes('outside program') && a.includes('Late words') && read(L.file).replace(/\r\n/g, '\n') === a; }, 'everyone and the file to agree');
    const final = A.text.toString();
    for (const part of ['Alpha says hi. First paragraph', 'Bravo was here. Third paragraph', 'Second paragraph, rewritten by the agent.', '[PICTURE: a clip]\n[IMAGE: added by the agent]', 'the very end.', 'Added by an outside program.', 'Late words from A.']) assert.ok(final.includes(part), 'lost: ' + part);
    assert.equal(read(L.file), final.replace(/\n/g, '\r\n'), 'the file equals the document, CRLF kept');
    assert.equal((await callAs(agent, 'script_read', { project_id: L.project.id })).text, final, 'the agent reads the same text');
    // the agent is listed with its cursor; its last edit carries the range to flash
    const st = [...A.awareness.getStates().values()].find((s) => s.user?.name === 'Claude – picture gaps');
    assert.ok(st?.user.agent && st.cursor?.head && st.flash?.from, 'the agent shows with its name, cursor and flash');
    const at = L.D.Y.createAbsolutePositionFromRelativePosition(st.flash.from, A.doc).index, to = L.D.Y.createAbsolutePositionFromRelativePosition(st.flash.to, A.doc).index;
    assert.equal(final.slice(at, to), '\n[IMAGE: added by the agent]');
    // the snapshot rule still holds: the file as it was before the first write
    const hist = path.join(L.sdir, '_archive', 'history');
    assert.equal(read(path.join(hist, fs.readdirSync(hist)[0])), original);
    assert.deepEqual(fs.readdirSync(L.sdir).filter((n) => n.endsWith('.tmp')), [], 'no temporary files left');
    console.log(`      2 clients + agent + outside write -> ${final.length} chars, identical everywhere, file written with CRLF`);
  } finally { await L.done(); }
});

await test('live script: undo takes back only one\'s own edits', async () => {
  const L = await liveBench('# Undo\n\nHello there.\n');
  try {
    const A = L.client('Tab A'), B = L.client('Tab B');
    await Promise.all([A.provider.whenSynced, B.provider.whenSynced]);
    const uA = L.LS.createUndoManager(L.D, A.text), uB = L.LS.createUndoManager(L.D, B.text);
    const editA = { editor: 'A' }, editB = { editor: 'B' };   // in the page, y-codemirror.next adds its own origin the same way
    uA.addTrackedOrigin(editA); uB.addTrackedOrigin(editB);
    A.doc.transact(() => A.text.insert(0, 'AAA '), editA);
    await waitFor(() => B.text.toString().startsWith('AAA '), 'A at B');
    B.doc.transact(() => B.text.insert(B.text.length, 'BBB\n'), editB);
    await waitFor(() => A.text.toString().endsWith('BBB\n'), 'B at A');
    await callAs({ client: 'Smoke agent' }, 'script_insert_after', { project_id: L.project.id, anchor: 'Hello there.', text: ' Agent line.' });
    await waitFor(() => A.text.toString().includes('Agent line.') && B.text.toString().includes('Agent line.'), 'the agent edit');
    uA.undo();
    await waitFor(() => !B.text.toString().includes('AAA'), 'A\'s undo at B');
    assert.equal(A.text.toString(), '# Undo\n\nHello there. Agent line.\nBBB\n', 'A\'s undo took back A\'s edit only');
    assert.equal(uA.undoStack.length, 0, 'A has nothing else to undo: B\'s and the agent\'s edits are not in A\'s history');
    uB.undo();
    await waitFor(() => A.text.toString() === '# Undo\n\nHello there. Agent line.\n', 'B\'s undo at A');
    uA.redo();
    await waitFor(() => B.text.toString() === 'AAA # Undo\n\nHello there. Agent line.\n', 'A\'s redo at B');
    await waitFor(() => fs.readFileSync(L.file, 'utf8') === B.text.toString(), 'the file');
  } finally { await L.done(); }
});

const CUE_SCRIPT = ['# Cue test', '', '## One', '', 'First paragraph stays.', '', '[PICTURE: first picture]', '', 'Doomed paragraph goes.', '',
  '[PICTURE: doomed picture one]', '[PLAY ~5 s: doomed clip]', '', '[BREAK ~11 s: doomed break]', '[VERIFY: check this fact]', '',
  '[IMAGE: doomed image]', '[PICTURE GAP: doomed gap]', '', 'Next paragraph keeps its notes.', '', '[PICTURE: next picture]', '', '## Two', '',
  '[PICTURE: under the heading]', '', 'Trimmed paragraph keeps its cues here.', '', '[PICTURE: trimmed picture]', ''].join('\n');
const CUE_AFTER = CUE_SCRIPT.replace('Doomed paragraph goes.\n\n[PICTURE: doomed picture one]\n[PLAY ~5 s: doomed clip]\n\n[BREAK ~11 s: doomed break]\n[VERIFY: check this fact]\n\n[IMAGE: doomed image]\n[PICTURE GAP: doomed gap]\n\n', '[VERIFY: check this fact]\n\n');

await test('picture notes go with their paragraph: the cue lines under a deleted paragraph are deleted too, other notes and edits keep theirs', async () => {
  const SC = await import('../shared/script.mjs');
  const apply = (text, ranges) => ranges.reduce((t, x) => t.slice(0, x.from) + t.slice(x.to), text);
  const kOf = (text, start) => SC.scriptLayout(text).blocks.findIndex((b) => b.text.startsWith(start));
  const del = SC.paragraphDeletion(CUE_SCRIPT, kOf(CUE_SCRIPT, 'Doomed'));
  assert.equal(del.cues, 5, 'PICTURE, PLAY, BREAK, IMAGE and PICTURE GAP; not VERIFY');
  assert.equal(apply(CUE_SCRIPT, del.ranges), CUE_AFTER, 'up to the next paragraph; a [VERIFY] line stays');
  const crlf = CUE_SCRIPT.replace(/\n/g, '\r\n');
  assert.equal(apply(crlf, SC.paragraphDeletion(crlf, kOf(crlf, 'Doomed')).ranges), CUE_AFTER.replace(/\n/g, '\r\n'), 'CR LF files too');
  const last = SC.paragraphDeletion(CUE_SCRIPT, kOf(CUE_SCRIPT, 'Trimmed'));
  assert.equal(apply(CUE_SCRIPT, last.ranges), CUE_SCRIPT.replace('\n\nTrimmed paragraph keeps its cues here.\n\n[PICTURE: trimmed picture]', ''), 'the last paragraph: the file keeps its own ending');
  assert.equal(SC.paragraphDeletion(CUE_SCRIPT, kOf(CUE_SCRIPT, 'Next')).cues, 1, 'stops at the heading: the cue under "## Two" is not his');
  const notes = '# T\n\n## A\n\nSpoken.\n\n# NOT SPOKEN\n\nA working note.\n\n[PICTURE: stays]\n';
  assert.equal(SC.paragraphDeletion(notes, kOf(notes, 'A working')).cues, 0, 'only spoken paragraphs own cues');
  assert.equal(SC.paragraphDeletion(CUE_SCRIPT, kOf(CUE_SCRIPT, 'Doomed'), { skip: (b) => b.text.startsWith('[IMAGE') }).cues, 3, 'a cue block someone has open stays');
  for (const [orig, value, gone] of [['Some words here.', '', true], ['Some words here.', '   ', true], ['Some words here.', 'Some words.', false],
    ['Words.\n[PICTURE: x]', '[PICTURE: x]', true], ['Words.\n[PICTURE: x]', '[PICTURE: y]', false], ['Words.\n[VERIFY: x]', '[VERIFY: x]', false], ['[PICTURE: only]', '[PICTURE: only]', false]]) assert.equal(SC.removesParagraph(orig, value), gone, JSON.stringify([orig, value]));
  const page = fs.readFileSync(new URL('../public/js/script.js', import.meta.url), 'utf8');
  assert.match(page, /removesParagraph\(ed\.original, value\) \? paragraphDeletion\(/, 'the editor uses it');
});

await test('live script: deleting a paragraph takes its picture notes in one edit: synced, one undo brings both back, an agent\'s delete too', async () => {
  const SC = await import('../shared/script.mjs');
  const L = await liveBench(CUE_SCRIPT);
  try {
    const A = L.client('Tab A'), B = L.client('Tab B');
    await Promise.all([A.provider.whenSynced, B.provider.whenSynced]);
    const uA = L.LS.createUndoManager(L.D, A.text), mine = { page: true };
    uA.addTrackedOrigin(mine);
    // what the page does when a box is emptied: one transaction with this window's origin
    const text = A.text.toString(), j = SC.scriptLayout(text).blocks.findIndex((b) => b.text === 'Doomed paragraph goes.');
    const del = SC.paragraphDeletion(text, j);
    A.doc.transact(() => { for (const x of del.ranges) A.text.delete(x.from, x.to - x.from); }, mine);
    uA.stopCapturing();
    await waitFor(() => B.text.toString() === CUE_AFTER, 'the deletion at B');
    await waitFor(() => fs.readFileSync(L.file, 'utf8') === CUE_AFTER, 'the file');
    assert.equal(uA.undoStack.length, 1, 'one step');
    uA.undo();
    await waitFor(() => B.text.toString() === CUE_SCRIPT, 'one undo brings the paragraph and its notes back, at B too');
    // an agent deleting a paragraph (script_replace with nothing) takes its notes too
    const r = await callAs({ client: 'Smoke agent' }, 'script_replace', { project_id: L.project.id, old_text: 'Next paragraph keeps its notes.', new_text: '' });
    assert.equal(r.picture_notes_removed, 1);
    await waitFor(() => A.text.toString() === CUE_SCRIPT.replace('Next paragraph keeps its notes.\n\n[PICTURE: next picture]\n\n', ''), 'the agent\'s deletion');
    // editing or trimming a paragraph keeps its cues
    await callAs({ client: 'Smoke agent' }, 'script_replace', { project_id: L.project.id, old_text: 'Trimmed paragraph keeps its cues here.', new_text: 'Trimmed paragraph.' });
    await waitFor(() => A.text.toString().endsWith('Trimmed paragraph.\n\n[PICTURE: trimmed picture]\n'), 'the trimmed paragraph keeps its cue');
  } finally { await L.done(); }
});

await test('live script: the block open in a box is locked: agents are refused, an outside write waits and is merged when the box closes', async () => {
  const L = await liveBench('# Lock test\n\n## 0 — Hook\n\nThe first paragraph, open in a box.\n\nThe second paragraph, free to edit.\n');
  const read = () => fs.readFileSync(L.file, 'utf8'), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const A = L.client('Creator'), B = L.client('Tab B');
    await Promise.all([A.provider.whenSynced, B.provider.whenSynced]);
    const pid = L.project.id, agent = { client: 'Smoke agent' };
    // A opens the first paragraph in a box, as the page does: a lock whose edges sit on the line breaks around the block
    const t = A.text.toString(), from = t.indexOf('The first'), to = t.indexOf('in a box.') + 9;
    const rel = (i, assoc) => L.D.Y.relativePositionToJSON(L.D.Y.createRelativePositionFromTypeIndex(A.text, i, assoc));
    A.awareness.setLocalStateField('lock', { from: rel(from, -1), to: rel(to, 0), at: Date.now() });
    await waitFor(async () => (await callAs(agent, 'script_read', { project_id: pid })).blocks_in_use?.[0]?.by === 'Creator', 'the lock at the app');
    await assert.rejects(callAs(agent, 'script_replace', { project_id: pid, old_text: 'open in a box', new_text: 'changed by the agent' }), /Block in use by Creator, retry later/);
    await assert.rejects(callAs(agent, 'script_insert_after', { project_id: pid, anchor: 'open in a box.', text: ' More.' }), /in use by Creator/);   // its edge counts too
    assert.ok((await callAs(agent, 'script_replace', { project_id: pid, old_text: 'free to edit', new_text: 'edited by the agent' })).changed, 'the rest stays live');
    await waitFor(() => read().includes('edited by the agent') && B.text.toString().includes('edited by the agent'), 'the agent edit everywhere');
    // another program rewrites the file, changing the locked block and the free one: it waits, and nothing writes over it
    fs.writeFileSync(L.file, read().replace('The first paragraph', 'The FIRST paragraph').replace('edited by the agent', 'edited by the agent and a program'));
    await sleep(1500);
    B.doc.transact(() => B.text.insert(B.text.length, 'Tab B adds a line.\n'), 'typing');
    await sleep(1800);
    assert.ok(!/FIRST|and a program/.test(A.text.toString()), 'held while the box is open');
    assert.match(read(), /The FIRST paragraph/, 'the outside write is still in the file, not written over');
    // A closes the box with its own words in the same block (the box's text first, then the lock off), and the held write merges
    const cur = A.text.toString(), at = cur.indexOf('open in a box');
    A.doc.transact(() => { A.text.delete(at, 'open in a box'.length); A.text.insert(at, 'kept open by the creator'); }, 'box');
    A.awareness.setLocalStateField('lock', null);
    await waitFor(() => { const a = A.text.toString(); return a.includes('The FIRST paragraph, kept open by the creator.') && a.includes('edited by the agent and a program') && a.includes('Tab B adds a line.') && B.text.toString() === a && read().replace(/\r\n/g, '\n') === a; }, 'the held write merged once the box closed');
    assert.ok((await callAs(agent, 'script_replace', { project_id: pid, old_text: 'kept open by the creator', new_text: 'free again' })).changed, 'the block is free again');
  } finally { await L.done(); }
});

await test('live script: "Save as new version" keeps every window in the same document: nothing reloads, an open box stays locked, later edits go to the new file', async () => {
  const original = '# Version test\r\n\r\nFirst paragraph.\r\n\r\nSecond paragraph, open in a box.\r\n';
  const L = await liveBench(original);
  const read = (f) => fs.readFileSync(f, 'utf8');
  try {
    const notes = [];
    const mk = (name) => { const c = L.client(name, { onControl: (m) => { notes.push({ who: name, ...m }); if (m.t === 'renamed') c.provider.setUrl(L.url.replace(/file=[^&]+/, 'file=' + encodeURIComponent(m.name))); } }); return c; };
    const A = mk('Creator'), B = mk('Tab B');
    await Promise.all([A.provider.whenSynced, B.provider.whenSynced]);
    const docA = A.doc, pid = L.project.id, agent = { client: 'Smoke agent' };
    // Tab B has the second paragraph open in a box
    const t = B.text.toString(), from = t.indexOf('Second'), to = t.indexOf('in a box.') + 9;
    const rel = (i, assoc) => L.D.Y.relativePositionToJSON(L.D.Y.createRelativePositionFromTypeIndex(B.text, i, assoc));
    B.awareness.setLocalStateField('lock', { from: rel(from, -1), to: rel(to, 0), at: Date.now() });
    await waitFor(async () => (await callAs(agent, 'script_read', { project_id: pid })).blocks_in_use?.[0]?.by === 'Tab B', 'the lock at the app');
    // the creator saves a new version (Tab B's open box does not stop it)
    const r = L.live.newVersionLive(L.project, { name: 'live_en_script_v001.md', clientId: A.doc.clientID });
    assert.equal(r.name, 'live_en_script_v002.md');
    await waitFor(() => ['Creator', 'Tab B'].every((w) => notes.some((m) => m.who === w && m.t === 'renamed')), 'both windows told the new name');
    const ren = notes.find((m) => m.t === 'renamed');
    assert.equal(ren.name, 'live_en_script_v002.md'); assert.equal(ren.from, 'live_en_script_v001.md');
    assert.ok(!notes.some((m) => ['moved', 'reset', 'error'].includes(m.t)), 'no window is sent to reopen anything');
    assert.equal(A.provider.status, 'connected'); assert.equal(B.provider.status, 'connected'); assert.equal(A.doc, docA, 'the same document');
    const v2 = path.join(L.sdir, r.name);
    assert.equal(read(v2), original, 'the new version is the text, CRLF kept');
    assert.ok(!fs.existsSync(L.file), 'the old file left the script folder');
    // the lock still holds after the save
    await assert.rejects(callAs(agent, 'script_replace', { project_id: pid, old_text: 'open in a box', new_text: 'x' }), /Block in use by Tab B/);
    // Tab B keeps its box: its words go into the new file, with A's typing
    const cur = B.text.toString(), at = cur.indexOf('open in a box');
    B.doc.transact(() => { B.text.delete(at, 'open in a box'.length); B.text.insert(at, 'kept after the new version'); }, 'box');
    B.awareness.setLocalStateField('lock', null);
    A.doc.transact(() => A.text.insert(A.text.length, 'A types after the save.\n'), 'typing');
    await waitFor(() => { const a = A.text.toString(); return a.includes('kept after the new version') && a.includes('A types after the save.') && B.text.toString() === a && read(v2).replace(/\r\n/g, '\n') === a; }, 'later edits in the new file');
    // a dropped connection comes back to the new file, same document
    A.provider.ws.close();
    await waitFor(() => A.provider.status === 'connected' && A.provider.ws?.readyState === 1, 'A reconnected');
    A.doc.transact(() => A.text.insert(0, 'After a reconnect. '), 'typing');
    await waitFor(() => read(v2).startsWith('After a reconnect. '), 'an edit after the reconnect in the new file');
    assert.equal(A.doc, docA);
  } finally { await L.done(); }
});

await test('live script: "Script only" hides every note on the block page', async () => {
  const SC = await import('../shared/script.mjs');
  // the page draws each block with blockHtml; "Script only" is this CSS rule on what it draws
  assert.match(fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8'), /\.sc-paper\.solo :is\(\.sc-chip, \.sc-mark, \.sc-note, \.sc-notes\), \.sc-paper\.solo \.sc-b\.t-cue\[data-zone="spoken"\] \{ display: none; \}/);
  const page = (text, solo) => {
    const L = SC.scriptLayout(text);
    return L.blocks.map((b, k) => {
      if (solo && (L.zone[k] === 'notes' || (L.zone[k] === 'spoken' && b.type === 'cue'))) return '';
      let html = SC.blockHtml(b, L.zone[k]);
      if (solo) html = html.replace(/<(span|sup|aside) class="sc-(?:chip|mark|note)[^"]*"[^>]*>[\s\S]*?<\/\1>/g, '');
      return html.replace(/<[^>]+>/g, '');
    }).filter(Boolean).join('\n');
  };
  const text = '# Title\n\n> **Draft v002, test.** header\n\n## How to read this draft\n\n- Plain paragraphs are spoken.\n\n## 0 — Hook\n\nFirst line of the hook. *⟳ L1* And more [VERIFY: a fact].\n\n[PICTURE: a clip]\n[IMAGE: a image]\n\n[BREAK: 20 s]\n\nSecond paragraph *✓ L1* pays it off.\n\n# NOT SPOKEN\n\nNotes here.\n';
  const solo = page(text, true), all = page(text, false);
  for (const s of ['Title', '0 — Hook', 'First line of the hook.', 'And more', 'pays it off']) assert.ok(solo.includes(s), 'Script only lost: ' + s);
  assert.doesNotMatch(solo, /PICTURE|IMAGE|VERIFY|BREAK|L1|Plain paragraphs|Draft v002|NOT SPOKEN|Notes here/);
  for (const s of ['PICTURE: a clip', 'IMAGE: a image', 'VERIFY: a fact', '⟳ L1', 'Notes here']) assert.ok(all.includes(s), 'Script + pictures lost: ' + s);
  assert.doesNotMatch(page(text.replaceAll('\n', '\r\n'), true), /PICTURE|IMAGE|VERIFY|NOT SPOKEN/);
});
await test('Preview never shows a title option that was deleted or used (the title looked at falls back to the chosen one)', async () => {
  const sug = (id, value, status = 'new') => ({ id, kind: 'title', value, status });
  const p = { title: 'Chosen', titles: [{ id: 't1', text: 'Saved B' }, { id: 't2', text: 'Saved C' }], suggestions: [sug('s1', 'AI D'), sug('s2', 'AI old', 'dismissed')] };
  assert.deepEqual(A.titleChoices(p), ['Chosen', 'Saved B', 'Saved C', 'AI D']);
  for (const t of ['Saved B', 'Saved C', 'AI D']) assert.equal(A.lookableTitle(p, t), t);
  assert.equal(A.lookableTitle(p, 'Chosen'), null, 'the chosen title is not "another" title');
  assert.equal(A.lookableTitle(p, 'AI old'), null, 'a dismissed AI option');
  // one option deleted
  const one = { ...p, titles: [p.titles[0]] };
  assert.equal(A.lookableTitle(one, 'Saved C'), null);
  assert.equal(A.lookableTitle(one, 'Saved B'), 'Saved B');
  // bulk delete: every saved option and the AI's dismissed
  const bulk = { ...p, titles: [], suggestions: p.suggestions.map((s) => ({ ...s, status: 'dismissed' })) };
  for (const t of ['Saved B', 'Saved C', 'AI D']) assert.equal(A.lookableTitle(bulk, t), null);
  assert.deepEqual(A.titleChoices(bulk), ['Chosen']);
  // the option looked at became the chosen title
  assert.equal(A.lookableTitle({ ...p, title: 'Saved C' }, 'Saved C'), null);
  // guardrail: Preview reads the looked-at title in one place only (lookedAtTitle), which applies the rule above
  const steps = fs.readFileSync(new URL('../public/js/steps.js', import.meta.url), 'utf8');
  const reads = steps.match(/look\.title(?!\s*=[^=])/g) || [];
  assert.equal(reads.length, 1, `look.title is read ${reads.length} times in steps.js; read it through lookedAtTitle()`);
  assert.match(steps, /return \(look\.title = lookableTitle\(p, look\.title\)\)/);
});
/** The page's preview.js, loaded in Node (its one import pointed at the file on disk). */
async function loadPreview() {
  const src = fs.readFileSync(new URL('../public/js/preview.js', import.meta.url), 'utf8');
  return { src, YP: await import('data:text/javascript;base64,' + Buffer.from(src.replace("from '/shared/format.mjs'", `from '${new URL('../shared/format.mjs', import.meta.url).href}'`)).toString('base64')) };
}

await test('Title & thumbnail shows the card in the project preview at the top: Preview\'s renderer, the chosen title and thumbnail, a hovered option tried without choosing it', async () => {
  const steps = fs.readFileSync(new URL('../public/js/steps.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const pkg = steps.slice(steps.indexOf('function packageStep()'), steps.indexOf('\naddEventListener(\'paste\''));
  assert.match(pkg, /renderCard\(liveHost, \{ variant: phone \? 'home-phone' : 'home-desktop', theme: S\.prefs\.theme, video: draftVideo\(\{ title: trying\.title \?\? undefined, thumbId: trying\.thumb \|\| undefined \}\), effects: \{ safeZones: thumbFx\.safe, guides: guidesNow\(\) \} \}\)/, 'the same card renderer and draft video as Preview, in the app\'s theme; the Test toggles act on it');
  assert.match(pkg, /const out = page\('Title & thumbnail', null,\n\s+h\('div\.tt-grid', liveCard, titleCard\)\);/, 'the card (left) and the title (right) at the top of the step, nothing below them');
  assert.match(pkg, /liveCard = h\('section\.card\.live-card', liveHead, mount\(lookBody, liveHost, lookTools\), thumbPanel, feedbackBlock\(\['thumbnail', 'package'\]\)\);/, 'the Test toggles beside the card, the variants right under it, the critique across the card');
  assert.match(fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8'), /\.fb-text \{ columns: 200px 4;/, 'AI critiques flow into columns where there is room');
  assert.match(pkg, /const z = tall && tall\[0\]<=tall\[1\] \? 1 : Math\.max\(1, Math\.min\(LIVE_MAX_ZOOM, \(lookBody\.clientWidth - LIVE_TOOLS_ROOM\) \/ \(parseFloat\(solo\.style\.width\) \|\| 373\)\)\);/, 'the card grows to fill the room beside the toggles, never below real size');
  assert.match(pkg, /liveScale\.textContent = liveZoom \? `\$\{Math\.round\(z \* 100\)\}%` : '';/, 'the head says by how much it is enlarged');
  assert.doesNotMatch(pkg, /thumb-big|button\.variant\.add/, 'no full-size copy of the thumbnail, no big Add tile');
  assert.match(pkg, /h\('div\.option-list', options\.map\(/, 'the options scroll in their own box');
  assert.match(pkg, /const titleCard = h\('section\.card\.title-card', [^\n]+titleOptions, feedbackBlock\(\['title'\]\), thumbWords, realSizes\);/, 'the words on the thumbnail and the real sizes sit under the title options');
  assert.match(steps, /const REAL_SIZES = \[\['suggested', 'Compact', \['suggested'\]\], \['phone', 'Phone', \['home-phone'\]\], \['search', 'List', \['search-desktop'\]\], \['tv', 'TV', \['tv'\]\]\];/, 'one surface at a time, no Desktop home (it repeated the card at the top)');
  assert.match(pkg, /CARD_VARIANTS\.filter\(\(\[variant\]\) => shown\.includes\(variant\)\)/);
  assert.doesNotMatch(pkg, /field\('Words on your thumbnail image/, 'no paragraph under the words field: its explanation is the label\'s tooltip');
  const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.option-list \{ max-height: 252px; overflow-y: auto;/, 'about six options, then the list scrolls in its own box');
  assert.match(css, /@media \(max-width: 1180px\) \{ \.tt-grid \{ grid-template-columns: minmax\(0, 1fr\); \} \}/, 'narrow windows stack the columns');
  assert.match(pkg, /button\.option-text', \{[^\n]*onclick: \(\) => \{ tryHold = true; o\.use\(\); \}, onmouseenter: \(\) => tryOut\('title', o\.text\), onmouseleave: \(\) => tryOut\('title', null\)/, 'hovering a title option tries it');
  assert.match(pkg, /button\.variant-img', \{[^\n]*onmouseenter: \(\) => tryOut\('thumb', t\.id\), onmouseleave: \(\) => tryOut\('thumb', null\)/, 'hovering a thumbnail tries it');
  assert.match(steps, /let tryHold = false;\naddEventListener\('pointermove', \(\) => \{ tryHold = false; \}/, 'after a click the card shows what was chosen until the pointer moves');
  assert.match(pkg, /softFns\.push\(\(keys\) => \{ if \(keys\.some\(\(k\) => \['title', 'idea', 'activeThumb', 'durationSec', 'channelId'\]\.includes\(k\)\)\) \{ drawTitleInfo\(\); drawStrip\(\); drawLiveCard\(\); \} \}\);/, 'typing, a choice or the duration redraws it at once');
  // the draft video the card shows: a title or thumbnail being tried replaces the chosen one, nothing else changes
  assert.match(fs.readFileSync(new URL('../public/js/state.js', import.meta.url), 'utf8'), /export function draftVideo\(\{ thumbId, title \} = \{\}\) \{[\s\S]{0,200}const t = \(thumbId && p\.thumbnails\.find\(\(x\) => x\.id === thumbId\)\) \|\| activeThumbnail\(p\);[\s\S]{0,120}title: \(title \?\? p\.title\)/);
});
await test('Thumbnail guides: off, 2x2 or 3x3 lines (light over dark) on the big view and the draft card, one remembered choice', async () => {
  const { YP, src } = await loadPreview();
  assert.equal(YP.guidesSvg('off'), ''); assert.equal(YP.guidesSvg(undefined), ''); assert.equal(YP.guidesSvg('5'), '');
  const d = (svg) => /class="g-line" d="([^"]+)"/.exec(svg)?.[1];
  assert.equal(d(YP.guidesSvg('4')), 'M50 0V100M0 50H100', '2x2: one line each way through the middle');
  assert.equal(d(YP.guidesSvg('9')), 'M33.333 0V100M0 33.333H100M66.667 0V100M0 66.667H100', '3x3: the thirds');
  for (const g of ['4', '9']) assert.match(YP.guidesSvg(g), /<path class="g-edge" d="[^"]+"\/><path class="g-line"/, 'a dark edge under the light line');
  assert.match(src, /if \(v\.isDraft\) h \+= guidesSvg\(ctx\.e\.guides\);/, 'only on the draft card');
  const css = fs.readFileSync(new URL('../public/css/preview.css', import.meta.url), 'utf8');
  assert.match(css, /\.thumb-guides \.g-line \{ stroke: rgba\(255, 255, 255, \.95\); stroke-width: calc\(1px \* var\(--mock-inv, 1\)\); \}/);
  const steps = fs.readFileSync(new URL('../public/js/steps.js', import.meta.url), 'utf8');
  assert.match(steps, /safeZones: pv\.safeZones, guides: guidesNow\(\) \}/, 'Preview passes the choice to the draft card');
  assert.equal((steps.match(/guidesControl\(/g) || []).length, 3, 'the control is in the Test row and in More → Stress tests');
  assert.match(steps, /S\.prefs\.preview\.guides = v; savePrefs\(\)/, 'remembered with the other tests');
  assert.match(fs.readFileSync(new URL('../public/js/state.js', import.meta.url), 'utf8'), /vision: 'none', guides: 'off' \}/);
});

await test('app menu: Restart tries the new code on a spare port, runs it in a new process and keeps the window; Quit closes both', async () => {
  const { spawn, execFileSync } = await import('node:child_process'), net = await import('node:net'), { fileURLToPath } = await import('node:url');
  const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const dir = path.join(tmp, 'restart'), wlog = path.join(dir, 'windows.txt'), fake = path.join(dir, 'window.mjs');
  fs.mkdirSync(dir, { recursive: true });
  // a stand-in for the browser window: notes that it started, then stays until it is closed
  fs.writeFileSync(fake, "import fs from 'node:fs'; fs.appendFileSync(process.env.FAKE_WINDOW_LOG, process.pid + '\\n'); setInterval(() => {}, 1e9);\n");
  const env = { ...process.env, LAUNCHPAD_PORT: String(port), LAUNCHPAD_DATA: path.join(dir, 'data'), LAUNCHPAD_WINDOW_PROFILE: path.join(dir, 'profile'), LAUNCHPAD_LOG: path.join(dir, 'app-window.log'), LAUNCHPAD_ENGINE: fake, FAKE_WINDOW_LOG: wlog };
  delete env.LAUNCHPAD_WATCH; delete env.LAUNCHPAD_RESTARTING; delete env.LAUNCHPAD_ADOPT_WINDOW;
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
  const {request:fetch}=(await import('./local-client.mjs')).testClient(env);
  const base = `http://127.0.0.1:${port}`, about = () => fetch(base + '/api/app/about').then((r) => r.json()).catch(() => null);
  const post = (what, body = {}) => fetch(`${base}/api/app/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const app = spawn(process.execPath, [fileURLToPath(new URL('../app.mjs', import.meta.url))], { env, stdio: 'ignore', windowsHide: true });
  const pids = [app.pid];
  try {
    await waitFor(async () => (await about())?.pid && fs.existsSync(wlog), 'the app and its window', 20000);
    const a1 = await about(), win = +fs.readFileSync(wlog, 'utf8').trim();
    pids.push(win);
    assert.equal(a1.window, 'window'); assert.equal(a1.pid, app.pid); assert.equal(a1.newerOnDisk, false);
    let prev = a1;
    for (const round of [1, 2]) {   // twice: the kept window is handed on again; the second time an agent asks (restart_app; no page open to ask)
      const r = await post('restart', round === 2 ? { from: 'agent', reason: 'Smoke test update', by: 'smoke' } : {});
      assert.equal(r.ok, true, r.error); assert.equal(r.pid, prev.pid); assert.ok(r.checked_ms > 0, 'the new code was tried on a spare port first');
      await waitFor(async () => { const a = await about(); return a && a.pid !== prev.pid; }, `restart ${round}`, 25000);
      const a = await about();
      pids.push(a.pid);
      assert.ok(a.startedAt > prev.startedAt, 'a new process serves');
      await waitFor(() => !alive(prev.pid), 'the old process to end');
      assert.ok(alive(win), 'the same window stays open');
      if (process.platform === 'win32') assert.equal(+execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${a.pid}').ParentProcessId`], { encoding: 'utf8', windowsHide: true }), win, 'the new process belongs to the window');
      assert.equal(fs.readFileSync(wlog, 'utf8').trim().split('\n').length, 1, 'no second window');
      assert.equal(a.restart.api, 1); assert.equal(a.restart.failed, null);
      if (round === 2) assert.deepEqual([a.restart.last.reason, a.restart.last.by], ['Smoke test update', 'smoke']);
      prev = a;
    }
    const link = await fetch(base + '/api/open-link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({url:'https://example.com'}) });
    assert.equal(link.ok,false);

    await post('quit');
    await waitFor(() => !alive(win), 'the window to close', 12000);
    await waitFor(async () => !(await about()) && !alive(prev.pid), 'the app to stop', 12000);
    console.log(`      restarted twice (processes ${pids.slice(2).join(', ')}), one window kept, quit closed it`);
  } finally { for (const pid of pids) { try { process.kill(pid); } catch { /* ended */ } } }
});

const SCRIPT_SAMPLE = [
  '# A Test Video', '', '**Draft v001, script + picture plan, 2026-12-14.**', '',
  '## How to read', '', 'Cues like [PLAY ~N s] are not spoken. This line is never counted as narration at all.', '',
  '## Cold open', '', 'One two three four five six seven eight nine ten. [PICTURE: a city at night ~3 s]', '', '[PLAY ~5 s: the trailer shot]', '',
  '## The middle', '', 'Eleven twelve thirteen fourteen fifteen (pause ~2 s) sixteen seventeen eighteen nineteen twenty.', '', '[BREAK ~11-13 s: driving]', '',
  '# NOT SPOKEN', '', '| a | b |', '|---|---|', '| words here are not spoken | at all |', '',
].join('\n');

await test('tags replace or append without truncation', async () => {
  const Q = await import('../shared/ask.mjs');
  for (const n of ['', 'make them better', 'replace them, and add more variety']) assert.equal(Q.tagMode(n), 'replace', n);
  for (const n of ['add a few more', 'just 5 more tags', 'keep my tags and add some']) assert.equal(Q.tagMode(n), 'add', n);
  const p0 = store.createProject({ name: 'Tags test' });
  store.patchProject(p0.id, { tags: ['old one', 'old two'] });
  const { request } = act.addRequest(p0.id, { kind: 'tags', prompt: '' });
  const r1 = act.addSuggestions(p0.id, { kind: 'tags', items: [['new a', 'new b']], requestId: request.id });
  assert.equal(r1.added[0].mode, 'replace');
  act.resolveSuggestion(p0.id, r1.added[0].id, 'accept');
  assert.deepEqual(store.getProject(p0.id).tags, ['new a', 'new b'], 'accepting replaces every tag');
  const more = act.addRequest(p0.id, { kind: 'tags', prompt: 'add a few more' }).request;
  const r2 = act.addSuggestions(p0.id, { kind: 'tags', items: [['New A', 'extra c']], requestId: more.id });
  assert.equal(r2.added[0].mode, 'add'); assert.deepEqual(r2.added[0].value, ['extra c'], 'only the new tags');
  act.resolveSuggestion(p0.id, r2.added[0].id, 'accept');
  assert.deepEqual(store.getProject(p0.id).tags, ['new a', 'new b', 'extra c']);
  const long = Array.from({ length: 40 }, (_, i) => `a long descriptive tag number ${i}`);
  const fitted = A.fitTags(long);
  assert.deepEqual(fitted,long);

  const r3 = act.addSuggestions(p0.id, { kind: 'tags', items: [long] });
  assert.deepEqual(r3.added[0].value,long);
});

await test('"Also decide", "On upload day" and the phone/TV tick are gone; readiness counts only what is shown; stored values stay', async () => {
  const src = fs.readFileSync(new URL('../public/js/steps.js', import.meta.url), 'utf8');
  for (const gone of ["'Also decide'", 'On upload day', 'UPLOAD_STEPS', 'Checked on phone and TV', "aiBlock('pinned_comment'", "'hashtags', 'pinned_comment'"]) assert.ok(!src.includes(gone), 'still on the page: ' + gone);
  const Q = await import('../shared/ask.mjs');
  assert.ok(!Q.ASK.pinned_comment, 'no pinned-comment Ask AI');
  const p0 = store.createProject({ name: 'Kept values' });
  store.patchProject(p0.id, { checklist: { extras: true, up_video: true } });
  const p = store.getProject(p0.id);
  assert.equal(p.checklist.up_video, true);
  const ids = A.analyzeProject(p).readiness.items.map((i) => i.id);
  assert.deepEqual(ids, ['title', 'thumbnail', 'compared', 'description', 'tags', 'chapters']);
});

await test('Preview status belongs to the local project', async () => {
  const p0 = store.createProject({ name: 'Previewed' });
  const item = (p) => A.analyzeProject(p).readiness.items.find((i) => i.id === 'compared');
  assert.equal(item(store.getProject(p0.id)).done, false);

  store.patchProject(p0.id, { checklist: { ...store.getProject(p0.id).checklist, previewed: true } });
  assert.equal(item(store.getProject(p0.id)).done, true, 'saved, so it holds after a reload and reaches other windows');

});

await test('video length: estimated from the script (spoken words at a pace, plus breaks and pauses); a typed length wins', async () => {
  const D = await import('../shared/duration.mjs');
  const t = D.scriptTiming(SCRIPT_SAMPLE);
  assert.equal(t.words, 20, 'narration only: not the header, How to read, cues, notes or NOT SPOKEN');
  assert.equal(t.playSec, 5 + 2 + 12, 'PLAY 5 s + pause 2 s + BREAK 11-13 s (averaged); a PICTURE cue is not a pause');
  const e = D.estimateFromScript(SCRIPT_SAMPLE);
  assert.equal(e.wpm, 150); assert.equal(e.basis, 'default'); assert.equal(e.sec, 8 + 19);
  const c = D.estimateFromScript(SCRIPT_SAMPLE, { wpm: 200, basis: 'channel', videos: 3 });
  assert.equal(c.sec, 6 + 19); assert.match(D.estimateBasis(c), /your profile's pace, 200 words a minute from 3 finished videos/);
  assert.equal(D.durationOf({ durationSec: null, durationEst: e }), e.sec);
  assert.equal(D.durationOf({ durationSec: 600, durationEst: e }), 600, 'typed by hand wins');
  assert.equal(D.durationOf({ durationSec: null }), null);
  const chap = [{ t: 0, title: 'a' }, { t: 60, title: 'b' }, { t: 1200, title: 'c' }];
  const pr = { title: 't', chapters: chap, durationSec: null, durationEst: { sec: 600 } };
  assert.ok(A.analyzeProject(pr).chapters.checks.some((x) => x.level === 'bad'), 'chapters are checked against the estimate');
  assert.equal(D.estimateFromScript(''), null);
  const est = await import('../lib/estimate.mjs');
  assert.deepEqual(est.channelRate(null), { wpm: 150, basis: 'default', videos: 0 });
});

await test('Preview: any video can be dragged into the place of another; one Shuffle button reshuffles everything and drops dragged orders', async () => {
  const O = await import('../shared/order.mjs');
  const vids = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  assert.deepEqual(O.reorderVideos(vids, 2, 'home', 'd', 'a'), { ids: ['d', 'a', 'b', 'c'], slot: 3 }, 'moved up: before the target; the draft keeps its neighbours');
  assert.deepEqual(O.reorderVideos(vids, 1, 'home', 'a', 'c'), { ids: ['b', 'c', 'a', 'd'], slot: 1 }, 'moved down: after the target');
  assert.deepEqual(O.reorderVideos(vids, 3, 'home', 'a', 'draft'), { ids: ['b', 'a', 'c', 'd'], slot: 2 }, 'dropped on the draft: takes its place');
  assert.deepEqual(O.reorderVideos(vids, 1, 'watch', 'c', 'b').ids, ['a', 'c', 'b', 'd'], 'Suggested: the playing video stays first');
  assert.equal(O.reorderVideos(vids, 1, 'watch', 'a', 'b'), null, 'the playing video does not move');
  assert.equal(O.reorderVideos(vids, 1, 'home', 'b', 'b'), null);
  assert.deepEqual(O.applyOrder([...vids, { id: 'e' }], ['c', 'a']).map((v) => v.id), ['c', 'a', 'b', 'd', 'e'], 'videos new since then go after');
  const steps = fs.readFileSync(new URL('../public/js/steps.js', import.meta.url), 'utf8'), state = fs.readFileSync(new URL('../public/js/state.js', import.meta.url), 'utf8'), ui = fs.readFileSync(new URL('../public/js/ui.js', import.meta.url), 'utf8');
  assert.equal((steps.match(/pv-shuffle/g) || []).length, 1, 'one Shuffle button'); assert.match(steps, /title: 'Shuffle'/);
  assert.match(state, /export function reshuffle\(\) \{[^\n]*delete S\.prefs\.orders\[S\.project\.id\]/, 'Shuffle drops dragged orders');
  assert.ok(!/\bdice:/.test(ui), 'the dice icon is gone');
  const yp = fs.readFileSync(new URL('../public/js/preview.js', import.meta.url), 'utf8');
  assert.match(yp, /onReorder/); assert.match(yp, /data-vid=/);
});

await test('Ask AI near-instant: one prompt per kind with only what it needs, the script as a cached digest (the full spoken script for description, chapters and package review), the model per client', async () => {
  const Q = await import('../shared/ask.mjs');
  const long = SCRIPT_SAMPLE + '\n' + Array.from({ length: 200 }, (_, i) => `## Part ${i}\n\nThis section number ${i} has words that keep going and going for the test.\n`).join('\n');
  const proj = { language: 'en', title: 'Is It a Masterpiece?', idea: { angle: 'the honest take', keyword: 'masterpiece' }, titles: [{ text: 'Old option' }], tags: ['a'], script: { text: long }, durationSec: null, competitors: { videos: [] } };
  const kinds = Object.keys(Q.ASK);
  assert.deepEqual(kinds.sort(), ['chapters', 'description', 'ideas', 'package_review', 'tags', 'thumbnail_review', 'thumbnail_text', 'titles'].sort());
  for (const kind of kinds) {
    const fp = Q.fastPrompt(proj, { name: 'Chan' }, kind, '', { ownTitles: ['Why Sekiro changed my life'] });
    assert.ok(fp.text.includes(`Answer format: ${Q.ASK[kind].format}`), kind + ': the format');
    assert.ok(fp.text.includes('Profile: Chan') && fp.text.includes('Working title: Is It a Masterpiece?') && fp.text.includes('Angle: the honest take'), kind + ': title and angle');
    assert.ok(fp.text.includes('Why Sekiro changed my life'), kind + ': the channel voice');
    assert.ok(fp.system && fp.maxTokens > 0);
    if (Q.FULL_SCRIPT_KINDS.includes(kind)) {
      assert.ok(fp.text.includes('The full script as spoken') && fp.text.includes('## ~0:00 Cold open') && fp.text.includes('Eleven twelve thirteen fourteen fifteen sixteen seventeen'), kind + ': the whole spoken script');
      assert.ok(!fp.text.includes('Script digest') && !/\[PICTURE|PLAY|pause ~2/.test(fp.text) && !fp.text.includes('words here are not spoken') && !fp.text.includes('This line is never counted'), kind + ': no digest, cue lines or unspoken parts');
      continue;
    }
    assert.ok(!fp.text.includes('This section number 150 has words'), kind + ': never the whole script');
    assert.ok(fp.text.length < 16000, kind + ': short (' + fp.text.length + ')');
    if (kind !== 'thumbnail_review') assert.match(fp.text, /Script digest[\s\S]*~0:00 Cold open: One two three/, kind + ': the digest');
  }
  const titles = Q.fastPrompt(proj, null, 'titles', 'shorter'), tags = Q.fastPrompt(proj, null, 'tags', '');
  assert.ok(titles.text.includes('Old option') && titles.text.includes('shorter'));
  assert.ok(tags.tagMode === 'replace');

  assert.ok(Q.fastPrompt(proj, null, 'tags', 'add a few more').text.includes('Avoid repeating the existing tags (a)'));

  assert.match(Q.spokenScript(long), /^## ~0:00 Cold open\nOne two three/, 'the full script: sections with their estimated start, spoken words only');
  assert.ok(Q.spokenScript('## A\n\nFirst paragraph.\n\n' + 'Second paragraph keeps going. '.repeat(20)).includes('keeps going. Second paragraph keeps going.'), 'every paragraph, not just the first');
  assert.ok(Q.spokenScript('## A\n\n' + 'word '.repeat(30000), 150, 1000).length <= 1002, 'capped');
  const d1 = Q.scriptDigest(long), d2 = Q.scriptDigest(long);
  assert.equal(d1, d2); assert.ok(d1.length <= 3700);
  assert.notEqual(Q.scriptDigest(long.replace('One two three', 'Uno dos tres')), d1, 'a changed script gets a new digest');
  assert.equal(Q.modelFamily('claude-code'), 'sonnet'); assert.equal(Q.modelFamily('Claude Desktop'), 'sonnet');
  assert.equal(Q.modelFamily('codex-mcp-client'), 'luna'); assert.equal(Q.modelFamily('OpenAI Agents'), 'luna');
  assert.equal(Q.modelFamily('cursor-vscode'), null, 'any other client: he is asked'); assert.equal(Q.modelFamily('cursor-vscode', { 'cursor-vscode': 'my-model' }), 'my-model');
});

const ai = await import('../lib/ai.mjs');
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timed out waiting'); };

await test('Ask AI near-instant: a client that can sample answers at once (fake client), asked for its model; long titles retained', async () => {
  const p0 = store.createProject({ name: 'Sampling' });
  store.patchProject(p0.id, { title: 'Working title', script: { text: SCRIPT_SAMPLE } });
  let asked = null;
  // Use separate queues so each bridge can poll without waiting for the previous one to expire.
  async function sampler(name, result) {
    const queue = await import('../lib/ai.mjs?poll=' + name);
    queue.host(() => {});
    queue.bridgePoll({ pid: process.pid, name, version: '9' }, {
      on() {},
      writeHead(status) { assert.equal(status, 200); },
      end(body) {
        asked = JSON.parse(body);
        queueMicrotask(() => queue.samplingAnswered({ jsonrpc: '2.0', id: asked.id, result }));
      },
    });
    return queue;
  }
  const claude = await sampler('claude-code', {
    role: 'assistant', model: 'claude-sonnet-test',
    content: { type: 'text', text: 'Sure! Here are the titles:\nThe First Real Option\n' + 'x'.repeat(120) + '\nThe Second Real Option' },
  });
  assert.equal(claude.status().samplers[0].model, 'sonnet');
  const { request } = act.addRequest(p0.id, { kind: 'titles', prompt: '' });
  claude.dispatch(p0.id, request.id);
  const p = await until(() => { const q = store.getProject(p0.id); return q.requests[0].status !== 'open' && q; });
  assert.match(asked.id, /^lp-/); assert.deepEqual(asked.params.modelPreferences.hints, [{ name: 'sonnet' }]);
  assert.equal(asked.params.includeContext, 'none'); assert.ok(asked.params.messages[0].content.text.includes('Answer format:'));
  const opts = p.suggestions.filter((s) => s.requestId === request.id);
  assert.deepEqual(opts.map(s => s.value), ['The First Real Option', 'x'.repeat(120), 'The Second Real Option']);
  assert.ok(opts.every((s) => s.source === 'claude-code' && s.model === 'claude-sonnet-test'));
  assert.equal(p.requests[0].via, 'sampling'); assert.equal(p.requests[0].modelHint, 'sonnet');
  // a client that is neither Claude nor OpenAI waits for him to pick its model, once
  const cursor = await sampler('cursor-vscode', {
    model: 'picked-1', content: [{ type: 'text', text: 'idea one\nidea two' }],
  });
  const r2 = act.addRequest(p0.id, { kind: 'ideas', prompt: '' }).request;
  cursor.dispatch(p0.id, r2.id);
  await until(() => store.getProject(p0.id).requests.find((r) => r.id === r2.id).needsModel === 'cursor-vscode');
  cursor.chooseModel('cursor-vscode', 'picked-1');
  await until(() => store.getProject(p0.id).requests.find((r) => r.id === r2.id).status === 'done');
  assert.deepEqual(asked.params.modelPreferences.hints, [{ name: 'picked-1' }]);
  assert.equal(store.getSettings().aiModels['cursor-vscode'], 'picked-1', 'remembered (and changeable in Settings)');
  // a client's reply over MCP reaches the transport, never answered back
  let got = null;
  assert.equal(await handleMessage({ jsonrpc: '2.0', id: 'lp-x', result: { content: { type: 'text', text: 'hi' } } }, { onResponse: (m) => { got = m; } }), null);
  assert.equal(got.id, 'lp-x');
});

ai.host(() => {});
await test('Ask AI near-instant: a responder waiting in wait_for_request gets the prompt the moment Generate is clicked', async () => {
  const p0 = store.createProject({ name: 'Responder' });
  store.patchProject(p0.id, { title: 'Working title', tags: ['old'], script: { text: SCRIPT_SAMPLE } });
  const waiting = handleMessage({ jsonrpc: '2.0', id: 'w1', method: 'tools/call', params: { name: 'wait_for_request', arguments: { wait_seconds: 5 } } }, { client: 'claude-code' }).then((r) => r.result.content[0].text);
  await until(() => ai.status().responders.length === 1);
  const { request } = act.addRequest(p0.id, { kind: 'tags', prompt: '' });
  ai.dispatch(p0.id, request.id);
  const reply = await waiting;
  assert.ok(String(reply).includes(`request_id "${request.id}"`) && String(reply).includes('Answer format:') && String(reply).includes('"model_hint": "sonnet"'));
  assert.equal(store.getProject(p0.id).requests[0].via, 'responder');
  const out = await ai.responderCall({ request_id: request.id, answer: 'gta 6, gta vi, grand theft auto 6', model: 'claude-sonnet-x', wait_seconds: 0 }, { client: 'claude-code', key: 'k1' });
  assert.match(out.saved, /Saved 1 option/); assert.equal(out.job, null);
  const p = store.getProject(p0.id), s = p.suggestions.find((x) => x.requestId === request.id);
  assert.deepEqual(s.value, ['gta 6', 'gta vi', 'grand theft auto 6']); assert.equal(s.mode, 'replace'); assert.equal(s.model, 'claude-sonnet-x');
  assert.equal(p.requests[0].status, 'done');
  // a request handed out and never answered goes back in line when that session asks again
  const r2 = act.addRequest(p0.id, { kind: 'ideas', prompt: '' }).request;
  ai.dispatch(p0.id, r2.id);
  const first = await ai.responderCall({ wait_seconds: 1 }, { client: 'claude-code', key: 'k2' });
  assert.equal(first.job.request_id, r2.id);
  const again = await ai.responderCall({ wait_seconds: 1 }, { client: 'claude-code', key: 'k2' });
  assert.equal(again.job.request_id, r2.id, 'given again, not lost');
  act.completeRequest(p0.id, r2.id, '', 'cancelled');
});

await test('Ask AI near-instant: with no sampling client and no responder the app says so in one line, and the request waits', async () => {
  const st = ai.status();
  assert.deepEqual([st.samplers.length, st.responders.length], [0, 0]);
  assert.match(st.responderLine, /wait_for_request/);
  const p0 = store.createProject({ name: 'Nobody' });
  const { request } = act.addRequest(p0.id, { kind: 'description', prompt: '' });
  ai.dispatch(p0.id, request.id);
  assert.equal(store.getProject(p0.id).requests[0].status, 'open'); assert.equal(ai.status().queued, 1);
  act.completeRequest(p0.id, request.id, '', 'cancelled'); ai.dispatch(p0.id, request.id);
  assert.equal(ai.status().queued, 0, 'a cancelled request leaves the line');
  const steps = fs.readFileSync(new URL('../public/js/steps.js', import.meta.url), 'utf8');
  assert.match(steps, /'Nobody can answer this right now'/);
  // how to start the responder: a "Copy responder prompt" button and an (i) with the steps (public/js/ai-help.js, shared
  // with the editor), never the whole prompt written out as a paragraph
  const help = fs.readFileSync(new URL('../public/js/ai-help.js', import.meta.url), 'utf8');
  assert.match(steps, /from '\.\/ai-help\.js'/); assert.match(help, /claude --model sonnet/); assert.match(help, /'Copy responder prompt'/);
  assert.ok(!/Start a responder for answers/.test(steps), 'steps.js writes the responder prompt out as a paragraph again');
  const mcpSrc = fs.readFileSync(new URL('../lib/mcp.mjs', import.meta.url), 'utf8'), aiSrc = fs.readFileSync(new URL('../lib/ai.mjs', import.meta.url), 'utf8');
  assert.ok(!/api[_-]?key|apiKey|anthropic\.com|openai\.com/i.test(aiSrc), 'never an API key or an AI service');
  assert.match(mcpSrc, /name: 'wait_for_request'/);
});

await test('Previously saved metadata remains readable', async () => {

  const p0 = store.createProject({ name: 'Visibility' });
  const file = path.join(store.projectDir(p0.id),'project.json');
  store.writeJson(file,{...p0, visibility:'schedule', publishAt:'2026-12-20T18:00'});
  store.patchProject(p0.id,{description:'Updated'});
  const p = store.getProject(p0.id); assert.equal(p.visibility, 'schedule'); assert.equal(p.publishAt, '2026-12-20T18:00');
});

// ---------- the video editor (lib/editor.mjs): commands, shared undo, notes, media pool, the hosted player ----------
await test('editor: an edit with no video is a normal state; every change is a command with one shared undo history', async () => {
  const editor = await import('../lib/editor.mjs');
  const id = editor.createEdit({ name: 'Scratch edit' });
  let d = editor.describe(id);
  assert.equal(d.kind, 'own'); assert.equal(d.videoDir, null); assert.equal(d.clips.length, 0); assert.equal(d.files.planExists, false); assert.ok(d.duration > 0);
  assert.deepEqual(d.tracks.map((t) => t.id), ['gfx', 'v2', 'v1', 'a:game', 'a:music']);   // top track = drawn on top
  assert.ok(editor.listEdits().some((e) => e.id === id && e.kind === 'own'));
  assert.throws(() => editor.run(id, [{ op: 'add', src: 'C:/Windows/notepad.mp4', start_s: 0 }]), /outside this video's footage/);
  const r = editor.run(id, [{ op: 'add', src: 'footage/a.mp4', start_s: 0, duration_s: 4 }, { op: 'add', src: 'footage/b.mp4', start_s: 4, end_s: 9, in_s: 2 }]);
  assert.deepEqual(r.results.map((x) => x.clip), ['E001', 'E002']);
  const file = editor.get(id).planFile; assert.ok(fs.existsSync(file));
  // refused as a whole, nothing written: an overlap on one track
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => editor.run(id, [{ op: 'set', clip: 'E001', fields: { zoom: 2 } }, { op: 'move', clip: 'E002', start_s: 2 }]), /overlap on V1/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  editor.run(id, [{ op: 'move', clip: 'E002', start_s: 2, track: 'v2' }]);                       // another track: allowed
  editor.run(id, [{ op: 'trim', clip: 'E002', start_s: 3 }, { op: 'set', clip: 'E002', fields: { pos: [0.25, -0.2], scale: 0.4, opacity: 0.9, crop: { x: 0.1, y: 0, w: 0.8, h: 1 } } }]);
  let c = editor.describe(id).clips.find((x) => x.id === 'E002');
  assert.equal(c.track, 'v2'); assert.equal(c.start_s, 3); assert.equal(c.in_s, 3); assert.equal(c.end_s, 7); assert.deepEqual(c.fields.pos, [0.25, -0.2]); assert.equal(c.fields.scale, 0.4);
  editor.run(id, [{ op: 'slip', clip: 'E002', in_s: 5 }]); editor.run(id, [{ op: 'split', clip: 'E001', at_s: 1.5 }]);
  d = editor.describe(id); const right = d.clips.find((x) => x.id === 'E001-b');
  assert.equal(right.start_s, 1.5); assert.equal(right.in_s, 1.5); assert.equal(d.clips.find((x) => x.id === 'E001').end_s, 1.5); assert.equal(d.clips.find((x) => x.id === 'E002').in_s, 5);
  // an agent writes the file itself meanwhile: the next command keeps that change (it works on the file as it is on disk)
  const plan = JSON.parse(fs.readFileSync(file, 'utf8')); plan.cuts.find((x) => x.id === 'E001').shows = 'agent wrote this'; plan.extra = { kept: true }; fs.writeFileSync(file, JSON.stringify(plan, null, 1) + '\n');
  editor.run(id, [{ op: 'set', clip: 'E001-b', fields: { push: 0.05 } }], { by: 'Claude' });
  const now = JSON.parse(fs.readFileSync(file, 'utf8')); assert.equal(now.cuts.find((x) => x.id === 'E001').shows, 'agent wrote this'); assert.deepEqual(now.extra, { kept: true }); assert.equal(now.cuts.find((x) => x.id === 'E001-b').push, 0.05);
  assert.ok(fs.readFileSync(file, 'utf8').endsWith('}\n'), 'the file keeps its style');
  // undo and redo: one history, whoever made the step
  d = editor.describe(id); assert.equal(d.lastBy, 'Claude'); const steps = d.undo;
  editor.run(id, [{ op: 'undo' }]); assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).cuts.find((x) => x.id === 'E001-b').push, undefined);
  editor.run(id, [{ op: 'undo' }]); assert.ok(!editor.describe(id).clips.some((x) => x.id === 'E001-b')); assert.equal(editor.describe(id).clips.find((x) => x.id === 'E001').end_s, 4);
  editor.run(id, [{ op: 'redo' }]); assert.ok(editor.describe(id).clips.some((x) => x.id === 'E001-b')); assert.equal(editor.describe(id).undo, steps - 1);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).cuts.find((x) => x.id === 'E001').shows, 'agent wrote this', 'undo touches only the clips of its step');
  editor.run(id, [{ op: 'delete', clip: 'E001-b' }]); assert.ok(!editor.describe(id).clips.some((x) => x.id === 'E001-b'));
  // track switches are a preview state, not an edit
  editor.run(id, [{ op: 'track', track: 'v2', on: false }]); assert.deepEqual(editor.describe(id).hidden, { v2: true }); assert.ok(editor.describe(id).clips.some((x) => x.track === 'v2'));
  editor.run(id, [{ op: 'track', track: 'v2', on: true }]); assert.deepEqual(editor.describe(id).hidden, {});
  assert.throws(() => editor.run(id, [{ op: 'explode' }]), /Unknown command/); assert.throws(() => editor.run(id, [{ op: 'move', clip: 'nope', start_s: 1 }]), /No clip/);
  // an edit with no narration grows with its clips
  editor.run(id, [{ op: 'add', src: 'footage/c.mp4', start_s: 100, duration_s: 10 }]); assert.ok(editor.describe(id).duration >= 110);
  editor.deleteEdit(id); assert.ok(!editor.listEdits().some((e) => e.id === id));
});

await test('editor: a workspace video: tracks from the plan, the graphics plan and the stems; notes for the agent through MCP; catalog media; hosted player', async () => {
  const editor = await import('../lib/editor.mjs');
  const wsRoot = path.join(tmp, 'edws'), video = path.join(wsRoot, 'Chan', 'Videos', 'Vid'), anim = path.join(video, 'animation'), core = path.join(tmp, 'core');
  fs.mkdirSync(path.join(anim, 'footage'), { recursive: true }); fs.mkdirSync(path.join(video, 'storyboard', 'edit'), { recursive: true }); fs.mkdirSync(path.join(video, 'final-media'), { recursive: true }); fs.mkdirSync(path.join(core, 'player'), { recursive: true });
  fs.writeFileSync(path.join(wsRoot, 'Chan', 'channel.json'), '{"name":"Chan"}');
  fs.writeFileSync(path.join(core, 'index.html'), '<html><body><canvas></canvas></body></html>'); fs.writeFileSync(path.join(core, 'player', 'api.js'), '// core');
  const wav = (file, secs) => { const rate = 8000, n = rate * secs, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36, 'latin1'); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 5) * (i < n / 2 ? 30000 : 3000)), 44 + i * 2); fs.writeFileSync(file, b); };
  wav(path.join(video, 'final-media', 'Vid_master_en.wav'), 20); wav(path.join(video, 'final-media', 'Vid_music_en.wav'), 20); wav(path.join(video, 'final-media', 'Vid_narration_en.wav'), 20);
  const catDir = path.join(tmp, 'pool'); fs.mkdirSync(path.join(catDir, 'Highlights'), { recursive: true }); fs.writeFileSync(path.join(catDir, 'Highlights', 'chase.webm'), 'x');
  fs.writeFileSync(path.join(catDir, 'catalog.csv'), '\uFEFFRecorded,Type,Name,Scene,Chapter,Subject,Tags,Length,Description,Recording,Status,File,Starts at\r\n2026-11-25 14:59,Highlight,"Chase, with ""quotes""",42,3,River,city,1:30,"Line one\nline two, with a comma",x,organized,Highlights/chase.webm,0:00:10\r\n2026-11-25,Scene,No file here,,,,,0:10,,x,todo,,\r\n');
  fs.writeFileSync(path.join(anim, 'player.config.js'), `window.CANVAS_PLAYER = { title: 'Vid', width: 1920, height: 1080, fps: 30, narration: '../final-media/Vid_master_en.wav', plan: 'plan.json', project: null, footage: { pool: 4, catalog: ${JSON.stringify(path.join(catDir, 'catalog.csv'))} } };`);
  const planText = JSON.stringify({ title: 'Vid', fps: 30, narration: { file: '../final-media/Vid_master_en.wav', duration_s: 20 }, scenes: [{ id: 'S01', start_s: 0, end_s: 10 }, { id: 'S02', start_s: 10, end_s: 20 }],
    chapter_cards: [{ id: 'T01', number: 1, title: 'One', start_s: 10, end_s: 12, hold_after_s: 1 }],
    cuts: [{ id: 'A', scene_id: 'S01', start_s: 0, end_s: 5, duration_s: 5, mode: 'footage', src: 'footage/a.mp4', in_s: 1, speed: 1, crop: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 }, push: 0.04, edit_file: 'vid_edit_C00.json' },
      { id: 'B', scene_id: 'S01', start_s: 5, end_s: 10, mode: 'footage', src: 'footage/b.mp4', in_s: 0, layout: 'split', src2: 'footage/c.mp4', in2_s: 3 }] }, null, 1).replace(/\n/g, '\r\n');
  fs.writeFileSync(path.join(anim, 'plan.json'), planText);
  fs.writeFileSync(path.join(video, 'storyboard', 'edit', 'vid_edit_C00.json'), '{}');
  fs.writeFileSync(path.join(video, 'storyboard', 'edit', 'vid_motion-graphics-plan_v001.json'), JSON.stringify({ entries: [{ id: 'M01', kind: 'overlay', start_s: 2, end_s: 4, dur_s: 2, phrase: 'hello', beats: [{ at: 0.5 }] }, { id: 'M02', kind: 'cutaway', start_s: 3, end_s: 6, dur_s: 3, describe: 'a map' }] }, null, 1));
  fs.writeFileSync(path.join(anim, 'footage', 'a.mp4'), 'x');
  const roots = store.getSettings().workspaceRoots; store.saveSettings({ workspaceRoots: [catDir, wsRoot.replace(/\\/g, '/')] });
  const env = { p: process.env.LAUNCHPAD_PLAYER, c: process.env.LAUNCHPAD_EDITOR_CACHE }; process.env.LAUNCHPAD_PLAYER = core; process.env.LAUNCHPAD_EDITOR_CACHE = path.join(tmp, 'edcache');
  try {
    assert.throws(() => editor.openVideo(tmp), /not a video folder inside the workspace/);
    const id = editor.openVideo(video); let d = editor.describe(id);
    assert.equal(d.kind, 'video'); assert.equal(d.hasPlayer, true); assert.equal(d.core, true); assert.equal(d.duration, 20);
    assert.deepEqual(d.tracks.map((t) => t.id), ['gfx', 'v2', 'v1', 'a:narration', 'a:music']);
    assert.deepEqual(d.clips.map((c) => `${c.id}@${c.track}`).sort(), ['A@v1', 'B@v1', 'B~2@v2', 'M01@gfx', 'M02@gfx', 'T01@gfx']);
    assert.equal(d.clips.find((c) => c.id === 'T01').end_s, 13); assert.equal(d.files.graphics.endsWith('vid_motion-graphics-plan_v001.json'), true);
    assert.equal(editor.resolve(video), id); assert.throws(() => editor.resolve('v_nothing'), /No edit/);
    // commands reach the right file; the plan keeps its CRLF and its indent
    editor.run(id, [{ op: 'move', clip: 'M01', start_s: 6 }, { op: 'trim', clip: 'T01', end_s: 14 }, { op: 'slip', clip: 'B~2', in_s: 4 }, { op: 'set', clip: 'B~2', fields: { zoom: 1.3 } }, { op: 'trim', clip: 'A', start_s: 1 }]);
    assert.equal(fs.readFileSync(path.join(anim, 'plan.json'), 'utf8'), planText, 'draft edits leave the saved plan untouched');
    editor.saveEdit(id);
    const g = JSON.parse(fs.readFileSync(path.join(video, 'storyboard', 'edit', 'vid_motion-graphics-plan_v001.json'), 'utf8')); assert.equal(g.entries[0].start_s, 6); assert.equal(g.entries[0].end_s, 8); assert.equal(g.entries[0].beats[0].at, 0.5);
    const raw = fs.readFileSync(path.join(anim, 'plan.json'), 'utf8'), plan = JSON.parse(raw);
    assert.ok(raw.includes('\r\n "title"') && !/[^\r]\n/.test(raw), 'CRLF and one-space indent kept');
    assert.equal(plan.chapter_cards[0].end_s, 13); assert.equal(plan.cuts[1].in2_s, 4); assert.equal(plan.cuts[1].zoom2, 1.3); assert.equal(plan.cuts[0].start_s, 1); assert.equal(plan.cuts[0].in_s, 2); assert.equal(plan.cuts[0].duration_s, 4);
    editor.run(id, [{ op: 'undo' }]); editor.saveEdit(id); assert.equal(JSON.parse(fs.readFileSync(path.join(anim, 'plan.json'), 'utf8')).cuts[0].in_s, 1);
    assert.equal(fs.readFileSync(path.join(anim, 'plan.json'), 'utf8'), planText, 'undo puts the file back byte for byte');
    // notes: stored beside the plan, listed for the agent with what they cover, closed with a reply, reopened
    const hooked = []; editor.onNote((n) => hooked.push(n.change));
    editor.run(id, [{ op: 'marker_add', start_s: 2, end_s: 6, text: 'Swap this for the chase' }, { op: 'marker_add', start_s: 7.5, text: 'Hold longer' }]);
    assert.equal(editor.listEdits().find(e => e.id === id).openNotes, 2);
    editor.saveEdit(id);
    assert.ok(fs.existsSync(path.join(anim, 'edit-notes.json'))); assert.deepEqual(hooked, ['marker_add', 'marker_add']);
    const call = async (name, args) => { const res = await rpc('tools/call', { name, arguments: args }); const t = res.content[0].text; if (res.isError) throw new Error(t); try { return JSON.parse(t); } catch { return t; } };
    assert.ok((await call('edit_list', {})).some((e) => e.id === id && e.openNotes === 2));
    const notes = await call('list_edit_notes', {});
    assert.equal(notes.length, 2); assert.equal(notes[0].comment, 'Swap this for the chase'); assert.equal(notes[0].at, '0:02.00 - 0:06.00');
    assert.deepEqual(notes[0].covers.map((c) => c.id).sort(), ['A', 'B', 'B~2', 'M01', 'M02']); assert.deepEqual(notes[1].covers.map((c) => c.id).sort(), ['B', 'B~2']);
    assert.ok(notes[0].files.some((f) => f.endsWith('animation/plan.json')) && notes[0].files.some((f) => f.endsWith('vid_motion-graphics-plan_v001.json')) && notes[0].files.some((f) => f.endsWith('vid_edit_C00.json')));
    const insp = await call('edit_inspect', { edit: video, from_s: 5 }); assert.deepEqual(insp.clips.map((c) => c.id).sort(), ['B', 'B~2', 'M02', 'T01']); assert.equal(insp.open_notes, 2); assert.ok(insp.commands.move);
    const done = await call('edit_command', { edit: id, commands: [{ op: 'set', clip: 'B', fields: { shows: 'the chase' } }], as: 'Claude' }); assert.equal(done.by, 'Claude');
    await assert.rejects(call('edit_command', { edit: id, commands: [{ op: 'move', clip: 'B', start_s: 2 }] }), /overlap/);
    assert.match(await call('complete_edit_note', { edit: id, note_id: notes[0].note_id, reply: 'Swapped B for the chase.', result: 'done', as: 'Claude' }), /closed/);
    d = editor.describe(id); const n1 = d.notes.find((n) => n.id === notes[0].note_id); assert.equal(n1.status, 'done'); assert.equal(n1.reply, 'Swapped B for the chase.'); assert.equal(n1.done_by, 'Claude');
    assert.equal((await call('list_edit_notes', { edit: id })).length, 1);
    editor.run(id, [{ op: 'marker_reopen', id: n1.id }]); assert.equal(editor.openNotes(id).length, 2); assert.equal(editor.describe(id).notes.find((n) => n.id === n1.id).reply, 'Swapped B for the chase.');
    editor.onNote(null);
    // media pool: the catalog's rows (only those that name a file) and the video's own clips; search; only its own files open
    const pool = editor.mediaPool(id); assert.equal(pool.total, 2);
    const item = pool.items[0]; assert.equal(item.name, 'Chase, with "quotes"'); assert.equal(item.length_s, 90); assert.equal(item.starts_s, 10); assert.ok(item.description.includes('line two, with a comma')); assert.ok(item.file.endsWith('pool/Highlights/chase.webm'));
    assert.equal(pool.items[1].src, 'footage/a.mp4'); assert.equal(editor.mediaPool(id, { q: 'river chase city' }).found, 1); assert.equal(editor.mediaPool(id, { q: 'zebra' }).found, 0);
    assert.equal(editor.run(id, [{ op: 'add', src: item.file, start_s: 14, duration_s: 3, in_s: 10 }]).results[0].clip, 'E001');   // a catalog file may be used as it is
    await assert.rejects(editor.thumbnail(id, path.join(tmp, 'elsewhere.mp4')), err => err.status === 403 && /elsewhere\.mp4.*outside the workspace folders/.test(err.message));
    // waveform peaks, cached
    const pk = await editor.peaks(id, 'music'); const bytes = Buffer.from(pk.peaks, 'base64'); assert.equal(pk.rate, 40); assert.equal(bytes.length, 800); assert.ok(bytes[10] > bytes[700] && bytes[700] > 0);
    assert.ok(fs.readdirSync(path.join(tmp, 'edcache', 'peaks')).length === 1);
    // the hosted player: the package core with the bridge, the video's config and plan, an empty plan when there is none
    const { Writable } = await import('node:stream');
    const { finished } = await import('node:stream/promises');
    const fetchPlayer = async rel => {
      const chunks = [], out = {};
      const res = new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done(); } });
      res.writeHead = code => { out.code = code; };
      const complete = finished(res);
      await editor.servePlayer({ headers: {}, method: 'GET' }, res, id, rel);
      await complete;
      return { ...out, body: Buffer.concat(chunks).toString() };
    }

    assert.ok((await fetchPlayer('animation/index.html')).body.includes('<script src="/js/editor-bridge.js"></script>\n</body>'));
    assert.match((await fetchPlayer('animation/player.config.js')).body, /^window\.CANVAS_PLAYER = \{"title":"Vid"/); assert.equal(JSON.parse((await fetchPlayer('animation/plan.json')).body).cuts.length, 3);
    assert.equal((await fetchPlayer('animation/__stem/nope')).code, 404); assert.equal((await fetchPlayer('../secrets.json')).code, 403); assert.equal((await fetchPlayer('')).code, 302);
    editor.saveEdit(id);
    fs.rmSync(path.join(anim, 'plan.json')); fs.rmSync(path.join(anim, 'player.config.js'));   // a video with no player copy and no plan yet
    await new Promise((r) => setTimeout(r, 2100));
    const blank = JSON.parse((await fetchPlayer('animation/plan.json')).body); assert.deepEqual(blank.cuts, []); assert.equal(blank.narration.duration_s, 20); assert.equal(editor.describe(id).hasPlayer, false);
    assert.ok((await fetchPlayer('animation/player.config.js')).body.includes('"narration":"../final-media/Vid_master_en.wav"'));
  } finally { store.saveSettings({ workspaceRoots: roots }); for (const [k, v] of [['LAUNCHPAD_PLAYER', env.p], ['LAUNCHPAD_EDITOR_CACHE', env.c]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

await test('editor: changes survive a make-plan rebuild (editor-overrides.json, merged last by the build script)', async () => {
  const editor = await import('../lib/editor.mjs');
  const { execFileSync } = await import('node:child_process');
  const wsRoot = path.join(tmp, 'rbws'), video = path.join(wsRoot, 'Chan', 'Videos', 'Built'), anim = path.join(video, 'animation'), edits = path.join(video, 'storyboard', 'edit');
  fs.mkdirSync(path.join(anim, 'scripts'), { recursive: true }); fs.mkdirSync(edits, { recursive: true }); fs.writeFileSync(path.join(wsRoot, 'Chan', 'channel.json'), '{"name":"Chan"}');
  // a chapter edit file as the production agents write it: word anchored, no master seconds
  fs.writeFileSync(path.join(edits, 'built_edit_C00.json'), JSON.stringify({ chapter: 'C00', cuts: [{ id: 'C00-c001', word: 0, src: 'aaa', in_s: 1, push: 0.04, shows: 'one' }, { id: 'C00-c002', word: 5, src: 'bbb', in_s: 0, shows: 'two' }, { id: 'C00-c003', word: 10, src: 'ccc', in_s: 2, shows: 'three' }, { id: 'C00-c004', word: 15, src: 'ddd', in_s: 0, shows: 'four' }] }, null, 1));
  // a build script of the same shape as the videos' make-plan.cjs: it rebuilds every cut from the edit files, then runs the editor's merge block before writing
  const script = path.join(anim, 'scripts', 'make-plan.cjs');
  fs.writeFileSync(script, `const fs = require('fs'), path = require('path');
const OUT = path.join(__dirname, '..', 'plan.json'), edit = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'storyboard', 'edit', 'built_edit_C00.json'), 'utf8'));
const all = edit.cuts.map((c, i) => ({ id: c.id, scene_id: 'S00', start_s: c.word, end_s: c.word + 5, duration_s: 5, mode: 'footage', src: 'footage/' + c.id + '.mp4', in_s: c.in_s, speed: 1, push: c.push, shows: c.shows, edit_file: 'built_edit_C00.json' }));
const plan = { title: 'Built', fps: 30, narration: { file: '', duration_s: 20 }, scenes: [{ id: 'S00', start_s: 0, end_s: 20 }], chapter_cards: [{ id: 'T01', start_s: 0, end_s: 2 }], cuts: all, built_by: 'animation/scripts/make-plan.cjs' };
${process.argv.includes('--never') ? '' : editor.OVERRIDES_MERGE}
fs.writeFileSync(OUT, JSON.stringify(plan, null, 1));
`);
  const build = () => execFileSync(process.execPath, [script], { encoding: 'utf8' });
  const cuts = () => JSON.parse(fs.readFileSync(path.join(anim, 'plan.json'), 'utf8')).cuts;
  const roots = store.getSettings().workspaceRoots; store.saveSettings({ workspaceRoots: [wsRoot.replace(/\\/g, '/')] });
  try {
    build(); assert.equal(cuts().length, 4); assert.ok(!fs.existsSync(path.join(anim, 'editor-overrides.json')));
    const id = editor.openVideo(video); assert.ok(editor.describe(id).files.overrides.endsWith('animation/editor-overrides.json'));
    // the creator edits: transform, trim, move to V2, razor, delete, add, a chapter card; one step undone, one undone and redone
    editor.run(id, [{ op: 'set', clip: 'C00-c001', fields: { pos: [0.2, -0.1], scale: 0.5, opacity: 0.8, push: null, zoom: 1.3 } }]);
    editor.run(id, [{ op: 'trim', clip: 'C00-c002', start_s: 6, end_s: 9 }]);
    editor.run(id, [{ op: 'move', clip: 'C00-c003', start_s: 11, track: 'v2' }]);
    editor.run(id, [{ op: 'split', clip: 'C00-c004', at_s: 17 }]);
    editor.run(id, [{ op: 'delete', clip: 'C00-c004-b' }]);
    editor.run(id, [{ op: 'add', src: 'footage/extra.mp4', start_s: 17, end_s: 19.5, in_s: 3, shows: 'added in the editor' }]);
    editor.run(id, [{ op: 'trim', clip: 'T01', end_s: 3 }]);
    editor.run(id, [{ op: 'set', clip: 'C00-c002', fields: { zoom: 2 } }]); editor.run(id, [{ op: 'undo' }]);            // undone: must not come back
    editor.run(id, [{ op: 'delete', clip: 'C00-c001' }]); editor.run(id, [{ op: 'undo' }]);                                 // deleted and brought back: still there, with its transform
    editor.saveEdit(id);
    const left = cuts(), cardsLeft = JSON.parse(fs.readFileSync(path.join(anim, 'plan.json'), 'utf8')).chapter_cards;
    assert.equal(left.find((c) => c.id === 'C00-c001').scale, 0.5); assert.equal(left.find((c) => c.id === 'C00-c002').zoom, undefined); assert.equal(left.find((c) => c.id === 'C00-c003').track, 2); assert.ok(left.some((c) => c.id === 'E001')); assert.ok(!left.some((c) => c.id === 'C00-c004-b'));
    // the production agent rebuilds the plan from the edit files
    const out = build(); assert.match(out, /editor overrides: \d+ applied/);
    const rebuilt = JSON.parse(fs.readFileSync(path.join(anim, 'plan.json'), 'utf8'));
    const norm = (list) => list.map((c) => JSON.stringify(Object.fromEntries(Object.entries(c).sort()))).sort();
    assert.deepEqual(norm(rebuilt.cuts), norm(left), 'the rebuilt plan has every cut exactly as the editor left it');
    assert.deepEqual(rebuilt.chapter_cards, cardsLeft); assert.ok(rebuilt.editor_overrides.applied >= 5);
    // an agent changes an edit file: its change comes through, the creator's fields stay on top
    const ef = path.join(edits, 'built_edit_C00.json'), e = JSON.parse(fs.readFileSync(ef, 'utf8')); e.cuts[0].shows = 'agent rewrote this'; e.cuts[1].in_s = 4; fs.writeFileSync(ef, JSON.stringify(e, null, 1)); build();
    const c1 = cuts().find((c) => c.id === 'C00-c001'), c2 = cuts().find((c) => c.id === 'C00-c002');
    assert.equal(c1.shows, 'agent rewrote this'); assert.equal(c1.scale, 0.5); assert.equal(c1.push, undefined); assert.equal(c2.start_s, 6); assert.equal(c2.in_s, 1, 'the trimmed in point is the creator\'s');
    // the editor still works on the rebuilt plan, and keeps collecting
    editor.run(id, [{ op: 'set', clip: 'C00-c003', fields: { opacity: 0.5 } }]); editor.saveEdit(id); build(); assert.equal(cuts().find((c) => c.id === 'C00-c003').opacity, 0.5);
    assert.equal(editor.describe(id).files.overridesMerged, true);
  } finally { store.saveSettings({ workspaceRoots: roots }); }
});

await test('editor: the sound as clips (audio-timeline.json): move, trim, slip, gain, fades, mute, delete, linked picture, ripple, undo; edits in audio-overrides.json, then the generator', async () => {
  const editor = await import('../lib/editor.mjs');
  const wsRoot = path.join(tmp, 'auws'), video = path.join(wsRoot, 'Chan', 'Videos', 'Snd'), anim = path.join(video, 'animation'), edits = path.join(video, 'storyboard', 'edit');
  for (const d of [path.join(anim, 'scripts'), path.join(anim, 'sfx'), edits, path.join(video, 'final-media')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(wsRoot, 'Chan', 'channel.json'), '{"name":"Chan"}');
  const wav = (file, secs) => { const rate = 8000, n = rate * secs, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36, 'latin1'); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 9) * 12000 * (1 - i / n)), 44 + i * 2); fs.writeFileSync(file, b); };
  wav(path.join(video, 'final-media', 'n.wav'), 20); wav(path.join(anim, 'sfx', 'hit.wav'), 1);
  fs.writeFileSync(path.join(anim, 'player.config.js'), "window.CANVAS_PLAYER = { title: 'Snd', fps: 30, narration: '../final-media/n.wav', plan: 'plan.json' };");
  fs.writeFileSync(path.join(anim, 'plan.json'), JSON.stringify({ title: 'Snd', fps: 30, narration: { file: '../final-media/n.wav', duration_s: 20 }, scenes: [{ id: 'S01', start_s: 0, end_s: 20 }],
    cuts: [{ id: 'C1', scene_id: 'S01', start_s: 0, end_s: 5, mode: 'footage', src: 'footage/a.mp4', in_s: 0 }, { id: 'C2', game_audio: { from_s: 0, to_s: 5 }, scene_id: 'S01', start_s: 5, end_s: 10, mode: 'footage', src: 'footage/b.mp4', in_s: 0 }] }, null, 1));
  fs.writeFileSync(path.join(edits, 'snd_motion-graphics-plan_v001.json'), JSON.stringify({ entries: [{ id: 'M01', kind: 'overlay', start_s: 2, end_s: 4, dur_s: 2, phrase: 'hi' }] }, null, 1));
  const S = 48000, clip = (id, src, start, inn, out, more = {}) => ({ id, src, start_s: start, in_s: inn, out_s: out, gain_db: 0, label: id, ...more });
  const base = { generated_at: '2026-12-14T00:00:00Z', schema: 'canvas-player/audio-timeline@1', generated_by: 'test', sample_rate: S, duration_s: 20,
    sources: { narration: { url: '../final-media/n.wav', frames: 20 * S, channels: 1 }, score: { url: '../final-media/n.wav', frames: 20 * S, channels: 1 }, 'sfx:hit.wav': { url: 'sfx/hit.wav', frames: S, channels: 1 }, 'game:b.mp4': { url: '../final-media/n.wav', frames: 20 * S, channels: 1 } },
    tracks: [{ id: 'narration', label: 'Narration', gain_db: 0, envelopes: [], clips: [clip('N-0.1', 'narration', 0, 0, 6, { link: { para: '0.1' } }), clip('N-0.2', 'narration', 6.5, 6.5, 12, { link: { para: '0.2' } })] },
      { id: 'music', label: 'Music', gain_db: -18, envelopes: [{ id: 'duck', label: 'Duck', points: [] }], clips: [clip('M-01', 'score', 0, 0, 15)] },
      { id: 'sfx', label: 'SFX', gain_db: 0, envelopes: [], clips: [clip('S-M01@0-hit', 'sfx:hit.wav', 2.5, 0, 0.5, { link: { slot: 'M01', at: 0.5 } })] },
      { id: 'game', label: 'Game', gain_db: -6, envelopes: [], clips: [clip('G-C2', 'game:b.mp4', 5, 0, 5, { link: { cut: 'C2', offset_s: 0, source_s: 0, speed: 1 } })] }] };
  fs.writeFileSync(path.join(anim, 'audio-base.json'), JSON.stringify(base)); fs.writeFileSync(path.join(anim, 'audio-timeline.json'), JSON.stringify(base));
  // a stand-in generator: the base list, its game clips placed from their cuts in plan.json, audio-overrides.json merged last (clips fields, null removes; deleted; added; tracks), a new generated_at
  fs.writeFileSync(path.join(anim, 'scripts', 'make-audio-timeline.cjs'), `const fs = require('fs'), path = require('path'), app = path.join(process.cwd(), 'animation');
const doc = JSON.parse(fs.readFileSync(path.join(app, 'audio-base.json'), 'utf8')), cuts = JSON.parse(fs.readFileSync(path.join(app, 'plan.json'), 'utf8')).cuts; let o = {};
for (const t of doc.tracks) t.clips = t.clips.flatMap((c) => { if (c.link?.offset_s == null) return [c]; const k = cuts.find((x) => x.id === c.link.cut); return k ? [{ ...c, start_s: k.start_s + c.link.offset_s }] : []; }); try { o = JSON.parse(fs.readFileSync(path.join(app, 'audio-overrides.json'), 'utf8')); } catch {}
for (const t of doc.tracks) { t.clips = t.clips.filter((c) => !(o.deleted || []).includes(c.id));
  for (const c of t.clips) for (const [k, v] of Object.entries((o.clips || {})[c.id] || {})) { if (v === null) delete c[k]; else c[k] = v; }
  for (const [id, a] of Object.entries(o.added || {})) if (a.track === t.id && !t.clips.some((c) => c.id === id)) { const { track, ...r } = a; t.clips.push({ ...r, id }); }
  Object.assign(t, (o.tracks || {})[t.id] || {}); t.clips.sort((a, b) => a.start_s - b.start_s); }
doc.generated_at = new Date().toISOString(); fs.writeFileSync(path.join(app, 'audio-timeline.json'), JSON.stringify(doc));`);
  const roots = store.getSettings().workspaceRoots; store.saveSettings({ workspaceRoots: [wsRoot.replace(/\\/g, '/')] });
  const env = process.env.LAUNCHPAD_EDITOR_CACHE; process.env.LAUNCHPAD_EDITOR_CACHE = path.join(tmp, 'aucache');
  let soundEdit;
  const ovf = path.join(anim, 'audio-overrides.json'), ov = () => JSON.parse(fs.readFileSync(editor.get(soundEdit).aovFile, 'utf8')), A = (id, cid) => editor.describe(id).audio.clips.find((c) => c.id === cid);
  try {
    const id = soundEdit = editor.openVideo(video); let d = editor.describe(id);
    assert.deepEqual(d.tracks.filter((t) => t.kind === 'audio').map((t) => `${t.id}:${t.clips}:${t.gain_db}`), ['a:narration:true:0', 'a:music:true:-18', 'a:sfx:true:0', 'a:game:true:-6'], 'the four tracks of the clip list, no stems');
    assert.equal(d.audio.clips.length, 5); assert.equal(d.audio.sources.narration.length_s, 20); assert.equal(A(id, 'N-0.2').end_s, 12);
    assert.throws(() => editor.run(id, [{ op: 'audio_move', clip: 'nope', start_s: 1 }]), /no sound clip "nope"/);
    assert.throws(() => editor.run(id, [{ op: 'audio_set', clip: 'N-0.1', fields: { start_s: 1 } }]), /not set here/);
    assert.ok(!fs.existsSync(ovf), 'a refused command writes nothing');
    // move, trim, slip, gain and fades, a track's gain and mute: each in audio-overrides.json, the generated list untouched
    editor.run(id, [{ op: 'audio_move', clip: 'N-0.2', start_s: 7 }]);
    editor.run(id, [{ op: 'audio_trim', clip: 'N-0.1', end_s: 5 }]);
    editor.run(id, [{ op: 'audio_slip', clip: 'M-01', in_s: 2 }]);
    editor.run(id, [{ op: 'audio_set', clip: 'N-0.1', fields: { gain_db: -3, fade_in_s: 0.5 } }]);
    editor.run(id, [{ op: 'audio_track', track: 'a:music', gain_db: -20, mute: true }]);
    assert.deepEqual(ov().clips, { 'M-01': { in_s: 2, out_s: 17 }, 'N-0.1': { out_s: 5, gain_db: -3, fade_in_s: 0.5 }, 'N-0.2': { start_s: 7 } });
    assert.deepEqual(ov().tracks, { music: { gain_db: -20, mute: true } }); assert.deepEqual(ov().deleted, []); assert.deepEqual(ov().added, {});
    assert.equal(JSON.parse(fs.readFileSync(path.join(anim, 'audio-base.json'), 'utf8')).tracks[0].clips[1].start_s, 6.5);
    d = editor.describe(id); assert.equal(A(id, 'N-0.2').end_s, 12.5); assert.equal(A(id, 'N-0.1').end_s, 5); assert.ok(A(id, 'N-0.1').own); assert.deepEqual(d.tracks.find((t) => t.id === 'a:music').mute, true);
    // the picture moves: its linked sound goes with it (the cut's game sound: placed from the cut, as the generator does, no override; the graphic's SFX: moved by as much); the picture deleted: its sound too
    editor.run(id, [{ op: 'move', clip: 'C2', start_s: 11 }]); assert.equal(A(id, 'G-C2').start_s, 11); assert.ok(A(id, 'G-C2').follows); assert.equal(ov().clips['G-C2'], undefined);
    editor.run(id, [{ op: 'move', clip: 'M01', start_s: 3 }]); assert.equal(A(id, 'S-M01@0-hit').start_s, 3.5);
    editor.run(id, [{ op: 'delete', clip: 'M01' }]); assert.equal(A(id, 'S-M01@0-hit'), undefined); assert.deepEqual(ov().deleted, ['S-M01@0-hit']);
    // ripple delete 3..4 on every track (sync-lock): a clip across it is cut in two (an added piece), the later ones shift left
    editor.run(id, [{ op: 'audio_ripple', at_s: 3, len_s: -1 }]);
    assert.equal(ov().added['N-0.1+2'].start_s, 3); assert.equal(ov().added['N-0.1+2'].in_s, 4); assert.equal(ov().added['N-0.1+2'].out_s, 5); assert.equal(ov().added['N-0.1+2'].track, 'narration');
    assert.equal(A(id, 'N-0.1').out_s, 3); assert.equal(A(id, 'N-0.2').start_s, 6); assert.equal(A(id, 'G-C2').start_s, 11, 'game sound stays with its cut'); assert.ok(ov().added['M-01+2'], 'the music is cut too');
    // ripple insert 2 s at 1: everything after moves right, the clip across it is cut
    const before = editor.describe(id).audio.clips.length; editor.run(id, [{ op: 'audio_ripple', at_s: 1, len_s: 2 }]);
    assert.equal(A(id, 'N-0.2').start_s, 8); assert.equal(A(id, 'G-C2').start_s, 11); assert.equal(editor.describe(id).audio.clips.length, before + 1);
    assert.equal(A(id, 'M-01').end_s, 5, 'music continues through the insertion');
    editor.run(id, [{ op: 'audio_delete', clip: 'N-0.2' }]); assert.equal(A(id, 'N-0.2'), undefined); assert.ok(ov().deleted.includes('N-0.2'));
    // undo all eleven steps: the overrides are empty again, the graphic and the cut back; redo the first
    for (let i = 0; i < 11; i++) editor.run(id, [{ op: 'undo' }]);
    assert.deepEqual(ov(), { about: ov().about, clips: {}, deleted: [], added: {}, tracks: {} });
    d = editor.describe(id); assert.deepEqual(d.audio.clips.map((c) => `${c.id}@${c.start_s}-${c.end_s}`), ['N-0.1@0-6', 'M-01@0-15', 'S-M01@0-hit@2.5-3', 'G-C2@5-10', 'N-0.2@6.5-12']);
    assert.equal(d.clips.find((c) => c.id === 'M01').start_s, 2); assert.equal(d.clips.find((c) => c.id === 'C2').start_s, 5);
    editor.run(id, [{ op: 'redo' }]); assert.deepEqual(ov().clips, { 'N-0.2': { start_s: 7 } });
    // the generator runs after the change (debounced, one at a time) and the list it writes is what the editor shows
    await until(() => editor.describe(id).audio.regen?.state === 'ok' && JSON.parse(fs.readFileSync(editor.get(id).audioFile, 'utf8')).tracks[0].clips.find((c) => c.id === 'N-0.2').start_s === 7, 15000);
    assert.equal(A(id, 'N-0.2').start_s, 7); assert.notEqual(editor.describe(id).audio.generated_at, base.generated_at);
    // a picture-only edit (an agent's edit_command writes plan.json and editor-overrides.json) runs the clip list's generated_by script too: the sound follows
    const gen0 = editor.describe(id).audio.generated_at; await call('edit_command', { edit: id, commands: [{ op: 'move', clip: 'C2', start_s: 12 }] });
    await until(() => { const a = editor.describe(id).audio; return a.regen?.state === 'ok' && a.generated_at !== gen0; }, 15000);
    editor.saveEdit(id);
    assert.equal(JSON.parse(fs.readFileSync(path.join(anim, 'audio-timeline.json'), 'utf8')).tracks[3].clips[0].start_s, 12); assert.equal(A(id, 'G-C2').start_s, 12);
    const ins = await call('edit_inspect', { edit: id, from_s: 11, to_s: 13 }); assert.deepEqual(ins.audio.clips.map((c) => c.id), ['M-01', 'N-0.2', 'G-C2']); assert.equal(ins.tracks.find((t) => t.id === 'a:music').gain_db, -18);
    // a clip's waveform: the peaks of its source
    const pk = await editor.peaks(id, 'src:sfx:hit.wav'); assert.equal(pk.rate, 40); assert.equal(Buffer.from(pk.peaks, 'base64').length, 40);
    await assert.rejects(editor.peaks(id, 'src:nope'), /No such audio track/);
    // no clip list: the stems as before, and the sound commands say why they cannot run
    fs.rmSync(path.join(anim, 'audio-timeline.json')); await new Promise((r) => setTimeout(r, 30));
    d = editor.describe(id); assert.equal(d.audio, null); assert.ok(!d.tracks.some((t) => t.clips));
    assert.throws(() => editor.run(id, [{ op: 'audio_move', clip: 'N-0.1', start_s: 1 }]), /no sound clip list/);
  } finally { store.saveSettings({ workspaceRoots: roots }); if (env === undefined) delete process.env.LAUNCHPAD_EDITOR_CACHE; else process.env.LAUNCHPAD_EDITOR_CACHE = env; }
});

await test('editor: the page, the bridge and the routes are wired', async () => {
  const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const server = read('server.mjs'), page = read('public/js/editor.js'), steps = read('public/js/steps.js'), app = read('public/js/app.js'), bridge = read('public/js/editor-bridge.js');
  for (const r of ["'/api/editor'", "'/api/editor/:id/run'", "'/api/editor/:id/media'", "'/api/editor/:id/thumb'", "'/api/editor/:id/peaks'", "pathname.startsWith('/player/')", "broadcast('editor'"]) assert.ok(server.includes(r), 'server.mjs lacks ' + r);
  assert.ok(steps.includes("id: 'video'") && steps.includes('video: videoStep')); assert.ok(app.includes('#/editor') && app.includes('editorPage('));
  for (const op of ['move', 'trim', 'slip', 'split', 'add', 'delete', 'set', 'marker_add', 'marker_done', 'marker_reopen', 'track', 'undo', 'redo', 'audio_move', 'audio_trim', 'audio_slip', 'audio_split', 'audio_set', 'audio_delete', 'audio_track', 'ripple', 'roll', 'slide', 'place', 'link', 'unlink']) assert.ok(page.includes(`op: '${op}'`) || page.includes(`'${op}'`), 'the page never sends ' + op);
  for (const fn of ['setChrome', 'setPlan', 'reloadGraphics', 'setHidden', 'setStems']) assert.ok(bridge.includes('LP.' + fn) && page.includes(fn), 'bridge / page: ' + fn);
  for (const t of ['edit_list', 'edit_inspect', 'edit_command', 'list_edit_notes', 'complete_edit_note']) assert.ok(toolNames().includes(t), 'MCP tool ' + t);
  // span notes are drawn on the Notes lane (drag = marker_add with end_s, a note's edges and body = marker_set); tracks and the lane collapse, remembered per edit
  assert.ok(page.includes("$notes.addEventListener('pointerdown'") && page.includes("{ op: 'marker_add', start_s: a, end_s: Math.max(b, a + 1), text: '' }") && page.includes("op: 'marker_set', id: n.id, start_s: res.start_s, end_s: res.end_s") && page.includes('NOTE_HINT'));
  assert.ok(page.includes('pf.folded') && page.includes('Collapse all tracks') && read('public/css/editor.css').includes('.tl-row.collapsed'));
  // one drawer for every page: the ☰ in the top bar (drawer.js), closed on every load; the steps and the editor's footage are its parts
  const css = read('public/css/editor.css'), drw = read('public/js/drawer.js'), shell = read('public/js/app.js'), appCss = read('public/css/app.css');
  assert.ok(drw.includes("icon('menu', 18)") && drw.includes("document.addEventListener('pointerdown'") && shell.includes('drawerButton()') && shell.includes("addDrawerPart({ id: 'steps'") && page.includes("addDrawerPart({ id: 'footage'") && !page.includes('ed-drawer-btn') && !/pf\.media\b(?! *;)/.test(page.replace('delete pf.media;', '')), 'one shared drawer; the footage is the editor\'s part of it');
  assert.ok(appCss.includes('body.drawer-out .nav') && !appCss.includes('nav-edge') && !read('public/index.html').includes('nav-edge') && !css.includes('data-drawer') && !css.includes('data-media') && !css.includes('data-max="media"'), 'the drawer CSS: from the right, no left-edge strip, no editor-only drawer left');
});

// Exercise native dispatch, progress, cancellation and recovery with a temporary driver.
await test('Export final video: native full and range, archive, cancel, failure and concurrent jobs', async () => {
  const exp = await import('../lib/export.mjs');
  const { spawn } = await import('node:child_process');
  const base = path.join(tmp,'xp'), ws = path.join(base,'projects'), V = path.join(ws,'V');
  const FM = path.join(base,'media','V','final-media'), JOBS = path.join(ws,'cache','export-fast');
  process.env.LAUNCHPAD_PLAYER = path.join(ws,'player');
  process.env.LAUNCHPAD_TRUSTED_PROJECTS = V;
  const renderer = process.env.LAUNCHPAD_RENDERER; process.env.LAUNCHPAD_RENDERER = 'native';   // the job logic of the GPU exporter, on any system
  process.env.LAUNCHPAD_EXPORT_CACHE = path.join(ws,'cache');
  store.saveSettings({mediaRemaps:[{from:V,to:path.dirname(FM)}]});

  const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

  put(path.join(V, 'animation', 'player.config.js'), 'window.CANVAS_PLAYER = { title: "Fake", width: 1920, height: 1080, fps: 30 };');
  for(const name of ['index.html','scripts/config.cjs','player/timeline.js']) put(path.join(V,'animation',name),'');
  const driver=path.join(ws,'player','tools','export-fast.cjs');
  put(driver,`'use strict';
const fs=require('fs'),path=require('path'),a=process.argv.slice(2);
const flag=k=>a.includes(k)?a[a.indexOf(k)+1]:null,mode=process.env.FAKE_EXPORT_MODE||'ok';
const out=flag('--out'),from=Math.round(+flag('--from')*30),end=Math.round(+(flag('--to')||10)*30);
if(!flag('--app')||fs.existsSync(out)||flag('--parts'))throw Error('wrong native export args');
if(!flag('--from')&&mode==='ok'&&(!a.includes('--no-cache')||flag('--compositor')!=='gpu'))throw Error('missing full GPU options');
const job=path.join(${JSON.stringify(JOBS)},String(Date.now()));
fs.mkdirSync(job,{recursive:true});
console.log('export-fast Fake: frames '+from+'-'+end+' of 300');
console.log('  job '+job);
let k=0;
const timer=setInterval(()=>{
  const total=end-from,done=Math.min(total,++k*30);
  fs.writeFileSync(path.join(job,'progress.json'),JSON.stringify({pid:process.pid,total,done,phase:'render'}));
  if(mode==='fail'&&k===5){console.error('export-fast FAILED: test');process.exit(1)}
  if(mode!=='slow'&&done===total){clearInterval(timer);fs.writeFileSync(out,'new final')}
},100);`);
  assert.equal(exp.videoInfo(V).exporter,driver);
  assert.equal(exp.videoInfo(V).layered,false);
  for(const f of ['treatments.js','timeline-model.js'])put(path.join(V,'animation','player',f),'');
  assert.equal(exp.videoInfo(V).layered,true);
  exp.useGpu({ nvenc: true, ffmpeg: true, nvencInFfmpeg: true, name: 'Test GPU', driver: '1' }, 0);
  // never exported before: no CURRENT.json, the video's own video.json names the file
  assert.equal(exp.videoInfo(V).out, null); await assert.rejects(exp.start(V, {}), /delivery_stem/);
  put(path.join(V, 'video.json'), JSON.stringify({ delivery_stem: '../bad' })); assert.equal(exp.videoInfo(V).out, null, 'a name with a path is ignored');
  put(path.join(V, 'video.json'), JSON.stringify({ delivery_stem: 'NewVid', voice: { language: 'es' } })); assert.equal(path.basename(exp.videoInfo(V).out), 'NewVid_final_es.mp4');
  const master = path.join(FM, 'FakeVid_master_en.wav'), sfx = path.join(FM, 'FakeVid_sfx_en.wav'), final = path.join(FM, 'FakeVid_final_en.mp4');
  put(master, 'm'); put(sfx, 's'); put(final, 'old final');
  const old = new Date(Date.now() - 600e3); fs.utimesSync(master, old, old);
  put(path.join(FM, 'CURRENT.json'), JSON.stringify({ delivery_stem: 'FakeVid', language: 'en', master, sfx }));
  process.env.LAUNCHPAD_EXPORT_SCAN_ROOT = base;             // only stand-ins count as "another export" here, never a real one on this PC
  fs.writeFileSync(path.join(store.DATA, 'export-probe.json'), JSON.stringify({ 'Test GPU | 1': { max: 3, unlimited: false } }));
  try {
    const st=await exp.status(V);assert.equal(st.defaults.parts,1);assert.equal(st.exporter,driver);assert.equal(st.fast,true);
    assert.equal(st.defaults.encoder, 'nvenc'); assert.equal(st.defaults.bitrate, 10); assert.equal(st.defaults.size, '1920x1080'); assert.equal(st.busy, null);
    assert.equal(st.out, final); assert.ok(st.previous); assert.deepEqual(st.stale.map((x) => x.stem), ['sfx'], 'a stem newer than the master is a warning');
    const asked = await exp.start(V, { parts: 2 }); assert.equal(asked.ok, false); assert.equal(asked.stale[0].stem, 'sfx'); assert.equal(fs.readFileSync(final, 'utf8'), 'old final', 'nothing moved before he says yes');
    assert.ok((await exp.start(V, { full:true, compositor:'gpu', force:true })).ok);
    await assert.rejects(exp.start(V, { force: true }), /already running/, 'one export at a time');
    await until(() => exp.jobFor(V)?.endedAt, 15000);
    let j = exp.jobFor(V);
    assert.equal(j.state, 'done', j.error); assert.equal(j.parts.length, 1); assert.ok(j.parts.every((p) => p.done === p.end - p.first), 'every part reached its end'); assert.equal(j.done, 300);
    assert.equal(fs.readFileSync(final, 'utf8'), 'new final'); assert.equal(fs.readFileSync(j.archived, 'utf8'), 'old final', 'the previous final is archived, never deleted');
    assert.match(j.archived, /_archive[\\/]\d{4}-\d\d-\d\d_\d{6}_final[\\/]FakeVid_final_en\.mp4$/);
    process.env.FAKE_EXPORT_MODE = 'slow';
    assert.ok((await exp.start(V, { parts: 3, force: true })).ok);
    await until(() => (exp.jobFor(V)?.done || 0) > 0 && exp.jobFor(V)?.jobDir, 10000);
    exp.cancel();
    await until(() => exp.jobFor(V)?.endedAt, 15000);
    j = exp.jobFor(V);
    assert.equal(j.state, 'cancelled'); assert.equal(fs.readFileSync(final, 'utf8'), 'new final', 'cancel puts the previous final back');
    assert.ok(!fs.existsSync(path.dirname(j.archived)), 'the emptied archive folder goes'); assert.ok(!fs.existsSync(j.jobDir), 'this run\'s scratch goes');
    process.env.FAKE_EXPORT_MODE = 'fail';
    assert.ok((await exp.start(V, { force: true })).ok);
    await until(() => exp.jobFor(V)?.endedAt, 15000);
    j = exp.jobFor(V); assert.equal(j.state, 'failed'); assert.match(j.error, /failed/i); assert.equal(fs.readFileSync(final, 'utf8'), 'new final', 'a failed export puts it back too');
    process.env.FAKE_EXPORT_MODE = 'ok';
    assert.ok((await exp.start(V, { range: [2, 4], force: true })).ok);
    await until(() => exp.jobFor(V)?.endedAt, 15000);
    j = exp.jobFor(V); assert.equal(j.state, 'done', j.error); assert.equal(j.archived, null);
    assert.ok(j.out.startsWith(path.join(ws, 'cache', 'launchpad-export')), 'a test stretch goes to the cache, never final-media'); assert.equal(fs.readFileSync(final, 'utf8'), 'new final');
    assert.equal(j.parts[0].first, 60); assert.equal(j.done, 60);
    const dummy = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', driver], { stdio: 'ignore', windowsHide: true });
    try {
      await new Promise((r) => setTimeout(r, 400));
      await assert.rejects(exp.start(V, { force: true }), /outside the app/, 'an export an agent started by hand blocks the button');
      assert.equal((await exp.status(V)).busy?.by, 'outside');
    } finally { dummy.kill(); }
  } finally { if (renderer == null) delete process.env.LAUNCHPAD_RENDERER; else process.env.LAUNCHPAD_RENDERER = renderer; delete process.env.LAUNCHPAD_TRUSTED_PROJECTS; delete process.env.LAUNCHPAD_EXPORT_CACHE; delete process.env.LAUNCHPAD_PLAYER; store.saveSettings({mediaRemaps:[]}); delete process.env.FAKE_EXPORT_MODE; delete process.env.LAUNCHPAD_EXPORT_SCAN_ROOT; exp.useGpu(null); exp.reset(); }
});

// the export's time: the exporter's progress file (animation/.export-progress.json) shows an outside export like one started here, the last result stays, the next run is estimated
await test('Export time: the progress file gives percent, elapsed, fps and time left for an outside export, the last result and an estimate', async () => {
  const exp = await import('../lib/export.mjs');
  const { spawn } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const V = path.join(tmp, 'xp-time', 'Videos', 'V'), file = path.join(V, 'animation', '.export-progress.json');
  fs.mkdirSync(path.join(V, 'animation'), { recursive: true });
  fs.writeFileSync(path.join(V, 'animation', 'plan.json'), JSON.stringify({ narration: { duration_s: 600 } }));
  assert.equal(exp.runOf(V), null, 'no export yet'); assert.equal(exp.estimateFor(V), null);
  const alive = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore', windowsHide: true });
  try {
    fs.writeFileSync(file, JSON.stringify({ pid: alive.pid, started_at: new Date(Date.now() - 125e3).toISOString(), phase: 'render', total: 18000, video_s: 600, fps_video: 30, done: 4500, fps: 36, left_s: 375, out: 'x.mp4' }));
    let r = exp.runOf(V);
    assert.equal(r.state, 'running'); assert.equal(r.outside, true, 'started outside the app'); assert.equal(r.done, 4500); assert.equal(r.total, 18000); assert.equal(r.fps, 36); assert.equal(r.left_s, 375);
    assert.ok(r.elapsed_s >= 124 && r.elapsed_s <= 130, 'elapsed counts from the start: ' + r.elapsed_s);
    fs.writeFileSync(file, JSON.stringify({ pid: alive.pid, started_at: new Date(Date.now() - 300e3).toISOString(), phase: 'done', total: 18000, video_s: 600, fps_video: 30, done: 18000, fps: 60, elapsed_s: 300, left_s: 0, ended_at: new Date().toISOString(), out: 'x.mp4' }));
    r = exp.runOf(V);
    assert.equal(r.state, 'done'); assert.equal(r.outside, false); assert.equal(r.elapsed_s, 300); assert.equal(r.speed_x, 2); assert.equal(r.video_s, 600);
    assert.deepEqual(exp.estimateFor(V), { seconds: 300, fps: 60, frames: 18000 }, 'the next export: its frames over the last export\'s speed');
  } finally { alive.kill(); }
  await new Promise((res) => setTimeout(res, 300));
  fs.writeFileSync(file, JSON.stringify({ pid: alive.pid, started_at: new Date(Date.now() - 60e3).toISOString(), phase: 'render', total: 18000, done: 100 }));
  assert.equal(exp.runOf(V).state, 'stopped', 'a run whose process is gone is stopped, not running');
  fs.writeFileSync(file, JSON.stringify({ pid: 1, started_at: new Date().toISOString(), phase: 'failed', error: 'part 2 failed' }));
  assert.equal(exp.runOf(V).state, 'failed');
  assert.equal(exp.runOf(V).error, 'part 2 failed');
  assert.equal(exp.runOf(V).resumable, false, 'ordinary exporter cannot reuse fast export segments');
  const interrupted = { pid: alive.pid, exporter:'export-fast', started_at:new Date().toISOString(),
    phase:'render', out:path.join(V,'Review.mp4'), total:66036, done:44210 };
  fs.writeFileSync(file, JSON.stringify(interrupted));
  const stopped = exp.runOf(V);
  assert.equal(stopped.state,'stopped');
  assert.equal(stopped.resumable,true);
  assert.equal(stopped.out,interrupted.out);
  assert.equal(stopped.done,44210);
  assert.match(stopped.error,/without recording a cause/);
  fs.writeFileSync(file,JSON.stringify({...interrupted,phase:'failed',error:'Write failed'}));
  assert.equal(exp.runOf(V).error,'Write failed');
  assert.equal(exp.runOf(V).resumable,true);
  // the real exporters write it (the template and the video copies share these lines)
  const tpl = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'canvas-player','tools','export.cjs');
  if (fs.existsSync(tpl)) { const src = fs.readFileSync(tpl, 'utf8'); assert.match(src, /\.export-progress\.json/); assert.match(src, /phase: 'done'/); assert.match(src, /CP_EXPORT_PART/); }
});

// the editor's link to the AI, end to end: a real app on the spare port 4495 and a scripted responder over the stdio bridge
await test('editor: the Premiere commands, one test each: files before and after, undo gives them back byte for byte (test/editor-commands.mjs, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./editor-commands.mjs', import.meta.url))], { env: { ...process.env, LAUNCHPAD_TEST_TMP: process.env.LAUNCHPAD_TEST_TMP || path.dirname(tmp) }, encoding: 'utf8', timeout: 120e3, windowsHide: true });
  const out = (r.stdout || '') + (r.stderr || '');
  for (const line of out.split('\n').filter((l) => /FAIL/.test(l))) console.log('      ' + line.trim());
  assert.equal(r.status, 0, out.slice(-2000));
});
await test('editor: an agent can edit a finished timeline but never rebuild it (test/rebuild-guard.mjs, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./rebuild-guard.mjs', import.meta.url))], { env: { ...process.env, LAUNCHPAD_TEST_TMP: process.env.LAUNCHPAD_TEST_TMP || path.dirname(tmp) }, encoding: 'utf8', timeout: 120e3, windowsHide: true });
  const out = (r.stdout || '') + (r.stderr || '');
  for (const line of out.split('\n').filter((l) => /FAIL/.test(l))) console.log('      ' + line.trim());
  assert.equal(r.status, 0, out.slice(-2000));
});

await test('paths from another computer are found in the workspace folders (test/workspace-paths.mjs, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./workspace-paths.mjs', import.meta.url))], { env: { ...process.env, LAUNCHPAD_TEST_TMP: process.env.LAUNCHPAD_TEST_TMP || path.dirname(tmp) }, encoding: 'utf8', timeout: 60e3, windowsHide: true });
  assert.equal(r.status, 0, ((r.stdout || '') + (r.stderr || '')).slice(-2000));
});

await test('Preview searches YouTube with plain errors and no retries (test/youtube-search.mjs, faked answers, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./youtube-search.mjs', import.meta.url))], { env: { ...process.env, LAUNCHPAD_TEST_TMP: process.env.LAUNCHPAD_TEST_TMP || path.dirname(tmp) }, encoding: 'utf8', timeout: 60e3, windowsHide: true });
  assert.equal(r.status, 0, ((r.stdout || '') + (r.stderr || '')).slice(-2000));
});

await test('a workspace project exports from links to its media, once trusted (test/workspace-export.mjs, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./workspace-export.mjs', import.meta.url))], { env: { ...process.env, LAUNCHPAD_TEST_TMP: process.env.LAUNCHPAD_TEST_TMP || path.dirname(tmp) }, encoding: 'utf8', timeout: 90e3, windowsHide: true });
  assert.equal(r.status, 0, ((r.stdout || '') + (r.stderr || '')).slice(-2000));
});

await test('brightness, contrast and the other color settings reach an export drawn by WebKit (test/canvas-color.mjs, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./canvas-color.mjs', import.meta.url))], { encoding: 'utf8', timeout: 60e3, windowsHide: true });
  assert.equal(r.status, 0, ((r.stdout || '') + (r.stderr || '')).slice(-2000));
});
await test('a card that copies the picture under it gets the picture in the live player (test/graphics-backdrop.mjs, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./graphics-backdrop.mjs', import.meta.url))], { encoding: 'utf8', timeout: 60e3, windowsHide: true });
  assert.equal(r.status, 0, ((r.stdout || '') + (r.stderr || '')).slice(-2000));
});
await test('any kind of sound file goes on a track and is heard (test/audio-formats.mjs, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./audio-formats.mjs', import.meta.url))], { encoding: 'utf8', timeout: 60e3, windowsHide: true });
  assert.equal(r.status, 0, ((r.stdout || '') + (r.stderr || '')).slice(-2000));
});

await test('Smart Re-Export reuses only unchanged frames and copies them exactly (test/smart-export.mjs, its own process)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./smart-export.mjs', import.meta.url))], { env: { ...process.env, LAUNCHPAD_TEST_TMP: process.env.LAUNCHPAD_TEST_TMP || path.dirname(tmp) }, encoding: 'utf8', timeout: 90e3, windowsHide: true });
  assert.equal(r.status, 0, ((r.stdout || '') + (r.stderr || '')).slice(-2000));
});

await test('built-in AI: plan only, limits and sign-in read from the answer, nothing handed down (lib/runner.mjs)', async () => {
  const RN = await import('../lib/runner.mjs');
  assert.equal(RN.classify('Not logged in · Please run /login'), 'signin');
  assert.equal(RN.classify('This key has expired. Create a new one in OpenCode Console.', 401), 'signin');
  assert.equal(RN.classify('Claude AI usage limit reached|1797300000'), 'limit');
  assert.equal(RN.classify('You have hit your limit · resets 5pm'), 'limit');
  assert.equal(RN.classify('anything', 429), 'limit');
  assert.equal(RN.classify('socket hang up'), 'other');
  assert.equal(RN.resetTime('Claude AI usage limit reached|1797300000'), 1797300000000);
  const at = new Date(2026, 11, 14, 12, 0).getTime(), five = new Date(RN.resetTime('resets 5pm', at));
  assert.deepEqual([five.getDate(), five.getHours()], [14, 17]);
  assert.equal(RN.resetTime('limit reached', at), at + 20 * 60e3);
  const env = RN.cleanEnv({ PATH: 'x', ANTHROPIC_BASE_URL: 'h', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDECODE: '1', OPENAI_ORG: 'o', GEMINI_X: 'g', CLAUDE_CONFIG_DIR: 'c', SERVICE_API_KEY: 'test', GITHUB_TOKEN: 'test', DATABASE_URL: 'test', NODE_OPTIONS: 'test' });
  assert.deepEqual(Object.keys(env).sort(), ['CLAUDE_CONFIG_DIR', 'PATH']);
  // the tests force it off; without that the default is Claude, and OpenCode takes only opencode-go models
  assert.equal(RN.choice().use, 'off');
  const forced = process.env.LAUNCHPAD_BUILTIN_AI; delete process.env.LAUNCHPAD_BUILTIN_AI;
  try {
    store.saveSettings({ builtinAI: {} }); assert.deepEqual(RN.choice(), { use: 'claude', model: 'sonnet' });
    store.saveSettings({ builtinAI: { use: 'opencode', opencodeModel: 'deepseek/deepseek-v4-pro' } }); assert.equal(RN.choice().model, 'opencode-go/gpt-6-luna');
    store.saveSettings({ builtinAI: { use: 'off' } });
    await assert.rejects(RN.choose({ use: 'opencode', model: 'deepseek/deepseek-v4-pro' }), /opencode-go/);
    assert.equal(RN.status().ready, false);
  } finally { process.env.LAUNCHPAD_BUILTIN_AI = forced; store.saveSettings({ builtinAI: {} }); }
  const ai = await import('../lib/ai.mjs');
  assert.equal(ai.status().builtin.use, 'off');
  for (const f of ['lib/runner.mjs', 'lib/ai.mjs']) assert.ok(!/api[_-]?key|apiKey|anthropic\.com|openai\.com/i.test(fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8')), f + ': never a key or an AI service address');
});

await test('the editor\'s notes reach the AI and come back as fast as Ask AI (test/edit-ask.mjs: app on port 4495, scripted responder)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./edit-ask.mjs', import.meta.url))], { env: { ...process.env, LAUNCHPAD_TEST_TMP: process.env.LAUNCHPAD_TEST_TMP || path.dirname(tmp) }, encoding: 'utf8', timeout: 180e3, windowsHide: true });
  const out = (r.stdout || '') + (r.stderr || '');
  for (const line of out.split('\n').filter((l) => /->|FAIL/.test(l))) console.log('      ' + line.trim());
  assert.equal(r.status, 0, out.slice(-2000));
});

// every icon explains itself: each step and the editor in a headless Chrome on the spare port 4497 (skips when there is no Chrome here)
await test('every icon has a tooltip (test/tooltips.mjs: app on port 4497, headless Chrome)', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./tooltips.mjs', import.meta.url))], { env: { ...process.env, LAUNCHPAD_TEST_TMP: process.env.LAUNCHPAD_TEST_TMP || path.dirname(tmp) }, encoding: 'utf8', timeout: 240e3, windowsHide: true });
  const out = (r.stdout || '') + (r.stderr || '');
  for (const line of out.split('\n').filter((l) => /icons, all|SKIP|FAIL/.test(l))) console.log('      ' + line.trim());
  assert.equal(r.status, 0, out.slice(-2500));
});

offline.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(process.exitCode ? '\nSome tests failed.' : `\nAll ${passed} tests passed.`);
