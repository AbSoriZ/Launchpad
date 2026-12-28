import fs from 'node:fs';
import path from 'node:path';
import { browserFiles } from './browser-driver.mjs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Each path is reviewed. Extra files in the working tree are never packaged.
const PROGRAM = JSON.parse(fs.readFileSync(new URL('./desktop-files.json', import.meta.url),'utf8'));
export const NODE_CHECK = 'const [a,b]=process.versions.node.split(String.fromCharCode(46)).map(Number); process.exit(a>22 || a===22 && b>=12 ? 0 : 1)';
const FILE = 0o100644, RUNS = 0o100755, DIR = 0o040755;

// Shared distribution manifest. The installed Node runtime and personal files never enter an archive.
export function programEntries(root=ROOT) {
  const entries=PROGRAM.map(name => {
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.split('/').some(p=>p.startsWith('.')))
      throw Error('Invalid desktop file path: '+name);
    let file=root;
    for (const part of name.split('/')) {
      file=path.join(file,part);
      if (fs.lstatSync(file).isSymbolicLink()) throw Error('Unexpected link in distribution: '+name);
    }
    return {name, data:fs.readFileSync(file),mode:name==='app.mjs'||name==='mcp-stdio.mjs'?RUNS:FILE};
  });
  for(const file of browserFiles(root)) entries.push({...file,mode:FILE});
  return entries;
}

// Keep the manual beside the launcher, including on macOS where app contents are hidden.
export function guides(root=ROOT) {
  return ['MANUAL.md','SECURITY.md','docs/agents.md'].map(name => {
    const source=fs.readFileSync(path.join(root,name),'utf8');
    return {name,data:Buffer.from(source.replaceAll('(START-HERE.md)','(README.md)')
      .replaceAll('(RELEASE.md)','(https://github.com/AbSoriZ/Launchpad/blob/main/RELEASE.md)')),mode:FILE};
  });
}

export function desktopEntries(platform,root=ROOT){
  if(!['linux','win32'].includes(platform)) throw Error('Unknown desktop target');
  const entries=programEntries(root).map(e=>({...e,name:'Launchpad/app/'+e.name}));
  const win=platform==='win32';
  const launcher=win ? [
    '@echo off','setlocal DisableDelayedExpansion','cd /d "%~dp0"',
    `node -e "${NODE_CHECK}" 2>nul`,
    'if errorlevel 1 (',' echo Install Node.js LTS 22.12 or newer from https://nodejs.org/en/download and reopen Launchpad.',' pause',' exit /b 1',')',
    'if not defined LOCALAPPDATA set "LOCALAPPDATA=%USERPROFILE%\\AppData\\Local"',
    'if not defined LAUNCHPAD_DATA set "LAUNCHPAD_DATA=%LOCALAPPDATA%\\Launchpad"',
    'set "LAUNCHPAD_WINDOW_PROFILE=%LAUNCHPAD_DATA%\\app-window"',
    'set "LAUNCHPAD_LOG=%LAUNCHPAD_DATA%\\app-window.log"',
    'node "app\\app.mjs"','if errorlevel 1 pause',''
  ].join('\r\n') : [
    '#!/bin/sh','set -eu','cd "$(dirname "$0")"',
    `if ! node -e '${NODE_CHECK}' 2>/dev/null; then`,
    '  msg="Install Node.js LTS 22.12 or newer from https://nodejs.org/en/download and reopen Launchpad."',
    '  echo "$msg" >&2; if command -v zenity >/dev/null; then zenity --error --text="$msg"; fi','  exit 1','fi',
    'export LAUNCHPAD_DATA="${LAUNCHPAD_DATA:-${XDG_DATA_HOME:-$HOME/.local/share}/launchpad}"',
    'exec node "$PWD/app/app.mjs"',''
  ].join('\n');
  entries.push({name:'Launchpad/'+(win?'Launchpad.cmd':'Launchpad.sh'),data:Buffer.from(launcher),mode:RUNS});
  for (const item of guides(root)) entries.push({...item,name:'Launchpad/'+item.name});
  entries.push({name:'Launchpad/README.md',data:fs.readFileSync(path.join(root,'START-HERE.md')),mode:FILE});
  return entries;
}


const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** A zip that says it was made on Unix, so each entry's mode (folder, file, program) survives unpacking on a Mac. */
export function zip(entries, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [], central = []; let offset = 0;
  for (const e of entries) {
    const isDir = e.name.endsWith('/'), name = Buffer.from(e.name, 'utf8'), data = isDir ? Buffer.alloc(0) : e.data;
    const packed = data.length ? zlib.deflateRawSync(data, { level: 9 }) : data;
    const method = packed.length < data.length ? 8 : 0, body = method ? packed : data, crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    parts.push(local, name, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE((3 << 8) | 20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE((e.mode * 65536 + (isDir ? 0x10 : 0)) >>> 0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += local.length + name.length + body.length;
  }
  const dirBytes = Buffer.concat(central), end = Buffer.alloc(22), count = entries.length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(dirBytes.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dirBytes, end]);
}

/** Writes the entries as real files (the bundle itself). Marks programs as such where the system can. */
export function writeTree(entries, folder) {
  for (const e of entries) {
    const to = path.join(folder, ...e.name.split('/').filter(Boolean));
    if (e.name.endsWith('/')) fs.mkdirSync(to, { recursive: true });
    else { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, e.data); fs.chmodSync(to, e.mode & 0o777); }
  }
}
