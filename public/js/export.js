// "Export final video" in the Publish step. One compact card: the button with the defaults it picked, a small Settings disclosure, a thin bar per part while it runs with the
// combined fps and time left, then the file with Open folder and Play. The server side is lib/export.mjs (/api/export/<project or editor id>).
import { h, mount, icon, btn, toast, dialog, field, confirmDialog } from './ui.js';
import { api } from './state.js';

if (!document.getElementById('export-css')) document.head.append(h('style', { id: 'export-css' }, `
.xp { display: flex; flex-direction: column; gap: 8px; }
.xp-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.xp-sum { font-size: 12.5px; color: var(--muted); }
.xp-line { font-size: 12.5px; display: flex; align-items: center; gap: 6px; min-width: 0; }
.xp-line.warn { color: var(--warn); } .xp-line.bad { color: var(--bad, #ff6b6b); } .xp-line.ok .icon { color: var(--ok); }
.xp-file { font-family: var(--mono, ui-monospace, monospace); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
.xp-bars { display: grid; gap: 3px; }
.xp-bar { display: grid; grid-template-columns: 14px 1fr; align-items: center; gap: 6px; font-size: 10.5px; color: var(--muted); }
.xp-bar i { display: block; height: 4px; border-radius: 2px; background: var(--line-2); overflow: hidden; }
.xp-bar i b { display: block; height: 100%; background: var(--accent, #6d8bff); transition: width .8s linear; }
.xp-set { font-size: 12.5px; } .xp-set summary { cursor: pointer; color: var(--muted); }
.xp-grid { display: grid; grid-template-columns: auto 1fr; gap: 4px 10px; align-items: center; margin-top: 6px; }
.xp-grid input { width: 64px; padding: 2px 6px; }
.xp-grid .muted { font-size: 11.5px; }`));

const cache = {};                       // key -> last status, so a re-render shows it at once
const mins = (s) => (s == null ? '?' : s < 60 ? `${s} s` : `${Math.round(s / 60)} min`);
const num = (n) => (n == null ? '?' : Number(n).toLocaleString('en-US'));
/** 5:12 or 1:05:12 */
export const clock = (s) => { if (s == null || !isFinite(s)) return '?'; s = Math.max(0, Math.round(s)); const hh = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return hh ? `${hh}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
/** "Rendered in 10:42 (26:27 of video, 2.5× real time)" for a finished run (server runOf). */
export const doneText = (r) => `Rendered in ${clock(r.elapsed_s)}` + (r.video_s && r.speed_x ? ` (${clock(r.video_s)} of video, ${r.speed_x}× real time)` : '');
/** The running line: percent, elapsed, fps, time left. */
export const runningText = (r) => r.phase === "cleanup" ? "MP4 saved. Cleaning the export cache…" : /^(join|writing)/.test(r.phase || '') ? `Joining the parts and adding the sound… · ${clock(r.elapsed_s)} elapsed`
  : r.fast && !r.done ? 'Checking the timeline and cache… · '+clock(r.elapsed_s)+' elapsed'
  : !r.total || !r.done ? `Starting the parts… · ${clock(r.elapsed_s)} elapsed`
  : `${Math.floor(r.done / r.total * 100)}% · ${num(r.done)} / ${num(r.total)} frames${r.cachedFrames ? " · "+num(r.cachedFrames)+" reused" : ""} · ${clock(r.elapsed_s)} elapsed${r.fps ? ` · ${r.fps} fps` : ''}${r.left_s != null ? ` · about ${clock(r.left_s)} left` : ''}`;
const mb = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`);

