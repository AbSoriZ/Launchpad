// The script's older copies, stored as reverse diffs.
//
// The live script (script/<name>.md) is always a full file; other tools read only that. Every older copy Launchpad
// keeps (old versions in script/_archive, snapshots in script/_archive/history) belongs to one line of copies per
// script (its name without version and date). Ordered by time, the newest copy of each line stays a full .md and
// every older one is stored as "<name>.md.diff": a unified diff that, applied to the next copy, gives this copy back
// byte for byte (line ends, BOM and a missing last line break included: lines are compared as raw bytes). The file
// names the copy it applies to and the SHA-1 of what it rebuilds, so a rebuild is checked. When a new copy is stored,
// the one before it is turned into a diff against it; a full file is replaced only after its diff was read back from
// disk and rebuilt it exactly, and the replaced file goes to the Recycle Bin (never a hard delete).
// No dependency on the rest of the app: tools/script-history.mjs (the agents' snapshot helper) runs it as well.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

export const DIFF = '.diff';
const STAMP_RE = /_(\d{8})-(\d{6})(?:-\d+)?\.md$/i;
const SUBS = ['_archive', '_archive/history'];
const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const fail = (status, message) => Object.assign(new Error(message), { status });
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const L = (s) => Buffer.from(String(s), 'utf8').toString('latin1');   // a name into the diff's byte string
const U = (s) => Buffer.from(String(s), 'latin1').toString('utf8');   // and back

// ---------- text diff ----------
/** Myers diff of two arrays: the changed runs [aStart, aEnd, bStart, bEnd], or one run when they differ in too many places. */
export function diffRuns(a, b, maxD = 500) {
  const n = a.length, m = b.length;
  let s = 0; while (s < n && s < m && a[s] === b[s]) s++;
  let e = 0; while (e < n - s && e < m - s && a[n - 1 - e] === b[m - 1 - e]) e++;
  const A = a.slice(s, n - e), B = b.slice(s, m - e), N = A.length, M = B.length;
  if (!N && !M) return [];
  if (!N || !M) return [[s, s + N, s, s + M]];
  const max = Math.min(N + M, maxD), off = max + 1, v = new Int32Array(2 * max + 3), trace = [];
  let found = -1;
  search: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1, y = x - k;
      while (x < N && y < M && A[x] === B[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { found = d; break search; }
    }
  }
  if (found < 0) return [[s, n - e, s, m - e]];
  const same = [];   // the matched pairs, walked back from the end
  let x = N, y = M;
  for (let d = found; d >= 0; d--) {
    const vv = trace[d], k = x - y;
    const pk = k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1]) ? k + 1 : k - 1;
    const px = d > 0 ? vv[off + pk] : 0, py = d > 0 ? px - pk : 0;
    while (x > px && y > py) { same.push([x - 1, y - 1]); x--; y--; }
    x = px; y = py;
  }
  const runs = [];
  let pa = 0, pb = 0;
  for (let i = same.length - 1; i >= 0; i--) { const [ia, ib] = same[i]; if (ia > pa || ib > pb) runs.push([s + pa, s + ia, s + pb, s + ib]); pa = ia + 1; pb = ib + 1; }
  if (pa < N || pb < M) runs.push([s + pa, s + N, s + pb, s + M]);
  return runs;
}

/** Lines of a byte string, each with its own "\n" (the last one may have none). */
const linesOf = (s) => s.match(/[^\n]*\n|[^\n]+$/g) || [];
const NO_EOL = '\\ No newline at end of file\n';
/** 'lf' (no CR at all), 'crlf' (every line break is CR LF, no other CR) or 'mixed'. */
const eolKind = (s) => (!s.includes('\r') ? 'lf' : (s.match(/\r\n/g) || []).length === (s.match(/\n/g) || []).length && (s.match(/\r/g) || []).length === (s.match(/\n/g) || []).length ? 'crlf' : 'mixed');

/**
 * The reverse diff that turns `baseBuf` (the next copy) into `buf` (this copy): a unified diff without context lines
 * under a short header. Bytes in, bytes out.
 */
