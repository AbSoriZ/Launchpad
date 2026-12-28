// Launchpad transfer format. Only accept the exact stored ZIP records this writer
// emits. This deliberately excludes compressed members, links, comments, extra
// attributes, arbitrary paths, multi-disk archives and third-party ZIP variants.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';

const U16 = 0xffff, U32 = 0xffffffff;
const CHUNK = 512 * 1024;
const MAX_FILES = 100_000, MAX_NAME = 240, MAX_BYTES = 2 ** 40;
const MAX_CENTRAL = MAX_FILES * (46 + MAX_NAME + 28);
const RESERVE = 64 * 1024 * 1024;
const invalid = (message = 'Invalid or unsupported Launchpad project ZIP.') => {
  throw Object.assign(new Error(message), { status: 400 });
};
function check(condition, message) { if (!condition) invalid(message); }
const withinLimit = n => check(Number.isSafeInteger(n) && n >= 0 && n <= MAX_BYTES, 'Project ZIP exceeds the 1 TiB transfer limit.');

// Use Windows-compatible names even on a case-sensitive volume. A directory
// prefix can never be a file, and it has just one spelling in the archive.
function nameValidator() {
  const dirs = new Map(), files = new Set();
  return name => {
    check(typeof name === 'string' && name.length > 0 && name.length <= MAX_NAME, 'Invalid ZIP name length.');
    const parts = name.split('/');
    check(parts.length <= 16, 'ZIP path is too deep.');
    let prefix = '';
    for (const [index, part] of parts.entries()) {
      check(part && !/[^a-z0-9._ -]/i.test(part) && !/^[ .]|[ .]$/.test(part) &&
        !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]) *(?:\.|$)/i.test(part), 'Unsafe ZIP member name.');
      prefix = prefix ? prefix + '/' + part : part;
      const key = prefix.toLowerCase();
      const leaf = index === parts.length - 1;
      check(!files.has(key) && (!dirs.has(key) || (!leaf && dirs.get(key) === prefix)), 'Duplicate or conflicting ZIP member.');
      if (leaf) files.add(key);
      else dirs.set(key, prefix);
    }
  };
}
const put64 = (buf, pos, n) => buf.writeBigUInt64LE(BigInt(n), pos);
function get64(buf, pos) {
  check(pos + 8 <= buf.length);
  const n = Number(buf.readBigUInt64LE(pos));
  withinLimit(n);
  return n;
}

// Keep metadata canonical so the reader can compare both headers byte for byte.
function header({ name, size, offset, crc }, central) {
  const big = size >= U32, far = central && offset >= U32;
  const extra = [...(big ? [size, size] : []), ...(far ? [offset] : [])];
  const extraBytes = extra.length ? 4 + 8 * extra.length : 0;
  const base = central ? 46 : 30;
  const buf = Buffer.alloc(base + name.length + extraBytes);
  buf.writeUInt32LE(central ? 0x02014b50 : 0x04034b50, 0);
  const at = central ? 6 : 4;
  if (central) buf.writeUInt16LE(0x032d, 4); // Unix, version 4.5
  buf.writeUInt16LE(extra.length ? 45 : 20, at);
  buf.writeUInt16LE(0x0808, at + 2); // UTF-8 and signed data descriptor
  buf.writeUInt16LE(33, at + 8); // DOS date 1980-01-01, no source timestamps
  buf.writeUInt32LE(central ? crc : 0, at + 10);
  const field = big ? U32 : central ? size : 0;
  buf.writeUInt32LE(field, at + 14);
  buf.writeUInt32LE(field, at + 18);
  buf.writeUInt16LE(name.length, at + 22);
  buf.writeUInt16LE(extraBytes, at + 24);
  if (central) {
    buf.writeUInt32LE(0o100600 * 65536, 38);
    buf.writeUInt32LE(far ? U32 : offset, 42);
  }
  buf.write(name, base, 'ascii');
  if (extra.length) {
    const pos = base + name.length;
    buf.writeUInt16LE(1, pos);
    buf.writeUInt16LE(extraBytes - 4, pos + 2);
    extra.forEach((n, i) => put64(buf, pos + 4 + i * 8, n));
  }
  return buf;
}
function descriptor({ size, crc }) {
  const big = size >= U32, buf = Buffer.alloc(big ? 24 : 16);
  buf.writeUInt32LE(0x08074b50);
  buf.writeUInt32LE(crc, 4);
  if (big) { put64(buf, 8, size); put64(buf, 16, size); }
  else { buf.writeUInt32LE(size, 8); buf.writeUInt32LE(size, 12); }
  return buf;
}
function trailer(count, bytes, offset) {
  const big = count >= U16 || bytes >= U32 || offset >= U32;
  const at = big ? 76 : 0, buf = Buffer.alloc(at + 22);
  if (big) {
    buf.writeUInt32LE(0x06064b50);
    put64(buf, 4, 44);
    buf.writeUInt16LE(0x032d, 12);
    buf.writeUInt16LE(45, 14);
    put64(buf, 24, count);
    put64(buf, 32, count);
    put64(buf, 40, bytes);
    put64(buf, 48, offset);
    buf.writeUInt32LE(0x07064b50, 56);
    put64(buf, 64, offset + bytes);
    buf.writeUInt32LE(1, 72);
  }
  buf.writeUInt32LE(0x06054b50, at);
  buf.writeUInt16LE(big ? U16 : count, at + 8);
  buf.writeUInt16LE(big ? U16 : count, at + 10);
  buf.writeUInt32LE(big ? U32 : bytes, at + 12);
  buf.writeUInt32LE(big ? U32 : offset, at + 16);
  return buf;
}

