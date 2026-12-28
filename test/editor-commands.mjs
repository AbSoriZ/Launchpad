// The editor's Premiere commands, one test each:
// ripple (the time map), ripple trims, roll, slide, insert and overwrite (place), link / unlink, linked: false, J/L cuts, sync lock
// and targeting, one card per id, the frame grid. Each test compares the files before and after, then undoes and checks that every
// file the step wrote is back byte for byte. In-process on a scratch workspace video (no port, no generator, nothing outside it).
//   node test/editor-commands.mjs          (smoke.mjs runs it too)     env: LAUNCHPAD_TEST_TMP
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-cmds-'));
process.env.LAUNCHPAD_DATA = path.join(tmp, 'data'); process.env.LAUNCHPAD_EDITOR_CACHE = path.join(tmp, 'cache'); process.env.LAUNCHPAD_TRASH_DIR = path.join(tmp, 'trash');
const store = await import('../lib/store.mjs');
const editor = await import('../lib/editor.mjs');

let passed = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (err) { failed++; console.error('FAIL  ' + name + '\n      ' + (err.stack || err).toString().split('\n').slice(0, 5).join('\n      ')); } };

// ---------- a scratch workspace video: footage on V1 and V2, a chapter card with a graphics-plan twin, word cues, four sound tracks ----------
const wsRoot = path.join(tmp, 'ws'), video = path.join(wsRoot, 'Chan', 'Videos', 'Cmd'), anim = path.join(video, 'animation'), edits = path.join(video, 'storyboard', 'edit');
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 1)); };
write(path.join(wsRoot, 'Chan', 'channel.json'), '{"name":"Chan"}');
write(path.join(anim, 'player.config.js'), "window.CANVAS_PLAYER = { title: 'Cmd', fps: 30, plan: 'plan.json' };");
const foot = (id, start, end, src, inn, more = {}) => ({ id, scene_id: 'S01', start_s: start, end_s: end, mode: 'footage', src: 'footage/' + src, in_s: inn, speed: 1, fit: 'cover', ...more });
write(path.join(anim, 'plan.json'), { title: 'Cmd', fps: 30, narration: { file: '', duration_s: 17 }, cues: 'cues.json', scenes: [{ id: 'S01', start_s: 0, end_s: 17 }],
  chapter_cards: [{ id: 'T01', chapter: 'C01', number: 1, title: 'One', start_s: 15, end_s: 17, hold_after_s: 1 }],
  cuts: [foot('C1', 0, 5, 'a.mp4', 0), foot('C2', 5, 10, 'b.mp4', 1, { game_audio: { from_s: 0, to_s: 5, gain_db: 0 } }), foot('C3', 10, 15, 'c.mp4', 0), foot('X1', 2, 4, 'x.mp4', 0, { track: 2 })] });
// words: 3.9-4.3 is a word an edge can fall in; 7.0-7.3 one an insert can fall in
write(path.join(anim, 'cues.json'), { paragraphs: [{ script_id: '0.1', words: [{ w: 'one', s: 0.2, e: 0.6 }, { w: 'two', s: 3.9, e: 4.3 }, { w: 'three', s: 4.6, e: 4.9 }] }, { script_id: '0.2', words: [{ w: 'four', s: 6.5, e: 6.9 }, { w: 'five', s: 7.0, e: 7.3 }, { w: 'six', s: 11, e: 11.5 }] }], spaces: [] });
write(path.join(edits, 'cmd_motion-graphics-plan_v001.json'), { entries: [{ id: 'M01', kind: 'overlay', phrase: 'hi', start_s: 2, end_s: 4, dur_s: 2, describe: 'a counter', beats: [{ at: 3 }] },
  { id: 'T01', kind: 'card', start_s: 15, end_s: 18, dur_s: 3, describe: 'Chapter card 1' }] });
