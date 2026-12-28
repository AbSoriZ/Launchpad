// Edit requests: the creator's notes on a video's timeline, handed to the same responder as Ask AI (lib/ai.mjs).
// Editor notes use the same request queue as Ask AI.

//   - A note he writes on the timeline (point or I/O range), or an "Ask AI" button of the editor, makes one request of
//     kind "edit_note". The note itself stays in the video's edit-notes.json (lib/editor.mjs, the marker storage); this
//     file keeps only the request's life: waiting, taken by which agent, done (data/edit-requests.json).
//   - lib/ai.mjs hands it to a responder waiting in wait_for_request the moment it is made (never to MCP sampling: an
//     edit needs tool calls). The job is a ready prompt: the video, the time or range, the clips, tracks and files under
//     it, a still of the picture when there is one, his comment, and the one or two tool calls that change it.
//   - The responder changes the timeline with edit_command (the same commands as his timeline, one undo history), then
//     calls wait_for_request with the request id and a short "what changed": that reply goes on the note and resolves it,
//     in the same undo step as the agent's change, so one Undo takes back both.
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.mjs';
import * as editor from './editor.mjs';

const { httpError } = store;
const FILE = path.join(store.DATA, 'edit-requests.json');
export const KIND = 'edit_note';
/** "Answer all notes": every open note of an edit in ONE request. */
export const KIND_ALL = 'edit_notes';
export const isEditKind = (k) => k === KIND || k === KIND_ALL;
export const isEditRequest = (id) => /^er_[\w-]+$/.test(String(id || ''));
/** What each "Ask AI" button of the editor asks; `note` is a plain timeline note. The comment is what the note says. */
export const ASKS = {
  note: { label: 'Note for the AI', comment: '' },
  fix: { label: 'Ask AI to fix this range', comment: 'Fix this range',
    task: 'He asked you to fix this range. Look at the clips under it and fix what is wrong for a viewer: picture that does not fit the narration, a jump or a black gap between clips, a bad crop or zoom, a clip that runs too long. Fix only that, with the fewest commands.' },
  clip: { label: 'Suggest a better clip here', comment: 'Better clip here',
    task: 'He asked for a better clip here. Search the footage with edit_footage (words for what the narration says at this moment), pick the clip that shows it best, and put it in place of the clip under the note with one "replace" command (keeps its place and length on the timeline). Say which clip you chose and why in one sentence.' },
};
const CREATOR = 'Creator';
/** How the agent talks on a note. */
export const PROTOCOL = 'On each note: first a short acknowledgement with reply_edit_note ("Got it: <what you will change>"), then make the change, then finish it with complete_edit_note: what you did (what changed, at what time, on which track) and result. Use result "done" only when every part of the request was done as asked. If any part couldn\'t be done, or you did something other than what was asked, use "partly" or "not_done" and say what\'s missing: the note stays open for the creator as "Couldn\'t fully do it".';
const said = (n) => editor.noteThread(n).filter((m) => m.by === CREATOR).length;   // his messages after the note's text
const now = () => new Date().toISOString();
const clock = (s) => { s = Math.max(0, +s || 0); return Math.floor(s / 60) + ':' + (s % 60).toFixed(2).padStart(5, '0'); };
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const fwd = (p) => String(p).replace(/\\/g, '/');

let changed = () => {};
/** server.mjs: `fn(editId)` runs whenever a request of that edit changes (the editor's AI state redraws). */
export function onChange(fn) { changed = fn || (() => {}); }

// ---------- the registry ----------
const read = () => { const j = store.readJson(FILE, null); return j && Array.isArray(j.requests) ? j : { requests: [] }; };
function mutate(fn) {
  const j = read(), out = fn(j.requests);
  const closed = j.requests.filter((r) => r.status !== 'open');
  if (closed.length > 200) { const drop = new Set(closed.slice(0, closed.length - 200)); j.requests = j.requests.filter((r) => !drop.has(r)); }
  store.writeJson(FILE, j); return out;
}
export const get = (rid) => read().requests.find((r) => r.id === rid) || null;
export const all = () => read().requests;
const activeFor = (edit, note) => read().requests.find((r) => r.edit === edit && r.note === note && r.status === 'open') || null;
const activeAll = (edit) => read().requests.find((r) => r.edit === edit && r.kind === KIND_ALL && r.status === 'open') || null;
export function mark(rid, fields) {
  let edit = null;
  mutate((list) => { const r = list.find((x) => x.id === rid); if (r && r.status === 'open') { Object.assign(r, fields); edit = r.edit; } });
  if (edit) changed(edit);
}
function close(rid, status, response, extra = {}) {
  let edit = null;
  mutate((list) => { const r = list.find((x) => x.id === rid); if (r && r.status === 'open') { Object.assign(r, { status, doneAt: now(), response: String(response || '').slice(0, 2000) }, extra); edit = r.edit; } });
  if (edit) changed(edit);
}

