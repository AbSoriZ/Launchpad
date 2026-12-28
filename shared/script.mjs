// A video script (Markdown) as blocks that keep their exact source text. An edit replaces one block's text and the
// file is rebuilt from the untouched source around it, so nothing else in the file changes (line endings included).
// Also: the parts of a project script (title, draft header, narration sections, production notes), the spoken word
// count and a line diff for the Versions panel. Used by the browser, the server and the tests alike.

export const WPM = 150;   // the reading-copy estimate; the voice sets the real timing
export const LOOP_RE = /\*\s*([⟳✓])\s*([A-Z]\d+)\s*\*/gu;   // Optional paired markers.
export const NOTE_RE = /\[((?:[^[\]]|\[[^\]]*\])*)\](?!\()/g;          // [VERIFY ...], [PICTURE: ...]: not spoken (a [link](url) is not a note)

const HEADING = /^#{1,6}\s/;
const FENCE = /^\s*(```|~~~)/;
const blankLine = (s) => !s.trim();

function classify(lines) {
  const first = lines[0];
  if (/^\s*\|/.test(first) && lines.length > 1 && /^\s*\|?[\s:\-|]+\|[\s:\-|]*$/.test(lines[1])) return 'table';
  if (/^\s*>/.test(first)) return 'quote';
  if (/^\s*([-*+]|\d+[.)])\s/.test(first)) return 'list';
  if (lines.length === 1 && /^\s*([-*_])(\s*\1){2,}\s*$/.test(first)) return 'hr';
  if (/^\s*<!--/.test(first)) return 'comment';
  if (lines.every((l) => /^\s*\[.*\]\s*$/.test(l))) return 'cue';
  return 'para';
}

/**
 * Splits a script into blocks: a heading line, a fenced code block, or a run of non-blank lines (paragraph, cue
 * lines, list, table, quote). Each block keeps `raw` (its exact source) and `sep` (the exact text up to the next
 * block); `lead` is whatever comes before the first block. lead + Σ(raw + sep) is the original text, always.
 */
export function parseScript(text) {
  const src = String(text ?? '');
  const lines = [];
  for (let pos = 0; ;) {
    const nl = src.indexOf('\n', pos), end = nl < 0 ? src.length : nl;
    const cEnd = end > pos && src[end - 1] === '\r' ? end - 1 : end;
    lines.push({ start: pos, end: cEnd, text: src.slice(pos, cEnd) });
    if (nl < 0) break;
    pos = nl + 1;
  }
  const crlf = (src.match(/\r\n/g) || []).length, lf = (src.match(/\n/g) || []).length;
  const eol = crlf && crlf >= lf - crlf ? '\r\n' : '\n';
  const spans = [];
  for (let i = 0; i < lines.length;) {
    if (blankLine(lines[i].text)) { i++; continue; }
    const first = lines[i].text;
    let j = i + 1, type, level = 0;
    if (FENCE.test(first)) {
      const mark = first.trim().slice(0, 3);
      while (j < lines.length && !lines[j].text.trim().startsWith(mark)) j++;
      if (j < lines.length) j++;
      type = 'code';
    } else if (HEADING.test(first)) {
      type = 'heading'; level = /^#+/.exec(first)[0].length;
    } else {
      while (j < lines.length && !blankLine(lines[j].text) && !HEADING.test(lines[j].text) && !FENCE.test(lines[j].text)) j++;
      type = classify(lines.slice(i, j).map((l) => l.text));
    }
    spans.push({ start: lines[i].start, end: lines[j - 1].end, type, level });
    i = j;
  }
  const blocks = spans.map((s, k) => {
    const raw = src.slice(s.start, s.end);
    return { i: k, type: s.type, level: s.level, raw, text: raw.replace(/\r\n/g, '\n'), sep: src.slice(s.end, k + 1 < spans.length ? spans[k + 1].start : src.length) };
  });
  return { eol, lead: src.slice(0, spans.length ? spans[0].start : src.length), blocks };
}

export const rebuild = (doc) => doc.lead + doc.blocks.map((b) => b.raw + b.sep).join('');

/** The block's text as typed in an editor box: LF line ends, no blank lines around it. */
export const cleanEdit = (value) => String(value ?? '').replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '');

/**
 * The whole text with block i replaced by `value` (as typed, LF line ends; written with the file's own line ends).
 * Only that block's source changes. An empty value removes the block; a blank line inside it makes two blocks.
 */
export function replaceBlock(doc, i, value) {
  const raw = cleanEdit(value).replace(/\n/g, doc.eol);
  const parts = doc.blocks.map((b, k) => (k === i ? { raw, sep: b.sep } : b));
  if (!raw && parts.length) {
    if (i === parts.length - 1 && i > 0) parts[i - 1] = { ...parts[i - 1], sep: doc.blocks[i].sep };   // the file's own ending stays
    parts.splice(i, 1);
  }
  return doc.lead + parts.map((b) => b.raw + b.sep).join('');
}

export const headingText = (b) => b.text.replace(/^#+\s+/, '').replace(/\s+#+\s*$/, '').trim();

/** The narration of a paragraph: loop tags and [notes] removed. */
export const spokenText = (s) => String(s).replace(LOOP_RE, ' ').replace(NOTE_RE, ' ').replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
export const countWords = (s) => (String(s).match(/[\p{L}\p{N}_'’]+(?:[-–][\p{L}\p{N}_'’]+)*/gu) || []).length;

/**
 * The parts of a project script, as the reading copy shows them: the title (first # heading), the draft header
 * (before the first ## section), "How to read" (a ## section of that name), the narration sections, and everything
 * from "# NOT SPOKEN" on. A script without ## sections is all narration. Words count spoken paragraphs only.
 */
export function outline(doc) {
  const B = doc.blocks;
  const isH = (b, lvl) => b.type === 'heading' && b.level === lvl;
  let end = B.findIndex((b) => isH(b, 1) && /^not spoken\b/i.test(headingText(b)));
  if (end < 0) end = B.length;
  const titleIdx = B.findIndex((b, k) => k < end && isH(b, 1));
  const firstH2 = B.findIndex((b, k) => k < end && isH(b, 2));
  const header = [], notes = [], sections = [];
  for (let k = 0; k < B.length; k++) {
    if (k === titleIdx) continue;
    if (k >= end) { notes.push(k); continue; }
    if (firstH2 < 0) { if (!sections.length) sections.push({ title: null, head: null, blocks: [], howto: false }); sections[0].blocks.push(k); continue; }
    if (k < firstH2) { header.push(k); continue; }
    if (isH(B[k], 2)) { const title = headingText(B[k]); sections.push({ title, head: k, blocks: [], howto: /^how to read/i.test(title) }); continue; }
    sections[sections.length - 1].blocks.push(k);
  }
  const spoken = sections.filter((s) => !s.howto);
  let words = 0;
  for (const s of spoken) for (const k of s.blocks) if (B[k].type === 'para') words += countWords(spokenText(B[k].text));
  // Use the first bold phrase or first line as the draft status.
  const headText = header.map((k) => B[k].text).join('\n');
  const bold = /\*\*(Draft[^*]*?)\*\*/i.exec(headText) || /\*\*([^*]+)\*\*/.exec(headText);
  const status = bold ? bold[1].split(':')[0].trim() : (headText.split('\n').map((l) => l.replace(/^\s*>\s?/, '').replace(/[*_`]/g, '').trim()).find(Boolean) || '').slice(0, 140);
  return { title: titleIdx >= 0 ? headingText(B[titleIdx]) : null, titleIdx, header, howto: sections.filter((s) => s.howto), sections: spoken, notes, notSpokenIdx: end < B.length ? end : -1, words, minutes: words / WPM, status };
}