async function openRegular(file) {
  const before = await fs.lstat(file);
  check(before.isFile(), 'A regular file is required for a project transfer.');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    check(stat.isFile() && stat.dev === before.dev && stat.ino === before.ino, 'Transfer input changed while opening.');
    return { handle, stat };
  } catch (err) { await handle.close(); throw err; }
}
async function unchanged(handle, stat) {
  const now = await handle.stat();
  check(now.size === stat.size && now.mtimeMs === stat.mtimeMs && now.ctimeMs === stat.ctimeMs,
    'The source changed during transfer. Try again when it is no longer being edited.');
}
async function readAt(handle, pos, size, signal) {
  const buf = Buffer.allocUnsafe(size);
  for (let n = 0; n < size;) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(buf, n, size - n, pos + n);
    check(bytesRead > 0, 'The project transfer ended unexpectedly.');
    n += bytesRead;
  }
  return buf;
}
async function* encode(entries, signal) {
  const validate = nameValidator(), directory = [];
  let offset = 0;
  for (const { name, file, data } of entries) {
    signal?.throwIfAborted();
    check(directory.length < MAX_FILES, 'Too many project files.');
    validate(name);
    check((file === undefined && Buffer.isBuffer(data)) || (typeof file === 'string' && data === undefined));
    const source = file === undefined ? null : await openRegular(file);
    try {
      const size = source ? source.stat.size : data.length;
      withinLimit(size);
      const entry = { name, size, offset, crc: 0 };
      const local = header(entry, false);
      offset += local.length + size + (size >= U32 ? 24 : 16);
      withinLimit(offset);
      yield local;
      for (let pos = 0; pos < size; pos += CHUNK) {
        signal?.throwIfAborted();
        const n = Math.min(CHUNK, size - pos);
        const block = source ? await readAt(source.handle, pos, n, signal) : data.subarray(pos, pos + n);
        entry.crc = crc32(block, entry.crc);
        yield block;
      }
      if (source) await unchanged(source.handle, source.stat);
      yield descriptor(entry);
      directory.push(header(entry, true));
    } finally { await source?.handle.close(); }
  }
  check(directory.length, 'Cannot transfer an empty project.');
  const bytes = directory.reduce((n, record) => n + record.length, 0);
  const end = trailer(directory.length, bytes, offset);
  withinLimit(offset + bytes + end.length);
  for (const record of directory) { signal?.throwIfAborted(); yield record; }
  yield end;
}

/** Stream stored records to a Writable. The pipeline ends it, or destroys it on failure. */
export async function writeZip(entries, writable, { signal } = {}) {
  const source = Readable.from(encode(entries, signal), { objectMode: false, highWaterMark: CHUNK });
  await pipeline(source, writable, { signal });
}