export function makePatch(baseBuf, buf, { of, base, mtimeMs }) {
  // Copies saved by different tools often differ only in line ends (CR LF or LF), which makes every line differ.
  // When each copy uses one style throughout, the lines are compared without the CR and the header says which
  // style this copy has ("eol"), so the rebuild puts it back; the SHA-1 check still covers every byte.
  let a = baseBuf.toString('latin1'), b = buf.toString('latin1'), eol = null;
  const ka = eolKind(a), kb = eolKind(b);
  if (ka !== kb && ka !== 'mixed' && kb !== 'mixed') { eol = kb; a = a.replace(/\r\n/g, '\n'); b = b.replace(/\r\n/g, '\n'); }
  const A = linesOf(a), B = linesOf(b);
  const out = [
    '# Launchpad: an older copy of the script, stored as a reverse diff against a newer copy (git-like). Rebuild it with\n',
    '#   node "tools/script-history.mjs" show "<this file>"\n',
    `# of: ${L(of)}\n`, `# base: ${L(base)}\n`, `# sha1: ${sha1(buf)}\n`, `# size: ${buf.length}\n`, `# mtime: ${new Date(mtimeMs || Date.now()).toISOString()}\n`, ...(eol ? [`# eol: ${eol}\n`] : []),
    `--- ${L(base)}\n`, `+++ ${L(of)}\n`,
  ];
  const put = (sign, line) => { out.push(sign + line); if (!line.endsWith('\n')) out.push('\n', NO_EOL); };
  for (const [a0, a1, b0, b1] of diffRuns(A, B, 2000)) {
    out.push(`@@ -${a1 > a0 ? a0 + 1 : a0},${a1 - a0} +${b1 > b0 ? b0 + 1 : b0},${b1 - b0} @@\n`);
    for (let i = a0; i < a1; i++) put('-', A[i]);
    for (let i = b0; i < b1; i++) put('+', B[i]);
  }
  return Buffer.from(out.join(''), 'latin1');
}

/** The header of a stored diff: { of, base, sha1, size, mtimeMs }. */
export function readHeader(patchBuf) {
  const head = {};
  for (const line of linesOf(patchBuf.subarray(0, 8192).toString('latin1'))) {
    if (!line.startsWith('#')) break;
    const m = /^# (of|base|sha1|size|mtime|eol): (.*)\n?$/.exec(line);
    if (m) head[m[1]] = U(m[2]);
  }
  if (!head.base || !/^[0-9a-f]{40}$/.test(head.sha1 || '')) throw fail(500, 'This is not a Launchpad script diff (its header is missing).');
  return { of: head.of, base: head.base, sha1: head.sha1, size: Number(head.size), mtimeMs: Date.parse(head.mtime) || 0, eol: head.eol === 'crlf' || head.eol === 'lf' ? head.eol : null };
}

/** Applies a reverse diff to the next copy's bytes. Throws when the diff does not fit it exactly. */
export function applyPatch(baseBuf, patchBuf) {
  const { eol } = readHeader(patchBuf);
  let a = baseBuf.toString('latin1');
  if (eol) a = a.replace(/\r\n/g, '\n');
  const A = linesOf(a), P = linesOf(patchBuf.toString('latin1'));
  const out = [];
  let pos = 0, i = 0;
  while (i < P.length && !P[i].startsWith('@@')) i++;
  while (i < P.length) {
    const h = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@\n$/.exec(P[i++]);
    if (!h) throw fail(500, 'The script diff is damaged (a bad hunk line).');
    const aLen = +h[2], bLen = +h[4], at = aLen ? +h[1] - 1 : +h[1];
    if (at < pos || at + aLen > A.length) throw fail(500, 'The script diff does not fit the copy it is based on.');
    for (let k = pos; k < at; k++) out.push(A[k]);
    const take = (sign) => {
      let line = P[i++];
      if (line?.[0] !== sign) throw fail(500, 'The script diff is damaged (a missing line).');
      line = line.slice(1);
      if (P[i] === NO_EOL) { line = line.slice(0, -1); i++; }
      return line;
    };
    for (let k = 0; k < aLen; k++) if (take('-') !== A[at + k]) throw fail(500, 'The script diff does not fit the copy it is based on.');
    for (let k = 0; k < bLen; k++) out.push(take('+'));
    pos = at + aLen;
  }
  for (let k = pos; k < A.length; k++) out.push(A[k]);
  const text = out.join('');
  return Buffer.from(eol === 'crlf' ? text.replace(/\n/g, '\r\n') : text, 'latin1');
}

