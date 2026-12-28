// Offline tests with disposable non-credential text and an isolated profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { workerEnv } from '../lib/credentials.mjs';

const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'lp-safety-'));
process.env.LAUNCHPAD_DATA = path.join(tmp,'profile');
process.env.LAUNCHPAD_EDITOR_CACHE = path.join(tmp,'cache');
process.env.LAUNCHPAD_BUILTIN_AI = 'off';
try {
  const sample = 'desktop-test-sample';
  assert.deepEqual(workerEnv({PATH:'bin',SERVICE_API_KEY:sample,GH_TOKEN:sample,NODE_OPTIONS:sample}),{PATH:'bin'});

  const store = await import('../lib/store.mjs');
  const {exportDestination} = await import('../lib/export.mjs');
  const finalMedia = path.join(store.DATA,'exports','e_test');
  fs.mkdirSync(finalMedia,{recursive:true});
  const out = path.join(finalMedia,'video.mp4');
  const project = {out,finalMedia,portable:true};
  assert.equal(exportDestination(project).out,out);
  assert.equal(exportDestination(project,{folder:finalMedia,name:'video.mp4'}).out,fs.realpathSync.native(finalMedia)+path.sep+'video.mp4');
  const args = {folder:tmp,name:'new.mp4'};
  const target = path.join(fs.realpathSync.native(tmp),args.name);
  const denied = err=>err.status===403;
  assert.deepEqual(exportDestination(project,args,true),{confirmOutput:target});
  args.approvedOutput = target;
  assert.throws(()=>exportDestination(project,args),denied);
  assert.equal(exportDestination(project,args,true).out,target);
  assert.ok(exportDestination(project,{...args,name:'different.mp4'},true).confirmOutput);
  assert.throws(()=>exportDestination(project,{...args,folder:store.DATA},true),denied);
  assert.throws(()=>exportDestination(project,{...args,folder:store.ROOT},true),denied);
  assert.equal(fs.existsSync(target),false);

  const editor = await import('../lib/editor.mjs');
  const linked = {id:'p_external',name:'Linked',source:{videoDir:path.join(tmp,'footage')}};
  assert.throws(()=>editor.forProject(linked),err=>err.status===404);
  fs.mkdirSync(linked.source.videoDir);
  assert.throws(()=>editor.forProject(linked),denied);
  assert.ok(!fs.existsSync(path.join(store.DATA,'edits','e_p_external')));
  store.saveSettings({workspaceRoots:[linked.source.videoDir]});
  assert.match(editor.forProject(linked),/^v_/);
  console.log('Passed environment isolation, export permissions and linked project recovery.');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
