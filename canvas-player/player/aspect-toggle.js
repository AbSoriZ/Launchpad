/* Canvas player: 21:9 / 16:9 view toggle.
   The master is 21:9 (project-config.js: RFX.W 2520, RFX.H 1080, RFX.REF_W 2520). The engine's projector keeps the vertical field of
   view from RFX.REF_W, so the 16:9 view (1920 x 1080) is exactly the centre of the 21:9 frame at the same height.
   ?aspect=16:9 | 21:9 (default 21:9) applies at load (this file runs right after project-config.js); the "16:9" button in the control
   bar switches live: it resizes the existing canvas, keeps time / scene / sheet and the URL param, no reload. fullscreen.js and the
   player's fit() read RFX.W / RFX.H, so they follow. Composition is checked at 21:9 only. */
(function (G) {
  'use strict';
  const E = G.RFX, MASTER = { w: E.W, h: E.H }, NARROW = Math.round(E.H * 16 / 9 / 2) * 2; // 1920 at 1080
  const want = () => (new URLSearchParams(location.search).get('aspect') || '21:9') === '16:9';
  const apply = (narrow) => { E.W = narrow ? NARROW : MASTER.w; E.H = MASTER.h; const cv = document.getElementById('cv'); if (cv) { cv.width = E.W; cv.height = E.H; } };
  apply(want()); // before anything is drawn
  function toggle() {
    const narrow = E.W === MASTER.w;
    apply(narrow);
    const u = new URL(location.href); if (narrow) u.searchParams.set('aspect', '16:9'); else u.searchParams.delete('aspect'); history.replaceState(null, '', u.href);
    G.dispatchEvent(new Event('resize')); // the player's fit() rescales the canvas on screen
    if (G.RFX_SHEET_VIEW && G.RFX_SHEET_VIEW.wanted()) { if (G.RFX_SHEET_VIEW.redo) G.RFX_SHEET_VIEW.redo(); }
    else if (G.PLAYER) G.PLAYER.seek(G.PLAYER.t); // redraw the current frame at the new size
    label();
  }
  let btn = null;
  const label = () => { if (btn) { btn.textContent = E.W === MASTER.w ? '21:9' : '16:9'; btn.title = 'Picture aspect: ' + btn.textContent + ' (click to switch; master is 21:9)'; } };
  function mount() {
    const ui = document.getElementById('ui'); if (!ui || btn || MASTER.w <= NARROW) return;
    btn = document.createElement('button'); btn.id = 'aspectToggle'; btn.type = 'button';
    btn.style.cssText = 'background:#141822;color:#dde;border:1px solid #556;padding:5px 8px;font:inherit;cursor:pointer;border-radius:4px';
    btn.onclick = toggle; label();
    const rd = document.getElementById('rd'); ui.insertBefore(btn, rd || null);
    document.getElementById('cv') && apply(E.W !== MASTER.w);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  G.RFX_ASPECT = { toggle, master: MASTER, narrow: NARROW };
})(window);
