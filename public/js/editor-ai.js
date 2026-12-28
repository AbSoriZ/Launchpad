// The editor's link to the AI agent that edits the video (lib/edit-ask.mjs through lib/ai.mjs, the Ask AI queue):
//   aiChip(edit)              who answers right now and what it is doing: No AI connected / AI ready / waiting / working / done
//   askRange(edit, ctx)       "Ask AI to fix this range" (the I/O range, else the playhead); ctx() -> { range: {in, out} | null, t }
//   askClip(edit, clip)       "Suggest a better clip here" for a footage clip
//   noteAi(edit, note)        the line on a note: sent, being worked on, the agent's model; "Ask AI" / "Ask AI again"; Cancel
//   answerAll(edit, notes)    "Answer all": every open note to the AI in one request (the Notes panel header)
//   noteThread(edit, note)    the conversation on a note (the note is the first message): who and when, a one-line reply
// A note written on the timeline goes to the AI by itself (the server's note hook); these buttons follow the Ask AI
// look and flow of the other steps: one focused button, optional notes, a waiting line, then the reply on the note.
// Each element redraws itself when the AI state changes (state.js 'app' event: the app's 'activity' broadcast).
import { h, mount, toast, popover, icon, copyText } from './ui.js';
import { S, api, subscribe } from './state.js';

if (!document.getElementById('editor-ai-css')) document.head.append(h('link', { id: 'editor-ai-css', rel: 'stylesheet', href: '/css/editor-ai.css' }));

const live = new Set();
subscribe((what) => { if (what === 'app') redraw(); });
function redraw() { for (const x of live) { if (!x.el.isConnected) { live.delete(x); continue; } try { x.draw(); } catch (err) { console.error('[editor-ai]', err); } } }
/** An element that redraws itself whenever the AI state changes (dropped once it leaves the page). */
const keep = (el, draw) => { const x = { el, draw }; live.add(x); setTimeout(() => { if (!el.isConnected) live.delete(x); }, 60e3); draw(); return el; };

const ai = () => S.app?.mcp?.ai || {};
const agents = () => S.app?.mcp?.agents || [];

