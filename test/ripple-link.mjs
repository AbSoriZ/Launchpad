// Regression for a ripple longer than adjacent shots from the same recording.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';


const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'launchpad-cmds-'));
process.env.LAUNCHPAD_DATA = path.join(tmp, 'data'); process.env.LAUNCHPAD_EDITOR_CACHE = path.join(tmp, 'cache'); process.env.LAUNCHPAD_TRASH_DIR = path.join(tmp, 'trash');
const store = await import('../lib/store.mjs');
const editor = await import('../lib/editor.mjs');

let passed = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (err) { failed++; console.error('FAIL  ' + name + '\n      ' + (err.stack || err).toString().split('\n').slice(0, 5).join('\n      ')); } };

const wsRoot = path.join(tmp, 'ws');
const write = (f, v) => {
  fs.mkdirSync(path.dirname(f), {recursive:true});
  fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v));
};
write(path.join(wsRoot,'Chan','channel.json'), {name:'Chan'});
const foot = (id,start_s,end_s,src,in_s,more={}) => ({id,start_s,end_s,src,in_s,mode:'footage',speed:1,...more});
const S=48000;
const clip = (id,src,start_s,in_s,out_s,more) => ({id,src,start_s,in_s,out_s,gain_db:0,...more});
store.saveSettings({ workspaceRoots: [wsRoot.replace(/\\/g, '/')] });

await test('A long ripple preserves linked audio across adjacent shots of the same recording', async () => {
  const folder = path.join(wsRoot,'Chan','Videos','Ripple'), app = path.join(folder,'animation');
  const cuts = [foot('intro',0,12,'intro.mp4',0)];
  const recordings = [];
  for (let i=0;i<4;i++) {
    const id='shot'+i, start=12+i*3;
    cuts.push(foot(id,start,start+3,'same.mp4',i*4,{source_id:'take',source_in_s:i*4,game_audio:{from_s:0,to_s:3}}));
    recordings.push(clip('G-'+id,'game:same',start,i*4,i*4+3,{link:{cut:id,offset_s:0,speed:1,source_s:[i*4,i*4+3]}}));
  }
  write(path.join(app,'player.config.js'),"window.CANVAS_PLAYER = { title:'Ripple', fps:30, plan:'plan.json' };");
  write(path.join(app,'plan.json'),{narration:{duration_s:24},cuts});
  write(path.join(app,'audio-timeline.json'),{schema:'canvas-player/audio-timeline@1',sample_rate:S,duration_s:24,
    sources:{'game:same':{frames:24*S,channels:2}},tracks:[{id:'game',clips:recordings}]});
  const eid=editor.openVideo(folder);
  editor.run(eid,[{op:'ripple',edits:[{at_s:1,len_s:-9}]}]);
  const after=editor.audioLive(eid).tracks[0].clips;
  assert.equal(after.length,recordings.length);
  for (const x of recordings) {
    const c=after.find(r=>r.id===x.id);
    assert.deepEqual([c.link.cut,c.link.offset_s,c.start_s,c.in_s,c.out_s],[x.link.cut,0,x.start_s-9,x.in_s,x.out_s]);
  }
  editor.run(eid,[{op:'undo'}]);
  assert.deepEqual(editor.audioLive(eid).tracks[0].clips.map(x=>x.link.cut),recordings.map(x=>x.link.cut));
  editor.run(eid,[{op:'redo'}]);
  assert.deepEqual(editor.audioLive(eid).tracks[0].clips, after);
});
process.exit(failed?1:0);
