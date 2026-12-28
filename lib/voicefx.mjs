// Voice effects for the editor's sound: a source file goes through one ffmpeg chain into a cached WAV of the same length, which the live mix and the export
// both play instead of the dry file. One file for both, so what he hears is what is exported; the player and the exporter need no effect code.
//   const r = voicefx.plan({ file, scale, dir }, { preset: 'podcast', amount: 1 });   // { file, ready }: where the processed file is or will be
//   await voicefx.make(r);
// By hand: node lib/voicefx.mjs <in.wav> <out.wav> <preset> [amount]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const VERSION = 1, RATE = 48000, WORK_LUFS = -20;   // the chain's thresholds are set for a voice at WORK_LUFS; the output gets the dry file's loudness back
/** low: warmth near 120 Hz, mud: the boxy 350 Hz cut, clear: presence near 3 kHz (dB at amount 1); ess: ratio above 5 kHz; comp: ratio of the levelling; drive: saturation dB */
export const PRESETS = {
  warm: { label: 'Warm', about: 'Light: a little fuller and more even', low: 2.5, mud: -1.5, clear: 1, ess: 2, comp: 2, drive: 0 },
  podcast: { label: 'Podcast', about: 'Close to the microphone: full, even, soft S sounds', low: 4.5, mud: -3, clear: 2, ess: 3.5, comp: 3, drive: 3 },
  radio: { label: 'Radio', about: 'Strong: deep and dense, like a radio host', low: 7, mud: -4.5, clear: 3, ess: 5, comp: 4.5, drive: 6 },
};
const n2 = (x) => String(Math.round(x * 100) / 100);

/** {preset, amount} checked and rounded; null for no effect. Throws on an unknown preset. */
export function clean(fx) {
  if (fx == null || fx === 'off' || fx.preset === 'off') return null;
  const o = typeof fx === 'string' ? { preset: fx } : fx;
  if (!Object.hasOwn(PRESETS, o.preset)) throw new Error(`Unknown voice effect "${o.preset}": use ${Object.keys(PRESETS).join(', ')} or off.`);
  const a = o.amount == null ? 1 : Number(o.amount); if (!Number.isFinite(a)) throw new Error('The voice effect amount must be a number (0.1 to 1.5).');
  return { preset: o.preset, amount: Math.round(Math.min(1.5, Math.max(0.1, a)) * 20) / 20 };
}

function chain(fx, gainIn) {
  const p = PRESETS[fx.preset], k = fx.amount, ratio = (r) => n2(1 + (r - 1) * k), out = [];
  out.push(`volume=${n2(gainIn)}dB`, 'highpass=f=70:p=2');
  out.push(`equalizer=f=350:t=q:w=0.9:g=${n2(p.mud * k)}`);
  // soft S sounds: only the band above 5 kHz is held down, and only when it is loud
  const split = `acrossover=split=5000:order=4th[lo][hi];[hi]acompressor=threshold=-34dB:ratio=${ratio(p.ess)}:attack=1:release=60:knee=4:detection=peak[hs];[lo][hs]amix=inputs=2:normalize=0`;
  const after = [`acompressor=threshold=-26dB:ratio=${ratio(p.comp)}:attack=12:release=160:knee=6:detection=rms`];
  after.push(`equalizer=f=120:t=q:w=0.8:g=${n2(p.low * k)}`, `equalizer=f=3000:t=q:w=0.8:g=${n2(p.clear * k)}`);
  if (p.drive) after.push(`volume=${n2(p.drive * k)}dB`, 'asoftclip=type=tanh:oversample=4', `volume=${n2(-p.drive * k)}dB`);
  return `${out.join(',')},${split},${after.join(',')}`;
}

const run = (args) => new Promise((ok, no) => {
  const c = spawn(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-nostats', '-y', ...args], { windowsHide: true }); let err = '';
  c.stderr.on('data', (b) => { err = (err + b).slice(-20000); }); c.on('error', no);
  c.on('close', (code) => (code === 0 ? ok(err) : no(new Error('ffmpeg: ' + err.trim().split('\n').slice(-3).join(' ')))));
});
const loudness = (log) => { const m = [...log.matchAll(/^\s+I:\s+(-?[\d.]+) LUFS/gm)].pop(), v = m ? +m[1] : NaN; return v > -69 ? v : null; };

/** Where the processed copy of a source lives: the name says the source (path, size, time), the effect and this file's version. */
export function plan(src, fx) {
  const st = fs.statSync(src.file), key = crypto.createHash('sha1').update(JSON.stringify([VERSION, path.resolve(src.file), st.size, st.mtimeMs, +src.scale || 1, fx, PRESETS[fx.preset]])).digest('hex').slice(0, 16);
  const file = path.join(src.dir, `${path.basename(src.file).replace(/\.[^.]+$/, '').slice(0, 60)}_${fx.preset}_${key}.wav`);
  return { src, fx, file, ready: fs.existsSync(file) };
}
const jobs = new Map();
/** Makes the file of a plan (once, however many ask). It keeps the source's length to the sample, its timing and its loudness. */
export function make(p) {
  if (fs.existsSync(p.file)) return Promise.resolve(p.file);
  if (jobs.has(p.file)) return jobs.get(p.file);
  const job = (async () => {
    fs.mkdirSync(path.dirname(p.file), { recursive: true });
    const base = `${p.file}.${process.pid}`, wet = base + '.wet.wav', part = base + '.part.wav', sc = +p.src.scale || 1;
    try {
      const dry = loudness(await run(['-i', p.src.file, '-af', `volume=${sc},ebur128`, '-f', 'null', '-'])), gainIn = 20 * Math.log10(sc) + (dry == null ? 0 : WORK_LUFS - dry);
      const wetL = loudness(await run(['-i', p.src.file, '-filter_complex', `[0:a]aresample=${RATE},${chain(p.fx, gainIn)},asplit[a][b];[b]ebur128,anullsink`, '-map', '[a]', '-c:a', 'pcm_f32le', wet]));
      const back = dry == null || wetL == null ? 0 : dry - wetL;
      await run(['-i', wet, '-af', `volume=${n2(back)}dB,alimiter=limit=0.89:attack=3:release=60:level=0:latency=1`, '-c:a', 'pcm_s24le', part]);
      fs.renameSync(part, p.file); return p.file;
    } finally { for (const f of [wet, part]) fs.rmSync(f, { force: true }); }
  })().finally(() => jobs.delete(p.file));
  jobs.set(p.file, job); return job;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , a, b, preset, amount] = process.argv; if (!b) { console.error('node lib/voicefx.mjs <in.wav> <out.wav> <preset> [amount]'); process.exit(1); }
  const p = { src: { file: a }, fx: clean({ preset: preset || 'podcast', amount }), file: path.resolve(b) }; fs.rmSync(p.file, { force: true });
  const t = Date.now(); await make(p); console.log(`${p.file} (${p.fx.preset} ${p.fx.amount}, ${((Date.now() - t) / 1000).toFixed(1)} s)`);
}