/** "VERIFY" and "RESEARCH" notes are styled apart from picture and other cues. */
export const noteKind = (body) => (/^\s*VERIFY/i.test(body) ? 'verify' : /^\s*RESEARCH/i.test(body) ? 'research' : 'other');

// ---------- the reading page (Script step) ----------
/**
 * The blocks of a script with their character offsets (from/to of the block's own text) and the part each belongs
 * to: 'title', 'spoken' (the narration sections) or 'notes' (draft header, "How to read" and everything from
 * "# NOT SPOKEN" on, which the reading page folds under Production notes). The live page places, locks and flashes
 * blocks by these offsets.
 */
export function scriptLayout(text) {
  const src = String(text ?? '');
  const doc = parseScript(src);
  let pos = doc.lead.length;
  const blocks = doc.blocks.map((b) => { const from = pos, to = from + b.raw.length; pos = to + b.sep.length; return { i: b.i, type: b.type, level: b.level, from, to, text: b.text, raw: b.raw, sep: b.sep }; });
  const ol = outline(doc);
  const zone = blocks.map(() => 'spoken');
  if (ol.titleIdx >= 0) zone[ol.titleIdx] = 'title';
  for (const k of [...ol.header, ...ol.notes, ...ol.howto.flatMap((s) => [s.head, ...s.blocks])]) if (k != null) zone[k] = 'notes';
  return { length: src.length, doc, blocks, zone, outline: ol };
}