// ---------- the note behind a request ----------
function noteOf(r) {
  let d; try { d = editor.describe(r.edit); } catch { return { d: null, n: null }; }
  return { d, n: d.notes.find((x) => x.id === r.note) || null };
}
/** { r, d, n } while the request still stands; a request whose note was deleted or closed by someone else is closed here. */
function check(rid) {
  const r = get(rid);
  if (!r || r.status !== 'open') return null;
  if (r.kind === KIND_ALL) {
    let d; try { d = editor.describe(r.edit); } catch { close(rid, 'cancelled', 'The edit is gone.'); return null; }
    const ns = r.notes.map((id) => d.notes.find((x) => x.id === id)).filter((n) => n && n.status !== 'done' && !n.result);
    if (!ns.length) { close(rid, 'done', 'All its notes are closed.'); return null; }
    return { r, d, ns };
  }
  const { d, n } = noteOf(r);
  if (!d || !n) { close(rid, 'cancelled', d ? 'The note was deleted.' : 'The edit is gone.'); return null; }
  if (n.status === 'done') { close(rid, 'done', n.reply || 'Closed on the timeline.', { by: n.done_by || null }); return null; }
  return { r, d, n };
}
export const stillOpen = (rid) => check(rid)?.r || null;

/** Makes the request for one note (or returns the one already waiting for it). */
export function create(edit, note, { ask = null, by = CREATOR } = {}) {
  const active = activeFor(edit, note);
  if (active) return { request: active, created: false };
  const last = [...read().requests].reverse().find((r) => r.edit === edit && r.note === note);
  const r = { id: store.newId('er'), kind: KIND, edit, note, ask: ASKS[ask] ? ask : last?.ask || 'note', status: 'open', createdAt: now(), askedBy: by,
    via: null, by: null, modelHint: null, takenAt: null, doneAt: null, response: '', model: '', frame: null };
  mutate((list) => { list.push(r); });
  setImmediate(() => grabFrame(r));   // after the hand-out: the still is for later readers (list_requests, a re-hand-out)
  changed(edit);
  return { request: r, created: true };
}

/** "Answer all notes": one request with every open note that has words (a note the agent is already working on stays with it). */
export function createAll(edit, { by = CREATOR } = {}) {
  const active = activeAll(edit); if (active) return { request: active, created: false };
  const d = editor.describe(edit), busy = new Set(read().requests.filter((r) => r.edit === edit && r.status === 'open' && r.via && r.note).map((r) => r.note));
  const notes = d.notes.filter((n) => n.status !== 'done' && !n.result && String(n.text || '').trim() && !busy.has(n.id)).map((n) => n.id);
  if (!notes.length) throw httpError(400, 'No open note to answer.');
  for (const r of read().requests.filter((x) => x.edit === edit && x.status === 'open' && !x.via && notes.includes(x.note))) close(r.id, 'merged', 'Sent with "Answer all notes".');
  const r = { id: store.newId('er'), kind: KIND_ALL, edit, note: null, notes, ask: 'all', status: 'open', createdAt: now(), askedBy: by,
    via: null, by: null, modelHint: null, takenAt: null, doneAt: null, response: '', model: '', frame: null };
  mutate((list) => { list.push(r); });
  changed(edit);
  return { request: r, created: true };
}

let asking = null, accepting = null;   // set while this module itself runs a note command, so the note hook knows it
/**
 * The note hook of the command layer (lib/editor.mjs onNote), in the app's process: a note the creator gives a comment
 * becomes a request (a new note with words, or new words on an open note with no request waiting). Undo, redo, a
 * reopen and an agent's notes make none (no loop with the agent; "Ask AI again" on the note resends it). A note deleted
 * or marked done on the timeline ends its request. Returns the request ids to hand out.
 */
