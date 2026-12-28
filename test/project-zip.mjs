// Offline. Run with --large to stream >4 GiB of repeated bytes to a discard sink.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { extractZip, writeZip } from '../lib/project-zip.mjs';

const base = await fs.mkdtemp(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'transfer-zip-'));
const file = name => path.join(base, name);
const empty = Buffer.alloc(0);
const sink = fn => new Writable({ highWaterMark: 1, write(block, enc, cb) { fn(block); setImmediate(cb); } });
try {
  const source = file('source');
  const payload = Buffer.alloc(2 * 1024 * 1024 + 99, 0xab);
  await fs.writeFile(source, payload);
  const entries = [
    { name: 'project.json', data: Buffer.from('{}') },
    { name: 'Media dir/first clip.mp4', file: source },
    { name: 'Media dir/notes.txt', data: empty },
  ];
  const archive = file('project.zip');
  await writeZip(entries, createWriteStream(archive));
  const output = file('extract');
  assert.deepEqual(await extractZip(archive, output), entries.map(e => e.name));
  assert.deepEqual(await fs.readFile(path.join(output, entries[1].name)), payload);
  await assert.rejects(extractZip(archive, output), /empty transfer directory/);
  assert.deepEqual(await fs.readFile(path.join(output, 'project.json')), entries[0].data);
  for (const names of [
    ['../outside'], ['.hidden'], ['x/../file'], ['C:/path'], ['/absolute'], ['a\\b'],
    ['a:b'], ['NUL.txt'], ['file.'], ['a//b'], ['a', 'A'], ['A/b', 'a/c'], ['a', 'a/b'], ['a/b', 'a'],
  ]) await assert.rejects(writeZip(names.map(name => ({ name, data: empty })), sink(() => {})), { status: 400 });

  const raw = await fs.readFile(archive);
  const central = raw.readUInt32LE(raw.length - 6);
  const damaged = file('damaged.zip'), stage = file('staging');
  await fs.mkdir(stage, { mode: 0o700 });
  for (const mutate of [
    b => { b[raw.indexOf(payload.subarray(0, 16))] ^= 1; }, // CRC
    b => { b[0] ^= 1; }, // bad local header
    b => { b[central + 42] ^= 1; }, // invalid offset
    b => { b.writeUInt32LE(0o120777 * 65536, central + 38); }, // non-regular file mode
    b => { b.write('../', central + 46); },
    b => { b.writeUInt32LE(0xffffffff, b.length - 10); },
  ]) {
    const copy = Buffer.from(raw);
    mutate(copy);
    await fs.writeFile(damaged, copy);
    await assert.rejects(extractZip(damaged, stage), { status: 400 });
    assert.deepEqual(await fs.readdir(stage), []);
  }

  const writeAbort = new AbortController();
  await assert.rejects(writeZip(entries, sink(() => writeAbort.abort()), { signal: writeAbort.signal }), { name: 'AbortError' });
  const readAbort = new AbortController();
  readAbort.abort();
  await assert.rejects(extractZip(archive, stage, { signal: readAbort.signal }), { name: 'AbortError' });

  if (process.argv.includes('--large')) {
    // Re-use the same input buffer so neither memory nor disk scales with this logical archive.
    const block = Buffer.alloc(1024 * 1024, 2);
    const many = Array.from({ length: 4097 }, (_, i) => ({ name: i + '.bin', data: block }));
    let last, bytes = 0;
    await writeZip(many, new Writable({
      write(chunk, enc, done) { last = chunk; bytes += chunk.length; done(); },
    }));
    assert(bytes > 2 ** 32);
    assert.equal(last.readUInt32LE(0), 0x06064b50);
    assert.equal(last.readBigUInt64LE(32), BigInt(many.length));
    assert(last.readBigUInt64LE(48) > 0xffffffffn);
    assert.equal(last.readUInt32LE(56), 0x07064b50);
    assert.equal(last.readUInt32LE(76), 0x06054b50);
    console.log('ZIP64 offsets verified over 4 GiB.');
  }
  console.log('Project transfer ZIP checks passed.');
} finally {
  await fs.rm(base, { recursive: true, force: true, maxRetries: 3 });
}