const S = 48000, clip = (id, src, start, inn, out, more = {}) => ({ id, src, start_s: start, in_s: inn, out_s: out, gain_db: 0, label: id, ...more });
write(path.join(anim, 'audio-timeline.json'), { generated_at: '2026-12-14T00:00:00Z', schema: 'canvas-player/audio-timeline@1', generated_by: 'test', sample_rate: S, duration_s: 30,
  sources: { narration: { url: 'n.wav', frames: 30 * S, channels: 1 }, score: { url: 'n.wav', frames: 30 * S, channels: 1 }, 'sfx:hit.wav': { url: 'hit.wav', frames: S, channels: 1 }, 'game:C2.flac': { url: 'g.flac', frames: 5 * S, channels: 2 } },
  tracks: [{ id: 'narration', label: 'Narration', gain_db: 0, envelopes: [], clips: [clip('N-0.1', 'narration', 0, 0, 6, { link: { para: '0.1' } }), clip('N-0.2', 'narration', 6.2, 6.2, 12, { link: { para: '0.2' } })] },
    { id: 'music', label: 'Music', gain_db: -18, envelopes: [], clips: [clip('M-01', 'score', 0, 0, 20)] },
    { id: 'sfx', label: 'SFX', gain_db: 0, envelopes: [], clips: [clip('S-M01@0-hit', 'sfx:hit.wav', 2.5, 0, 0.5, { link: { slot: 'M01', at: 0.5 } })] },
    { id: 'game', label: 'Game', gain_db: 0, envelopes: [], clips: [clip('G-C2', 'game:C2.flac', 5, 0, 5, { link: { cut: 'C2', offset_s: 0, speed: 1 } })] }] });
store.saveSettings({ workspaceRoots: [wsRoot.replace(/\\/g, '/')] });

const id = editor.openVideo(video);
// Commands edit the recovery copy until Save. Check undo against that copy.
const draft = path.join(store.DATA,'recovery',id,'parts');
// The last picture is the chapter card ending at 17 seconds.
const savedPlan = fs.readFileSync(path.join(anim,'plan.json'));
const planF = path.join(draft,'animation', 'plan.json'), gfxF = path.join(draft,'storyboard','edit', 'cmd_motion-graphics-plan_v001.json'), aovF = path.join(draft,'animation', 'audio-overrides.json');
/** Every file of the video an edit may write (not the history and the switches: undo.json, state.json live in the editor's own data; not
 *  edit-notes.timeline.json, the narration timings the notes were placed on by rev: a ripple of the narration adds its new timing there, and keeps it). */
const files = () => { const out = {}; const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, n.name); if (n.isDirectory()) walk(f); else if (n.name !== 'edit-notes.timeline.json') out[path.relative(draft, f)] = fs.readFileSync(f); } }; walk(draft); return out; };
const changed = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !a[k] || !b[k] || !a[k].equals(b[k])).sort();
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const cut = (cid) => J(planF).cuts.find((c) => c.id === cid), gfx = (gid) => J(gfxF).entries.find((e) => e.id === gid), ov = () => (fs.existsSync(aovF) ? J(aovF) : {});
const A = (cid) => editor.describe(id).audio.clips.find((c) => c.id === cid), clipOf = (cid) => editor.describe(id).clips.find((c) => c.id === cid);
const run = (...commands) => editor.run(id, commands);
const onFrame = (t) => Math.abs(t * 30 - Math.round(t * 30)) < 1e-6;
// the files once the overrides file has its shape (an edit writes it, its undo leaves the empty shape): the state every test starts from and undo must give back
run({ op: 'audio_set', clip: 'M-01', fields: { gain_db: -1 } }); run({ op: 'undo' });
run({ op: 'marker_add', start_s: 12, text: 'a note after the edits' }); const NOTES = path.join(draft,'animation', 'edit-notes.json');
/** One command step: the files it changed are `want` (relative paths), then undo gives every file back byte for byte. */
async function step(commands, want, check) {
  const a = files(); const r = editor.run(id, commands); const b = files();
  try { assert.deepEqual(changed(a, b), want.map((f) => path.normalize(f)).sort(), 'files the step changed'); await check(r); }
  finally { editor.run(id, [{ op: 'undo' }]); }
  const c = files();
  assert.deepEqual(changed(a, c), [], 'undo gives every file back byte for byte');
  return r;
}
const P = 'animation/plan.json', G = 'storyboard/edit/cmd_motion-graphics-plan_v001.json', O = 'animation/audio-overrides.json', N = path.relative(draft, NOTES);
// a ripple of the narration moves the word cues (C) and keeps them as they were beside them (C0, named by their hash)
const cuesF = path.join(draft,'animation', 'cues.json'), CUES0 = fs.readFileSync(cuesF, 'utf8'), C = 'animation/cues.json', C0 = 'animation/cues.before-editor-' + crypto.createHash('sha1').update(CUES0).digest('hex').slice(0, 8) + '.json';

