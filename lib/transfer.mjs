// A transfer contains the saved project and its portable timeline. Never archive a
// profile or walk a workspace. Install into brand-new directories only after validation.
import fs from 'node:fs';
import path from 'node:path';
import { fingerprint, extractClipAudio } from './standalone.mjs';
import { pipeline } from 'node:stream/promises';
import { confined } from './paths.mjs';
import * as store from './store.mjs';
import * as editor from './editor.mjs';
import * as scripts from './scripts.mjs';
import { currentText } from './live.mjs';
import { browserSession } from './access.mjs';
import { collectTimeline } from './transfer-media.mjs';
import { writeZip, extractZip } from './project-zip.mjs';
import { formatSelection } from '../shared/format.mjs';

const {httpError} = store;
const schema = 'launchpad/transfer@1';
const mediaName = /^timeline\/footage\/[a-zA-Z0-9_ -][\w. -]*\.(?:mp4|mov|m4v|webm|mkv|wav|flac|mp3|m4a|ogg|opus|aac|png|webp|jpg|jpeg|gif|avif)$/i;
const thumbName = /^thumb_t_[\w-]{1,64}\.(png|jpg|webp|gif)$/i;
const documents = new Set(['plan.json','state.json','edit-notes.json','edit-notes.timeline.json',
  'editor-overrides.json','graphics.json','cues.json','audio-timeline.json','audio-overrides.json']);