/** The card, or null when the project has no video folder. key: a project id (p_...) or an editor id (v_...). */
export function exportCard(key, { hasVideo = true } = {}) {
  if (!hasVideo) return null;
  const el = h('section.card.xp', { 'aria-label': 'Export final video' });

  let timer = null;
  const poll = (on) => { clearInterval(timer); timer = on ? setInterval(async () => { if (!el.isConnected) return clearInterval(timer); try { const { job, run } = await api.get(`/api/export/${key}?job=1`); cache[key] = { ...cache[key], job, run }; draw(); if (run?.state !== 'running') { poll(false); load(); } } catch { /* next tick */ } }, 2000) : null; };
  const load = async () => { try { cache[key] = await api.get(`/api/export/${key}`); draw(); poll(cache[key].run?.state === 'running'); } catch (err) { mount(el, h('h3', 'Export final video'), h('p.xp-line.bad', icon('warn', 14, 'The export status could not be read: ' + err.message), err.message)); } };
  const go = (resume=false) => exportDialog(key, cache[key], job => {
    cache[key].job = job; cache[key].run = job; draw(); poll(true);
  },resume);
  const draw = () => {
    const s = cache[key];
    if (!s) return mount(el, h('div.xp-row', h('h3', 'Export final video'), h('span.xp-sum', 'Checking this PC…')));
    const d = s.defaults, j = s.job, running = j?.state === 'running', run = s.run, outsideRun = !!(run?.outside && run.state === 'running'), live = running || outsideRun;
    const parts = d.parts, bitrate = d.bitrate;
    const blocked = !s.exporter ? 'This project needs an available video renderer. Check the project files and export settings.' : s.needs_trust ? 'This project has its own scripts. Export asks you to trust it first.' : s.gpu_missing ? (d.encoder === 'webcodecs' ? s.gpu_missing : `${s.gpu_missing} The exporter needs the GPU encoder.`) : s.busy ? (s.busy.by === 'outside' ? `Another export is running outside the app (pid ${s.busy.pids.join(', ')}).` : `Launchpad is exporting ${s.busy.video}.`) : null;
    const summary = `${d.encoder==='webcodecs' ? 'Hardware H.264 (WebCodecs)' : d.encoder ? 'GPU (NVENC)' : 'no GPU encoder'} · ${bitrate} Mbps · ${parts} part${parts === 1 ? '' : 's'} at once${s.estimate ? ` · about ${mins(s.estimate.seconds)} to export` : ''}`;
    const head = h('div.xp-row',
      live ? h('h3', 'Exporting…') : btn('Export…', () => go(), { ic: 'download', kind: 'primary small', title: 'Choose file and export settings' }),
      !live && h('span.xp-sum', { title: s.estimate ? `${d.why}\nThe estimate comes from the last export of this video: ${s.estimate.fps} fps over ${num(s.estimate.frames)} frames.` : d.why }, summary),
      running && run?.phase !== 'cleanup' && btn('Cancel', async () => { try { await api.post(`/api/export/${key}/cancel`, {}); } catch (err) { toast(err.message, 'bad'); } load(); }, { kind: 'ghost small' }));
    const lines = [];
    if (j?.deviceReport && j.args?.includes('--resident')) {
      const {frames,errors,direct=0}=j.deviceReport;
      lines.push(h('p.xp-line',(frames+direct).toLocaleString()+' footage frames stayed on CUDA through encoding.' +
        (errors ? ' '+errors+' segments retried with the standard renderer.' : '')));
    }
    if (j?.compositorFallback) lines.push(h('p.xp-line.warn','OpenCL unavailable. Using hybrid compositing.'));
    if (blocked && !live) lines.push(h('p.xp-line.warn', icon('warn', 14, `Export is blocked: ${blocked}`), blocked));
    if (s.stale?.length && !live && !(j && j.state === 'done')) lines.push(h('p.xp-line.warn', { title: s.stale.map((x) => x.file).join('\n') }, icon('warn', 14, 'The master wav is older than some audio stems; you can still export it as it is'),
      `${s.stale.map((x) => x.stem).join(', ')} ${s.stale.length === 1 ? 'is' : 'are'} newer than the master wav: the master may not have ${s.stale.length === 1 ? 'it' : 'them'} yet.`));
    if (live) {
      if (running) lines.push(h('div.xp-bars', j.parts.map((p) => { const of = p.end != null && p.first != null ? p.end - p.first : null, pc = of ? Math.min(100, (100 * p.done) / of) : 0;
        return h('div.xp-bar', { title: `Part ${p.i}: ${num(p.done)} / ${num(of)} frames` }, h('span', p.i), h('i', h('b', { style: `width:${pc.toFixed(1)}%` }))); })));
      lines.push(h('p.xp-line', icon('spark', 14, 'An export is running: this line updates every few seconds'), runningText(run)));
      if (outsideRun) lines.push(h('p.xp-line.muted', icon('info', 14, 'This export was started from a command line or an agent, not by this button'), `Started outside Launchpad (pid ${run.pid}). Stop it where it was started; Launchpad only shows its progress.`));
    } else if (exportProblem(run)) {
      lines.push(problemPanel(run), run.resumable && h('div.xp-row',btn('Resume Export',()=>go(true),{kind:'small',ic:'refresh',title:'Review the destination and reuse matching cached segments'})));
    } else if (j?.state === 'done' && run?.state !== 'cancelled') {
      lines.push(h('div.xp-line.ok', icon('check', 14, 'The export finished'), h('span.xp-file', { title: j.out }, j.out), h('span.xp-sum', `${mb(j.bytes)} · ${doneText(run?.state === 'done' ? run : { elapsed_s: j.elapsed_s, video_s: j.video_s, speed_x: j.elapsed_s && j.video_s ? Math.round(j.video_s / j.elapsed_s * 10) / 10 : null })}`)));
      lines.push(h('div.xp-row', btn('Open folder', () => api.post(`/api/export/${key}/open`, { what: 'folder' }).catch((e) => toast(e.message, 'bad')), { ic: 'external', kind: 'small' }),
        btn('Play', () => api.post(`/api/export/${key}/open`, { what: 'file' }).catch((e) => toast(e.message, 'bad')), { kind: 'small', title: 'Play it in the system\'s video player' }),
        j.archived && h('span.xp-sum', { title: j.archived }, 'The previous final is in _archive.')));
    } else if (!j && run?.state === 'done') lines.push(h('div.xp-line.ok', icon('check', 14, 'The last export of this video finished'), h('span.xp-file', { title: run.out || '' }, run.out || 'The last export'), h('span.xp-sum', `${doneText(run)}${run.ended_at ? ` · ${new Date(run.ended_at).toLocaleString()}` : ''}`)));
    else if (run?.state === 'cancelled') lines.push(h('p.xp-line', icon('info', 14, 'You cancelled this export'), `Cancelled.${run.restored ? ' The previous final is back in place.' : ''}`));
    mount(el, head, ...lines);
  };
  draw(); load();
  return el;
}