await test('the model reads the timeline: one card per id (the plan card; its graphics-plan twin hidden), sound linked to its cut, every track sync-locked, V1 and the game sound targeted', () => {
  const d = editor.describe(id);
  assert.deepEqual(d.clips.filter((c) => c.id === 'T01').map((c) => `${c.kind}:${c.start_s}-${c.end_s}:${!!c.twin}`), ['card:15-18:true']);
  assert.equal(A('G-C2').start_s, 5); assert.ok(A('G-C2').follows);
  assert.deepEqual(d.tracks.map((t) => `${t.id}:${t.sync_lock ? 'S' : '-'}${t.targeted ? 'T' : '-'}`), ['gfx:S-', 'v2:S-', 'v1:ST', 'a:narration:S-', 'a:music:S-', 'a:sfx:S-', 'a:game:ST']);
});

await test('copy captures video, graphics and linked sound together and paste undoes as one step', async () => {
  const snapshot = editor.copyTimeline(id, {ids:['X1','M01'], aids:['S-M01@0-hit']});
  const cmd = {op:'paste', token:snapshot.token, start_s:8.02};
  assert.throws(() => run({...cmd,locked:['a:sfx']}), /lock/i);
  assert.throws(() => run({...cmd,start_s:2}), /overlap|occupied|space/i);
  assert.throws(() => run({...cmd,token:'unknown'}));
  const target = 241 / 30;
  await step([cmd], [P,G,O], r => {
    const {ids,aids} = r.results[0];
    assert.equal(ids.length,2);
    assert.equal(aids.length,1);
    const picture = ids.map(clipOf).find(c=>c.track === 'v2');
    const overlay = ids.map(clipOf).find(c=>c.track === 'gfx');
    const sound = A(aids[0]);
    assert.notEqual(picture.id,'X1');
    assert.notEqual(overlay.id,'M01');
    assert.notEqual(sound.id,'S-M01@0-hit');
    assert.equal(picture.src,clipOf('X1').src);
    assert.ok(Math.abs(picture.start_s - target) < .0001);
    assert.equal(overlay.start_s,picture.start_s);
    assert.ok(Math.abs(sound.start_s - target - .5) < .0001);
    assert.equal(sound.link.slot,overlay.id);
  });
});

await test('copy keeps the original trim and relative spacing when the sources change', () => {
  const own = editor.createEdit({name:'Copy test'});
  const edit = (...commands) => editor.run(own,commands);
  const clips = () => editor.describe(own).clips;
  edit({op:'add',src:'footage/a.mp4',start_s:0,duration_s:2,in_s:3},
       {op:'add',src:'footage/b.mp4',start_s:4,duration_s:1});
  const {token} = editor.copyTimeline(own,{ids:['E002','E001'], aids:[]});
  const paste = {op:'paste',token,start_s:9,track:'v2'};
  assert.throws(()=>run(paste));
  edit({op:'delete',clip:'E001'});
  const before = clips();
  edit(paste);
  const copies = clips().filter(c=>c.track === 'v2').sort((a,b)=>a.start_s-b.start_s);
  assert.deepEqual(copies.map(c=>[c.start_s,c.end_s]),[[9,11],[13,14]]);
  assert.equal(copies[0].src,'footage/a.mp4');
  assert.equal(copies[0].in_s ?? copies[0].fields.in_s,3);
  assert.throws(()=>edit(paste),/overlap|occupied|space/i);
  edit({op:'undo'});
  assert.deepEqual(clips(),before);
  edit({op:'redo'});
  assert.deepEqual(clips().filter(c=>c.track==='v2').map(c=>c.id).sort(),copies.map(c=>c.id).sort());
  edit({...paste,start_s:70});
  assert.ok(editor.describe(own).duration >= 75);
});

await test('Cut preserves gaps, linked audio, and a retryable clipboard after a rejected paste', () => {
  const cut = {op:'cut',ids:['C2'],aids:['G-C2']};
  const initial = editor.describe(id);
  assert.throws(()=>run({...cut,locked:['v1']}),/lock/i);
  assert.throws(()=>run({...cut,aids:['gone']}), /no longer/);
  assert.throws(()=>run(cut,{op:'undo'}), /single command/);
  assert.equal(editor.describe(id).undo,initial.undo);
  const snapshot = run(cut).results[0];
  const empty = editor.describe(id);
  assert.equal(empty.undo,initial.undo + 1);
  assert.equal(empty.duration,initial.duration);
  assert.equal(clipOf('C3').start_s,10);
  assert.equal(clipOf('C2'),undefined);
  assert.equal(A('G-C2'),undefined);
  const paste = {op:'paste',token:snapshot.token,start_s:6};
  assert.throws(()=>run(paste),/overlap/);
  assert.throws(()=>run({...paste,track:'v2',locked:['v2']}),/lock/i);
  assert.equal(editor.describe(id).undo,empty.undo);
  const moved = run({...paste,track:'v2'}).results[0];
  assert.equal(clipOf(moved.ids[0]).start_s,6);
  assert.equal(clipOf(moved.ids[0]).track,'v2');
  assert.equal(A(moved.aids[0]).link.cut,moved.ids[0]);
  assert.equal(A(moved.aids[0]).start_s,6);
  run({op:'undo'});
  assert.equal(clipOf(moved.ids[0]),undefined);
  run({op:'undo'});
  assert.deepEqual(editor.describe(id).clips,initial.clips);
  assert.equal(A('G-C2').start_s,5);
});