// ---------- picture notes go with their paragraph ----------

// A visual cue belongs to the spoken paragraph above it, through the cue-line blocks under it, up to the next block that is not
// cue lines (the next paragraph, a heading). Deleting the paragraph deletes them in the same edit; editing it does not.
export const CUE_LINE_RE = /^\s*\[\s*(?:(?:PICTURE(?:\s+GAP)?|VISUAL|IMAGE|CLIP)\s*:|(?:\w+\s+){0,2}(?:PLAY|BREAK)\b)/i;

/** The lines of a layout block with their offsets in the whole text: { text, from, to (end of the text), end (after the line ending) }. */
function linesOf(b) {
  const out = [], parts = b.raw.split(/(\r?\n)/);
  for (let i = 0, pos = b.from; i < parts.length; i += 2) {
    const text = parts[i], eol = parts[i + 1] || '';
    out.push({ text, from: pos, to: pos + text.length, end: pos + text.length + eol.length });
    pos += text.length + eol.length;
  }
  return out;
}
/** The cue lines owned by block k when it is a spoken paragraph: [{ j (their block), text, from, to, end }]. `skip(block)` leaves a block out (one someone has open). */
export function ownedCues(L, k, { skip = () => false } = {}) {
  const B = L.blocks, out = [];
  if (B[k]?.type !== 'para' || L.zone[k] !== 'spoken') return out;
  for (let j = k + 1; j < B.length && B[j].type === 'cue' && L.zone[j] === 'spoken'; j++) {
    if (skip(B[j])) continue;
    for (const ln of linesOf(B[j])) if (CUE_LINE_RE.test(ln.text)) out.push({ j, ...ln });
  }
  return out;
}
/**
 * What to delete to remove block k of a script together with the cue lines it owns: character ranges [{ from, to }],
 * last first, so they can be deleted one after another. A block left with nothing goes with its blank lines (the
 * file's own ending stays); a cue block that also holds other lines ([VERIFY …]) keeps those.
 */
export function paragraphDeletion(text, k, opts = {}) {
  const L = scriptLayout(text), B = L.blocks, ranges = [];
  if (!B[k]) return { ranges, cues: 0 };
  const cues = ownedCues(L, k, opts), gone = new Set([k]), byBlock = new Map();
  for (const c of cues) { if (!byBlock.has(c.j)) byBlock.set(c.j, []); byBlock.get(c.j).push(c); }
  for (const [j, owned] of byBlock) {
    const lines = linesOf(B[j]);
    if (owned.length === lines.length) { gone.add(j); continue; }
    const drop = new Set(owned.map((c) => c.from));
    for (let a = 0; a < lines.length; a++) {   // runs of dropped lines; a run that ends the block takes the line ending before it
      if (!drop.has(lines[a].from)) continue;
      let c = a; while (c + 1 < lines.length && drop.has(lines[c + 1].from)) c++;
      ranges.push(c + 1 < lines.length ? { from: lines[a].from, to: lines[c].end } : { from: lines[a - 1].to, to: lines[c].to });
      a = c;
    }
  }
  const ids = [...gone].sort((x, y) => x - y);
  for (let a = 0; a < ids.length; a++) {   // runs of whole blocks, each with its blank lines
    let c = a; while (c + 1 < ids.length && ids[c + 1] === ids[c] + 1) c++;
    const first = ids[a], last = ids[c];
    ranges.push(last + 1 < B.length ? { from: B[first].from, to: B[last + 1].from } : first > 0 ? { from: B[first - 1].to, to: B[last].to } : { from: B[first].from, to: B[last].to });
    a = c;
  }
  return { ranges: ranges.sort((x, y) => y.from - x.from), cues: cues.length };
}
/**
 * True when a box's new text deletes the paragraph it held: nothing left, or no spoken words left and only cue
 * lines the paragraph already had (its words selected and deleted, the cues under them left in the box).
 */
export function removesParagraph(original, value) {
  const v = String(value ?? '').trim();
  if (!v) return true;
  if (!countWords(spokenText(original))) return false;
  const had = new Set(String(original).split(/\r?\n/).map((l) => l.trim()));
  return v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).every((l) => CUE_LINE_RE.test(l) && had.has(l));
}

