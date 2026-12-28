// The built-in AI: when no MCP client can answer, Launchpad itself starts one short run of an agent program the creator
// signed in to with a local account.
//   claude    Claude Code, signed in with a Claude plan (`claude auth login --claudeai`). The default.
//   opencode  OpenCode, using an OpenCode Go account: only opencode-go/... models, never another provider it knows.
// Launchpad never reads, stores or passes a key or a token: each program keeps its own sign-in, and a run starts with the
// sign-ins of whatever started Launchpad removed from its environment. A run gets the prompt Launchpad already writes and
// no tools; an edit note's run gets only Launchpad's own edit tools, over its MCP address. When a plan's limit is used
// up, or its sign-in is gone, runs stop, the app says so, and requests wait (no switch to anything that bills).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import * as store from './store.mjs';
import {beginEditJob} from './access.mjs';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';
export const PROVIDERS = {
  chatgpt: { label:'ChatGPT', plan:'your ChatGPT account', model:'Auto', models:['Auto'] },
  claude: { label: 'Claude', plan: 'your Claude plan', model: 'sonnet', models: ['sonnet', 'opus', 'fable', 'haiku'] },
  opencode: { label: 'OpenCode Go', plan: 'your OpenCode Go plan', model: 'opencode-go/gpt-6-luna', models: [] },
};
export const EDIT_TOOLS = ['edit_list', 'edit_inspect', 'edit_at', 'edit_command', 'edit_footage', 'edit_undo_mine', 'list_edit_notes', 'reply_edit_note', 'complete_edit_note'];
const TEXT_TIMEOUT_MS = 240e3, EDIT_TIMEOUT_MS = 900e3, CHECK_EVERY_MS = 10 * 60e3, LIMIT_RETRY_MS = 20 * 60e3;

/** What he chose in Settings: which program answers (claude | opencode | off) and the model of each. */
export function choice() {
  const s = store.getSettings().builtinAI || {}, forced = process.env.LAUNCHPAD_BUILTIN_AI;   // the tests force it off: they never start a real run
  const use = ['chatgpt', 'claude', 'opencode', 'off'].includes(forced) ? forced : ['chatgpt', 'claude', 'opencode', 'off'].includes(s.use) ? s.use : 'claude';
  const model = use === 'off' ? '' : String(s[use + 'Model'] || PROVIDERS[use].model);
  return { use, model: use === 'opencode' && !model.startsWith('opencode-go/') ? PROVIDERS.opencode.model : model };
}
export async function choose({ use, model } = {}) {
  const cur = store.getSettings().builtinAI || {}, next = { ...cur };
  if (use != null) { if (!['chatgpt', 'claude', 'opencode', 'off'].includes(use)) throw store.httpError(400, 'use is chatgpt, claude, opencode or off.'); next.use = use; }
  const id = next.use || 'claude';
  if (model != null && id !== 'off') {
    const m = String(model).trim().slice(0, 80);
    if (id === 'opencode' && m && !m.startsWith('opencode-go/')) throw store.httpError(400, 'OpenCode runs only opencode-go/... models (your Go plan).');
    if (m) next[id + 'Model'] = m; else delete next[id + 'Model'];
  }
  store.saveSettings({ builtinAI: next });
  problems.delete(id); checked.delete(id);
  return check(id).then(() => status());
}

