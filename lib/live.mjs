// Live editing of a video's script, Google-Docs style: the creator, his other tabs and the agents edit one shared
// document at the same time and see each other's name tags on the blocks they are in.
//
// One "room" per open script file lives in the app's server process: a Yjs document (CRDT) that every page syncs with
// over a WebSocket on the app's own port (/live?project=..&file=..), plus who is there (Yjs awareness: name, color,
// the block one is in or has locked in its box, an agent's last change). The .md on disk stays the copy every other tool reads: the room writes it about a second after a change,
// atomically, with the snapshots of lib/scripts.mjs (before the first write of each opening, then every 10 minutes).
// When another program writes the file (an agent's own Write/Edit tool, a script), the room sees it within a second and
// merges the change as a text diff against the text it last wrote, so neither side is lost and nobody gets a
// conflict screen. Agents can also edit live through MCP (script_join, script_read, script_replace,
// script_insert_after): their edits arrive like anyone's and put their name tag where they changed the text.
// A block somebody has open in a box on the Script step is locked (their awareness state carries `lock`): agent edits
// that touch it are refused, and an outside write to the file that touches it waits until the box closes.
import {localFetch} from './access.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Y, syncProtocol, awarenessProtocol, encoding, decoding, WebSocketServer } from './vendor/live-deps.mjs';
import * as store from './store.mjs';
import * as scripts from './scripts.mjs';
import { diffRuns } from './history.mjs';
import { BASE_URL } from './actions.mjs';
import { MSG_SYNC, MSG_AWARENESS, MSG_CONTROL, LIVE_COLORS } from '../shared/live-sync.mjs';
import { scriptLayout, paragraphDeletion } from '../shared/script.mjs';

const { httpError } = store;
export const WRITE_AFTER_MS = 1000;          // the file follows the document about a second after a change
const POLL_MS = 600;                          // how often an open file is checked for writes by other programs
const ROOM_IDLE_MS = 60e3;                    // a room nobody uses is written and closed after a minute
const AGENT_IDLE_MS = 10 * 60e3;              // an agent leaves "Editing now" after 10 minutes without a call
const COPY_EVERY_MS = 15e3;                   // the project's copy of the live script (for the copy-and-paste prompt)
const LOAD = 'load', DISK = 'disk', RESTORE = 'restore';

const toLF = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
const eolOf = (s) => { const crlf = (s.match(/\r\n/g) || []).length, lf = (s.match(/\n/g) || []).length; return crlf && crlf >= lf - crlf ? '\r\n' : '\n'; };
const frame = (type, write) => { const e = encoding.createEncoder(); encoding.writeVarUint(e, type); write(e); return encoding.toUint8Array(e); };
const send = (ws, buf) => { if (ws.readyState === 1) ws.send(buf, (err) => { if (err) try { ws.close(); } catch { /* gone */ } }); };
const sendControl = (ws, msg) => send(ws, frame(MSG_CONTROL, (e) => encoding.writeVarString(e, JSON.stringify(msg))));
const lineAt = (text, pos) => text.slice(0, pos).split('\n').length;

// ---------- text diff (an outside write, an agent's replacement, a restored version) ----------
// diffRuns (Myers) lives in lib/history.mjs, which also stores the script's older copies as diffs
const offsets = (parts) => { const o = [0]; for (const p of parts) o.push(o[o.length - 1] + p.length); return o; };
/** Narrows one replacement to the characters that really differ. */
function trimHunk(a, from, to, insert) {
  let p = 0; while (p < to - from && p < insert.length && a.charCodeAt(from + p) === insert.charCodeAt(p)) p++;
  let q = 0; while (q < to - from - p && q < insert.length - p && a.charCodeAt(to - 1 - q) === insert.charCodeAt(insert.length - 1 - q)) q++;
  return { from: from + p, to: to - q, insert: insert.slice(p, insert.length - q) };
}
/**
 * The edits that turn text a into text b, as small as practical: lines first, then words inside changed lines, then
 * characters. [{from, to, insert}] in a's offsets, in order, not overlapping.
 */
