// Only hashed, time-limited receipts go on disk. The data directory is the local OS trust boundary.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {DATA,readJson,writeJson,httpError,getProject} from './store.mjs';
import {confined} from './paths.mjs';

const dir=confined(DATA,path.join(DATA,'.access'));
fs.mkdirSync(dir,{recursive:true,mode:0o700});
const port=Number(process.env.LAUNCHPAD_PORT)||4477;
const cookie='lp_session_'+port;
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const random=()=>crypto.randomBytes(32).toString('hex');
const filename=name=>confined(DATA,path.join(dir,name));
const policy=()=>filename('permissions.json');
const levels=['off','read','editor','full'];
const valid=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const clock=()=>Date.now();
const record=(kind,value,p)=>filename(kind+'-'+hash(p+':'+value));

function issue(kind,lifetime,p=port){
  const id=random();
  fs.writeFileSync(record(kind,id,p),String(clock()+lifetime),{mode:0o600,flag:'wx'});
  return id;
}
function accepted(kind,id,once=false){
  if(!valid(id)) return false;
  try {
    const file=record(kind,id,port), expiry=Number(fs.readFileSync(file,'utf8'));
    if(once || expiry<=clock()) fs.unlinkSync(file);
    return expiry>clock();
  } catch { return false; }
}
export function prune(){
  for(const name of fs.readdirSync(dir)){
    if(/^job-[a-f0-9]{64}$/.test(name)){
      const f=filename(name);
      if(readJson(f)?.expires<=clock()) fs.rmSync(f,{force:true});
      continue;
    }
    if(!/^(ticket|session|bridge)-[a-f0-9]{64}$/.test(name))continue;
    try{const f=filename(name);if(Number(fs.readFileSync(f,'utf8'))<=clock())fs.unlinkSync(f);}catch{}
  }
}
export function launchURL(){
  return 'http://127.0.0.1:'+port+'/launch/'+issue('ticket',60000);
}
export async function localFetch(url,options={}){
  const u=new URL(url);
  if(u.protocol!=='http:' || u.hostname!=='127.0.0.1' || +u.port!==port) throw Error('Expected this Launchpad server.');
  const proof=issue('bridge',15000),headers=new Headers(options.headers);
  headers.set('authorization','Bearer '+proof);
  try { return await fetch(url,{...options,headers,redirect:'error'}); }
  finally {try{fs.unlinkSync(record('bridge',proof,port));}catch{}}
}
// Local MCP is a trusted, full Launchpad integration. Preserve every saved
// choice and fail closed when an existing policy cannot be read.
try {
  fs.writeFileSync(policy(), JSON.stringify({stdio:'full'}), {flag:'wx',mode:0o600});
} catch (err) { if (err.code!=='EEXIST') throw err; }
const validProject=id=>typeof id==='string' && /^p_[\w-]{1,60}$/.test(id);
// Discard legacy network grants. Only local settings are read or saved.
function localPolicy(p){
  if(!levels.includes(p?.stdio))return {stdio:'off',stdioProject:null};
  return {stdio:p.stdio,stdioProject:p.stdioProject??null};
}
const previous=readJson(policy());
if(previous&&Object.hasOwn(previous,'http'))writeJson(policy(),localPolicy(previous));
export function accessStatus(){
  return localPolicy(readJson(policy()));
}
function scope(body){
  if(body.project==null||body.level==='off')return null;
  if(!validProject(body.project))throw httpError(400,'Choose an existing project.');
  if(body.level==='full')throw httpError(400,'Full automation requires all projects. Choose Editor for one project.');
  getProject(body.project);
  return body.project;
}
export function updateAccess(body){
  if(body.action!=='stdio'||!levels.includes(body.level))throw httpError(400,'Unknown permission change.');
  const next={stdio:body.level,stdioProject:scope(body)};
  writeJson(policy(),next);
  return next;
}

// Only the child handling this one edit receives the short-lived job receipt.
// The provider may reconnect while its job is active. Never write the raw value.
const validEdit=id=>typeof id==='string' && /^[ve]_[\w-]{1,60}$/.test(id);
export function beginEditJob(edit){
  if(!validEdit(edit))throw httpError(400,'A timeline is required for an edit job.');
  const receipt=random(), file=filename('job-'+hash(receipt));
  writeJson(file,{edit,expires:clock()+16*60*1000});
  return {receipt,close:()=>fs.rmSync(file,{force:true})};
}
export function permissionFor(session){
  const denied={level:'off'};
  if(session.transport==='builtin'){
    if(!valid(session.receipt))return denied;
    const job=readJson(filename('job-'+hash(session.receipt)));
    return job?.expires>clock()&&validEdit(job.edit)?{level:'builtin',edit:job.edit}:denied;
  }
  if(session.transport!=null&&session.transport!=='stdio')return denied;
  const {stdio:level,stdioProject:project}=accessStatus();
  if(project!=null){
    if(!validProject(project)||level==='full')return denied;
    try{getProject(project);}catch{return denied;}
  }
  return {level,project};
}
export const canSample=session=>{
  const {level,project}=permissionFor(session);
  return !project&&['editor','full'].includes(level);
};
export function browserSession(req){
  const field=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie+'='));
  return accepted('session',field?.slice(cookie.length+1));
}
export function authorize(req,res,pathname){
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','SAMEORIGIN');
  const ticket=/^\/launch\/([0-9a-f]{64})$/.exec(pathname);
  if(ticket&&req.method==='GET'&&accepted('ticket',ticket[1],true)){
    res.writeHead(303,{location:'/', 'cache-control':'no-store',
      'set-cookie':cookie+'='+issue('session',7*86400000)+'; HttpOnly; SameSite=Strict; Path=/'});
    res.end();return false;
  }
  const token=/^Bearer ([a-f0-9]{64})$/i.exec(req.headers.authorization||'')?.[1];
  if((pathname==='/api/ping' && req.method==='GET')||browserSession(req)||
     (pathname.startsWith('/api/')&&!pathname.startsWith('/api/access')&&accepted('bridge',token,true)))return true;
  res.writeHead(401,{'cache-control':'no-store','content-type':'text/plain; charset=utf-8'});
  res.end('Open Launchpad from its desktop launcher to sign in.');
  return false;
}
