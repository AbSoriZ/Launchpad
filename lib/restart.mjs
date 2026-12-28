// Restarting Launchpad safely, so an agent that changed the app's code can load it without the creator (creator,
// 2026-12-14: "figure out a way to restart launchpad when needed").
//   1. The new code is started first on a spare port with an empty data folder (preflight). If it does not answer,
//      nothing restarts and the running app keeps going.
//   2. An agent's restart asks every open window first: while he is typing, dragging, playing a video, has a dialog
//      or an unsaved script block open, nothing restarts (the answer says when to try again) and the window offers
//      "Restart now / Later". Otherwise each window saves what is waiting and says yes.
//   3. The process writes everything, lets go of the port and starts the new one (same window). If the new one does
//      not answer within RESTART_WAIT_MS, it is stopped and this process takes the port back: the previous version
//      keeps running and says so.
// server.mjs owns the HTTP side (createRestarter); the MCP tool restart_app (agentRestart) talks to it over HTTP, so
// it works from the stdio bridge and inside the app alike.
import {localFetch} from './access.mjs';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import * as store from './store.mjs';
import { BASE_URL } from './actions.mjs';

export const RESTART_API = 1;
const RESTART_WAIT_MS = 25000, CHECK_WAIT_MS = 20000, ASK_WAIT_MS = 5000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const oneLine = (s, max = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// the part of a crash that says what went wrong (no stack frames)
const tail = (s, n = 600) => String(s || '').split(/\r?\n/).filter((l) => l.trim() && !/^\s+at |^Node\.js v/.test(l)).slice(-5).join('\n').slice(-n);
const getJson = (url, ms = 2000) => localFetch(url, { cache: 'no-store', signal: AbortSignal.timeout(ms) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const exited = (child, ms) => new Promise((resolve) => { if (child.exitCode != null || child.signalCode) return resolve(true); const t = setTimeout(() => resolve(false), ms); child.once('exit', () => { clearTimeout(t); resolve(true); }); });
const run = (args) => new Promise((resolve) => {
  const c = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); let err = '';
  c.stderr.on('data', (d) => { err += d; }); c.on('error', (e) => resolve({ code: 1, err: e.message })); c.on('exit', (code) => resolve({ code, err }));
});
/** Waits until `port` is served by `child` (its process id in /api/app/about): true, or why not. */
async function answered(child, port, ms) {
  let exit = child.exitCode ?? null; child.once('exit', (code) => { exit = code ?? 'killed'; });
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (exit != null) return `stopped at once (exit code ${exit})`;
    const a = await fetch('http://127.0.0.1:'+port+'/api/ping',{signal:AbortSignal.timeout(1500)}).then(r=>r.json()).catch(()=>null);
    if (child.pid && a?.pid === child.pid) return true;   // spawnUnder: the pid comes a moment later
    await sleep(250);
  }
  return `did not answer within ${Math.round(ms / 1000)} s`;
}

/** Starts the code on disk on a spare port with an empty data folder and waits for it to answer. Never touches the running app. */
export async function preflight({ root = store.ROOT, ms = CHECK_WAIT_MS } = {}) {
  const t0 = Date.now();
  for (const f of ['app.mjs', 'mcp-stdio.mjs']) {
    const r = await run(['--check', path.join(root, f)]);
    if (r.code) return { ok: false, error: `${f} does not parse: ${tail(r.err, 300)}` };
  }
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-restart-'));
  const env = { ...process.env, LAUNCHPAD_PORT: String(port), LAUNCHPAD_DATA: dir };
  for (const k of ['LAUNCHPAD_RESTARTING', 'LAUNCHPAD_ADOPT_WINDOW', 'LAUNCHPAD_RESTART_NOTE']) delete env[k];
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('error', (e) => { out += e.message; });
  const ok = await answered(child, port, ms);
  try { child.kill(); } catch { /* gone */ }
  await exited(child, 3000);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a file still held by the child process */ }
  return ok === true ? { ok: true, ms: Date.now() - t0 } : { ok: false, error: `the new code ${ok}${out.trim() ? `: ${tail(out)}` : ''}` };
}