export function diffHunks(a, b) {
  if (a === b) return [];
  const la = a.match(/[^\n]*\n|[^\n]+$/g) || [], lb = b.match(/[^\n]*\n|[^\n]+$/g) || [];
  const oa = offsets(la), ob = offsets(lb), out = [];
  for (const [a0, a1, b0, b1] of diffRuns(la, lb)) {
    const A = a.slice(oa[a0], oa[a1]), B = b.slice(ob[b0], ob[b1]);
    const ta = A.match(/\s+|\S+/g) || [], tb = B.match(/\s+|\S+/g) || [], ota = offsets(ta), otb = offsets(tb);
    for (const [t0, t1, u0, u1] of diffRuns(ta, tb, 300)) {
      const h = trimHunk(a, oa[a0] + ota[t0], oa[a0] + ota[t1], B.slice(otb[u0], otb[u1]));
      if (h.from < h.to || h.insert) out.push(h);
    }
  }
  return out;
}
// ---------- blocks open in someone's box (locked to everyone else) ----------
/** A position a page sent (Yjs relative position, JSON) as an offset in `doc`'s script text, or null. */
function absPos(json, doc) {
  try {
    const p = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc);
    return p && p.type === doc.getText('md') ? p.index : null;
  } catch { return null; }
}
/** Does any of these edits ({from, to} in the same offsets) change a locked block (its edges included)? */
const lockHit = (hunks, locks) => {
  for (const l of locks) for (const h of hunks) if (!l.ok || (h.from <= l.to && h.to >= l.from)) return l;
  return null;
};
const applyToYText = (ytext, hunks) => { for (let i = hunks.length - 1; i >= 0; i--) { const h = hunks[i]; if (h.to > h.from) ytext.delete(h.from, h.to - h.from); if (h.insert) ytext.insert(h.from, h.insert); } };
const applyToString = (text, hunks) => { let out = text; for (let i = hunks.length - 1; i >= 0; i--) { const h = hunks[i]; out = out.slice(0, h.from) + h.insert + out.slice(h.to); } return out; };

// ---------- agent edits (the same rules in the live document and on disk) ----------
function findOnce(text, needle, what, file) {
  let count = 0, at = -1;
  for (let i = text.indexOf(needle); i >= 0 && count < 1000; i = text.indexOf(needle, i + 1)) { if (at < 0) at = i; count++; }
  if (!count) throw httpError(409, `${what} was not found in ${file}. The text may have changed since you read it: call script_read again and copy the exact text. Nothing was changed.`);
  if (count > 1) throw httpError(409, `${what} occurs ${count} times in ${file}; include more of the surrounding text so it matches exactly once. Nothing was changed.`);
  return at;
}
/** What an agent's replace or insert does to the text: the edits, and the range of the new text to show. */
function planEdit(text, op, args, file) {
  const str = (v, name) => { if (typeof v !== 'string') throw httpError(400, `${name} must be text.`); return toLF(v); };
  if (op === 'replace') {
    const old = str(args.old_text, 'old_text'), neu = str(args.new_text ?? '', 'new_text');
    if (!old) throw httpError(400, 'old_text is empty: give the exact text to replace (to add text, use script_insert_after).');
    const at = findOnce(text, old, 'old_text', file);
    if (!neu.trim()) {
      // Deleting whole spoken paragraphs takes the picture notes under them too, in the same edit: the union of what was asked
      // and each paragraph's deletion with its cue lines and blank lines.
      const L = scriptLayout(text), end = at + old.length;
      const gone = L.blocks.filter((b) => b.type === 'para' && L.zone[b.i] === 'spoken' && b.from >= at && b.to <= end);
      const extra = gone.flatMap((b) => paragraphDeletion(text, b.i).ranges);
      if (gone.length && extra.some((x) => x.from < at || x.to > end)) {
        const spans = [{ from: at, to: end }, ...extra].sort((x, y) => x.from - y.from), merged = [];
        for (const x of spans) { const m = merged[merged.length - 1]; if (m && x.from <= m.to) m.to = Math.max(m.to, x.to); else merged.push({ ...x }); }
        const hunks = merged.map((m) => ({ from: m.from, to: m.to, insert: '' }));
        return { hunks, from: hunks[0].from, to: hunks[0].from, cues: gone.reduce((n, b) => n + paragraphDeletion(text, b.i).cues, 0) };
      }
    }
    const hunks = diffHunks(old, neu).map((h) => ({ ...h, from: h.from + at, to: h.to + at }));
    if (!hunks.length) return { hunks, from: at, to: at, same: true };
    const tail = at + old.length - hunks[hunks.length - 1].to;   // unchanged text after the last change
    return { hunks, from: hunks[0].from, to: at + neu.length - tail };
  }
  if (op === 'insert_after') {
    const anchor = str(args.anchor, 'anchor'), ins = str(args.text, 'text');
    if (!anchor) throw httpError(400, 'anchor is empty: give text that occurs exactly once; the new text goes right after it.');
    if (!ins) throw httpError(400, 'text is empty: nothing to insert.');
    const at = findOnce(text, anchor, 'anchor', file) + anchor.length;
    return { hunks: [{ from: at, to: at, insert: ins }], from: at, to: at + ins.length };
  }
  throw httpError(400, `Unknown live script operation "${op}".`);
}
function page(text, args) {
  const start = Math.min(Math.max(0, Number(args.offset) || 0), text.length), size = Math.min(60000, Math.max(500, Number(args.max_chars) || 20000));
  return { total_chars: text.length, offset: start, next_offset: start + size < text.length ? start + size : null, text: text.slice(start, start + size) };
}