export const exportProblem = r => ['failed','stopped'].includes(r?.state);
export function problemPanel(r) {
  const interrupted = r.state === 'stopped';
  const progress = r.total ? num(r.done || 0)+' / '+num(r.total)+' frames ('+Math.round(100*r.done/r.total)+'%)' : '';
  const time = r.ended_at || r.updated_at;
  return h('section.export-issue',{role:'status'},
    h('strong',interrupted?'Export interrupted':'Export failed'),
    h('span',[r.phase,progress,time && new Date(time).toLocaleString()].filter(Boolean).join(' · ')),
    h('span',r.error || 'No cause was recorded.'),
    r.signal ? h('small','Signal '+r.signal) : r.exitCode!=null && h('small','Exit code '+r.exitCode),
    r.restored ? h('span','Previous output restored.') : r.archived && h('span','Previous output archived at '+r.archived),
    r.out && h('small',r.out),
    r.resumable && h('span.muted','Resume checks the current timeline and reuses matching cached segments. Changed or missing segments render again.'));
}

// Both entry points send exactly the options the creator reviewed.
/** Asks before a project's own scripts may run; true once it is trusted. `status` becomes the export status after it. */
export async function trustProject(key, folder, status = null) {
  if (!await confirmDialog('This project draws its titles, subtitles or graphics with its own scripts. Trust it only if you made it or know who did: its scripts will run on this computer, in the preview and in exports. ' + folder, { title: 'Trust this project?', ok: 'Trust project' })) return false;
  try { const now = await api.post('/api/export/' + key + '/trust', { trust: true }); if (status) Object.assign(status, now); return true; } catch (err) { toast(err.message, 'bad'); return false; }
}
export async function exportDialog(key, s, started, resume=false) {
  if (s.needs_trust) {
    if (!await trustProject(key, s.needs_trust, s)) return;
  }
  const previous = resume && s.run?.resumable ? s.run : null;
  const d = s.defaults;
  const input = (value, attrs={}) => h('input', {type:'text',value, required:true, ...attrs});
  const name = input((previous?.out || s.out)?.split(/[\\/]/).pop() || 'Video.mp4');
  const folder = input(previous?.out?.replace(/[^\\/]+$/,'').replace(/([^:])[\\/]$/,'$1') || s.final_media || '');
  const rate = input(previous?.bitrate || d.bitrate, {type:'number', min:2, max:50});
  const parts = input(d.parts, {type:'number', min:1, max:16});
  const smart = s.smart && h('option',{value:'smart'},'Smart Re-Export');
  const mode = (s.fast || smart) && !previous ? h('select',
    smart, h('option',{value:'standard'},s.fast ? 'Standard export' : 'Draw every frame'),
    s.fast && h('option',{value:'full'},'Full export')) : null;
  const compositor = s.fast ? h('select',
    h('option',{value:'gpu'},s.layered ? 'Native GPU (Vulkan + OpenCL)' : 'Native scene (Vulkan)'),
    h('option',{value:'resident'},'CUDA footage (experimental)'),
    s.layered &&
    h('option',{value:'hybrid'},'Hybrid (Vulkan + CPU)')) : null;
  const note = h('p.warn-text', {role:'alert'});
  const preview = h('output.output-path');
  const blocked = !s.exporter ? 'No exporter found for this video.' : s.gpu_missing || (s.busy && 'Another export is running.');
  const endpoint = '/api/export/' + key;
  let archive = false, force = false, approvedOutput = null;
  const filename = () => name.value.trim().replace(/\.mp4$/i,'') + '.mp4';
  function update() {
    if (mode && smart) {
      const compatible = +rate.value === s.smart.bitrate;
      if (!compatible && mode.value === 'smart') mode.value = 'standard';
      if (compatible && smart.disabled && mode.value === 'standard') mode.value = 'smart';
      smart.disabled = !compatible;
    }
    archive = force = false; approvedOutput = null;
    preview.textContent = folder.value.trim().replace(/[\\/]+$/,'') + (folder.value.includes('\\') ? '\\' : '/') + filename();
    note.textContent = blocked || '';
    submit.textContent = previous ? 'Resume Export' : 'Export';
  }
  const browse = btn('Browse…', async () => {
    browse.disabled = true;
    try {
      const {file} = await api.post(endpoint+'/browse',{folder:folder.value,name:filename()});
      if (file) {
        name.value = file.split(/[\\/]/).pop();
        folder.value = file.slice(0,-name.value.length).replace(/([^:])[\\/]$/,'$1');
        update();
      }
    } catch(e) { note.textContent = e.message; }
    finally { browse.disabled = false; }
  }, {ic:'folder'});
  const submit = h('button.btn.primary',{type:'submit',disabled:!!blocked},'Export');
  const form = h('form.export-form',{oninput:update,onsubmit:async e=>{
    e.preventDefault();
    if (submit.disabled || browse.disabled) return;
    const options = {folder:folder.value.trim(),name:filename(),bitrate:+rate.value,parts:+parts.value,archive,force,approvedOutput};
    if (mode) options.smart = mode.value === 'smart';
    if (mode?.value === 'full') options.full = true;
    if (compositor) options.compositor = compositor.value;
    lock.disabled = submit.disabled = true;
    try {
      const r = await api.post(endpoint,options);
      if (r.confirmOutput) {
        approvedOutput = r.confirmOutput;
        preview.textContent = approvedOutput;
        note.textContent = 'This destination is outside the project export folder. Confirm the full path below before writing there.';
        submit.textContent = 'Confirm destination';
      } else if (r.conflict) {
        note.textContent = 'This file exists. Archive it beside the new export first? It may be a partial or a previous final.';
        archive = true; submit.textContent = 'Archive and export';
      } else if (r.stale) {
        note.textContent = 'Audio stems have changed since the master was made. Use the existing master?';
        force = true; submit.textContent = 'Use master and continue';
      } else if (r.ok) { panel.close(); started(r.job); }
    } catch(err) { update(); note.textContent = err.message; }
    finally { lock.disabled = submit.disabled = false; }
  }});
  const lock = h('fieldset.export-fields',
    field('File name',name),
    (mode || compositor) && h('div.encode-row',
      mode && field('Export mode',mode),
      compositor && field('Compositing',compositor)),
    !s.fast && smart && h('span.muted','Smart copies the frames that did not change from the last MP4 at ' + s.smart.bitrate + ' Mbps and draws the others.'),
    s.fast && h('span.muted', (mode && smart ? 'Smart reuses matching frames from the last MP4 at ' + s.smart.bitrate + ' Mbps. ' : '') + (mode ? 'Standard reuses segments. Full renders every frame. ' : '') +
      'CUDA keeps supported SDR footage on the GPU through encoding. HDR, masks and custom scenes can use the standard path. Compare a range before replacing a final.'),
    h('div.location-row',field('Save in',folder), /^(Win|Mac)/.test(navigator.platform) && browse),
    h('section.output-summary',h('strong',d.encoder==='webcodecs'?'MP4  ·  H.264  ·  WebCodecs':'MP4  ·  H.264  ·  NVENC'),h('span.muted',[d.size, d.fps && d.fps+' fps', d.gpu].filter(Boolean).join('  ·  ')),
      h('div.encode-row',field('Bitrate (Mbps)',rate),s.parallel && field('Parallel parts',parts))),
    preview);
  const panel = dialog({title:previous ? 'Resume Export' : 'Export video'},form);
  if(previous) form.append(problemPanel(previous));
  form.append(lock,note,h('div.dialog-actions',btn('Reset',()=>{
    folder.value=s.final_media || ''; name.value=s.out?.split(/[\\/]/).pop() || 'Video.mp4';
    rate.value=d.bitrate; parts.value=d.parts; if (mode) mode.value=smart && d.bitrate === s.smart.bitrate ? 'smart' : 'standard'; if (compositor) compositor.value='gpu'; update();
  },{kind:'ghost'}),h('span.spacer'),btn('Cancel',()=>panel.close()),submit));
  update(); name.focus(); name.setSelectionRange(0,Math.max(0,name.value.length-4));
}