/**
 * server.mjs: the restart routes. `stop` writes everything and lets go of the port, `resume` takes it back,
 * `respawn(env)` starts the new process (returns it), `broadcast` talks to the open windows, `pages` counts them.
 */
export function createRestarter({ port, stop, resume, respawn, broadcast, pages, log = () => {} }) {
  let note = null;
  try { note = JSON.parse(process.env.LAUNCHPAD_RESTART_NOTE || 'null'); } catch { /* none */ }
  delete process.env.LAUNCHPAD_RESTART_NOTE;
  let failed = null, busy = false;
  const replies = new Map();   // token -> Map(page -> reply)

  /** Every open window answers whether he is in the middle of something; a quiet one saves first. Null: go ahead. */
  async function askPages(reason, by) {
    const expected = pages();
    if (!expected) return null;   // no window open: nothing to save or to interrupt
    const token = crypto.randomUUID(), got = new Map();
    replies.set(token, got);
    broadcast('app-restart-check', { token, reason, by });
    for (const end = Date.now() + ASK_WAIT_MS; got.size < expected && Date.now() < end;) await sleep(100);
    replies.delete(token);
    const no = [...got.values()].find((r) => r.busy);
    if (no) return { why: oneLine(no.busy, 120), retryIn: Math.max(2, Math.min(600, Math.round(Number(no.retryIn) || 10))), later: !!no.later };
    if (got.size < expected) return { why: 'an app window did not answer (it may be loading)', retryIn: 10 };
    return null;
  }

  async function go({ reason, by }) {
    broadcast('app-restarting', { reason, by, pid: process.pid });
    await sleep(800);   // the windows save what they still hold and cover the page
    log(`restarting${reason ? `: ${reason}` : ''}`);
    stop();
    const child = respawn({ LAUNCHPAD_RESTART_NOTE: JSON.stringify({ reason, by, at: Date.now(), from: process.pid }) });
    const ok = await answered(child, port, RESTART_WAIT_MS);
    if (ok === true) process.exit(0);
    try { child.kill(); } catch { /* gone */ }
    await exited(child, 4000);
    failed = { at: Date.now(), reason, error: `The new code started on a test port, but for real it ${ok}. Details: ${path.join(store.DATA, 'restart.log')}` };   // no full stop: the page and the tool add their own
    log(`restart failed, the previous version keeps running: ${ok}`);
    resume();
    busy = false;
  }

  return {
    /** For /api/app/about: what the last restart brought, or why the last one failed. */
    info: () => ({ api: RESTART_API, last: note, failed }),
    ack(b) { const got = replies.get(String(b?.token || '')); if (got) got.set(String(b.page || got.size), { busy: b.busy || null, retryIn: b.retryIn, later: b.later }); },
    /**
     * POST /api/app/restart. from "menu": the user requested a restart after saving. from "agent": the windows are
     * asked first; while he is busy nothing happens (wait_seconds: keep asking that long).
     */
    async request(b = {}) {
      if (busy) return [409, { ok: false, error: 'A restart is already under way.' }];
      busy = true;
      let going = false;
      try {
        const reason = oneLine(b.reason), by = oneLine(b.by, 80), agent = b.from === 'agent';
        const check = await preflight();
        if (!check.ok) return [409, { ok: false, error: `Nothing restarted: ${check.error}. Launchpad keeps running the code it has.` }];
        if (agent) {
          const until = Date.now() + Math.max(0, Math.min(120, Number(b.wait_seconds) || 0)) * 1000;
          for (;;) {
            const no = await askPages(reason, by);
            if (!no) break;
            if (no.later || Date.now() + no.retryIn * 1000 > until) return [409, { ok: false, busy: no.why, retry_in: no.retryIn, later: no.later || undefined }];
            await sleep(Math.min(no.retryIn * 1000, until - Date.now()));
          }
        }
        going = true;
        setTimeout(() => go({ reason, by }), 400);   // the answer goes out first
        return [200, { ok: true, pid: process.pid, checked_ms: check.ms }];
      } finally { if (!going) busy = false; }
    },
  };
}