// ---------- rooms ----------
const rooms = new Map();   // lower-cased file path -> Room
let attached = false;
/** True in the app's server process, where the live documents are. */
export const isAttached = () => attached;

class Room {
  constructor(project, lf) {
    Object.assign(this, { key: lf.file.toLowerCase(), dir: lf.dir, file: lf.file, name: lf.name, projectId: project.id });
    const s = scripts.readState(lf.file);
    if (!s) throw httpError(404, `"${lf.name}" is not in the video's script folder.`);
    this.bom = s.bom; this.eol = eolOf(s.text);
    const text = toLF(s.text);
    this.doc = new Y.Doc({ gc: false });   // keeps deleted text, so the text as last written can be rebuilt for a merge
    this.ytext = this.doc.getText('md');
    this.doc.transact(() => this.ytext.insert(0, text), LOAD);
    this.disk = { text, hash: s.hash, mtimeMs: s.mtimeMs, size: s.size };
    this.base = Y.snapshot(this.doc);   // the document state that matches the file on disk
    this.gen = crypto.randomUUID();
    this.conns = new Map();             // WebSocket -> the awareness ids it speaks for
    this.agents = new Map();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null); // the server itself is nobody
    Object.assign(this, { snapshotAt: null, savedAt: null, copyAt: 0, copyPending: false, writeTimer: null, closed: false, moved: false, touched: Date.now(), held: null, forceMerge: false, folder: null });
    this.doc.on('update', (update, origin) => this.onUpdate(update, origin));
    this.awareness.on('update', (changes, origin) => this.onAwareness(changes, origin));
    this.poller = setInterval(() => this.tick(), POLL_MS);
    this.poller.unref?.();
  }

  broadcastControl(msg) { for (const ws of this.conns.keys()) sendControl(ws, msg); }
  onUpdate(update, origin) {
    if (origin === LOAD) return;
    const buf = frame(MSG_SYNC, (e) => syncProtocol.writeUpdate(e, update));
    for (const ws of this.conns.keys()) if (ws !== origin) send(ws, buf);
    this.touched = Date.now();
    this.scheduleWrite();
  }
  onAwareness({ added, updated, removed }, origin) {
    const mine = this.conns.get(origin);
    if (mine) { for (const id of [...added, ...updated]) mine.add(id); for (const id of removed) mine.delete(id); }
    const ids = [...added, ...updated, ...removed];
    if (!ids.length || this.closed) return;
    const buf = frame(MSG_AWARENESS, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, ids)));
    for (const ws of this.conns.keys()) send(ws, buf);
    if (this.held && this.lockSig() !== this.held.sig) setImmediate(() => { if (!this.closed) this.checkDisk(); });   // a box closed: merge what waited
  }

  // ----- blocks open in a box: nobody else changes them -----
  /** The blocks people have open, in `doc`'s offsets: [{from, to, name, client, ok}]. `except`: one page's own box. */
  locks(doc = this.doc, except = null) {
    const out = [];
    for (const [client, st] of this.awareness.getStates()) {
      const l = st?.lock;
      if (!l || client === except || st.user?.agent) continue;
      const from = absPos(l.from, doc), to = absPos(l.to, doc);
      out.push({ from, to, name: st.user?.name || 'someone', client, ok: from != null && to != null && to >= from });
    }
    return out;
  }
  lockSig() { return [...this.awareness.getStates()].filter(([, s]) => s?.lock).map(([c, s]) => c + JSON.stringify(s.lock)).join('|'); }
  /** Refuses a change while somebody else has a box open (restore, new version): their box would be lost. */
  refuseIfLocked(except, what) {
    const l = this.locks(this.doc, except)[0];
    if (l) throw httpError(409, `${l.name} has a block of this script open right now; ${what} when it is closed.`);
  }

  addConn(ws) {
    this.conns.set(ws, new Set());
    this.touched = Date.now();
    ws.on('message', (data) => { try { this.onMessage(ws, data); } catch (err) { console.error('[launchpad live]', err); } });
    ws.on('close', () => this.removeConn(ws));
    ws.on('error', () => { /* close follows */ });
    sendControl(ws, { t: 'hello', gen: this.gen, name: this.name, path: this.file.replace(/\\/g, '/'), savedAt: this.savedAt, mtimeMs: this.disk.mtimeMs });
    send(ws, frame(MSG_SYNC, (e) => syncProtocol.writeSyncStep1(e, this.doc)));
    try { sendControl(ws, { t: 'files', ...this.listFolder() }); } catch { /* the next check sends it */ }   // a page that reconnects may have missed a new version
    const ids = [...this.awareness.getStates().keys()];
    if (ids.length) send(ws, frame(MSG_AWARENESS, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, ids))));
  }
  onMessage(ws, data) {
    if (this.closed) return;
    const dec = decoding.createDecoder(Buffer.isBuffer(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_SYNC);
      syncProtocol.readSyncMessage(dec, e, this.doc, ws);
      if (encoding.length(e) > 1) send(ws, encoding.toUint8Array(e));
    } else if (type === MSG_AWARENESS) awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), ws);
  }
  removeConn(ws) {
    const ids = this.conns.get(ws);
    this.conns.delete(ws);
    this.touched = Date.now();
    if (ids?.size && !this.closed) awarenessProtocol.removeAwarenessStates(this.awareness, [...ids], null);
  }

  // ----- the file on disk -----
  scheduleWrite() {
    if (this.writeTimer || this.moved || this.closed) return;
    this.writeTimer = setTimeout(() => { this.writeTimer = null; this.write(); }, WRITE_AFTER_MS);
  }
  /** Writes the document to the file now (after merging a change another program made). Returns what happened. */
  write() {
    clearTimeout(this.writeTimer); this.writeTimer = null;
    if (this.moved || this.closed) return null;
    try {
      this.checkDisk();
      if (this.moved) return null;
      if (this.held) return { written: false, held: true, snapshot: null };   // never overwrite an outside write that waits for a box
      const text = this.ytext.toString();
      if (text === this.disk.text) return { written: false, snapshot: null };
      let snapshot = null;
      if (this.snapshotAt == null || scripts.now() - this.snapshotAt >= scripts.SNAPSHOT_EVERY_MS) {
        const s = scripts.readState(this.file);
        if (s) snapshot = scripts.snapshot(this.dir, this.name, s);
        this.snapshotAt = scripts.now();
      }
      const buf = scripts.encode(this.eol === '\n' ? text : text.replace(/\n/g, this.eol), this.bom);
      scripts.writeAtomic(this.file, buf);
      const st = fs.statSync(this.file);
      this.disk = { text, hash: scripts.hashOf(buf), mtimeMs: st.mtimeMs, size: st.size };
      this.base = Y.snapshot(this.doc);
      this.savedAt = Date.now(); this.failed = null;
      this.copy();
      this.broadcastControl({ t: 'saved', at: this.savedAt, snapshot });
      return { written: true, snapshot };
    } catch (err) {
      this.failed = err.message;
      this.broadcastControl({ t: 'unsaved', message: err.message });
      if (!this.closed) this.writeTimer = setTimeout(() => { this.writeTimer = null; this.write(); }, 2000);
      return null;
    }
  }
  /**
   * Another program changed the file: merge its change into the document (both sides kept). A change to a block that
   * somebody has open in a box waits ("held"): the file is left as that program wrote it, the document is not written
   * over it, and the merge happens as soon as the box is closed.
   */
  checkDisk() {
    let st;
    try { st = fs.statSync(this.file); } catch { return this.markMoved(scripts.defaultScript(scripts.scriptFiles(this.dir)), 'gone'); }
    if (st.mtimeMs === this.disk.mtimeMs && st.size === this.disk.size) { this.held = null; return; }
    if (this.held && !this.forceMerge && st.mtimeMs === this.held.mtimeMs && st.size === this.held.size && this.lockSig() === this.held.sig) return;
    const s = scripts.readState(this.file);
    if (!s) return this.markMoved(scripts.defaultScript(scripts.scriptFiles(this.dir)), 'gone');
    if (s.hash === this.disk.hash) { this.disk.mtimeMs = s.mtimeMs; this.disk.size = s.size; this.held = null; return; }
    const theirs = toLF(s.text);
    if (!this.merge(theirs)) {
      const first = !this.held;
      this.held = { mtimeMs: s.mtimeMs, size: s.size, sig: this.lockSig() };
      if (first) this.broadcastControl({ t: 'held', names: [...new Set(this.locks().map((l) => l.name))] });
      return;
    }
    this.held = null;
    this.bom = s.bom; this.eol = eolOf(s.text);
    this.disk = { text: theirs, hash: s.hash, mtimeMs: s.mtimeMs, size: s.size };
    this.broadcastControl({ t: 'merged', at: Date.now() });
    if (this.ytext.toString() !== theirs) this.scheduleWrite();   // edits of ours that the file does not have yet
  }
  /** Merges the file's text into the document. False (nothing changed) when it would change a block open in a box. */
  merge(theirs) {
    const base = this.disk.text;
    if (theirs === base) return true;
    // Rebuild the document as it was when the file was last written, apply the file's change there, and merge that
    // into the live document: Yjs then keeps edits made since (by anyone) next to the outside change.
    let fork = null;
    try { fork = Y.createDocFromSnapshot(this.doc, this.base, new Y.Doc({ gc: false })); } catch { fork = null; }
    const ft = fork?.getText('md');
    if (!fork || ft.toString() !== base) {
      fork?.destroy();
      const cur = this.ytext.toString(), hunks = diffHunks(cur, theirs);
      if (!this.forceMerge && lockHit(hunks, this.locks())) return false;
      console.error('[launchpad live] the text as last written could not be rebuilt; the file\'s text was taken as it is');
      this.doc.transact(() => applyToYText(this.ytext, hunks), DISK);
      this.base = Y.snapshot(this.doc);
      return true;
    }
    const hunks = diffHunks(base, theirs);
    // the open boxes' blocks, found in the text as last written (a block too new to be there counts as hit)
    if (!this.forceMerge && lockHit(hunks, this.locks(fork))) { fork.destroy(); return false; }
    const sv = Y.encodeStateVector(fork);
    fork.transact(() => applyToYText(ft, hunks));
    const update = Y.encodeStateAsUpdate(fork, sv);
    this.base = Y.snapshot(fork);
    fork.destroy();
    Y.applyUpdate(this.doc, update, DISK);
    return true;
  }
  /** Merges a held outside write now, whatever is open (closing, restore, new version). */
  mergeHeld() {
    if (!this.held) return;
    this.forceMerge = true;
    try { this.checkDisk(); } finally { this.forceMerge = false; }
  }
  /** Keeps the project's copy (used by the copy-and-paste AI prompt) close to the live script. */
  copy(now = false) {
    if (!now && Date.now() - this.copyAt < COPY_EVERY_MS) { this.copyPending = true; return; }
    this.copyAt = Date.now(); this.copyPending = false;
    try {
      if (scripts.defaultScript(scripts.scriptFiles(this.dir)) !== this.name) return;
      scripts.syncCopy(store.getProject(this.projectId), this.file, this.eol === '\n' ? this.disk.text : this.disk.text.replace(/\n/g, this.eol));
    } catch { /* the copy is a convenience */ }
  }
  /** The file is gone (moved by "Save as new version" or another program): stop, and tell the pages where to go. */
  markMoved(newest, reason) {
    if (this.moved) return;
    this.moved = true;
    clearTimeout(this.writeTimer); this.writeTimer = null;
    this.broadcastControl({ t: 'moved', name: this.name, newest: newest && newest !== this.name ? newest : null, reason });
    this.close();
  }
  listFolder() {
    const files = scripts.scriptFiles(this.dir);
    return { newest: scripts.defaultScript(files), files: files.map((f) => ({ name: f.name })) };
  }
  /** Other files of the script folder: a version another program saved beside the open one is told to every page, and becomes the project's copy. */
  checkFolder() {
    const l = this.listFolder(), key = JSON.stringify(l);
    if (key === this.folder) return;
    this.folder = key;
    this.broadcastControl({ t: 'files', ...l });
    if (l.newest && l.newest !== this.name) scripts.openScript(store.getProject(this.projectId), l.newest);   // refreshes the project's copy
  }
  tick() {
    if (this.closed) return;
    const now = Date.now();
    try { this.checkDisk(); } catch (err) { console.error('[launchpad live] reading the script failed:', err.message); }
    if (this.closed) return;
    try { this.checkFolder(); } catch { /* the folder is away for a moment: the next check reads it */ }
    for (const a of [...this.agents.values()]) if (now - a.seen > AGENT_IDLE_MS) this.dropAgent(a);
    if (this.copyPending && now - this.copyAt >= COPY_EVERY_MS) this.copy(true);
    if (!this.conns.size && !this.agents.size && now - this.touched > ROOM_IDLE_MS) this.close();
  }
  close() {
    if (this.closed) return;
    if (!this.moved) { this.mergeHeld(); this.write(); }
    if (this.copyPending && !this.moved) this.copy(true);
    this.closed = true;
    clearInterval(this.poller); clearTimeout(this.writeTimer);
    for (const a of [...this.agents.values()]) this.dropAgent(a);
    for (const ws of this.conns.keys()) { try { ws.close(4000, 'closed'); } catch { /* gone */ } }
    this.conns.clear();
    this.awareness.destroy(); this.doc.destroy();
    if (rooms.get(this.key) === this) rooms.delete(this.key);
  }

  // ----- agents -----
  agent({ id, name }) {
    // the same name again from a new session (the agent restarted): it takes the old one's place, no second cursor
    for (const other of [...this.agents.values()]) if (other.id !== id && name && other.name === name) this.dropAgent(other);
    let ag = this.agents.get(id);
    if (!ag) {
      const used = new Set([...this.awareness.getStates().values()].map((s) => s?.user?.color));
      const color = LIVE_COLORS.find((c) => !used.has(c)) || LIVE_COLORS[this.agents.size % LIVE_COLORS.length];
      const doc = new Y.Doc(), aw = new awarenessProtocol.Awareness(doc);   // its own awareness id: its own cursor
      ag = { id, name, color, doc, aw, seen: Date.now(), flashes: 0, origin: { agent: id } };
      aw.on('update', ({ added, updated, removed }) => {
        if (!this.closed) awarenessProtocol.applyAwarenessUpdate(this.awareness, awarenessProtocol.encodeAwarenessUpdate(aw, [...added, ...updated, ...removed]), 'agent');
      });
      aw.setLocalState({ user: { name, color, colorLight: color + '33', agent: true }, cursor: null });
      this.agents.set(id, ag);
    } else if (name && name !== ag.name) {
      ag.name = name;
      ag.aw.setLocalStateField('user', { ...ag.aw.getLocalState().user, name });
    }
    ag.seen = this.touched = Date.now();
    return ag;
  }
  dropAgent(ag) {
    this.agents.delete(ag.id);
    ag.aw.destroy();   // its state goes to null first, which takes its cursor off every page
    ag.doc.destroy();
  }
  /** Puts the agent's cursor at the end of what it changed and flashes the changed range in its color. */
  mark(ag, from, to) {
    const rel = (i, assoc) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(this.ytext, i, assoc));
    ag.flashes++;
    ag.aw.setLocalState({ ...ag.aw.getLocalState(), cursor: { anchor: rel(to, 0), head: rel(to, 0) }, flash: to > from ? { id: ag.flashes, from: rel(from, 0), to: rel(to, -1), at: Date.now() } : null });
  }
  editingNow() { return [...new Set([...this.awareness.getStates().values()].map((s) => s?.user?.name).filter(Boolean))]; }
}

