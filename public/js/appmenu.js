// The app menu in the top bar: Restart Launchpad (loads the code on disk, e.g. after an agent updated the app, and
// comes back on the same page), Reload page, Settings, About (which build is running) and Quit. Before a restart, a
// reload or quitting, everything waiting is saved; a script block open with unsaved text is kept only if confirmed.
// Agents restart it too: this window says whether an edit is in progress, saves, and comes back on the same page.
import { h, icon, toast, dialog, confirmDialog, btn } from './ui.js';
import { api, saveState, flushSave, liveHandlers, savePlaces, placesAfterReload } from './state.js';
import { scriptPending } from './script.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const when = (ms) => new Date(ms).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const about = () => fetch('/api/app/about', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

export { restartApp, reloadPage, aboutDialog, quitApp };

/** Saves what waits; asks before keeping a script block that is open with unsaved text. False: cancelled. */
async function readyToGo(verb) {
  const p = scriptPending();
  if (p?.open) {
    const ok = await confirmDialog(`The script block you have open${p.where ? ` in "${p.where}"` : ''} has text that is not saved yet. Keep it, as Enter would, and ${verb}?`, { title: 'A script block is still open', ok: `Keep it and ${verb}` });
    if (!ok) return false;
    if (!p.commit()) { toast(`The block's text could not go into the script right now, so nothing was done. It is still on the page: copy it first, then ${verb}.`, 'bad', 8000); return false; }
    await sleep(300);   // the live document has it; the app writes it to the file while it stops
  } else if (p?.kept) {
    const ok = await confirmDialog(`${p.kept === 1 ? 'A piece of text you set aside is' : `${p.kept} pieces of text you set aside are`} shown above the script and only exist in this window. Copy ${p.kept === 1 ? 'it' : 'them'} first, or ${verb} and lose ${p.kept === 1 ? 'it' : 'them'}?`, { title: 'Text set aside in the script', ok: `${verb[0].toUpperCase() + verb.slice(1)} anyway` });
    if (!ok) return false;
  }
  await flushSave();
  return saveState.text !== 'Not saved';
}

function cover(title, text) {
  document.querySelector('.app-cover')?.remove();
  const el = h('div.app-cover', h('div.app-cover-box', h('div.app-cover-spin'), h('h2', title), h('p.muted', text)));
  document.body.append(el);
  return el;
}

async function restartApp(reason = '', by = '') {
  if (!await readyToGo('restart')) return;
  const el = cover('Checking the new code…', 'Launchpad first starts the code on disk on a test port, so an update that does not work never stops the app.');
  let r;
  try { r = await api.post('/api/app/restart', { from: 'menu', reason, by }); } catch (err) { el.remove(); return toast(err.message, 'bad', 9000); }
  followRestart(reason, r.pid);
}

