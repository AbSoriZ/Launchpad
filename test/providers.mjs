// CLI contract tests. Do not launch a real provider or touch an account.
import {syncBuiltinESMExports} from 'node:module';
import child from 'node:child_process';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const tmp=fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP||os.tmpdir(),'lp-providers-'));
process.env.LAUNCHPAD_DATA=tmp;
const original=child.spawn;
let calls=[],provider;
child.spawn=(file,args,opts)=>{
 const p=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),unref(){}});
 calls.push({file,args,cwd:opts.cwd});
 const response=args.join(' ')==='login status'?'Logged in using ChatGPT':
   args.join(' ')==='auth status'?JSON.stringify({loggedIn:true,authMethod:'claude.ai'}):
   args.join(' ')==='auth list'?'OpenCode Go':
   JSON.stringify(provider==='chatgpt'?{type:'item.completed',item:{type:'agent_message',text:'OK'}}:
   provider==='claude'?{type:'result',result:'OK'}:{type:'text',part:{text:'OK'}});
 process.nextTick(()=>{p.stdout.end(response+'\n');p.emit('close',0);});
 return p;
};
syncBuiltinESMExports();
try{
 const r=await import('../lib/runner.mjs');
 process.env.PATH=tmp;
 for(const id of ['chatgpt','claude','opencode']){
   provider=id;process.env.LAUNCHPAD_BUILTIN_AI=id;
   fs.writeFileSync(path.join(tmp,(id==='chatgpt'?'codex':id)+(process.platform==='win32'?'.exe':'')),'');
   await r.check(id,{again:true});
   assert.equal(r.status().ready,true);
   if(['win32','darwin'].includes(process.platform)){
     r.signIn();
     assert.ok(calls.at(-1).args.includes('login'));
   }else assert.throws(()=>r.signIn(),/terminal/);
   for(const edit of [false,true]){
     const result=await r.run({system:'Test',prompt:'Test',kind:'test',edit:edit?'e_fixture':false});
     assert.equal(result.text,'OK');
     const {args,cwd}=calls.at(-1);
     const config=id==='opencode'?fs.readFileSync(path.join(cwd,'opencode.json'),'utf8'):args.join(' ');
     assert.equal(config.includes('--builtin-edit'),edit);
     assert.equal(config.includes('mcp-stdio.mjs'),edit);
     assert.ok(!config.includes('?builtin=1'));
   }
   console.log(id+': simulated sign-in, text and restricted edit contracts passed.');
 }
}finally{
 child.spawn=original;syncBuiltinESMExports();
 fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