export function noteEvent({ edit, note, before, change, by } = {}) {
  const id = (note || before)?.id; if (!edit || !id || accepting === id) return [];
  const active = activeFor(edit, id);
  if (change === 'marker_delete') { if (active) close(active.id, 'cancelled', 'The note was deleted.'); return []; }
  if (change === 'marker_done') { if (active) close(active.id, note.result ? 'declined' : 'done', note.reply || 'Closed on the timeline.', { by, ...(note.result ? { result: note.result } : {}) }); return []; }   // partly / not_done: the note waits on him
  if (by !== CREATOR || !note) return [];
  // he answered on the note's thread: the agent gets the note again with the conversation (a waiting request reads it when handed out;
  // one being worked on comes back after its answer, see accept; a waiting "Answer all" carries it)
  if (said(note) > said(before)) {
    const all = activeAll(edit);
    if (active || (all && !all.via && all.notes.includes(id))) return [];
    return [create(edit, id, { ask: 'note', by }).request.id];
  }
  if (note.status === 'done' || !String(note.text || '').trim()) return [];
  if (change !== 'marker_add' && !(change === 'marker_set' && note.text !== before?.text)) return [];
  if (active) return [];   // already waiting: the prompt reads the note as it is when handed out
  return [create(edit, id, { ask: asking, by }).request.id];
}

/** An "Ask AI" button of the editor: a new note with the button's comment (and his optional words), or an existing note again. Returns { request, created }. */
export function ask(edit, { note = null, ask: kind = 'note', start_s, end_s, clip = null, text = '' } = {}) {
  if (kind === 'all') return createAll(edit);
  if (note) {
    const r0 = { edit, note: String(note) }, { n } = noteOf(r0);
    if (!n) throw httpError(404, `No note "${note}" on this timeline.`);
    if (n.status === 'done') editor.run(edit, [{ op: 'marker_reopen', id: n.id }], { by: CREATOR });
    return create(edit, n.id, { ask: ASKS[kind] && kind !== 'note' ? kind : null });
  }
  const a = ASKS[kind] || ASKS.note, words = String(text || '').trim();
  const comment = [a.comment + (clip && kind === 'clip' ? ` (${clip})` : ''), words].filter(Boolean).join(': ').slice(0, 4000);
  if (!comment) throw httpError(400, 'Write what should change.');
  if (!Number.isFinite(Number(start_s))) throw httpError(400, 'start_s is required: the playhead or the range start.');
  let res; asking = ASKS[kind] ? kind : 'note';
  try { res = editor.run(edit, [{ op: 'marker_add', start_s: Number(start_s), ...(end_s != null && Number(end_s) > Number(start_s) ? { end_s: Number(end_s) } : {}), text: comment }], { by: CREATOR }); }
  finally { asking = null; }
  return create(edit, res.results[0].id, { ask: kind });   // made by the note hook in the app; here when there is none
}

/** He cancelled a request that was waiting or being worked on: the note stays, open, for him to ask again. */
export function cancel(rid) { const r = get(rid); if (!r) throw httpError(404, 'No such request.'); close(rid, 'cancelled', ''); return r.edit; }

// ---------- the still of the picture under a note (cheap: one ffmpeg frame of the footage, cached) ----------
function grabFrame(r) {
  try {
    const { d, n } = noteOf(r); if (!d || !n) return;
    const t = n.end_s != null ? (n.start_s + n.end_s) / 2 : n.start_s;
    const c = d.clips.filter((x) => x.src && x.track[0] === 'v' && !d.hidden[x.track] && x.start_s <= t && t < x.end_s).sort((a, b) => +b.track.slice(1) - +a.track.slice(1))[0];
    if (!c) return;
    editor.thumbnail(r.edit, c.src, c.in_s + (t - c.start_s) * (c.speed || 1)).then((file) => { if (file) mark(r.id, { frame: fwd(file) }); }, () => {});
  } catch { /* no footage file there: no still */ }
}

