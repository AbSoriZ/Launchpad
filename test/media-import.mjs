// Exercise only a new, disposable standalone profile. No app server or network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const root = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-import-'));
process.env.LAUNCHPAD_DATA = path.join(root, 'profile');
process.env.LAUNCHPAD_IMPORT_MAX_BYTES = '1048576';
process.env.LAUNCHPAD_BUILTIN_AI = 'off';
const edit = { kind: 'own', root: path.join(root, 'edit') };
const dir = path.join(edit.root, 'footage');
fs.mkdirSync(dir, { recursive: true });
const sentinel = path.join(dir, 'keep.txt');
fs.writeFileSync(sentinel, 'existing file');
const clean = () => assert.deepEqual(fs.readdirSync(dir), ['keep.txt']);
const request = (chunks, size) => Object.assign(Readable.from(chunks), {
  headers: size == null ? {} : { 'content-length': String(size) },
});
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const ffprobe = process.env.FFPROBE || 'ffprobe';
const statfs = fs.statfsSync;
try {
  const { importMedia } = await import('../lib/standalone.mjs');
  const fail = async (req, status, signal) => {
    await assert.rejects(importMedia(edit, req, 'clip.mp4', signal), { status });
    clean();
  };
  await fail(request([], 1048577), 413);
  await fail(request([Buffer.alloc(1048576), Buffer.alloc(1)]), 413);
  await fail(request([], 0), 400);
  await fail(request([Buffer.alloc(10)], 20), 400);
  await fail(request([Buffer.alloc(30)], 20), 400);
  fs.statfsSync = () => ({ bavail: 512, bsize: 1024 ** 2 });
  await fail(request([Buffer.alloc(1)], 1), 507);
  fs.statfsSync = statfs;
  const controller = new AbortController();
  async function* canceled() {
    yield Buffer.alloc(128);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
  }
  await assert.rejects(importMedia(edit, request(canceled()), 'clip.mp4', controller.signal));
  clean();
  if ([ffmpeg,ffprobe].every(program => {
    try { execFileSync(program, ['-version'], { windowsHide: true, stdio: 'ignore' }); return true; }
    catch { return false; }
  })) {
    await fail(request([Buffer.from('not a movie')]), 400);
    const fixture = path.join(root, 'test.mp4');
    execFileSync(ffmpeg, ['-v','error','-nostdin','-f','lavfi','-i','color=c=black:s=64x64:r=10',
      '-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','0.5','-c:v','mpeg4','-c:a','aac',fixture], { windowsHide: true });
    const input = fs.readFileSync(fixture);
    process.env.FFMPEG = path.join(root, 'missing-ffmpeg');
    await fail(request([input], input.length), 400);
    process.env.FFMPEG = ffmpeg;
    const clip = await importMedia(edit, request([input], input.length), 'Clip #1.mp4');
    assert.equal(clip.audio, true);
    assert.equal(clip.shows, 'Clip #1.mp4');
    assert.equal(clip.duration_s, 0.5);
    const file = path.join(edit.root, clip.src);
    assert.deepEqual(fs.readFileSync(file), input);
    assert(fs.statSync(file + '.flac').size > 0);
    assert.equal(fs.readdirSync(dir).length, 3);
    console.log('Real FFmpeg import and extraction cleanup passed.');
    const editor = await import('../lib/editor.mjs');
    const id = editor.createEdit({name:'Import clipboard'});
    const imported = await importMedia(editor.get(id), request([input], input.length), 'Sample.mp4');
    const run = command => editor.run(id,[command]).results?.[0];
    const source = run({op:'add',start_s:0,...imported}).clip;
    const sound = editor.describe(id).audio.clips.find(c=>c.link?.cut===source);
    assert.ok(sound);
    const sources = Object.keys(editor.audioLive(id).sources);
    const copy = editor.copyTimeline(id,{ids:[source],aids:[sound.id]});
    const duplicate = run({op:'paste',token:copy.token,start_s:1.01,track:'v2'});
    const verifySound = () => {
      const audio = editor.audioLive(id);
      const all = audio.tracks.flatMap(t=>t.clips);
      assert.equal(all.length,2);
      const added = all.find(c=>c.id===duplicate.aids[0]);
      assert.equal(added.link.cut,duplicate.ids[0]);
      assert.ok(fs.existsSync(audio.sources[added.src].path));
      assert.equal(added.start_s,1);
      assert.equal(audio.sources[added.src].url,imported.src + '.flac');
      assert.equal(editor.describe(id).clips.find(c=>c.id===duplicate.ids[0]).track,'v2');
    };
    verifySound();
    run({op:'undo'});
    assert.equal(editor.describe(id).audio.clips.length,1);
    assert.deepEqual(Object.keys(editor.audioLive(id).sources),sources);
    run({op:'redo'});
    verifySound();
    editor.saveEdit(id);
    verifySound();
    const cut = run({op:'cut',ids:[source],aids:[sound.id]});
    assert.equal(editor.describe(id).audio.clips.length,1);
    assert.equal(editor.describe(id).clips.length,1);
    const moved = run({op:'paste',token:cut.token,start_s:3});
    const audio = editor.audioLive(id);
    const relocated = audio.tracks.flatMap(t=>t.clips).find(c=>c.id===moved.aids[0]);
    assert.equal(relocated.link.cut,moved.ids[0]);
    assert.equal(relocated.start_s,3);
    assert.ok(fs.existsSync(audio.sources[relocated.src].path));
    run({op:'undo'}); run({op:'undo'});
    verifySound();
    run({op:'cut',ids:[source],aids:[]});
    const fresh = await import('../lib/editor.mjs?cut-reopen');
    const remaining = fresh.audioLive(id);
    assert.equal(remaining.tracks.flatMap(t=>t.clips).length,2,'A picture-only cut must leave its audio in place');
    for (const t of remaining.tracks) for (const c of t.clips)
      assert.ok(fs.existsSync(remaining.sources[c.src].path));
    run({op:'undo'});
    verifySound();
    console.log('Imported video and linked sound survived paste, undo, redo and save.');
  } else console.log('SKIP actual video import requires FFmpeg and ffprobe.');
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'existing file');
  console.log('Import limits, partial uploads, disk reserve and cancellation passed.');
} finally {
  fs.statfsSync = statfs;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