// How editor notes get a response.
// a session waiting for Launchpad's requests (lib/ai.mjs hands edit requests only to those); else the connected agent, once told.
const fast = () => {
    const selected = ai().builtin;
    if (selected?.use === 'chatgpt') return selected.ready ? {name:selected.label,model:selected.model} : null;
    const r = (ai().responders || [])[0]; if (r) return { name: r.client, model: r.model };
  const b = ai().builtin || {};   // the built-in AI (lib/runner.mjs), signed in with a local account
  return b.use && b.use !== 'off' && b.ready ? { name: b.label, model: b.model } : null;
};
// why the built-in AI cannot take a note right now (its plan's limit, its sign-in), or ''
const builtinWhy = () => { const b = ai().builtin || {}; return b.use && b.use !== 'off' && b.problem ? (b.problem.kind === 'limit' ? `${b.label}: the limit of ${b.plan} is used up${b.problem.until ? `, until about ${new Date(b.problem.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}` : b.problem.message) : ''; };
const who = () => { const n = [...new Set(agents().map((a) => a.name))]; return n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : n[0] || ''; };
const TELL = 'Answer my Launchpad requests.';
/** The help line of the app's AI dialog (app.js): Tell your assistant: "Answer my Launchpad requests." (a click copies it). */
const tell = () => h('small.muted.edai-tell', 'Tell your assistant: ', h('button.link', { type: 'button', title: 'Copy this sentence', onclick: () => copyText(TELL) }, `"${TELL}"`));
const reqs = (edit) => (ai().edits || []).filter((r) => r.edit === edit);
const lastFor = (edit, note) => reqs(edit).filter((r) => r.note === note || (r.notes || []).includes(note)).at(-1) || null;   // its own request or an "Answer all"
const what = (r) => r.note || `${r.notes?.length || 0} notes`;
const ago = (ts) => { const s = Math.max(0, (Date.now() - Date.parse(ts)) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
const adopt = (res) => { if (res?.ai && S.app?.mcp) { S.app.mcp.ai = res.ai; redraw(); } };

// ---------- the chip on the editor's bar ----------
export function aiChip(edit) {
  const el = h('button.chip-btn.ai.edai-chip', { type: 'button', onclick: () => details(el, edit) });
  return keep(el, () => {
    const mine = reqs(edit), open = mine.filter((r) => r.status === 'open'), working = open.find((r) => r.state === 'working'), waiting = open.filter((r) => r.state === 'waiting');
    const recent = mine.filter((r) => r.status === 'done' && Date.now() - Date.parse(r.doneAt) < 90e3).at(-1);
    const w = fast(), on = agents().length > 0;
    let state, body, title;
    if (working) { state = 'working'; body = [h('span.pulse'), h('span.ellipsis', `${working.by} is working on ${what(working)}`)]; title = `${working.by}${working.modelHint ? ` (asked for ${working.modelHint})` : ''} took ${what(working)} ${ago(working.takenAt)}.`; }
    else if (waiting.length && w) { state = 'working'; body = [h('span.pulse'), h('span.ellipsis', `Sending to ${w.name}…`)]; title = `${w.name} gets it now.`; }
    else if (waiting.length) { state = on ? 'waiting' : 'nobody'; body = [on ? h('span.pulse') : icon('warn', 14), h('span.ellipsis', on ? `Waiting for ${who()}` : 'Nobody can answer this right now'), waiting.length > 1 && h('span.badge', waiting.length)]; title = on ? `${waiting.length} waiting: ${who()} does not see them by itself. Tell your assistant: "${TELL}"` : `${waiting.length} waiting: ${builtinWhy() || `no AI agent is connected through MCP. Connect one, then tell it: "${TELL}"`}`; }
    else if (recent) { state = 'done'; body = [icon('check', 14), h('span.ellipsis', `Done: ${what(recent)}`)]; title = recent.response; }
    else if (w) { state = 'ready'; body = [icon('spark', 14), h('span.ellipsis', `AI ready: ${w.name}`)]; title = `${w.name} answers in seconds${w.model ? ` on ${w.model}` : ''}: a note you write goes to it at once.`; }
    else if (on) { state = 'idle'; body = [icon('spark', 14), h('span.ellipsis', `AI: ${who()}`)]; title = `Connected: ${who()}. A note waits until you tell your assistant: "${TELL}"`; }
    else { state = 'off'; body = [icon('plug', 14), h('span', 'No AI connected')]; title = 'No AI agent is connected through MCP: notes wait until one is.'; }
    el.className = 'chip-btn ai edai-chip ' + state + (state === 'ready' || state === 'working' || state === 'done' ? ' live' : state === 'off' ? ' off' : '');
    el.title = title; mount(el, ...body);
  });
}
function details(anchor, edit) {
  popover(anchor, () => {
    const box = h('div.ask-pop.edai-pop');
    keep(box, () => {
      const w = fast(), on = agents().length > 0, mine = reqs(edit), open = mine.filter((r) => r.status === 'open');
      mount(box,
        h('b', 'The AI that edits this video'),
        w ? h('p.muted', `${w.name}${w.model ? ` on ${w.model}` : ''} answers in seconds: a note you write on the timeline, or an Ask AI button, goes to it the moment it is saved. It changes the timeline with the same commands as yours (one Undo takes its change back) and answers on the note.`)
          : on ? [h('p.muted', `Waiting for ${who()}: it does not see your notes by itself.`), tell()]
            : [h('p.muted', builtinWhy() ? `Nobody can answer this right now. ${builtinWhy()}. Your notes stay on the timeline meanwhile (Settings → Built-in AI).` : 'Nobody can answer this right now: no AI agent is connected through MCP. Your notes stay on the timeline until one is.'), tell()],
        open.length ? h('div.edai-list', open.map((r) => h('div.edai-row', r.state === 'working' ? h('span.pulse') : icon('spark', 13), h('span.grow.ellipsis', `${what(r)}: ${r.state === 'working' ? `${r.by} is working on it` : w ? `Sending to ${w.name}…` : on ? `Waiting for ${who()}` : 'Nobody can answer this right now'}`),
          h('button.link', { type: 'button', onclick: () => cancel(edit, r) }, 'Cancel'))))
          : h('small.muted', 'No notes waiting.'));
    });
    return box;
  });
}
async function cancel(edit, r) {
  try { adopt(await api.post(`/api/editor/${edit}/ask/${r.id}/cancel`, {})); toast(r.note ? `Cancelled. Note ${r.note} stays on the timeline.` : 'Cancelled. The notes stay on the timeline.', 'info'); } catch (err) { toast(err.message, 'bad'); }
}

// ---------- the "Ask AI" buttons ----------
/** One big focused button, notes for the AI folded under it, as in every other step's Ask AI. */
function askPop(anchor, { label, placeholder, send }) {
  const note = h('textarea', { rows: 2, placeholder, 'aria-label': 'Notes for the AI (optional)' });
  popover(anchor, (close) => {
    const w = fast(), on = agents().length > 0;
    const go = h('button.btn.primary.ask-go', { type: 'button', onclick: async () => { close(); await send(note.value.trim()); } }, icon('spark'), label);
    if (!w) go.append(h('small.ask-none', on ? `Waiting for ${who()}` : 'Nobody can answer this right now'));
    requestAnimationFrame(() => go.focus());
    return h('div.ask-pop', go,
      w ? h('small.muted', `${w.name} does it in seconds${w.model ? `, on ${w.model}` : ''}. It leaves a note on the timeline with its reply; Undo takes the change back.`)
        : [tell(), h('small.muted', 'The note waits on the timeline meanwhile.')],
      h('details.ask-notes', h('summary', 'Notes for the AI (optional)'), note));
  });
}
async function post(edit, body) {
  try {
    const res = await api.post(`/api/editor/${edit}/ask`, body); adopt(res);
    const r = res.request;
    toast(r.state === 'working' ? `Asked ${r.by}: the change and its reply appear here in seconds` : fast() ? `Sending to ${fast().name}…` : agents().length ? `Asked ${who()}. Tell it: "${TELL}"` : 'Asked. Nobody can answer this right now: it waits on the timeline.', r.state === 'working' || fast() ? 'ok' : 'info');
    return r;
  } catch (err) { toast(err.message, 'bad'); return null; }
}
export function askRange(edit, ctx) {
  const label = () => { const r = ctx()?.range; return r && r.in != null && r.out != null && r.out > r.in ? 'Ask AI to fix this range' : 'Ask AI to fix this moment'; };
  const b = h('button.btn.small.ai.edai-ask', { type: 'button', title: 'The AI looks at the clips over the I/O range (or at the playhead) and fixes what is wrong; its reply comes back on a note', onclick: (e) => {
    const c = ctx() || {}, r = c.range, range = r && r.in != null && r.out != null && r.out > r.in;
    askPop(e.currentTarget, { label: label(), placeholder: 'e.g. "the picture does not match what I say"', send: (text) => post(edit, { ask: 'fix', start_s: range ? r.in : c.t || 0, ...(range ? { end_s: r.out } : {}), text }) });
  } }, icon('spark', 14), 'Ask AI');
  return b;
}
export function askClip(edit, clip) {
  if (!clip || !clip.src) return null;
  return h('button.btn.small.ai.edai-ask', { type: 'button', title: 'Suggest a better clip here: the AI picks footage that fits what is said here and puts it in place of this clip (Undo takes it back)',
    onclick: (e) => askPop(e.currentTarget, { label: 'Suggest a better clip here', placeholder: 'e.g. "something with the car at night"', send: (text) => post(edit, { ask: 'clip', clip: clip.id, start_s: clip.start_s, end_s: clip.end_s, text }) }) },
  icon('spark', 14), 'Better clip');
}

// ---------- the line on each note: one compact pill (sending / waiting for <who> / nobody can answer / working / done) ----------
export function noteAi(edit, note) {
  const el = h('div.edai-note');
  return keep(el, () => {
    const r = lastFor(edit, note.id), open = r?.status === 'open', w = fast(), on = agents().length > 0;
    const again = !open && note.text && note.text.trim() && h('button.link.edai-again', { type: 'button', title: 'Send this note to the AI (again)', onclick: () => post(edit, { note: note.id }) }, icon('spark', 13), r ? ' Ask AI again' : ' Ask AI');
    const stop = () => h('button.link.edai-cancel', { type: 'button', title: 'Take the note back from the AI (it stays on the timeline)', onclick: () => cancel(edit, r) }, 'Cancel');
    const pill = (state, title, ...body) => h('span.edai-pill.' + state, { title }, ...body);
    if (open && r.state === 'working') mount(el, pill('working', `${r.by}${r.modelHint ? ` (asked for ${r.modelHint})` : ''} took it ${ago(r.takenAt)}`, h('span.pulse'), h('span.ellipsis', `${r.by} is working…`)), stop());
    else if (open && w) mount(el, pill('working', `${w.name} gets it now`, h('span.pulse'), h('span.ellipsis', `Sending to ${w.name}…`)), stop());
    else if (open && on) mount(el, pill('waiting', `${who()} does not see this by itself`, h('span.pulse'), h('span.ellipsis', `Waiting for ${who()}`)), stop(), tell());
    else if (open) mount(el, pill('nobody', 'No AI agent is connected through MCP: the note waits here until one is', icon('warn', 13), h('span.ellipsis', 'Nobody can answer this right now')), stop(), tell());
    else if (note.result && note.status !== 'done') mount(el, h('div.edai-short', pill('short', '', icon('warn', 13), h('span.ellipsis', `Couldn't fully do it${note.result_by ? ' · ' + note.result_by : ''}`)), note.reply && !threadOf(note).some((m) => m.text === note.reply) && h('p.edai-short-why', note.reply)), again);   // the reason, unless the thread right above already shows it   // partly / not_done: open, waiting on the user
    else if (r && note.status === 'done' && r.status === 'done') mount(el, pill('done', r.response || '', icon('check', 13), h('span.ellipsis', `${r.by || 'The AI'}${r.model ? ` (${r.model})` : ''} · ${ago(r.doneAt)}`)), again);
    else mount(el, again || null);
  });
}

