// Offline access-control checks. Never open the user's projects or provider accounts.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {contains} from '../lib/paths.mjs';
import {testClient} from './local-client.mjs';

const tmp=fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP||os.tmpdir(),'lp-access-'));
const root=fileURLToPath(new URL('../',import.meta.url));
const listener=net.createServer().listen(0,'127.0.0.1');
await once(listener,'listening');
const port=listener.address().port;
await new Promise(resolve=>listener.close(resolve));
if(port===4477)throw Error('Reserved port');
const base='http://127.0.0.1:'+port;
process.env.LAUNCHPAD_DATA=path.join(tmp,'profile');
process.env.LAUNCHPAD_PORT=String(port);
process.env.LAUNCHPAD_BUILTIN_AI='off';
process.env.LAUNCHPAD_EDITOR_CACHE=path.join(tmp,'cache');
fs.mkdirSync(process.env.LAUNCHPAD_DATA,{recursive:true});
const {launchURL,localFetch,beginEditJob}=await import('../lib/access.mjs');
const {request}=testClient(process.env);
const server=spawn(process.execPath,['server.mjs'],{cwd:root,windowsHide:true,stdio:['ignore','ignore','inherit']});
const processes=[server];
const post=async data=>{
 const r=await request(base+'/api/access',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
 assert.equal(r.status,200);return r.json();
};
let counter=0;
const rpc=(method,params={})=>({jsonrpc:'2.0',id:++counter,method,params});
const init=()=>rpc('initialize',{protocolVersion:'2024-11-05',clientInfo:{name:'offline test',version:'1'},capabilities:{}});
function stdio(args=[],receipt=''){
 const p=spawn(process.execPath,['mcp-stdio.mjs',...args],{env:{...process.env,LAUNCHPAD_EDIT_JOB:receipt},cwd:root,windowsHide:true,stdio:['pipe','pipe','ignore']});
 processes.push(p);
 const it=createInterface({input:p.stdout})[Symbol.asyncIterator]();
 return async msg=>{
   p.stdin.write(JSON.stringify(msg)+'\n');
   const next=await it.next();
   assert(!next.done);
   return JSON.parse(next.value);
 };
}
const call=(name,args={})=>rpc('tools/call',{name,arguments:args});
try {
 for(let i=0;i<100;i++){
   if(await fetch(base+'/api/ping').then(r=>r.ok).catch(()=>false))break;
   await new Promise(r=>setTimeout(r,100));
 }
 assert.equal((await fetch(base+'/api/state')).status,401);
 const onceURL=launchURL();
 const window=await fetch(onceURL,{redirect:'manual'});
 assert.equal(window.status,303);
 assert.ok(window.headers.get('set-cookie')?.includes('HttpOnly'));
 assert.equal((await fetch(onceURL,{redirect:'manual'})).status,401);
 const state=await request(base+'/api/state');
 assert.equal(state.status,200);
 const {mcp}=await state.json();
 assert.ok(mcp.stdio.endsWith('mcp-stdio.mjs'));
 assert.ok(!('url' in mcp));
 const permissions=await (await request(base+'/api/access')).json();
 assert.equal(permissions.stdio,'full');
 assert.ok(!('http' in permissions));
 // Browser credentials still work for the app, but it no longer serves MCP at a URL.
 for(const method of ['POST','GET','DELETE']){
   const options=method==='POST'?{method,headers:{'content-type':'application/json'},body:JSON.stringify(init())}:{method};
   assert.equal((await request(base+'/mcp',options)).status,404,method+' /mcp');
 }
 assert.equal((await localFetch(base+'/api/state')).status,200);
 assert.equal((await localFetch(base+'/api/access')).status,401);
 const policy=(await request(base+'/')).headers.get('content-security-policy');
 assert.ok(policy.includes("object-src 'none'") && !policy.includes("script-src 'unsafe-inline'"));
 const workspace=path.join(tmp,'channels');
 fs.mkdirSync(workspace);
 const changeRoots=(client,trustWorkspaces)=>client(base+'/api/settings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({workspaceRoots:[workspace],trustWorkspaces})});
 assert.equal((await changeRoots(request,false)).status,403);
 assert.equal((await changeRoots(localFetch,true)).status,403);
 assert.equal((await changeRoots(request,true)).status,200);
 const bridge=stdio();
 assert.ok((await bridge(init())).result.serverInfo);
 assert.equal((await bridge(rpc('tools/list'))).result.tools.length,36);
 await post({action:'stdio',level:'off'});
 assert.equal((await bridge(init())).error.code,-32001);
 assert.equal((await bridge(rpc('resources/read',{uri:'launchpad://guide'}))).error.code,-32001);
 assert.equal((await stdio(['--builtin-edit'])(init())).error.code,-32001);
 await post({action:'stdio',level:'full'});
 assert.ok((await bridge(init())).result.serverInfo);
 assert.equal((await bridge(rpc('tools/list'))).result.tools.length,36);
 const data=await bridge(call('app_status'));
 assert.equal(JSON.parse(data.result.content[0].text).app_running,true);
 const project=await bridge(call('create_project',{name:'Permission test'}));
 const id=JSON.parse(project.result.content[0].text).id;
 assert.ok(id);
 const second=JSON.parse((await bridge(call('create_project',{name:'Private project'}))).result.content[0].text).id;
 const job=beginEditJob('e_'+id);
 const editor=stdio(['--builtin-edit'],job.receipt);
 await editor(init());
 const tools=(await editor(rpc('tools/list'))).result.tools;
 assert.deepEqual(tools.map(t=>t.name).sort(),[...(await import('../lib/runner.mjs')).EDIT_TOOLS].sort());
 assert.equal((await editor(call('create_project',{name:'Unexpected'}))).error.code,-32001);
 assert.equal((await editor(call('edit_inspect',{edit:'e_'+second}))).error.code,-32001);
 assert.equal((await editor(rpc('resources/read',{uri:'launchpad://guide'}))).error.code,-32001);
 job.close();
 assert.equal((await editor(rpc('tools/list'))).error.code,-32001);
 const scopedGrant=await post({action:'stdio',level:'editor',project:id});
 assert.equal(scopedGrant.stdioProject,id);
 assert.ok((await bridge(init())).result);
 const ids=JSON.parse((await bridge(call('list_projects'))).result.content[0].text).map(p=>p.id);
 assert.deepEqual(ids,[id]);
 assert.ok((await bridge(call('update_project',{project_id:id,name:'Permitted'}))).result);
 assert.ok((await bridge(call('edit_inspect',{edit:id}))).result.content[0].text.includes('e_'+id));
 assert.equal((await bridge(call('get_project',{project_id:second}))).error.code,-32001);
 assert.equal((await bridge(call('update_project',{project_id:second,name:'Blocked'}))).error.code,-32001);
 assert.equal((await bridge(call('edit_save',{edit:second}))).error.code,-32001);
 assert.equal((await bridge(call('edit_save',{edit:id,save_as:'Blocked'}))).error.code,-32001);
 assert.equal((await bridge(call('list_requests'))).error.code,-32001);
 assert.equal((await bridge(call('wait_for_request'))).error.code,-32001);
 assert.equal((await bridge(call('restart_app'))).error.code,-32001);
 assert.ok((await bridge(rpc('resources/read',{uri:'launchpad://guide'}))).result);
 await post({action:'stdio',level:'read',project:id});
 assert.equal((await bridge(call('get_project',{project_id:second}))).error.code,-32001);
 assert.ok((await bridge(call('get_project',{project_id:id}))).result);
 await post({action:'stdio',level:'read'});
 assert.equal((await bridge(call('create_project',{name:'Unexpected'}))).error.code,-32001);
 await post({action:'stdio',level:'off'});
 assert.equal((await bridge(rpc('resources/list'))).error.code,-32001);
 await post({action:'stdio',level:'full'});
 assert.equal((await bridge(rpc('tools/list'))).result.tools.length,36);
 const inside=path.join(tmp,'allowed'),other=path.join(tmp,'separate');
 fs.mkdirSync(inside);fs.mkdirSync(other);
 assert.ok(contains(inside,path.join(inside,'new','file')));
 assert.ok(!contains(inside,other));
 const link=path.join(inside,'link');
 fs.symlinkSync(other,link,process.platform==='win32'?'junction':'dir');
 assert.ok(!contains(inside,path.join(link,'new')));
 fs.unlinkSync(link);
 console.log('Passed browser authentication, Claude-compatible stdio, restricted built-in tools, project scopes, disabled MCP URL, filesystem boundaries.');
}finally{
 for(const child of processes)if(child.exitCode===null&&child.signalCode===null){const stopped=once(child,'exit');child.kill();await stopped;}
 fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
