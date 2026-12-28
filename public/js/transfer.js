// Project archives are local files. Stream downloads through the browser and uploads as raw files.
import { api, S, flushSave, saveState, refreshApp } from './state.js';
import { h, btn, dialog, icon, mount, toast } from './ui.js';
import { scriptNeedsSave } from './script.js';

const endpoint = id => '/api/transfer/' + encodeURIComponent(id);
const wrap = { style: { overflowWrap: 'anywhere' } };
function size(bytes) {
  const unit = [1e12, 1e9, 1e6, 1e3, 1].find(n => bytes >= n) || 1;
  return (bytes / unit).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' +
    ({ 1: 'B', 1000: 'KB', 1000000: 'MB', 1000000000: 'GB', 1000000000000: 'TB' })[unit];
}
const actions = (...buttons) => h('div.dialog-actions', { style: { flexWrap: 'wrap' } }, h('span.spacer'), buttons);
function problem(panel, message) {
  const close = btn('Close', panel.close);
  mount(panel.body, h('p.warn-text', { ...wrap, role: 'alert' }, message), actions(close));
  close.focus();
}
function progress() {
  const meter = h('progress', { max: 1, style: { width: '100%', accentColor: 'var(--accent)' } });
  const status = h('p', { ...wrap, role: 'status' });
  function update(text, fraction) {
    status.textContent = text;
    meter.setAttribute('aria-label', text);
    if (fraction == null) meter.removeAttribute('value');
    else meter.value = fraction;
  }
  return { meter, status, update };
}
function sendFile(url, file, signal, bar, description) {
  return new Promise((resolve, reject) => {
    const req = new XMLHttpRequest();
    const abort = () => req.abort();
    req.open('POST', url);
    req.responseType = 'json';
    req.setRequestHeader('Content-Type', 'application/octet-stream');
    bar.update(description, 0);
    req.upload.onprogress = e => {
      if (e.lengthComputable && e.total) bar.update(description + ' · ' + Math.floor(100 * e.loaded / e.total) + '%', e.loaded / e.total);
    };
    req.upload.onload = () => bar.update('Checking files…');
    req.onload = () => {
      if (req.status >= 200 && req.status < 300 && req.response) resolve(req.response);
      else reject(Error(req.response?.error || 'Launchpad could not read this file.'));
    };
    req.onerror = () => reject(Error('The connection to Launchpad closed. Check that the app is running and try again.'));
    req.onabort = () => reject(Error('Cancelled'));
    req.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    req.send(file);
  });
}

function offlineList(items, locate) {
  const list = h('div', { style: { maxHeight: '32vh', overflowY: 'auto', flexShrink: 0 } });
  for (const item of items) {
    const label = item.label || item.name;
    list.append(h('div.row', { style: { padding: '7px 0', borderBottom: '1px solid var(--line)' } },
      h('div.grow', wrap, h('b', label), h('div.muted', item.name, item.size != null && ' · ' + size(item.size))),
      locate && btn('Locate…', () => locate(item), { kind: 'small', title: 'Locate ' + label })));
  }
  return list;
}
const normalized = text => text.normalize('NFC').toLowerCase();
const ext = text => normalized(text).match(/\.[^./\\]+$/)?.[0] || '';
// Never guess between same-named files. A row's Locate button is an explicit selection.
function matchFiles(missing, files, item) {
  if (item) {
    if (ext(files[0].name) !== ext(item.name)) throw Error('Choose a ' + ext(item.name) + ' file to replace ' + (item.label || item.name) + '.');
    return [[item, files[0]]];
  }
  const byName = new Map();
  for (const file of files) {
    const key = normalized(file.name);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(file);
  }
  const matches = [];
  for (const entry of missing) {
    let choices = byName.get(normalized(entry.label || entry.name.split('/').pop())) || [];
    if (choices.length > 1 && entry.size != null) choices = choices.filter(file => file.size === entry.size);
    if (choices.length === 1) matches.push([entry, choices[0]]);
  }
  // A single selected file cannot disambiguate multiple missing originals with the same label.
  const used = new Map();
  for (const [, file] of matches) used.set(file, (used.get(file) || 0) + 1);
  return matches.filter(([, file]) => used.get(file) === 1);
}

