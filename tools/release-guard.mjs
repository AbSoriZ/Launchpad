// Run from the repository root. Read only approved files, never personal profiles.
// The current Git index and working files are checked separately to catch partial staging.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// tools/desktop-files.json is the runtime allowlist. Source files and separate reader guides
// are approved here. Only the explicit guide list may ship beside the launcher.
const sourceOnly = [
  'README.md', 'RELEASE.md', 'START-HERE.md', 'CHANGELOG.md', 'THIRD_PARTY.md', 'CONTRIBUTING.md',
  'MANUAL.md', 'docs/agents.md', 'docs/editor.png', 'docs/publishing.md',
  '.github/ISSUE_TEMPLATE/bug_report.md', '.github/ISSUE_TEMPLATE/feature_request.md',
  '.github/pull_request_template.md', '.github/workflows/checks.yml',
  '.github/workflows/release.yml', '.gitignore', 'AGENTS.md', 'SECURITY.md', 'launchpad.ico', 'package-lock.json',
  'launcher/Launcher.cs', 'launcher/Respawn.cs', 'launcher/build.ps1',
  'launcher/mac/Window.swift', 'launcher/mac/build.sh', 'launcher/mac/LaunchpadWindow',
  'test/audio-formats.mjs', 'test/canvas-color.mjs', 'test/desktop-packages.mjs', 'test/desktop-safety.mjs', 'test/edit-ask.mjs',
  'test/editor-commands.mjs', 'test/local-client.mjs', 'test/media-import.mjs',
  'test/graphics-backdrop.mjs', 'test/project-zip.mjs', 'test/transfer.mjs', 'test/packaged-start.mjs', 'test/preview-links.mjs', 'test/providers.mjs', 'test/restart-reload.mjs', 'test/script-newest.mjs',
  'test/rebuild-guard.mjs', 'test/ripple-link.mjs', 'test/security.mjs', 'test/smart-export.mjs', 'test/smoke.mjs', 'test/tooltips.mjs', 'test/workspace-export.mjs', 'test/workspace-paths.mjs', 'test/youtube-search.mjs',
  'tools/browser-driver.mjs', 'tools/build-live.mjs', 'tools/desktop-files.json',
  'tools/make-mac-app.mjs', 'tools/native-zero-mask.patch', 'tools/package-app.mjs',
  'tools/package-desktop.mjs', 'tools/playbook-note.mjs', 'tools/release-guard.mjs',
  'tools/script-history.mjs',
];
const programPath = /^(?:LICENSE|package\.json|(?:app|server|mcp-stdio)\.mjs|(?:lib|shared)\/[\w-]+\.[cm]js|(?:lib|public)\/vendor\/[\w.-]+\.(?:cjs|mjs|js|md|txt)|public\/vendor\/roboto-(?:400|500|700)\.woff2|public\/(?:index\.html|favicon\.ico|dev\/preview\.html|js\/[\w-]+\.js|css\/[\w-]+\.css)|canvas-player\/(?:index\.html|package\.json|(?:player|scripts|tools)\/[\w-]+\.c?js))$/;
const secretRules = [
  ['private key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['provider credential', /(?:\bgh[opusr]_[a-zA-Z0-9]{32,}|\bgithub_pat_[a-zA-Z0-9_]{50,}|\bAIza[\w-]{35}|\bsk-[\w-]{28,}|\bxox[baprs]-[\w-]{20,}|\bAKIA[A-Z0-9]{16})/],
  ['embedded login', /https?:\/\/[^/\s:@]+:[^/\s@]+@/i],
  ['credential literal', /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization)["']?\s*[:=]\s*["'](?:Bearer )?[\w./+=-]{18,}["']/i],
  ['private profile path', /(?:[A-Z]:[\\/]+Users[\\/]+|\/(?:Users|home)\/)(?!(?:me|you|username|user|example|test)[\\/])[\w.-]+[\\/]/i],
];
class Blocked extends Error {}
function requireSafe(ok, reason) {
  if (!ok) throw new Blocked(reason);
}
function scan(file, bytes, origin) {
  const text = bytes.toString('utf8');
  for (const [kind, pattern] of secretRules) {
    requireSafe(!pattern.test(text), origin + ' ' + file + ' contains a possible ' + kind);
  }
}
function safeFile(name) {
  let current = '.';
  for (const segment of name.split('/')) {
    current = path.join(current, segment);
    requireSafe(!fs.lstatSync(current).isSymbolicLink(), 'Links are prohibited in release inputs');
  }
  const stat = fs.statSync(current);
  requireSafe(stat.isFile() && stat.size <= 8 * 1024 * 1024, 'Unexpected file type or size in release inputs');
  return fs.readFileSync(current);
}
function git(args, input) {
  return execFileSync('git', ['--no-optional-locks', ...args], {
    input, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
}
function names(args) {
  return git(['ls-files', '-z', ...args]).toString().split('\0').filter(Boolean);
}
function checkSource() {
  const program = JSON.parse(safeFile('tools/desktop-files.json').toString());
  requireSafe(Array.isArray(program) && program.every(f => typeof f === 'string' && programPath.test(f)), 'Invalid desktop file path');
  const approved = new Set([...sourceOnly, ...program]);
  requireSafe(new Set([...approved].map(s => s.toLowerCase())).size === program.length + sourceOnly.length, 'Duplicate release path');
  const index = names(['--stage']).map(entry => {
    const m = /^100(?:644|755) ([a-f0-9]+) 0\t(.+)$/.exec(entry);
    requireSafe(m && approved.has(m[2]), 'Unapproved Git index entry. Review git status locally');
    return { oid: m[1], file: m[2] };
  });
  const pending = names(['--others', '--exclude-standard']);
  requireSafe(pending.every(f => approved.has(f)), 'Unapproved untracked files. Review git status locally');
  const included = new Set([...index.map(row => row.file), ...pending]);
  for (const file of approved) {
    requireSafe(included.has(file), 'Missing release input ' + file);
    scan(file, safeFile(file), 'Working file');
  }
  const blobs = git(['cat-file', '--batch'], index.map(row => row.oid + '\n').join(''));
  let pos = 0;
  for (const { oid, file } of index) {
    const end = blobs.indexOf(10, pos);
    const [id, type, size] = blobs.toString('ascii', pos, end).split(' ');
    requireSafe(end >= pos && oid === id && type === 'blob' && Number.isSafeInteger(+size), 'Cannot verify the Git index');
    scan(file, blobs.subarray(end + 1, end + 1 + Number(size)), 'Indexed file');
    pos = end + 2 + Number(size);
  }
  requireSafe(pos === blobs.length, 'Incomplete index check');
  console.log('Checked', index.length, 'indexed and', pending.length, 'approved new source files.');
  return program;
}

// The packager emits one DOS timestamp per ZIP. Replay its encoded fields to
// compare every byte, including Unix modes, central directory and any trailing
// data. This check belongs on the same machine and Node version as the build.
function stamp(bytes) {
  const time = bytes.readUInt16LE(10), date = bytes.readUInt16LE(12);
  return {
    getHours: () => time >> 11, getMinutes: () => time >> 5 & 63, getSeconds: () => (time & 31) * 2,
    getFullYear: () => 1980 + (date >> 9), getMonth: () => (date >> 5 & 15) - 1, getDate: () => date & 31,
  };
}
const loadTool = name => import(pathToFileURL(path.resolve('tools', name)));
async function checkArchives(program) {
  const { desktopEntries, zip } = await loadTool('package-app.mjs');
  const { bundleEntries } = await loadTool('make-mac-app.mjs');
  const base = 'Launchpad.app/Contents/';
  const targets = [
    ['mac', bundleEntries, base + 'Resources/app/', [
      'Launchpad.app/', base, base + 'Info.plist', base + 'PkgInfo', base + 'MacOS/',
      base + 'MacOS/launchpad', base + 'MacOS/LaunchpadWindow', base + 'Resources/', base + 'Resources/Launchpad.icns',
      base + 'Resources/app/', 'How to open.txt', 'README.md',
    ]],
    ['linux', () => desktopEntries('linux'), 'Launchpad/app/', ['Launchpad/Launchpad.sh', 'Launchpad/README.md']],
    ['windows', () => desktopEntries('win32'), 'Launchpad/app/', ['Launchpad/Launchpad.cmd', 'Launchpad/README.md']],
  ];
  const checksums = [];
  const expected = new Set(['SHA256SUMS.txt']);
  for (const [platform, make, prefix, wrapper] of targets) {
    const name = 'Launchpad-' + platform + '.zip';
    expected.add(name);
    const archive = safeFile('dist/' + name);
    const entries = make();
    const guidePrefix = platform === 'mac' ? '' : 'Launchpad/';
    const guides = ['MANUAL.md','SECURITY.md','docs/agents.md'].map(name => guidePrefix+name);
    const required = new Set([...wrapper, ...guides, ...[...program, 'browser.cjs', 'Third-party-notices.txt'].map(f => prefix + f)]);
    for (const entry of entries) {
      requireSafe(required.delete(entry.name), name + ' has an unexpected or duplicate member');
      if (entry.name.endsWith('/')) continue;
      const file = entry.name.slice(prefix.length);
      if (entry.name.startsWith(prefix) && program.includes(file)) {
        requireSafe(entry.data.equals(safeFile(file)), name + ' diverges from ' + file);
      } else {
        scan(entry.name, entry.data, 'Generated file');
      }
    }
    requireSafe(!required.size, name + ' is missing a required member');
    requireSafe(zip(entries, stamp(archive)).equals(archive), name + ' differs from the reviewed inputs. Rebuild the desktop packages');
    checksums.push(createHash('sha256').update(archive).digest('hex') + '  ' + name);
  }
  requireSafe(fs.readdirSync('dist').every(file => expected.has(file)), 'Unexpected file in dist');
  requireSafe(safeFile('dist/SHA256SUMS.txt').equals(Buffer.from(checksums.join('\n') + '\n')), 'Incorrect checksum manifest');
  console.log('Verified all three desktop ZIPs and SHA256SUMS.txt.');
}
try {
  const args = process.argv.slice(2);
  requireSafe(!args.length || (args.length === 1 && args[0] === '--source'), 'Usage: node tools/release-guard.mjs [--source]');
  const program = checkSource();
  if (!args.length) await checkArchives(program);
} catch (err) {
  // Tool errors and filenames outside the allowlist can contain private data.
  console.error('Release blocked.', err instanceof Blocked ? err.message : 'Unable to read release inputs. Check the checkout, Git, build tools and dist.');
  process.exitCode = 1;
}
