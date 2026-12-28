// Run against the release artifact, outside the checkout's dependency tree.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const target = { darwin: 'mac', win32: 'windows', linux: 'linux' }[process.platform];
assert(target, 'Unsupported desktop platform');
const dist = path.resolve(process.argv[2] || 'dist');
const name = 'Launchpad-' + target + '.zip';
const zip = path.join(dist, name);
const digest = createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
const checksums = fs.readFileSync(path.join(dist, 'SHA256SUMS.txt'), 'utf8');
assert(checksums.split(/\r?\n/).includes(digest + '  ' + name), 'ZIP checksum mismatch');

async function start(root, temp) {
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  socket.close();
  await once(socket, 'close');

  // Exercise the actual packaged entry point through the desktop host protocol.
  // The one-time launch URL and session stay in this process.
  const child = spawn(process.execPath, ['app.mjs'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env, LAUNCHPAD_DATA: path.join(temp, 'profile'),
      LAUNCHPAD_PORT: String(port), LAUNCHPAD_HOST: String(process.pid),
      LAUNCHPAD_BUILTIN_AI: 'off', LAUNCHPAD_LOG: path.join(temp, 'app.log'),
    },
  });
  const timer = setTimeout(() => child.kill(), 30000);
  try {
    const origin = 'http://127.0.0.1:' + port;
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.startsWith('@window ')) continue;
      const { url } = JSON.parse(line.slice(8));
      assert(url.startsWith(origin + '/launch/'), 'Unexpected launch origin');
      const login = await fetch(url, { redirect: 'manual' });
      assert.equal(login.status, 303);
      const cookie = login.headers.get('set-cookie')?.split(';')[0];
      assert(cookie, 'Missing desktop session');
      const get = async route => {
        const response = await fetch(origin + route, {
          headers: { cookie }, redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        assert.equal(response.status, 200, route);
        return response;
      };
      assert.equal((await (await get('/api/ping')).json()).pid, child.pid);
      assert.equal((await (await get('/api/state')).json()).projects.length, 0);
      assert.match(await (await get('/')).text(), /\/js\/app\.js/);
      for (const route of ['/js/app.js', '/js/menubar.js', '/js/editor.js', '/css/app.css']) {
        assert((await (await get(route)).text()).length > 0, route);
      }
      return;
    }
    throw Error('Packaged Launchpad exited before the desktop window was ready');
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  }
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-release-'));
try {
  if (target === 'windows') {
    execFileSync('tar.exe', ['-xf', zip, '-C', temp], { windowsHide: true });
    fs.accessSync(path.join(temp, 'Launchpad', 'Launchpad.cmd'));
  } else {
    execFileSync('unzip', ['-q', zip, '-d', temp]);
  }
  let root = path.join(temp, 'Launchpad', 'app');
  if (target === 'mac') {
    const contents = path.join(temp, 'Launchpad.app', 'Contents');
    root = path.join(contents, 'Resources', 'app');
    execFileSync('/usr/bin/plutil', ['-lint', path.join(contents, 'Info.plist')]);
    const launcher = path.join(contents, 'MacOS', 'launchpad');
    fs.accessSync(launcher, fs.constants.X_OK);
    const setup = execFileSync(launcher, [], {
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, LAUNCHPAD_DRY: '1', LAUNCHPAD_NODE: process.execPath },
    });
    assert(setup.includes('node: ' + process.execPath + '\n'), 'Mac setup failed to find Node');
    assert(setup.includes('Resources/app/app.mjs'), 'Mac setup failed to locate the app');
  } else if (target === 'linux') {
    execFileSync('sh', ['-n', path.join(temp, 'Launchpad', 'Launchpad.sh')]);
  }
  await start(root, temp);
  console.log(name + ' verified, extracted and started successfully');
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
