/* Canvas player: fullscreen toggle (player chrome only).
   Fullscreens the whole page root (picture + control bar). The picture is already centred on black and scaled to fit by
   index.html's fit() on the window 'resize' event, so the canvas keeps its own aspect (RFX.W x RFX.H from the project config, never hardcoded here) and letterboxes by itself; this file only resizes via that
   existing CSS path (no extra canvas or buffer, no reload, playback/scrub/URL state untouched).
   Controls: icon button at the end of the control bar, F key (ignored while typing in a field), double-click on the picture.
   Esc exits (browser default). In fullscreen the control bar and cursor hide after ~2 s without mouse movement and return on move. */
(function (G) {
  'use strict';
  const doc = document, root = doc.documentElement, ui = doc.getElementById('ui');
  const IDLE_MS = 1800;
  const ENTER = '<path d="M1 4V1h3M10 1h3v3M13 10v3h-3M4 13H1v-3" fill="none" stroke="currentColor" stroke-width="1.6"/>';
  const EXIT = '<path d="M4 1v3H1M10 1v3h3M13 10h-3v3M1 10h3v3" fill="none" stroke="currentColor" stroke-width="1.6"/>';
  const current = () => doc.fullscreenElement || doc.webkitFullscreenElement || null;
  const request = () => { const f = root.requestFullscreen || root.webkitRequestFullscreen; return f ? f.call(root) : null; };
  const leave = () => { const f = doc.exitFullscreen || doc.webkitExitFullscreen; return f ? f.call(doc) : null; };
  const swallow = (p) => { if (p && p.catch) p.catch((e) => console.warn('Fullscreen: ' + (e && e.message || e))); };
  function toggle() { try { swallow(current() ? leave() : request()); } catch (e) { console.warn('Fullscreen: ' + e.message); } }

  const st = doc.createElement('style');
  st.textContent = '#fs { flex: none; width: 34px; height: 34px; border-radius: 50%; border: 1px solid #556; background: rgba(20,22,30,.7); color: #dde; cursor: pointer; display: grid; place-items: center; padding: 0; }'
    + '#fs svg { width: 14px; height: 14px; }'
    + 'html.fs-idle, html.fs-idle * { cursor: none !important; }';
  doc.head.appendChild(st);

  let btn = null, icon = null;
  if (ui) {
    btn = doc.createElement('button'); btn.id = 'fs'; btn.setAttribute('aria-label', 'fullscreen');
    icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); icon.setAttribute('viewBox', '0 0 14 14'); icon.innerHTML = ENTER;
    btn.appendChild(icon); ui.appendChild(btn);
    btn.addEventListener('click', () => { toggle(); btn.blur(); }); // blur: keep Space/arrow keys for the player
  }

  const typing = (el) => {
    if (!el) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
    return el.tagName === 'INPUT' && !/^(range|checkbox|radio|button)$/.test(el.type);
  };
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyF' || e.ctrlKey || e.altKey || e.metaKey || e.repeat || typing(e.target)) return;
    e.preventDefault(); toggle();
  });
  const stage = doc.getElementById('stage');
  if (stage) stage.addEventListener('dblclick', (e) => { e.preventDefault(); toggle(); });

  // Auto-hide of bar + cursor while fullscreen (the player's own hide-while-playing logic keeps working outside fullscreen).
  let idle = 0;
  const hideNow = () => {
    if (!current() || (ui && ui.matches(':hover')) || typing(doc.activeElement)) return;
    if (ui) ui.classList.add('hide');
    root.classList.add('fs-idle');
  };
  const wake = () => {
    root.classList.remove('fs-idle'); clearTimeout(idle);
    if (current()) { if (ui) ui.classList.remove('hide'); idle = setTimeout(hideNow, IDLE_MS); }
  };
  window.addEventListener('mousemove', wake);

  function onChange() {
    const on = !!current();
    if (icon) { icon.innerHTML = on ? EXIT : ENTER; btn.setAttribute('aria-label', on ? 'exit fullscreen' : 'fullscreen'); }
    if (!on) { clearTimeout(idle); root.classList.remove('fs-idle'); if (ui) ui.classList.remove('hide'); }
    else wake();
    // Re-run the player's fit() (it listens to 'resize'); canvas size is CSS only, the picture is not re-rendered.
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }
  doc.addEventListener('fullscreenchange', onChange);
  doc.addEventListener('webkitfullscreenchange', onChange);
  G.PLAYER_FULLSCREEN = { toggle, get active() { return !!current(); } };
})(window);
