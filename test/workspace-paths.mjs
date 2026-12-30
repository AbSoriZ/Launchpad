// A project made on another computer finds its media through the approved workspace folders. In-process, on scratch folders only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'lp-paths-')));
process.env.LAUNCHPAD_DATA = path.join(tmp, 'profile');
process.env.LAUNCHPAD_BUILTIN_AI = 'off';
fs.mkdirSync(process.env.LAUNCHPAD_DATA);
const store = await import('../lib/store.mjs');
const media = await import('../lib/media.mjs');
const editor = await import('../lib/editor.mjs');

const fwd = (p) => p.replace(/\\/g, '/');
const put = (f, s = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return fwd(f); };
const drive = path.join(tmp, 'drive'), work = path.join(drive, 'Work'), heavy = path.join(drive, 'WorkMedia');
const video = path.join(work, 'Shows', 'Demo', 'Videos', 'One'), app = path.join(video, 'animation');
const clip = put(path.join(heavy, 'Topics', 'Clips', 'a.mp4'));
const sound = put(path.join(heavy, 'Shows', 'Demo', 'Videos', 'One', 'audio-clips', 'hit.flac'));
const secret = put(path.join(tmp, 'elsewhere', 'Clips', 'private.mp4'));
const cut = (id, src, at) => ({ id, scene_id: 'S01', mode: 'footage', src, start_s: at, end_s: at + 2, in_s: 0 });
put(path.join(app, 'player.config.js'), 'window.CANVAS_PLAYER = ' + JSON.stringify({ title: 'One', width: 1920, height: 1080, fps: 30, plan: 'plan.json', narration: '', footage: { roots: ['Q:/WorkMedia/Topics/Clips'], catalog: null } }) + ';');
put(path.join(app, 'plan.json'), JSON.stringify({ title: 'One', fps: 30, narration: { file: '', duration_s: 6 }, scenes: [{ id: 'S01', start_s: 0, end_s: 6 }],
  cuts: [cut('C1', 'Q:/WorkMedia/Topics/Clips/a.mp4', 0), cut('C2', 'Q:/WorkMedia/Topics/Clips/gone.mp4', 2), cut('C3', 'Q:/Unknown/b.mp4', 4)] }));
put(path.join(app, 'edit-notes.json'), JSON.stringify({ notes: [{ id: 'n1', text: 'Check these clips.', start_s: 0, end_s: 6, status: 'open' }] }));
const use = (...roots) => store.saveSettings({ workspaceRoots: roots.map(fwd) });