// ---------- stored copies ----------
/** The file that holds a stored copy ("_archive/x.md"): the full x.md, or x.md.diff. preferDiff: the diff when both exist. */
function physical(dir, rel, preferDiff = false) {
  const full = path.join(dir, rel), diff = full + DIFF;
  if (preferDiff && isFile(diff)) return { file: diff, diff: true };
  if (isFile(full)) return { file: full, diff: false };
  if (isFile(diff)) return { file: diff, diff: true };
  return null;
}
const normRel = (rel) => String(rel || '').replace(/\\/g, '/').replace(/\.diff$/i, '');

/** The bytes of a stored copy, rebuilt through its diffs and checked against each one's SHA-1. */
export function readStored(dir, rel, { preferDiff = false } = {}) {
  rel = normRel(rel);
  const chain = [], seen = new Set();
  for (let cur = rel; ;) {
    if (seen.has(cur.toLowerCase())) throw fail(500, `The diffs of ${rel} go round in a circle; it cannot be rebuilt.`);
    seen.add(cur.toLowerCase());
    const p = physical(dir, cur, preferDiff);
    if (!p) throw fail(404, chain.length ? `${rel} is stored as a diff against ${cur}, which is missing, so it cannot be rebuilt. Put ${cur} back (it may be in the Recycle Bin).` : `${rel} is not there.`);
    const buf = fs.readFileSync(p.file);
    if (!p.diff) {
      let out = buf;
      for (let k = chain.length - 1; k >= 0; k--) {
        out = applyPatch(out, chain[k].buf);
        if (sha1(out) !== chain[k].head.sha1) throw fail(500, `${chain[k].rel} did not rebuild exactly (its check sum differs).`);
      }
      return out;
    }
    const head = readHeader(buf);
    chain.push({ rel: cur, buf, head });
    cur = normRel(head.base);
    if (chain.length > 20000) throw fail(500, `The diffs of ${rel} are too deep.`);
  }
}

/** Size, date and SHA-1 of a stored copy as it was, without rebuilding it. null when it is not there. */
export function statStored(dir, rel) {
  rel = normRel(rel);
  const p = physical(dir, rel);
  if (!p) return null;
  if (!p.diff) { const st = fs.statSync(p.file); return { size: st.size, mtimeMs: st.mtimeMs, stored: 'full', bytes: st.size, sha1: null }; }
  const fd = fs.openSync(p.file, 'r');
  try {
    const buf = Buffer.alloc(8192), n = fs.readSync(fd, buf, 0, 8192, 0), head = readHeader(buf.subarray(0, n));
    return { size: head.size, mtimeMs: head.mtimeMs || fs.statSync(p.file).mtimeMs, stored: 'diff', bytes: fs.statSync(p.file).size, sha1: head.sha1 };
  } finally { fs.closeSync(fd); }
}
/** The SHA-1 of a stored copy (from its diff's header, or of the full file). */
export const sha1Stored = (dir, rel) => statStored(dir, rel)?.sha1 || sha1(readStored(dir, rel));

/** The stored copies of one folder ("_archive" or "_archive/history"): logical .md names, a diff counted once. */
export function storedIn(dir, sub) {
  const names = new Map();
  for (const e of list(path.join(dir, sub))) {
    if (!e.isFile() || e.name.startsWith('.') || !/\.md(\.diff)?$/i.test(e.name)) continue;
    const name = e.name.replace(/\.diff$/i, '');
    names.set(name.toLowerCase(), name);
  }
  return [...names.values()].map((name) => ({ name, rel: `${sub}/${name}`, sub }));
}

/** Which line of copies a stored file belongs to: the script's name without version, date and extension. */
export function lineOf(name) {
  let n = String(name).replace(/\.diff$/i, '').replace(STAMP_RE, '.md').replace(/\.md\.md$/i, '.md');
  const m = /^(.+?)_v\d{2,}/i.exec(n);
  return (m ? m[1] : n.replace(/\.md$/i, '')).toLowerCase();
}
const stampTime = (name) => { const m = STAMP_RE.exec(name); if (!m) return null; const [d, t] = [m[1], m[2]]; return new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6)).getTime(); };

