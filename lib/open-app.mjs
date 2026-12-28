// When the optional Windows host is installed, group editing and export processes in its window.
//   - `node server.mjs` or `node app.mjs` started by hand or by an agent opens Launchpad.exe instead (onlyAsApp).
//   - export_video opens it first when it is closed (ensureApp).
// Tests and the restart check have a port or a data folder of their own: they are left alone.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'Launchpad.exe');
const URL_ = 'http://127.0.0.1:4477/api/ping';
const theApp = () => process.platform === 'win32' && !process.env.LAUNCHPAD_PORT && !process.env.LAUNCHPAD_DATA && fs.existsSync(EXE);
const running = () => fetch(URL_, { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).then((j) => j.app === 'launchpad').catch(() => false);

/** Opens Launchpad.exe if Launchpad is not running and waits until it answers. False: it did not. */
export async function ensureApp({ ms = 30000 } = {}) {
  if (!theApp() || await running()) return true;
  // through Explorer, as a double-click: the app then belongs to Windows, not to the agent that asked, and outlives it
  const p = spawn('explorer.exe', [path.resolve(EXE)], { detached: true, stdio: 'ignore' });
  p.on('error', () => {}); p.unref();
  for (const end = Date.now() + ms; Date.now() < end;) { await new Promise((r) => setTimeout(r, 300)); if (await running()) return true; }
  return false;
}

/** First thing in server.mjs and app.mjs: without Launchpad.exe around it, this process opens the app and ends. */
export async function onlyAsApp() {
  if (!theApp() || process.env.LAUNCHPAD_HOST || process.env.LAUNCHPAD_RESTARTING) return;
  if (!['server.mjs', 'app.mjs'].includes(path.basename(process.argv[1] || '').toLowerCase())) return;
  const was = await running(), ok = was || await ensureApp();
  console.log(was ? 'Launchpad is already running.' : ok ? 'Opened Launchpad.exe: Launchpad always runs as the app, never as a server alone.' : `Launchpad.exe did not answer. Open it by hand: ${path.resolve(EXE)}`);
  process.exit(ok ? 0 : 1);
}