// ----- restarting for an agent -----
// Busy (nothing restarts, offer "Restart now / Later"): typing in the last few seconds, a drag or a held
// mouse button, a video playing, a dialog open, a script block open with unsaved text. Quiet: what waits is saved.
const PAGE = Math.random().toString(36).slice(2), QUIET_MS = 5000, LATER_MS = 10 * 60000, RESTORE = 'launchpad.restore';
let typedAt = 0, held = false, dragging = false, laterUntil = 0, following = false;
for (const t of ['keydown', 'input']) addEventListener(t, () => { typedAt = Date.now(); }, true);
addEventListener('pointerdown', () => { held = true; }, true);
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { held = false; }, true);
addEventListener('dragstart', () => { dragging = true; }, true);
for (const t of ['dragend', 'drop']) addEventListener(t, () => { dragging = false; }, true);
addEventListener('blur', () => { held = false; });   // a button let go outside the window
function busyNow() {
  const since = Date.now() - typedAt;
  if (since < QUIET_MS) return { busy: 'typing', retryIn: Math.ceil((QUIET_MS - since) / 1000) + 3 };
  if (dragging || held) return { busy: dragging ? 'dragging something' : 'holding the mouse button', retryIn: 5 };
  if ([...document.querySelectorAll('video, audio')].some((m) => !m.paused && !m.ended)) return { busy: 'playing a video', retryIn: 30 };
  const p = scriptPending();
  if (p?.open) return { busy: 'a script block is open with unsaved text', retryIn: 30 };
  if (p?.kept) return { busy: 'text set aside in the script', retryIn: 60 };
  if (document.querySelector('.popover')) return { busy: 'a menu is open', retryIn: 5 };
  if (document.querySelector('.backdrop')) return { busy: 'a dialog is open', retryIn: 20 };
  return null;
}
liveHandlers['app-restart-check'] = async ({ token, reason, by }) => {
  let r = Date.now() < laterUntil ? { busy: 'chose "Later"', retryIn: Math.ceil((laterUntil - Date.now()) / 1000), later: true } : busyNow();
  if (r && !r.later) offerRestart(reason, by);
  if (!r) { try { await flushSave(); if (saveState.text === 'Not saved') throw Error('Save failed'); } catch { r = { busy: 'a change could not be saved', retryIn: 15 }; } }
  api.post('/api/app/restart-ack', { token, page: PAGE, ...(r || {}) }).catch(() => {});
};
liveHandlers['app-restarting'] = ({ reason, pid }) => followRestart(reason, pid);
// Every (re)connect of the event stream says which build serves. A newer one than this page was loaded with (a restart this window
// slept through or missed) reloads the page at the first quiet moment, in the same place.
let build = null, buildPid = null, staleTimer = 0;
liveHandlers.hello = ({ build: b, pid }) => {
  if (build == null) { build = b; buildPid = pid; return; }
  if (b === build || following) return;
  clearTimeout(staleTimer);
  const tryNow = () => { if (busyNow()) { staleTimer = setTimeout(tryNow, 2000); return; } reloadHere(buildPid); };
  tryNow();
};
/** Saves the place (the page, scroll, caret, what each view keeps) for after the reload. */
function keepHere(pid) {
  const main = document.querySelector('.main'), a = document.activeElement;
  const focus = a?.dataset?.key && /^(INPUT|TEXTAREA)$/.test(a.tagName) ? { key: a.dataset.key, start: a.selectionStart, end: a.selectionEnd } : null;
  sessionStorage.setItem(RESTORE, JSON.stringify({ at: Date.now(), pid, hash: location.hash, scroll: main?.scrollTop || 0, focus, places: savePlaces() }));
}
async function reloadHere(pid) { following = true; keepHere(pid); await flushSave().catch(() => {}); location.reload(); }

function offerRestart(reason, by) {
  const say = `${by || 'An agent'} updated Launchpad${reason ? `: ${reason}` : ''}. Restart to load it; you come back to this page.`;
  const old = document.querySelector('.restart-offer');
  if (old) { old.querySelector('.restart-offer-text').textContent = say; return; }
  const el = h('div.restart-offer', { role: 'status' }, icon('refresh', 16), h('span.restart-offer-text', say),
    btn('Restart now', () => { el.remove(); restartApp(reason, by); }, { kind: 'primary small' }),
    btn('Later', () => { el.remove(); laterUntil = Date.now() + LATER_MS; }, { kind: 'ghost small', title: 'Agents stop asking for 10 minutes; Restart Launchpad in this menu loads it any time' }));
  document.body.append(el);
}

/** The app is restarting (user action or an agent's): keep the place, cover the page, reload once the app answers again. */
async function followRestart(reason, pid) {
  if (following) return;
  following = true;
  document.querySelector('.restart-offer')?.remove();
  keepHere(pid);
  await flushSave().catch(() => {});
  cover(reason ? 'Updating Launchpad…' : 'Restarting Launchpad…', reason ? `${reason}. This page comes back by itself.` : 'Launchpad is loading the current code. This page will reopen automatically.');
  const t0 = Date.now();
  for (const end = t0 + 60000; Date.now() < end;) {
    await sleep(400);
    const now = await about();
    if (now && (now.pid !== pid || (now.restart?.failed?.at || 0) >= t0)) { location.reload(); return; }
  }
  cover('Launchpad did not come back', 'Reopen Launchpad. Check restart.log in the data folder and app-window.log for details.');
}

