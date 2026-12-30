// An agent may edit a finished timeline, never rebuild it. Also: remove (a segment in one step) and the chapter commands.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-guard-'));
process.env.LAUNCHPAD_DATA = path.join(tmp, 'data'); process.env.LAUNCHPAD_EDITOR_CACHE = path.join(tmp, 'cache'); process.env.LAUNCHPAD_TRASH_DIR = path.join(tmp, 'trash');
const store = await import('../lib/store.mjs');
const editor = await import('../lib/editor.mjs');
let passed = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (err) { failed++; console.error('FAIL  ' + name + '\n      ' + (err.stack || err)); } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
const ws = path.join(tmp, 'ws'), S = 48000;
write(path.join(ws, 'Chan', 'channel.json'), { name: 'Chan' });
store.saveSettings({ workspaceRoots: [ws.replace(/\\/g, '/')] });
const make = (name, n) => {
  const folder = path.join(ws, 'Chan', 'Videos', name), app = path.join(folder, 'animation');
  write(path.join(app, 'player.config.js'), `window.CANVAS_PLAYER = { title:'${name}', fps:30, plan:'plan.json' };`);
  write(path.join(app, 'plan.json'), { narration: { duration_s: n * 2 }, scenes: [{ id: 'S01', title: 'Opening', start_s: 0, end_s: 10 }, { id: 'S02', title: 'Old name', start_s: 10, end_s: n * 2 }],
    cuts: Array.from({ length: n }, (_, i) => ({ id: 'c' + i, scene_id: i < 5 ? 'S01' : 'S02', start_s: i * 2, end_s: i * 2 + 2, src: `f${i}.mp4`, in_s: 0, mode: 'footage', speed: 1 })) });
  write(path.join(app, 'audio-timeline.json'), { schema: 'canvas-player/audio-timeline@1', sample_rate: S, duration_s: n * 2, sources: { score: { url: 'n.wav', frames: n * 2 * S, channels: 1 } },
    tracks: [{ id: 'music', clips: [{ id: 'M-01', src: 'score', start_s: 0, in_s: 0, out_s: n * 2, gain_db: 0 }] }] });
  return editor.openVideo(folder);
};
const as = { by: 'Claude' }, shots = (id) => editor.describe(id).clips.map((c) => [c.id, c.start_s, c.end_s]);
const rebuild = (id, n) => [...Array.from({ length: n }, (_, i) => ({ op: 'delete', clip: 'c' + i })), ...Array.from({ length: n }, (_, i) => ({ op: 'add', src: 'footage/new.mp4', start_s: i * 2, end_s: i * 2 + 2 }))];
const findUndo = (text) => fs.readdirSync(path.join(tmp, 'data'), { recursive: true }).filter((f) => String(f).endsWith('undo.json')).map((f) => fs.readFileSync(path.join(tmp, 'data', String(f)), 'utf8')).filter((x) => x.includes(text));
const refused = (fn) => assert.throws(fn, (e) => e.status === 409 && /Refused/.test(e.message));

