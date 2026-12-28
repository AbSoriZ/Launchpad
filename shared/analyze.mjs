import { videoFormat, formatDuration, parseDuration } from './format.mjs';
import { durationOf } from './duration.mjs';

export const LIMITS = { chapterMinCount: 1, descriptionFold: 150 };

const check = (id, level, label, detail = '', basis = 'guideline', extra = {}) => ({ id, level, label, detail, basis, ...extra });
const words = (s) => (String(s || '').toLowerCase().match(/[\p{L}\p{N}']+/gu) || []);
const STOP = new Set('a an the and or but of to in on for with at by from is are was were be been it its this that these those i you he she we they my your our their as if so not no do does did how why what when who which will can vs de la el los las un una y o en que es por con para del al se lo su'.split(' '));
export const keywordsOf = (s) => words(s).filter((w) => w.length > 2 && !STOP.has(w));
const byteLength = (s) => new TextEncoder().encode(String(s || '')).length;
const countEmoji = (s) => (String(s || '').match(/\p{Extended_Pictographic}/gu) || []).length;

/**
 * Notes-to-self left in a text that is about to be published: "TO ADD (link)", "TODO", "[link]", "lorem ipsum".
 * The capitalised markers are matched in capitals only, so ordinary prose ("things to add") is not flagged.
 */
export function placeholders(text) {
  const s = String(text || '').replace(/\{chapters\}/gi, '');
  const found = [
    ...(s.match(/(?<![\p{L}\p{N}])(?:TO ADD|TO BE ADDED|TODO|TBD|TBA|TBC|FIXME|XXX+|PLACEHOLDER|PENDIENTE|POR AÑADIR|POR DEFINIR|A COMPLETAR)(?![\p{L}\p{N}])(?:[ \t]*\([^)\n]{0,60}\))?/gu) || []),
    ...(s.match(/lorem ipsum|\[(?:your |insert |add )?(?:link|url|name|title|text|channel|video|date)[^\]\n]{0,30}\]|(?<![\p{L}])(?:insert|add|your) (?:link|url) here/gi) || []),
    ...(s.match(/\{[a-z_ ]{2,30}\}/gi) || []),
  ];
  return found.map((x) => x.trim());
}
/** Lines of a typed chapter list that do not start with a time, so they cannot become chapters. */
export function ignoredChapterLines(text) {
  return String(text || '').split(/\r?\n/).filter((l) => l.trim() && !parseChapters(l).length).map((l) => l.trim());
}

// ---------- Title ----------
export function analyzeTitle(title, ctx = {}) {
  const t = String(title || '').trim();
  const chars = [...t].length;
  const checks = [];
  if (!t) return { checks: [check('title-empty', 'bad', 'Add a title', 'The title is empty.', 'limit')], stats: { chars: 0, words: 0 }, signals: {} };

  checks.push(check('title-length','ok',chars + ' characters'));
  const letters = t.match(/\p{L}/gu) || [];
  const upper = t.match(/\p{Lu}/gu) || [];
  if (letters.length >= 12 && upper.length / letters.length > 0.7) checks.push(check('title-caps', 'warn', 'Mostly capitals', 'An all-caps title is harder to read. Capitalise one or two words you want to stress.'));
  else { const shout = t.match(/(?<![\p{L}\p{N}])\p{Lu}{3,}(?![\p{L}\p{N}])/gu) || []; if (shout.length >= 3) checks.push(check('title-caps-words', 'info', `${shout.length} words in capitals`, 'Capitals stress a word only while they are rare. Keep them for the one or two words that matter.')); }
  if (/([!?])\1{2,}/.test(t)) checks.push(check('title-punct', 'warn', 'Repeated punctuation', 'Drop the "!!!" / "???": it reads as spam.'));
  const unfinished = placeholders(t);
  if (unfinished.length) checks.push(check('title-placeholder', 'bad', `Unfinished text in the title: "${unfinished[0]}"`, 'Replace the placeholder before publishing.'));
  const emoji = countEmoji(t);
  if (emoji > 2) checks.push(check('title-emoji', 'info', `${emoji} emoji`, 'More than a couple of emoji crowd out words.'));

  const kw = String(ctx.keyword || '').trim().toLowerCase();
  if (kw) {
    const pos = t.toLowerCase().indexOf(kw);
    if (pos < 0) {
      const parts = keywordsOf(kw); const have = new Set(words(t));
      const hit = parts.filter((p) => have.has(p)).length;
      if (parts.length && hit === parts.length) checks.push(check('title-keyword', 'ok', 'Main topic words are in the title', ''));
      else checks.push(check('title-keyword', 'warn', `Main topic "${ctx.keyword}" is not in the title`, 'Viewers and search both match on the title. Say the topic in the words people would type.'));
    } else if (pos > 40) checks.push(check('title-keyword', 'info', 'Main topic comes late', `"${ctx.keyword}" starts at character ${pos + 1}. It may be cut off where titles are truncated.`));
    else checks.push(check('title-keyword', 'ok', 'Main topic is near the start', ''));
  }

  const thumbText = String(ctx.thumbText || '').trim();
  if (thumbText) {
    const tw = keywordsOf(thumbText); const have = new Set(keywordsOf(t));
    const overlap = tw.filter((w) => have.has(w)).length;
    if (tw.length >= 2 && overlap / tw.length >= 0.6) checks.push(check('title-thumb-repeat', 'info', 'Thumbnail text repeats the title', 'Title and thumbnail are read together. Use the thumbnail text to add something the title does not already say.'));
  }

  const signals = {
    hasNumber: /\d/.test(t),
    isQuestion: /[?¿]/.test(t),
    hasBrackets: /[([][^)\]]+[)\]]/.test(t),
    capsWords: (t.match(/\b\p{Lu}{3,}\b/gu) || []).length,
    firstWords: t.split(/\s+/).slice(0, 4).join(' '),
  };
  return { checks, stats: { chars, words: words(t).length, emoji }, signals };
}

