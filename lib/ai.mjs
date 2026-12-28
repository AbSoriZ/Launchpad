// Near-instant "Ask AI" through MCP, never through an API key. When the user clicks Generate, Launchpad writes the prompt
// itself (shared/ask.mjs fastPrompt) and hands it to the first of:
//   1. a connected MCP client that declared "sampling": sampling/createMessage, its answer is used directly;
//   2. a responder: an agent session waiting in the wait_for_request tool, which gets the prompt when requested;
//   3. the built-in AI uses a locally authenticated Claude Code or OpenCode client.
//   4. nobody: the request stays open (list_requests still shows it) and the app says no AI can answer right now.
// Every answer is read like a pasted one (parseAnswer), checked for invalid entries and shown as suggestions,
// with the client and the model that answered. Runs in the app's process; the stdio bridge reaches it over HTTP.
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.mjs';
import * as act from './actions.mjs';
import { ASK, fastPrompt, parseAnswer, ratingOf, modelFamily, tagMode } from '../shared/ask.mjs';
import { analyzeTitle, analyzeDescription, analyzeChapters, activeThumbnail } from '../shared/analyze.mjs';
import { parseDuration } from '../shared/format.mjs';
import { durationOf } from '../shared/duration.mjs';
import { channelRate, durationEstimate } from './estimate.mjs';
import * as editAsk from './edit-ask.mjs';
import { onNote } from './editor.mjs';
import * as runner from './runner.mjs';

export const SAMPLING_TIMEOUT_MS = 120e3;
export const WAIT_DEFAULT_S = 240, WAIT_MAX_S = 290;
const BRIDGE_POLL_MS = 50e3, BRIDGE_GONE_MS = 12e3;
export const RESPONDER_LINE = 'Be my Launchpad responder: call wait_for_request, answer each prompt it returns by calling wait_for_request again with its request_id and your answer (for a video edit, first make the change with the Launchpad edit tools its prompt names), read nothing else, and keep going until I stop you.';

let changed = () => {};
let hosted = false;
/** The app's process runs the queue; `notify` tells open pages that who can answer has changed. */
export function host(notify) {
  hosted = true; if (notify) changed = notify;
  runner.host(() => { changed(); drain(); });   // signed in, limit over, run finished: what waited goes out
  // a request the built-in AI was answering when the app stopped is free again (no one is working on it now)
  for (const p of store.listProjects()) for (const r of p.requests || []) if (r.status === 'open' && r.via === 'builtin') markRequest(p.id, r.id, { via: null, by: null, takenAt: null });
  // a note the creator writes on a video's timeline goes to the AI the moment it is saved (lib/edit-ask.mjs)
  onNote((e) => { try { for (const rid of editAsk.noteEvent(e)) dispatchEdit(rid); } catch (err) { console.error('[launchpad ai] note', err.message); } });
  editAsk.onChange(() => changed());   // waiting / working / done shows in the editor's AI chip and on the note
  // edit requests made in the last 12 hours that were still open when the app stopped go back in line (older ones wait
  // for "Ask AI again" on their note, so an agent never acts on a stale note by surprise)
  for (const r of editAsk.openRequests()) {
    if (r.via) editAsk.release(r.id);
    if (Date.now() - Date.parse(r.createdAt) < 12 * 3600e3 && !queue.some((q) => q.requestId === r.id)) queue.push({ edit: r.edit, requestId: r.id });
  }
}
export const isHosted = () => hosted;

// ---------- who can answer ----------
const samplers = new Map();   // key -> { key, name, version, transport, jobs[], poll, seen, busy }
const responders = [];        // waiting wait_for_request calls: { client, model, resolve, timer, since }
const queue = [];             // { projectId, requestId } not handed to anyone yet
const jobs = new Map();       // sampling job id -> { resolve, timer }
const outstanding = new Map(); // request id -> { projectId, key }: handed to a responder, not answered yet
let jobSeq = 0;