const MiB = 1024 ** 2;
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const requirePart = (condition, message='This is not a complete Launchpad project ZIP.') => {
  if (!condition) throw httpError(400,message);
};
const safeLabel = s => path.posix.basename(String(s || '').replaceAll('\\','/')).replace(/[\x00-\x1f]/g,'').slice(-220);
function describe(item) {
  const {name,file} = item;
  requirePart(mediaName.test(name),'Unsupported media filename. Rename the media and try again.');
  const result = {name,label:safeLabel(item.label) || path.basename(name)};
  if (file) return {...result, size:fs.statSync(file).size, hash:fingerprint(file)};
  if (Number.isSafeInteger(item.size) && item.size>0) result.size=item.size;
  if (/^[a-f0-9]{64}$/.test(item.hash)) result.hash=item.hash;
  return result;
}
function readDoc(file, limit=32*MiB) {
  requirePart(fs.statSync(file).size<=limit,'A project document exceeds the transfer limit.');
  try {
    return JSON.parse(fs.readFileSync(file,'utf8'),(key,value)=>{
      if (['__proto__','constructor','prototype'].includes(key)) throw Error();
      return value;
    });
  } catch { throw httpError(400,'The project contains an invalid JSON document.'); }
}
function resolveProject(id) {
  requirePart(/^[pev]_[\w-]{1,60}$/.test(id),'Choose a project first.');
  if (id.startsWith('p_')) {
    const project=store.getProject(id);
    if (project.source?.videoDir && !project.timelineId && !fs.existsSync(project.source.videoDir))
      throw httpError(409,'Reconnect the project folder before exporting.');
    const edit=editor.get(editor.resolve(id));
    if (project.source?.videoDir && !project.timelineId && edit.kind!=='video')
      throw httpError(403,'Trust the original project folder in Settings before exporting.');
    return {project,edit};
  }
  const edit=editor.get(id);
  const project=store.listProjects().find(p=>p.timelineId===id || 'e_'+p.id===id ||
    (!p.timelineId && edit.kind==='video' && !edit.saved.partsRoot && p.source?.videoDir && path.resolve(p.source.videoDir)===edit.root));
  return {edit,project};
}
function metadata(project) {
  const p=store.cleanPatch(project);
  delete p.channelId;
  p.script={text:p.script?.text || '',sourcePath:''};
  p.thumbnails=(p.thumbnails||[]).map(({id,file,label,w,h,bytes,type,addedAt})=>{
    requirePart(typeof file==='string' && thumbName.test(file) && file.startsWith('thumb_'+id+'.'),'Invalid thumbnail entry.');
    return {id,file,label:String(label||'').slice(0,4),w,h,bytes,type,addedAt,sourcePath:null};
  });
  for (const key of ['feedback','suggestions']) p[key]=Array.isArray(project[key])?project[key].filter(object):[];
  return {...p,...formatSelection(project)};
}
export function planTransfer(id) {
  const {project,edit} = resolveProject(id);
  if (edit.dirty) throw httpError(409,'Save your timeline before exporting the project.');
  const p=metadata(project||{name:edit.name,...formatSelection(edit)});
  const {files,config,missing=[],warning}=collectTimeline(edit);
  if (project) {
    for (const thumb of p.thumbnails) {
      const file=confined(store.projectDir(project.id),path.join(store.projectDir(project.id),thumb.file));
      if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) throw httpError(409,'Restore the missing thumbnail before exporting.');
      files.push({name:'project/'+thumb.file,file});
    }
    const script=scripts.openScript(project,null,{sync:false});
    if (script.name) p.script.text=currentText(script.path) ?? script.text;
  }
  const media=files.filter(f=>mediaName.test(f.name)).map(describe), offline=missing.map(describe);
  const timeline={name:edit.name,width:edit.cfg.width,height:edit.cfg.height,fps:edit.cfg.fps,...formatSelection(edit),config};
  const manifest={schema,project:p,timeline,media,offline};
  const data=Buffer.from(JSON.stringify(manifest,null,1));
  requirePart(data.length<=32*MiB,'The project metadata is too large for transfer.');
  files.unshift({name:'launchpad.json',data});
  const bytes=files.reduce((n,f)=>n+(f.data?.length ?? fs.statSync(f.file).size),0);
  const filename=(safeLabel(p.name).replace(/[<>:"|?*]/g,'_').slice(0,100).trim() || 'Project')+'.launchpad.zip';
  return {files,summary:{name:p.name,filename,bytes,files:files.length,missing:offline,warning}};
}

// Only relative media IDs can enter the standalone renderer. Reconstruct local
// paths here, never honor source-machine paths, generator commands or tools.
function validateTimeline(dir, names, timeline, expected) {
  const config=timeline.config || {};
  const hasMedia = v => typeof v==='string' && expected.has('timeline/'+v);
  const has = v => names.has('timeline/'+v);
  requirePart(has('plan.json') && (!config.narration || hasMedia(config.narration)));
  requirePart(!config.graphicsPlan || config.graphicsPlan==='graphics.json' && has('graphics.json'));
  requirePart(!config.audioTimeline || has('audio-timeline.json'));
  for(const key of ['width','height','fps']) requirePart(Number.isFinite(timeline[key]) && timeline[key]>0 && timeline[key]<=(key==='fps'?240:16384));
  let total=0;
  for(const doc of documents) {
    if (!has(doc)) continue;
    const f=path.join(dir,doc);
    total+=fs.statSync(f).size;
    requirePart(total<=128*MiB);
    const value=readDoc(f,64*MiB);
    // Do not allow imported documents to select host-side programs or external files.
    const pending=[value];
    while(pending.length) {
      const node=pending.pop();
      if(!node || typeof node!=='object') continue;
      for(const [key,child] of Object.entries(node)) {
        if (typeof child==='object' && child) pending.push(child);
        if (typeof child!=='string') continue;
        if (/^(?:generated_by|built_by|videoRoot|projectDir|playerConfig|generator)$/i.test(key)) requirePart(false);
        if (/^(?:url|file|src|src2|path|image|poster)$/i.test(key))
          requirePart(!/^(?:[a-z]:[\\/]|[\\/]|[a-z]+:\/\/|file:)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(child),'Project media paths must stay inside the ZIP.');
      }
    }
    requirePart(object(value) || Array.isArray(value));
    if (doc==='plan.json') {
      requirePart(Array.isArray(value.cuts) && value.cuts.every(object));
      requirePart(!value.cues || typeof value.cues!=='string' || (value.cues==='cues.json' && has(value.cues)));
      for(const cut of value.cuts) for(const ref of [cut.src,cut.src2,cut.footage?.src,cut.footage?.src2]) {
        if (ref) requirePart(hasMedia(ref),'The timeline refers to media outside this ZIP.');
      }
    }
    if(doc==='graphics.json') {
      requirePart(Array.isArray(value.entries));
      for(const entry of value.entries) {
        requirePart(object(entry));
        for(const key of ['src','image','poster'])
          if(typeof entry[key]==='string' && entry[key]) requirePart(hasMedia(entry[key]));
      }
    }
    if(doc==='edit-notes.json') requirePart(Array.isArray(value.notes));
    if (doc==='audio-timeline.json' || doc==='audio-overrides.json') {
      delete value.generated_by;
      if (doc==='audio-timeline.json') requirePart(value.schema==='canvas-player/audio-timeline@1' && Array.isArray(value.tracks) && value.tracks.every(t=>object(t)&&Array.isArray(t.clips)));
      for(const source of Object.values(value.sources||{})) {
        requirePart(object(source) && hasMedia(source.url),'Invalid audio reference in this ZIP.');
        delete source.path;
      }
      store.writeJson(f,value);
    }
  }
  return {width:timeline.width,height:timeline.height,fps:timeline.fps,
    ...formatSelection(timeline),name:String(timeline.name||'Imported video').slice(0,120),
    createdAt:new Date().toISOString(),transfer:{narration:config.narration || '',graphicsPlan:config.graphicsPlan || null,audioTimeline:!!config.audioTimeline}};
}

export async function openTransfer(file, stage, signal) {
  const dir=path.join(stage,'unpacked');
  const names=new Set(await extractZip(file,dir,{signal}));
  requirePart(names.has('launchpad.json'),'Choose a project ZIP created by Launchpad.');
  const m=readDoc(path.join(dir,'launchpad.json'));
  requirePart(m?.schema===schema && object(m.project) && object(m.timeline) && Array.isArray(m.media) && Array.isArray(m.offline));
  const expected=new Map();
  for (const item of [...m.media,...m.offline]) {
    requirePart(object(item) && typeof item.name==='string' && mediaName.test(item.name) && !expected.has(item.name.toLowerCase()));
    expected.set(item.name.toLowerCase(),describe({name:item.name,label:item.label,size:item.size,hash:item.hash}));
  }
  const files=[...expected.values()];
  const media=new Set(files.map(it=>it.name));
  for(const item of m.media) {
    requirePart(names.has(item.name),'Media is missing from the archive. Export the project again.');
    const local=confined(dir,path.join(dir,item.name));
    requirePart(item.size===fs.statSync(local).size && item.hash===fingerprint(local),'Media does not match the archive index.');
  }
  for(const item of m.offline) requirePart(!names.has(item.name));
  const project=store.blankProject(metadata(m.project));
  const thumbFiles=new Set(project.thumbnails.map(t=>'project/'+t.file));
  requirePart(thumbFiles.size===project.thumbnails.length && thumbFiles.size<=30);
  for(const name of names) requirePart(name==='launchpad.json'||thumbFiles.has(name)||media.has(name)||
    (name.startsWith('timeline/')&&documents.has(name.slice(9))),'Unexpected file in this project ZIP.');
  const editDir=path.join(dir,'timeline'),projectDir=path.join(dir,'project');
  const edit=validateTimeline(editDir,names,m.timeline,media);
  fs.mkdirSync(projectDir,{recursive:true});
  for(const thumb of project.thumbnails) {
    const f=path.join(projectDir,thumb.file);
    requirePart(names.has('project/'+thumb.file) && fs.statSync(f).size<=64*MiB);
    const dims=store.imageSize(fs.readFileSync(f));
    requirePart(dims && dims.w>0 && dims.h>0 && dims.w<=20000 && dims.h<=20000,'Invalid thumbnail in this project ZIP.');
    Object.assign(thumb,dims,{bytes:fs.statSync(f).size});
  }
  // Keep a real local script so the Script step and the MCP editor work on the copy.
  const script=m.project.script?.text;
  if (typeof script==='string' && script) {
    requirePart(Buffer.byteLength(script)<=8*MiB);
    const scriptsDir=path.join(projectDir,'script');
    fs.mkdirSync(scriptsDir);
    fs.writeFileSync(path.join(scriptsDir,'video_script_v001.md'),script,{flag:'wx',mode:0o600});
    project.localScript=true;
  }
  store.writeJson(path.join(projectDir,'project.json'),project);
  store.writeJson(path.join(editDir,'edit.json'),edit);
  store.writeJson(path.join(editDir,'transfer-index.json'),{items:files});
  const dest=store.projectDir(project.id);
  const target=confined(store.DATA,path.join(store.DATA,'edits','e_'+project.id));
  requirePart(!fs.existsSync(dest) && !fs.existsSync(target));
  fs.mkdirSync(path.dirname(target),{recursive:true});
  signal?.throwIfAborted();
  fs.renameSync(editDir,target);
  try { fs.renameSync(projectDir,dest); }
  catch (error) { fs.renameSync(target,editDir); throw error; }
  return {id:project.id,missing:m.offline.map(it=>expected.get(it.name.toLowerCase()))};
}


function ownMissing(edit) {
  // Only a missing file expected by this edit may be filled by a user selection.
  const {missing=[],files}=collectTimeline(edit);
  return {missing, count:missing.length+files.filter(f=>mediaName.test(f.name)).length};
}
function location(edit) {
  if (edit.kind!=='own') {
    const {items}=editor.mediaStatus(edit.id);
    return {workspace:true,edit:edit.id,missing:items.map(it=>({name:it.id,label:it.name}))};
  }
  return {missing:ownMissing(edit).missing.map(describe)};
}
export function mediaStatus(id) {
  const edit=editor.get(id);
  if (edit.kind!=='own') return editor.mediaStatus(id);
  const {missing,count}=ownMissing(edit);
  const offline=new Map(missing.map(m=>[m.name.slice(9),m.name]));
  const clips={};
  for (const cut of store.readJson(edit.planFile)?.cuts||[]) {
    const src=cut.footage?.src||cut.src;
    if(offline.has(src)) clips[cut.id]={media:offline.get(src),plays:false};
  }
  const items=missing.map(m=>({id:m.name,name:m.label}));
  for(const sources of [store.readJson(edit.audioFile)?.sources,store.readJson(edit.aovFile)?.sources]) {
    for(const [key,item] of Object.entries(sources||{})) {
      const match=items.find(i=>i.id===offline.get(item.url));
      if(match) match.id='snd:'+key;
    }
  }
  return {portable:true,total:count,offline:missing.length,items,clips};
}
function reserve(dir) {
  const {bavail,bsize}=fs.statfsSync(dir);
  return bavail*bsize-512*MiB;
}
async function receive(req,stage,signal,max) {
  const length=Number(req.headers['content-length']);
  requirePart(Number.isSafeInteger(length) && length>0,'Choose a nonempty local file.');
  if(length>max) throw httpError(413,'This file exceeds the transfer limit.');
  if(length>reserve(stage)) throw httpError(507,'Free more space on the project drive.');
  const file=path.join(stage,'upload');
  async function* chunks() {
    let size=0,next=0;
    for await(const chunk of req.iterator({destroyOnReturn:false})) {
      size+=chunk.length;
      requirePart(size<=length);
      if(size>=next) {
        if(reserve(stage)<length-size+chunk.length) throw httpError(507,'The project drive is full.');
        next=size+64*MiB;
      }
      yield chunk;
    }
    requirePart(size===length,'Incomplete file transfer.');
  }
  await pipeline(chunks(),fs.createWriteStream(file,{flags:'wx',mode:0o600}),{signal});
  return file;
}
async function link(ctx,stage,signal) {
  const {edit}=resolveProject(ctx.p.id);
  requirePart(edit.kind==='own','Use the workspace media browser to relink this file.');
  const name=ctx.q.get('name'), filename=ctx.q.get('filename');
  const missing=ownMissing(edit).missing;
  const item=missing.find(v=>v.name===name);
  requirePart(item && mediaName.test(name) && filename,'Choose a file listed as offline.');
  const dest=confined(edit.root,item.target || path.join(edit.root,name.slice(9)));
  const folder=confined(edit.root,path.join(edit.root,'footage'));
  requirePart(path.dirname(dest)===folder && path.extname(filename).toLowerCase()===path.extname(dest).toLowerCase(),
    'Choose the same file type as the original.');
  const local=await receive(ctx.req,stage,signal,1024**4);
  if ((item.size!=null && fs.statSync(local).size!==item.size) ||
      (item.hash && fingerprint(local)!==item.hash))
    throw httpError(409,'This file does not match the original. Locate the original media.');
  signal.throwIfAborted();
  fs.mkdirSync(folder,{recursive:true});
  // Publish only a complete file. A simultaneous relink cannot overwrite a match.
  try { fs.linkSync(local,dest); }
  catch(error) {
    if (error.code==='EEXIST') throw httpError(409,'This file is already online.');
    if (!['EXDEV','ENOTSUP','EPERM'].includes(error.code)) throw error;
    await fs.promises.copyFile(local,dest,fs.constants.COPYFILE_EXCL);
  }
  // Imported clip audio is a derived file. Restore it from the selected movie
  // if both have gone offline, while preserving a separately supplied mix.
  const companion=missing.find(v=>v.name===name+'.flac');
  if(companion && /\.(mp4|mov|m4v|webm|mkv)$/i.test(dest)) {
    const audio=path.join(stage,'clip.flac');
    try {
      await extractClipAudio(dest,audio,stage,signal);
      const target=confined(folder,dest+'.flac');
      await fs.promises.copyFile(audio,target,fs.constants.COPYFILE_EXCL);
    } catch {
      // The movie is usable even if FFmpeg is unavailable. Keep the FLAC offline.
    }
  }
  editor.mediaChanged(edit.id);
  return location(editor.get(edit.id));
}

let active=0;
export const transferring=()=>active>0;
export function registerTransfers(route,json) {
  const protect=handler=>async ctx=>{
    if (!browserSession(ctx.req)) throw httpError(403,'Use File in the Launchpad window.');
    const controller=new AbortController();
    const cancel=()=>{ if(!ctx.res.writableFinished) controller.abort(); };
    ctx.res.once('close',cancel);
    active++;
    try { await handler(ctx,controller.signal); }
    catch(error) {
      if (!ctx.req.complete && !ctx.res.headersSent) ctx.res.setHeader('Connection','close');
      if (ctx.res.headersSent || controller.signal.aborted) return ctx.res.destroy();
      if (error.code==='ENOSPC') throw httpError(507,'Free more space on the project drive.');
      throw error;
    } finally { active--; ctx.res.off('close',cancel); }
  };
  const upload=handler=>protect(async(ctx,signal)=>{
    const dir=confined(store.DATA,path.join(store.DATA,'cache','transfers'));
    fs.mkdirSync(dir,{recursive:true});
    const stage=fs.mkdtempSync(path.join(dir,'incoming-'));
    try { json(ctx.res,await handler(ctx,stage,signal)); }
    finally { await fs.promises.rm(stage,{recursive:true,force:true,maxRetries:3}); }
  });
  route('GET','/api/transfer/:id',protect(ctx=>json(ctx.res,planTransfer(ctx.p.id).summary)));
  route('GET','/api/transfer/:id/offline',protect(ctx=>json(ctx.res,location(resolveProject(ctx.p.id).edit))));
  route('GET','/api/transfer/:id/zip',protect(async(ctx,signal)=>{
    const {files,summary}=planTransfer(ctx.p.id);
    if (summary.missing.length && ctx.q.get('offline')!=='1')
      throw httpError(409,'Media is offline. Review missing files before downloading.');
    ctx.res.setHeader('Content-Type','application/zip');
    ctx.res.setHeader('Content-Disposition',"attachment; filename=\"Project.launchpad.zip\"; filename*=UTF-8''"+encodeURIComponent(summary.filename).replaceAll("'","%27"));
    ctx.res.setHeader('Cache-Control','no-store');
    await writeZip(files,ctx.res,{signal});
  }));
  route('POST','/api/transfer/open',upload(async(ctx,dir,signal)=>{
    const file=await receive(ctx.req,dir,signal,1024**4);
    return openTransfer(file,dir,signal);
  }));
  route('POST','/api/transfer/:id/link',upload(link));
}