// ---------- "Answer all notes" ----------
/** Every open note with words, in one request; the agent acknowledges, changes and closes each on its thread. Greyed out with none. */
export function answerAll(edit, notes) {
  const el = h('span.edai-all');
  return keep(el, () => {
    const busy = new Set(reqs(edit).filter((r) => r.status === 'open' && r.state === 'working' && r.note).map((r) => r.note));
    const todo = (notes || []).filter((n) => n.status !== 'done' && !n.result && String(n.text || '').trim() && !busy.has(n.id)).length;
    const r = reqs(edit).filter((x) => x.kind === 'edit_notes').at(-1), w = fast(), on = agents().length > 0;
    if (r && r.status === 'open') {
      const n = r.notes?.length || 0, going = r.state === 'working' || !!w;
      return mount(el, h('button.chip-btn.ai.edai-allbtn.' + (going ? 'working' : on ? 'waiting' : 'nobody'), { type: 'button', onclick: (e) => allPop(e.currentTarget, edit),
        title: r.state === 'working' ? `${r.by} took ${n} notes ${ago(r.takenAt)}: it answers on each note` : w ? `Sending to ${w.name}…` : on ? `Waiting for ${who()}. Tell your assistant: "${TELL}"` : 'Nobody can answer this right now. Click for more' },
      going || on ? h('span.pulse') : icon('warn', 13), r.state === 'working' ? `Answering ${n}…` : w ? `Sending ${n}…` : `${n} waiting`));
    }
    mount(el, h('button.btn.small.ai.edai-allbtn', { type: 'button', disabled: !todo,
      title: todo ? `Send the ${todo} open note${todo === 1 ? '' : 's'} to the AI in one request: it answers on each note, makes the change and closes it` : 'No open note to answer',
      onclick: () => sendAll(edit, todo) }, todo ? `Answer all (${todo})` : 'Answer all'));   // no icon: the Notes header is ~300 px
  });
}
async function sendAll(edit, n) {
  try {
    const res = await api.post(`/api/editor/${edit}/ask`, { ask: 'all' }); adopt(res);
    const r = res.request, s = n === 1 ? '' : 's';
    toast(r.state === 'working' ? `Sent ${n} note${s} to ${r.by}: it answers on each` : fast() ? `Sending ${n} note${s} to ${fast().name}…` : agents().length ? `Asked ${who()}. Tell it: "${TELL}"` : `Asked. Nobody can answer this right now: ${n === 1 ? 'it waits' : 'they wait'} on the timeline.`, r.state === 'working' || fast() ? 'ok' : 'info');
  } catch (err) { toast(err.message, 'bad'); }
}
function allPop(anchor, edit) {
  popover(anchor, () => {
    const box = h('div.ask-pop.edai-pop');
    keep(box, () => {
      const r = reqs(edit).filter((x) => x.kind === 'edit_notes').at(-1), w = fast(), on = agents().length > 0;
      if (!r || r.status !== 'open') return mount(box, h('small.muted', r ? `Finished: ${r.response || r.status}` : 'Nothing waiting.'));
      mount(box, h('b', `Answer all: ${(r.notes || []).join(', ')}`),
        r.state === 'working' ? h('p.muted', `${r.by} is on it: it acknowledges each note, makes the change and says what it did.`)
          : w ? h('p.muted', `Sending to ${w.name}…`) : on ? [h('p.muted', `Waiting for ${who()}: it does not see this by itself.`), tell()]
            : [h('p.muted', 'Nobody can answer this right now: no AI agent is connected through MCP.'), tell()],
        h('div.row.tight', h('span.spacer'), h('button.btn.small', { type: 'button', onclick: () => cancel(edit, r) }, 'Cancel')));
    });
    return box;
  });
}

