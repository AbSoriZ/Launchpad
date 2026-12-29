// App shell: top bar, step navigation, routing and the dialogs (new video, import, channel, settings, AI).
import { dismissPopover, shortcut, mac, saveAsDialog, formatPicker, h, mount, icon, btn, toast, dialog, popover, field, segmented, copyText, timeAgo, confirmDialog, promptDialog, filePick } from './ui.js';
import { videoFormat, thumbRatio } from '/shared/format.mjs';
import { S, api, attempt, act, subscribe, refreshApp, openProject, closeProject, patch, saveState, connectLive, channelOf, flushSave, reloadLocalVideos, setTheme } from './state.js';
import { STEPS, renderStep, softUpdate, toggleFocus } from './steps.js';
import { restartApp, reloadPage, aboutDialog, quitApp } from './appmenu.js';
import { menuBar, item, nativeMenus, serveNativeMenus } from './menubar.js';
import { projectTransfers } from './transfer.js';
import { scriptUndo } from './script.js';
import { editorPage } from './editor.js';
import { addDrawerPart, drawerButton, refreshDrawer } from './drawer.js';

const $top = document.getElementById('top'), $main = document.getElementById('main');

// The app's drawer (drawer.js, the ☰ in the video editor): a video's steps when a video is open, else the list of videos
const $steps = h('div.drawer-steps'), $videos = h('div.drawer-steps');
addDrawerPart({ id: 'steps', label: 'Steps', el: $steps, when: () => !!S.project, order: 20 });
addDrawerPart({ id: 'videos', label: 'Videos', el: $videos, when: () => !S.project, order: 30, shown: drawVideos });
function drawVideos() {
  const home = !S.editor && !S.project;
  mount($videos, h('div.steps',
    h('a.step' + (home ? '.on' : ''), { href: '#/' }, icon('list', 18), h('span.step-text', h('b', 'All Projects'))),
    h('a.step' + (S.editor ? '.on' : ''), { href: '#/editor' }, icon('edit', 18), h('span.step-text', h('b', 'Editor'))),
    S.app.projects.map((x) => h('a.step', { href: `#/p/${x.id}/video` }, thumbImg(x, 'menu-thumb'), h('span.step-text', h('b.ellipsis', x.name), h('small.ellipsis', x.title || 'No title yet'))))));
}

