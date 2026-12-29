// Run the mix in the export child so editing and cancellation stay responsive.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const app=process.argv[process.argv.indexOf('--app')+1], root=path.join(app,'..');
const {sound,end,master}=JSON.parse(fs.readFileSync(path.join(root,'mix.json'),'utf8'));
const FFMPEG=process.env.FFMPEG||'ffmpeg', BATCH=48;   // inputs of one FFmpeg run: a long edit has hundreds of clips
const out=path.join(app,'master.wav'), clips=[];
for(const t of sound.tracks){
  if(t.mute) continue;
  for(const c of t.clips){
    if(c.mute) continue;
    const src=sound.sources[c.src];
    if(!src?.path || !fs.existsSync(src.path)) throw Error('Missing audio for '+c.id);
    clips.push({c,src,gain:(+t.gain_db||0)+(+c.gain_db||0)});
  }
}
const quiet=['-v','error','-nostdin','-y'];
function run(inputs,graph,tail){
  const file=path.join(root,'filters.txt');
  fs.writeFileSync(file,graph.join(';\n'));
  const go=(flag,stdio)=>spawnSync(FFMPEG,[...quiet,...inputs,flag,file,'-map','[mix]',...tail],{windowsHide:true,stdio});
  // FFmpeg 8 no longer has -filter_complex_script; it reads the same file with -/filter_complex.
  if(go('-filter_complex_script','ignore').status!==0 && go('-/filter_complex','inherit').status!==0) throw Error('FFmpeg could not mix the timeline audio.');
}
const joined=n=>Array.from({length:n},(_,i)=>'[a'+i+']').join('')+'amix=inputs='+n+':normalize=0';
/** Mixes clips into one file that starts at `from`. */
function mix(list,from,tail){
  const inputs=[],graph=[];
  list.forEach(({c,src,gain},i)=>{
    const length=c.out_s-c.in_s;
    inputs.push('-ss',String(c.in_s),'-t',String(length),'-i',src.path);
    const effects=['aresample=48000','asetpts=PTS-STARTPTS'];
    if(+src.channels===1) effects.push('pan=stereo|c0=c0|c1=c0');   // FFmpeg's own mono to stereo is 3 dB quieter than the preview
    effects.push('volume='+(gain+20*Math.log10(+src.scale||1))+'dB');
    if(+c.pan){
      const angle=(+c.pan+1)*Math.PI/4;
      effects.push('pan=stereo|c0='+(Math.SQRT2*Math.cos(angle))+'*c0|c1='+(Math.SQRT2*Math.sin(angle))+'*c1');
    }
    const curve=c.fade_shape==='hann'?':curve=hsin':'';
    if(c.fade_in_s>0) effects.push('afade=t=in:d='+c.fade_in_s+curve);
    if(c.fade_out_s>0) effects.push('afade=t=out:st='+Math.max(0,length-c.fade_out_s)+':d='+c.fade_out_s+curve);
    effects.push('adelay='+Math.round((c.start_s-from)*48000)+'S:all=1');
    graph.push('['+i+':a]'+effects.join(',')+'[a'+i+']');
  });
  run(inputs,[...graph,joined(list.length)+tail.filter+'[mix]'],tail.args);
}
const FLOAT=['-ar','48000','-ac','2','-c:a','pcm_f32le','-rf64','auto'], whole=['-t',String(end),...FLOAT];
const wantsMaster=master?.gain==='target' && Number.isFinite(+master.target_lufs);
const mixed=wantsMaster?path.join(root,'mix-parts','mix.wav'):out, last=wantsMaster?whole:['-t',String(end),'-ar','48000','-ac','2'];
const parts=path.join(root,'mix-parts');
fs.rmSync(parts,{recursive:true,force:true}); fs.mkdirSync(parts,{recursive:true});
if(!clips.length){
  if(spawnSync(FFMPEG,[...quiet,'-f','lavfi','-i','anullsrc=r=48000:cl=stereo',...last,mixed],{windowsHide:true,stdio:'inherit'}).status!==0) throw Error('FFmpeg could not make the silent track.');
}else if(clips.length<=BATCH) mix(clips,0,{filter:',apad',args:[...last,mixed]});
else{
  // Neighbours in time are mixed first, in floating point, so each run only spans its own stretch.
  clips.sort((a,b)=>a.c.start_s-b.c.start_s);
  const groups=[];
  for(let i=0;i<clips.length;i+=BATCH){
    const list=clips.slice(i,i+BATCH),from=list[0].c.start_s,file=path.join(parts,groups.length+'.wav');
    mix(list,from,{filter:'',args:[...FLOAT,file]});
    groups.push({from,file});
    console.log('sound '+Math.min(clips.length,i+BATCH)+' / '+clips.length+' clips');
  }
  run(groups.flatMap(g=>['-i',g.file]),[...groups.map((g,i)=>'['+i+':a]adelay='+Math.round(g.from*48000)+'S:all=1[a'+i+']'),joined(groups.length)+',apad[mix]'],[...last,mixed]);
}
if(wantsMaster){
  // The project's own delivery rule: one gain to its loudness, lowered when the true peak would pass its ceiling. No compression.
  const r=spawnSync(FFMPEG,['-hide_banner','-nostdin','-i',mixed,'-af','ebur128=peak=true:framelog=quiet','-f','null','-'],{windowsHide:true,encoding:'utf8',maxBuffer:1<<26});
  const text=String(r.stderr).split('Summary:').pop(), loud=+/I:\s+(-?[\d.]+) LUFS/.exec(text)?.[1], peak=+/Peak:\s+(-?[\d.]+) dBFS/.exec(text)?.[1];
  let gain=0;
  if(loud>-70 && Number.isFinite(peak)) gain=Math.min(+master.target_lufs-loud,(Number.isFinite(+master.peak_ceiling_dbtp)?+master.peak_ceiling_dbtp:0)-peak);
  console.log('sound '+loud+' LUFS, peak '+peak+' dBTP, gain '+gain.toFixed(2)+' dB');
  if(spawnSync(FFMPEG,[...quiet,'-i',mixed,'-af','volume='+gain+'dB','-ar','48000','-ac','2','-c:a','pcm_s24le','-rf64','auto',out],{windowsHide:true,stdio:'inherit'}).status!==0) throw Error('FFmpeg could not write the final sound.');
}
fs.rmSync(parts,{recursive:true,force:true});
process.argv.push('--no-audio-render');
require(process.env.LP_RENDER_DRIVER);