// ---------- the conversation on a note ----------
/** A note's messages after its text: [{by, text, at, done?}]; a note from before threads shows its reply as the first agent message. */
export const threadOf = (n) => (Array.isArray(n?.thread) ? n.thread : n?.reply ? [{ by: n.done_by || 'Agent', text: n.reply, at: n.done_at || n.created, done: true }] : []);
const unfolded = new Set(), drafts = new Map();
let typing = null;   // the active reply box, so a redraw (the agent's next message) keeps it focused
const when = (ts) => {
  const d = new Date(ts); if (!ts || isNaN(d)) return '';
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + hm;
};
/** The note is the first message (the text box above); then the conversation, newest at the bottom, and a one-line reply. */
export function noteThread(edit, note) {
  const t = threadOf(note); if (!t.length) return null;
  const key = edit + '/' + note.id, all = unfolded.has(key) || t.length <= 2;
  const box = h('div.edai-thread');
  const msg = (m) => { if (m.system) return h('div.edai-sys', h('span.grow', m.text), h('span', { title: m.at ? new Date(m.at).toLocaleString() : '' }, when(m.at)));   // Launchpad's own line: the note moved with the timeline
    const me = m.by === 'Creator'; return h('div.edai-msg' + (me ? '.me' : ''), h('div.edai-msg-h', h('b', me ? 'You' : m.by), h('span', { title: m.at ? new Date(m.at).toLocaleString() : '' }, when(m.at)), m.done && icon('check', 11)), h('p', m.text)); };
  const input = h('input.edai-reply', { type: 'text', maxLength: 2000, placeholder: note.status === 'done' ? 'Reply (reopens the note)…' : 'Reply…', 'aria-label': `Reply on note ${note.id}`, value: drafts.get(key) || '',
    oninput: () => drafts.set(key, input.value), onfocus: () => { typing = key; }, onblur: () => { if (typing === key) typing = null; },
    onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); send(); } if (e.key === 'Escape') input.blur(); } });
  async function send() {
    const text = input.value.trim(); if (!text) return;
    input.disabled = true;
    try { await api.post(`/api/editor/${edit}/run`, { commands: [{ op: 'marker_say', id: note.id, text }] }); drafts.delete(key); input.value = ''; }
    catch (err) { toast(err.message, 'bad'); }
    input.disabled = false;
  }
  if (typing === key) requestAnimationFrame(() => input.focus());
  mount(box, !all && h('button.link.edai-more', { type: 'button', onclick: () => { unfolded.add(key); box.replaceWith(noteThread(edit, note)); } }, `Show all (${t.length - 2} more)`),
    (all ? t : t.slice(-2)).map(msg),
    h('div.edai-replyrow', input, h('button.link.edai-send', { type: 'button', title: 'Send (Enter). The AI gets the note again with this conversation.', onclick: send }, 'Send')));
  return box;
}