/** Every stored copy of the script folder with its line and time, oldest first within each line. */
export function storedItems(dir) {
  const items = [];
  for (const sub of SUBS) {
    for (const it of storedIn(dir, sub)) {
      const st = statStored(dir, it.rel), p = physical(dir, it.rel);
      if (!st) continue;
      const snap = sub === '_archive/history', at = (snap && stampTime(it.name)) || st.mtimeMs;
      items.push({ ...it, line: lineOf(it.name), kind: snap ? 'snapshot' : 'version', time: at, mtimeMs: st.mtimeMs, size: st.size, bytes: st.bytes, diff: p.diff, file: p.file });
    }
  }
  // a snapshot is the file before a write, so at the same second it comes before the version written after it
  return items.sort((a, b) => a.line.localeCompare(b.line) || a.time - b.time || (a.kind === b.kind ? 0 : a.kind === 'snapshot' ? -1 : 1) || a.name.localeCompare(b.name));
}
const lineItems = (dir, line) => storedItems(dir).filter((it) => it.line === line);

// ---------- writing ----------
function writeAtomic(file, buf) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, buf);
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      if (attempt >= 6) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw err; }
      sleepSync(25 * (attempt + 1));
    }
  }
}
/**
 * One writer at a time per script folder (the app and an agent's snapshot helper can run together). waitMs 0: when it
 * is busy, returns usy at once (the app never waits; the copy is folded in at the next write).
 */
function withLock(dir, fn, { waitMs = 8000, busy } = {}) {
  const lock = path.join(dir, '_archive', '.history.lock'), until = Date.now() + waitMs;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (;;) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 60e3) { fs.rmSync(lock, { force: true }); continue; } } catch { continue; }
      if (!waitMs) return busy;
      if (Date.now() > until) throw fail(423, 'Another program is updating this script\'s history right now; try again in a moment.');
      sleepSync(50);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

// The Recycle Bin. Tests (and a test run of the helper) set LAUNCHPAD_TRASH_DIR, or _test.setTrash, to keep it clean.
let trashImpl = null;
export const _test = { setTrash: (fn) => { trashImpl = fn || null; } };
export const canTrash = () => !!trashImpl || !!process.env.LAUNCHPAD_TRASH_DIR || process.platform === 'win32' || process.platform === 'darwin';
/** Sends files to the Recycle Bin (Windows) or the Trash (Mac). wait: returns only when done, true if they are gone. */
export function trash(files, { wait = false } = {}) {
  files = files.filter(Boolean);
  if (!files.length) return true;
  if (trashImpl) { trashImpl(files); return true; }
  const dirEnv = process.env.LAUNCHPAD_TRASH_DIR;
  if (dirEnv) {
    fs.mkdirSync(dirEnv, { recursive: true });
    for (const f of files) { try { fs.renameSync(f, path.join(dirEnv, `${Date.now()}-${crypto.randomBytes(2).toString('hex')}-${path.basename(f)}`)); } catch { /* stays */ } }
    return files.every((f) => !fs.existsSync(f));
  }
  let cmd, args;
  if (process.platform === 'win32') {
    cmd = 'powershell.exe';
    args = ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -AssemblyName Microsoft.VisualBasic; foreach ($f in ($env:LP_TRASH -split "`n")) { if ($f -and (Test-Path -LiteralPath $f)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, "OnlyErrorDialogs", "SendToRecycleBin") } }'];
  } else if (process.platform === 'darwin') {
    cmd = 'osascript';
    args = ['-e', 'on run argv', '-e', 'repeat with f in argv', '-e', 'tell application "Finder" to delete (POSIX file (f as text) as alias)', '-e', 'end repeat', '-e', 'end run', ...files];
  } else return false;
  const opts = { env: { ...process.env, LP_TRASH: files.join('\n') }, windowsHide: true, stdio: 'ignore' };
  if (wait) { spawnSync(cmd, args, { ...opts, timeout: 60e3 }); return files.every((f) => !fs.existsSync(f)); }
  const child = spawn(cmd, args, opts); child.on('error', () => {}); child.unref();
  return true;
}

