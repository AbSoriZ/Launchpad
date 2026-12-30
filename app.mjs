#!/usr/bin/env node
// Launchpad as its own app. One double-click (Launchpad.exe on Windows, the app bundle on a Mac) starts
// everything and shows the app in its own window. Launchpad.exe stays in the tray when the window is closed, and Exit
// there stops everything; a browser-drawn window stops everything when it is closed. No console window, no
// browser tab and no server to start by hand.
//   - The app's server runs inside this process, on this computer only (127.0.0.1).
//   - The window is drawn by a browser engine that is already installed (Windows: Edge, else Chrome; Mac: Chrome,
//     Edge, Brave or Chromium) in "app" mode: no tabs, no address bar. It gets its own profile folder, so the
//     browser you use every day is not touched.
//   - With a host (LAUNCHPAD_HOST: the process id of the program that started this one and draws the window itself,
//     Launchpad.exe on Windows with WebView2): no browser. When the app answers, this prints one line,
//     @window {"url": "..."}, the host opens that page, and the host is the window from then on (restart keeps it,
//     Quit closes it, the app ends when it is gone). Any system's host only has to keep that contract (launcher\Launcher.cs).
//   - If Launchpad is already running (another window, or server.mjs in a console), this only opens a window on it.
//   - Restart (the app menu, or an agent's restart_app) loads the code on disk: this process writes everything, lets
//     go of the port and starts a new one of itself (LAUNCHPAD_RESTARTING), which takes the port and keeps the same
//     window open (LAUNCHPAD_ADOPT_WINDOW: the window's process id, watched like a child; 'pages' or 'browser'
//     elsewhere, 'pages:<process id>' when this app started the browser that draws the page: Quit ends it). The page reloads itself once the new process answers; if it never does, this process takes the port
//     back and keeps going (lib/restart.mjs).
// Exit codes for the launcher: 0 closed normally, 2 the port is taken by another program, 3 no engine to draw the
// window (Windows), 4 an error (details in app-window.log).
// Switches, all optional: LAUNCHPAD_PORT, LAUNCHPAD_DATA, LAUNCHPAD_WINDOW_PROFILE, LAUNCHPAD_ENGINE (the browser
// program to draw the window with; a .mjs file is run with Node instead, which the offline test uses as a stand-in
// window), LAUNCHPAD_WATCH=pages (end when the page is gone, as on a Mac), LAUNCHPAD_LOG (where app-window.log goes).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { engineCandidates, openCommand } from './lib/engines.mjs';

