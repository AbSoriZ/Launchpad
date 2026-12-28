// What the copy-and-paste "Ask AI" prompt says and how a pasted answer is read. Pure functions, no network:
// Launchpad never calls an AI service itself. Answers come from an agent the user connects (MCP) or pastes in.
import { formatDuration } from './format.mjs';
import { parseChapters, chaptersToText, normalizeTags } from './analyze.mjs';
import { TITLE_TASK, TAG_TASK } from './playbook.mjs';
import { scriptSections, durationOf, DEFAULT_WPM } from './duration.mjs';
import { spokenText } from './script.mjs';

export const ASK = {
  titles: { label: 'title options', kinds: ['title'], task: TITLE_TASK, format: 'One title per line, without numbering or commentary.' },
  description: { label: 'a description', kinds: ['description', 'hashtags'], task: 'Write a clear, accurate description for the intended audience.', format: 'Only the description text.' },
  tags: { label: 'tags', kinds: ['tags'], task: TAG_TASK, format: 'One line, tags separated by commas, nothing else.' },
  chapters: { label: 'chapters', kinds: ['chapters'], task: 'Identify chapter titles using available timestamps. Keep them in chronological order.', format: 'One per line: m:ss Title' },
  thumbnail_text: { label: 'thumbnail text ideas', kinds: ['thumbnail_text', 'thumbnail_concept'], task: 'Suggest brief cover text options that fit the project.', format: 'One per line. No numbering.' },
  thumbnail_review: { label: 'a thumbnail critique', kinds: [], feedback: true, target: 'thumbnail', task: 'Review the attached image for clarity, contrast and readability at different sizes.', format: 'A rating from 1 to 10 first (as "7/10"), then concrete suggestions.' },
  package_review: { label: 'a title + thumbnail critique', kinds: [], feedback: true, target: 'package', task: 'Review the title and cover together for clarity and relevance to the project.', format: 'A rating from 1 to 10 first (as "7/10"), then concrete suggestions.' },
  ideas: { label: 'ideas and angles', kinds: ['idea', 'keyword'], task: 'Suggest ideas that suit the project and its audience.', format: 'One per line.' },
};

/**
 * Tags replace the current ones, unless the request note asks to add a few more.
 */
export function tagMode(note) {
  const n = String(note || '');
  return /\b(add|append|keep (?:my|the|current|existing))\b|\b(?:a few|some|\d+) more\b|\bmore tags\b/i.test(n) && !/\breplace\b/i.test(n) ? 'add' : 'replace';
}
// ---------- the near-instant prompt (MCP sampling or the responder session) ----------

// Launchpad writes one short, fixed prompt per kind with only what that kind needs, so the AI that answers reads
// nothing else: the title and angle, a digest of the script, the channel's voice and
// the answer format. The digest is cached and made again only when the script changes.

/** Which model to ask a client for. null = ask the creator. */
export function modelFamily(client, chosen = {}) {
  const n = String(client || '');
  if (/claude|anthropic/i.test(n)) return 'sonnet';
  if (/openai|codex|chatgpt|\bgpt/i.test(n)) return 'luna';
  return chosen[n] || null;
}
const FAST_TOKENS = { titles: 900, description: 1000, tags: 500, chapters: 700, thumbnail_text: 300, thumbnail_review: 700, package_review: 700, ideas: 600 };
const digests = new Map();
const hashOf = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36) + ':' + s.length; };
/**
 * A script in a few hundred words: the hook (its opening lines), then each section at its estimated start with its
 * first spoken line. Times come from the spoken words at `wpm` plus any timed pauses. These are estimates.
 */
export function scriptDigest(text, wpm = DEFAULT_WPM, max = 3600) {
  const src = String(text || '').replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  if (!src.trim()) return '';
  const key = hashOf(src) + '@' + wpm;
  if (digests.has(key)) return digests.get(key);
  const { sections } = scriptSections(src);
  const cut = (t, n) => (t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t);
  const out = [];
  if (sections.length) out.push(`Hook: ${cut(sections[0].first, 420)}`);
  let at = 0;
  for (const s of sections) {
    out.push(`~${formatDuration(Math.round(at))} ${s.title || 'Narration'}${s.first ? `: ${cut(s.first, 170)}` : ''}`);
    at += (s.words / wpm) * 60 + s.playSec;
  }
  let digest = out.join('\n');
  if (digest.length > max) digest = digest.slice(0, max).replace(/\n[^\n]*$/, '') + '\n…';
  if (digests.size > 50) digests.clear();
  digests.set(key, digest);
  return digest;
}
/**
 * The whole narration as it is spoken, for the kinds that need what the video actually says: each narration section under its heading with its
 * estimated start, its spoken paragraphs only (no cue lines, picture notes, headers or
 * "# NOT SPOKEN"). Capped at `max` characters so a runaway file cannot flood a prompt.
 */
