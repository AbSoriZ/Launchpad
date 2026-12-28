// Run the mix in the export child so editing and cancellation stay responsive.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const app=process.argv[process.argv.indexOf('--app')+1];
const {sound,end}=JSON.parse(fs.readFileSync(path.join(app,'..','mix.json'),'utf8'));
const args=['-v','error','-nostdin','-y'], graph=[],labels=[];
for(const t of sound.tracks){
  if(t.mute) continue;
  for(const c of t.clips){
    if(c.mute) continue;
    const i=labels.length,src=sound.sources[c.src],length=c.out_s-c.in_s;
    if(!src?.path || !fs.existsSync(src.path)) throw Error('Missing audio for '+c.id);
    args.push('-ss',String(c.in_s),'-t',String(length),'-i',src.path);
    const effects=['aresample=48000','asetpts=PTS-STARTPTS','volume='+((+t.gain_db||0)+(+c.gain_db||0))+'dB'];
    if(+c.pan){
      const angle=(+c.pan+1)*Math.PI/4;
      effects.push('pan=stereo|c0='+(Math.SQRT2*Math.cos(angle))+'*c0|c1='+(Math.SQRT2*Math.sin(angle))+'*c1');
    }
    if(c.fade_in_s>0) effects.push('afade=t=in:d='+c.fade_in_s);
    if(c.fade_out_s>0) effects.push('afade=t=out:st='+Math.max(0,length-c.fade_out_s)+':d='+c.fade_out_s);
    effects.push('adelay='+Math.round(c.start_s*48000)+'S:all=1');
    labels.push('[a'+i+']');
    graph.push('['+i+':a]'+effects.join(',')+labels[i]);
  }
}
if(labels.length){
  graph.push(labels.join('')+'amix=inputs='+labels.length+':normalize=0,apad[mix]');
  const file=path.join(app,'..','filters.txt');
  fs.writeFileSync(file,graph.join(';\n'));
  args.push('-filter_complex_script',file,'-map','[mix]');
}else args.push('-f','lavfi','-i','anullsrc=r=48000:cl=stereo');
const mix=(list,stdio)=>spawnSync(process.env.FFMPEG||'ffmpeg',[...list,'-t',String(end),'-ar','48000','-ac','2',path.join(app,'master.wav')],{windowsHide:true,stdio});
let result=mix(args,labels.length?'ignore':'inherit');
// FFmpeg 8 no longer has -filter_complex_script; it reads the same file with -/filter_complex.
if(result.status!==0 && labels.length) result=mix(args.map(a=>a==='-filter_complex_script'?'-/filter_complex':a),'inherit');
if(result.status!==0) throw Error('FFmpeg could not mix the timeline audio.');
process.argv.push('--no-audio-render');
require(process.env.LP_RENDER_DRIVER);
