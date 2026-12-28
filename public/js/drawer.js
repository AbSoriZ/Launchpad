// The app's one drawer, the same on every page: the ☰ button at the right end of the top bar slides a panel in from the right
// edge, over the page (nothing moves); a click anywhere else, Esc, going to another page or the button again slides it back.
// It is closed on every load. Each page puts its own part in it: the steps of a video (app.js), the editor's footage
// (editor.js), the list of videos when no video is open (app.js). When a page has more than one part, tabs at its top switch them.
import { h, mount, icon, segmented } from './ui.js';

const $panel = document.getElementById('nav');
const $tabs = h('div.drawer-tabs'), $body = h('div.drawer-body');
mount($panel, $tabs, $body);
$panel.hidden = false;
const parts = [];   // { id, label, el, when() → shown on this page now, box?() → { top, bottom, width } in px, keep?(target) → a click there leaves it open, shown?() each time it comes into view, order }
let open = false, active = null, seen = null, $btn = null;

/** Adds (or replaces) a page's part of the drawer; returns the function that takes it out again. */
export function addDrawerPart(part) {
  const i = parts.findIndex((p) => p.id === part.id); if (i >= 0) parts.splice(i, 1);
  parts.push(part); parts.sort((a, b) => (a.order ?? 50) - (b.order ?? 50)); render();
  return () => { const j = parts.indexOf(part); if (j >= 0) { parts.splice(j, 1); render(); } };
}
const live = () => parts.filter((p) => { try { return !!p.when(); } catch { return false; } });

/** The ☰ button, for the top bar (made again each time the bar is drawn). */
export function drawerButton() {
  $btn = h('button.btn.small.drawer-btn', { type: 'button', 'aria-controls': 'nav', onclick: () => setDrawer(!open) }, icon('menu', 18), h('span', 'Menu'));
  render(); return $btn;
}
/** Open or close the drawer; it opens on the page's first part (the editor's footage before the steps), or on the one named. */
export function setDrawer(on, tab) { open = !!on; if (open) active = tab || live()[0]?.id || null; render(); }
export const drawerOpen = () => open;
/** Pages call this when what decides their part changed (a video opened, the editor switched to Simple, its layout moved). */
export function refreshDrawer() { render(); }

function render() {
  const ps = live();
  if (!ps.some((p) => p.id === active)) { if (seen) open = false; active = ps[0]?.id ?? null; }   // the part on show went away (the editor switched to Simple): it closes
  if (!ps.length) open = false;
  const cur = ps.find((p) => p.id === active);
  document.body.classList.toggle('drawer-out', open);
  $tabs.hidden = ps.length < 2;
  mount($tabs, ps.length > 1 && segmented(ps.map((p) => [p.id, p.label, `Show ${p.label.toLowerCase()} in the drawer`]), active, (v) => { active = v; render(); }, { label: 'What the drawer shows' }));
  if (cur && cur.el.parentNode !== $body) mount($body, cur.el); else if (!cur) mount($body);
  place();
  if ($btn) {
    $btn.hidden = !ps.length; $btn.classList.toggle('on', open); $btn.setAttribute('aria-expanded', String(open));
    $btn.querySelector('span').textContent = ps[0]?.label || 'Panels';
    const what = ps.map((p) => p.label.toLowerCase()).join(' and ');
    $btn.title = open ? 'Close the drawer (Esc, or click anywhere else)' : `Menu: ${what}`; $btn.setAttribute('aria-label', open ? 'Close the menu' : `Menu: ${what}`);
  }
  const now = open && cur ? cur.id : null;
  if (now && now !== seen) cur.shown?.();
  seen = now;
}
/** Where the panel lies: under the top bar down to the bottom, unless the part says otherwise (the editor's footage: over the picture and the side panel only). */
function place() {
  const b = (open || seen) && parts.find((p) => p.id === active)?.box?.() || {};
  $panel.style.top = b.top != null ? Math.round(b.top) + 'px' : '';
  $panel.style.bottom = b.bottom != null ? Math.round(b.bottom) + 'px' : '';
  $panel.style.width = b.width != null ? Math.round(b.width) + 'px' : '';
}
window.addEventListener('resize', place);
// a pointerdown anywhere but the drawer, its button, the dialogs and menus it opens and what its part keeps (the editor's source viewer) closes it;
// a drag from the drawer onto the page starts inside it, so it stays open
document.addEventListener('pointerdown', (e) => {
  if (!open) return;
  const t = e.target;
  if ($panel.contains(t) || $btn?.contains(t) || t.closest?.('.backdrop, .dialog, .toast, .popover')) return;
  if (live().some((p) => p.keep?.(t))) return;
  setDrawer(false);
}, true);
document.addEventListener('keydown', (e) => {
  if (!open || e.key !== 'Escape' || document.querySelector('.backdrop')) return;
  e.preventDefault(); e.stopImmediatePropagation(); setDrawer(false);
}, true);
window.addEventListener('hashchange', () => { if (open) setDrawer(false); });