await test('Cut keeps a completed point note and its replies intact without overwriting newer notes', () => {
  const own = editor.createEdit({name:'Moving notes'});
  const edit = command => editor.run(own,[command]).results[0];
  const notes = () => editor.describe(own).notes;
  const note = edit({op:'marker_add',start_s:1,text:'Check timing'}).id;
  edit({op:'marker_done',id:note,reply:'Checked'});
  const old = notes()[0];
  const {token} = edit({op:'cut',note});
  assert.equal(notes().length,0);
  edit({op:'marker_add',start_s:2,text:'Keep me'});
  const next = edit({op:'paste',token,start_s:70});
  assert.equal(notes().length,2);
  assert.equal(notes()[0].text,'Keep me');
  assert.deepEqual(notes().find(n=>n.id===next.id),{...old,id:next.id,start_s:70});
  edit({op:'undo'});
  assert.equal(notes().length,1);
  edit({op:'undo'});
  edit({op:'undo'});
  assert.deepEqual(notes(),[old]);
});

await test('frame grid: a write lands on a frame (move to 10.02 s -> frame 301)', () => step([{ op: 'move', clip: 'C3', start_s: 10.02 }], [P], () => {
  const c = cut('C3'); assert.ok(onFrame(c.start_s) && onFrame(c.end_s)); assert.equal(Math.round(c.start_s * 30), 301); assert.equal(Math.round((c.end_s - c.start_s) * 30), 150);
}));

await test('ripple (remove 4..5 s): every sync-locked track and the notes close the gap; the narration is cut between words; the card and its twin move', () => step([{ op: 'ripple', edits: [{ at_s: 4, len_s: -1 }] }], [P, G, O, N, C, C0], (r) => {
  assert.deepEqual(r.results[0].edits, [{ at_s: 4, len_s: -1 }]);
  assert.equal(cut('C1').end_s, 4); assert.deepEqual([cut('C2').start_s, cut('C2').end_s], [4, 9]); assert.deepEqual([cut('X1').start_s, cut('X1').end_s], [2, 4], 'V2 ends at the edit point: untouched');
  assert.deepEqual([J(planF).chapter_cards[0].start_s, J(planF).chapter_cards[0].end_s], [14, 16]); assert.deepEqual([gfx('T01').start_s, gfx('T01').end_s], [14, 17], 'the twin follows its card');
  assert.equal(ov().clips['N-0.1'].out_s, 3.9, 'the word 3.9-4.3 goes whole: the narration is cut before it'); assert.equal(ov().added['N-0.1+2'].in_s, 5);
  assert.equal(A('G-C2').start_s, 4, 'the cut\'s own sound follows its cut'); assert.equal(ov().clips['G-C2'], undefined);
  assert.equal(J(NOTES).notes[0].start_s, 11, 'the note moved with the time');
}));

await test('ripple (insert 2 s at 7.1 s, inside the word 7.0-7.3): it moves to the gap at 7.0; a footage cut across it is split, the rest moves later', () => step([{ op: 'ripple', edits: [{ at_s: 7.1, len_s: 2 }] }], [P, G, O, N, C, C0], (r) => {
  assert.deepEqual(r.results[0].edits, [{ at_s: 7, len_s: 2 }]);
  assert.deepEqual([cut('C2').start_s, cut('C2').end_s], [5, 7]); const b = cut('C2-b'); assert.deepEqual([b.start_s, b.end_s, b.in_s], [9, 12, 3]);
  assert.deepEqual([cut('C2').game_audio.to_s, b.game_audio.from_s, b.game_audio.to_s], [2, 0, 3], 'each piece keeps the game sound under it');
  assert.deepEqual([cut('C3').start_s, cut('C3').end_s], [12, 17]); assert.deepEqual([gfx('T01').start_s, gfx('T01').end_s], [17, 20]);
}));

