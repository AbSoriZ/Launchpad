// Collect saved timeline documents and their media. Never walk a workspace project,
// execute a generator, or include a player's scripts, undo history or recovery data.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {contains} from './paths.mjs';
import {inWorkspace,mediaPath} from './media.mjs';
import {audioFileInfo,blankPlan} from './editor.mjs';

const video = /\.(mp4|mov|m4v|webm|mkv)$/i;
const audio = /\.(wav|flac|mp3|m4a|ogg|opus|aac)$/i;
const image = /\.(png|webp|jpg|jpeg|gif|avif)$/i;
const portable = /^footage\/[a-z0-9_ -][a-z0-9_. -]{0,219}$/i;
const excluded = /^(?:\.|backups?$|recovery$|private$|secrets?$|credentials?$|node_modules$|scripts$|undo$|steps$|blobs$|.*\.lpproj$|(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$))/i;
const fwd = s => s.replaceAll('\\','/');
const leaf = s => path.posix.basename(fwd(s)).replace(/[\x00-\x1f\x7f]/g,'').slice(0,255);
const digest = s => createHash('sha256').update(s).digest('hex').slice(0,24);
const key = s => process.platform === 'win32' ? s.toLowerCase() : s;
const fail = message => { throw Object.assign(Error(message), {status:409}); };