// Read the most recent collaborative text, even during the write debounce.
export function currentText(file) {
  return rooms.get(path.resolve(file).toLowerCase())?.ytext.toString();
}

function openRoom(project, lf) {
  const key = path.resolve(lf.file).toLowerCase();
  let room = rooms.get(key);
  if (!room || room.closed) { room = new Room(project, lf); rooms.set(key, room); }
  room.projectId = project.id;
  room.touched = Date.now();
  return room;
}
/** Writes every open script and closes its room (tests, shutdown). */
export function closeAll() { for (const r of [...rooms.values()]) r.close(); }

// ---------- the WebSocket ----------
/** Serves /live on the app's HTTP server. `allowed(req)` is the same Host/Origin check the rest of the app uses. */
export function attach(server, { allowed = () => true } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { socket.destroy(); return; }
    if (url.pathname !== '/live' || !allowed(req)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    wss.handleUpgrade(req, socket, head, (ws) => connection(ws, url.searchParams));
  });
  attached = true;
  return wss;
}
function connection(ws, q) {
  let room, project;
  try {
    project = store.getProject(q.get('project') || '');
    room = openRoom(project, scripts.liveFile(project, q.get('file') || null));
  } catch (err) {
    let newest = null;
    if (err.status === 404 && project) { try { newest = scripts.liveFile(project, null).name; } catch { /* no script at all */ } }
    sendControl(ws, { t: 'error', status: err.status || 500, message: err.status ? err.message : 'The script could not be opened.', newest });
    if (!err.status) console.error('[launchpad live]', err);
    ws.close(4004);
    return;
  }
  const gen = q.get('gen');
  if (gen && gen !== room.gen) { sendControl(ws, { t: 'reset' }); ws.close(4001); return; }
  room.addConn(ws);
}

