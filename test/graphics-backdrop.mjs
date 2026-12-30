// A graphic that copies the picture under it into its own canvas (a card's live photo) must get that picture in the live player, also when it never declared a backdrop.
// Drawn by the real WebKit page of the Mac app: before the guard in stage.js the copy came out empty.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), app = path.join(ROOT, 'launcher', 'mac', 'LaunchpadWindow');
if (process.platform !== 'darwin' || !fs.existsSync(app)) { console.log('  --  skipped: needs the Mac app window (WebKit)'); process.exit(0); }
const PAGE = `<!doctype html><meta charset="utf-8"><div id="stage"><canvas id="cv" width="64" height="36"></canvas></div><script>
  window.RFX = { W: 64, H: 36 };
  const L = { drawShown(c, cv) { c.fillStyle = '#c80000'; c.fillRect(0, 0, 64, 36); }, preroll() {}, covers: () => true, commit() {}, alive() {} };
  window.CP = { engine: 'video', cuts: [{ id: 'c' }], types: {}, hooks: { afterFootage: [], graphics: [] }, preview: { hide: {} }, footage: { layers: L }, frameNo: 0,
    cutAt() { return this.cuts[0]; }, typeOf: () => ({ place: () => true }), overlaysAt: () => [], layersAt: () => [], _x: () => ({}), _run(c, n, f) { f(); } };
</script><script src="/stage.js"></script>`;
const server = http.createServer((q, r) => { const js = q.url === '/stage.js'; r.setHeader('content-type', js ? 'text/javascript' : 'text/html'); r.end(js ? fs.readFileSync(path.join(ROOT, 'canvas-player', 'player', 'stage.js')) : PAGE); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await createRequire(import.meta.url)('../canvas-player/tools/webkit-driver.cjs').launch({ executablePath: app });
try {
  const page = await browser.newPage(); await page.goto('http://127.0.0.1:' + server.address().port + '/'); await page.waitForFunction('window.CP && CP.stage');
  const out = await page.evaluate(() => {
    const own = document.createElement('canvas'); own.width = 64; own.height = 36; const o = own.getContext('2d');
    const card = (c) => { o.clearRect(0, 0, 64, 36); o.drawImage(c.canvas, 0, 0); c.fillStyle = '#fff'; c.fillRect(0, 0, 40, 36); c.drawImage(own, 4, 4, 32, 18); };
    CP.hooks.graphics = [card]; const draw = () => { CP.stage.paint(document.getElementById('cv').getContext('2d'), 0, () => {}); return [...CP.stage.gfx.getContext('2d').getImageData(20, 12, 1, 1).data]; };
    const got = [draw(), draw()]; CP.hooks.graphics = [(c) => { c.fillStyle = '#fff'; c.fillRect(0, 0, 4, 4); }]; draw(); draw(); return { got, plain: CP.stage.backdrop };
  });
  for (const p of out.got) assert.deepEqual(p, [200, 0, 0, 255], 'the photo on the card shows the picture under it');
  assert.equal(out.plain, false, 'a graphic that copies nothing stays on the transparent layer');
  console.log('  ok  a card that copies the picture under it gets the picture');
} finally { await browser.close(); server.close(); }