/** True when `rel`'s diffs lead through `target` (turning target into a diff against rel would make a circle). */
function leadsThrough(dir, rel, target) {
  const seen = new Set();
  for (let cur = normRel(rel); cur && !seen.has(cur.toLowerCase()); ) {
    seen.add(cur.toLowerCase());
    if (cur.toLowerCase() === target.toLowerCase()) return true;
    const p = physical(dir, cur);
    if (!p?.diff) return false;
    cur = normRel(readHeader(fs.readFileSync(p.file)).base);
  }
  return true;
}

/**
 * Turns the full stored copy `item` into a diff against `base`. Only when that is smaller, and only after the diff
 * was written and read back from disk and rebuilt the copy byte for byte; the full file then goes to the Recycle Bin.
 */
function toDiff(dir, item, base, { wait = false } = {}) {
  if (!canTrash() || leadsThrough(dir, base.rel, item.rel)) return false;
  const full = fs.readFileSync(item.file), baseBuf = readStored(dir, base.rel);
  const patch = makePatch(baseBuf, full, { of: item.rel, base: base.rel, mtimeMs: item.mtimeMs });
  if (patch.length >= full.length || !applyPatch(baseBuf, patch).equals(full)) return false;
  const target = item.file + DIFF;
  writeAtomic(target, patch);
  try { fs.utimesSync(target, new Date(), new Date(item.mtimeMs)); } catch { /* the header has the date */ }
  let same = false;
  try { same = readStored(dir, item.rel, { preferDiff: true }).equals(full); } catch { same = false; }
  if (!same) { fs.rmSync(target, { force: true }); return false; }   // our own file, just written: never trust it
  trash([item.file], { wait });
  return true;
}

/**
 * After a new full copy `rel` was stored: the copy before it in its line becomes a diff against it. A line that
 * already uses diffs is kept that way entirely (full copies written meanwhile by an older Launchpad are folded in too).
 */
export function settle(dir, rel, { waitMs = 8000 } = {}) {
  rel = normRel(rel);
  if (!canTrash()) return [];
  return withLock(dir, () => {
    const items = lineItems(dir, lineOf(path.basename(rel))), i = items.findIndex((it) => it.rel.toLowerCase() === rel.toLowerCase());
    if (i < 1) return [];
    const run = [];
    let j = i - 1;
    while (j >= 0 && !items[j].diff) run.push(items[j--]);
    const done = [];
    let base = items[i];
    for (const it of j >= 0 ? run : run.slice(0, 1)) { if (!toDiff(dir, it, base)) break; done.push(it.rel); base = it; }
    return done;
  }, { waitMs, busy: [] });
}

/**
 * Copies the file's bytes into _archive/history/<stem>_<stamp>.md, unless the newest snapshot of it holds the same
 * bytes; the copy before it then becomes a diff. Returns the snapshot's name, or null when nothing was written.
 */