/** Shared by File, the offline badge and newly opened project archives. */
export async function linkMedia(id, { missing, workspace, onLinked } = {}) {
  const controller = new AbortController();
  const panel = dialog({ title: 'Link Media', wide: true, onClose: () => {
    controller.abort();
    if (changed) onLinked?.();
  } }, h('p', { role: 'status' }, 'Checking media…'));
  let changed = false;
  if (!missing) {
    let result;
    try { result = await api.get(endpoint(id) + '/offline'); }
    catch (err) { return problem(panel, err.message); }
    if (!panel.el.isConnected) return;
    if (result.workspace) {
      if (!workspace) return problem(panel, 'Open the Video step and choose File → Link Media to locate files in this workspace.');
      panel.close();
      return workspace();
    }
    missing = result.missing;
  }
  function draw(message = '') {
    if (!missing.length) {
      panel.close();
      return toast('All media online');
    }
    const first = btn('Locate…', () => choose(), { kind: 'primary', ic: 'folder' });
    mount(panel.body,
      h('p', h('b', missing.length + (missing.length === 1 ? ' file offline. ' : ' files offline. ')),
        'Select files or a folder to match original filenames. For a renamed file, use Locate beside its name.'),
      h('p.muted', 'Launchpad copies matches into this project on your computer. You can leave files offline and link them later.'),
      message && h('p.warn-text', { ...wrap, role: 'alert' }, message),
      offlineList(missing, item => choose(item)),
      actions(btn('Leave Offline', panel.close, { kind: 'ghost' }),
        'webkitdirectory' in document.createElement('input') && btn('Locate Folder…', () => choose(null, true)), first));
    first.focus();
  }
  function choose(item, folder = false) {
    const picker = h('input', { type: 'file', multiple: !item, accept: item ? ext(item.name) : null });
    if (folder) picker.webkitdirectory = true;
    picker.onchange = async () => {
      if (!picker.files.length || controller.signal.aborted) return;
      let matches;
      try { matches = matchFiles(missing, picker.files, item); }
      catch (err) { return draw(err.message); }
      if (!matches.length) return draw('No unique filename matches. Use Locate beside a file to choose its replacement.');
      const bar = progress(), cancel = btn('Cancel', panel.close);
      mount(panel.body, bar.status, bar.meter, h('p.muted', 'Files already linked will stay in the project.'), actions(cancel));
      cancel.focus();
      const failures = [];
      for (const [index, [entry, file]] of matches.entries()) {
        if (controller.signal.aborted) return;
        if (!missing.some(m => m.name === entry.name)) continue;
        try {
          const query = new URLSearchParams({ name: entry.name, filename: file.name });
          const result = await sendFile(endpoint(id) + '/link?' + query, file, controller.signal, bar,
            'Linking ' + (index + 1) + ' of ' + matches.length + ' · ' + file.name);
          changed = true;
          missing = result.missing;
        } catch (err) { failures.push(file.name + ' — ' + err.message); }
      }
      if (!controller.signal.aborted) draw(failures[0] || '');
    };
    picker.click();
  }
  draw();
}

export function projectTransfers(activeEditor, refreshMedia) {
  const current = () => S.project?.id || activeEditor()?.doc.id;
  const link = (id = current(), missing) => linkMedia(id, {
    missing, workspace: activeEditor()?.files.linkMedia,
    onLinked: () => { if (current() === id) refreshMedia(); },
  });
  async function ready(panel) {
    const id = current();
    if (S.project) await flushSave();
    if (!panel.el.isConnected || current() !== id) { panel.close(); return false; }
    const editor = activeEditor();
    if (scriptNeedsSave()) problem(panel, 'Finish saving the open script and keep any text set aside before continuing.');
    else if (editor?.files.pending) problem(panel, 'Wait for the current edit to finish, then choose File → Save before continuing.');
    else if (editor?.doc.dirty || (S.project && saveState.text === 'Not saved')) problem(panel, 'Choose File → Save before continuing. The project has unsaved changes.');
    else return true;
    return false;
  }
  async function exportProject() {
    const id = current();
    const panel = dialog({ title: 'Export Project with Media' }, h('p', { role: 'status' }, 'Checking saved project and media…'));
    if (!await ready(panel)) return;
    let info;
    try { info = await api.get(endpoint(id)); }
    catch (err) { return problem(panel, err.message); }
    if (!panel.el.isConnected || current() !== id) return panel.close();
    const offline = info.missing?.length > 0;
    const download = h('a.btn.' + (offline ? 'secondary' : 'primary'), {
      href: endpoint(id) + '/zip' + (offline ? '?offline=1' : ''), download: info.filename,
      onclick: () => {
        setTimeout(panel.close, 0);
        toast('Keep Launchpad open until the ZIP download finishes.', 'info');
      },
    }, icon('download'), offline ? 'Export with Offline Media' : 'Download ZIP');
    const cancel = btn('Cancel', panel.close, { kind: 'ghost' });
    mount(panel.body,
      h('div', wrap, h('b', info.name), h('p.muted', info.files + (info.files === 1 ? ' file' : ' files') + ' · About ' + size(info.bytes))),
      h('p', 'Your browser saves the ZIP locally. Anyone you give it to can see the project and source files, including footage outside the edit.'),
      info.warning && h('p.warn-text', wrap, info.warning),
      offline && h('p.warn-text', 'These files are offline. If you continue, the ZIP will contain references to them. You can link them later.'),
      offline && offlineList(info.missing),
      actions(cancel, download, offline && btn('Link Media…', () => { panel.close(); link(id); }, { kind: 'primary' })));
    cancel.focus({ preventScroll: true });
  }
  function open() {
    const picker = h('input', { type: 'file', accept: '.zip,application/zip' });
    picker.onchange = async () => {
      const file = picker.files[0];
      if (!file) return;
      const controller = new AbortController(), bar = progress();
      const panel = dialog({ title: 'Open Project ZIP', onClose: () => controller.abort() },
        bar.status, bar.meter, h('p.muted', 'Opening a new local copy. Your existing projects will stay unchanged.'),
        actions(btn('Cancel', () => panel.close())));
      if (!await ready(panel)) return;
      try {
        const data = await sendFile('/api/transfer/open', file, controller.signal, bar, 'Opening ' + file.name + ' · ' + size(file.size));
        if (!/^p_[\w-]+$/.test(data.id)) throw Error('Launchpad could not open this project ZIP.');
        panel.close();
        location.hash = '#/p/' + data.id + '/video';
        refreshApp().catch(() => toast('Reopen Launchpad to refresh the project list.', 'bad'));
        if (data.missing?.length) link(data.id, data.missing);
        else toast('Opened a new project copy');
      } catch (err) { if (panel.el.isConnected) problem(panel, err.message); }
    };
    picker.click();
  }
  return { open, exportProject, link: () => link() };
}