// ---------- the Script step's Versions and Save as new version, while the script is live ----------
/** Puts a version's or snapshot's text into the live document (and the file), after snapshotting the file as it is. */
export function restoreLive(project, { name, rel, clientId = null }) {
  const room = openRoom(project, scripts.liveFile(project, name));
  const from = scripts.readVersion(project, rel);
  room.refuseIfLocked(clientId, 'restore it');
  room.mergeHeld();
  room.write();   // the latest edits into the file first, so the snapshot holds them
  const s = scripts.readState(room.file);
  const snapshot = s ? scripts.snapshot(room.dir, room.name, s) : null;
  room.snapshotAt = scripts.now();
  const cur = room.ytext.toString();
  room.doc.transact(() => applyToYText(room.ytext, diffHunks(cur, toLF(from.text))), RESTORE);
  room.write();
  return { ok: true, snapshot };
}
/**
 * Writes the live text as the next _vNNN file and archives the old one. The same live document carries on as the new
 * file: every page
 * keeps its document, its connection, an open box and its place, and only learns the new name ('renamed').
 * A block open in someone's box does not stop it: what is in the box goes into the new file when it is kept.
 */
export function newVersionLive(project, { name, clientId = null }) {   // eslint-disable-line no-unused-vars
  const room = openRoom(project, scripts.liveFile(project, name));
  room.mergeHeld();
  room.write();
  const s = scripts.readState(room.file);
  const from = room.name;
  const r = scripts.newVersion(project, { name: room.name, text: s.text, baseHash: s.hash });
  const lf = scripts.liveFile(project, r.name), ns = scripts.readState(lf.file);
  if (!ns) { room.markMoved(r.name, 'new-version'); return r; }   // cannot happen: newVersion just wrote it
  if (rooms.get(room.key) === room) rooms.delete(room.key);
  Object.assign(room, { key: path.resolve(lf.file).toLowerCase(), file: lf.file, dir: lf.dir, name: lf.name, snapshotAt: scripts.now() });   // the archive holds this text: no snapshot of it
  room.bom = ns.bom; room.eol = eolOf(ns.text);
  room.disk = { text: toLF(ns.text), hash: ns.hash, mtimeMs: ns.mtimeMs, size: ns.size };
  room.base = Y.snapshot(room.doc);
  rooms.set(room.key, room);
  room.broadcastControl({ t: 'renamed', name: lf.name, from, path: lf.file.replace(/\\/g, '/') });
  room.copy(true);
  return r;
}

