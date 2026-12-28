// The local MCP bridge announces its client while the bridge process is alive.
import fs from 'node:fs';
import path from 'node:path';
import { DATA, readJson, writeJson } from './store.mjs';

const dir = path.join(DATA, 'mcp-clients');
const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const clean = (s, n = 80) => String(s || '').replace(/[\x00-\x1f]/g, ' ').trim().slice(0, n);

// ---------- stdio bridge side ----------
let mine = null;
/** Called by the stdio bridge once the agent has introduced itself. */
export function announce({ name, version, sampling }) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    mine = path.join(dir, `${process.pid}.json`);
    writeJson(mine, { pid: process.pid, name: clean(name) || 'An MCP agent', version: clean(version, 30), transport: 'stdio', sampling: !!sampling, since: Date.now() });
  } catch { /* presence is a courtesy; the tools work without it */ }
}
/** Called by the stdio bridge when the agent goes away. */
export function withdraw() { if (mine) { try { fs.rmSync(mine, { force: true }); } catch { /* already gone */ } mine = null; } }

// ---------- app side ----------
function stdioAgents() {
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of names) {
    const file = path.join(dir, f), c = readJson(file);
    if (c && Number(c.pid) === Number(f.slice(0, -5)) && isRunning(c.pid)) out.push({ id: 'stdio-' + c.pid, name: c.name, version: c.version || '', transport: 'stdio', sampling: !!c.sampling, since: c.since });
    else { try { fs.rmSync(file, { force: true }); } catch { /* next time */ } }   // its agent is gone
  }
  return out;
}

/** Every agent that can be reached through MCP at this moment (empty when none is). */
export function connectedAgents() { return stdioAgents().sort((a, b) => a.since - b.since); }