// The fixed end record bounds all subsequent reads. Verify the complete directory,
// sizes and contiguous member layout before creating any output files.
async function readDirectory(handle, length, signal) {
  withinLimit(length);
  check(length >= 22);
  let tail = await readAt(handle, length - 22, 22, signal);
  let count = tail.readUInt16LE(10), bytes = tail.readUInt32LE(12), offset = tail.readUInt32LE(16);
  if (count === U16 || bytes === U32 || offset === U32) {
    check(length >= 98);
    tail = await readAt(handle, length - 98, 98, signal);
    count = get64(tail, 32);
    bytes = get64(tail, 40);
    offset = get64(tail, 48);
  }
  check(count > 0 && count <= MAX_FILES && bytes >= 47 * count && bytes <= MAX_CENTRAL);
  check(offset + bytes + tail.length === length && trailer(count, bytes, offset).equals(tail));
  const directory = await readAt(handle, offset, bytes, signal);
  const entries = [], validate = nameValidator();
  let pos = 0, next = 0;
  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted();
    check(pos + 46 <= bytes);
    const n = directory.readUInt16LE(pos + 28);
    const end = pos + 46 + n + directory.readUInt16LE(pos + 30);
    check(n <= MAX_NAME && end <= bytes);
    const name = directory.toString('latin1', pos + 46, pos + 46 + n);
    validate(name);
    let size = directory.readUInt32LE(pos + 24);
    if (size === U32) size = get64(directory, pos + 46 + n + 4);
    const entry = { name, size, offset: next, crc: directory.readUInt32LE(pos + 16) };
    check(header(entry, true).equals(directory.subarray(pos, end)));
    next += header(entry, false).length + size + (size >= U32 ? 24 : 16);
    check(next <= offset);
    entries.push(entry);
    pos = end;
  }
  check(next === offset && pos === bytes);
  return entries;
}
async function prepareDirectory(emptyDir, entries) {
  const absolute = path.resolve(emptyDir);
  check(absolute !== path.parse(absolute).root, 'Choose a new private transfer directory.');
  const root = path.join(await fs.realpath(path.dirname(absolute)), path.basename(absolute));
  try { await fs.mkdir(root, { mode: 0o700 }); }
  catch (err) { if (err.code !== 'EEXIST') throw err; }
  const stat = await fs.lstat(root);
  check(stat.isDirectory() && !stat.isSymbolicLink() && (process.platform === 'win32' || !(stat.mode & 0o077)) &&
    !(await fs.readdir(root)).length, 'Choose a new private empty transfer directory.');
  const { bsize, bavail } = await fs.statfs(root, { bigint: true });
  check(bsize > 0n);
  const required = entries.reduce((total, entry) =>
    total + (BigInt(entry.size) + bsize - 1n) / bsize + BigInt(entry.name.split('/').length), 0n);
  if (bavail * bsize < required * bsize + BigInt(RESERVE)) {
    throw Object.assign(new Error('Not enough free space to unpack this project.'), { status: 507 });
  }
  return root;
}
async function unpack(handle, entry, root, created, directories, signal) {
  const local = header(entry, false), end = descriptor(entry);
  const offset = entry.offset + local.length;
  check(local.equals(await readAt(handle, entry.offset, local.length, signal)));
  check(end.equals(await readAt(handle, offset + entry.size, end.length, signal)));
  const parts = entry.name.split('/'), leaf = parts.pop();
  let dir = root;
  for (const part of parts) {
    dir = path.join(dir, part);
    if (!directories.has(dir)) {
      await fs.mkdir(dir, { mode: 0o700 });
      directories.add(dir);
    }
  }
  const destination = path.join(dir, leaf);
  const out = await fs.open(destination, 'wx', 0o600);
  created.push(destination);
  try {
    let crc = 0;
    for (let pos = 0; pos < entry.size; pos += CHUNK) {
      const buf = await readAt(handle, offset + pos, Math.min(CHUNK, entry.size - pos), signal);
      crc = crc32(buf, crc);
      for (let n = 0; n < buf.length;) {
        signal?.throwIfAborted();
        const { bytesWritten } = await out.write(buf, n, buf.length - n);
        check(bytesWritten > 0, 'Unable to write project data.');
        n += bytesWritten;
      }
    }
    check(crc === entry.crc, 'The project ZIP failed the integrity check.');
  } finally { await out.close(); }
}

/** Unpack only Launchpad transfer ZIPs into a freshly created private staging
 * directory. Only call this in a trusted private parent, never in a live project.
 * The caller publishes the staging directory after project-level validation. */
export async function extractZip(zipFile, emptyDir, { signal } = {}) {
  signal?.throwIfAborted();
  const { handle, stat } = await openRegular(zipFile);
  const created = [], directories = new Set();
  try {
    const entries = await readDirectory(handle, stat.size, signal);
    signal?.throwIfAborted();
    const root = await prepareDirectory(emptyDir, entries);
    for (const entry of entries) {
      signal?.throwIfAborted();
      await unpack(handle, entry, root, created, directories, signal);
    }
    await unchanged(handle, stat);
    signal?.throwIfAborted();
    return entries.map(entry => entry.name);
  } catch (err) {
    // Never recursively remove a caller-supplied path or any pre-existing file.
    for (const file of created.reverse()) await fs.unlink(file).catch(() => {});
    for (const dir of [...directories].reverse()) await fs.rmdir(dir).catch(() => {});
    throw err;
  } finally { await handle.close(); }
}