try {
  const windows = 'Q:/WorkMedia/Topics/Clips/a.mp4';
  use(); assert.equal(media.inWorkspace(windows), null, 'no workspace folder: nothing is guessed');
  use(work); assert.equal(media.inWorkspace(windows), null, 'the media folder is not approved');
  for (const [name, roots] of [['the whole drive', [drive]], ['the media folder itself', [work, heavy]], ['a folder further in', [path.join(heavy, 'Topics')]]]) {
    use(...roots);
    for (const stored of [windows, windows.replaceAll('/', '\\'), '/Volumes/Other/WorkMedia/Topics/Clips/a.mp4', '/run/media/someone/Other/WorkMedia/Topics/Clips/a.mp4', '/mnt/q/WorkMedia/Topics/Clips/a.mp4'])
      assert.equal(media.place(stored), clip, name + ': ' + stored);
  }
  console.log('  ok  a path from another drive letter or mount is found through the workspace folders');

  for (const [name, roots] of [['one folder that holds both', [drive]], ['each folder added', [work, heavy]]]) {
    use(...roots);
    assert.equal(media.place(path.join(video, 'audio-clips', 'hit.flac')), sound, name);
    assert.equal(media.place('Q:/Work/Shows/Demo/Videos/One/audio-clips/hit.flac'), sound, name + ', by its path on the other computer');
    assert.equal(fwd(media.mediaPath(video)), fwd(path.dirname(path.dirname(sound))), name + ': the media folder of the project');
    assert.equal(media.place(path.join(app, 'plan.json')), fwd(path.join(app, 'plan.json')), 'a file that is here is never redirected');
  }
  // The same path in another folder that is a project of its own: never this one's media.
  const other = path.join(drive, 'Spanish', 'Shows', 'Demo', 'Videos', 'One');
  put(path.join(other, 'animation', 'plan.json'), '{}'); put(path.join(other, 'audio-clips', 'only-here.flac'));
  use(drive); assert.equal(media.place(path.join(video, 'audio-clips', 'only-here.flac')), fwd(path.join(video, 'audio-clips', 'only-here.flac')));
  console.log('  ok  a project finds its media in the paired folder, never in another project');

  use(drive);
  for (const bad of ['Q:/WorkMedia/../elsewhere/Clips/private.mp4', '//server/share/WorkMedia/Topics/Clips/a.mp4', 'https://example.com/a.mp4', 'Q:/'])
    assert.equal(media.inWorkspace(bad), null, bad);
  assert.notEqual(media.place('Q:/elsewhere/Clips/private.mp4'), secret);
  let linked = false; try { fs.symlinkSync(path.dirname(secret), path.join(heavy, 'link'), 'junction'); linked = true; } catch { /* links are not allowed here */ }
  if (linked) { assert.notEqual(media.inWorkspace('Q:/WorkMedia/link/private.mp4'), fwd(path.join(heavy, 'link', 'private.mp4')), 'a link does not lead out of the workspace'); fs.unlinkSync(path.join(heavy, 'link')); }
  console.log('  ok  nothing outside the workspace folders is reached');

  const edit = editor.openVideo(video);
  const page = editor.describe(edit);
  assert.equal(page.clips.filter((c) => c.kind === 'footage' || c.kind === 'cut').length, 3, 'an offline clip does not stop the project');
  const files = editor.openNotes(edit)[0].files;
  assert.ok(files.includes(clip) && files.includes(fwd(path.join(heavy, 'Topics', 'Clips', 'gone.mp4'))) && files.includes('Q:/Unknown/b.mp4'));
  assert.ok((await editor.viewState(edit, 'Q:/WorkMedia/Topics/Clips/a.mp4')), 'the found clip can be played');
  await assert.rejects(editor.viewState(edit, 'Q:/Unknown/b.mp4'), (e) => e.status === 403 && /b\.mp4.*Settings → Workspace/.test(e.message));
  await assert.rejects(editor.viewState(edit, secret), (e) => e.status === 403);
  for (const src of [windows, clip]) editor.run(edit, [{ op: 'replace', clip: 'C1', src }]);
  for (const src of ['Q:/Unknown/b.mp4', 'C:/Windows/notepad.mp4', secret]) for (const c of [{ op: 'replace', clip: 'C1', src }, { op: 'add', src, start_s: 6, duration_s: 1 }])
    assert.throws(() => editor.run(edit, [c]), /outside this video's footage/, c.op + ' ' + src);
  console.log('  ok  the project opens with its media; clips outside the workspace stay offline');

  // macOS writes a "._name" twin beside every file on an exFAT drive: it is newer, and no picture, sound or video.
  const ws = await import('../lib/workspace.mjs');
  const shelf = path.join(tmp, 'shelf'), two = path.join(shelf, 'Videos', 'Two');
  put(path.join(two, 'video.json'), '{"title":"Two"}');
  const kept = [['thumbnails', 'cover.png'], ['exports', 'final.mp4'], ['script', 'two_script_v001.md']].map(([d, n]) => {
    const file = put(path.join(two, d, n)); fs.utimesSync(file, 1, 1); put(path.join(two, d, '._' + n)); return file;
  });
  const logo = put(path.join(shelf, 'logo.png')); put(path.join(shelf, '._logo.png'));
  const [shown] = ws.scanWorkspace([fwd(shelf)]).channels, [seen] = shown.videos;
  assert.deepEqual([seen.thumbs.map((t) => t.path), seen.finalVideo, seen.scriptFile, shown.iconPath], [[kept[0]], kept[1], kept[2], logo]);
  console.log('  ok  the "._" files macOS leaves on other drives are never taken for covers, videos or scripts');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
