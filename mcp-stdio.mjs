#!/usr/bin/env node
// MCP over stdio: one JSON-RPC message per line on stdin, replies on stdout, logs on stderr.
// Works on the same data folder as the web app, so the open browser tab updates live.
//   claude mcp add launchpad -- node "<Launchpad installation>\mcp-stdio.mjs"
import {localFetch,canSample} from './lib/access.mjs';
import readline from 'node:readline';
import { handleMessage } from './lib/mcp.mjs';
import { announce, withdraw } from './lib/presence.mjs';
import { BASE_URL } from './lib/actions.mjs';

// While this bridge runs, the app shows the agent that started it as connected.
const session = {
  transport:process.argv.includes('--builtin-edit')?'builtin':'stdio',
  receipt:process.env.LAUNCHPAD_EDIT_JOB,
  onIntroduced: (s) => { announce({ name: s.client, version: s.version, sampling: s.sampling }); if (s.sampling && canSample(s)) samplingLoop(s); },
  onResponse: (msg) => samplingReply(msg),
};
delete process.env.LAUNCHPAD_EDIT_JOB;
// A client that declared "sampling": the app hands this bridge its Ask AI prompts (long poll), the bridge asks the
// client with sampling/createMessage over stdio and posts the client's reply back (lib/ai.mjs).
const asked = new Map();   // JSON-RPC id sent to the client -> the app's job id
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function samplingLoop(s) {
  const q = new URLSearchParams({ pid: String(process.pid), name: s.client || '', version: s.version || '' });
  while (canSample(session)) {
    let job = null;
    try {
      const res = await localFetch(`${BASE_URL}/api/ai/bridge?${q}`, { signal: AbortSignal.timeout(70000) });
      if (res.status === 200) job = await res.json(); else if (res.status !== 204) await pause(10000);
    } catch { await pause(10000); continue; }   // the app is not running: try again later
    if (!canSample(session)) return;
    if (job?.id) { asked.set(job.id, job.id); send({ jsonrpc: '2.0', id: job.id, method: 'sampling/createMessage', params: job.params }); }
  }
}
function samplingReply(msg) {
  if(!canSample(session))return;
  const job = asked.get(msg.id);
  if (!job) return;
  asked.delete(msg.id);
  localFetch(`${BASE_URL}/api/ai/bridge/${encodeURIComponent(job)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ result: msg.result, error: msg.error }) }).catch(() => {});
}
process.on('exit', withdraw);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));
const send = (reply) => { if (reply) process.stdout.write(JSON.stringify(reply) + '\n'); };
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let pending = 0, closed = false;
const maybeExit = () => { if (closed && pending === 0) process.exit(0); };

rl.on('line', async (line) => {
  line = line.replace(/^\uFEFF/, '');   // some shells put a byte-order mark before the first message
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  pending++;
  try { send(await handleMessage(msg, session)); }
  catch (err) { console.error('[launchpad-mcp]', err); }
  finally { pending--; maybeExit(); }
});
rl.on('close', () => { closed = true; maybeExit(); });
process.on('uncaughtException', (err) => console.error('[launchpad-mcp] uncaught:', err));
console.error('[launchpad-mcp] ready (stdio)');