// ---------- agents (MCP tools) ----------
const cleanName = (s) => String(s || '').replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
/** One agent operation in this process: join, read, replace, insert_after. */
export function agentOp(op, args, agent) {
  if (!/^[\w.-]{1,80}$/.test(String(agent?.id || ''))) throw httpError(400, 'agent id missing.');
  const project = store.getProject(String(args.project_id || ''));
  const lf = scripts.liveFile(project, args.file ? String(args.file) : null);
  const room = openRoom(project, lf);
  const ag = room.agent({ id: agent.id, name: cleanName(agent.name) || 'An agent' });
  const where = { file: lf.name, path: lf.file.replace(/\\/g, '/'), live_script: lf.isLive };
  const text = room.ytext.toString();
  const inUse = () => room.locks().filter((l) => l.ok).map((l) => ({ by: l.name, line_from: lineAt(text, l.from), line_to: lineAt(text, l.to) }));
  if (op === 'join') {
    return { ...where, joined_as: ag.name, chars: text.length, lines: text.split('\n').length, editing_now: room.editingNow(), blocks_in_use: inUse(),
      note: 'You are in "Editing now" with your own name tag. Read with script_read, change with script_replace or script_insert_after; the file on disk follows about a second after each change. A block someone has open (blocks_in_use) cannot be changed until they close it.' };
  }
  if (op === 'read') return { ...where, ...page(text, args), editing_now: room.editingNow(), blocks_in_use: inUse() };
  const plan = planEdit(text, op, args, lf.name);
  if (plan.same) return { ...where, changed: false, note: 'old_text and new_text are the same; nothing changed.' };
  const hit = lockHit(plan.hunks, room.locks());
  if (hit) throw httpError(409, `Block in use by ${hit.name}, retry later: ${hit.name} has the block at line ${hit.ok ? lineAt(text, hit.from) : '?'} open right now. Nothing was changed; edit another part meanwhile, or try this again in a minute.`);
  room.doc.transact(() => applyToYText(room.ytext, plan.hunks), ag.origin);
  room.mark(ag, plan.from, plan.to);
  return { ...where, changed: true, line: lineAt(room.ytext.toString(), plan.from), ...(plan.cues ? { picture_notes_removed: plan.cues } : {}), note: `Done: the creator sees the change and your name tag there now; the file on disk follows within about a second.${plan.cues ? ` The deleted paragraph's ${plan.cues} picture note line(s) went with it.` : ''}` };
}

/** The same operation on the file itself, for when the app with the live document is not running. */
function offlineOp(op, args, agent, why) {
  const project = store.getProject(String(args.project_id || ''));
  const lf = scripts.liveFile(project, args.file ? String(args.file) : null);
  const s = scripts.readState(lf.file);
  if (!s) throw httpError(404, `"${lf.name}" is not in the video's script folder.`);
  const text = toLF(s.text), where = { file: lf.name, path: lf.file.replace(/\\/g, '/'), live_script: lf.isLive, live: false, note: why };
  if (op === 'join') return { ...where, chars: text.length, lines: text.split('\n').length };
  if (op === 'read') return { ...where, ...page(text, args) };
  const plan = planEdit(text, op, args, lf.name);
  if (plan.same) return { ...where, changed: false };
  const next = applyToString(text, plan.hunks);
  scripts.saveScript(project, { name: lf.name, text: eolOf(s.text) === '\n' ? next : next.replace(/\n/g, '\r\n'), baseHash: s.hash, session: 'agent-' + agent.id });
  return { ...where, changed: true, line: lineAt(next, plan.from), ...(plan.cues ? { picture_notes_removed: plan.cues } : {}) };
}

/**
 * An MCP tool call. In the app's own process it edits the live document directly; in the stdio bridge (its own
 * process) it asks the running app, and when the app is not running it edits the file on disk.
 */
export async function agentCall(op, args, session = {}) {
  session.liveId ||= `agent-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  if (op === 'join' && args.name) session.liveName = cleanName(args.name);
  const agent = { id: session.liveId, name: session.liveName || session.client || 'An agent' };
  if (attached) return agentOp(op, args, agent);
  let res;
  try { res = await localFetch(`${BASE_URL}/api/live/agent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, args, agent }), signal: AbortSignal.timeout(10000) }); }
  catch { return offlineOp(op, args, agent, 'Launchpad is not running, so there is no live document: this went straight to the file on disk.'); }
  if (!res.headers.get('x-launchpad-live')) return offlineOp(op, args, agent, 'The running Launchpad has no live editing yet (it needs a restart): this went straight to the file on disk, and its Script step picks it up.');
  const data = await res.json().catch(() => null);
  if (!res.ok) throw httpError(res.status, data?.error || `Launchpad answered ${res.status}.`);
  return data;
}