const spokenCache = new Map();
export function spokenScript(text, wpm = DEFAULT_WPM, max = 80000) {
  const src = String(text || '').replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  if (!src.trim()) return '';
  const key = hashOf(src) + '@' + wpm;
  if (spokenCache.has(key)) return spokenCache.get(key);
  const { doc, outline: ol, sections } = scriptSections(src);
  const out = [];
  let at = 0;
  ol.sections.forEach((sec, i) => {
    const paras = sec.blocks.map((k) => doc.blocks[k]).filter((b) => b.type === 'para').map((b) => spokenText(b.text.replace(/\(([^()]*~\s*\d[^()]*)\)/g, ' '))).filter(Boolean);   // (pause ~2 s) is not spoken
    if (paras.length) out.push(`## ~${formatDuration(Math.round(at))} ${sec.title || 'Narration'}\n${paras.join('\n\n')}`);
    at += (sections[i].words / wpm) * 60 + sections[i].playSec;
  });
  let full = out.join('\n\n');
  if (full.length > max) full = full.slice(0, max).replace(/\s+\S*$/, '') + ' …';
  if (spokenCache.size > 20) spokenCache.clear();
  spokenCache.set(key, full);
  return full;
}
export const FULL_SCRIPT_KINDS = ['description', 'chapters', 'package_review'];

/**
 * The near-instant prompt for one kind: { system, text, maxTokens }. `ctx.ownTitles` = the channel's own video
 * titles (its voice), `ctx.wpm` = the channel's pace for the digest's times, `ctx.tagMode` = 'replace' | 'add'.
 */
export function fastPrompt(p, channel, kind, note, ctx = {}) {
  const a = ASK[kind];
  if (!a) return null;
  const idea = p.idea || {}, sec = durationOf(p), est = p.durationSec == null && sec != null;
  const had = [...new Set((p.titles || []).map((t) => t.text))].filter((t) => t && t !== p.title).slice(0, 20);
  const full = FULL_SCRIPT_KINDS.includes(kind) ? spokenScript(p.script?.text, ctx.wpm || DEFAULT_WPM) : '';
  const digest = full || kind === 'thumbnail_review' ? '' : scriptDigest(p.script?.text, ctx.wpm || DEFAULT_WPM);
  const own = (ctx.ownTitles || []).filter(Boolean).slice(0, 6);
  const mode = kind === 'tags' ? ctx.tagMode || tagMode(note) : null;
  const tagTask = mode === 'add'
    ? `Suggest additional descriptive tags. Avoid repeating the existing tags (${(p.tags || []).join(', ')}).`
    : TAG_TASK;
  const parts = [
    channel?.name && `Profile: ${channel.name}`, `Language: ${p.language || 'en'}`,
    p.title && `Working title: ${p.title}`, idea.topic && `About: ${idea.topic}`, idea.angle && `Angle: ${idea.angle}`, idea.keyword && `Main search phrase: ${idea.keyword}`, idea.audience && `Audience: ${idea.audience}`,
    idea.thumbText && `Text on the thumbnail: ${idea.thumbText}`, sec != null && `Length: ${formatDuration(sec)}${est ? ' (estimated from the script)' : ''}`,
    own.length && `Example titles from this profile:\n${own.map((t) => `- ${t}`).join('\n')}`,
    idea.notes && `Creator's notes: ${String(idea.notes).slice(0, 400)}`,
    kind === 'titles' && had.length && `Already on the list (do not repeat or reword):\n${had.map((t) => `- ${t}`).join('\n')}`,
    kind === 'description' && (p.chapters || []).length > 0 && 'Chapters are added below the description automatically: do not write them.',
    digest && `Script digest (times are estimates):\n${digest}`,
    full && `The full script as spoken, section by section (start times are estimates):\n${full}`,
    `Task: ${kind === 'tags' ? tagTask : a.task}`,
    note && `Extra instruction from the creator: ${note}`,
    `Answer format: ${a.format}`,
  ];
  return {
    system: 'You help prepare a video project. Use only what this message gives you. Answer with exactly the requested format and nothing else: no greeting, no explanation, no markdown.',
    text: parts.filter(Boolean).join('\n\n'), maxTokens: FAST_TOKENS[kind] || 800, tagMode: mode,
  };
}