// ---------- finding the programs ----------
const exe = (n) => (IS_WIN ? n + '.exe' : n);
const dirOf = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const exists = (f) => { try { return !!f && fs.statSync(f).isFile(); } catch { return false; } };
const onPath = (name) => (process.env.PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe(name))).find(exists) || null;
const vkey = (v) => v.split('.').map((x) => x.padStart(6, '0')).join('.');
/** The Claude desktop app keeps its own Claude Code: %LOCALAPPDATA%\Claude-Data\claude_*\claude-code\<version>\<build>\claude.exe. */
function desktopClaude() {
  const root = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Claude-Data'), found = [];
  for (const a of dirOf(root).filter((x) => /^claude_/.test(x))) {
    const cc = path.join(root, a, 'claude-code');
    for (const v of dirOf(cc).filter((x) => /^\d+\.\d+\.\d+$/.test(x))) for (const b of dirOf(path.join(cc, v))) { const f = path.join(cc, v, b, 'claude.exe'); if (exists(f)) found.push({ v, f }); }
  }
  return found.sort((x, y) => vkey(y.v).localeCompare(vkey(x.v)))[0]?.f || null;
}
let bundledCodex;
function codexProgram() {
  const cli = onPath('codex');
  if (cli || !IS_WIN) return cli;
  if (bundledCodex !== undefined && (!bundledCodex || exists(bundledCodex))) return bundledCodex;
  try {
    const root = execFileSync('powershell.exe',['-NoProfile','-Command','(Get-AppxPackage OpenAI.Codex).InstallLocation'],
      {encoding:'utf8',windowsHide:true,timeout:10000}).trim();
    const file = root && path.join(root,'app','resources','codex.exe');
    if (exists(file)) return bundledCodex = file;
  } catch {}
  return bundledCodex = null;
}

