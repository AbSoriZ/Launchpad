#!/usr/bin/env node
// Builds the two files that live editing of the script needs, from the pinned packages in package.json:
//   lib/vendor/live-deps.mjs     the server side: Yjs, its sync and awareness protocols, and the ws WebSocket server
//   public/vendor/live-yjs.js    the page: Yjs and its sync and awareness protocols (the Script step's block view)
// Both are checked in, so the app runs with plain Node.js and nothing installed. Only rebuilding them needs the
// packages: npm ci && npm run build:live
// Each output folder also gets LICENSES.txt with the license text of every package inside (all MIT).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { build } = await import('esbuild').catch(() => { console.error('esbuild is missing: run npm install in the Launchpad folder first.'); process.exit(1); });
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const shared = `export * as Y from 'yjs';
export * as syncProtocol from 'y-protocols/sync';
export * as awarenessProtocol from 'y-protocols/awareness';
export * as encoding from 'lib0/encoding';
export * as decoding from 'lib0/decoding';
`;
const targets = [
  {
    out: 'lib/vendor/live-deps.mjs', platform: 'node',
    entry: shared + `export { WebSocketServer } from 'ws';\n`,
    // ws is CommonJS and asks for Node's own modules with require(); an ES module has none, so it gets one.
    banner: "import { createRequire as __lpRequire } from 'node:module'; const require = __lpRequire(import.meta.url);",
    external: ['bufferutil', 'utf-8-validate'],   // optional speed-ups of ws, looked up in a try/catch
  },
  {
    out: 'public/vendor/live-yjs.js', platform: 'browser',
    entry: shared,
  },
];

for (const t of targets) {
  const result = await build({
    stdin: { contents: t.entry, resolveDir: ROOT, loader: 'js', sourcefile: path.basename(t.out) },
    bundle: true, format: 'esm', platform: t.platform, target: t.platform === 'node' ? 'node20' : 'es2022',
    minify: true, legalComments: 'none', external: t.external || [], metafile: true, write: false,
    banner: { js: `// Built by tools/build-live.mjs from the packages pinned in package.json; do not edit. Licenses: LICENSES.txt beside this file.\n${t.banner || ''}` },
  });
  const file = path.join(ROOT, t.out);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, result.outputFiles[0].contents);
  // which packages ended up inside, with their versions and license texts
  const used = new Set();
  for (const input of Object.keys(result.metafile.inputs)) { const m = /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(input); if (m) used.add(m[1].replace(/\\/g, '/')); }
  const parts = [...used].sort().map((name) => {
    const dir = path.join(ROOT, 'node_modules', name);
    const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const lic = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
    return `${'='.repeat(78)}\n${name} ${p.version} (${p.license})${p.homepage ? '  ' + p.homepage : ''}\n${'='.repeat(78)}\n${lic ? fs.readFileSync(path.join(dir, lic), 'utf8').trim() : `License: ${p.license} (no license file in the package)`}\n`;
  });
  fs.writeFileSync(path.join(path.dirname(file), 'LICENSES.txt'), `Third-party code bundled into ${path.basename(t.out)} by tools/build-live.mjs (Launchpad ${pkg.version}).\n\n${parts.join('\n')}`);
  console.log(`${t.out}: ${(fs.statSync(file).size / 1024).toFixed(0)} KB from ${[...used].sort().join(', ')}`);
}
