import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import assert from 'node:assert/strict';
import { bundleEntries, BUNDLE } from '../tools/make-mac-app.mjs';
import { NODE_CHECK, desktopEntries, zip } from '../tools/package-app.mjs';
import { renderBackend } from '../lib/engines.mjs';

// A developer's workspace must never change the shipped player.
process.env.LAUNCHPAD_PLAYER = process.cwd();
const targets=[
  [bundleEntries(), BUNDLE+'/Contents/Resources/app/', BUNDLE+'/Contents/MacOS/launchpad'],
  [desktopEntries('linux'),'Launchpad/app/','Launchpad/Launchpad.sh'],
  [desktopEntries('win32'),'Launchpad/app/','Launchpad/Launchpad.cmd']
];
import vm from 'node:vm';
for (const [node, expected] of [['20.19.0',1],['22.11.0',1],['22.12.0',0],['24.0.0',0]]) {
  const status = vm.runInNewContext(NODE_CHECK,{process:{versions:{node},exit:code=>code}});
  assert.equal(status,expected,node);
}
let reference;
for(const [entries,base,launcher] of targets){
  const files=new Map(entries.filter(e=>e.data).map(e=>[e.name,e]));
  assert(files.get(launcher).data.toString().includes(NODE_CHECK));
  assert.equal(files.get(launcher).mode,0o100755);
  assert.match(files.get(launcher).data.toString(),/nodejs.org/);
  if(launcher.includes('/MacOS/')){
    const script=files.get(launcher).data.toString();
    for(const step of ['ffmpeg -version','ffprobe -version','Google Chrome','Check Again','ffmpeg.org/download','google.com/chrome','b>=12'])
      assert(script.includes(step),'Missing Mac setup step '+step);
    assert(script.indexOf('check_setup') < script.lastIndexOf('"$NODE" "$APP/app.mjs"'));
  }
  if(!launcher.endsWith('.cmd')) assert(!files.get(launcher).data.includes(13));
  const src=entries.filter(e=>e.name.startsWith(base)&&e.data).map(e=>[e.name.slice(base.length),e.data]);
  if(reference) assert.deepEqual(src,reference);
  else reference=src;
  for(const f of ['browser.cjs','Third-party-notices.txt','lib/standalone.mjs','lib/mix-render.cjs','canvas-player/tools/export.cjs','canvas-player/scripts/serve.cjs','canvas-player/scripts/config.cjs','canvas-player/index.html','canvas-player/player/timeline-model.js','canvas-player/player/engine.js','lib/editor.mjs','public/index.html']) assert(files.has(base+f),f);
  for(const [name,data] of src){
    if(name.startsWith('canvas-player/')) assert.deepEqual(data,fs.readFileSync(new URL('../'+name,import.meta.url)),name);
  }
  for (const name of files.keys()) assert(!name.includes('/explainer/assets/'),name);
  const prefix = launcher.includes('/MacOS/') ? '' : 'Launchpad/';
  for(const name of ['README.md','MANUAL.md','SECURITY.md','docs/agents.md']) {
    const guide = files.get(prefix+name).data.toString();
    for (const [,link] of guide.matchAll(/\]\(([^)]+)\)/g)) {
      if (link.startsWith('#') || link.startsWith('https://')) continue;
      const target = path.posix.join(prefix,path.posix.dirname(name),link.split('#')[0]);
      assert(files.has(target), name+' links to missing '+target);
    }
  }
  assert.match(files.get(base+'LICENSE').data.toString(),/^MIT License/);
  assert.equal(JSON.parse(files.get(base+'package.json').data).license,'MIT');
  const notices = files.get(base+'Third-party-notices.txt').data.toString();
  for(const key of ['mitt','parsel-js','urlpattern-polyfill','rxjs']) {
    const input = 'puppeteer-core/lib/third_party/'+key+'/'+key+'.js';
    const header = fs.readFileSync(path.join('node_modules',input),'utf8').match(/^\s*\/\*\*([\s\S]*?)\*\//)[1].trim();
    assert(notices.includes(input+'\n'+header),input);
  }
  for (const name of ['puppeteer-core','@puppeteer/browsers','emoji-regex']) {
    const start = notices.indexOf(name+' ');
    assert(start>=0 && notices.slice(start,start+220).includes('Copyright'),name);
  }
  for(const f of ['lib/vendor/LICENSES.txt','lib/vendor/json5-LICENSE.md','public/vendor/LICENSES.txt'])
    assert(files.get(base+f).data.length > 500,f);
  assert.equal(JSON.parse(files.get(base+'canvas-player/package.json').data).type,'commonjs');
  for(const f of files.keys()) assert(!/(^|\/)(data|secrets.json|node_modules|app-window|node|node.exe|\.git|\.env)(\/|$)/i.test(f),f);
  assert(zip(entries).length<2*1024*1024,'Review package growth above 2 MiB');
}
// Resolve static imports from the shipped file list, including absolute browser URLs.
// Reading from the checkout here would hide missing or incorrectly capitalized files.
const shipped = new Map(reference);
const modules = [...shipped.keys()].filter(f => /^(?:lib\/|shared\/|public\/js\/|[^/]+$)/.test(f) && /\.m?js$/.test(f) && !f.includes('/vendor/'));
const { metafile } = buildSync({
  entryPoints: modules.map(f => fileURLToPath(new URL('../' + f, import.meta.url))),
  bundle: true, external: ['*'], platform: 'neutral', format: 'esm',
  write: false, outdir: 'check-imports', metafile: true,
});
for (const [file, info] of Object.entries(metafile.inputs)) {
  const from = path.relative(fileURLToPath(new URL('../', import.meta.url)), path.resolve(file)).split(path.sep).join('/');
  for (const {path: spec} of info.imports) {
    if (!/^(?:\.\.?\/|\/)/.test(spec)) continue;
    const target = spec.startsWith('/shared/') ? spec.slice(1) : spec.startsWith('/') ? 'public' + spec : path.posix.join(path.posix.dirname(from), spec);
    assert(shipped.has(target), from + ' needs ' + target + ' in the desktop package');
  }
}
assert.equal(renderBackend('win32',{}),'native');
for (const platform of ['linux','darwin']) assert.equal(renderBackend(platform,{}),'webcodecs');
console.log('All desktop packages use identical program files and include the player.');