// ---------- the job the responder gets ----------
const fieldsLine = (f = {}) => Object.entries(f).filter(([, v]) => v != null).map(([k, v]) => `${k} ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
/** What is under a time or range: the clips on every track with what an agent needs to change them, and their neighbours. */
export function around(edit, a, b = a, d = editor.describe(edit)) {
  const hit = (c) => (b > a ? c.start_s < b && c.end_s > a : c.start_s <= a && a < c.end_s);
  const under = d.clips.filter(hit);
  const lines = [];
  for (const c of under) {
    const same = d.clips.filter((x) => x.track === c.track && x.id !== c.id);
    const prev = same.filter((x) => x.end_s <= c.start_s + 1e-3).sort((x, y) => y.end_s - x.end_s)[0], next = same.filter((x) => x.start_s >= c.end_s - 1e-3).sort((x, y) => x.start_s - y.start_s)[0];
    const what = c.kind === 'footage' ? `footage ${c.src}${c.in_s ? ` from ${c.in_s} s` : ''}${c.speed !== 1 ? `, speed ${c.speed}` : ''}` : c.kind;
    lines.push(`- ${c.id} on ${c.track}${d.hidden[c.track] ? ' (switched off)' : ''}, ${c.start_s}-${c.end_s} s: ${what}${c.label && c.kind !== 'footage' ? ` "${cut(c.label, 90)}"` : c.label && c.kind === 'footage' && c.label !== path.basename(String(c.src)) ? `, shows "${cut(c.label, 90)}"` : ''}${c.describe ? `, plan: "${cut(c.describe, 220)}"` : ''}${fieldsLine(c.fields) ? `; ${fieldsLine(c.fields)}` : ''}`
      + (c.track[0] === 'v' ? `\n    before it: ${prev ? `${prev.id} ends ${prev.end_s} s` : 'nothing'}; after it: ${next ? `${next.id} starts ${next.start_s} s` : 'nothing'}` : '')
      + (c.for_words ? `\n    narration: "${cut(Array.isArray(c.for_words) ? c.for_words.join(' ') : c.for_words, 200)}"` : ''));
  }
  const scene = d.scenes.find((s) => a >= s.start_s && a < s.end_s);
  return { d, under, lines, scene };
}
/** The conversation on a note, oldest first, for a prompt. */
const threadLines = (n) => editor.noteThread(n).map((m) => `    ${m.by === CREATOR ? 'He' : m.by}${m.at ? ` (${String(m.at).slice(11, 16)})` : ''}: "${cut(m.text, 400)}"`);
const TOOLS_LINE = (E) => `- edit_command {edit, commands: [...], as: "<your name>"}: all commands of one call are one undo step for him. trim {clip, start_s?, end_s?} · move {clip, start_s, track?} · split {clip, at_s} · slip {clip, in_s} · set {clip, fields: {zoom, push, pos [dx,dy], scale, crop {x,y,w,h}, opacity, fit, speed, shows}} (null removes one) · replace {clip, src, in_s?, speed?, shows?} (new footage in the same place and length) · add {src, start_s, end_s, in_s?, track?} · add {track: "gfx", start_s, end_s, describe} (an overlay slot the graphics agent will draw) · delete {clip}. Two clips on one video track may not overlap: trim or move the neighbour in the same call.\n- edit_footage {edit, q} finds footage (catalog rows and the video's own clips: file, length, what it shows). edit_at {edit, at_s, to_s?, frame: true} shows what is at another time, with a still.\n- reply_edit_note {edit: ${E}, note_id, text} puts a message on the note; complete_edit_note {edit: ${E}, note_id, reply} puts your last message and closes it.`;
// finish: 'wait' (a responder session answers with wait_for_request) or 'text' (Launchpad's built-in AI, lib/runner.mjs: the
// run's last message is the answer)
function promptFor(r, n, d0, finish = 'wait') {
  const { d, under, lines, scene } = around(r.edit, n.start_s, n.end_s ?? n.start_s, d0);
  const where = n.end_s != null ? `${clock(n.start_s)} to ${clock(n.end_s)} (master seconds ${n.start_s} to ${n.end_s})` : `${clock(n.start_s)} (master second ${n.start_s})`;
  const files = new Set([d.files.plan]); if (under.some((c) => c.track === 'gfx' && c.kind !== 'card') && d.files.graphics) files.add(d.files.graphics);
  const audio = d.tracks.filter((t) => t.kind === 'audio').map((t) => t.label).join(', ');
  const task = ASKS[r.ask]?.task;
  const E = JSON.stringify(r.edit);
  const text = [
    `Video edit request ${r.id} from the creator: "${d.name}" (edit ${E}).`,
    `Where: ${where}${scene ? `, scene ${scene.id}${scene.title ? ` "${scene.title}"` : ''}` : ''}.`,
    `His note: "${n.text}"`,
    ...(editor.noteThread(n).length ? ['The conversation on it so far (newest last; answer his last message):', ...threadLines(n)] : []),
    task || '',
    '',
    `Under it (times are master seconds; use these ids in the commands):`,
    ...(lines.length ? lines : ['- nothing: an empty stretch of the timeline']),
    `Tracks: ${d.tracks.filter((t) => t.kind !== 'audio').map((t) => t.id).join(', ')}${audio ? `; audio: ${audio} (not editable here)` : ''}. Video length ${d.duration} s.`,
    `Files behind it: ${[...files].join(', ')}.`,
    r.frame ? `Still of the picture at the note: ${r.frame}` : '',
    '',
    'How (every call with edit ' + E + '):',
    TOOLS_LINE(E),
    '- Change only what the note asks. If it needs what these tools cannot do (new drawing, a new voice take, a render), change nothing and say what is needed.',
    `1. Acknowledge first: reply_edit_note {edit: ${E}, note_id: "${n.id}", text: "Got it: <what you will change>"}.`,
    '2. Make the change.',
    finish === 'text'
      ? '3. Do not call complete_edit_note: end with your final message only. Its first line is "result: done" only when every part of the request was done as asked (the note closes), or "result: partly" / "result: not_done" if any part couldn\'t be done or you did something other than what was asked (the note stays open for him); then what you did in one or two plain sentences (what changed, at what time, on which track, with clip ids), and what is missing if anything.'
      : `3. Call wait_for_request with request_id "${r.id}", answer = what you did in one or two plain sentences (what changed, at what time, on which track, with clip ids), model, and result: "done" only when every part of the request was done as asked (the note closes); "partly" or "not_done" if any part couldn't be done or you did something other than what was asked, with what is missing in the answer (the note stays open for him).`,
  ].filter((l, i, a) => l !== '' || (a[i - 1] !== '' && i > 0)).join('\n');
  return {
    system: 'You are the editing agent for the creator\'s video in Launchpad. Make the change his note asks for on the timeline with Launchpad\'s edit tools and nothing else, then report what changed in one or two plain sentences.',
    text,
  };
}
/** "Answer all notes": every open note with its time, conversation and the clips under it, and how to answer each. */
function promptAll(r, d, ns, finish = 'wait') {
  const E = JSON.stringify(r.edit);
  const blocks = ns.map((n) => {
    const { lines } = around(r.edit, n.start_s, n.end_s ?? n.start_s, d);
    return [`${n.id} at ${clock(n.start_s)}${n.end_s != null ? ` to ${clock(n.end_s)}` : ''} (master ${n.start_s}${n.end_s != null ? `-${n.end_s}` : ''} s): "${n.text}"`,
      ...(editor.noteThread(n).length ? ['  conversation (newest last):', ...threadLines(n)] : []),
      '  under it:', ...(lines.length ? lines.map((l) => '  ' + l.replace(/\n/g, '\n  ')) : ['  - nothing: an empty stretch'])].join('\n');
  });
  const text = [
    `Answer all notes, request ${r.id}: the creator asked you to work through every open note on "${d.name}" (edit ${E}), ${ns.length} note${ns.length === 1 ? '' : 's'}, in time order.`,
    `Tracks: ${d.tracks.filter((t) => t.kind !== 'audio').map((t) => t.id).join(', ')}. Video length ${d.duration} s. Plan: ${d.files.plan}${d.files.graphics ? `; graphics plan: ${d.files.graphics}` : ''}.`,
    '', ...blocks, '',
    'How (every call with edit ' + E + '):', TOOLS_LINE(E),
    `- ${PROTOCOL} Change only what each note asks; for what these tools cannot do (new drawing, a voice take, a render) say what is needed instead.`,
    finish === 'text' ? 'When every note is handled, end with one line on what you did across the notes as your final message. Notes you closed stay closed; notes you left open stay open with your message.'
      : `When every note is handled, call wait_for_request with request_id "${r.id}", answer = one line on what you did across the notes, and model. Notes you closed stay closed; notes you left open stay open with your message.`,
  ].join('\n');
  return { system: 'You are the editing agent for the creator\'s video in Launchpad. Work through his timeline notes one by one with Launchpad\'s edit tools and talk to him on each note: acknowledge, change, say what you did.', text };
}

/** The responder took it: the ready job, marked as being worked on. Null when the request no longer stands. */
export function handOut(rid, { client, hint, via = 'responder', finish = 'wait' }) {
  const ok = check(rid); if (!ok) return null;
  if (ok.r.kind === KIND_ALL) {
    const { r, d, ns } = ok, prompt = promptAll(r, d, ns, finish);
    mark(rid, { via, by: client, modelHint: hint || null, takenAt: now(), failed: null });
    return { request_id: r.id, project_id: null, kind: KIND_ALL, edit: r.edit, note_ids: ns.map((n) => n.id), ...(hint ? { model_hint: hint } : {}), system: prompt.system, prompt: prompt.text,
      answer_with: 'wait_for_request with this request_id and, as the answer, one line on what you did across the notes', image: null };
  }
  const { r, d, n } = ok, prompt = promptFor(r, n, d, finish);
  mark(rid, { via, by: client, modelHint: hint || null, takenAt: now(), text: n.text, heard: said(n), failed: null });
  let image = null;
  if (r.frame) { try { image = { type: 'image', data: fs.readFileSync(r.frame).toString('base64'), mimeType: 'image/jpeg' }; } catch { /* cache cleared */ } }
  return { request_id: r.id, project_id: null, kind: KIND, edit: r.edit, note_id: r.note, ...(hint ? { model_hint: hint } : {}), system: prompt.system, prompt: prompt.text,
    answer_with: 'wait_for_request with this request_id, as the answer one or two sentences on what you did, and result: done | partly | not_done (done only when every part was done as asked)', image };
}
/** A request goes back in line (its session went away before answering). */
export const release = (rid) => mark(rid, { via: null, by: null, takenAt: null });

/**
 * The agent's reply: it goes on the note and resolves it, joined to the agent's own last step when it made one after
 * taking the request (one Undo takes back the change and reopens the note). If he rewrote the note while the agent
 * worked, the note stays open with the reply and a new request carries his new words. Returns { saved, follow }.
 */
export function accept(rid, answer, { source = 'AI', model = '', couldNot = false, result = null } = {}) {
  const r = get(rid);
  if (!r) throw httpError(404, `No request "${rid}".`);
  if (r.status !== 'open') return { saved: `Request ${rid} was already ${r.status}; nothing saved.`, follow: [] };
  const text = String(answer || '').trim();
  if (!text) throw httpError(400, 'answer is empty: say what changed, or why nothing did.');
  if (r.kind === KIND_ALL) {     // the notes were answered one by one with reply_edit_note / complete_edit_note; this closes the batch
    let left = r.notes.length; try { const d = editor.describe(r.edit); left = r.notes.filter((id) => d.notes.some((x) => x.id === id && x.status !== 'done')).length; } catch { /* edit gone */ }
    close(rid, 'done', text, { model: String(model || '').slice(0, 60), by: source, left });
    return { saved: `"Answer all notes" closed: ${r.notes.length - left} of ${r.notes.length} notes done${left ? `, ${left} left open with your message` : ''}.`, follow: [] };
  }
  const { n } = noteOf(r);
  if (!n) { close(rid, 'cancelled', text); return { saved: 'The note was deleted meanwhile; nothing to resolve.', follow: [] }; }
  const follow = [], res = result ? String(result).trim().toLowerCase().replace(/[\s-]+/g, '_') : couldNot ? 'not_done' : null;
  if (n.status !== 'done' && !editor.RESULTS.includes(res)) throw httpError(400, `Say how it went with ${editor.RESULT_RULE} Nothing was saved; send the answer again with result.`);
  if (n.status !== 'done') {
    const rewritten = (r.text != null && n.text !== r.text) || (r.heard != null && said(n) > r.heard);
    const since = Date.parse(r.takenAt || r.createdAt);
    accepting = r.note;
    try {
      editor.run(r.edit, [{ op: 'marker_done', id: r.note, reply: text, result: res }, ...(rewritten ? [{ op: 'marker_reopen', id: r.note }] : [])],
        { by: source, join: (top) => top.by !== CREATOR && Date.parse(top.at) >= since });
    } finally { accepting = null; }
    close(rid, res === 'done' ? 'done' : 'declined', text, { model: String(model || '').slice(0, 60), by: source, result: res });
    if (rewritten) follow.push(create(r.edit, r.note, { ask: r.ask }).request.id);
  } else close(rid, 'done', n.reply || text, { model: String(model || '').slice(0, 60), by: n.done_by || source });
  return { saved: `Reply shown on note ${r.note}${follow.length ? '; he wrote on the note meanwhile, so it stays open and comes back as a new request' : res && res !== 'done' ? ', which stays open for the creator as "Couldn\'t fully do it"' : ', which is now resolved'}.`, follow };
}

// ---------- what the app and list_requests show ----------
export const viewOf = (rid) => { const r = get(rid); return r ? view(r) : null; };
const view = (r) => ({ id: r.id, edit: r.edit, note: r.note, notes: r.notes || null, left: r.left ?? null, kind: r.kind, ask: r.ask, status: r.status, state: r.status !== 'open' ? r.status : r.via ? 'working' : 'waiting',
  by: r.by, modelHint: r.modelHint, model: r.model || null, createdAt: r.createdAt, takenAt: r.takenAt, doneAt: r.doneAt, response: r.response || '', failed: r.failed || null, frame: r.frame || null });
/** Open requests and the ones closed in the last 15 minutes (the editor's AI chip and note lines). */
export function summary() {
  const since = Date.now() - 15 * 60e3;
  return read().requests.filter((r) => r.status === 'open' || Date.parse(r.doneAt || 0) > since).slice(-60).map(view);
}
export const openRequests = () => read().requests.filter((r) => r.status === 'open');
/** Open requests per edit id: the app's request badges count them like any Ask AI request (server.mjs appState). */
export function openCounts() { const m = new Map(); for (const r of openRequests()) m.set(r.edit, (m.get(r.edit) || 0) + 1); return m; }
/** list_requests: the open edit requests, each with how to answer it. */
export function openList() {
  const out = [];
  for (const r of openRequests()) {
    if (r.kind === KIND_ALL) {
      const ok = check(r.id); if (!ok) continue;
      out.push({ request_id: r.id, kind: KIND_ALL, edit: r.edit, video: ok.d.name, asked: r.createdAt, taken_by: r.by || undefined,
        notes: ok.ns.map((n) => ({ note_id: n.id, at: clock(n.start_s) + (n.end_s != null ? ' - ' + clock(n.end_s) : ''), start_s: n.start_s, end_s: n.end_s ?? null, user_note: n.text, thread: editor.noteThread(n) })),
        how_to_answer: `Answer all notes: ${PROTOCOL} edit_at {edit: "${r.edit}", at_s} shows the clips under a note; change them with edit_command (edit "${r.edit}").`,
        answer_with: 'complete_request with this request_id and note = one line on what you did across the notes' });
      continue;
    }
    const { d, n } = noteOf(r); if (!d || !n || n.status === 'done') continue;
    out.push({ request_id: r.id, kind: KIND, edit: r.edit, video: d.name, note_id: r.note, at: clock(n.start_s) + (n.end_s != null ? ' - ' + clock(n.end_s) : ''), start_s: n.start_s, end_s: n.end_s ?? null,
      user_note: n.text, thread: editor.noteThread(n), asked: r.createdAt, taken_by: r.by || undefined,
      how_to_answer: `${ASKS[r.ask]?.task ? ASKS[r.ask].task + ' ' : ''}${PROTOCOL} edit_at {edit: "${r.edit}", at_s: ${n.start_s}${n.end_s != null ? `, to_s: ${n.end_s}` : ''}} shows the clips under it; change them with edit_command (edit "${r.edit}"); new footage: edit_footage, then the "replace" command.`,
      answer_with: 'complete_request with this request_id, note = what you did, and result: done | partly | not_done (only done closes his note)' });
  }
  return out;
}

// In every process (the app and each agent's stdio bridge): a note deleted or marked done ends its request. The app
// replaces this with a hook that also hands new requests out (lib/ai.mjs host).
editor.onNote((e) => { try { noteEvent(e); } catch (err) { console.error('[launchpad edit-ask]', err.message); } });