import {launchURL} from './lib/access.mjs';
import { workerEnv } from './lib/credentials.mjs';
import { onlyAsApp } from './lib/open-app.mjs';
await onlyAsApp();   // Windows: run without Launchpad.exe, it opens Launchpad.exe and ends
const WIN = process.platform === 'win32';
const PORT = Number(process.env.LAUNCHPAD_PORT) || 4477;
const URL_ = `http://127.0.0.1:${PORT}/`;
const KEEP = (await import('./lib/store.mjs')).DATA;
const PROFILE = path.resolve(process.env.LAUNCHPAD_WINDOW_PROFILE || path.join(KEEP, 'app-window'));
const LOG = path.resolve(process.env.LAUNCHPAD_LOG || path.join(KEEP, 'app-window.log'));
const log = (...a) => { try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${a.join(' ')}\n`); } catch { /* nowhere to write */ } };
try { if (fs.statSync(LOG).size > 200e3) fs.rmSync(LOG); } catch { /* no log yet */ }
process.on('uncaughtException', (err) => { log('error:', err?.stack || err); process.exit(4); });

/** True when the program answering on the port is Launchpad. */
const isLaunchpad = () => new Promise((resolve) => {
  const req = http.get(URL_ + 'api/ping', { timeout: 1500 }, (res) => {
    let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { try { resolve(JSON.parse(s).app === 'launchpad'); } catch { resolve(false); } });
  });
  req.on('error', () => resolve(false)); req.on('timeout', () => { req.destroy(); resolve(false); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const findEngine = () => process.env.LAUNCHPAD_ENGINE || engineCandidates().find((file) => fs.existsSync(file)) || null;
const openInBrowser = () => {
  const [cmd, args] = openCommand(launchURL());
  const child = spawn(cmd, args, { env: workerEnv(), detached: true, stdio: 'ignore' });
  child.on('error', (err) => log('could not open the browser:', err.message)); child.unref();
};
const windowArgs = () => [`--app=${launchURL()}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--window-size=1560,960', '--autoplay-policy=no-user-gesture-required'];   // sound without a click first: a monitor in its own window is a new page that never had one
// windowsHide only for the test's stand-in: on a real browser it could start the window hidden.
const spawnWindow = (engine, opts) => (/\.mjs$/i.test(engine) ? spawn(process.execPath, [engine, ...windowArgs()], { ...opts, env:workerEnv(), windowsHide: true }) : spawn(engine, windowArgs(), { ...opts, env: workerEnv() }));
// Launchpad.exe and this process tell each other with small files (launcher\Launcher.cs): quit-<its pid>.txt from here,
// exit-<its pid>.txt from its tray menu.
const signalFile = (what, pid) => path.join(KEEP, 'app-window-wv2', `${what}-${pid}.txt`);
const signal = (what, pid) => { try { if (WIN) fs.writeFileSync(signalFile(what, pid), '1'); } catch { /* no Launchpad.exe window */ } };
/** Ends this process when its window is gone, or when Exit was chosen in the tray (a running export is cancelled first). */
function endWithWindow(pid) {
  let ending = false;
  process.on('exit', () => { try { fs.rmSync(signalFile('quit', pid), { force: true }); } catch { /* none */ } });
  setInterval(async () => {
    const asked = WIN && fs.existsSync(signalFile('exit', pid));
    if (ending || (!asked && alive(pid))) return;
    ending = true;
    log(asked ? 'exit chosen, stopping' : 'window closed, stopping');
    if (asked) await server.endExport();
    process.exit(0);
  }, 500);
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
/** Closes the window as if its close button was pressed (forced after a few seconds); its end then ends this process. */
function closeWindow(pid) {
  signal('quit', pid);   // Launchpad.exe: close for good, not to the tray
  const force = () => { try { process.kill(pid); } catch { /* gone */ } };
  if (WIN) spawn('taskkill', ['/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', force);
  else force();
  setTimeout(() => { if (alive(pid)) force(); }, 3000);
  setTimeout(() => process.exit(0), 6000);
}

const RESTARTING = !!process.env.LAUNCHPAD_RESTARTING;
const ADOPT = process.env.LAUNCHPAD_ADOPT_WINDOW || '';   // the window kept from the process this one replaced
delete process.env.LAUNCHPAD_ADOPT_WINDOW;
const keptPid = /^\d+$/.test(ADOPT) && alive(+ADOPT) ? +ADOPT : 0;
const pages = /^pages(?::(\d+))?$/.exec(ADOPT), pagesPid = pages?.[1] && alive(+pages[1]) ? +pages[1] : 0;   // the open page, and the browser process that draws it
const quitPages = (pid) => () => { if (pid) try { process.kill(pid); } catch { /* gone */ } process.exit(0); };
const restartWith = (adopt) => ({ LAUNCHPAD_ADOPT_WINDOW: adopt });   // what the new process needs to keep the window (server.mjs respawns)
const already = RESTARTING ? false : await isLaunchpad();
let server = null;
if (!already) {
  server = await import('./server.mjs');   // starts listening; ends this process with code 2 when another program holds the port
  server.setAppHooks({ log });
  // After a restart the menu has to work from the first request on (no await before this line).
  if (keptPid) server.setAppHooks({ window: 'window', restart: restartWith(String(keptPid)), quit: () => closeWindow(keptPid) });
  else if (pages || ADOPT === 'browser') server.setAppHooks({ window: pagesPid ? 'window' : 'browser', restart: restartWith(pages && !pagesPid ? 'pages' : ADOPT), quit: quitPages(pagesPid) });
  if (RESTARTING) await Promise.race([server.listening, sleep(20000)]);
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { await sleep(150); up = await isLaunchpad(); }
  if (!up) { log('the app did not answer on', URL_); process.exit(4); }
}
const HOST = /^\d+$/.test(process.env.LAUNCHPAD_HOST || '') ? +process.env.LAUNCHPAD_HOST : 0;
delete process.env.LAUNCHPAD_HOST;   // a restart's new process adopts the host by LAUNCHPAD_ADOPT_WINDOW, as any kept window
const engine = HOST ? null : findEngine();

if (HOST && !keptPid) {
  // ----- a host draws the window (Launchpad.exe): tell it the page; it is the window from now on -----
  process.stdout.write('@window ' + JSON.stringify({ url: launchURL() }) + '\n');
  log(already ? 'opened another window on the running app' : 'started', '(window: host', HOST + ')');
  if (already) setTimeout(() => process.exit(0), 300);
  else {
    server.setAppHooks({ window: 'window', restart: restartWith(String(HOST)), quit: () => closeWindow(HOST) });
    endWithWindow(HOST);
  }
} else if (!WIN || process.env.LAUNCHPAD_WATCH === 'pages') runWatchingPages();
else if (!engine) {
  // ----- Windows, no engine -----
  if (ADOPT !== 'browser') { log('no Edge or Chrome found for the window; opening the default browser instead'); openInBrowser(); }
  if (already) process.exit(3);
  server.setAppHooks({ window: 'browser', restart: restartWith('browser'), quit: () => process.exit(0) });
  // The server keeps running in this (hidden) process so the page works; without a window to watch it has to
  // be ended from Task Manager (or Quit in the app menu), which is why the launcher reports this case.
  process.exitCode = 3;
} else if (keptPid) {
  // ----- Windows, after a restart: the same window stays (its menu hooks are set above); this process ends when it is closed -----
  log(`restarted, keeping the window (process ${keptPid})`);
  endWithWindow(keptPid);
} else {
  // ----- Windows: the window is its own browser process, and that process ends when the window is closed -----
  fs.mkdirSync(PROFILE, { recursive: true });
  // detached: Node ends its other children on Windows when it exits, and a restart must keep the window open
  const win = spawnWindow(engine, { stdio: 'ignore', detached: true });
  log(already ? 'opened another window on the running app' : RESTARTING ? 'restarted with a new window' : 'started', `(window: ${path.basename(engine)})`);
  win.on('error', (err) => { log('window error:', err.message); process.exit(4); });
  // Closing the window ends the app. When the app was already running, this process only opened a window on it.
  win.on('exit', () => { log(already ? 'window handed over' : 'window closed, stopping'); process.exit(0); });
  server?.setAppHooks({ window: 'window', restart: restartWith(String(win.pid)), quit: () => closeWindow(win.pid) });
}

/**
 * Mac (and anything that is not Windows). A Mac keeps a browser running after its last window is closed, so the
 * window's process says nothing there. The open page does: it holds a connection to the app for as long as it is
 * on screen. The app ends a few seconds after the last page is gone (a reload reconnects within about two), and
 * then also quits the browser process it started. Without an app-mode browser the page opens in the default
 * browser, and closing that tab ends the app the same way.
 */
function runWatchingPages() {
  let win = null, kept = pagesPid;
  const fallBack = (why) => { log(why, '- opening the default browser instead'); openInBrowser(); };
  if (pages) log('restarted, keeping the open page');
  else if (engine) {
    fs.mkdirSync(PROFILE, { recursive: true });
    win = spawnWindow(engine, { stdio: 'ignore', detached: already });
    win.on('error', (err) => { win = null; fallBack(`window error: ${err.message}`); });
    if (already) win.unref();
    log(already ? 'opened another window on the running app' : 'started', `(window: ${path.basename(engine)})`);
  } else fallBack('no Chrome, Edge, Brave or Chromium found for the window');
  if (already) return void setTimeout(() => process.exit(0), 500);   // the running app keeps going; this one only opened a window
  if (win?.pid) kept = win.pid;
  server.setAppHooks({ window: kept ? 'window' : 'browser', restart: restartWith(kept ? 'pages:' + kept : 'pages'), quit: quitPages(kept) });

  const GONE_MS = Number(process.env.LAUNCHPAD_GONE_MS) || 8000, NEVER_MS = 120000;
  let seen = false, emptySince = Date.now();
  setInterval(() => {
    if (server.pageClients() > 0) { seen = true; emptySince = 0; return; }
    emptySince ||= Date.now();
    if (Date.now() - emptySince < (seen ? GONE_MS : NEVER_MS)) return;
    // Finishing the render and restoring files can outlive the last open window.
    if (server.exportActive()) return;
    log(seen ? 'window closed, stopping' : 'no window ever connected, stopping');
    quitPages(kept)();
  }, 1000);
}