// ---------- Description ----------
export function extractHashtags(text) {
  return [...new Set((String(text || '').match(/(^|\s)#[\p{L}\p{N}_]+/gu) || []).map((h) => h.trim()))];
}
export function extractLinks(text) {
  return String(text || '').match(/https?:\/\/[^\s)]+/g) || [];
}
/** Timestamp lines ("0:00 Intro", "1:02:03 - Finale") found in a text block. */
export function parseChapters(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*[-•*]?\s*\(?(\d{1,2}(?::\d{2}){1,2})\)?\s*[-–—:|]?\s*(.+?)\s*$/.exec(line);
    if (m) out.push({ t: parseDuration(m[1]), title: m[2].trim() });
  }
  return out;
}
export function chaptersToText(chapters) {
  const list = (chapters || []).filter((c) => c && c.t != null);
  const long = list.some((c) => c.t >= 3600);
  return list.map((c) => {
    let stamp = formatDuration(c.t);
    if (long && c.t < 3600) stamp = '0:' + stamp.padStart(5, '0');
    return `${stamp} ${c.title || ''}`.trim();
  }).join('\n');
}

export function analyzeDescription(description, ctx = {}) {
  const d = String(description || '');
  const chars = [...d].length; const bytes = byteLength(d);
  const checks = [];
  if (!d.trim()) return { checks: [check('desc-empty', 'bad', 'Add a description', 'The description is empty.')], stats: { chars: 0, bytes: 0 }, fold: '', hashtags: [], links: [] };

  checks.push(check('desc-length','ok',chars + ' characters'));
  const firstPara = d.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ');
  const fold = [...firstPara].slice(0, LIMITS.descriptionFold).join('');
  const hashtags = extractHashtags(d);
  const inText = parseChapters(d);
  const planned = (ctx.chapters || []).filter((c) => c && c.t != null);
  if (planned.length && !inText.length) checks.push(check('desc-chapters-missing', 'info', 'Chapters are separate', 'Insert timestamps to include them in the description.', 'guideline', { action: 'insert-chapters' }));
  else if (inText.length) {
    const res = analyzeChapters(inText, ctx.durationSec);
    const worst = res.checks.find((c) => c.level === 'bad');
    if (worst) checks.push(check('desc-chapters-invalid', 'bad', 'Timestamps in the description will not become chapters', worst.label, 'limit'));
    else checks.push(check('desc-chapters', 'ok', `${inText.length} chapter timestamps in the description`, ''));
  }

  const unfinished = placeholders(d);
  if (unfinished.length) checks.push(check('desc-placeholder', 'bad', `Unfinished text in ${unfinished.length} place${unfinished.length === 1 ? '' : 's'}: "${unfinished[0]}"`, `Fill in or remove before publishing${unfinished.length > 1 ? ': ' + [...new Set(unfinished)].slice(0, 5).map((x) => `"${x}"`).join(', ') : ''}.`));

  const links = extractLinks(d);
  return { checks, stats: { chars, bytes, lines: d.split(/\r?\n/).length }, fold, hashtags, links };
}

// ---------- Tags ----------
export function tagsCharCount(tags) {
  return [...(tags || []).map(t => String(t).trim()).filter(Boolean).join(', ')].length;
}
export function normalizeTags(input) {
  const raw = Array.isArray(input) ? input : String(input || '').split(/[,\n]/);
  const seen = new Set(); const out = [];
  for (const item of raw) {
    const t = String(item).trim().replace(/^#/, '').replace(/\s+/g, ' ');
    const key = t.toLowerCase();
    if (t && !seen.has(key)) { seen.add(key); out.push(t); }
  }
  return out;
}
export function fitTags(tags, limit = Infinity) {
  const list = normalizeTags(tags);
  if (Number.isFinite(limit)) while (list.length && tagsCharCount(list) > limit) list.pop();
  return list;
}
export function analyzeTags(tags, ctx = {}) {
  const list = (tags || []).map((t) => String(t).trim()).filter(Boolean);
  const chars = tagsCharCount(list);
  const checks = [];
  checks.push(check('tags-length',list.length ? 'ok' : 'info',list.length + ' tags'));
  const lower = list.map((t) => t.toLowerCase());
  const dupes = lower.filter((t, i) => lower.indexOf(t) !== i);
  if (dupes.length) checks.push(check('tags-dupes', 'warn', `Duplicate tags: ${[...new Set(dupes)].join(', ')}`, ''));
  return { checks, stats: { count: list.length, chars } };
}

// ---------- Chapters ----------
export function analyzeChapters(chapters, durationSec) {
  const list = (chapters || []).filter((c) => c && c.t != null && isFinite(c.t));
  const checks = [];
  if (!list.length) return { checks: [check('ch-empty', 'info', 'No chapters')], stats: { count: 0 } };
  if (list.some(c => +c.t < 0)) checks.push(check('ch-negative','bad','Chapter times cannot be negative'));
  if (list.some((c,i) => i && +c.t <= +list[i-1].t)) checks.push(check('ch-order','bad','Timestamps must be in ascending order'));
  const dur = parseDuration(durationSec);
  if (dur != null && list.some(c => +c.t >= dur)) checks.push(check('ch-past-end','bad','Chapter starts outside the video'));
  const untitled = list.filter((c) => !String(c.title || '').trim());
  if (untitled.length) checks.push(check('ch-untitled', 'warn', `${untitled.length} chapter${untitled.length === 1 ? ' has' : 's have'} no title`, ''));
  if (!checks.some(c => c.level === 'bad')) checks.unshift(check('ch-valid','ok','Timestamps in order'));
  return { checks, stats: { count: list.length } };
}

// ---------- Thumbnail ----------
export function analyzeThumbnail(meta, ctx = {}) {
  if (!meta) return { checks: [check('th-empty', 'bad', 'Add a thumbnail', 'No thumbnail yet.')], stats: {} };
  const { w, h, bytes, type } = meta;
  const checks = [];
  if (w && h) {
    const f=videoFormat(ctx.videoFormat);
    const target=f.width/f.height;
    const match=Math.abs(w/h/target-1)<=0.01;
    const size=w+'×'+h;
    const small=f.id==='wide' ? w<1280||h<720 : f.id==='short' ? w<720||h<1280 : w<1080||h<1080;
    checks.push(check('th-res',small?'warn':'ok',size,small?'Try a larger PNG for sharper previews.':''));
    checks.push(check('th-ratio',match?'ok':'warn',match?f.ratio+' · '+f.shape:'This cover differs from your '+f.ratio+' video',
      match?'':'Use a '+f.ratio+' PNG to match the selected frame. Your original image is preserved.'));
  }
  if(bytes != null) checks.push(check('th-size','ok',(bytes/1048576).toFixed(2)+' MB'));
  return { checks, stats: { w, h, bytes, type } };
}

// ---------- Whole project ----------
export function activeThumbnail(project) {
  const list = project?.thumbnails || [];
  return list.find((t) => t.id === project.activeThumb) || list[0] || null;
}
/** Every title the project can show: the chosen one first, then the saved options and the AI's new ones. */
export function titleChoices(project) {
  const p = project || {};
  const ai = (p.suggestions || []).filter((s) => s.status === 'new' && s.kind === 'title' && typeof s.value === 'string').map((s) => s.value);
  return [...new Set([p.title, ...(p.titles || []).map((t) => t.text), ...ai].filter(Boolean))];
}
/**
 * A title picked to look at (Preview) counts only while it is still an option other than the chosen one; otherwise
 * null, so the card falls back to the chosen title (a deleted or used option must never stay on the card).
 */
export const lookableTitle = (project, title) => (title && title !== project?.title && titleChoices(project).includes(title) ? title : null);

/**
 * Combine the description and optional timestamps. The chapter list is inserted where the text says
 * {chapters}; otherwise above a closing line of hashtags, or at the end. Nothing is added when the text
 * already holds a chapter list.
 */
export function composeDescription(project) {
  const d = String(project?.description || '').trimEnd();
  const marker = /[ \t]*\{chapters\}[ \t]*/i;
  const planned = (project?.chapters || []).filter((c) => c && c.t != null);
  const withoutMarker = () => d.replace(marker, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  if (planned.length < LIMITS.chapterMinCount) return withoutMarker();
  const block = chaptersToText(planned);
  if (marker.test(d)) return d.replace(marker, () => block);
  if (parseChapters(d).length >= LIMITS.chapterMinCount) return d;
  const hashtags = /\n[ \t]*\n((?:[ \t]*#[\p{L}\p{N}_]+)+[ \t]*)$/u.exec(d);
  if (hashtags) return `${d.slice(0, hashtags.index)}\n\n${block}\n\n${hashtags[1].trim()}`;
  return d + (d ? '\n\n' : '') + block;
}

export function analyzeProject(project) {
  const p = project || {};
  const ctx = { videoFormat:p.videoFormat, keyword: p.idea?.keyword, thumbText: p.idea?.thumbText, chapters: p.chapters, durationSec: durationOf(p), title: p.title };
  const thumb = activeThumbnail(p);
  const result = {
    title: analyzeTitle(p.title, ctx),
    thumbnail: analyzeThumbnail(thumb, ctx),
    description: analyzeDescription(composeDescription(p), ctx),
    tags: analyzeTags(p.tags, ctx),
    chapters: analyzeChapters(p.chapters, durationOf(p)),
  };
  // Lines the creator typed that are not chapters yet are kept in the draft and reported, never dropped silently.
  const draft = typeof p.chaptersDraft === 'string' && JSON.stringify(parseChapters(p.chaptersDraft)) === JSON.stringify(p.chapters || []) ? p.chaptersDraft : '';
  const ignored = ignoredChapterLines(draft);
  if (ignored.length) result.chapters.checks.unshift(check('ch-ignored', 'bad', `${ignored.length} line${ignored.length === 1 ? ' is' : 's are'} not a chapter yet`, `Each line needs a time first, like "1:24 Title". Not understood: "${ignored[0].slice(0, 60)}"${ignored.length > 1 ? ' …' : ''}`));
  result.readiness = readiness(p, result);
  return result;
}

/** Progress on optional metadata. */
export function readiness(project, analysis) {
  const p = project || {}; const a = analysis || {};
  const bad = (part) => (a[part]?.checks || []).some((c) => c.level === 'bad');
  const manual = p.checklist || {};
  const items = [
    { id: 'title', step: 'package', label: 'Title written', done: !!String(p.title || '').trim() && !bad('title') },
    { id: 'thumbnail', step: 'package', label: 'Thumbnail added', done: !!(p.thumbnails || []).length && !bad('thumbnail') },
    { id: 'compared', step: 'preview', label: 'Preview reviewed', done: !!manual.previewed },
    { id: 'description', step: 'details', label: 'Description written', done: !!String(p.description || '').trim() && !bad('description') },
    { id: 'tags', step: 'details', label: 'Tags added', done: (p.tags || []).length > 0 && !bad('tags') },
    { id: 'chapters', step: 'details', label: 'Chapters valid (or skipped)', done: !!manual.noChapters || ((p.chapters || []).length >= 1 && !bad('chapters')) },
  ];
  const done = items.filter((i) => i.done).length;
  return { items, done, total: items.length, percent: Math.round((done / items.length) * 100) };
}
