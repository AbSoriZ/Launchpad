// A clip's color settings on the canvas path (exports): footage.js draws them with canvas filters, or without them where the browser has none (WebKit). Drawn by the real
// WebKit page of the Mac app and compared with the math of treatments.js (the same steps and clamps the native export uses).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), app = path.join(ROOT, 'launcher', 'mac', 'LaunchpadWindow');
if (process.platform !== 'darwin' || !fs.existsSync(app)) { console.log('  --  skipped: needs the Mac app window (WebKit)'); process.exit(0); }
const PAGE = `<!doctype html><meta charset="utf-8"><script>
  window.RFX = { W: 256, H: 64 }; window.CP_FRAMES = { get: () => window.PIC };
  window.CP = { cfg: {}, engine: 'canvas', fps: 30, cuts: [], overlays: [], types: {}, hooks: {}, preview: { hide: {} }, onPlaying() {}, redraw() {}, onSeek() {}, cutType(n, d) { this.types[n] = d; }, typeOf() { return this.types.footage; } };
</script><script src="/treatments.js"></script><script src="/footage.js"></script>`;
const server = http.createServer((q, r) => {
  const js = /^\/(treatments|footage)\.js$/.exec(q.url); r.setHeader('content-type', js ? 'text/javascript' : 'text/html');
  r.end(js ? fs.readFileSync(path.join(ROOT, 'canvas-player', 'player', js[1] + '.js')) : PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await createRequire(import.meta.url)('../canvas-player/tools/webkit-driver.cjs').launch({ executablePath: app });
try {
  const page = await browser.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port + '/'); await page.waitForFunction('window.CP && CP.types.footage');
  const colors = [null, { bright: 1.4 }, { bright: 2.3, contrast: 1.05 }, { bright: 1.35, contrast: 1.3 }, { bright: 0.6 }, { contrast: 0.7 }, { bright: 3, contrast: 3 }, { sat: 0.3 }, { bright: 1.2, hue: 40, sepia: 0.5 }, { gray: 1, invert: 1 }];
  const out = await page.evaluate((list) => {
    const mk = () => { const c = document.createElement('canvas'); c.width = 256; c.height = 64; return c; };
    const pic = window.PIC = mk(), p = pic.getContext('2d'), im = p.createImageData(256, 64);
    for (let y = 0, i = 0; y < 64; y++) for (let x = 0; x < 256; x++, i += 4) { im.data[i] = x; im.data[i + 1] = 255 - x; im.data[i + 2] = (x * 7 + y * 4) & 255; im.data[i + 3] = 255; }
    p.putImageData(im, 0, 0);
    const T = CP_TREATMENTS(RFX), cl = (v) => Math.max(0, Math.min(255, v)), X = { u: 0, tl: 0 };
    return list.map((color, n) => {
      const c = mk().getContext('2d'), F = { src: 'x', fit: 'fill', color }; const cut = Object.assign({ id: 'c' + n, start_s: 0, end_s: 1, in_s: 0 }, F);
      CP.types.footage.draw(c, 0, cut, X); c.fillStyle = '#123456'; c.fillRect(0, 0, 1, 1);
      const got = c.getImageData(0, 0, 256, 64).data, k = T.colorOf(F); let worst = 0;
      for (let i = 4; i < got.length; i += 4) {
        let v = [im.data[i], im.data[i + 1], im.data[i + 2]];
        if (k) {
          v = v.map((a) => cl(cl(a * k.bright) * k.contrast + 127.5 * (1 - k.contrast)));
          for (const m of T.colorMatrices(k)) v = [0, 3, 6].map((q) => cl(m[q] * v[0] + m[q + 1] * v[1] + m[q + 2] * v[2]));
          if (k.invert) v = v.map((a) => cl(255 * k.invert + a * (1 - 2 * k.invert)));
        }
        for (let q = 0; q < 3; q++) worst = Math.max(worst, Math.abs(v[q] - got[i + q]));
      }
      return { color, worst, after: [...got.slice(0, 3)] };
    });
  }, colors);
  assert.deepEqual(errors, []);
  for (const r of out) { assert.ok(r.worst <= 6, JSON.stringify(r)); assert.deepEqual(r.after, [0x12, 0x34, 0x56], 'what is drawn after the clip keeps its own color'); }
  console.log('  ok  color settings on a canvas match their math in WebKit (largest difference ' + Math.max(...out.map((r) => r.worst)).toFixed(1) + ' of 255)');
} finally { await browser.close(); server.close(); }