export function findProgram(id) {
  const own = (store.getSettings().builtinAI || {})[id + 'Path'];
  if (exists(own)) return own;
  if (id === 'chatgpt') return codexProgram();
  if (id === 'claude') return onPath('claude') || [path.join(os.homedir(), '.local', 'bin', exe('claude'))].find(exists) || (IS_WIN ? desktopClaude() : null);
  return onPath('opencode') || [IS_WIN && path.join(process.env.LOCALAPPDATA || '', 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe'),
    path.join(os.homedir(), '.opencode', 'bin', exe('opencode')), !IS_WIN && '/Applications/OpenCode.app/Contents/Resources/opencode-cli'].find(exists) || null;
}

// ---------- running one ----------
/** The environment a run gets: never a sign-in handed down from whatever started Launchpad (a Claude session passes its own). */
export function cleanEnv(env = process.env) {
  // Only pass OS, locale and provider configuration locations. Never forward
  // credentials, shell startup options, application secrets or unrelated tokens.
  const names = new Set([
    'PATH','PATHEXT','HOME','USER','LOGNAME','TMP','TEMP','TMPDIR','SHELL','TERM','LANG','TZ',
    'USERPROFILE','USERNAME','HOMEDRIVE','HOMEPATH','APPDATA','LOCALAPPDATA','PROGRAMDATA',
    'SYSTEMROOT','WINDIR','SYSTEMDRIVE','COMSPEC','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432',
    'PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','OS','DISPLAY','WAYLAND_DISPLAY','DBUS_SESSION_BUS_ADDRESS',
    'XDG_RUNTIME_DIR','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME',
    'CLAUDE_CONFIG_DIR','CODEX_HOME','NODE_EXTRA_CA_CERTS','SSL_CERT_FILE','SSL_CERT_DIR'
  ]);
  return Object.fromEntries(Object.entries(env).filter(([name])=>names.has(name.toUpperCase())||/^LC_(ALL|CTYPE|TIME|MESSAGES|NUMERIC)$/.test(name)));
}
// Built-in edit clients use a restricted stdio server. No credentials go in CLI arguments or config files.
const WORK = (sub = 'answer') => { const d = path.join(store.DATA, 'ai-runner', sub); fs.mkdirSync(d, { recursive: true }); return d; };
export const editServer = () => ({command:process.execPath,args:[fileURLToPath(new URL('../mcp-stdio.mjs',import.meta.url)),'--builtin-edit']});
function exec(file, args, { input = '', timeoutMs = 60e3, cwd = WORK(), edit = null } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    let child;
    const env=cleanEnv();
    const grant=edit?beginEditJob(edit):null;
    if(grant)Object.assign(env,{LAUNCHPAD_EDIT_JOB:grant.receipt,LAUNCHPAD_DATA:store.DATA,LAUNCHPAD_PORT:process.env.LAUNCHPAD_PORT||'4477'});
    const closeGrant=()=>{try{grant?.close();}catch{/* expires automatically */}};
    try { child = spawn(file, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { closeGrant(); resolve({ code: -1, out: '', err: e.message }); return; }
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); closeGrant(); resolve(r); } };
    const timer = setTimeout(() => { try { if (IS_WIN) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }); else child.kill('SIGKILL'); } catch { /* gone */ } finish({ code: -1, out, err: err + '\nNo answer in time.', timedOut: true }); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish({ code: -1, out, err: e.message }));
    child.on('close', (code) => finish({ code, out, err }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
const jsonLines = (s) => String(s).split(/\r?\n/).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

/** What went wrong, in the words the app shows: signin (sign in again), limit (the plan's limit is used up), other. */
export function classify(message, status) {
  const m = String(message || '');
  if (status === 401 || status === 403 || /not logged in|please run \/login|log ?in again|sign ?in|expired|invalid (x-)?api|authentication|unauthori[sz]ed|provider\.auth|oauth token/i.test(m)) return 'signin';
  if (status === 429 || /usage limit|limit reached|hit your (usage )?limit|rate.?limit|quota|too many requests|weekly limit|5.?hour limit|monthly limit|out of (credits|usage)|insufficient (balance|credit)/i.test(m)) return 'limit';
  return 'other';
}
/** When a limit message says it resets ("resets 5pm", "resets at 17:00", "|1797300000"), as a time; else in 20 minutes. */
export function resetTime(message, now = Date.now()) {
  const m = String(message || '');
  const epoch = m.match(/\|(\d{10})\b/); if (epoch) return Number(epoch[1]) * 1000;
  const t = m.match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (t) {
    let h = Number(t[1]) % 24; const min = Number(t[2] || 0);
    if (t[3]) h = (h % 12) + (/pm/i.test(t[3]) ? 12 : 0);
    const d = new Date(now); d.setHours(h, min, 0, 0); if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return now + LIMIT_RETRY_MS;
}

async function signedIn(file) {
  const r = await exec(file,['login','status'],{timeoutMs:30000});
  return r.code === 0 && /logged in using chatgpt/i.test(r.err + r.out);
}

async function runChatGPT(file, model, job) {
  if (!await signedIn(file)) return {kind:'signin', error:'Sign in to Codex with ChatGPT.'};
  const cwd = WORK(job.edit ? 'edit' : 'answer');
  const args = ['exec','--ephemeral','--ignore-user-config','--skip-git-repo-check','--sandbox','read-only',
    '--disable','shell_tool','--disable','apps','--disable','multi_agent','-c','forced_login_method="chatgpt"',
    '-c','web_search="disabled"','--json'];
  if (job.edit) args.push('-c','mcp_servers.launchpad.command='+JSON.stringify(editServer().command),'-c','mcp_servers.launchpad.args='+JSON.stringify(editServer().args),
    '-c','mcp_servers.launchpad.env_vars=["LAUNCHPAD_EDIT_JOB","LAUNCHPAD_DATA","LAUNCHPAD_PORT"]',
    '-c','mcp_servers.launchpad.enabled_tools='+JSON.stringify(EDIT_TOOLS),'-c','mcp_servers.launchpad.required=true');
  let image;
  try {
    if (job.image?.data) {
      image = path.join(cwd,'input-'+Date.now()+(job.image.mimeType==='image/png'?'.png':'.jpg'));
      fs.writeFileSync(image,Buffer.from(job.image.data,'base64'),{flag:'wx'});
      args.push('--image',image);
    }
    const r = await exec(file,[...args,'-'],{cwd,input:[job.system,job.prompt].filter(Boolean).join('\n\n'),
      edit:job.edit, timeoutMs:job.edit ? EDIT_TIMEOUT_MS : TEXT_TIMEOUT_MS});
    const events = jsonLines(r.out);
    const text = events.filter(e=>e.type==='item.completed' && e.item?.type==='agent_message').at(-1)?.item.text?.trim();
    if (!r.code && text) return {text, model};
    const kind = classify(r.err + events.map(e=>e.error?.message || e.message || '').join(' '));
    return {kind,error:kind==='limit'?'ChatGPT usage limit reached.':kind==='signin'?'Sign in to Codex with ChatGPT.':
      r.timedOut?'ChatGPT timed out.':'Codex did not return an answer. Check the connection and Codex installation.'};
  } finally { if (image) fs.rmSync(image,{force:true}); }
}

// Claude Code: the prompt (and a thumbnail) as one stream-json user message on stdin, its own settings, hooks and MCP
// servers left out, no built-in tools; the answer is the final "result" line.
async function runClaude(file, model, job) {
  const args = ['-p', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--permission-mode', 'dontAsk', '--system-prompt', job.system || 'Answer exactly in the format asked.'];
  if (job.edit) args.push('--mcp-config', JSON.stringify({ mcpServers: { launchpad: { type: 'stdio', ...editServer() } } }), '--allowedTools', EDIT_TOOLS.map((t) => `mcp__launchpad__${t}`).join(','), '--max-turns', '40');
  else args.push('--max-turns', '1');
  const content = [{ type: 'text', text: job.prompt }];
  if (job.image?.data) content.push({ type: 'image', source: { type: 'base64', media_type: job.image.mimeType || 'image/jpeg', data: job.image.data } });
  const r = await exec(file, args, { input: JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n', edit:job.edit, timeoutMs: job.edit ? EDIT_TIMEOUT_MS : TEXT_TIMEOUT_MS, cwd: WORK(job.edit ? 'edit' : 'answer') });
  const lines = jsonLines(r.out), res = lines.filter((x) => x.type === 'result').at(-1);
  const usedModel = Object.keys(res?.modelUsage || {})[0] || lines.find((x) => x.type === 'assistant')?.message?.model || model;
  if (res && !res.is_error && String(res.result || '').trim()) return { text: String(res.result).trim(), model: usedModel };
  const message = (res?.result || res?.errors?.join?.(' ') || r.err || '').toString().trim().slice(0, 400) || `Claude Code stopped (exit ${r.code}).`;
  return { error: message, kind: classify(message, res?.api_error_status) };
}

// OpenCode: its own project config in Launchpad's runner folder gives two agents, one with every tool denied and one with
// only Launchpad's edit tools; the prompt goes on stdin, a thumbnail as an attached file, the model is always opencode-go/...
function opencodeConfig(edit) {
  const deny = { '*': 'deny' };
  return edit ? {
    $schema: 'https://opencode.ai/config.json',
    mcp: { launchpad: { type: 'local', command: [editServer().command,...editServer().args], enabled: true } },
    agent: { 'launchpad-edit': { description: 'Launchpad: one timeline note, Launchpad edit tools only', mode: 'primary', permission: { ...deny, ...Object.fromEntries(EDIT_TOOLS.map((t) => [`launchpad_${t}`, 'allow'])) } } },
  } : {
    $schema: 'https://opencode.ai/config.json',
    agent: { 'launchpad-answer': { description: 'Launchpad: answers one request from its prompt, no tools', mode: 'primary', permission: deny } },
  };
}
async function runOpencode(file, model, job) {
  const dir = WORK(job.edit ? 'edit' : 'answer');
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify(opencodeConfig(!!job.edit), null, 2));
  const args = ['run', '--format', 'json', '--archived', '-m', model, '--agent', job.edit ? 'launchpad-edit' : 'launchpad-answer', '--title', `Launchpad ${job.kind || 'request'}`];
  let img = null;
  if (job.image?.data) { img = path.join(dir, `thumb-${process.pid}-${Date.now()}.${/png/.test(job.image.mimeType) ? 'png' : /webp/.test(job.image.mimeType) ? 'webp' : 'jpg'}`); fs.writeFileSync(img, Buffer.from(job.image.data, 'base64')); args.push('--file', img); }
  args.push(job.image?.data ? 'Answer the request below; the attached picture is the thumbnail it asks about.' : 'Answer the request below.');
  const r = await exec(file, args, { input: `${job.system ? job.system + '\n\n' : ''}${job.prompt}`, edit:job.edit, timeoutMs: job.edit ? EDIT_TIMEOUT_MS : TEXT_TIMEOUT_MS, cwd: dir });
  if (img) fs.rm(img, { force: true }, () => {});
  const ev = jsonLines(r.out);
  const error = ev.filter((x) => x.type === 'error').at(-1)?.error;
  const text = ev.filter((x) => x.type === 'text' && x.part?.text).map((x) => x.part.text).join('').trim();
  if (text && !error) return { text, model };
  const message = (error?.message || error?.data?.message || r.err || '').toString().trim().slice(0, 400) || `OpenCode stopped (exit ${r.code}).`;
  return { error: message, kind: classify(`${error?.type || ''} ${message}`, error?.status || error?.statusCode) };
}

// ---------- state: signed in, limit, busy ----------
const problems = new Map();   // id -> { kind: missing | signin | notplan | limit | other, message, until }
const checked = new Map();    // id -> time of the last sign-in check
let busy = null;              // { id, kind, since } while a run is going
let onChange = () => {};
export function host(notify) { onChange = notify || (() => {}); check().catch(() => {}); setInterval(() => check().catch(() => {}), CHECK_EVERY_MS).unref(); }

/** Signed in with the plan? Claude Code: `auth status` (a claude.ai sign-in; a Console sign-in bills per use). OpenCode: `auth list`. */
export async function check(id = choice().use, { again = false } = {}) {
  if (id === 'off') return;
  if (again) problems.delete(id);   // "Check again": a limit or an expired sign-in is tried once more by the next request
  const file = findProgram(id), before = JSON.stringify(problems.get(id) || null);
  checked.set(id, Date.now());
  if (!file) problems.set(id, { kind: 'missing', message: id === 'chatgpt' ? 'Install Codex and sign in with ChatGPT.' : id === 'claude' ? 'Claude Code was not found on this PC (it comes with the Claude desktop app).' : 'OpenCode was not found on this PC.' });
  else if (id === 'chatgpt') {
    if (!await signedIn(file)) problems.set(id,{kind:'signin',message:'Sign in to Codex with ChatGPT to continue.'});
    else if (problems.get(id)?.kind !== 'limit') problems.delete(id);
  } else if (id === 'claude') {
    const r = await exec(file, ['auth', 'status'], { timeoutMs: 30e3 });
    let st = null; try { st = JSON.parse(r.out); } catch { /* old version: plain text */ }
    const how = String(st?.authMethod || '');
    if (!st?.loggedIn) problems.set(id, { kind: 'signin', message: 'Claude Code is not signed in to your Claude plan yet.' });
    else if (/console|api/i.test(how)) problems.set(id, { kind: 'notplan', message: 'Claude Code is signed in for pay-per-use billing, not your Claude plan. Sign in again with your plan.' });
    else if (problems.get(id)?.kind !== 'limit') problems.delete(id);
  } else {
    const r = await exec(file, ['auth', 'list'], { timeoutMs: 30e3 });
    if (!/opencode go/i.test(r.out)) problems.set(id, { kind: 'signin', message: 'OpenCode is not signed in to OpenCode Go.' });
    else if (!['limit', 'signin'].includes(problems.get(id)?.kind)) problems.delete(id);
  }
  if (JSON.stringify(problems.get(id) || null) !== before) onChange();
}

/** For the app: what answers when nothing connected through MCP can, and why it cannot right now. */
export function status() {
  const { use, model } = choice();
  if (use === 'off') return { use, ready: false, label: 'Off', model: '', problem: null, busy: null };
  let p = problems.get(use) || null;
  if (p?.kind === 'limit' && p.until && Date.now() > p.until) { problems.delete(use); p = null; }
  return { use, label: PROVIDERS[use].label, plan: PROVIDERS[use].plan, model, program: findProgram(use), ready: !p, problem: p, busy, models: use === 'opencode' ? opencodeModels() : PROVIDERS[use].models };
}
export const ready = () => status().ready && !busy;

let goModels = null;
function opencodeModels() {
  if (goModels) return goModels;
  goModels = [PROVIDERS.opencode.model];
  const file = findProgram('opencode');
  if (file) exec(file, ['models'], { timeoutMs: 60e3 }).then((r) => { const l = r.out.split(/\r?\n/).map((x) => x.trim()).filter((x) => /^opencode-go\/\S+$/.test(x)); if (l.length) { goModels = l; onChange(); } });
  return goModels;
}

/**
 * One run: job = { kind, system, prompt, image?, edit? }. Resolves to { text, model, by } or { error, kind }. A limit or
 * sign-in problem is remembered (the app shows it and stops handing requests to the program until it clears).
 */
export async function run(job) {
  const { use, model } = choice();
  if (use === 'off') return { error: 'The built-in AI is off.', kind: 'off' };
  const file = findProgram(use);
  if (!file) { problems.set(use, { kind: 'missing', message: `${PROVIDERS[use].label} was not found on this PC.` }); onChange(); return { error: problems.get(use).message, kind: 'missing' }; }
  busy = { id: use, kind: job.kind || '', since: Date.now() }; onChange();
  let out;
  try { out = await (use === 'chatgpt' ? runChatGPT(file, model, job) : use === 'claude' ? runClaude(file, model, job) : runOpencode(file, model, job)); }
  catch (err) { out = { error: err.message, kind: 'other' }; }
  finally { busy = null; }
  if (out.error && (out.kind === 'limit' || out.kind === 'signin')) {
    problems.set(use, out.kind === 'limit'
      ? { kind: 'limit', message: `The limit of ${PROVIDERS[use].plan} is used up: ${out.error}`, until: resetTime(out.error) }
      : { kind: 'signin', message: `${PROVIDERS[use].label}: ${out.error}`, fromRun: true });
  } else if (!out.error && problems.get(use)?.kind === 'limit') problems.delete(use);
  onChange();
  return out.error ? out : { ...out, by: PROVIDERS[use].label };
}

// ---------- signing in (in the program's own window: Launchpad never sees the password or the token) ----------
export function signIn() {
  const { use } = choice();
  if (use === 'off') throw store.httpError(400, 'The built-in AI is off.');
  const file = findProgram(use);
  if (!file) throw store.httpError(404, `${PROVIDERS[use].label} was not found on this PC.`);
  const args = use === 'chatgpt' ? ['login'] : use === 'claude' ? ['auth', 'login', '--claudeai'] : ['auth', 'login'];
  if (IS_WIN) spawn('cmd', ['/c', 'start', `Sign in to ${PROVIDERS[use].label}`, file, ...args], { cwd: WORK(), env: cleanEnv(), detached: true, stdio: 'ignore', windowsHide: false }).unref();
  else if (process.platform === 'darwin') spawn('open', ['-a', 'Terminal', '--args', file, ...args], { env: cleanEnv(), detached: true, stdio: 'ignore' }).unref();
  else throw store.httpError(400, `Run this in a terminal: ${file} ${args.join(' ')}`);
  // OpenCode keeps a renewed key without telling: the next request tries it. Claude Code: look again every few seconds
  // while he signs in, so the app turns ready by itself
  if (use === 'opencode') { problems.delete(use); onChange(); }
  let n = 0; const t = setInterval(() => { check(use).catch(() => {}); if (++n > 60 || !problems.get(use)) clearInterval(t); }, 5e3); t.unref();
  return { started: true, program: use };
}
