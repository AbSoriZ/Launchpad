// Choose the local projects displayed beside this project's draft.
import { S, localCards, savePrefs } from './state.js';
import { h, btn } from './ui.js';

export function compareManager({ onApplied } = {}) {
  const videos = localCards(), id = S.project.id;
  if (!videos.length) return h('p.muted', 'Other local projects will appear here when you create or import them.');
  const selected = new Set(S.prefs.comparisons?.[id] ?? videos.map(v => v.id));
  const rows = videos.map(v => h('label.row', h('input', {
    type: 'checkbox', checked: selected.has(v.id),
    onchange: e => e.target.checked ? selected.add(v.id) : selected.delete(v.id),
  }), v.thumbUrl && h('img.menu-thumb', { src: v.thumbUrl, loading: 'lazy', alt: '' }), h('span.ellipsis', v.title)));
  return h('div.stack',
    h('div.stack', { style: { maxHeight: '40vh', overflowY: 'auto' } }, rows),
    h('div.row', btn('Apply', () => {
      (S.prefs.comparisons ||= {})[id] = [...selected];
      savePrefs();
      onApplied?.();
    }, { kind: 'primary' }), btn('Show all', () => {
      if (S.prefs.comparisons) delete S.prefs.comparisons[id];
      savePrefs();
      onApplied?.();
    })));
}
