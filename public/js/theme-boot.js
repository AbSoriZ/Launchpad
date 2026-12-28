// Applies the saved Light or Dark choice before the page is painted, so a light app never flashes dark first.
// (Plain script, loaded in the head before the stylesheets; the choice itself is changed by setTheme in state.js.)
(function () {
  var theme = 'dark';
  try { var p = JSON.parse(localStorage.getItem('launchpad.prefs') || '{}'); theme = (p.theme || (p.preview && p.preview.theme)) === 'light' ? 'light' : 'dark'; } catch (e) { /* keep dark */ }
  document.documentElement.dataset.theme = theme;
})();