const samplerAlive = (s) => !!s.poll || Date.now() - s.seen < BRIDGE_GONE_MS;
/** What the Generate button needs to know: who answers in seconds right now. */
export function status() {
  const settings = store.getSettings();
  return {
    samplers: [...samplers.values()].filter(samplerAlive).map((s) => ({ name: s.name, transport: s.transport, model: modelFamily(s.name, settings.aiModels || {}), busy: !!s.busy })),
    responders: responders.map((r) => ({ client: r.client, model: r.model || null, since: r.since })),
    queued: queue.length, responderLine: RESPONDER_LINE,
    edits: editAsk.summary(),   // the editor's notes handed to the AI: waiting, being worked on, done (lib/edit-ask.mjs)
    builtin: runner.status(),   // the program Launchpad starts itself when nothing above can answer: ready, or why not
  };
}

// stdio clients: the bridge process long-polls the app for work and posts the client's reply back
export function bridgePoll({ pid, name, version }, res) {
  const key = 'stdio-' + pid;
  let s = samplers.get(key);
  const isNew = !s;
  if (!s) { s = { key, name: String(name || 'An MCP agent').slice(0, 80), version: String(version || '').slice(0, 30), transport: 'stdio', jobs: [], seen: Date.now() }; samplers.set(key, s); }
  s.seen = Date.now();
  if (s.poll) { try { s.poll.end(); } catch { /* gone */ } }
  const give = (job) => { clearTimeout(s.pollTimer); s.poll = null; s.seen = Date.now(); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(job)); };
  if (s.jobs.length) return give(s.jobs.shift());
  s.poll = res; s.give = give;
  s.pollTimer = setTimeout(() => { if (s.poll === res) { s.poll = null; s.seen = Date.now(); res.writeHead(204); res.end(); } }, BRIDGE_POLL_MS);
  res.on('close', () => { if (s.poll === res) { s.poll = null; clearTimeout(s.pollTimer); } });
  if (isNew) { changed(); drain(); }
}
/** A client's reply to sampling/createMessage (posted by the stdio bridge). */
export function samplingAnswered(msg) {
  const id = String(msg?.id || '');
  if (!id.startsWith('lp-')) return false;
  const job = jobs.get(id);
  if (!job) return false;
  jobs.delete(id); clearTimeout(job.timer);
  job.resolve(msg.error ? { error: msg.error.message || 'The client refused.' } : { result: msg.result });
  return true;
}
function sample(s, params) {
  const id = `lp-${Date.now().toString(36)}-${++jobSeq}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { jobs.delete(id); resolve({ error: 'No answer in time.' }); }, SAMPLING_TIMEOUT_MS);
    jobs.set(id, { resolve, timer });
    const job = { id, params };
    if (s.poll) s.give(job); else s.jobs.push(job);
  });
}
const replyText = (result) => {
  const c = result?.content;
  const list = Array.isArray(c) ? c : c ? [c] : [];
  return list.filter((x) => x?.type === 'text').map((x) => x.text).join('\n').trim();
};

// ---------- the prompt for a request ----------
function promptFor(p, request) {
  const channel = p.channelId ? store.getChannel(p.channelId) : null;
  if (p.durationSec == null && !p.durationEst) { try { p.durationEst = durationEstimate(p); } catch { /* no script */ } }
  let ownTitles = [];
  try { ownTitles = act.localChannelVideos(p.channelId, { excludeDir: p.source?.videoDir }).map((v) => v.title).filter(Boolean); } catch { ownTitles = []; }
  return fastPrompt(p, channel, request.kind, request.prompt, { ownTitles, wpm: channelRate(p.source?.videoDir).wpm, tagMode: request.kind === 'tags' ? tagMode(request.prompt) : null });
}
/** The chosen thumbnail as an image an AI can look at (the small copy when there is one), or null. */
function thumbImage(p) {
  const t = activeThumbnail(p);
  if (!t) return null;
  const dir = store.projectDir(p.id), small = path.join(dir, `preview_${t.id}.jpg`), full = path.join(dir, t.file);
  const file = fs.existsSync(small) ? small : fs.existsSync(full) && fs.statSync(full).size < 1.5e6 ? full : null;
  if (!file) return null;
  return { type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: /\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : 'image/jpeg', label: t.label };
}
const markRequest = (projectId, requestId, fields) => {
  try { store.mutateProject(projectId, (p) => { const r = p.requests.find((x) => x.id === requestId); if (r && r.status === 'open') Object.assign(r, fields); }); } catch { /* project deleted */ }
};

// ---------- reading an answer ----------
const breaksLimit = (res) => res.checks.find((c) => c.level === 'bad' && c.basis === 'limit');
/**
 * Saves an answer to a request: parsed like a pasted one, invalid options left out, then
 * suggestions (or a critique) carrying who answered and with which model. Returns a short line for the responder.
 */
export function acceptAnswer(projectId, requestId, answer, { source = 'AI', model = '' } = {}) {
  const p = store.getProject(projectId);
  const r = p.requests.find((x) => x.id === requestId);
  if (!r) throw store.httpError(404, `No request "${requestId}" in this project.`);
  if (r.status !== 'open') return `Request ${requestId} was already ${r.status}. No changes saved.`;
  const a = ASK[r.kind], text = String(answer || '').trim();
  if (!text) throw store.httpError(400, 'answer is empty.');
  if (!a) { act.completeRequest(projectId, requestId, text.slice(0, 1000)); return 'Saved as the request\'s note.'; }
  if (a.feedback) {
    const t = activeThumbnail(p);
    act.addFeedback(projectId, { target: a.target, label: a.target === 'thumbnail' ? t?.label || '' : '', rating: ratingOf(text), text, source, requestId, model });
    return 'Critique saved.';
  }
  let saved = 0; const dropped = [];
  for (const group of parseAnswer(r.kind, text)) {
    const items = group.items.filter((item) => {
      const value = item && typeof item === 'object' && 'value' in item ? item.value : item;
      const bad = group.kind === 'title' ? breaksLimit(analyzeTitle(String(value)))
        : group.kind === 'description' ? breaksLimit(analyzeDescription(String(value)))
          : group.kind === 'chapters' ? breaksLimit(analyzeChapters((value || []).map((c) => ({ t: parseDuration(c.time), title: c.title })), durationOf(p))) : null;
      if (bad) dropped.push(bad.label);
      return !bad && !(Array.isArray(value) && !value.length) && value !== '';
    });
    if (!items.length) continue;
    try { saved += act.addSuggestions(projectId, { kind: group.kind, items, source, requestId, model }).added.length; }
    catch (err) { dropped.push(err.message); }
  }
  if (!saved) act.completeRequest(projectId, requestId, dropped.length ? `Could not use this answer. ${dropped[0]}` : 'The answer had nothing Launchpad could use.', 'declined');
  const details = [...new Set(dropped)].slice(0, 2).join(' ');
  return `Saved ${saved} option${saved === 1 ? '' : 's'}.${details ? ` Omitted invalid suggestions. ${details}` : ''}`;
}

// ---------- handing a request out ----------
/** Called when the user clicks Generate: send the request to a sampling client or a waiting responder, else queue it. */
export function dispatch(projectId, requestId) {
  if (!hosted) return;
  if (!queue.some((q) => q.requestId === requestId)) queue.push({ projectId, requestId });
  drain();
}
/** A note on a video's timeline became an edit request (lib/edit-ask.mjs): straight to a waiting responder, else in line. */
export function dispatchEdit(requestId) {
  if (!hosted) return;
  const r = editAsk.get(requestId);
  if (r && r.status === 'open' && !r.via && !outstanding.has(requestId) && !queue.some((q) => q.requestId === requestId)) queue.push({ edit: r.edit, requestId });
  drain();
}
/** An "Ask AI" button of the editor (POST /api/editor/:id/ask): the note and its request, handed out at once. */
export function askEdit(edit, body) {
  const { request } = editAsk.ask(edit, body || {});
  dispatchEdit(request.id);
  return editAsk.viewOf(request.id);
}
/** The user cancelled an edit request: out of line, the note stays open. */
export function cancelEdit(requestId) {
  const i = queue.findIndex((q) => q.requestId === requestId); if (i >= 0) queue.splice(i, 1);
  outstanding.delete(requestId);
  const edit = editAsk.cancel(requestId); changed(); return edit;
}
/** The user picked the model for a client that is neither Claude nor OpenAI: remember it, then send what waited for it. */
export function chooseModel(client, model) {
  const name = String(client || '').slice(0, 80), m = String(model || '').trim().slice(0, 60);
  if (!name) throw store.httpError(400, 'client is required.');
  const s = store.getSettings(), aiModels = { ...(s.aiModels || {}) };
  if (m) aiModels[name] = m; else delete aiModels[name];
  store.saveSettings({ aiModels });
  for (const p of store.listProjects()) for (const r of p.requests || []) if (r.status === 'open' && r.needsModel === name) { markRequest(p.id, r.id, { needsModel: null }); dispatch(p.id, r.id); }
  changed();
  return { aiModels };
}
function drain() {
  if (!hosted) return;
  const settings = store.getSettings();
  for (let i = 0; i < queue.length;) {
    const { projectId, requestId } = queue[i];
    // ChatGPT is the primary provider when selected. Queue through busy periods and plan limits.
    if (runner.choice().use === 'chatgpt') {
      const edit = queue[i].edit;
      let project;
      if (!edit) { try { project = store.getProject(projectId); } catch {} }
      const request = edit ? editAsk.get(requestId) : project?.requests.find(r=>r.id===requestId);
      if (request?.status !== 'open' || (!edit && !ASK[request.kind])) { queue.splice(i,1); continue; }
      if (!builtinMay(requestId)) { i++; continue; }
      queue.splice(i,1);
      if (edit) runBuiltinEdit(requestId); else runBuiltin(project,request);
      continue;
    }
    if (queue[i].edit) {   // an edit needs tool calls: only a responder (or an agent told to look) can do it, never sampling
      const w = responders[0];
      if (!w && editAsk.get(requestId)?.status === 'open' && builtinMay(requestId)) { queue.splice(i, 1); runBuiltinEdit(requestId); continue; }
      if (!w) { if (editAsk.get(requestId)?.status !== 'open') queue.splice(i, 1); else i++; continue; }
      const job = editAsk.handOut(requestId, { client: w.client, hint: modelFamily(w.client, settings.aiModels || {}) });
      queue.splice(i, 1);
      if (!job) continue;
      responders.shift(); clearTimeout(w.timer); w.signal?.removeEventListener?.('abort', w.onAbort);
      outstanding.set(requestId, { edit: job.edit, key: w.key }); w.resolve(job); changed(); continue;
    }
    let p;
    try { p = store.getProject(projectId); } catch { queue.splice(i, 1); continue; }
    const r = p.requests.find((x) => x.id === requestId);
    if (!r || r.status !== 'open' || !ASK[r.kind]) { queue.splice(i, 1); continue; }
    const s = [...samplers.values()].find((x) => samplerAlive(x) && !x.busy);
    if (s) {
      const hint = modelFamily(s.name, settings.aiModels || {});
      if (!hint) { if (r.needsModel !== s.name) markRequest(projectId, requestId, { needsModel: s.name }); i++; continue; }   // the user picks the model first
      queue.splice(i, 1); runSampling(s, hint, p, r); continue;
    }
    const w = responders.shift();
    if (w) { queue.splice(i, 1); clearTimeout(w.timer); w.signal?.removeEventListener?.('abort', w.onAbort); outstanding.set(requestId, { projectId, key: w.key }); w.resolve(handOut(p, r, w)); changed(); continue; }
    if (builtinMay(requestId)) { queue.splice(i, 1); runBuiltin(p, r); continue; }
    i++;
  }
}
async function runSampling(s, hint, p, r) {
  const prompt = promptFor(p, r);
  const image = ASK[r.kind]?.feedback ? thumbImage(p) : null;
  const messages = [{ role: 'user', content: { type: 'text', text: prompt.text } }];
  if (image) messages.push({ role: 'user', content: { type: 'image', data: image.data, mimeType: image.mimeType } });
  s.busy = true;
  markRequest(p.id, r.id, { via: 'sampling', by: s.name, modelHint: hint, takenAt: new Date().toISOString(), needsModel: null });
  const out = await sample(s, { messages, systemPrompt: prompt.system, maxTokens: prompt.maxTokens, includeContext: 'none', modelPreferences: { hints: [{ name: hint }], speedPriority: 0.8, intelligencePriority: 0.5 } });
  s.busy = false;
  const text = out.result && replyText(out.result);
  if (text) {
    try { acceptAnswer(p.id, r.id, text, { source: s.name, model: out.result.model || '' }); }
    catch (err) { markRequest(p.id, r.id, { via: null, by: null, takenAt: null, failed: err.message }); }
  } else {
    // sampling failed: the request goes back in line for a responder (or waits for an agent, as before)
    markRequest(p.id, r.id, { via: null, by: null, takenAt: null, failed: `${s.name}: ${out.error || 'empty answer'}` });
    queue.push({ projectId: p.id, requestId: r.id });
    if (out.error && /method not found|not supported|-32601/i.test(out.error)) samplers.delete(s.key);
  }
  changed(); drain();
}
// ---------- the built-in AI (lib/runner.mjs) ----------
const builtinTries = new Map();   // request id -> failed runs: after two that were not a limit or a sign-in, it waits for someone else
const builtinMay = (rid) => runner.ready() && (builtinTries.get(rid) || 0) < 2;
const failedRun = (rid, out) => { if (!['limit', 'signin', 'missing', 'off'].includes(out.kind)) builtinTries.set(rid, (builtinTries.get(rid) || 0) + 1); };
async function runBuiltin(p, r) {
  const st = runner.status(), prompt = promptFor(p, r);
  const image = ASK[r.kind]?.feedback ? thumbImage(p) : null;
  markRequest(p.id, r.id, { via: 'builtin', by: st.label, modelHint: st.model, takenAt: new Date().toISOString(), needsModel: null, failed: null });
  changed();
  const out = await runner.run({ kind: r.kind, system: prompt.system, prompt: prompt.text, image });
  if (out.text) {
    try { acceptAnswer(p.id, r.id, out.text, { source: out.by, model: out.model }); builtinTries.delete(r.id); }
    catch (err) { markRequest(p.id, r.id, { via: null, by: null, takenAt: null, failed: err.message }); }
  } else {
    // the request waits: for the limit to reset, a sign-in, or any other AI (a responder still takes it at once)
    markRequest(p.id, r.id, { via: null, by: null, takenAt: null, failed: `${st.label}: ${out.error}` });
    failedRun(r.id, out); queue.push({ projectId: p.id, requestId: r.id });
  }
  changed(); drain();
}
async function runBuiltinEdit(requestId) {
  const st = runner.status();
  const job = editAsk.handOut(requestId, { client: st.label, hint: st.model, via: 'builtin', finish: 'text' });
  if (!job) { drain(); return; }
  changed();
  const out = await runner.run({ kind: job.kind, system: job.system, prompt: `${job.prompt}\nYour name in edit_command ("as") and on the notes is "${st.label}".`, image: job.image, edit: job.edit });
  if (out.text) {
    const m = out.text.match(/^\s*\**result:?\**\s*(done|partly|not[ _]done)\b[.:]?\s*/i);
    const result = job.kind === editAsk.KIND ? (m ? m[1].toLowerCase().replace(' ', '_') : 'partly') : null;   // no verdict: the note stays open
    try { const r = editAsk.accept(requestId, (m ? out.text.slice(m[0].length) : out.text).trim() || out.text, { source: out.by, model: out.model, result }); for (const rid of r.follow) dispatchEdit(rid); builtinTries.delete(requestId); }
    catch (err) { editAsk.mark(requestId, { via: null, by: null, takenAt: null, failed: err.message }); }
  } else {
    editAsk.mark(requestId, { via: null, by: null, takenAt: null, failed: `${st.label}: ${out.error}` });
    failedRun(requestId, out); queue.push({ edit: job.edit, requestId });
  }
  changed(); drain();
}
/** Settings: which program answers (claude | opencode | off) and its model. */
export async function chooseBuiltin(body) { await runner.choose(body || {}); changed(); drain(); return runner.status(); }
/** Settings, "Check again": looks at the sign-in once more and lets a request that waited for a limit try again. */
export async function checkBuiltin() { builtinTries.clear(); await runner.check(undefined, { again: true }); changed(); drain(); return runner.status(); }
export const signInBuiltin = () => runner.signIn();

function handOut(p, r, w) {
  const prompt = promptFor(p, r);
  const hint = modelFamily(w.client, store.getSettings().aiModels || {});
  markRequest(p.id, r.id, { via: 'responder', by: w.client, modelHint: hint, takenAt: new Date().toISOString(), needsModel: null });
  const image = ASK[r.kind]?.feedback ? thumbImage(p) : null;
  return { request_id: r.id, project_id: p.id, kind: r.kind, ...(hint ? { model_hint: hint } : {}), system: prompt.system, prompt: prompt.text, answer_with: 'wait_for_request with this request_id and your answer as plain text in the asked format', image };
}

/**
 * The responder's one call: saves the answer it brings (if any), then waits up to `wait_seconds` for the next
 * Generate click. Resolves to { saved?, job? }; job null = nothing in time, call again.
 */
export async function responderCall({ request_id, project_id, answer, model, wait_seconds, could_not, result } = {}, { client = 'An agent', key = client, signal } = {}) {
  let saved = null;
  if (request_id && answer && editAsk.isEditRequest(request_id)) {
    const out = editAsk.accept(request_id, answer, { source: client, model: model || '', couldNot: !!could_not, result });   // refused without result: the request stays with this agent
    outstanding.delete(request_id);
    saved = out.saved; for (const rid of out.follow) dispatchEdit(rid);
    changed();
  } else if (request_id && answer) {
    const pidOf = project_id || outstanding.get(request_id)?.projectId || store.listProjects().find((p) => (p.requests || []).some((r) => r.id === request_id))?.id;
    if (!pidOf) throw store.httpError(404, `No request "${request_id}".`);
    outstanding.delete(request_id);
    saved = acceptAnswer(pidOf, request_id, answer, { source: client, model: model || '' });
    changed();
  }
  // a request this session took earlier and came back without answering goes back in line
  for (const [rid, o] of outstanding) if (o.key === key) { outstanding.delete(rid); backInLine(rid, o, true); }
  const wait = Math.max(0, Math.min(WAIT_MAX_S, wait_seconds == null || wait_seconds === "" || isNaN(wait_seconds) ? WAIT_DEFAULT_S : Number(wait_seconds))) * 1000;
  const job = await new Promise((resolve) => {
    const w = { client: String(client).slice(0, 80), key, model: String(model || '').slice(0, 60), since: Date.now(), resolve, signal };
    const leave = () => { clearTimeout(w.timer); const i = responders.indexOf(w); if (i >= 0) responders.splice(i, 1); changed(); resolve(null); };
    w.timer = setTimeout(leave, wait);
    w.onAbort = leave;   // the session went away while waiting
    signal?.addEventListener?.('abort', leave, { once: true });
    responders.push(w); changed();
    drain();
  });
  return { saved, job };
}
/** A request handed out and not answered goes back in line: first when its session asks again, else after ten minutes. */
function backInLine(rid, o, front) {
  if (o.edit) editAsk.release(rid); else markRequest(o.projectId, rid, { via: null, by: null, takenAt: null });
  const item = o.edit ? { edit: o.edit, requestId: rid } : { projectId: o.projectId, requestId: rid };
  if (front) queue.unshift(item); else queue.push(item);
}
setInterval(() => {
  for (const [rid, o] of outstanding) {
    let r = null;
    if (o.edit) r = editAsk.get(rid); else { try { r = store.getProject(o.projectId).requests.find((x) => x.id === rid); } catch { /* gone */ } }
    if (!r || r.status !== 'open') { outstanding.delete(rid); continue; }
    if (Date.now() - Date.parse(r.takenAt || 0) > 10 * 60e3) { outstanding.delete(rid); backInLine(rid, o, false); drain(); }
  }
  if (hosted && queue.length) drain();   // a plan limit that has reset lets the built-in AI take what waited
}, 60e3).unref();