// ---------- the MCP tool ----------
const ageOf = (ms) => { const s = Math.round((Date.now() - ms) / 1000); return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`; };
/** Old builds (no restart api): did he change anything in the last few seconds? Project files and open scripts. */
function recentChange(quietMs) {
  let newest = 0;
  const stat = (f) => { try { newest = Math.max(newest, fs.statSync(f).mtimeMs); } catch { /* none */ } };
  for (const f of ['settings.json', 'channels.json']) stat(path.join(store.DATA, f));
  for (const p of store.listProjects()) { stat(path.join(store.DATA, 'projects', p.id, 'project.json')); if (p.script?.sourcePath) stat(p.script.sourcePath); }
  return Date.now() - newest < quietMs ? newest : 0;
}

/** restart_app: everything above, from an agent; waits for the outcome when it runs outside the app (stdio bridge). */
export async function agentRestart(a = {}, { client = 'An agent', inProcess = false, base = BASE_URL } = {}) {
  const reason = oneLine(a.reason);
  if (!reason) return { ok: false, text: 'Give a one-line reason: what changed, for the creator\'s "Launchpad updated" note.' };
  const before = await getJson(base + '/api/app/about');
  if (!before) return { ok: false, text: 'Launchpad is not running, so there is nothing to restart: it loads the code on disk when it is next opened.' };
  let legacy = false;
  if (!before.restart?.api) {
    // A build from before restart_app: it restarts at once, without checks, so they are done here.
    legacy = true;
    const check = await preflight();
    if (!check.ok) return { ok: false, text: `Nothing restarted: ${check.error}. Launchpad keeps running the code it has. Fix it and call restart_app again.` };
    const at = recentChange(20000);
    if (at) return { ok: false, text: `Not restarted: the creator changed something ${ageOf(at)} ago (this build cannot tell more). Try again in about 30 s.` };
  }
  let res, out;
  const asked = Date.now();
  try {
    res = await localFetch(base + '/api/app/restart', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: 'agent', reason, by: client, wait_seconds: a.wait_seconds }), signal: AbortSignal.timeout((Math.min(120, Number(a.wait_seconds) || 0) + 60) * 1000) });
    out = await res.json().catch(() => ({}));
  } catch (err) { return { ok: false, text: `Launchpad did not answer the restart (${err.message}). Call app_status to see whether it is running.` }; }
  if (!res.ok || !out.ok) {
    if (out.busy) return { ok: false, text: out.later ? `Not restarted: the creator chose "Later". The new code loads when he restarts (app menu → Restart Launchpad); do not ask again for ${Math.round(out.retry_in / 60)} min.` : `Not restarted: the creator is busy (${out.busy}). He was offered "Restart now / Later". Try again in about ${out.retry_in} s.` };
    return { ok: false, text: out.error || `Launchpad answered ${res.status}.` };
  }
  const checked = out.checked_ms ? ` The new code started cleanly on a test port first (${(out.checked_ms / 1000).toFixed(1)} s).` : '';
  if (inProcess) return { ok: true, text: `Restarting now.${checked} Call app_status in about 10 s: it shows the build running and the last restart.` };
  for (const end = Date.now() + RESTART_WAIT_MS + 15000; Date.now() < end;) {
    await sleep(500);
    const now = await getJson(base + '/api/app/about');
    if (!now) continue;
    if (now.pid !== before.pid) return { ok: true, text: `Launchpad restarted with the new code (build of ${new Date(now.code.at).toLocaleString()}, ${now.code.file}).${checked} ${legacy ? 'This was the first restart from a build without restart_app: his window still shows the old page until it is reloaded once (app menu → Reload page). From now on restart_app reloads it by itself.' : `His window came back on the same page with "Launchpad updated: ${reason}".`}` };
    if ((now.restart?.failed?.at || 0) >= asked) return { ok: false, text: `${now.restart.failed.error}. Launchpad went back to the previous version and is running; he was told.` };
  }
  return { ok: false, text: `Launchpad did not come back within ${Math.round((RESTART_WAIT_MS + 15000) / 1000)} s. Tell the creator to start it again with Launchpad.exe; details in ${path.join(store.DATA, 'restart.log')} and app-window.log.` };
}