// contains() resolves real ancestors as well. Reject links even to other files in
// the same project and do not turn an arbitrary JSON path into an attachment.
function inspect(root, file) {
  if (!contains(root, file)) return null;
  const parts = path.relative(root, file).split(path.sep);
  if (parts.some(s => excluded.test(s) || /[:\x00-\x1f]|[. ]$/.test(s))) return null;
  let current = root;
  for (const part of parts) {
    current = path.join(current,part);
    const stat = fs.lstatSync(current,{throwIfNoEntry:false});
    if (!stat) return {file, online:false};
    if (stat.isSymbolicLink()) return null;
    if (current === file) return stat.isFile() ? {file, online:true} : null;
    if (!stat.isDirectory()) return null;
  }
  return null;
}
function read(root, file) {
  if (!file) return null;
  const source = inspect(root,file);
  if (!source || !/\.json$/i.test(file)) fail('A timeline document is outside this project or has an unsupported format.');
  if (!source.online) return null;
  if (fs.statSync(file).size > 64*1024*1024) fail('A timeline document exceeds 64 MB.');
  try { return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')); }
  catch { fail('A timeline document is unreadable. Repair it before exporting.'); }
}

// Strip local build provenance and machine paths, without changing creative text.
function clean(k,v) {
  if (/^(?:__proto__|constructor|prototype|generated_by|built_by|edit_file|editor_original|videoRoot|projectDir|playerConfig|scripts?|generator|api[_-]?key|token|password|secret)$/i.test(k)) return undefined;
  if (typeof v === 'string' && !/^(?:text|description|describe|title|label|shows|phrase|for_words|reply|w|word)$/.test(k)
      && /^(?:[a-z]:[\\/]|\\\\|\/|file:)/i.test(v)) return undefined;
  return v;
}

export function collectTimeline(E) {
  const own = E.kind === 'own', docs = E.partsRoot || E.root;
  const files = [], missing = [];
  const config = {narration:'', graphicsPlan:null, audioTimeline:false};
  let documentBytes = 0;
  const add = (name,value) => {
    const data = Buffer.from(JSON.stringify(value,clean)+'\n');
    documentBytes += data.length;
    if (data.length>32*1024*1024 || documentBytes>128*1024*1024) fail('The timeline documents are too large to import.');
    files.push({name:'timeline/'+name, data});
  };
  const index = own && read(E.root,path.join(E.root,'transfer-index.json'));
  const previous = new Map();
  for (const item of index?.items || []) {
    const rel = item?.name?.startsWith('timeline/') && item.name.slice(9);
    if (rel && portable.test(rel) && !excluded.test(leaf(rel)) && (video.test(rel)||audio.test(rel)||image.test(rel))) previous.set(key(rel),item);
  }

  const roots = own ? [E.root] : [...new Set([E.root,...(E.roots||[])])];
  const byFile = new Map(), names = new Set();
  // An unavailable or unapproved drive remains offline. Never probe files outside
  // this edit's media roots, even for a suggested replacement or fingerprint.
  function locate(ref, alternatives=[]) {
    for (const value of [ref,...alternatives]) {
      if (typeof value !== 'string' || !value) continue;
      const raw = fwd(value);
      if (/^(?:\/\/|[a-z][a-z0-9+.-]+:)/i.test(raw)) continue;
      const foreign = process.platform === 'win32' ? raw.startsWith('/') : /^[a-z]:/i.test(raw);
      const file = foreign ? raw : path.resolve(E.app,raw);
      const candidates = new Set(foreign ? [] : [file]);
      if (!own) {
        const mapped = mediaPath(file);
        if (mapped !== file && path.isAbsolute(mapped)) candidates.add(mapped);
        const here = inWorkspace(file);   // written on another computer: the same file in a workspace folder
        if (here) candidates.add(path.resolve(here));
      }
      for (const candidate of candidates) {
        for (const root of roots) {
          const found = inspect(root,candidate);
          if (found?.online) return found;
          if (found && candidate === file && value === ref && own) return found;
        }
      }
    }
    return {file:null, online:false};
  }
  function asset(ref, type, {alternatives=[], optional=false, as='', label=''}={}) {
    if (typeof ref !== 'string' || !type.test(ref) || ref.includes('\0')) fail('The timeline references an unsupported media type.');
    const found = locate(ref,alternatives.filter(a => typeof a==='string' && type.test(a)));
    const id = key(found.file || fwd(ref));
    if (byFile.has(id)) return byFile.get(id);
    if (!found.online && optional) return null;
    const local = found.file && fwd(path.relative(E.root,found.file));
    const reuse = own && local && portable.test(local) && !excluded.test(leaf(local)) && !local.includes('..');
    const ext = path.extname(ref).toLowerCase();
    const rel = as || (reuse ? local : 'footage/'+digest(id)+ext);
    const name = 'timeline/'+rel;
    if (names.has(name.toLowerCase())) fail('Two media files have the same name on Windows. Rename one before exporting.');
    names.add(name.toLowerCase());
    const prior = previous.get(key(rel));
    const entry = {name, label:leaf(typeof prior?.label==='string' && prior.label || label || ref)};
    if (found.online) {
      entry.file = found.file;
      files.push(entry);
    } else {
      if (Number.isSafeInteger(prior?.size) && prior.size>0) entry.size = prior.size;
      if (/^[a-f0-9]{64}$/i.test(prior?.hash || '')) entry.hash = prior.hash;
      if (own && found.file && path.dirname(found.file) === path.join(E.root,'footage')) {
        Object.defineProperty(entry,'target',{value:found.file});
      }
      missing.push(entry);
    }
    const result = {rel, entry};
    byFile.set(id,result);
    return result;
  }
  function movie(ref, needsSound=false, shows='') {
    const label = typeof shows==='string' && video.test(shows) ? leaf(shows) : '';
    const {rel,entry} = asset(ref,video,{label});
    asset(ref+'.flac',audio,{as:rel+'.flac',optional:!needsSound,label:entry.label+'.flac'});
    return rel;
  }

  const plan = read(docs,E.planFile) || blankPlan(E);
  if (!Array.isArray(plan.cuts)) fail('The timeline needs a valid list of cuts.');
  const recordings = new Set();
  const clips = new Map(), linkedSound = new Map();
  function picture(cut, full=false) {
    const f = cut.footage || cut;
    if (full && (cut.mode && cut.mode!=='footage' || !f.src)) {
      fail('This timeline uses a custom player. Render those shots to footage before sharing the editable project.');
    }
    if (f.src) {
      const ref = f.src;
      f.src = movie(ref,own && !!cut.game_audio && !mix,cut.shows);
      clips.set(ref,f.src);
      if (own && !mix && ref!==f.src) {
        const sourceId = src => 'source-'+createHash('sha1').update(src+'.flac').digest('hex').slice(0,12);
        linkedSound.set(sourceId(ref),sourceId(f.src));
      }
      if (cut.footage) {
        delete cut.src;
        delete cut.src2;
        if (full && !cut.mode) cut.mode='footage';
      }
    }
    if (f.src2) { const ref=f.src2; f.src2=movie(ref); clips.set(ref,f.src2); }
    if (full) {
      if (cut.clip?.src_id) recordings.add(cut.clip.src_id);
      if (cut.source_id) recordings.add(cut.source_id);
    }
  }
  const mix = read(docs,E.audioFile), changes = read(docs,E.aovFile);
  for (const cut of plan.cuts) picture(cut,true);
  // Raw recordings related to rendered footage windows remain available in the
  // imported media drawer. Do not copy the whole catalog or its absolute paths.
  if (!own && recordings.size) {
    const list = read(E.root,path.join(E.root,'storyboard','footage','sources.json')) || [];
    for (const s of list) if (s?.file && recordings.has(s.id)) asset(s.file,video);
  }
  const overrides = read(docs,E.overridesFile);
  if (overrides) {
    for (const list of [overrides.added,overrides.cuts]) {
      for (const c of Object.values(list || {})) if (c) picture(c);
    }
    add('editor-overrides.json',overrides);
  }

  const narration = E.cfg?.narration || plan.narration?.file || E.narrationFile;
  let voice;
  if (narration && narration!=='__silence.wav') {
    voice = asset(narration,audio,{alternatives:[E.narrationFile]});
    config.narration = voice.rel;
    plan.narration = {...plan.narration,file:voice.rel};
  }
  if (mix || changes) {
    if (mix && (mix.schema !== 'canvas-player/audio-timeline@1' || !Array.isArray(mix.tracks))) fail('Unsupported audio timeline version.');
    const used = new Set();
    function use(c) {
      if (!c) return;
      // Rendered voice effects are cache files. The editor regenerates them
      // from the dry source and the clip/track effect settings.
      if (c.dry_src) { c.src=c.dry_src; delete c.dry_src; }
      if (linkedSound.has(c.src)) c.src=linkedSound.get(c.src);
      if (c.src) used.add(c.src);
    }
    for (const t of mix?.tracks || []) for (const c of t.clips || []) use(c);
    for (const list of [changes?.added,changes?.clips]) for (const c of Object.values(list || {})) use(c);
    for (const doc of [mix,changes]) {
      if (!doc?.sources) continue;
      for (const [id,s] of Object.entries(doc.sources)) {
        if (!used.has(id)) { delete doc.sources[id]; continue; }
        const source = asset(s.url || s.path,audio,{alternatives:[s.path]});
        s.url = source.rel;
        delete s.path;
        delete s.of;
      }
    }
    for (const id of used) if (!Object.hasOwn(mix?.sources || {},id) && !Object.hasOwn(changes?.sources || {},id) &&
      !(own && !mix && /^source-[a-f0-9]{12}$/.test(id))) fail('An audio clip has no registered source. Restore its source entry before sharing.');
    if (changes) add('audio-overrides.json',changes);
    if (mix) { add('audio-timeline.json',mix); config.audioTimeline=true; }
  }
  if (voice && !mix) {
    const info = voice.entry.file && audioFileInfo(voice.entry.file);
    const rate = info?.rate || 48000, duration = info?.frames/rate || +plan.narration.duration_s || 60;
    plan.narration.duration_s ||= duration;
    add('audio-timeline.json',{schema:'canvas-player/audio-timeline@1',sample_rate:rate,duration_s:duration,
      sources:{narration:{url:voice.rel,channels:info?.channels || 2,frames:Math.round(rate*duration)}},
      tracks:[{id:'narration',label:'Narration',gain_db:0,envelopes:[],clips:[
        {id:'N-master',src:'narration',start_s:0,in_s:0,out_s:duration,gain_db:0}]},
        {id:'game',label:'Clip audio',gain_db:0,envelopes:[],clips:[]},
        {id:'music',label:'Music',gain_db:0,envelopes:[],clips:[]}]});
    config.audioTimeline=true;
  }

  if (typeof plan.cues === 'string' && plan.cues) {
    const cues = read(docs,path.resolve(path.dirname(E.planFile),plan.cues));
    if (!cues || ![cues.paragraphs,cues.words,cues.spaces,cues.cues].some(Array.isArray))
      fail('The linked word cues are missing or unsupported. Restore them before sharing.');
    add('cues.json',cues);
    plan.cues = 'cues.json';
  }
  const gfx = read(docs,E.gfxFile);
  if (gfx) {
    if (!Array.isArray(gfx.entries)) fail('Unsupported graphics plan.');
    for (const g of gfx.entries) {
      if (g?.pin?.kind==='cut' && g.pin.src) g.pin.src=clips.get(g.pin.src) || movie(g.pin.src);
      if (g?.pin?.kind==='aud' && linkedSound.has(g.pin.src)) g.pin.src=linkedSound.get(g.pin.src);
      for (const k of ['src','image','poster']) if (g?.[k] && typeof g[k]==='string') g[k]=asset(g[k],image).rel;
    }
    add('graphics.json',gfx);
    config.graphicsPlan='graphics.json';
  }
  const state = read(E.state,path.join(E.state,'state.json'));
  if (state) add('state.json',{tracks:state.tracks,hidden:state.hidden});
  const notes = read(docs,E.notesFile);
  if (notes) add('edit-notes.json',notes);
  const timing = read(docs,E.notesFile?.replace(/\.json$/i,'.timeline.json'));
  if (timing) add('edit-notes.timeline.json',{revs:timing.revs});
  add('plan.json',plan);

  if (own) {
    const dir = path.join(E.root,'footage');
    if (contains(E.root,dir) && fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) {
      for (const f of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
        if (f.isFile() && video.test(f.name) && !excluded.test(f.name)) movie('footage/'+f.name);
      }
    }
    for (const {name} of previous.values()) {
      const ref = name.slice(9);
      if (video.test(ref)) movie(ref);
      else asset(ref,audio.test(ref) ? audio : image);
    }
  }
  const warning = !own && (E.cfg?.project || gfx?.entries?.some(g=>g?.kind!=='card'))
    ? 'Custom player scripts stay on this computer. Graphics entries remain editable, but custom overlays may look different.'
    : undefined;
  return {files,missing,config,warning};
}
