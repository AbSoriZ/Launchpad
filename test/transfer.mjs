// Offline transfer between two isolated profiles. Original project unavailable on the receiving side.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {testClient} from './local-client.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const tmp=fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP||os.tmpdir(),'lp-transfer-'));
const sender=path.join(tmp,'sender'),receiver=path.join(tmp,'receiver');
process.env.LAUNCHPAD_DATA=sender;
process.env.LAUNCHPAD_EDITOR_CACHE=path.join(tmp,'cache');
process.env.LAUNCHPAD_BUILTIN_AI='off';

async function launch(profile) {
  const listener=net.createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  assert.notEqual(port,4477);
  const base='http://127.0.0.1:'+port;
  const env={...process.env,LAUNCHPAD_DATA:profile,LAUNCHPAD_PORT:String(port)};
  const client=testClient(env);
  const server=spawn(process.execPath,['server.mjs'],{env,cwd:root,windowsHide:true,stdio:['ignore','ignore','inherit']});
  const stop=async()=>{if(server.exitCode===null){const end=once(server,'exit');server.kill();await end;}};
  for(let n=0;n<150;n++){
    if(await fetch(base+'/api/ping').then(r=>r.ok).catch(()=>false)){
      return {stop,request:(url,data)=>client.request(base+url,data?{method:'POST',body:data}:{} )};
    }
    await new Promise(r=>setTimeout(r,100));
  }
  await stop(); throw Error('Test server did not start.');
}
const write=(f,data)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,data);};
const doc=(file,data)=>write(file,JSON.stringify(data));
const ok=async res=>{if(!res.ok)throw Error(res.status+' '+(await res.text()).slice(0,150));return res;};
let app;
try {
  const store=await import('../lib/store.mjs');
  const editor=await import('../lib/editor.mjs');
  const p=store.createProject({name:'Portable test',title:'Test title',script:{text:'Original script.',sourcePath:'private'}});
  const E=editor.get(editor.resolve(p.id)), main='footage/Take01.mp4';
  const content=Buffer.from('stand-in video bytes'), audio=Buffer.from('stand-in clip audio');
  write(path.join(E.root,main),content);
  write(path.join(E.root,main+'.flac'),audio);
  write(path.join(E.root,'footage','unused.mov'),'unused');
  write(path.join(E.root,'private.txt'),'unrelated-material');
  doc(E.planFile,{...editor.blankPlan(E),cuts:[{id:'C01',scene_id:'S01',mode:'footage',src:main,start_s:0,end_s:2,in_s:0,game_audio:{from_s:0,to_s:2}}]});
  doc(E.notesFile,{notes:[{id:'note',text:'Retain this note.'}]});
  doc(path.join(E.root,'state.json'),{tracks:{v1:{locked:true}}});
  const png=Buffer.alloc(256);png.writeUInt32BE(0x89504e47);png.writeUInt32BE(16,16);png.writeUInt32BE(16,20);
  const {thumbnail}=store.addThumbnail(p.id,{buffer:png,filename:'cover.png',sourcePath:'not-portable'});
  const project='/api/transfer/'+p.id;
  const workspace=path.join(tmp,'workspace'), video=path.join(workspace,'Local','Videos','Demo');
  store.saveSettings({workspaceRoots:[workspace]});
  const wp=store.createProject({name:'Workspace example',source:{videoDir:video}});
  write(path.join(video,'script','demo_script_v001.md'),'Current script');
  const anim=path.join(video,'animation');
  write(path.join(anim,'player.config.js'),'window.CANVAS_PLAYER = '+JSON.stringify({title:'Demo',width:1280,height:720,fps:25,plan:'plan.json',narration:'voice.wav'})+';');
  write(path.join(anim,'footage','scene.mp4'),content);
  write(path.join(anim,'voice.wav'),audio);
  doc(path.join(anim,'plan.json'),{title:'Demo',fps:25,narration:{file:'voice.wav',duration_s:2},scenes:[{id:'S01',start_s:0,end_s:2}],cuts:[{id:'C01',scene_id:'S01',mode:'footage',src:'footage/scene.mp4',start_s:0,end_s:2}]});
  doc(path.join(anim,'audio-timeline.json'),{schema:'canvas-player/audio-timeline@1',sample_rate:48000,sources:{voice:{url:'voice.wav',path:path.join(anim,'voice.wav'),frames:96000,channels:2}},
    tracks:[{id:'narration',label:'Voice',gain_db:0,clips:[{id:'N1',src:'voice',start_s:0,in_s:0,out_s:2}]}]});
  app=await launch(sender);
  const workspaceZip=Buffer.from(await (await ok(await app.request('/api/transfer/'+wp.id+'/zip'))).arrayBuffer());
  assert.ok(!workspaceZip.includes(workspace));
  fs.renameSync(workspace,path.join(tmp,'disconnected'));
  const summary=await (await ok(await app.request(project))).json();
  assert.deepEqual(summary.missing,[]);
  const zip=Buffer.from(await (await ok(await app.request(project+'/zip'))).arrayBuffer());
  assert.ok(!zip.includes('unrelated-material')&&!zip.includes('not-portable')&&!zip.includes(sender));
  fs.unlinkSync(path.join(E.root,main));
  assert.equal((await app.request(project+'/zip')).status,409);
  const incomplete=Buffer.from(await (await ok(await app.request(project+'/zip?offline=1'))).arrayBuffer());
  await app.stop();
  fs.renameSync(sender,path.join(tmp,'removed'));
  app=await launch(receiver);
  const open=async data=>(await ok(await app.request('/api/transfer/open',data))).json();
  const first=await open(zip);
  assert.notEqual(first.id,p.id);
  const edit=path.join(receiver,'edits','e_'+first.id);
  assert.deepEqual(fs.readFileSync(path.join(edit,main)),content);
  assert.deepEqual(fs.readFileSync(path.join(edit,main+'.flac')),audio);
  assert.equal(fs.readFileSync(path.join(edit,'footage','unused.mov'),'utf8'),'unused');
  assert.ok(fs.readFileSync(path.join(edit,'edit-notes.json'),'utf8').includes('Retain this note.'));
  const copy=await (await ok(await app.request('/api/projects/'+first.id))).json();
  assert.equal(copy.title,p.title);
  assert.equal(copy.activeThumb,thumbnail.id);
  assert.deepEqual(fs.readFileSync(path.join(receiver,'projects',first.id,thumbnail.file)),png);
  const script=await (await ok(await app.request('/api/projects/'+first.id+'/script'))).json();
  assert.equal(script.text,p.script.text);
  await ok(await app.request('/api/transfer/'+first.id+'/zip')).then(r=>r.arrayBuffer());
  fs.unlinkSync(path.join(edit,main));
  const offline=await (await ok(await app.request('/api/transfer/'+first.id+'/offline'))).json();
  assert.equal(offline.missing.length,1);
  const url='/api/transfer/'+first.id+'/link?name='+encodeURIComponent(offline.missing[0].name)+'&filename=renamed.mp4';
  assert.equal((await app.request(url,Buffer.alloc(content.length))).status,409);
  const linked=await (await ok(await app.request(url,content))).json();
  assert.equal(linked.missing.length,0);
  assert.deepEqual(fs.readFileSync(path.join(edit,main)),content);
  const second=await open(incomplete);
  assert.notEqual(first.id,second.id);
  assert.equal(second.missing.length,1);
  assert.equal((await app.request('/api/transfer/open',Buffer.from('not a project'))).status,400);
  assert.equal(fs.readdirSync(path.join(receiver,'projects')).length,2);
  const moved=await open(workspaceZip);
  assert.equal(moved.missing.length,0);
  const timeline=path.join(receiver,'edits','e_'+moved.id);
  const voiceMix=await (await ok(await app.request('/api/editor/'+moved.id+'/audio-live'))).json();
  const source=voiceMix.sources.voice;
  assert.equal(path.dirname(source.path),path.join(timeline,'footage'));
  assert.deepEqual(fs.readFileSync(source.path),audio);
  const savedScript=await (await ok(await app.request('/api/projects/'+moved.id+'/script'))).json();
  assert.equal(savedScript.text,'Current script');
  const preview=await (await ok(await app.request('/api/transfer/'+moved.id))).json();
  assert.equal(preview.missing.length,0);
  console.log('Passed workspace transfer, linked script and audio rebasing.');
  console.log('Passed two-profile ZIP transfer, timeline, thumbnails, script, offline export, relinking and failed-import cleanup.');
} finally {
  await app?.stop();
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
