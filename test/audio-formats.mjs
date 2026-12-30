// Any sound file can go on a sound track (audio_add makes a WAV of what is not PCM WAV / FLAC at the list's rate), and a file the page cannot decode is played from the server's WAV of it.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-aud-')), FF = process.env.FFMPEG || 'ffmpeg';
process.env.LAUNCHPAD_DATA = path.join(tmp, 'data'); process.env.LAUNCHPAD_EDITOR_CACHE = path.join(tmp, 'cache'); process.env.LAUNCHPAD_TRASH_DIR = path.join(tmp, 'trash');
const store = await import('../lib/store.mjs'), editor = await import('../lib/editor.mjs');
const wsRoot = path.join(tmp, 'ws'), video = path.join(wsRoot, 'Chan', 'Videos', 'Aud'), anim = path.join(video, 'animation'), snd = path.join(video, 'sounds');
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
write(path.join(wsRoot, 'Chan', 'channel.json'), '{"name":"Chan"}'); write(path.join(anim, 'player.config.js'), "window.CANVAS_PLAYER = { title: 'Aud', fps: 30, plan: 'plan.json' };");
write(path.join(anim, 'plan.json'), { title: 'Aud', fps: 30, narration: { file: '', duration_s: 20 }, scenes: [], cuts: [{ id: 'C1', start_s: 0, end_s: 20, mode: 'footage', src: 'footage/a.mp4', in_s: 0, speed: 1 }] });
write(path.join(anim, 'audio-timeline.json'), { schema: 'canvas-player/audio-timeline@1', generated_at: 'x', sample_rate: 48000, duration_s: 20, sources: {}, tracks: [{ id: 'game', label: 'Game', gain_db: 0, envelopes: [], clips: [] }] });
fs.mkdirSync(snd, { recursive: true });
const make = (name, ...args) => { const f = path.join(snd, name); execFileSync(FF, ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', ...args, f]); return f; };
let ok = 0; const pass = (m) => { ok++; console.log('  ok  ' + m); };
try {
  store.saveSettings({ workspaceRoots: [wsRoot.replace(/\\/g, '/')] }); const id = editor.openVideo(video);
  const files = [make('plain.wav', '-ar', '48000'), make('plain.flac', '-ar', '48000'), make('low rate.wav', '-ar', '44100'), make('eight bit.wav', '-ar', '48000', '-c:a', 'pcm_u8'), make('adpcm.wav', '-ar', '48000', '-c:a', 'adpcm_ms'),
    make('song.mp3', '-ar', '44100'), make('voice.m4a', '-c:a', 'aac'), make('chat.opus', '-c:a', 'libopus', '-ar', '48000'), make('mac.aiff'), make('clip.mp4', '-f', 'lavfi', '-i', 'color=s=64x36:d=2', '-c:v', 'mpeg4', '-c:a', 'aac'), make('odd.ac3')];
  const before = files.map((f) => fs.readFileSync(f)); let at = 0;
  for (const f of files) {
    const r = editor.run(id, [{ op: 'audio_add', src: f, track: 'game', start_s: at, out_s: 1.5 }]).results[0]; at += 1.6; assert.ok(r.clip, path.basename(f));
    const src = editor.audioLive(id).sources[r.src], info = editor.audioFileInfo(path.resolve(anim, src.path)); assert.equal(info.rate, 48000); assert.ok(Math.abs(info.frames / 48000 - 2) < 0.1, path.basename(f) + ' keeps its length');
    const native = /^plain\./.test(path.basename(f)); assert.equal(path.resolve(src.path) === path.resolve(f), native, native ? 'used as it is' : 'a WAV of it');
  }
  files.forEach((f, i) => assert.ok(fs.readFileSync(f).equals(before[i]), 'the original is untouched')); pass(files.length + ' kinds of sound file go on a track');
  write(path.join(snd, 'notes.mp3'), 'not a sound'); assert.throws(() => editor.run(id, [{ op: 'audio_add', src: path.join(snd, 'notes.mp3'), track: 'game', start_s: 0 }]), /not a sound file/); pass('a file that is no sound is refused with a reason');

  const server = http.createServer((q, r) => {   // the real player route, and a page around the live mix whose browser refuses this one file
    if (q.url === '/t/animation/index.html') { r.setHeader('content-type', 'text/html'); return r.end('<!doctype html><script src="/livemix.js"></script>'); }
    if (q.url === '/livemix.js') { r.setHeader('content-type', 'text/javascript'); return r.end(fs.readFileSync(path.join(ROOT, 'canvas-player', 'player', 'livemix.js'))); }
    if (q.url === '/t/animation/one.json' || q.url === '/t/animation/gone.json') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ schema: 'canvas-player/audio-timeline@1', generated_at: 'x', sample_rate: 48000, duration_s: 4, sources: { a: { url: q.url.includes('gone') ? '../sounds/gone.flac' : '../sounds/plain.flac', frames: 96000, channels: 1 } }, tracks: [{ id: 'game', label: 'Game', gain_db: 0, envelopes: [], clips: [{ id: 'g', src: 'a', start_s: 0, in_s: 0, out_s: 2, gain_db: 0 }] }] })); }
    const m = /^\/t\/([^?]*)/.exec(q.url); return m ? editor.servePlayer(q, r, id, decodeURIComponent(m[1])) : (r.writeHead(404), r.end());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const wav = Buffer.from(await (await fetch(base + '/t/sounds/plain.flac?pcm=1')).arrayBuffer()); assert.equal(wav.toString('latin1', 0, 4), 'RIFF');
    assert.equal(Buffer.from(await (await fetch(base + '/t/sounds/plain.flac')).arrayBuffer()).toString('latin1', 0, 4), 'fLaC'); pass('the server gives a WAV of a file when the page asks for one');
    const app = path.join(ROOT, 'launcher', 'mac', 'LaunchpadWindow');
    if (process.platform !== 'darwin' || !fs.existsSync(app)) console.log('  --  playback skipped: needs the Mac app window (WebKit)');
    else {
      const browser = await createRequire(import.meta.url)('../canvas-player/tools/webkit-driver.cjs').launch({ executablePath: app });
      try {
        const page = await browser.newPage(); await page.goto(base + '/t/animation/index.html'); await page.waitForFunction('document.readyState === "complete"');
        const out = await page.evaluate(async () => {
          const P = BaseAudioContext.prototype, real = P.decodeAudioData; P.decodeAudioData = function (b) { return new DataView(b).getUint32(0) === 0x664c6143 ? Promise.reject(new Error('Decoding failed')) : real.call(this, b); };
          window.__lpSoundError = (w) => { window.told = w; };
          const M = await RFX_LIVEMIX.open('one.json'), b = await M.renderOffline(0.5, 1.5), d = b.getChannelData(0); let s = 0; for (const x of d) s += x * x;
          const heardOk = !window.told, G = await RFX_LIVEMIX.open('gone.json'); try { await G.renderOffline(0, 1); } catch (e) { /* told below */ } await new Promise((r) => setTimeout(r, 100));
          return { rms: Math.sqrt(s / d.length), heardOk, told: window.told || '' };
        });
        assert.ok(out.rms > 0.03, 'the refused file is heard: ' + out.rms); assert.ok(out.heardOk); pass('a file the browser refuses is heard all the same');
        assert.match(out.told, /gone\.flac/); pass('a sound that cannot be played is named to the user');
      } finally { await browser.close(); }
    }
  } finally { server.close(); }
  console.log(`\nAll ${ok} audio format tests passed.`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
process.exit(0);
