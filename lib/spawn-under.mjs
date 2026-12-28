// Windows: starts Node as a child of another running process (launcher\respawn.exe, source launcher\Respawn.cs).
// A restarted app.mjs would otherwise be the child of the one it replaces, which ends, and Task Manager could no
// longer tell that it (and every export it runs) belongs to Launchpad.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'launcher', 'respawn.exe');

/** Like a spawned child (pid, exitCode, kill, 'exit'); pid is set a moment later. `plain()` starts it the usual way when the helper cannot. */
export function spawnUnder(parent, args, { env, log, plain }) {
  if (!fs.existsSync(HELPER)) return plain();
  const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: null, signalCode: null });
  let real = null, ended = false, out = '';
  const end = (code) => { child.exitCode = code ?? 1; child.emit('exit', child.exitCode); };
  const usual = () => {
    if (ended || real || child.pid) return;
    real = plain(); child.pid = real.pid; real.once('exit', end); real.on('error', () => end(1));
  };
  child.kill = () => { ended = true; if (real) return real.kill(); if (child.pid) return process.kill(child.pid); return helper.kill(); };
  // not detached: the helper only reports back to this process and ends with it
  const helper = spawn(HELPER, [String(parent), log, process.execPath, ...args], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  helper.stdout.on('data', (d) => { out += d; const m = /^pid (\d+)\r?\n/.exec(out); if (m) child.pid ||= +m[1]; });
  helper.on('error', usual);
  helper.on('close', (code) => { if (child.pid && !real) end(code); else usual(); });
  return child;
}
