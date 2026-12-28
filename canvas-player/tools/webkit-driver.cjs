// webkit-driver.cjs: lets export.cjs draw and encode with WebKit, the engine that is part of macOS, when no Chrome,
// Edge, Brave or Chromium is installed. It offers the few calls export.cjs makes on its browser driver (launch, newPage,
// goto, evaluate, exposeFunction, waitForFunction, the two protocol sessions) and passes them to LaunchpadWindow --render
// (launcher/mac/Window.swift): one JSON object per line, on its stdin and stdout.
//   LP_BROWSER_DRIVER=<this file>  CHROME=<path of LaunchpadWindow>
'use strict';
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

function launch({ executablePath }) {
  const child = spawn(executablePath, ['--render'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map(), exposed = new Map(), page = new EventEmitter();
  let next = 1, buffer = '', closed = null;
  const ready = new Promise((resolve, reject) => { page.once('ready', resolve); child.once('error', reject); child.once('exit', (c) => reject(new Error('the WebKit page ended (' + c + ')'))); });
  ready.catch(() => {});
  const write = (m) => { if (!closed) child.stdin.write(JSON.stringify(m) + '\n'); };
  const ask = (m) => new Promise((resolve, reject) => {
    if (closed) return reject(closed);
    const id = next++; waiting.set(id, { resolve, reject }); write(Object.assign({ id }, m));
  });
  child.stdin.on('error', () => {});
  child.on('exit', (code) => { closed = new Error('the WebKit page ended (' + code + ')'); for (const w of waiting.values()) w.reject(closed); waiting.clear(); });
  child.stdout.on('data', (d) => {
    buffer += d;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      let m; try { m = JSON.parse(buffer.slice(0, at)); } catch (e) { m = null; } buffer = buffer.slice(at + 1);
      if (!m) continue;
      if (m.event === 'ready') page.emit('ready');
      else if (m.event === 'call') {
        Promise.resolve().then(() => exposed.get(m.name)(...JSON.parse(m.args)))
          .then((v) => write({ op: 'reply', call: m.call, ok: true, value: v === undefined ? null : JSON.stringify(v) }),
                (e) => write({ op: 'reply', call: m.call, ok: false, error: String(e && e.message || e) }));
      } else if (m.event === 'pageerror') page.emit('pageerror', new Error(m.text));
      else if (m.event === 'console') page.emit('console', { type: () => 'error', text: () => m.text });
      else if (m.event === 'resource') {   // a file of the page that did not load; the status itself is not told to a WebKit page
        const [kind, ...rest] = m.text.split(' '), url = rest.join(' ');
        page.emit('response', { status: () => (/^\d+$/.test(url) ? +url : 404), url: () => (/^\d+$/.test(url) ? 'http://localhost/document' : url), request: () => ({ resourceType: () => kind }) });
      } else if (m.id && waiting.has(m.id)) {
        const w = waiting.get(m.id); waiting.delete(m.id);
        if (m.ok) w.resolve(m.value); else w.reject(new Error(m.error || 'failed'));
      }
    }
  });
  const run = async (body) => { const text = await ask({ op: 'eval', body }); return text == null ? undefined : JSON.parse(text); };
  const call = (fn, args) => run('const __r = await (' + String(fn) + ')(...' + JSON.stringify(args) + '); return __r === undefined ? null : JSON.stringify(__r);');

  Object.assign(page, {
    evaluate: (fn, ...args) => (typeof fn === 'function' ? call(fn, args) : run('const __r = await (' + fn + '); return __r === undefined ? null : JSON.stringify(__r);')),
    async exposeFunction(name, fn) {
      exposed.set(name, fn);
      const js = 'window[' + JSON.stringify(name) + '] = (...args) => webkit.messageHandlers.lp.postMessage({ name: ' + JSON.stringify(name) + ', args: JSON.stringify(args) }).then((r) => (r === undefined || r === null ? undefined : JSON.parse(r)));';
      await ask({ op: 'expose', name });   // pages opened from now on
      await run(js + ' return null;');     // and the one that is open
    },
    goto: (url) => ask({ op: 'goto', url }),
    async waitForFunction(expr, { timeout = 30000 } = {}) {
      for (const end = Date.now() + timeout; ;) {
        if (await run('return JSON.stringify(!!(' + expr + '));').catch(() => false)) return;
        if (Date.now() > end) throw new Error('Waiting failed: ' + timeout + ' ms exceeded (' + expr + ')');
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    // What export.cjs asks Chrome's own protocol. WebKit has no such channel: a page can only say that it has an
    // encoder, and on a Mac that encoder is VideoToolbox, the system's own.
    async createCDPSession() {
      const session = new EventEmitter();
      session.send = async (method) => {
        if (method !== 'Media.enable') return {};
        const name = await run("return JSON.stringify(typeof VideoEncoder === 'function' ? 'VideoToolbox (WebKit)' : '');");
        if (name) setImmediate(() => session.emit('Media.playerPropertiesChanged', { playerId: 'webkit', properties: [{ name: 'kVideoEncoderName', value: name }, { name: 'kIsPlatformVideoEncoder', value: 'true' }] }));
        return {};
      };
      session.detach = async () => {};
      return session;
    },
  });

  return ready.then(() => ({
    newPage: async () => page,
    target: () => ({ createCDPSession: async () => ({
      detach: async () => {},
      async send(method) {
        if (method !== 'SystemInfo.getInfo') return {};
        const info = await run(`const gl = document.createElement('canvas').getContext('webgl2'), ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
          return JSON.stringify({ renderer: gl ? String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'none',
            canvas: !!document.createElement('canvas').getContext('2d'), encode: typeof VideoEncoder === 'function' });`);
        return { gpu: { featureStatus: { '2d_canvas': info.canvas && info.renderer !== 'none' ? 'enabled' : 'unavailable', video_encode: info.encode ? 'enabled' : 'unavailable' }, auxAttributes: { glRenderer: info.renderer + ' (WebKit)' } } };
      } }) }),
    async close() { write({ op: 'close' }); await new Promise((r) => { if (closed) return r(); child.once('exit', r); setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } r(); }, 3000); }); },
  }));
}
module.exports = { launch };