/** The whole question for one kind of help, built from a project (and its channel, when it has one). */
export function buildPrompt(p, channel, kind, note) {
  const a = ASK[kind];
  const SCRIPT_MAX = 14000;
  const had = [...new Set([...(p.titles || []).map((t) => t.text), ...(p.suggestions || []).filter((s) => s.status === 'new' && s.kind === 'title').map((s) => s.value)])].filter((t) => t !== p.title).slice(0, 40);
  const script = String(p.script?.text || '').replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();   // without a front-matter block
  const idea = p.idea || {}, description = String(p.description || '').trim();
  return [
    'You are helping with a video project.',
    channel && `Profile: ${channel.name}.`, `Language: ${p.language}.`,
    idea.topic && `What the video is about: ${idea.topic}`, idea.keyword && `Main search phrase: ${idea.keyword}`, idea.audience && `Audience: ${idea.audience}`, idea.angle && `Angle: ${idea.angle}`,
    p.title && `Current title: ${p.title}`, idea.thumbText && `Text on the thumbnail: ${idea.thumbText}`,
    kind === 'titles' && had.length && `Title options already on the list (write new ones with other angles, do not repeat or reword these):\n${had.map((t) => `- ${t}`).join('\n')}`,
    durationOf(p) && `Video length: ${formatDuration(durationOf(p))}${p.durationSec == null ? ' (estimated from the script)' : ''}`,
    kind !== 'description' && description && `Current description (for context):\n${description.slice(0, 700)}${description.length > 700 ? ' …' : ''}`,
    kind === 'description' && (p.chapters || []).length > 0 && `Chapters (added to the description automatically, do not write them):\n${chaptersToText(p.chapters)}`,
    // The script itself, so every answer matches the video. Working notes at its top are named so the AI skips them.
    script && `Script of the video${script.length > SCRIPT_MAX ? ` (the first ${SCRIPT_MAX.toLocaleString('en-US')} of ${script.length.toLocaleString('en-US')} characters)` : ''}. It may start with working notes or a header; ignore those and use the narration:\n${script.slice(0, SCRIPT_MAX)}${script.length > SCRIPT_MAX ? ' …' : ''}`,
  ].filter(Boolean).concat('', `Task: ${a.task}`, note ? `Extra instruction: ${note}` : [], `Answer format: ${a.format}`).join('\n');
}

/** What a chat AI adds around its answer: "Sure! Here are some options:", "Let me know if…". */
const CHATTER = /^(?:sure|certainly|of course|absolutely|great|okay|ok|here(?:'s| is| are)|below (?:is|are)|these (?:are|titles|options|tags)|i (?:hope|have|can|would|'ve|'d)|hope (?:this|these)|let me know|feel free|would you like|which (?:one|of these)|want me to|if you(?:'d| would) like|note:|tip:)\b/i;
/** A line of a chat answer as plain text: no list marker, markdown emphasis, code ticks or wrapping quotes. */
const plainLine = (l) => l.replace(/^\s*(?:[-*•–]|\d+[.)]|#{1,6})\s+/, '').replace(/(\*\*|__|`)(.+?)\1/g, '$2').replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s).,!?:;])/g, '$1$2').replace(/^\s*\*\*|\*\*\s*$/g, '').trim().replace(/^["“”'«](.*)["“”'»]$/, '$1').trim();

/** An AI's answer as groups of options: [{ kind, items }]. Chat filler and markdown are dropped. */
export function parseAnswer(kind, text) {
  const body = String(text || '').replace(/^\s*```[a-z]*\s*\n?|\n?```\s*$/gi, '').trim();   // an answer wrapped in a code block
  const rows = body.split(/\r?\n/).map(plainLine).filter(Boolean);
  const answer = rows.filter((l) => !CHATTER.test(l) && !/:$/.test(l));
  if (kind === 'description') {
    // Keep the text as written; only an opening "Here is the description:" and a closing offer are removed.
    const paras = body.split(/\n\s*\n/);
    if (paras.length > 1 && /:\s*$/.test(paras[0].trim()) && paras[0].trim().length < 120) paras.shift();
    if (paras.length > 1 && CHATTER.test(plainLine(paras[paras.length - 1]))) paras.pop();
    return [{ kind: 'description', items: [paras.join('\n\n').trim()] }];
  }
  if (kind === 'tags') return [{ kind: 'tags', items: [normalizeTags(answer.join(', '))] }];
  if (kind === 'chapters') return [{ kind: 'chapters', items: [parseChapters(body).map((c) => ({ time: formatDuration(c.t), title: plainLine(c.title) }))] }];
  if (kind === 'titles') return [{ kind: 'title', items: answer }];
  return [{ kind: ASK[kind].kinds[0], items: answer.filter((l) => l.length <= 400) }];
}

/** The "7/10" of a critique, or null when it gives none between 1 and 10. */
export function ratingOf(text) {
  const found = /(\d{1,2}(?:\.\d)?)\s*\/\s*10/.exec(String(text || ''));
  return found && Number(found[1]) >= 1 && Number(found[1]) <= 10 ? Number(found[1]) : null;
}