await test('a ripple moves the word cues and the SFX cues by the same time map (later words, the length; the words it removes leave the timeline at the edit point); undo gives them back byte for byte', async () => {
  const sfxF = path.join(draft,'animation', 'audio', 'sfx', 'cues', 'mg.json'), SF = 'animation/audio/sfx/cues/mg.json';
  write(sfxF, '[\n {"slot":"M01","at":0.5,"t":2.5,"what":"hit","tier":"hit"},\n {"slot":"T01","at":0,"t":15,"what":"slam","tier":"hit"}\n]\n');
  try {
    await step([{ op: 'ripple', edits: [{ at_s: 4, len_s: -1 }] }], [P, G, O, N, C, C0, SF], () => {
      const c = J(cuesF), w = c.paragraphs.flatMap((p) => p.words).map((x) => `${x.w} ${x.s}-${x.e}${x.cut ? ' cut' : ''}`);
      assert.deepEqual(w, ['one 0.2-0.6', 'two 4-4 cut', 'three 4-4 cut', 'four 5.5-5.9', 'five 6-6.3', 'six 10-10.5'], 'the words the narration lost leave the timeline; the later ones move 1 s back');
      assert.equal(c.editor_original, path.basename(C0)); assert.equal(fs.readFileSync(path.join(draft, C0), 'utf8'), CUES0, 'the cues as they were, for the sound generator');
      assert.equal(fs.readFileSync(sfxF, 'utf8'), '[\n {"slot":"M01","at":0.5,"t":2.5,"what":"hit","tier":"hit"},\n {"slot":"T01","at":0,"t":14,"what":"slam","tier":"hit"}\n]\n', 'only the later "t" changes; the file keeps its layout');
      const p = J(planF); assert.deepEqual([p.scenes[0].end_s, p.narration.duration_s], [16, 16], 'the plan\'s scenes and length follow');
    });
    await step([{ op: 'ripple', edits: [{ at_s: 4, len_s: -1 }] }, { op: 'ripple', edits: [{ at_s: 5.9, len_s: 2 }] }], [P, G, O, N, C, C0, SF], () => {   // two ripples in one step: one after the other
      assert.deepEqual(J(cuesF).paragraphs[1].words.map((x) => [x.s, x.e]), [[5.5, 5.9], [8, 8.3], [12, 12.5]]);
    });
    run({ op: 'ripple', edits: [{ at_s: 12, len_s: 1 }] }); const once = fs.readFileSync(cuesF, 'utf8');   // undo, then redo: the same bytes again
    run({ op: 'undo' }); assert.equal(fs.readFileSync(cuesF, 'utf8'), CUES0); assert.ok(!fs.existsSync(path.join(draft, C0)));
    run({ op: 'redo' }); assert.equal(fs.readFileSync(cuesF, 'utf8'), once); run({ op: 'undo' }); assert.equal(fs.readFileSync(cuesF, 'utf8'), CUES0);
  } finally { fs.rmSync(path.join(draft,'animation', 'audio'), { recursive: true, force: true }); }
});

await test('sync lock off on a track: a ripple leaves it alone (track switches are not undo steps)', async () => {
  run({ op: 'track', track: 'a:music', sync_lock: false }, { op: 'track', track: 'v2', sync_lock: false });
  assert.deepEqual(editor.describe(id).tracks.filter((t) => !t.sync_lock).map((t) => t.id), ['v2', 'a:music']);
  await step([{ op: 'ripple', edits: [{ at_s: 1, len_s: 2 }] }], [P, G, O, N, C, C0], () => {
    assert.deepEqual([cut('X1').start_s, cut('X1').end_s], [2, 4], 'V2 not sync-locked'); assert.equal(ov().clips['M-01'], undefined, 'the music not sync-locked');
    assert.deepEqual([cut('C1').start_s, cut('C1').end_s, cut('C1-b').start_s], [0, 1, 3]);
  });
  run({ op: 'track', track: 'a:music', sync_lock: true }, { op: 'track', track: 'v2', sync_lock: true });
  assert.ok(editor.describe(id).tracks.every((t) => t.sync_lock));
});