export function writeSnapshot(dir, name, buf, stamp, { waitMs = 8000 } = {}) {
  const hist = path.join(dir, '_archive', 'history');
  const stem = name.replace(/\.md$/i, '');
  const re = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_\\d{8}-\\d{6}(?:-\\d+)?\\.md$`, 'i');
  const latest = storedIn(dir, '_archive/history').filter((it) => re.test(it.name)).map((it) => ({ ...it, t: statStored(dir, it.rel).mtimeMs })).sort((a, b) => a.t - b.t || a.name.length - b.name.length).pop();
  if (latest) { try { if (sha1Stored(dir, latest.rel) === sha1(buf)) return null; } catch { /* write a new one */ } }
  fs.mkdirSync(hist, { recursive: true });
  let target = path.join(hist, `${stem}_${stamp}.md`);
  for (let n = 2; fs.existsSync(target) || fs.existsSync(target + DIFF); n++) target = path.join(hist, `${stem}_${stamp}-${n}.md`);
  fs.writeFileSync(target, buf, { flag: 'wx' });
  try { settle(dir, `_archive/history/${path.basename(target)}`, { waitMs }); } catch (err) { console.error('[launchpad history]', err.message); }   // the snapshot itself is written either way
  return path.basename(target);
}

/**
 * Turns every full older copy of the folder into a diff against the next one (the newest of each line stays full).
 * Nothing is written unless every copy rebuilds byte for byte in memory first; after writing, every copy is rebuilt
 * again from disk, diffs first, before any full file goes to the Recycle Bin. dryRun: only the check and the plan.
 */
export function pack(dir, { dryRun = false } = {}) {
  return withLock(dir, () => {
    const items = storedItems(dir);
    const original = new Map(items.map((it) => [it.rel, readStored(dir, it.rel)]));
    const lines = new Map();
    for (const it of items) { if (!lines.has(it.line)) lines.set(it.line, []); lines.get(it.line).push(it); }
    const plan = new Map();
    for (const chain of lines.values()) {
      for (let k = chain.length - 2; k >= 0; k--) {
        const it = chain[k], base = chain[k + 1];
        if (it.diff) continue;
        const patch = makePatch(original.get(base.rel), original.get(it.rel), { of: it.rel, base: base.rel, mtimeMs: it.mtimeMs });
        if (patch.length >= original.get(it.rel).length) continue;   // no smaller: stays full
        if (!applyPatch(original.get(base.rel), patch).equals(original.get(it.rel))) throw fail(500, `${it.rel} did not rebuild from its diff; nothing was changed.`);
        plan.set(it.rel, { it, base, patch });
      }
    }
    // in memory, every copy through the planned chain
    const rebuilt = new Map();
    const rebuild = (rel, seen = new Set()) => {
      if (rebuilt.has(rel)) return rebuilt.get(rel);
      if (seen.has(rel)) throw fail(500, `The copies of ${rel} would go round in a circle; nothing was changed.`);
      seen.add(rel);
      const pl = plan.get(rel), it = items.find((x) => x.rel === rel);
      let buf;
      if (pl) buf = applyPatch(rebuild(pl.base.rel, seen), pl.patch);
      else if (it?.diff) { const pb = fs.readFileSync(it.file); buf = applyPatch(rebuild(normRel(readHeader(pb).base), seen), pb); }
      else buf = original.get(rel) || readStored(dir, rel);
      rebuilt.set(rel, buf);
      return buf;
    };
    for (const it of items) if (!rebuild(it.rel).equals(original.get(it.rel))) throw fail(500, `${it.rel} would not rebuild byte for byte; nothing was changed.`);
    const report = { copies: items.length, converted: [...plan.keys()], fullBytes: [...original.values()].reduce((s, b) => s + b.length, 0),
      bytesBefore: items.reduce((s, it) => s + it.bytes, 0), bytesAfter: items.reduce((s, it) => s + (plan.get(it.rel)?.patch.length ?? it.bytes), 0), trashed: [], left: [] };
    if (dryRun || !plan.size) return report;
    const written = [];
    try {
      for (const { it, patch } of plan.values()) { writeAtomic(it.file + DIFF, patch); written.push(it.file + DIFF); try { fs.utimesSync(it.file + DIFF, new Date(), new Date(it.mtimeMs)); } catch { /* header has it */ } }
      for (const it of items) if (!readStored(dir, it.rel, { preferDiff: true }).equals(original.get(it.rel))) throw fail(500, `${it.rel} did not rebuild from disk; the diffs were taken back and nothing was replaced.`);
    } catch (err) { for (const f of written) fs.rmSync(f, { force: true }); throw err; }
    const files = [...plan.values()].map(({ it }) => it.file);
    trash(files, { wait: true });
    report.trashed = files.filter((f) => !fs.existsSync(f)).map((f) => path.relative(dir, f).replace(/\\/g, '/'));
    report.left = files.filter((f) => fs.existsSync(f)).map((f) => path.relative(dir, f).replace(/\\/g, '/'));
    return report;
  });
}

/** Every stored copy rebuilt and checked: { ok, copies, problems }. */
export function verify(dir) {
  const problems = [];
  const items = storedItems(dir);
  for (const it of items) {
    try {
      const a = readStored(dir, it.rel), b = readStored(dir, it.rel, { preferDiff: true });
      if (!a.equals(b)) problems.push(`${it.rel}: the diff and the full file differ`);
      if (a.length !== it.size) problems.push(`${it.rel}: rebuilt ${a.length} bytes, expected ${it.size}`);
    } catch (err) { problems.push(`${it.rel}: ${err.message}`); }
  }
  return { ok: !problems.length, copies: items.length, problems };
}