// Markdown to HTML: the reading copy's subset; the file itself is never rebuilt from this. "Script only" hides what
// carries the classes sc-chip, sc-mark, sc-note (and cue blocks and the production notes) with CSS.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function inline(text) {
  const codes = [];
  let t = String(text).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  t = esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(?<!["=>])(https?:\/\/[^\s<)]+[^\s<).,;])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[+i])}</code>`);
}
const chipHtml = ([g, l]) => `<span class="sc-chip ${g === '⟳' ? 'open' : 'pay'}" title="${g === '⟳' ? 'Opens' : 'Closes'} marker ${l} (not spoken)">${g} ${l}</span>`;
const noteHtml = (body, n) => `<aside class="sc-note ${noteKind(body)}">${n ? `<b class="sc-n">${n}</b>` : ''}${inline(body)}</aside>`;
/** A spoken paragraph: loop tags become small chips where they stand; [notes] become side notes under it, numbered in the text. */
function spokenHtml(text) {
  const chips = [], notes = [];
  const t = text.replace(/\n/g, ' ')
    .replace(LOOP_RE, (_, g, l) => { chips.push([g, l]); return `\u0001${chips.length - 1}\u0001`; })
    .replace(NOTE_RE, (_, body) => { notes.push(body.trim()); return `\u0002${notes.length - 1}\u0002`; });
  const words = t.replace(/\u0001\d+\u0001|\u0002\d+\u0002/g, '').trim();
  const html = inline(t).replace(/\u0001(\d+)\u0001/g, (_, n) => chipHtml(chips[+n])).replace(/\u0002(\d+)\u0002/g, (_, n) => `<sup class="sc-mark ${noteKind(notes[+n])}">${+n + 1}</sup>`);
  return (words || chips.length ? `<p class="sp">${html}</p>` : '') + notes.map((body, n) => noteHtml(body, words ? n + 1 : null)).join('');
}
function listHtml(lines) {
  const items = [];
  for (const l of lines) {
    const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
    if (m) items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text: m[3] });
    else if (items.length) items[items.length - 1].text += ' ' + l.trim();
  }
  let out = '';
  const stack = [];
  for (const it of items) {
    while (stack.length && it.indent < stack[stack.length - 1].indent) out += `</li></${stack.pop().tag}>`;
    const top = stack[stack.length - 1];
    if (!top || it.indent > top.indent) { const tag = it.ordered ? 'ol' : 'ul'; stack.push({ indent: it.indent, tag }); out += `<${tag}><li>`; } else out += '</li><li>';
    out += inline(it.text);
  }
  while (stack.length) out += `</li></${stack.pop().tag}>`;
  return out;
}
function tableHtml(lines) {
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
  const head = cells(lines[0]);
  return `<div class="sc-tw"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${lines.slice(2).map((l) => `<tr>${cells(l).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function genericHtml(b) {
  const lines = b.text.split('\n');
  switch (b.type) {
    case 'heading': return `<h4>${inline(headingText(b))}</h4>`;
    case 'list': return listHtml(lines);
    case 'table': return tableHtml(lines);
    case 'quote': return `<blockquote>${parseScript(lines.map((l) => l.replace(/^\s*>\s?/, '')).join('\n')).blocks.map(genericHtml).join('')}</blockquote>`;
    case 'code': return `<pre>${esc(lines.filter((l, i) => !((i === 0 || i === lines.length - 1) && /^\s*(```|~~~)/.test(l))).join('\n'))}</pre>`;
    case 'hr': return '<hr>';
    case 'comment': return `<pre class="sc-comment">${esc(b.text)}</pre>`;
    case 'cue': return lines.map((l) => `<p>${inline(l.trim())}</p>`).join('');
    default: return `<p>${inline(lines.map((l) => l.trim()).join(' '))}</p>`;
  }
}
/** One block of the reading page as HTML. zone: 'title' | 'spoken' | 'notes' (scriptLayout). */
export function blockHtml(b, zone) {
  if (b.type === 'heading') {
    const t = inline(headingText(b));
    if (zone === 'title') return `<h1 class="sc-title">${t}</h1>`;
    if (zone === 'spoken') return b.level <= 2 ? `<h2>${t}</h2>` : `<h3>${t}</h3>`;
    return b.level <= 1 ? `<h2 class="sc-nh">${t}</h2>` : b.level === 2 ? `<h3>${t}</h3>` : `<h4>${t}</h4>`;
  }
  if (zone === 'spoken' && b.type === 'para') return spokenHtml(b.text);
  if (zone === 'spoken' && b.type === 'cue') return b.text.split('\n').map((l) => noteHtml(l.trim().replace(/^\[/, '').replace(/\]$/, ''), null)).join('');
  return genericHtml(b);
}
// ---------- diff ----------
function lcsOps(a, b, eq = (x, y) => x === y) {
  const n = a.length, m = b.length, W = m + 1;
  const T = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i * W + j] = eq(a[i], b[j]) ? T[(i + 1) * W + j + 1] + 1 : Math.max(T[(i + 1) * W + j], T[i * W + j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (eq(a[i], b[j])) { ops.push({ t: '=', a: a[i], b: b[j] }); i++; j++; }
    else if (T[(i + 1) * W + j] >= T[i * W + j + 1]) ops.push({ t: '-', a: a[i++] });
    else ops.push({ t: '+', b: b[j++] });
  }
  while (i < n) ops.push({ t: '-', a: a[i++] });
  while (j < m) ops.push({ t: '+', b: b[j++] });
  return ops;
}
/**
 * Line diff of two texts: [{t:'='|'-'|'+', a?, b?}], '-' only in the first text, '+' only in the second. The common
 * start and end are matched first; a middle too large to compare line by line comes back as removed then added.
 */
export function lineDiff(oldText, newText, maxCells = 4e6) {
  const a = String(oldText ?? '').replace(/\r\n?/g, '\n').split('\n'), b = String(newText ?? '').replace(/\r\n?/g, '\n').split('\n');
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const head = a.slice(0, s).map((l) => ({ t: '=', a: l, b: l })), tail = a.slice(a.length - e).map((l) => ({ t: '=', a: l, b: l }));
  const ma = a.slice(s, a.length - e), mb = b.slice(s, b.length - e);
  const mid = (ma.length + 1) * (mb.length + 1) <= maxCells ? lcsOps(ma, mb) : [...ma.map((l) => ({ t: '-', a: l })), ...mb.map((l) => ({ t: '+', b: l }))];
  return [...head, ...mid, ...tail];
}
/** Word-level diff of one changed line: [{t, s}] with t '=', '-' or '+'. Null when the line is too long to compare. */
export function wordDiff(oldLine, newLine, maxCells = 3e5) {
  const a = String(oldLine).split(/(\s+)/).filter(Boolean), b = String(newLine).split(/(\s+)/).filter(Boolean);
  if ((a.length + 1) * (b.length + 1) > maxCells) return null;
  const out = [];
  for (const op of lcsOps(a, b)) {
    const t = op.t, s = t === '+' ? op.b : op.a;
    if (out.length && out[out.length - 1].t === t) out[out.length - 1].s += s; else out.push({ t, s });
  }
  return out;
}