await test('ripple trim (end of C1 to 4 s): the later clips on every sync-locked track move back by 1 s', () => step([{ op: 'trim', clip: 'C1', end_s: 4, mode: 'ripple' }], [P, G, O, N, C, C0], () => {
  assert.equal(cut('C1').end_s, 4); assert.deepEqual([cut('C2').start_s, cut('C2').end_s, cut('C3').start_s], [4, 9, 9]); assert.equal(J(planF).chapter_cards[0].start_s, 14);
}));

await test('ripple trim (start of C2 to 6 s): C2 stays where it starts, its in point moves, what follows moves back', () => step([{ op: 'trim', clip: 'C2', start_s: 6, mode: 'ripple' }], [P, G, O, N, C, C0], () => {
  assert.deepEqual([cut('C2').start_s, cut('C2').end_s, cut('C2').in_s], [5, 9, 2]); assert.deepEqual([cut('C3').start_s, cut('C3').end_s], [9, 14]);
  assert.deepEqual(cut('C2').game_audio, { from_s: 0, to_s: 4, gain_db: 0 }, 'the shared edges go with the picture');
}));

await test('roll (C1 / C2 edit point to 6 s): one edit point moves, the neighbour\'s in point follows, nothing else moves', () => step([{ op: 'roll', clip: 'C1', side: 'end', to_s: 6 }], [P], (r) => {
  assert.equal(r.results[0].neighbour, 'C2'); assert.equal(cut('C1').end_s, 6); assert.deepEqual([cut('C2').start_s, cut('C2').end_s, cut('C2').in_s], [6, 10, 2]); assert.equal(cut('C3').start_s, 10);
}));

await test('slide (C2 to 6 s): it keeps its length and content; C1 ends and C3 starts where it now does', () => step([{ op: 'slide', clip: 'C2', start_s: 6 }], [P], () => {
  assert.equal(cut('C1').end_s, 6); assert.deepEqual([cut('C2').start_s, cut('C2').end_s, cut('C2').in_s], [6, 11, 1]); assert.deepEqual([cut('C3').start_s, cut('C3').in_s], [11, 1]);
  assert.equal(A('G-C2').start_s, 6, 'its sound slides with it');
}));

await test('overwrite from the source viewer (2 s at 4 s on V1): what is under it is trimmed', () => step([{ op: 'place', src: 'footage/d.mp4', in_s: 1, out_s: 3, at_s: 4, insert: false }], [P], (r) => {
  const e = cut(r.results[0].clip); assert.deepEqual([e.start_s, e.end_s, e.in_s, e.track], [4, 6, 1, undefined]);
  assert.equal(cut('C1').end_s, 4); assert.deepEqual([cut('C2').start_s, cut('C2').in_s], [6, 2]); assert.equal(cut('C3').start_s, 10);
}));

await test('insert from the source viewer (2 s at 5 s on the targeted V1): the sync-locked tracks make room', () => step([{ op: 'place', src: 'footage/d.mp4', in_s: 0, duration_s: 2, at_s: 5, insert: true }], [P, G, O, N, C, C0], (r) => {
  const e = cut(r.results[0].clip); assert.deepEqual([e.start_s, e.end_s], [5, 7]); assert.deepEqual([cut('C2').start_s, cut('C2').end_s, cut('C3').start_s], [7, 12, 12]);
  assert.deepEqual(e.game_audio, { from_s: 0, to_s: 2, gain_db: 0 }, 'the game sound track is targeted: the clip\'s own sound comes along');
  assert.equal(A('G-C2').start_s, 7);
}));

await test('link: music linked to C1 moves with it (at its offset), then unlink: the game sound stays where it is', async () => {
  await step([{ op: 'link', clip: 'C3', audio: ['M-01'] }, { op: 'move', clip: 'C3', start_s: 11 }], [P, O], () => {
    assert.deepEqual(ov().clips['M-01'].link, { cut: 'C3', offset_s: -10 }); assert.equal(A('M-01').start_s, 1); assert.ok(A('M-01').follows);
  });
  await step([{ op: 'unlink', audio: ['G-C2'] }], [O], () => {
    assert.deepEqual(ov().clips['G-C2'], { link: { speed: 1, was_cut: 'C2' }, start_s: 5 }); assert.ok(!A('G-C2').follows);
  });
});

