// The order of the videos around the draft in Preview. Pure functions, used by the browser
// and the tests: an order made by dragging is kept per project and per page until Shuffle.

/** The videos in a saved order of ids; videos new since then go after, in the order they came. */
export function applyOrder(videos, ids) {
  if (!ids?.length) return [...videos];
  const at = new Map(ids.map((id, i) => [String(id), i]));
  return videos.map((v, i) => ({ v, k: at.has(String(v.id)) ? at.get(String(v.id)) : ids.length + i })).sort((a, b) => a.k - b.k).map((x) => x.v);
}
/**
 * Any other video dragged onto a card takes that card's place, as the draft does (it lands before the card when moved
 * up, after it when moved down). On Suggested ('watch') the playing video stays first. `slot` is the draft's place
 * (1 = first). Returns the new order of the videos' ids and the draft's place, or null when nothing moves.
 */
export function reorderVideos(ordered, slot, surface, id, target) {
  const fixed = surface === 'watch' ? ordered.slice(0, 1) : [], rest = ordered.slice(fixed.length);
  const list = [...rest]; list.splice(Math.max(0, Math.min(list.length, slot - 1)), 0, { id: 'draft' });
  const from = list.findIndex((v) => String(v.id) === String(id)), to = list.findIndex((v) => String(v.id) === String(target));
  if (from < 0 || to < 0 || from === to || id === 'draft') return null;
  const [moved] = list.splice(from, 1); list.splice(to, 0, moved);
  const draftAt = list.findIndex((v) => v.id === 'draft');
  return { ids: [...fixed, ...list.filter((v) => v.id !== 'draft')].map((v) => String(v.id)), slot: draftAt + 1 };
}