// After a restart: the same scroll and caret as before, then one line on what changed (or why nothing did).
(async function cameBack() {
  let r = null;
  try { r = JSON.parse(sessionStorage.getItem(RESTORE) || 'null'); } catch { /* none */ }
  sessionStorage.removeItem(RESTORE);
  if (!r || Date.now() - r.at > 120000) return;
  placesAfterReload(r.places);   // before any view is drawn: the editor takes its playhead, zoom, scroll and panels back
  for (let i = 0; i < 30; i++) {
    await sleep(150);
    const main = document.querySelector('.main');
    if (location.hash !== r.hash || !main?.firstElementChild) continue;
    if (main.scrollHeight - main.clientHeight < r.scroll - 2 && i < 29) continue;   // the page is still filling in
    main.scrollTo({ top: r.scroll, behavior: 'instant' });
    const el = r.focus && document.querySelector(`[data-key="${CSS.escape(r.focus.key)}"]`);
    if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(r.focus.start, r.focus.end); } catch { /* not a text field */ } }
    break;
  }
  const a = await about();
  if (!a) return;
  if ((a.restart?.failed?.at || 0) >= r.at) toast(`Launchpad could not load the new code, so it kept the version you had. ${a.restart.failed.error}`, 'bad', 9000);
  else if (a.pid !== r.pid) toast(a.restart?.last?.reason ? `Launchpad updated: ${a.restart.last.reason}` : 'Launchpad restarted with the newest code', 'ok', 6000);
})();

window.launchpadLeaving = () => flushSave().catch(() => {});   // Exit in the tray menu (Launcher.cs)

async function reloadPage() { if (await readyToGo('reload the page')) location.reload(); }

async function quitApp() {
  if (!await readyToGo('quit')) return;
  const { exporting } = await fetch('/api/ping').then((r) => r.json()).catch(() => ({}));
  if (!await confirmDialog(exporting != null ? `An export is still running (${exporting}% done). Quitting cancels it, and the unfinished video is removed.` : 'Launchpad will stop. Timeline drafts are kept separately from saved projects.',
    exporting != null ? { title: 'Quit and cancel the export?', ok: 'Quit and cancel it', danger: true } : { title: 'Quit Launchpad?', ok: 'Quit', danger: true })) return;
  try { await api.post('/api/app/quit'); } catch (err) { return toast(err.message, 'bad'); }
  cover('Launchpad has stopped', 'You can close this window and reopen Launchpad when you’re ready.');
}

async function aboutDialog() {
  const a = await about();
  if (!a) return toast('The app is not answering.', 'bad');
  const row = (k, v, title) => h('div.about-row', h('span.muted', k), h('span', { title }, v));
  const d = dialog({ title: 'About Launchpad' },
    h('div.about',
      row('Version', a.version),
      row('Build running', `code from ${when(a.code.at)}`, `Newest file when it started: ${a.code.file}`),
      row('Running since', when(a.startedAt), `Process ${a.pid}, Node.js ${a.node}, port ${a.port}`),
      row('Program folder', a.folder), row('Data folder', a.data)),
    a.newerOnDisk
      ? h('div.sc-notice.about-new', icon('info', 16), h('span.grow', `Newer code is on disk (${a.codeOnDisk.file}, ${when(a.codeOnDisk.at)}). Restart Launchpad to load it.`), btn('Restart now', () => { d.close(); restartApp(); }, { kind: 'primary small' }))
      : h('p.muted', 'This is the newest code on disk.'));
}
