#!/usr/bin/env node
// The script history helper for agents and people (no Launchpad window needed). Older copies of a video's script
// are kept as reverse diffs (lib/history.mjs): instead of copying a script file into script/_archive/history by hand,
// run "snapshot"; to read an older copy, run "show".
//
//   node script-history.mjs snapshot <script folder>/<name>.md     a copy of the file as it is now, in _archive/history
//   node script-history.mjs list     <script folder | file.md>     every stored copy (full or diff, size, date)
//   node script-history.mjs show     <stored copy .md or .md.diff> [--out <file>]   the copy, byte for byte
//   node script-history.mjs verify   <script folder>               rebuilds every stored copy and checks it
//   node script-history.mjs pack     <script folder> [--dry-run]   turns the full older copies into diffs (checked
//                                                                  first; replaced files go to the Recycle Bin)

import fs from 'node:fs';
import path from 'node:path';
import * as history from '../lib/history.mjs';

const [cmd, target, ...rest] = process.argv.slice(2);
const flag = (name) => rest.includes(name);
const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
const say = (s) => process.stdout.write(s + '\n');
const die = (s, code = 1) => { process.stderr.write(s + '\n'); process.exit(code); };
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const when = (t) => { const d = new Date(t), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
const stamp = () => when(Date.now()).replace(/[-:]/g, '').replace(' ', '-');
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/** A stored copy's script folder and its path inside it ("_archive/x.md" or "_archive/history/x.md"). */
function locate(p) {
  const abs = path.resolve(String(p || '')).replace(/\.diff$/i, ''), name = path.basename(abs), parent = path.dirname(abs);
  if (path.basename(parent).toLowerCase() === 'history' && path.basename(path.dirname(parent)).toLowerCase() === '_archive') return { dir: path.dirname(path.dirname(parent)), rel: `_archive/history/${name}` };
  if (path.basename(parent).toLowerCase() === '_archive') return { dir: path.dirname(parent), rel: `_archive/${name}` };
  return { dir: parent, rel: null, file: abs };
}
const scriptFolder = (p) => { const abs = path.resolve(String(p || '')); if (isDir(abs)) return abs; const l = locate(abs); return l.dir; };

try {
  if (!cmd || cmd === 'help' || cmd === '--help' || !target) {
    say(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0);
  }
  if (cmd === 'snapshot') {
    const file = path.resolve(target);
    if (!/\.md$/i.test(file) || !fs.statSync(file).isFile()) die('snapshot needs a .md script file.');
    if (locate(file).rel) die('That is already a stored copy; snapshot the live script file instead.');
    const name = history.writeSnapshot(path.dirname(file), path.basename(file), fs.readFileSync(file), stamp());
    say(name ? `Snapshot: ${path.join(path.dirname(file), '_archive', 'history', name).replace(/\\/g, '/')}` : 'No snapshot needed: the newest snapshot of this file is identical.');
  } else if (cmd === 'list') {
    const dir = scriptFolder(target), only = !isDir(path.resolve(target)) ? history.lineOf(path.basename(target)) : null;
    const items = history.storedItems(dir).filter((it) => !only || it.line === only);
    for (const it of items) say(`${when(it.time)}  ${it.diff ? 'diff' : 'full'}  ${kb(it.size).padStart(9)} (${kb(it.bytes)} on disk)  ${it.rel}`);
    const full = items.reduce((s, it) => s + it.size, 0), disk = items.reduce((s, it) => s + it.bytes, 0);
    say(`${items.length} stored copies: ${kb(full)} of script, ${kb(disk)} on disk.`);
  } else if (cmd === 'show') {
    const l = locate(target);
    const buf = l.rel ? history.readStored(l.dir, l.rel) : fs.readFileSync(l.file);
    const out = opt('--out');
    if (out) { fs.writeFileSync(path.resolve(out), buf); say(`Wrote ${buf.length} bytes to ${path.resolve(out).replace(/\\/g, '/')}`); }
    else process.stdout.write(buf);
  } else if (cmd === 'verify') {
    const r = history.verify(scriptFolder(target));
    say(r.ok ? `OK: all ${r.copies} stored copies rebuild byte for byte.` : `${r.problems.length} of ${r.copies} stored copies have a problem:\n  ${r.problems.join('\n  ')}`);
    process.exit(r.ok ? 0 : 2);
  } else if (cmd === 'pack') {
    const dir = scriptFolder(target), dry = flag('--dry-run');
    if (!dry && !history.canTrash()) die('This system has no Recycle Bin Launchpad can use, so no full file is replaced.');
    const r = history.pack(dir, { dryRun: dry });
    say(`${r.copies} stored copies checked: every one rebuilds byte for byte${dry ? ' (dry run: nothing written)' : ''}.`);
    say(`${dry ? 'Would turn' : 'Turned'} ${r.converted.length} full copies into diffs: ${kb(r.bytesBefore)} -> ${kb(r.bytesAfter)} on disk.`);
    if (!dry && r.trashed.length) say(`Sent ${r.trashed.length} replaced full files to the Recycle Bin.`);
    if (!dry && r.left.length) say(`${r.left.length} full files could not be sent to the Recycle Bin and stay beside their diffs:\n  ${r.left.join('\n  ')}`);
    if (!dry) { const v = history.verify(dir); say(v.ok ? 'Verified again: OK.' : `Verify found problems:\n  ${v.problems.join('\n  ')}`); if (!v.ok) process.exit(2); }
  } else die(`Unknown command "${cmd}". Commands: snapshot, list, show, verify, pack.`);
} catch (err) { die(err.message); }