// ---------- routing ----------
function parseHash() { const m = /^#\/p\/([\w-]+)(?:\/(\w+))?/.exec(location.hash); return m ? { id: m[1], step: STEPS.some((s) => s.id === m[2]) ? m[2] : null } : null; }
export function go(step, id = S.project?.id) { location.hash = id ? `#/p/${id}/${step || S.step}` : '#/'; }
async function onRoute() {
  // the app-level Editor: any workspace video, or an edit with no video (no project open)
  const ed = /^#\/editor(?:\/([\w-]+))?/.exec(location.hash);
  S.editor = ed ? { id: ed[1] || '' } : null;
  if (ed) { if (S.project) { await flushSave(); closeProject(); } else renderAll(); return; }
  const r = parseHash();
  if (!r) { if (S.project) { await flushSave(); closeProject(); } else renderAll(); return; }
  if (r.step) S.step = r.step;
  if (S.project?.id !== r.id) { const ok = await attempt(() => openProject(r.id)); if (ok === undefined && !S.project) location.hash = '#/'; }
  else renderAll();
}

// ---------- top bar ----------
// The built-in AI (lib/runner.mjs): the program Launchpad starts itself, signed in with a local account. A limit that is used up
// or a sign-in that is gone shows on the AI chip and once as a toast.
const builtin = () => S.app?.mcp?.ai?.builtin || {};
const builtinName = (b = builtin()) => `${b.label}${b.model && b.model !== 'Auto' ? ` (${b.model.replace(/^opencode-go\//, '')})` : ''}`;
let warned = '';
function warnBuiltin() {
  const b = builtin(), key = b.problem ? `${b.use}:${b.problem.kind}:${b.problem.until || ''}` : '';
  // a limit, or a sign-in that stopped working during a run (not "never signed in", which the chip and Settings show)
  if (key && key !== warned && (b.problem.kind === 'limit' || b.problem.fromRun)) toast(builtinProblem(b), 'bad', 6000);
  warned = key;
}
export function builtinProblem(b = builtin()) {
  const p = b.problem; if (!p) return '';
  if (p.kind === 'limit') return `${b.label}: the limit of ${b.plan} is used up${p.until ? `, until about ${new Date(p.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}. Requests wait; you can switch in Settings.`;
  if (p.kind === 'signin') return `${b.label} needs signing in (Settings → Built-in AI). ${p.message}`;
  return p.message;
}
function projectNavigation() {
  const current = STEPS.find(step => step.id === S.step) || STEPS[0];
  return h('nav.project-nav', { 'aria-label': 'Project steps' },
    h('div.step-tabs', STEPS.map(step => h('a.project-tab', {
      href: '#/p/' + S.project.id + '/' + step.id, title: step.hint,
      'aria-current': S.step === step.id ? 'step' : null,
    }, step.label))),
    h('button.step-picker', {
      type: 'button', title: 'Switch project step · ' + current.label,
      'aria-label': 'Project step: ' + current.label, 'aria-expanded': 'false',
      onclick: e => {
        const anchor = e.currentTarget;
        if (anchor.getAttribute('aria-expanded') === 'true') { anchor.dismiss(); return; }
        anchor.dismiss = popover(anchor, close => h('div.menu.project-choices',
          h('span.menu-label', 'Project steps'),
          STEPS.map((step, i) => h('button.menu-item' + (step.id === S.step ? '.on' : ''), {
            type: 'button', 'aria-current': step.id === S.step ? 'step' : null,
            onclick: () => { close(); go(step.id); },
          }, h('span.menu-text', h('b', step.label), h('small', step.hint)),
          step.id === S.step && icon('check', 15)))),
          { onClose: () => anchor.setAttribute('aria-expanded', 'false') });
        anchor.setAttribute('aria-expanded', 'true');
      },
    }, h('span.step-label', 'View'), h('span.ellipsis', current.label), icon('chevron', 13)));
}
function renderTop() {
  const p = S.project, ch = channelOf();
  const agents = S.app.mcp.agents || [];
  const b = builtin(), bOn = b.use && b.use !== 'off';
  const ai = S.app.mcp.ai || {}, quick = b.use === 'chatgpt' ? null : (ai.samplers || [])[0]?.name || (ai.responders || [])[0]?.client || null;   // answers in seconds through MCP
  warnBuiltin();
  const who = [...new Set(agents.map((a) => a.name))].join(', ');
  const open = S.app.projects.reduce((n, x) => n + x.openRequests, 0) + (S.app.mcp.editRequestsOutside || 0);   // notes waiting for the AI count too (their video's project, else here)
  // Keep the command bar and its focus intact across background app refreshes.
  if (!nativeMenus && !commands.isConnected) $top.prepend(commands);
  homeButton.hidden = !p && !S.editor;   // already on Home
  const previous = $top.querySelector('.top-context');
  const context = h('div.top-context',
    nativeMenus && !homeButton.hidden && homeButton,
    p && projectNavigation(),
    p && h('button.chip-btn.current-project', { type: 'button', onclick: e => projectMenu(e.currentTarget), title: 'Switch project · ' + p.name }, h('span.ellipsis', p.name), icon('chevron', 14)),
    p && h('button.chip-btn.channel', { type: 'button', onclick: (e) => channelMenu(e.currentTarget), title: (ch?.name || 'Choose profile') + ' · Switch, edit or add a channel' },
      ch?.avatarUrl ? h('img.avatar', { src: ch.avatarUrl, alt: '' }) : h('span.avatar.blank', (ch?.name || '?')[0]), h('span.ellipsis', ch?.name || 'Choose profile'), icon('chevron', 14)),
    !p && h('nav.workspaces',{'aria-label':'Workspace navigation'},
      h('a.btn.small.all-edits'+(S.editor?'.active':''),{href:'#/editor',title:'Editor: open another timeline or start an empty edit'},
        icon('edit',15), 'Editor')),
    !p && h('span.spacer'),
    p && h('span.save-state', { id: 'save-state' }, saveState.text),
    h('button.chip-btn.ai' + (quick || (bOn && b.ready) || agents.length ? '.live' : '.off'), { type: 'button', 'aria-label': 'AI settings and connection status', onclick: () => settingsDialog('AI'),
      title: [quick ? `${quick} answers "Ask AI" right now (MCP).` : bOn && b.ready ? `Built-in AI: ${builtinName(b)}, with ${b.plan}, answers "Ask AI" and timeline notes in the app.` : bOn && b.problem ? builtinProblem(b) : 'Nothing answers "Ask AI" inside the app right now.',
        agents.length ? `Also connected through MCP: ${who} (answers only when you tell it to).` : '', 'Click for details.'].filter(Boolean).join(' ') },
      icon(quick || (bOn && b.ready) || agents.length ? 'spark' : bOn && b.problem ? 'warn' : 'plug', 15),
      quick ? h('span.ellipsis', `AI: ${quick}`) : bOn && b.ready ? h('span.ellipsis', `AI: ${builtinName(b)}`) : bOn && b.problem ? h('span.ellipsis', b.problem.kind === 'limit' ? `${b.label}: limit reached` : `${b.label}: sign in`) : agents.length ? h('span.ellipsis', `AI: ${who}`) : 'No AI connected', open > 0 && h('span.badge', { title: `${open} request${open === 1 ? '' : 's'} waiting for an AI agent, across all your videos` }, open)),
    h('button.icon-btn.app-settings', { type: 'button', title: 'Settings', onclick: () => settingsDialog('Workspace') }, icon('gear', 18)),
    (S.editor?.id || (p && S.step === 'video')) && drawerButton());
  if (previous) previous.replaceWith(context);
  else $top.append(context);
}

// ---------- project actions (shared by the top-bar menu and the home cards) ----------
const thumbImg = (x, cls) => (x.thumb ? h('img.' + cls, { src: x.thumb, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(h('span.' + cls)) }) : h('span.' + cls));
async function renameProject(x) {
  const name = await promptDialog('Rename video', 'Working name', x.name);
  if (!name || name === x.name) return;
  if (S.project?.id === x.id) patch({ name }); else await attempt(() => api.put('/api/projects/' + x.id, { name }));
  await flushSave(); await refreshApp(); if (S.project?.id === x.id) renderAll(); toast('Renamed');
}
async function saveProjectAs(x){
  if(S.project?.id===x.id) await flushSave();
  const doc=await attempt(()=>api.get('/api/editor/'+x.id));
  if(!doc) return;
  const options=await saveAsDialog(doc,x.name);
  if(!options) return;
  const copy=await attempt(()=>api.post('/api/editor/'+x.id+'/save',options));
  if(copy?.projectId){ await refreshApp(); go('video',copy.projectId); }
}
async function duplicateProject(x) {
  if (S.project?.id === x.id) await flushSave();
  const copy = await attempt(() => api.post(`/api/projects/${x.id}/duplicate`), 'Copy made');
  if (copy) { await refreshApp(); go('video', copy.id); }
}
async function deleteProject(x) {
  if (!(await confirmDialog(`This only removes "${x.name}" from Launchpad's records. Video files and folders on your drives are not touched. You can bring it back from Recently Deleted.`, { title: 'Delete this project?', ok: 'Delete', danger: true }))) return;
  if (S.project?.id === x.id) { await flushSave(); location.hash = '#/'; }
  await attempt(() => api.del('/api/projects/' + x.id), 'Moved to Recently Deleted');
  await refreshApp();
}
/** Deleted projects wait here: Restore puts one back as it was, Empty erases Launchpad's records of them for good. */
async function trashDialog() {
  const body = h('div', h('p.muted', 'Looking…'));
  const d = dialog({ title: 'Recently Deleted', wide: true }, body);
  const draw = async () => {
    const r = await attempt(() => api.get('/api/trash'));
    if (!r) return;
    const list = r.projects;
    const restore = async (x) => {
      const p = await attempt(() => api.post('/api/trash/restore', { key: x.key }), 'Restored');
      if (p) { await refreshApp(); draw(); }
    };
    const empty = async () => {
      const n = list.length === 1 ? '1 project' : list.length + ' projects';
      if (!(await confirmDialog(`Launchpad's records of ${n} are erased for good: titles, scripts, thumbnails and notes kept in Launchpad. This cannot be undone. Video files and folders on your drives are not touched.`, { title: 'Empty Recently Deleted?', ok: 'Empty', danger: true }))) return;
      if (await attempt(() => api.post('/api/trash/empty'), 'Recently Deleted emptied')) draw();
    };
    mount(body,
      h('p.muted', { style: { marginBottom: '12px' } }, 'Deleted projects stay here until you empty the list. Deleting only removes a project from Launchpad\'s records; video files and folders on your drives are never touched.'),
      list.length ? h('div.import-list', list.map((x) => h('div.import-row',
        h('span.grow', h('b', x.name), h('br'), h('small.muted', (x.title && x.title !== x.name ? x.title + ' · ' : '') + 'deleted ' + timeAgo(x.deletedAt))),
        btn('Restore', () => restore(x), { kind: 'small' })))) : h('p', 'Recently Deleted is empty.'),
      h('div.dialog-actions', h('span.spacer'), list.length > 0 && btn('Empty…', empty, { kind: 'danger' }), btn('Close', () => d.close(), { kind: 'ghost' })));
  };
  draw();
}
const manageItems = (x, close) => [
  h('button.menu-item',{type:'button',onclick:()=>{close();saveProjectAs(x);}},icon('copy'),'Save As…'),
  h('button.menu-item', { type: 'button', onclick: () => { close(); renameProject(x); } }, icon('edit'), 'Rename'),
  h('button.menu-item', { type: 'button', onclick: () => { close(); duplicateProject(x); } }, icon('copy'), 'Duplicate'),
  h('button.menu-item.danger', { type: 'button', onclick: () => { close(); deleteProject(x); } }, icon('trash'), 'Delete'),
];

function activeEditor() {
  const editor = $main.querySelector('.ed-host')?.__editor;
  return editor?.doc ? editor : null;
}
const activeFiles = () => activeEditor()?.files;
async function saveCurrent(as = false) {
  const files = activeFiles();
  if (files) return files.save(as);
  const project = S.project;
  if (!project) return;
  if (as) return saveProjectAs(project);
  await flushSave();
  if (saveState.text === 'Not saved' || project !== S.project) return;
  const saved = await attempt(() => api.post('/api/editor/' + project.id + '/save', {}));
  if (saved) toast('Saved ' + project.name);
}
const settings = () => settingsDialog('Workspace');
const allEdits = () => { location.hash = '#/editor'; };
const transfer = projectTransfers(activeEditor, () => {
  // A linked source can replace a missing file without changing the timeline revision.
  if (activeEditor()) mount($main);
  renderAll();
});
const menus = {
  Launchpad: () => [
    item('About Launchpad', aboutDialog),
    null, item('Settings…', settings), item('Restart Launchpad', () => restartApp()),
    null, item('Quit Launchpad…', quitApp),
  ],
  File: anchor => {
    const files = activeFiles(), open = !!(files || S.project);
    return [
      item('New Project…', newProjectDialog),
      item('Open Project…', () => projectMenu(anchor)),
      item('Open Project ZIP…', transfer.open),
      item('Open Timeline…', allEdits),
      item('Import Workspace Project…', importDialog),
      item('Recently Deleted…', trashDialog),
      null,
      item('Save', open && (() => saveCurrent()), shortcut('Ctrl+S')),
      item('Save As…', open && (() => saveCurrent(true)), shortcut('Ctrl+Shift+S')),
      null,
      item('Import Video…', files?.importVideo),
      item('Link Media…', open && transfer.link),
      item('Export Project with Media…', open && transfer.exportProject),
      item('Export Video…', files?.exportVideo),
      null,
      item(S.editor ? 'Close Timeline' : 'Close Project', open && (() => { location.hash = S.editor ? '#/editor' : '#/'; })),
    ];
  },
  Edit: anchor => {
    const ed = activeEditor(), p = S.project;
    const actions = ed?.commands();
    return [
      ...(ed ? [
        item('Undo', actions.undo, shortcut('Ctrl+Z')),
        item('Redo', actions.redo, shortcut(mac ? 'Ctrl+Shift+Z' : 'Ctrl+Y')),
        null,
        item('Cut', actions.cut, shortcut('Ctrl+X')),
        item('Copy', actions.copy, shortcut('Ctrl+C')),
        item('Paste at Playhead', actions.paste, shortcut('Ctrl+V')),
        item('Select All Clips', actions.selectAll, shortcut('Ctrl+A')),
        item('Split at Playhead', actions.split, shortcut('Ctrl+K')),
        item('Split All Tracks', actions.splitAll, shortcut('Ctrl+Shift+K')),
        item('Add Note', actions.note, 'M'),
        null,
      ] : p && S.step === 'script' ? [item('Undo My Script Edit', scriptUndo(), shortcut('Ctrl+Z')), null] : []),
      ...(p ? [
        item('Rename Project…', () => renameProject(p)),
        item('Duplicate Project', () => duplicateProject(p)),
        item('Profile…', () => channelMenu(anchor)),
        null,
      ] : []),
      item('Settings…', settings),
    ];
  },
  View: () => {
    const actions = activeEditor()?.commands();
    return [
      item('All Projects', () => { location.hash = '#/'; }),
      item('All Timelines', allEdits),
      S.project && S.step === 'preview' && item('Full Window Preview', () => toggleFocus(true), 'F'),
      ...(actions ? [
        null, item(actions.edit ? 'Switch to Simple Mode' : 'Switch to Edit Mode', actions.switchMode),
        item('Fit Timeline', actions.fit, '\\'),
        item('Zoom In', actions.zoomIn, '+'), item('Zoom Out', actions.zoomOut, '−'),
      ] : []),
      null, item(S.prefs.theme === 'dark' ? 'Use Light Theme' : 'Use Dark Theme', () => {
        setTheme(S.prefs.theme === 'dark' ? 'light' : 'dark'); renderAll();
      }),
      item('Reload Page', reloadPage),
    ];
  },
  Help: () => [
    item('Getting Started', gettingStarted),
    item('Keyboard Shortcuts', activeEditor()?.commands().shortcuts || shellShortcuts),
    null, item('About Launchpad', aboutDialog),
  ],
};
const commands = menuBar(menus);
// Home stands to the left of File. In the Mac app, whose menus are at the top of the screen, it comes first in the window's bar (renderTop).
const homeButton = h('a.icon-btn.home-btn', { href: '#/', role: nativeMenus ? null : 'menuitem', title: 'Home: all projects', 'aria-label': 'Home: all projects' }, icon('home', 18));
if (!nativeMenus) commands.querySelector('.file-btn').before(homeButton);
if (nativeMenus) serveNativeMenus(menus, () => $top.querySelector('.current-project') || $top.querySelector('.top-context > *') || $top);

function gettingStarted() {
  dialog({ title: 'Getting Started' },
    h('h3', 'Start a project'),
    h('p', 'Choose File → New Project to open an empty timeline, or Import Workspace Project to use an existing video folder.'),
    h('h3', 'Switch views'),
    h('p', 'Use the tabs across the top in any order. In smaller windows, open the current view to switch. Choose Video to import clips, then Edit mode to trim them and add notes. The drawer on the right holds footage.'),
    h('h3', 'Save and export'),
    h('p', 'File → Save writes your timeline. Save As creates a separate copy. In Video, choose File → Export Video to make an MP4.'),
    h('p', 'To move an edit to another computer, choose File → Export Project with Media. Use Open Project ZIP on the other computer, then Link Media for any missing files.'),
    h('p.muted', 'Use Publish to review and copy your project metadata. Uploading is a separate step outside Launchpad.'));
}
function shellShortcuts() {
  dialog({ title: 'Keyboard Shortcuts' },
    h('p', 'Save project  ·  ' + shortcut('Ctrl+S')),
    h('p', 'Save a copy  ·  ' + shortcut('Ctrl+Shift+S')),
    !nativeMenus && [h('p', 'Focus the menu bar  ·  F10'), h('p', 'Move between menus  ·  ← →')],
    h('p', 'Choose a command  ·  ↑ ↓ and Enter'),
    h('p', 'Close a menu  ·  Esc'),
    h('p.muted', 'Open a timeline for editing shortcuts. In Edit mode, press ? to see them.'));
}


document.addEventListener('keydown', e => {
  if (e.defaultPrevented || document.querySelector('.backdrop')) return;
  if (!nativeMenus && e.key === 'F10' && !e.shiftKey && !document.querySelector('.popover') && !document.body.classList.contains('focus')) {
    e.preventDefault(); commands.querySelector('.brand').focus(); return;
  }
  if (!S.project || activeFiles()) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    dismissPopover();
    saveCurrent(e.shiftKey);
  }
}, true);
function projectMenu(anchor) {
  const current = S.app.projects.find((x) => x.id === S.project?.id);
  popover(anchor, (close) => h('div.menu',
    h('button.menu-item', { type: 'button', onclick: () => { close(); location.hash = '#/'; } }, icon('list'), 'All Projects'), h('hr'),
    S.app.projects.map((x) => h('button.menu-item' + (x.id === S.project?.id ? '.on' : ''), { type: 'button', onclick: () => { close(); go(S.step, x.id); } },
      thumbImg(x, 'menu-thumb'), h('span.menu-text', h('b', x.name), h('small', x.title || 'No title yet')), x.openRequests > 0 && h('span.badge', { title: 'Requests waiting for your AI' }, x.openRequests))),
    h('hr'),
    current && [h('span.menu-label', 'This video'), manageItems(current, close), h('hr')],
    h('button.menu-item', { type: 'button', onclick: () => { close(); newProjectDialog(); } }, icon('plus'), 'New Project'),
    h('button.menu-item', { type: 'button', onclick: () => { close(); importDialog(); } }, icon('folder'), 'Import from Folder…')));
}
export function channelMenu(anchor) {
  popover(anchor, (close) => h('div.menu',
    S.app.channels.map((c) => h('button.menu-item' + (c.id === S.project.channelId ? '.on' : ''), { type: 'button', onclick: () => { close(); patch({ channelId: c.id }); renderAll(); reloadLocalVideos(); } },
      c.avatarUrl ? h('img.avatar', { src: c.avatarUrl, alt: '' }) : h('span.avatar.blank', c.name[0]), h('span.menu-text', h('b', c.name), h('small', c.handle || 'No handle set')))),
    S.app.channels.length > 0 && h('hr'),
    h('button.menu-item', { type: 'button', onclick: () => { close(); channelDialog(null); } }, icon('plus'), h('span.menu-text', h('b', 'Add a new profile'), h('small', 'Type its name and upload its logo'))),
    channelOf() && h('button.menu-item', { type: 'button', onclick: () => { close(); channelDialog(channelOf()); } }, icon('gear'), h('span.menu-text', h('b', 'Edit this profile'), h('small', 'Logo, name, handle')))));
}

// ---------- step navigation (in the drawer) ----------
export function renderNav() {
  if (!S.project) { mount($steps); if ($videos.isConnected) drawVideos(); refreshDrawer(); return; }
  const newFor = (kinds) => S.project.suggestions.filter((s) => s.status === 'new' && !s.seen && kinds.includes(s.kind)).length;
  refreshDrawer();
  mount($steps,
    h('ol.steps', STEPS.map(s => h('li', h('a.step' + (s.id === S.step ? '.on' : ''), { href: `#/p/${S.project.id}/${s.id}`, 'aria-current': s.id === S.step ? 'step' : null },
      h('span.step-text', h('b', s.label), h('small', s.hint)),
      newFor(s.kinds) > 0 && h('span.badge', { title: 'New AI suggestions' }, newFor(s.kinds)))))),
    );
}

// ---------- main ----------
function renderMain() {
  if (!S.project && S.editor) { if ($main.firstElementChild?.dataset?.editorFor !== S.editor.id) mount($main, editorPage(S.editor.id)); return; }
  if (!S.project) return mount($main, home());
  // The Video step keeps its own page too (the player and the timeline).
  if (S.step === 'video' && $main.firstElementChild?.dataset?.videoFor === S.project.id) return;
  // The Script step keeps its own page (an open edit, the reading place): never rebuild it from outside.
  if (S.step === 'script' && $main.firstElementChild?.dataset?.scriptFor === S.project.id) return;
  const active = document.activeElement, key = active?.dataset?.key;
  const sel = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = $main.scrollTop;
  mount($main, renderStep(S.step));
  $main.scrollTop = scroll;
  if (key) { const el = $main.querySelector(`[data-key="${CSS.escape(key)}"]`); if (el) { el.focus({ preventScroll: true }); if (sel) try { el.setSelectionRange(...sel); } catch { /* not a text field */ } } }
}
let lastStep = null;
function renderAll() {
  document.body.classList.toggle('no-project', !S.project);
  renderTop(); renderNav(); renderMain();
  const where = S.project ? S.step + S.project.id : 'home';
  if (lastStep !== where) { $main.scrollTop = 0; lastStep = where; }
  document.title = S.project ? `${S.project.name} · Launchpad` : 'Launchpad';
}
let agentsShown = '';
subscribe((what, detail) => {
  if (what === 'project') renderAll();
  else if (what === 'app') {
    renderTop(); redrawBuiltin(); if (!S.project) renderMain(); else renderNav();
    // An AI agent connected or went away: the "Ask AI" parts of the open page say who can answer, so redraw them
    // (not while something is being typed).
    const now = (S.app.mcp.agents || []).map((a) => a.id).join(',');
    if (now !== agentsShown) { agentsShown = now; if (S.project && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) renderMain(); }
  }
  else if (what === 'edit') { renderNav(); softUpdate(detail); const el = document.getElementById('save-state'); if (el) el.textContent = saveState.text; if (detail.includes('name')) renderTop(); }
  else if (what === 'saved') { const el = document.getElementById('save-state'); if (el) el.textContent = saveState.text; }
});

// ---------- home (no project open) ----------
function home() {
  const projects = S.app.projects;
  return h('div.home',
    h('header.home-head', h('h1', 'Projects'),
      h('p.muted', projects.length + (projects.length === 1 ? ' project' : ' projects'), ' · ',
        h('button.link', {type:'button', title:S.app.paths.data, onclick:settings}, 'Library location'), ' · ',
        h('button.link', {type:'button', onclick:allEdits}, 'All timelines'), ' · ',
        h('button.link', {type:'button', onclick:trashDialog}, 'Recently deleted'))),
    h('div.home-actions', btn('New Project', newProjectDialog, { kind: 'primary', ic: 'plus' }),
      btn('Open Project ZIP…', transfer.open, { ic: 'folder' }), btn('Import from Folder…', importDialog)),
    projects.length > 0 && h('div.project-grid', projects.map((x) => h('a.project-card', { href: `#/p/${x.id}/video` },
      x.thumb ? h('img', { style:{aspectRatio:thumbRatio(x.thumbSize,x.videoFormat)}, src: x.thumb, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(h('div.no-thumb', icon('image', 28))) }) : h('div.no-thumb', icon('image', 28)),
      h('div.project-card-text', h('b', x.name), h('small.muted',videoFormat(x.videoFormat).ratio), x.title ? (x.title !== x.name && h('small', x.title)) : h('small', 'No title yet'), h('small.muted', `edited ${timeAgo(x.updatedAt)}`)),
      (x.openRequests > 0 || x.newSuggestions > 0) && h('span.badge', { title: `${x.newSuggestions} new AI suggestion${x.newSuggestions === 1 ? '' : 's'}, ${x.openRequests} request${x.openRequests === 1 ? '' : 's'} waiting` }, x.openRequests + x.newSuggestions),
      h('button.icon-btn.card-del', { type: 'button', title: 'Rename, duplicate or delete', 'aria-label': 'Actions for ' + x.name, onclick: (e) => { e.preventDefault(); e.stopPropagation(); popover(e.currentTarget, (close) => h('div.menu', manageItems(x, close))); } }, icon('dots', 17))))));
}

// ---------- dialogs ----------
function newProjectDialog() {
  const format=formatPicker();
  const name = h('input', { type: 'text', placeholder: 'Untitled project', maxLength: 120 });
  const channel = h('select', h('option', { value: '' }, 'None'), S.app.channels.map(c => h('option', { value: c.id }, c.name)));
  const submit = h('button.btn.primary', { type: 'submit' }, 'Create empty timeline');
  const create = async () => {
    if (submit.disabled) return;
    submit.disabled = true;
    const p = await attempt(() => api.post('/api/projects', { ...format.value(), name: name.value.trim() || 'Untitled project', channelId: channel.value || null }));
    if (!p) { submit.disabled = false; return; }
    d.close(); await refreshApp(); go('video', p.id);
  };
  const d = dialog({ title: 'New Project' },
    h('form.form', { onsubmit: (e) => { e.preventDefault(); create(); } }, field('Project name', name),
      S.app.channels.length > 0 && field('Profile', channel), format.el,
      h('div.dialog-actions', submit)));
}

// The system's folder window: the Mac program opens it itself (at once); elsewhere the app's server does.
function pickFolder(ask) {
  const own = window.webkit?.messageHandlers?.lpChooseFolder;
  return own ? own.postMessage(ask) : api.post('/api/choose-folder', ask);
}

async function importDialog() {
  const body = h('div', h('p.muted', 'Looking for projects…'));
  const d = dialog({ title: 'Import from Folder', wide: true }, body);
  const importVideo = async (dir) => {
    const r = await attempt(() => api.post('/api/workspace/import', { videoDir: dir }));
    if (r) { d.close(); await refreshApp(); go('video', r.project.id); toast(r.created ? 'Imported' : 'Opened'); }
    return r;
  };
  // Pick any folder: one video, a profile, or a folder that holds them (a drive, say). Launchpad may only read
  // inside trusted workspace folders, so the folder that is needed is added to them after one confirmation.
  const choose = S.app.folderPicker && btn('Choose Folder…', async () => {
    const picked = await attempt(() => pickFolder({ from: S.app.settings.workspaceRoots[0] || '', title: 'Choose a video project folder, or a folder that holds projects' }));
    if (!picked?.folder) return;
    const found = await attempt(() => api.post('/api/workspace/locate', { folder: picked.folder }));
    if (!found) return;
    if (!found.roots.length) return toast('No video projects found in ' + picked.folder);
    const have = S.app.settings.workspaceRoots, added = found.roots.filter(r => !have.includes(r));
    if (added.length) {
      if (!await confirmDialog('Only trust folders and tools you control. Launchpad can read and change files in these projects and run their scripts on your computer. ' + added.join(', '), { title: 'Trust this folder?', ok: 'Trust and open' })) return;
      const saved = await attempt(() => api.post('/api/settings', { workspaceRoots: [...have, ...added], trustWorkspaces: true }));
      if (!saved) return;
      S.app = saved;
    }
    if (found.videoDir && await importVideo(found.videoDir)) return;
    draw();
  }, { ic: 'folder', kind: 'primary', title: 'Pick a folder on this computer' });
  const draw = async () => {
    const scan = await attempt(() => api.get('/api/workspace'));
    if (!scan) return;
    if (!scan.channels.length) return mount(body, h('p', 'No project folders found yet.'),
      h('p.muted', choose ? 'Choose a video project folder, or any folder that holds your projects.' : 'Add project folders in Settings → Workspace.'),
      h('div.row', choose, btn('Workspace Settings', () => { d.close(); settings(); }, { ic: 'gear' })));
    mount(body, h('div.row', h('p.muted.grow', 'Select a local project folder to import its media and available metadata.'), choose),
      scan.channels.map((c) => h('section.import-channel',
        h('h3', c.iconUrl && h('img.avatar', { src: c.iconUrl, alt: '' }), c.name, h('small.muted', ` · ${c.videos.length} videos`)),
        h('div.import-list', c.videos.map((v) => h('div.import-row',
          v.thumbs[0] ? h('img', { src: v.thumbs[0].url, alt: '', loading: 'lazy' }) : h('div.no-thumb', icon('image', 20)),
          h('div.import-text', h('b', v.title), h('small.muted', [`${v.thumbs.length} thumbnail${v.thumbs.length === 1 ? '' : 's'}`, v.metaFiles.length ? 'metadata file' : null, v.scriptFile ? 'script' : null].filter(Boolean).join(' · '))),
          v.projectId ? btn('Open', () => { d.close(); go('video', v.projectId); }) : btn('Import', async (e) => {
            const b = e.currentTarget; b.disabled = true;
            if (!await importVideo(v.dir)) b.disabled = false;
          }, { kind: 'primary' })))))));
  };
  await draw();
}

export function channelDialog(channel) {
  const c = channel || { name: '', handle: '' };
  const name = h('input', { type: 'text', value: c.name, maxLength: 100, placeholder: 'Profile name' });
  const handle = h('input', { type: 'text', value: c.handle || '', placeholder: '@yourhandle' });
  const avatarImg = h('div.avatar-pick', c.avatarUrl ? h('img', { src: c.avatarUrl, alt: 'Current logo' }) : h('span', 'No logo'));
  let avatarFile = null, bannerFile = null;
  const pick = (onFile, label) => filePick('image/png,image/jpeg,image/webp', onFile, label);
  const save = async () => {
    const data = { name: name.value.trim() || 'My profile', handle: handle.value.trim() };
    let saved = await attempt(() => (channel ? api.put('/api/channels/' + channel.id, data) : api.post('/api/channels', data)));
    if (!saved) return;
    if (avatarFile) saved = (await attempt(() => api.upload(`/api/channels/${saved.id}/avatar`, avatarFile))) || saved;
    if (bannerFile) saved = (await attempt(() => api.upload(`/api/channels/${saved.id}/banner`, bannerFile))) || saved;
    await refreshApp();
    if (S.project && (!channel || !S.project.channelId)) patch({ channelId: saved.id });
    d.close(); renderAll();
    toast('Profile saved');
  };
  const d = dialog({ title: channel ? 'Edit profile' : 'Add a profile' },
    h('div.form',
      h('div.row', avatarImg, h('div.grow.field', h('span.label', 'Logo'), pick((f) => { avatarFile = f; mount(avatarImg, h('img', { src: URL.createObjectURL(f), alt: 'New logo' })); }, c.avatarUrl ? 'Change logo…' : 'Choose logo…'), h('span.hint', 'A square image works best.'))),
      field('Name', name), field('Handle', handle),
      h('div.field', h('span.label', 'Banner (for the profile preview)'), pick((f) => { bannerFile = f; }, c.bannerUrl ? 'Change banner…' : 'Choose banner…')),
      h('div.dialog-actions',
        channel && btn('Remove', async () => { if (await confirmDialog(`The profile "${channel.name}" is removed from this app only. Files on disk stay in place.`, { title: 'Remove this profile?', ok: 'Remove', danger: true })) { await attempt(() => api.del('/api/channels/' + channel.id)); await refreshApp(); d.close(); renderAll(); } }, { kind: 'danger ghost' }),
        h('span.spacer'), btn('Save', save, { kind: 'primary' }))),
    !channel && h('div.import-hint', btn('Use a workspace profile', async () => {
      const scan = await attempt(() => api.get('/api/workspace')); if (!scan) return;
      popover(d.el.querySelector('.import-hint button'), (close) => h('div.menu', scan.channels.map((wc) => h('button.menu-item', { type: 'button', onclick: async () => {
        close(); const saved = await attempt(() => api.post('/api/workspace/channel', { key: wc.key })); if (!saved) return;
        await refreshApp(); if (S.project) patch({ channelId: saved.id }); d.close(); renderAll(); toast('Profile imported');
      } }, wc.iconUrl ? h('img.avatar', { src: wc.iconUrl, alt: '' }) : h('span.avatar.blank', wc.name[0]), wc.name))));
    }, { ic: 'folder', kind: 'ghost' })));
}

export function settingsDialog(initial) {
  const st = S.app.settings;
  const minutes=h('input',{type:'number',min:1,max:60,step:1,required:true,value:st.snapshotMinutes});
  const copies=h('input',{type:'number',min:1,max:50,step:1,required:true,value:st.snapshotCount});
  // Workspace folders: a list with the system's folder window (Windows, Mac); a typed path stays possible everywhere.
  let rootList = [...st.workspaceRoots];
  const rootRows = h('div.folder-list'), typed = h('input', { type: 'text', placeholder: 'Or type a full folder path', spellcheck: false, 'aria-label': 'Folder path' });
  const addRoot = (folder) => { const f = String(folder || '').trim(); if (f && !rootList.includes(f)) { rootList.push(f); drawRoots(); } };
  const drawRoots = () => mount(rootRows, rootList.length ? rootList.map((folder) => h('div.row',
    h('code.grow', { style: { userSelect: 'text', overflowWrap: 'anywhere' } }, folder),
    btn('Remove', () => { rootList = rootList.filter((r) => r !== folder); drawRoots(); }, { kind: 'ghost small', title: 'Stop using this folder. Nothing in it is deleted.' }))) : h('p.muted', 'No workspace folders yet.'));
  const pickRoot = btn('Add Folder…', async () => {
    pickRoot.disabled = true;
    try { const r = await attempt(() => pickFolder({ from: rootList.at(-1) || '', title: 'Choose a workspace folder' })); if (r?.folder) addRoot(r.folder); }
    finally { pickRoot.disabled = false; }
  }, { ic: 'folder', kind: 'small' });
  const addTyped = () => { addRoot(typed.value); typed.value = ''; };
  typed.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } });
  drawRoots();
  const roots = h('div', rootRows, h('div.row', S.app.folderPicker && pickRoot, typed, btn('Add', addTyped, { kind: 'ghost small' })));
  const appearanceSwitch = () => segmented([['dark','Dark'],['light','Light']],S.prefs.theme,v=>{
    setTheme(v); renderAll();
    d.body.querySelector('.theme-choice').replaceChildren(appearanceSwitch());
  },{label:'Theme'});
  const d = dialog({ title: 'Settings', wide: true },
    h('section.settings-block', h('h3','Appearance'),
      h('div.theme-choice',appearanceSwitch())),

    builtinBlock(),
    h('section.settings-block', h('h3', 'Connected AI apps'), btn('Manage connections',()=>{d.close();aiDialog();},{kind:'small'}),
      h('p.muted', 'Which model an AI client is asked for when it answers an "Ask AI" click: Claude clients use Sonnet and OpenAI clients use Luna. Any other client is asked once the first time it would answer.'),
      Object.keys(st.aiModels || {}).length ? h('div.ai-models', Object.entries(st.aiModels).map(([client, model]) => {
        const input = h('input', { type: 'text', value: model, 'aria-label': `Model for ${client}` });
        const save = async (value) => { const r = await attempt(() => api.post('/api/ai/model', { client, model: value }), value ? `${client} will use ${value}` : `${client} will be asked again`); if (r) { S.app = r; d.close(); settingsDialog('AI'); } };
        return h('div.row', h('b.grow', client), input, btn('Save', () => input.value.trim() && save(input.value.trim()), { kind: 'small' }), btn('Forget', () => save(''), { kind: 'ghost small' }));
      })) : h('p.muted', 'No other client has answered yet.')),
    h('section.settings-block', h('h3', 'Workspace folders'), h('p.muted', 'Add only trusted folders. Projects and nearby tools can run code on this computer. Use Import from Folder to open linked projects.'), roots),
    h('section.settings-block', h('h3', 'Project library'), h('p.muted', 'Projects, settings and recovery drafts are stored here.'), h('p.muted', h('code', {style:{userSelect:'text',overflowWrap:'anywhere'}}, S.app.paths.data)),
      h('p.muted', 'Project files stay on this computer. Connected AI tools may send data to their providers.')),
    h('section.settings-block',h('h3','Timeline recovery'),
      h('p.muted','Edits update a recovery draft immediately. Only Save and Save As write your project.'),
      h('div.row',field('Minutes between snapshots',minutes,'1 to 60 minutes'),field('Snapshots per project',copies,'1 to 50 copies')),
      h('p.muted','Only changed drafts get snapshots. The next snapshot replaces the oldest when the limit is reached. The working draft and previous manual save are separate.'),
      btn('Restore defaults',()=>{minutes.value=st.recoveryDefaults.snapshotMinutes; copies.value=st.recoveryDefaults.snapshotCount;},{kind:'small'})),
    h('div.dialog-actions', h('span.spacer'), btn('Save settings', async () => {
      if(!minutes.checkValidity() || !copies.checkValidity()){tabs.querySelectorAll('button')[1].click(); minutes.reportValidity() && copies.reportValidity(); return;}
      if (typed.value.trim()) addTyped();   // a path typed but not yet added
      const workspaceRoots = [...rootList];
      const added = workspaceRoots.filter(r => !st.workspaceRoots.includes(r));
      if (added.length && !await confirmDialog('Only trust folders and tools you control. Launchpad can read and change files in these projects and run their scripts on your computer. ' + added.join(', '), {
        title: 'Trust these workspaces?', ok: 'Trust and save',
      })) return;
      const r = await attempt(() => api.post('/api/settings', { snapshotMinutes:Number(minutes.value), snapshotCount:Number(copies.value), workspaceRoots, trustWorkspaces: !!added.length }), 'Settings saved');
      if (r) { S.app = r; d.close(); renderAll(); }
    }, { kind: 'primary' })));
  d.el.classList.add('preferences');
  const [appearance,ai,models,folders,data,recovery] = d.body.querySelectorAll('.settings-block');
  const pages = {Workspace:[appearance,data,folders],Recovery:[recovery],AI:[ai,models]};
  const current = Object.hasOwn(pages,initial) ? initial : 'Workspace';
  const content = h('div.pref-content');
  const tabs = h('nav.pref-tabs',{'aria-label':'Settings categories'});
  for (const [label,blocks] of Object.entries(pages)) {
    const page = h('div.pref-page',{hidden:label!==current},blocks);
    const tab = btn(label,()=>{
      for(const child of content.children) child.hidden=child!==page;
      for(const item of tabs.children) item.setAttribute('aria-pressed',String(item===tab));
      content.scrollTop=0;
    },{kind:'ghost'});
    tab.setAttribute('aria-pressed',String(label===current));
    tabs.append(tab); content.append(page);
  }
  d.body.prepend(tabs,content);
  tabs.querySelector('[aria-pressed=true]').focus();
}

/** Settings → Built-in AI: which signed-in program answers, its model, and its sign-in (lib/runner.mjs). */
let builtinEl = null;
/** Redraws the open Settings → Built-in AI in place (a sign-in that finished, a limit, a run starting or ending). */
function redrawBuiltin() { if (builtinEl?.isConnected && !builtinEl.contains(document.activeElement)) builtinEl.replaceWith(builtinBlock()); }
function builtinBlock() {
  const b = builtin(), use = b.use || 'claude';
  const post = async (url, body, ok) => { const r = await attempt(() => api.post(url, body || {}), ok); if (r) { S.app = r; if (builtinEl?.isConnected) builtinEl.replaceWith(builtinBlock()); renderTop(); } };
  const model = use !== 'off' && h('select', { 'aria-label': 'Model', onchange: (e) => post('/api/ai/builtin', { model: e.target.value }, `${b.label} will use ${e.target.value}`) },
    [...new Set([b.model, ...(b.models || [])])].filter(Boolean).map((m) => h('option', { value: m, selected: m === b.model }, m)));
  const p = b.problem;
  return builtinEl = h('section.settings-block', h('h3', 'Built-in AI ', use === 'off' ? h('span.tag', 'off') : h('span.tag.' + (b.ready ? 'ok' : 'warn'), b.ready ? (b.busy ? 'working' : 'ready') : p?.kind === 'limit' ? 'limit reached' : p?.kind === 'missing' ? 'not found' : 'sign in')),
    h('p.muted', 'Choose OpenAI through ChatGPT (Codex), Anthropic through Claude Code, or OpenCode Go for Ask AI and timeline notes. Changes apply immediately.'),
    h('div.row', segmented([['chatgpt','ChatGPT','Use your ChatGPT sign-in through Codex'],['claude', 'Claude', 'Claude Code with your Claude plan'], ['opencode', 'OpenCode Go', 'OpenCode with your OpenCode Go plan (opencode-go models only)'], ['off', 'Off', 'Only AI apps connected through MCP answer']], use,
      (v) => post('/api/ai/builtin', { use: v }, v === 'off' ? 'Built-in AI off' : `${v === 'chatgpt' ? 'ChatGPT' : v === 'claude' ? 'Claude' : 'OpenCode Go'} answers from now on`), { label: 'Built-in AI' }), model),
    use !== 'off' && (p ? h('div.no-ai', icon('warn', 15), h('span', p.kind === 'limit' ? builtinProblem(b) : p.message)) : h('p.muted', icon('check', 14), ` Ready: ${b.label} answers with ${b.plan}${b.busy ? `, working on ${b.busy.kind || 'a request'} now` : ''}.`)),
    use !== 'off' && h('div.row', (!p || ['signin', 'notplan'].includes(p.kind)) && b.program && btn(use === 'chatgpt' ? 'Sign in with ChatGPT' : use === 'claude' ? 'Sign in to Claude' : 'Sign in to OpenCode Go', () => post('/api/ai/builtin/signin', {}, use === 'chatgpt' ? 'Finish signing in through Codex' : use === 'claude' ? 'A window opened: sign in there with your Claude plan' : 'A window opened: choose OpenCode Go and paste a new key from your OpenCode console there'), { kind: p ? 'primary' : 'ghost small' }),
      btn('Check again', () => post('/api/ai/builtin/check', {}, 'Checked'), { kind: 'ghost small' })),
    use !== 'off' && h('p.muted', use === 'chatgpt' ? 'Uses the default model in Codex and your ChatGPT account limits. Requests wait if ChatGPT is unavailable.' : use === 'claude'
      ? 'Uses the same limits as your other Claude use. If extra usage (paid credits) is turned on in your Claude account, Claude can keep going past the plan\'s limit and bill it: keep it off to stop at the limit.'
      : 'Uses only opencode-go models, never your other OpenCode providers. If Extra Usage is turned on in your OpenCode account, requests past the Go limits are billed to your balance: keep it off to stop at the limit.'),
    b.program && h('p.muted', h('small', 'Program: ', h('code', b.program))));
}

function accessPanel(){
  const panel=h('section.settings-block', h('h3','Connection permissions'));
  const labels={off:'Disabled',read:'Read only',editor:'Editor',full:'Full access'};
  function scopePicker(selected,level){
    const picker=h('select', h('option',{value:''},'All projects'),
      S.app.projects.map(p=>h('option',{value:p.id},p.name)));
    if(selected&&!S.app.projects.some(p=>p.id===selected)){
      picker.append(h('option',{value:selected},'Unavailable project'));
    }
    picker.value=selected||'';
    const refresh=()=>{
      const full=level.querySelector('option[value=full]');
      full.disabled=!!picker.value;
      if(full.disabled&&level.value==='full')level.value='editor';
    };
    picker.onchange=refresh; refresh();
    return picker;
  }
  async function update(data){
    try{const state=await api.post('/api/access',data); draw(state);return true;}
    catch(e){toast(e.message,'bad');return false;}
  }
  function draw(state){
    const local=h('select',Object.entries(labels).map(([value,text])=>h('option',{value},text)));
    local.value=state.stdio;
    const localProject=scopePicker(state.stdioProject,local);
    mount(panel,h('h3','Connection permissions'),
      h('p.muted','Local MCP apps share Full access by default. They can read and edit all projects, run exports, and restart Launchpad. Connect only apps you trust.'),
      h('p.muted','A single project includes its linked timeline and script. All projects also covers other workspace videos. Project creation, imports, exports and Ask AI queues require all projects with Editor or Full access. Full access requires all projects.'),
      h('div.row',field('Local MCP access',local),field('Project access',localProject),btn('Apply',async()=>{
        if(await update({action:'stdio',level:local.value,project:localProject.value||null}))toast('Permissions updated. Reconnect clients to refresh their tool lists.');
      },{kind:'small'})),
      h('p.muted','Built-in jobs can only use edit tools on the timeline assigned to them while the job is running. Provider sign-in is managed in Settings → AI.'),
    );
  }
  api.get('/api/access').then(draw).catch(()=>mount(panel,h('p.muted','Could not load permissions.')));
  return panel;
}

export function aiDialog() {
  const m = S.app.mcp;
  const stdioCmd = `claude mcp add launchpad -- node "${m.stdio}"`;
  const desktop = JSON.stringify({ mcpServers: { launchpad: { command: 'node', args: [m.stdio] } } }, null, 2);
  const code = (text) => h('div.code', h('pre', text), btn('Copy', () => copyText(text), { ic: 'copy', kind: 'ghost small' }));
  const open = S.app.projects.filter((x) => x.openRequests > 0), outside = S.app.mcp.editRequestsOutside || 0;
  dialog({ title: 'Your AI assistant', wide: true },
    h('p', 'Choose a signed-in provider in Settings → AI or connect a local MCP app. Review its access below before connecting.'),
    h('section.settings-block', h('h3', 'Status'),
      ((b) => b.use && b.use !== 'off' && (b.ready ? h('p', icon('spark', 14), ` Built in: ${builtinName(b)} with ${b.plan}, ready${b.busy ? ' (working now)' : ''}. ${b.use === 'chatgpt' ? 'First choice for requests and timeline notes.' : 'Answers when no connected app is available.'}`)
        : h('div.no-ai', icon('warn', 15), h('span', builtinProblem(b), ' ', h('button.link', { type: 'button', onclick: () => settingsDialog('AI') }, 'Open Settings')))))(builtin()),
      (m.agents || []).length
        ? h('div.agent-list', m.agents.map((a) => h('div.agent', h('span.dot.on'), h('b', a.name + (a.version ? ' ' + a.version : '')), h('small.muted', ` connected ${timeAgo(a.since)}`))))
        : h('div.no-ai', icon('warn', 15, 'No AI agent is connected through MCP: connect one, or copy and paste'), h('span', h('b', 'No AI agent is connected right now.'), ' Until one is, an "Ask AI" request cannot be answered inside the app; copy and paste still works.')),
      ((ai) => (ai.samplers || []).length || (ai.responders || []).length
        ? h('p', icon('spark', 14), ' Answers in seconds from: ', [...(ai.samplers || []).map((x) => `${x.name} (sampling${x.model ? `, ${x.model}` : ''})`), ...(ai.responders || []).map((x) => `${x.client} (responder${x.model ? `, ${x.model}` : ''})`)].join(', '), '.')
        : h('p.muted', 'Nothing answers in seconds right now: no connected client can sample and no responder session is waiting. Start one: open any AI app on this PC connected to Launchpad (for example ', h('code', 'claude --model sonnet'), ' or ', h('code', 'codex'), ') and say ', h('b', `"${ai.responderLine || ''}"`), ' ', btn('Copy', () => copyText(ai.responderLine || ''), { ic: 'copy', kind: 'ghost small' })))(m.ai || {}),
      m.activity && h('p.muted', `Last tool call: ${timeAgo(m.activity.ts)}${m.activity.client ? ' by ' + m.activity.client : ''} (${m.activity.tool}).`),
      (open.length > 0 || outside > 0) && h('p', ((n) => `${n} request${n === 1 ? ' is' : 's are'} waiting for an assistant in: ${[...open.map((x) => x.name), outside > 0 && 'the editor'].filter(Boolean).join(', ')}. Tell your assistant: `)(open.reduce((n, x) => n + x.openRequests, 0) + outside), h('b', '"Answer my Launchpad requests."'),
        ' The number on the AI button in the top bar is this count.')),
    accessPanel(),
    h('section.settings-block', h('h3', '1. Connect it once'),
      h('p.muted', 'Add Launchpad to the MCP servers of an agent on this PC, then start a new session of that agent. While that session runs, it is listed above as connected.'),
      h('p.muted', 'Claude Code (run in a terminal):'), code(stdioCmd),
      h('p.muted', 'Codex: add this to ', h('code', '.codex/config.toml'), ' in your user folder:'), code(`[mcp_servers.launchpad]\ncommand = "node"\nargs = [${JSON.stringify(m.stdio)}]`),
      h('details', h('summary', 'Claude Desktop, Cursor and other MCP apps'), h('p.muted', 'Add this to the app\'s MCP configuration file:'), code(desktop))),
    h('section.settings-block', h('h3', '2. Ask'),
      h('p.muted', 'Click any "Ask AI" button in the app, then tell your assistant "Answer my Launchpad requests". Or just talk to it:'),
      h('ul.examples', ['Suggest a few titles based on my script.', 'Check my cover for readability on a phone.', 'Summarize my project notes.']
        .map(t => h('li', h('span', t), h('button.icon-btn', { type: 'button', title: 'Copy', onclick: () => copyText(t) }, icon('copy', 14)))))),
    h('details', h('summary', `What it can do (${m.tools.length} tools)`), h('p.muted.tools', m.tools.join(' · '))),
    h('p.muted', 'No MCP? Every "Ask AI" button also offers "Use any chat AI (copy and paste)": it gives you a ready prompt for ChatGPT, Claude, Gemini or any other chat, and a box to paste the answer back.'));
}

// ---------- boot ----------
async function boot() {
  try { await refreshApp(); } catch (err) { mount($main, h('div.home', h('h1', 'Launchpad could not start'), h('p', err.message))); return; }
  connectLive();
  addEventListener('hashchange', onRoute);
  await onRoute();
}
boot();