await test('linked: false: the picture moves or goes alone, its sound stays where it is (still linked, out of sync; deleted: unlinked)', async () => {
  await step([{ op: 'move', clip: 'M01', start_s: 6, linked: false }], [G], () => { assert.equal(A('S-M01@0-hit').start_s, 2.5); });
  await step([{ op: 'move', clip: 'M01', start_s: 6 }], [G, O], () => { assert.equal(A('S-M01@0-hit').start_s, 6.5, 'linked: the SFX goes along'); });
  await step([{ op: 'delete', clip: 'M01', linked: false }], [G, O], () => { assert.equal(A('S-M01@0-hit').start_s, 2.5); assert.equal(ov().clips['S-M01@0-hit'].link.was_slot, 'M01'); });
  await step([{ op: 'delete', clip: 'C2' }], [P, O], () => { assert.equal(A('G-C2'), undefined, 'linked: the cut\'s sound goes too'); assert.deepEqual(ov().deleted, ['G-C2']); });
});

await test('J/L cut on a cut\'s own game sound: its game_audio span changes (the generator makes the sound again), the picture stays', () => step([{ op: 'audio_trim', clip: 'G-C2', start_s: 4, end_s: 11 }], [P], () => {
  assert.deepEqual(cut('C2').game_audio, { from_s: -1, to_s: 6, gain_db: 0 }); assert.deepEqual([cut('C2').start_s, cut('C2').end_s], [5, 10]);
}));

await test('one card per id: moving the card moves its graphics-plan twin; a card without id is named card-<chapter> and can be edited', async () => {
  await step([{ op: 'move', clip: 'T01', start_s: 20 }], [P, G], () => { assert.deepEqual([gfx('T01').start_s, gfx('T01').end_s, gfx('T01').dur_s], [20, 23, 3]); });
  const p = J(planF); p.chapter_cards.push({ chapter: 'C02', number: 2, title: 'Two', start_s: 25, end_s: 27 }); write(planF, p);
  assert.ok(editor.describe(id).clips.some((c) => c.id === 'card-C02'));
  await step([{ op: 'move', clip: 'card-C02', start_s: 24 }], [P], () => { assert.equal(J(planF).chapter_cards[1].start_s, 24); });
});