await test('an agent that deletes the clips and adds its own list is refused, and nothing changes', () => {
  const id = make('Rebuild', 100), was = shots(id); refused(() => editor.run(id, rebuild(id, 100), as)); assert.deepEqual(shots(id), was);
});
await test('a flag marks an agent even under the creator\'s name', () => { const id = make('Flag', 100); refused(() => editor.run(id, rebuild(id, 100), { by: 'Creator', agent: true })); });
await test('the same rebuild in small steps is refused too', () => {
  const id = make('Slow', 100); refused(() => { for (let i = 0; i < 100; i += 5) editor.run(id, Array.from({ length: 5 }, (_, k) => ({ op: 'delete', clip: 'c' + (i + k) })), as); });
  assert.ok(shots(id).length >= 70);
});
await test('rippling most of the video away is refused', () => { const id = make('Ripple', 100), was = shots(id); refused(() => editor.run(id, [{ op: 'ripple', edits: [{ at_s: 0, len_s: -190 }] }], as)); refused(() => editor.run(id, [{ op: 'remove', from_s: 0, to_s: 190 }], as)); assert.deepEqual(shots(id), was); });
await test('the creator and a new timeline are not limited', () => {
  const a = make('Creator', 100); editor.run(a, rebuild(a, 100)); assert.equal(shots(a).length, 100);
  const b = make('New', 20); editor.run(b, rebuild(b, 20), as); assert.equal(shots(b).length, 20);
});
await test('an agent can undo its own work', () => { const id = make('Undo', 100), was = shots(id); editor.run(id, [{ op: 'delete', clip: 'c3' }], as); editor.run(id, [{ op: 'undo' }], as); assert.deepEqual(shots(id), was); });
await test('remove takes a segment out, closes the gap and keeps every other shot', () => {
  const id = make('Remove', 100), was = shots(id);
  editor.run(id, [{ op: 'remove', from_s: 20, to_s: 40 }], as);
  assert.deepEqual(shots(id), was.filter(([, s]) => s < 20 || s >= 40).map(([c, s, e]) => (s < 20 ? [c, s, e] : [c, s - 20, e - 20])));
  assert.equal(Math.max(...shots(id).map((c) => c[2])), 180);
  editor.run(id, [{ op: 'undo' }], as); assert.deepEqual(shots(id), was);
  assert.throws(() => editor.run(id, [{ op: 'remove', from_s: 5, to_s: 5 }], as), /after from_s/);
});
await test('chapters: add, rename, move, delete and undo, without moving a clip', () => {
  const id = make('Chapters', 50), was = shots(id), ch = () => editor.describe(id).scenes.map((s) => [s.title, s.start_s, s.end_s]), first = ch();
  editor.run(id, [{ op: 'chapter_add', title: 'Middle', start_s: 40 }, { op: 'chapter_set', id: 'S02', title: 'February', start_s: 12 }], as);
  assert.deepEqual(ch(), [['Opening', 0, 12], ['February', 12, 40], ['Middle', 40, 100]]);
  editor.run(id, [{ op: 'chapter_delete', id: 'S02' }], as); assert.deepEqual(ch(), [['Opening', 0, 40], ['Middle', 40, 100]]);
  assert.throws(() => editor.run(id, [{ op: 'chapter_add', title: 'Twice', start_s: 40 }], as), /already starts/); assert.throws(() => editor.run(id, [{ op: 'chapter_set', id: 'S09', title: 'x' }], as), /no chapter/);
  assert.deepEqual(shots(id), was); editor.run(id, [{ op: 'undo' }], as); editor.run(id, [{ op: 'undo' }], as); assert.deepEqual(ch(), first);
});
const ids = (a, n) => Array.from({ length: n }, (_, i) => 'c' + (a + i));
const moveOut = (id, a, n) => editor.run(id, [{ op: 'cut', ids: ids(a, n) }], as).results.at(-1).token;
await test('moving whole segments with cut and paste loses nothing, so it is not limited', () => {
  const id = make('Moves', 100), was = shots(id);
  for (let k = 0; k < 8; k++) {   // the first ten shots go before the last ten, again and again: 160 of the 200 seconds in all
    const first = shots(id).sort((a, b) => a[1] - b[1]).slice(0, 10).map((x) => x[0]);
    editor.run(id, [{ op: 'ripple', edits: [{ at_s: 180, len_s: 20 }] }], as);
    const token = editor.run(id, [{ op: 'cut', ids: first }], as).results.at(-1).token;
    editor.run(id, [{ op: 'paste', token, start_s: 180 }], as);
    editor.run(id, [{ op: 'ripple', edits: [{ at_s: 0, len_s: -20 }] }], as);   // an empty stretch: nothing is taken out
  }
  const now = shots(id); assert.equal(now.length, 100); assert.deepEqual(now.map((x) => x[0]).sort(), was.map((x) => x[0]).sort()); assert.equal(Math.max(...now.map((x) => x[2])), 200);
});
await test('a cut that is never pasted counts as removed', () => { const id = make('Cuts', 100); refused(() => { for (let i = 0; i < 100; i += 10) moveOut(id, i, 10); }); assert.ok(shots(id).length >= 70); });
await test('undoing the paste makes the cut count again', () => {
  const id = make('Unpaste', 100); for (const i of [0, 10]) { const token = moveOut(id, i, 10); editor.run(id, [{ op: 'paste', token, start_s: i * 2 }], as); }
  editor.run(id, [{ op: 'undo' }], as); moveOut(id, 20, 10); refused(() => moveOut(id, 30, 10));   // 10 cut and unpasted, 10 more, then 10 over the limit of 25
});
const ask = { ...as, asked: 'Replace the voice in all fifty events' }, dels = (a, n) => ids(a, n).map((clip) => ({ op: 'delete', clip }));
await test('a large change the creator asked for goes further, and the request is in the history', () => {
  const id = make('Asked', 100); for (let i = 0; i < 40; i += 10) editor.run(id, dels(i, 10), ask); assert.equal(shots(id).length, 60);   // without a request it stops at 25
  assert.match(editor.history ? JSON.stringify(editor.history(id)) : JSON.stringify(findUndo('asked: ')), /Replace the voice in all fifty events/);
});
await test('with a request, one runaway step and a real rebuild are still refused', () => {
  const id = make('Asked2', 100), was = shots(id); refused(() => editor.run(id, rebuild(id, 100), ask)); refused(() => editor.run(id, dels(0, 30), ask)); assert.deepEqual(shots(id), was);
  refused(() => { for (let i = 0; i < 100; i += 10) editor.run(id, dels(i, 10), ask); }); assert.ok(shots(id).length >= 40);
  const e = make('Empty ask', 100); refused(() => { for (let i = 0; i < 50; i += 10) editor.run(e, dels(i, 10), { ...as, asked: ' ok ' }); });
});
await test('the limit is remembered on disk', () => { const id = make('Disk', 100); editor.run(id, dels(0, 10), as); assert.ok(findUndo('"churn"').length); });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} rebuild guard tests FAILED` : `\nAll ${passed} rebuild guard tests passed.`);
process.exit(failed ? 1 : 0);