await test('voice effect: a track and a clip play a processed copy of the same length; the timeline keeps the own file; undo takes it off; an unknown effect is refused', async () => {
  const wav = path.join(anim, 'n.wav'), n = 30 * S, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(S, 24); b.writeUInt32LE(S * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(6000 * Math.sin(i * 0.02) * (1 + Math.sin(i * 0.0003)) / 2 + 1500 * Math.sin(i * 0.9)), 44 + i * 2);
  fs.writeFileSync(wav, b);
  assert.throws(() => run({ op: 'audio_track', track: 'narration', voice_fx: { preset: 'cave' } }), /Unknown voice effect/);
  const listF = path.join(draft, 'animation', 'audio-timeline.json'), list0 = fs.readFileSync(listF), wait = () => new Promise((r) => setTimeout(r, 700)), written = () => J(listF).tracks[0].clips.find((c) => c.id === 'N-0.1');
  run({ op: 'audio_track', track: 'narration', voice_fx: { preset: 'podcast' } }, { op: 'audio_set', clip: 'N-0.2', fields: { voice_fx: 'off' } });
  {
    assert.deepEqual(ov().tracks.narration.voice_fx, { preset: 'podcast', amount: 1 });
    await editor.voiceReady(id);
    const live = editor.audioLive(id), nar = live.tracks.find((t) => t.id === 'narration').clips, one = nar.find((c) => c.id === 'N-0.1'), s = live.sources[one.src];
    assert.equal(one.dry_src, 'narration'); assert.equal(s.voice_fx.preset, 'podcast'); assert.equal(nar.find((c) => c.id === 'N-0.2').src, 'narration', 'a clip set to off stays dry');
    assert.equal(live.tracks.find((t) => t.id === 'music').clips[0].src, 'score', 'other tracks stay dry'); assert.equal(A('N-0.1').src, 'narration', 'the timeline shows the own file');
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=duration_ts,sample_rate', '-of', 'csv=p=0', s.path], { encoding: 'utf8' }).trim(); assert.equal(probe, `${S},${n}`, 'same length to the sample');
    assert.equal(editor.describe(id).audio.voice, null, 'nothing left to make');
    await wait(); assert.equal(written().src, one.src, 'the saved list (what the export renders) plays the processed copy'); assert.equal(J(listF).sources[one.src].path, s.path);
    assert.equal(A('N-0.1').src, 'narration', 'read back from the saved list: still the own file');
  }
  run({ op: 'undo' }); assert.equal(editor.audioLive(id).tracks[0].clips[0].src, 'narration', 'undo: the dry file again');
  await wait(); assert.equal(written().src, 'narration', 'and in the saved list'); assert.ok(!Object.keys(J(listF).sources).some((k) => k.startsWith('fx:')));
  assert.equal(editor.describe(id).tracks.find((t) => t.id === 'a:narration').voice_fx, null);
  fs.writeFileSync(listF, list0);
});
assert.deepEqual(fs.readFileSync(path.join(anim,'plan.json')),savedPlan,'commands leave the saved timeline unchanged');
await test('the first Save with only a marker creates a clean project without a timing warning', () => {
  const empty = editor.createEdit({ name: 'First save' });
  editor.run(empty, [{ op: 'marker_add', start_s: 1, text: '' }]);
  assert.equal(editor.describe(empty).dirty, true);
  editor.saveEdit(empty);
  const saved = editor.describe(empty);
  assert.equal(saved.dirty, false);
  assert.equal(saved.notesWarning, null);
  assert.equal(saved.notes.length, 1);
});
editor.saveEdit(id);
assert.equal(editor.get(id).dirty,false);
const draftDir = path.join(store.DATA, 'recovery', id), savedF = path.join(anim, 'plan.json');
const nudge = (v) => editor.run(id, [{ op: 'set', clip: 'C1', fields: { opacity: v } }]), opacity = () => J(savedF).cuts.find((c) => c.id === 'C1').opacity;
if (process.platform === 'win32') {
  await test('Save while a file of the draft is being read: it waits for the read and finishes', async () => {
    nudge(0.5); const fd = fs.openSync(path.join(draftDir, 'parts', 'animation', 'plan.json'), 'r'); setTimeout(() => fs.closeSync(fd), 250);
    const r = await editor.saveEditWhenFree(id, null, {}, { tries: 40, wait: 50 });
    assert.equal(r.id, id); assert.equal(opacity(), 0.5); assert.equal(editor.get(id).dirty, false); assert.ok(!fs.existsSync(draftDir)); assert.ok(fs.existsSync(draftDir + '.previous'));
  });
  await test('Save while the draft stays busy: the work is in the files, the older draft copy stays, and the next Save works', async () => {
    nudge(0.6); const fd = fs.openSync(path.join(draftDir, 'parts', 'animation', 'plan.json'), 'r');
    try { await assert.rejects(editor.saveEditWhenFree(id, null, {}, { tries: 2, wait: 20 }), (e) => e.status === 503 && /saved in the project files/.test(e.message)); } finally { fs.closeSync(fd); }
    assert.equal(opacity(), 0.6); assert.ok(fs.existsSync(draftDir + '.previous'));
    editor.saveEdit(id); assert.equal(editor.get(id).dirty, false);
  });
  await test('an edit made while a busy Save waits is kept as unsaved', async () => {
    nudge(0.7); const fd = fs.openSync(path.join(draftDir, 'parts', 'animation', 'plan.json'), 'r');
    setTimeout(() => { fs.closeSync(fd); nudge(0.8); }, 30);
    await editor.saveEditWhenFree(id, null, {}, { tries: 20, wait: 80 });
    assert.equal(opacity(), 0.7); assert.equal(editor.get(id).dirty, true); editor.saveEdit(id); assert.equal(opacity(), 0.8);
  });
}
await test('a Save that stopped after writing the files does not block the next one; a real outside change still does', () => {
  nudge(0.9); const base = fs.readFileSync(path.join(draftDir, 'base.json'));
  const draftPlan = path.join(draftDir, 'parts', 'animation', 'plan.json'); fs.copyFileSync(draftPlan, savedF); fs.utimesSync(savedF, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(fs.readFileSync(path.join(draftDir, 'base.json')), base); editor.saveEdit(id); assert.equal(editor.get(id).dirty, false); assert.equal(opacity(), 0.9);
  nudge(0.4); const outside = J(savedF); outside.cuts[0].opacity = 0.123; fs.writeFileSync(savedF, JSON.stringify(outside)); fs.utimesSync(savedF, new Date(), new Date(Date.now() + 9000));
  assert.throws(() => editor.saveEdit(id), (e) => e.status === 409 && /changed outside Launchpad/.test(e.message)); assert.equal(opacity(), 0.123, 'the outside change is untouched');
});
console.log(failed ? `\n${failed} of ${passed + failed} editor command tests FAILED` : `\nAll ${passed} editor command tests passed.`);
process.exit(failed ? 1 : 0);
