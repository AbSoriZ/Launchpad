// Independent views of the open project.
import { h, mount, icon, btn, toast, dialog, popover, field, segmented, checksList, autoGrow, copyText, download, debounce, timeAgo, confirmDialog } from './ui.js';
import { S, api, attempt, act, patch, savePrefs, setTheme, channelOf, thumbUrl, draftVideo, comparisonVideos, searchYouTube, orderedVideos, saveOrder, reshuffle, channelCard, addThumbnailFiles } from './state.js';
import { aiDialog, go, channelMenu, renderNav, settingsDialog, builtinProblem } from './app.js';
import { compareManager } from './compare.js';
import { scriptStep } from './script.js';
import { responderHint } from './ai-help.js';
import { exportCard } from './export.js';
import { videoStep } from './editor.js';
import { renderPreview, renderCard, measureTitle, DEVICES, SURFACES } from './preview.js';
import { parseChapters, chaptersToText, composeDescription, normalizeTags, tagsCharCount, activeThumbnail, titleChoices, lookableTitle } from '/shared/analyze.mjs';
import { ASK, buildPrompt as buildAsk, parseAnswer, ratingOf } from '/shared/ask.mjs';
import { videoFormat, thumbRatio, formatDuration, parseDuration } from '/shared/format.mjs';
import { durationOf, estimateBasis } from '/shared/duration.mjs';
import { reorderVideos } from '/shared/order.mjs';

export const STEPS = [
  { id: 'idea', label: 'Idea', hint: 'Brief and references', kinds: ['idea', 'keyword'] },
  { id: 'script', label: 'Script', hint: 'Read and edit it', kinds: [] },
  { id: 'video', label: 'Video', hint: 'Watch and edit it', kinds: [] },
  { id: 'package', label: 'Title & thumbnail', hint: 'Title and cover options', kinds: ['title', 'thumbnail_text', 'thumbnail_concept'] },
  { id: 'preview', label: 'Preview', hint: 'On every screen', kinds: [] },
  { id: 'details', label: 'Details', hint: 'Description, tags, chapters', kinds: ['description', 'tags', 'chapters', 'hashtags'] },
  { id: 'publish', label: 'Publish', hint: 'Export and copy', kinds: [] },
];

let softFns = [];
/** Called after every local edit: refreshes counters, checks and live cards without rebuilding the inputs. */
export function softUpdate(keys) { for (const fn of softFns) fn(keys); }
export function renderStep(step) {
  softFns = []; previewHandles = []; previewRefresh = null;
  return ({ idea: ideaStep, script: scriptStep, video: videoStep, package: packageStep, preview: previewStep, details: detailsStep, publish: publishStep }[step] || packageStep)();
}
function rerenderStep() {
  const main = document.getElementById('main'); const y = main.scrollTop;
  // Put the page back exactly where it was, at once (the page scrolls smoothly otherwise, which showed as a jump),
  // and again once the parts drawn a frame later exist: a click on a switch must never move what is being looked at.
  const put = () => { main.style.scrollBehavior = 'auto'; main.scrollTop = y; main.style.scrollBehavior = ''; };
  mount(main, renderStep(S.step)); put();
  requestAnimationFrame(() => { put(); requestAnimationFrame(put); });
}

const page = (title, lead, ...content) => h('div.page', h('header.page-head', h('h1', title), lead && h('p.muted', lead)), content);
const card = (title, ...content) => h('section.card', title && h('h2', title), content);
const setIdea = (key, value) => patch({ idea: { ...S.project.idea, [key]: value } });
const textInput = (key, value, oninput, attrs = {}) => h('input', { type: 'text', value: value ?? '', dataset: { key }, oninput: (e) => oninput(e.target.value), ...attrs });
const textArea = (key, value, oninput, attrs = {}) => h('textarea', { value: value ?? '', dataset: { key }, oninput: (e) => oninput(e.target.value), ...attrs });
const counter = n => h('span.counter', n.toLocaleString() + (n === 1 ? ' character' : ' characters'));
/**
 * The video's length. A length typed by hand (m:ss or h:mm:ss) wins and is marked "set"; clearing it goes back to the estimate
 * from the script ("~34:10 est."), which follows the script as it changes. It feeds every preview card's timestamp,
 * the Publish card and the chapter checks. Saved when the box is left or on Enter, so nothing redraws while typing.
 */
function durationControl(key = 'duration') {
  const p = S.project, est = p.durationEst, set = p.durationSec != null;
  const commit = (e) => {
    const t = e.target.value.trim(), sec = t ? parseDuration(t) : null;
    if (t && sec == null) { toast('Type the length as m:ss or h:mm:ss, e.g. 34:10', 'info'); e.target.value = set ? formatDuration(p.durationSec) : ''; return; }
    if (sec !== (S.project.durationSec ?? null)) patch({ durationSec: sec });
  };
  const input = h('input.dur-input', { type: 'text', value: set ? formatDuration(p.durationSec) : '', dataset: { key }, placeholder: est ? `~${formatDuration(est.sec)} est.` : 'm:ss', 'aria-label': 'Video length',
    title: set ? `Set by hand. Clear it to go back to the estimate${est ? ` (~${formatDuration(est.sec)})` : ''}.` : est ? `${estimateBasis(est)} Type a length to set it by hand.` : 'No script to estimate from: type the length, e.g. 12:34',
    onchange: commit, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } });
  return h('span.dur-field' + (set ? '.set' : ''), h('span.dur-label', 'Length'), input,
    set ? h('span.dur-tag', { title: 'Set by hand' }, 'set') : est && h('span.dur-tag.est', { title: estimateBasis(est) }, 'est.'),
    set && h('button.icon-btn.dur-clear', { type: 'button', title: est ? `Clear: back to the estimate (~${formatDuration(est.sec)})` : 'Clear the length', 'aria-label': 'Clear the length', onclick: () => patch({ durationSec: null }) }, icon('x', 13)));
}
/** The length control with a label; for a video imported from a folder it can read the length from the finished file. */
function lengthField(hint, key = 'duration') {
  const p = S.project;
  const detect = async () => { const r = await act(() => api.post(`/api/projects/${p.id}/detect-length`)); if (r?.durationSec) toast(`Length read from the video file: ${formatDuration(r.durationSec)}`); };
  return h('div.field', h('div.row.tight', durationControl(key), p.source?.videoDir && btn(p.durationSec == null ? 'Read from the video file' : 'Read again', detect, { kind: 'ghost small', title: 'Reads the length of the finished video in this video\'s folder' })), hint && h('span.hint', hint));
}

// =====================================================================================================
// AI: ask, wait, accept
// =====================================================================================================
// What is asked and how a pasted answer is read lives in /shared/ask.mjs. Launchpad never calls an AI itself:
// an answer comes from an agent connected through MCP (S.app.mcp.agents lists who is reachable right now) or is pasted in.
const agents = () => S.app.mcp.agents || [];
const agentNames = () => { const n = [...new Set(agents().map((a) => a.name))]; return n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : n[0] || ''; };
const TELL = 'Answer my Launchpad requests.';
// Who answers a Generate click in seconds (lib/ai.mjs): a client that can sample, or a responder session waiting in
// wait_for_request. Without either, the request waits for an agent that is told to look (TELL), as before.
const fastAI = () => {
  const primary = S.app.mcp.ai?.builtin;
  if (primary?.use === 'chatgpt') return primary.ready ? {name:primary.label,model:primary.model,how:'builtin',plan:primary.plan} : null;
  const ai = S.app.mcp.ai || {};
  const s = (ai.samplers || []).find((x) => !x.busy) || (ai.samplers || [])[0];
  if (s) return { name: s.name, model: s.model, how: 'sampling' };
  const r = (ai.responders || [])[0];
  if (r) return { name: r.client, model: r.model, how: 'responder' };
  const b = ai.builtin || {};   // the built-in AI (lib/runner.mjs): the program signed in with a local account
  return b.use && b.use !== 'off' && b.ready ? { name: b.label, model: b.model.replace(/^opencode-go\//, ''), how: 'builtin', plan: b.plan } : null;
};
/** How to start the responder: "Copy responder prompt" and a small (i), shared with the editor (ai-help.js). */
const responderHelp = responderHint;
const buildPrompt = (kind, note) => buildAsk(S.project, channelOf(), kind, note);
const parsePasted = parseAnswer;

// "Ask AI for …" opens with one big Generate button, already focused. One click leaves the
// request for the connected agent; the waiting line under the button shows it until the answer lands.
function askMenu(anchor, kind, preset = '') {
  const a = ASK[kind], on = agents().length > 0, who = agentNames(), fast = fastAI();
  const note = h('textarea', { rows: 2, value: preset, placeholder: 'e.g. "more curiosity, under 50 characters"', 'aria-label': 'Notes for the AI (optional)' });
  popover(anchor, (close) => {
    const generate = btn(`Generate ${a.label}`, async () => {
      close();
      // the app hands the request out before it answers, so the project says who took it
      const p = await act(() => api.post(`/api/projects/${S.project.id}/requests`, { kind, prompt: note.value.trim() }));
      const r = p?.requests?.[p.requests.length - 1];
      const bp = builtinProblem();
      if (r) toast(r.by ? `Asked ${r.by}: the answer appears here in seconds` : bp ? `Asked. ${bp}` : r.needsModel ? `Pick the model ${r.needsModel} should use` : on ? `Asked ${who}. Tell it: "${TELL}"` : 'Asked. No AI can answer it right now.', r.by ? 'ok' : 'info');
    }, { kind: 'primary', ic: 'spark' });
    generate.classList.add('ask-go');
    if (!fast) generate.append(h('small.ask-none', 'Nobody can answer this right now'));
    requestAnimationFrame(() => generate.focus());
    return h('div.ask-pop',
      generate,
      fast ? h('small.muted', `${fast.name} answers in seconds${fast.how === 'sampling' ? ' (MCP sampling)' : fast.how === 'builtin' ? ` (built in, ${fast.plan})` : ' (your responder session)'}${fast.model ? `, on ${fast.model}` : ''}.`)
        : [builtinProblem() && h('div.no-ai', icon('warn', 15), h('span', builtinProblem(), ' ', h('button.link', { type: 'button', onclick: () => { close(); settingsDialog(); } }, 'Settings'))),responderHelp(), on && h('small.muted', `Or tell ${who}: "${TELL}"`),
          !on && h('div.no-ai', icon('warn', 15, 'No AI agent is connected through MCP: connect one, or copy and paste'), h('span', 'Choose an AI provider or connect an agent. ', h('button.link', { type: 'button', onclick: () => { close(); aiDialog(); } }, 'Connect one')))],
      h('details.ask-notes', { open: !!preset }, h('summary', 'Notes for the AI (optional)'), note),
      h('button.link.ask-alt', { type: 'button', onclick: () => { close(); chatDialog(kind, note.value.trim()); } }, icon('copy', 13), ' Or use any chat AI (copy and paste)'));
  });
}
/** The no-setup way: copy a ready prompt into any chat AI, paste its answer back, all in one dialog. */
function chatDialog(kind, note) {
  const a = ASK[kind], p = S.project, thumb = activeThumbnail(p);
  const prompt = buildPrompt(kind, note);
  const promptBox = h('textarea.mono', { rows: 8, readOnly: true, value: prompt, spellcheck: false, 'aria-label': 'Prompt to copy' });
  const answer = h('textarea', { rows: 7, placeholder: a.feedback ? 'Paste the critique here…' : `Paste the answer here…  (${a.format})`, 'aria-label': 'Answer to paste' });
  const save = async () => {
    const text = answer.value.trim();
    if (!text) return toast('Paste the answer first', 'info');
    if (a.feedback) {
      const rating = ratingOf(text);
      await act(() => api.post(`/api/projects/${p.id}/feedback`, { target: a.target, label: a.target === 'thumbnail' ? thumb?.label : '', rating, text, source: 'pasted' }), 'Critique saved');
    } else {
      for (const group of parsePasted(kind, text)) await act(() => api.post(`/api/projects/${p.id}/suggestions`, { ...group, source: 'pasted' }));
      toast('Added as options: accept the ones you like');
    }
    d.close();
  };
  const d = dialog({ title: `Get ${a.label} from any chat AI`, wide: true },
    h('ol.chat-steps',
      h('li', h('p', h('b', 'Copy this prompt'), ' and paste it into ChatGPT, Claude, Gemini or any other chat AI.', a.feedback && h('b', ' Attach your thumbnail image to the message too.')), promptBox,
        h('div.row', btn('Copy the prompt', () => copyText(prompt, 'Prompt copied'), { kind: 'primary', ic: 'copy' }),
          a.feedback && thumb && h('a.btn', { href: thumbUrl(p, thumb), download: thumb.name || thumb.file }, icon('download'), `Download thumbnail ${thumb.label} to attach`))),
      h('li', h('p', h('b', 'Paste its answer here.'), a.feedback ? ' It is saved next to your thumbnail.' : ' Each option is added for you to accept or dismiss.'), answer)),
    h('div.dialog-actions', h('span.spacer'), btn(a.feedback ? 'Save the critique' : 'Add as options', save, { kind: 'primary' })));
  requestAnimationFrame(() => { promptBox.setSelectionRange(0, 0); promptBox.scrollTop = 0; d.el.querySelector('.btn.primary')?.focus(); });
}

function suggestionCard(s) {
  const resolve = (action, msg) => act(() => api.post(`/api/projects/${S.project.id}/suggestions/${s.id}`, { action }), msg);
  let bodyEl, useLabel = 'Use';
  if (s.kind === 'tags') { const add = s.mode === 'add'; bodyEl = [h('p.sug-mode', add ? `Adds ${s.value.length} tag${s.value.length === 1 ? '' : 's'}` : 'Replaces your tags', h('span.counter', ` ${tagsCharCount(add ? [...S.project.tags, ...s.value] : s.value)} characters`)), h('div.chips', s.value.map((t) => h('span.chip.static', t)))]; useLabel = add ? 'Add these' : 'Use these'; }
  else if (s.kind === 'chapters') bodyEl = h('pre.sug-pre', chaptersToText(s.value));
  else if (s.kind === 'description') { bodyEl = h('details.sug-long', h('summary', s.value.slice(0, 180) + (s.value.length > 180 ? '…' : '')), h('pre.sug-pre', s.value)); useLabel = 'Use this'; }
  else bodyEl = h('p.sug-text', s.value, s.kind === 'title' && h('span.counter', ` ${[...s.value].length}`));
  if (['idea', 'thumbnail_concept'].includes(s.kind)) useLabel = 'Keep';
  return h('div.sug', h('div.sug-main', bodyEl, s.rationale && h('p.sug-why', s.rationale), h('small.muted', `${s.kind.replace('_', ' ')} · ${s.source}${s.model ? ` · ${s.model}` : ''} · ${timeAgo(s.createdAt)}`)),
    h('div.sug-actions', btn(useLabel, () => resolve('accept', 'Applied'), { kind: 'primary small' }),
      h('button.icon-btn', { type: 'button', title: 'Copy what the AI wrote', 'aria-label': 'Copy', onclick: () => copyText(s.kind === 'tags' ? s.value.join(', ') : s.kind === 'chapters' ? chaptersToText(s.value) : String(s.value)) }, icon('copy', 15)),
      h('button.icon-btn', { type: 'button', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => resolve('dismiss') }, icon('x', 15))));
}

/** Suggestions that are on screen have been looked at: they stop counting as new in the left panel and on the home page. */
function markSeen(list) {
  const ids = list.filter((s) => !s.seen).map((s) => s.id);
  if (!ids.length) return;
  for (const s of list) s.seen = true;
  api.post(`/api/projects/${S.project.id}/seen`, { ids }).catch(() => {});
  queueMicrotask(renderNav);
}

/**
 * A client that is neither Claude (asked for Sonnet) nor OpenAI (asked for Luna) is about to answer: the user picks its
 * model once; it is remembered per client and can be changed in Settings.
 */
function modelPicker(r) {
  const input = h('input', { type: 'text', placeholder: 'model name, e.g. gemini-2.5-flash', 'aria-label': `Model for ${r.needsModel}`, list: 'ai-model-names' });
  const save = () => { const m = input.value.trim(); if (!m) return toast('Type the model name first', 'info'); act(() => api.post('/api/ai/model', { client: r.needsModel, model: m }).then((st) => { S.app = st; return api.get('/api/projects/' + S.project.id); }), `${r.needsModel} will use ${m}`); };
  return h('div.waiting.pick-model', icon('spark', 16), h('div.grow', h('b', `Which model should ${r.needsModel} use?`), h('p.muted', 'Asked once for this app; change it later in Settings.'),
    h('div.row.tight', input, h('datalist', { id: 'ai-model-names' }, ['sonnet', 'opus', 'haiku', 'luna', ...Object.values(S.app.settings.aiModels || {})].filter((v, i, l) => l.indexOf(v) === i).map((v) => h('option', { value: v }))),
      btn('Use it', save, { kind: 'primary small' }))));
}
/** "Ask AI" button + waiting requests + new suggestions for one field. */
function aiBlock(kind, { compact = false, label = null, list = true } = {}) {
  const p = S.project, a = ASK[kind];
  const open = p.requests.filter((r) => r.status === 'open' && r.kind === kind);
  const fresh = p.suggestions.filter((s) => s.status === 'new' && a.kinds.includes(s.kind));
  if (list) markSeen(fresh);
  const last = [...p.requests].reverse().find((r) => r.kind === kind && r.status !== 'open' && r.response && Date.now() - Date.parse(r.doneAt) < 3600e3);
  const on = agents().length > 0, who = agentNames();
  return h('div.ai-block' + (compact ? '.compact' : ''),
    h('div.ai-head', btn(label || `Ask AI for ${a.label}`, (e) => askMenu(e.currentTarget, kind), { ic: 'spark', kind: 'ai' }),
      list && fresh.length > 3 && h('button.link', { type: 'button', onclick: async () => { for (const s of fresh) await api.post(`/api/projects/${p.id}/suggestions/${s.id}`, { action: 'dismiss' }).catch(() => {}); act(() => api.get('/api/projects/' + p.id)); } }, 'Dismiss all')),
    open.map((r) => r.needsModel ? modelPicker(r) : h('div.waiting' + (on || r.via || fastAI() ? '' : '.nobody'), on || r.via || fastAI() ? h('span.pulse', { title: 'An AI agent is working on this' }) : icon('warn', 16, 'Nobody can answer this right now: connect an AI agent through MCP'),
      h('div.grow', h('b', r.via ? `${r.by} is writing${r.modelHint ? ` (asked for ${r.modelHint})` : ''}…` : fastAI() ? `Sending to ${fastAI().name}…` : on ? `Waiting for ${who}` : 'Nobody can answer this right now'), r.prompt && h('small.muted', ` · "${r.prompt}"`),
        !r.via && !fastAI() && h('p.muted', on ? [`${who} does not see this by itself. Tell it: `, h('button.link', { type: 'button', title: 'Copy this sentence', onclick: () => copyText(TELL) }, `"${TELL}"`), ', or start a responder.'] : responderHelp()),
        !r.via && !fastAI() && !on && h('p.muted', h('button.link', { type: 'button', onclick: aiDialog }, 'Connect an AI agent through MCP'), ', or ', h('button.link', { type: 'button', onclick: () => chatDialog(kind, r.prompt || '') }, 'use any chat AI by copy and paste'), '.'),
        r.failed && h('p.muted', icon('info', 13), ` Last try: ${r.failed}`)),
      btn('Cancel', () => act(() => api.post(`/api/projects/${p.id}/requests/${r.id}`, {})), { kind: 'ghost small' }))),
    last && !open.length && !fresh.length && h('p.muted.ai-note', icon('info', 14), ` Your AI answered ${timeAgo(last.doneAt)}: ${last.response}`),
    list && fresh.map(suggestionCard));
}

function feedbackBlock(targets) {
  const list = S.project.feedback.filter((f) => targets.includes(f.target)).reverse();
  if (!list.length) return null;
  return h('div.feedback', list.map((f) => h('div.fb',
    h('div.fb-head', f.rating != null && h('span.rating.r' + (f.rating >= 7 ? 'ok' : f.rating >= 5 ? 'warn' : 'bad'), f.rating + '/10'), h('b', f.target === 'thumbnail' && f.label ? `Thumbnail ${f.label}` : f.target[0].toUpperCase() + f.target.slice(1)),
      h('small.muted', ` · ${f.source}${f.model ? ` · ${f.model}` : ''} · ${timeAgo(f.createdAt)}`), h('span.spacer'),
      h('button.icon-btn', { type: 'button', title: 'Copy this critique', 'aria-label': 'Copy feedback', onclick: () => copyText(f.text, 'Critique copied') }, icon('copy', 14)),
      h('button.icon-btn', { type: 'button', title: 'Remove', 'aria-label': 'Remove feedback', onclick: () => act(() => api.del(`/api/projects/${S.project.id}/feedback/${f.id}`)) }, icon('x', 14))),
    h('div.fb-text', f.text.split(/\n+/).map((l) => l.trim()).filter((l, i) => l && !(i === 0 && /^\d+(\.\d+)?\s*\/\s*10\.?$/.test(l))).map((l) => h('p', l))))));
}

// =====================================================================================================
// 1. Idea
// =====================================================================================================
function ideaStep() {
  const p = S.project;
  const scriptCount = h('span.counter', `${(p.script?.text || '').length.toLocaleString()} characters`);
  softFns.push((keys) => { if (keys.includes('script')) scriptCount.textContent = `${(S.project.script?.text || '').length.toLocaleString()} characters`; });
  return page('Idea', 'Use this space for a brief, notes and references.',
    h('div.cols',
      card('About this video',
        field('Working name', textInput('name', p.name, (v) => patch({ name: v }), { maxLength: 120 })),
        field('What is it about?', autoGrow(textArea('topic', p.idea.topic, (v) => setIdea('topic', v), { rows: 2, placeholder: 'One or two sentences, the way you would tell a friend.' }))),
        field('Key phrase', textInput('keyword', p.idea.keyword, v => setIdea('keyword', v))),
        field('Who is it for?', textInput('audience', p.idea.audience, (v) => setIdea('audience', v), { placeholder: 'e.g. people who already watch this kind of video' })),
        field('Main idea', textInput('angle', p.idea.angle, (v) => setIdea('angle', v), { placeholder: 'What does the viewer get from watching?' })),
        h('div.row.top', lengthField('Shown in Preview'), field('Language', textInput('language', p.language, v => patch({ language: v.trim().toLowerCase() }), { maxLength: 5 }))),
        aiBlock('ideas', { compact: true })),
      card('References', h('p.muted', 'Choose local projects to display alongside this one in Preview.'),
        compareManager({ onApplied: () => go('preview') }))),
    // A video imported from its folder keeps its script there: one copy, read and edited in the Script step.
    p.source?.videoDir || p.localScript
      ? card('Script', h('div.row', h('p.muted.grow', 'Linked script', p.script?.sourcePath && [': ', h('code', p.script.sourcePath)], '. Open Script to edit it.'), btn('Open the script', () => go('script'), { ic: 'doc' })))
      : card('Script or transcript', h('p.muted', 'Write or paste the text here. It is saved with the project.'),
        textArea('script', p.script?.text, (v) => patch({ script: { ...S.project.script, text: v } }), { rows: 8, maxLength: 400000, spellcheck: false, placeholder: 'Paste the script or transcript here…' }), scriptCount));
}

// =====================================================================================================
// 2. Title & thumbnail
// =====================================================================================================
const CARD_VARIANTS = [['home-desktop', 'Desktop grid'], ['home-phone', 'Phone'], ['suggested', 'Compact'], ['search-desktop', 'List'], ['tv', 'TV']];
// "At real sizes" sits under the title options, one surface at a time (remembered). No Desktop grid: it repeated the
// card at the top.
const REAL_SIZES = [['suggested', 'Compact', ['suggested']], ['phone', 'Phone', ['home-phone']], ['search', 'List', ['search-desktop']], ['tv', 'TV', ['tv']]];
const realSizesNow = () => REAL_SIZES.find(([k]) => k === S.prefs.realSizes) || REAL_SIZES[0];
const LIVE_MAX_ZOOM = 1.6, LIVE_TOOLS_ROOM = 274;   // the card at the top grows up to 160%, leaving 250 px (+ gap, + rounding) for the Test toggles
const thumbFx = { safe: false, gray: false, blur: false, top: false };
// After a click chooses a title or a thumbnail, the list redraws and another option can land under the pointer: it is
// not tried on the card until the pointer really moves, so the card shows what was just chosen.
let tryHold = false;
addEventListener('pointermove', () => { tryHold = false; }, { passive: true });
/** Guide lines (off, 2x2, 3x3): one remembered choice for the draft card here and in Preview. */
const GUIDES = [['off', 'Off', 'No guide lines'], ['4', '4 cells', 'A 2 by 2 grid: the halves'], ['9', '9 cells', 'A 3 by 3 grid: the rule of thirds']];
const guidesNow = () => (['4', '9'].includes(S.prefs.preview.guides) ? S.prefs.preview.guides : 'off');
function guidesControl(onChange) {
  const wrap = h('span.guides-pick', { title: 'Guide lines over the thumbnail, to see where things fall' });
  const draw = () => mount(wrap, h('span.muted', 'Guides'), segmented(GUIDES, guidesNow(), (v) => { S.prefs.preview.guides = v; savePrefs(); draw(); onChange(); }, { label: 'Guide lines over the thumbnail' }));
  draw();
  return wrap;
}
const pickedTitles = new Set();   // title options ticked for deleting together

/** Shows the thumbnail at phone size for two seconds, then asks what it was about. */
function glanceTest(p, thumb) {
  const stage = h('div.glance-stage', h('img', { src: thumbUrl(p, thumb), alt: '' }));
  const d = dialog({ title: 'Two-second glance' }, h('p.muted', 'Take a quick look at the image at phone size.'), stage);
  setTimeout(() => { if (!stage.isConnected) return; mount(stage, [h('div.glance-after', h('b', 'What was the video about?'), h('p.muted', 'If you cannot say it in a few words, the idea did not read: make the main element bigger, cut the rest.'), h('div.row', btn('Show it again', () => { d.close(); glanceTest(p, thumb); }), btn('Done', () => d.close(), { kind: 'primary' })))]); }, 2000);
}

function packageStep() {
  const p = S.project;
  // ----- title -----
  const count = h('span');
  const trunc = h('div.trunc'), titleChecks = h('div'), strip = h('div.card-strip');
  const drawTitleInfo = () => {
    const t = S.project.title || '';
    mount(count, counter([...t].length));
    mount(trunc, t.trim() ? CARD_VARIANTS.map(([variant, label]) => {
      let m; try { m = measureTitle({ variant, title: t }); } catch { return null; }
      return h('span.tag.' + (m.truncated ? 'warn' : 'ok'), { title: m.truncated ? `Shown as: "${m.visibleText}"` : 'The whole title fits' }, icon(m.truncated ? 'warn' : 'check', 12), `${label}: ${m.truncated ? 'cut off' : 'fits'}`);
    }) : null);
    mount(titleChecks, checksList(S.analysis.title.checks));
  };
  const drawStripNow = () => {
    if(S.project?.id!==p.id) return;
    const video = draftVideo(), shown = realSizesNow()[2];
    const items = CARD_VARIANTS.filter(([variant]) => shown.includes(variant)).map(([variant, name]) => { const host = h('div.strip-card'); const label = name; try { renderCard(host, { variant, theme: S.prefs.theme, video, effects: {} }); } catch (err) { host.textContent = err.message; } const cap = h('figcaption', label); return { host, cap, label, el: h('figure.strip-item.' + variant, host, cap) }; });
    mount(strip, items.map((i) => i.el));
    // A desktop search result is wider than a small window: shrink that card to fit and say so, instead of overflowing.
    requestAnimationFrame(() => { const room = strip.clientWidth; for (const i of items) { const w = Math.max(i.host.scrollWidth, i.host.offsetWidth); if (room > 0 && w > room) { i.host.style.zoom = String(room / w); i.cap.textContent = `${i.label} · shown at ${Math.round((room / w) * 100)}% to fit this window`; } } });
  };
  const drawStrip = debounce(drawStripNow, 120);   // while typing; the first draw and the theme switch are immediate
  const trying = { title: null, thumb: null };
  // This card is the big view of the thumbnail, so the Test toggles beside it act on it.
  const liveHost = h('div.live-card-host' + (thumbFx.gray ? '.gray' : '') + (thumbFx.blur ? '.blurred' : '') + (thumbFx.top ? '.top-half' : '')), liveNote = h('span.live-card-note.muted');
  const lookBody = h('div.look-body'), liveScale = h('span.live-card-scale.muted', { title: 'Cover magnification' });
  let liveZoom = '';
  const fitLive = () => {
    const el = liveHost.firstElementChild, solo = el?.firstElementChild;
    if (!solo || !lookBody.isConnected) return;
    const cover=el.querySelector('.mock-thumb');
    const tall=cover && cover.style.aspectRatio.split('/').map(Number);
    const z = tall && tall[0]<=tall[1] ? 1 : Math.max(1, Math.min(LIVE_MAX_ZOOM, (lookBody.clientWidth - LIVE_TOOLS_ROOM) / (parseFloat(solo.style.width) || 373)));
    liveZoom = z > 1.01 ? String(Math.floor(z * 1000) / 1000) : '';
    el.style.zoom = liveZoom;
    liveScale.textContent = liveZoom ? `${Math.round(z * 100)}%` : '';
  };
  const fitObserver = new ResizeObserver(() => { if (lookBody.isConnected) fitLive(); else fitObserver.disconnect(); });   // the step was redrawn: this one is gone
  fitObserver.observe(lookBody);
  const drawLiveCard = () => {
    const phone = S.prefs.liveCard === 'phone';
    liveHost.replaceChildren();
    try { renderCard(liveHost, { variant: phone ? 'home-phone' : 'home-desktop', theme: S.prefs.theme, video: draftVideo({ title: trying.title ?? undefined, thumbId: trying.thumb || undefined }), effects: { safeZones: thumbFx.safe, guides: guidesNow() } }); } catch (err) { liveHost.textContent = err.message; }
    if (liveHost.firstElementChild) liveHost.firstElementChild.style.zoom = liveZoom;
    requestAnimationFrame(fitLive);
    const t = trying.title != null || trying.thumb;
    liveCard.classList.toggle('trying', !!t);
    liveNote.textContent = t ? 'Trying it: click to choose it' : 'Hover a title option or a thumbnail to try it';
  };
  const tryOut = (key, value) => { if (value != null && tryHold) return; if (trying[key] === value) return; trying[key] = value; drawLiveCard(); };
  const sizeSwitch = h('span.live-card-size');
  const drawSize = () => mount(sizeSwitch, segmented([['desktop', 'Desktop'], ['phone', 'Phone']], S.prefs.liveCard === 'phone' ? 'phone' : 'desktop', (v) => { S.prefs.liveCard = v; savePrefs(); drawSize(); drawLiveCard(); }, { label: 'Card size: desktop or phone' }));
  const liveHead = h('div.live-card-head', h('h2','Cover preview'), liveNote, h('span.spacer'), liveScale, sizeSwitch);
  let liveCard;   // built below: this card, its Test toggles and the thumbnail variants under it
  drawSize();
  softFns.push((keys) => { if (keys.some((k) => ['title', 'idea', 'activeThumb', 'durationSec', 'channelId'].includes(k))) { drawTitleInfo(); drawStrip(); drawLiveCard(); } });
  const titleInput = autoGrow(textArea('title', p.title, (v) => patch({ title: v.replace(/\n/g, ' ') }), { rows: 1, class: 'title-input', placeholder: 'Write the title…', onkeydown: (e) => { if (e.key === 'Enter') e.preventDefault(); } }));
  const useTitle = (text) => { if (S.project.title && !S.project.titles.some((t) => t.text === S.project.title)) S.project.titles.push({ id: 'c_' + Date.now(), text: S.project.title, source: 'me' }); patch({ title: text, titles: S.project.titles }); rerenderStep(); };
  // One list of every title option: the saved ones and the ones an AI proposed. Click one to use it, X deletes that one.
  const sug = (id, action, msg) => act(() => api.post(`/api/projects/${p.id}/suggestions/${id}`, { action }), msg);
  // "new" means not looked at yet. Options keep the tag for the visit in which they are first shown, then lose it;
  // the number beside the step in the left panel goes at once.
  const titlesSeen = () => { for (const s of freshTitles) if (!s.seen) shownNew.add(s.id); markSeen(p.suggestions.filter((s) => s.status === 'new' && s.kind === 'title')); };
  const freshTitles = p.suggestions.filter((s) => s.status === 'new' && s.kind === 'title' && s.value !== p.title && !p.titles.some((t) => t.text === s.value));
  const options = [
    ...freshTitles.map((s) => ({ text: s.value, why: s.rationale, isNew: !s.seen || shownNew.has(s.id), key: 's:' + s.id, sugId: s.id, use: () => sug(s.id, 'accept', 'Title changed'), remove: () => sug(s.id, 'dismiss') })),
    ...p.titles.filter((t) => t.text !== p.title).map((t) => ({ text: t.text, why: t.note, key: 't:' + t.id, titleId: t.id, use: () => { useTitle(t.text); toast('Title changed'); }, remove: () => { patch({ titles: S.project.titles.filter((x) => x.id !== t.id) }); rerenderStep(); } })),
  ];
  // Options pile up fast: tick several (Shift+click ticks everything in between) and delete them in one go.
  for (const k of [...pickedTitles]) if (!options.some((o) => o.key === k)) pickedTitles.delete(k);
  const rows = new Map(); let lastPick = null;
  const bulkBar = h('div.options-bulk');
  const selectAll = () => h('button.link', { type: 'button', title: 'Tick every option, to delete them together', onclick: () => { for (const o of options) pickedTitles.add(o.key); syncPicks(); } }, 'Select all');
  const drawBulk = () => mount(bulkBar, pickedTitles.size
    ? [h('b', `${pickedTitles.size} selected`), btn(`Delete ${pickedTitles.size === 1 ? 'it' : `these ${pickedTitles.size}`}`, () => deletePicked(), { kind: 'danger small', ic: 'x' }), pickedTitles.size < options.length && selectAll(), h('button.link', { type: 'button', onclick: () => { pickedTitles.clear(); syncPicks(); } }, 'Clear')]
    : options.length > 1 ? [selectAll()] : []);
  const syncPicks = () => { for (const [key, r] of rows) { r.box.checked = pickedTitles.has(key); r.el.classList.toggle('picked', pickedTitles.has(key)); } drawBulk(); };
  const pick = (o, i, e) => {
    const on = e.currentTarget.checked, set = (x) => (on ? pickedTitles.add(x.key) : pickedTitles.delete(x.key));
    if (e.shiftKey && lastPick != null) for (let j = Math.min(lastPick, i); j <= Math.max(lastPick, i); j++) set(options[j]); else set(o);
    lastPick = i; syncPicks();
  };
  const deletePicked = async () => {
    const gone = options.filter((o) => pickedTitles.has(o.key));
    pickedTitles.clear();
    for (const o of gone) if (o.sugId) await api.post(`/api/projects/${p.id}/suggestions/${o.sugId}`, { action: 'dismiss' }).catch(() => {});
    const saved = new Set(gone.map((o) => o.titleId).filter(Boolean));
    if (saved.size) patch({ titles: S.project.titles.filter((t) => !saved.has(t.id)) });
    await act(() => api.get('/api/projects/' + p.id), `${gone.length} option${gone.length === 1 ? '' : 's'} deleted`);
    rerenderStep();
  };
  drawBulk();
  const rowOf = (o, i, ...cells) => {
    const box = h('input.option-pick', { type: 'checkbox', checked: pickedTitles.has(o.key), title: 'Select (Shift+click selects everything in between)', 'aria-label': `Select the option: ${o.text}`, onclick: (e) => pick(o, i, e) });
    const el = h('div.option' + (o.isNew ? '.new' : '') + (pickedTitles.has(o.key) ? '.picked' : ''), box, ...cells);
    rows.set(o.key, { box, el });
    return el;
  };
  // The list can be folded away to its heading (remembered); the heading then also says how many options are new.
  const newCount = options.filter((o) => o.isNew).length;
  const foldOptions = () => { S.prefs.titleOptionsOpen = titleOptions.classList.contains('collapsed'); savePrefs(); titleOptions.classList.toggle('collapsed', !S.prefs.titleOptionsOpen); optionsToggle.setAttribute('aria-expanded', String(S.prefs.titleOptionsOpen)); if (S.prefs.titleOptionsOpen) titlesSeen(); };
  const optionsToggle = h('button.options-toggle', { type: 'button', 'aria-expanded': String(S.prefs.titleOptionsOpen !== false), title: 'Show or hide the list of title options', onclick: foldOptions },
    icon('chevron', 14), h('span', options.length ? `Title options (${options.length})` : 'Title options'), newCount > 0 && h('span.tag.new', `${newCount} new`));
  const titleOptions = h('div.options' + (S.prefs.titleOptionsOpen === false ? '.collapsed' : ''),
    h('div.options-head', h('h3', optionsToggle),
      bulkBar),
    h('p.hint', options.length ? `Click an option to make it the title; the one you replace stays on this list. Tick several to delete them together.` : 'No options yet. Generate some, or keep the title you wrote as an option and try another.'),
    // the list takes the height it needs, up to about six options, then scrolls in its own box, never the page
    h('div.option-list', options.map((o, i) => rowOf(o, i,
      h('button.option-text', { type: 'button', title: 'Use this as the title (hover: try it on the card)', onclick: () => { tryHold = true; o.use(); }, onmouseenter: () => tryOut('title', o.text), onmouseleave: () => tryOut('title', null), onfocus: () => tryOut('title', o.text), onblur: () => tryOut('title', null) }, h('span', o.text), o.why && h('small.option-why', o.why)),
      o.isNew && h('span.tag.new', 'new'),
      h('button.icon-btn', { type: 'button', title: 'Delete this option', 'aria-label': `Delete the option: ${o.text}`, onclick: o.remove }, icon('x', 14))))),
    h('div.options-foot',
      aiBlock('titles', { label: options.length ? 'Generate more options' : 'Generate title options', list: false }),
      p.title && !p.titles.some((t) => t.text === p.title) && h('button.link', { type: 'button', onclick: () => { patch({ titles: [...S.project.titles, { id: 'c_' + Date.now(), text: S.project.title, source: 'me' }] }); toast('Saved as an option'); rerenderStep(); } }, 'Keep the current title as an option')));

  if (S.prefs.titleOptionsOpen !== false) titlesSeen();   // the list is on screen: its new options have now been seen

  // ----- thumbnail -----
  const active = activeThumbnail(p);
  const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', multiple: true, hidden: true, onchange: (e) => addThumbnailFiles(e.target.files) });
  const fromFolder = async () => {
    const scan = await attempt(() => api.get('/api/workspace')); if (!scan) return;
    const video = scan.channels.flatMap((c) => c.videos).find((v) => v.dir === p.source?.videoDir);
    const have = new Set(p.thumbnails.map((t) => t.sourcePath));
    const picked = new Set();
    const d = dialog({ title: 'Thumbnails in this video\'s folder', wide: true },
      !video?.thumbs.length ? h('p.muted', 'No images found in the video\'s thumbnail folder.') : h('div.pick-grid', video.thumbs.map((t) => h('label.pick' + (have.has(t.path) ? '.have' : ''),
        h('input', { type: 'checkbox', disabled: have.has(t.path), onchange: (e) => (e.target.checked ? picked.add(t.path) : picked.delete(t.path)) }), h('img', { src: t.url, alt: '', loading: 'lazy' }), h('small', have.has(t.path) ? 'Already added' : t.name)))),
      h('div.dialog-actions', h('span.spacer'), btn('Add selected', async () => { if (picked.size) await act(() => api.post(`/api/projects/${p.id}/thumbnails-from-disk`, { paths: [...picked] }), 'Thumbnails added'); d.close(); }, { kind: 'primary' })));
  };
  const fxToggle = (key, label, title) => h('button.toggle' + (thumbFx[key] ? '.on' : ''), { type: 'button', title, 'aria-pressed': String(thumbFx[key]), onclick: () => { thumbFx[key] = !thumbFx[key]; rerenderStep(); } }, label);
  // The variants sit right under the card, as large as the column allows; adding one is a small button on their row.
  const thumbPanel = h('div.thumb-panel', { ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('drop'); }, ondragleave: (e) => e.currentTarget.classList.remove('drop'), ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('drop'); addThumbnailFiles(e.dataTransfer.files); } },
    h('div.variants-head', h('h3', p.thumbnails.length > 1 ? `Thumbnails (${p.thumbnails.length})` : 'Thumbnail'),
      btn(p.thumbnails.length ? 'Add variant' : 'Add thumbnail', () => fileInput.click(), { ic: 'plus', kind: 'ghost small', title: 'Add image files (or drop them here, or paste one)' }),
      p.source?.videoDir && btn('Pick from this video\'s folder', fromFolder, { ic: 'folder', kind: 'ghost small' }), fileInput),
    h('p.muted',videoFormat(p.videoFormat).shape+' cover · '+videoFormat(p.videoFormat).ratio),
    p.thumbnails.length > 0 && h('div.variants',
      p.thumbnails.map((t, i) => h('div.variant' + (t.id === active?.id ? '.on' : ''),
        h('button.variant-img', { style:{aspectRatio:thumbRatio(t,p.videoFormat)}, type: 'button', title: `Use thumbnail ${t.label} (key ${i + 1} in Preview; hover: see it on the card above)`, onclick: () => { tryHold = true; patch({ activeThumb: t.id }); rerenderStep(); }, onmouseenter: () => tryOut('thumb', t.id), onmouseleave: () => tryOut('thumb', null), onfocus: () => tryOut('thumb', t.id), onblur: () => tryOut('thumb', null) }, h('img', { src: thumbUrl(p, t), alt: `Thumbnail ${t.label}`, loading: 'lazy' }), h('span.variant-label', t.label)),
        h('button.icon-btn.variant-del', { type: 'button', title: 'Remove this variant', 'aria-label': `Remove thumbnail ${t.label}`, onclick: () => act(() => api.del(`/api/projects/${p.id}/thumbnails/${t.id}`)) }, icon('x', 13))))),
    !p.thumbnails.length && h('p.muted.drop-hint', `Drop image files here, paste from the clipboard (${/Mac/i.test(navigator.platform) ? 'Cmd+V' : 'Ctrl+V'}), or click Add. Add several to compare them as A / B / C.`));
  const lookTools = active && h('div.look-tools',
    h('div.row.fx', h('span.muted', 'Test:'), fxToggle('safe', 'Covered areas', 'Possible overlays on the cover'), fxToggle('gray', 'Grayscale', 'Does it still read without colour?'), fxToggle('blur', 'Squint', 'Blurred: is the subject still obvious?'), fxToggle('top', 'Top half', 'Bottom half covered: is the topic still clear?')),
    h('div.row.fx', guidesControl(rerenderStep)),
    h('div.row.fx', h('button.toggle', { type: 'button', title: 'Show the cover at phone size for two seconds', onclick: () => glanceTest(p, active) }, '2-second glance')),
    checksList(S.analysis.thumbnail.checks),
    aiBlock('thumbnail_review', { compact: true }));
  liveCard = h('section.card.live-card', liveHead, mount(lookBody, liveHost, lookTools), thumbPanel, feedbackBlock(['thumbnail', 'package']));
  const thumbWords = h('div.thumb-words',
    h('label.field', h('span.label', { title: 'This does not change the picture. Launchpad cannot read images, so type the words that are drawn on yours (or that you plan to draw): the checks and your AI then warn you when they only repeat the title.' }, 'Words on your thumbnail image (optional)'),
      textInput('thumbText', p.idea.thumbText, (v) => setIdea('thumbText', v), { placeholder: 'The words drawn on it, if any (Launchpad cannot read images)' })),
    aiBlock('thumbnail_text', { compact: true }));
  const sizePick = h('span.real-pick');
  const drawSizePick = () => mount(sizePick, segmented(REAL_SIZES.map(([k, label]) => [k, label]), realSizesNow()[0], (v) => { S.prefs.realSizes = v; savePrefs(); drawSizePick(); drawStripNow(); }, { label: 'Surfaces shown at real size' }));
  drawSizePick();
  const realSizes = h('div.real-sizes',
    h('div.real-head', h('h3', 'Card layouts'), sizePick, h('span.spacer'),
      btn('Open Preview', () => go('preview'), { kind: 'primary small', ic: 'eye' })), strip);
  const titleCard = h('section.card.title-card', h('h2', 'Title'), h('div.title-wrap', titleInput, count), h('div.title-meta', trunc, titleChecks), titleOptions, feedbackBlock(['title']), thumbWords, realSizes);

  // Two columns from the top, the whole step on one screen: the
  // card with its thumbnails on the left, the title, its options and the real sizes on the right; narrow windows stack them.
  const out = page('Title & thumbnail', null,
    h('div.tt-grid', liveCard, titleCard));
  out.classList.add('tt-page');
  drawTitleInfo(); drawStripNow(); drawLiveCard();
  return out;
}
addEventListener('paste', (e) => {
  if (S.step !== 'package' || !S.project || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (files.length) { e.preventDefault(); addThumbnailFiles(files); }
});

// =====================================================================================================
// 3. Preview
// =====================================================================================================
let previewHandles = [];
// Looking at another title or thumbnail in Preview never changes what will be published: `look` holds what is
// being viewed, and only the "Use it" buttons commit a choice.
let look = { id: null, title: null, thumb: null };
let previewRefresh = null;

// The title looked at stayed in `look` after
// its option was deleted (or used), so the card showed it while the list, which no longer had it, showed the chosen
// one. Every read goes through lookedAtTitle(), which drops a title that is no longer an option.
/** The title being looked at in Preview, only while it is still an option other than the chosen one. */
function lookedAtTitle(p = S.project) {
  if (!p || look.id !== p.id) return null;
  return (look.title = lookableTitle(p, look.title));
}
function previewOptions(device) {
  const p = S.project, pv = S.prefs.preview;
  const { videos } = comparisonVideos();
  const mine = look.id === p.id, lookTitle = lookedAtTitle(p);
  const ordered = orderedVideos(videos, pv.surface), slot = Math.max(1, Math.min(p.slot || 1, videos.length + 1));
  return { surface: pv.surface, device, theme: S.prefs.theme, draft: draftVideo({ title: lookTitle || undefined, thumbId: (mine && look.thumb) || undefined }), videos: ordered, slot,
    onMove: (slot) => { patch({ slot: Math.max(1, Math.min(slot, videos.length + 1)) }); previewRefresh?.(); },
    onReorder: ({ id, target }) => { const r = reorderVideos(ordered, slot, pv.surface, id, target); if (!r) return; saveOrder(pv.surface, r.ids); if (r.slot !== slot) patch({ slot: r.slot }); previewRefresh?.(); },
    onMenu: (e, v) => popover(null, (close) => {
      const item = (ic, label, fn) => h('button.menu-item', { type: 'button', onclick: () => { close(); fn(); } }, icon(ic), label);
      return h('div.menu', { 'aria-label': v.title }, item('external', 'Open on YouTube', () => attempt(() => api.post(`/api/youtube/${v.id}/open`, {}))), item('link', 'Copy link', () => copyText(v.link, 'Link copied')));
    }, { at: { x: e.clientX, y: e.clientY } }),
    channel: channelCard(), query: p.competitors?.query || p.idea?.keyword || p.title || '',
    onSurface: (surface) => { pv.surface = surface; savePrefs(); rerenderStep(); },
    onSearch: async (q) => {
      const busy = (on) => previewHandles.forEach(({ handle }) => handle.update({ busy: on }));
      busy(true); if (!(await searchYouTube(q))) busy(false);   // found: the step is drawn again with the results
    },
    effects: { grayscale: pv.grayscale, blur: pv.blur, vision: pv.vision, highlight: pv.highlight, safeZones: pv.safeZones, guides: guidesNow() },
    // one device: as large as the room allows without leaving the screen; all devices: each as wide as its cell
    scale: pv.device === 'all' ? 'fit' : pv.scale === 'fit' ? 'contain' : pv.scale };
}
function previewStep() {
  const p = S.project, pv = S.prefs.preview;
  if (look.id !== p.id) look = { id: p.id, title: null, thumb: null };
  if (look.thumb && !p.thumbnails.some((t) => t.id === look.thumb)) look.thumb = null;
  lookedAtTitle(p);   // a title option deleted (or used) since it was picked here is dropped
  const { videos, found } = comparisonVideos();
  const set = (key, value, restage) => { pv[key] = value; savePrefs(); restage ? rerenderStep() : (update(), drawBar()); };
  const update = () => previewHandles.forEach(({ handle, device }) => handle.update(previewOptions(device)));
  softFns.push((keys) => {
    if (keys.some((k) => ['activeThumb', 'slot', 'title', 'durationSec', 'channelId'].includes(k))) { update(); drawBar(); }
  });
  previewRefresh = () => { update(); drawBar(); };
  const keepTitle = () => { if (p.title && !p.titles.some((t) => t.text === p.title)) p.titles.push({ id: 'c_' + Date.now(), text: p.title, source: 'me' }); };
  const otherSources = () => { const d = dialog({ title: 'Compare local projects', drawer: true, onClose: rerenderStep }, compareManager({ onApplied: () => d.close() })); };


  // ----- one slim tool strip; everything else on the page is the preview -----
  const left = h('div.pv-group'), right = h('div.pv-group.end');
  // One Shuffle:
  // every video gets a new random order and any order made by dragging is dropped; the draft lands at a random
  // place among the first few, so it stays in the part of the feed that is judged.
  const FIRST_SLOTS = 8;
  const shuffleAll = () => {
    reshuffle();
    const top = Math.min(videos.length + 1, FIRST_SLOTS), now = S.project.slot || 1;
    let slot = now; while (top > 1 && slot === now) slot = 1 + Math.floor(Math.random() * top);
    patch({ slot }); update();
  };
  const more = (anchor) => popover(anchor, (close) => {
    const slotInput = h('input.slot', { type: 'number', min: 1, max: videos.length + 1, value: S.project.slot || 1, 'aria-label': 'Position of your video in the feed', onchange: (e) => patch({ slot: Math.max(1, Math.min(Number(e.target.value) || 1, videos.length + 1)) }) });
    const toggle = (key, label, hint) => h('label.check', h('input', { type: 'checkbox', checked: pv[key], onchange: (ev) => set(key, ev.target.checked) }), h('span', label, hint && h('small.muted', ' ' + hint)));
    return h('div.menu.tests',
      h('span.label', 'Where your video sits'),
      h('div.row', slotInput),
      h('hr'), h('span.label', 'Stress tests'),
      toggle('highlight', 'Outline my video', 'find it fast'), toggle('safeZones', 'Covered areas', 'possible overlays'), h('div.row', guidesControl(() => { update(); drawBar(); })), toggle('grayscale', 'Grayscale', 'works without colour?'),
      h('label.field', h('span.label', `Squint (blur ${pv.blur}px)`), h('input', { type: 'range', min: 0, max: 6, step: 1, value: pv.blur, oninput: (ev) => set('blur', Number(ev.target.value)) })),
      h('label.field', h('span.label', 'Colour vision'), h('select', { onchange: (ev) => set('vision', ev.target.value) }, [['none', 'Typical'], ['deuteranopia', 'Deuteranopia (red-green)'], ['protanopia', 'Protanopia (red-green)'], ['tritanopia', 'Tritanopia (blue-yellow)']].map(([v, l]) => h('option', { value: v, selected: pv.vision === v }, l)))),
      h('hr'), btn('Choose local projects…', () => { close(); otherSources(); }, { ic: 'list', kind: 'ghost small' }));
  });
  const drawBar = () => {
    const chosen = activeThumbnail(S.project)?.id, ch = channelOf();
    const aiTitles = S.project.suggestions.filter((s) => s.status === 'new' && s.kind === 'title' && typeof s.value === 'string');
    // the list and the card read the same project and the same checked "looked at" title, so they always agree
    const cur = S.project, titles = titleChoices(cur), lookTitle = lookedAtTitle(cur);
    const useTitle = async () => {
      const text = lookedAtTitle(); look.title = null;
      if (!text) return update(), drawBar();
      const fromAi = aiTitles.find((s) => s.value === text);
      if (fromAi) await act(() => api.post(`/api/projects/${p.id}/suggestions/${fromAi.id}`, { action: 'accept' }), 'Title changed');
      else { keepTitle(); patch({ title: text, titles: p.titles }); toast('Title changed'); }
    };
    const tests = pv.highlight || pv.safeZones || pv.grayscale || pv.blur || pv.vision !== 'none' || guidesNow() !== 'off';
    mount(left,
      segmented(Object.entries(SURFACES).map(([k, v]) => [k, v.label]), pv.surface, v => set('surface', v, true), { label: 'Layout' }),
      segmented([...Object.entries(DEVICES).map(([k, v]) => [k, v.label]), ['all', 'All']], pv.device, (v) => set('device', v, true), { label: 'Device' }),
      // the theme switch lives in the top bar; the full-window view hides that bar, so the same switch shows here only then
      h('span.pv-theme', segmented([['dark', 'Dark'], ['light', 'Light']], S.prefs.theme, v => { setTheme(v); update(); drawBar(); }, { label: 'Theme' })));
    mount(right,
      p.thumbnails.length > 1 && h('div.pv-thumbs', { role: 'radiogroup', 'aria-label': 'Thumbnail to look at' }, p.thumbnails.map((t, i) => h('button.pv-thumb' + ((look.thumb || chosen) === t.id ? '.on' : ''), { type: 'button', role: 'radio', 'aria-checked': String((look.thumb || chosen) === t.id),
        title: `Look at thumbnail ${t.label} (key ${i + 1})${t.id === chosen ? ': the one you chose' : ''}`, onclick: () => { look.thumb = t.id === chosen ? null : t.id; update(); drawBar(); } },
        h('img', { src: thumbUrl(p, t), alt: `Thumbnail ${t.label}` }), h('span', t.label + (t.id === chosen ? ' ✓' : ''))))),
      look.thumb && btn(`Use ${p.thumbnails.find((t) => t.id === look.thumb)?.label}`, () => { const id = look.thumb; look.thumb = null; patch({ activeThumb: id }); toast('Thumbnail changed'); }, { kind: 'primary small', title: 'Make this the thumbnail you will upload' }),
      titles.length > 1 && h('select.title-pick', { 'aria-label': 'Title to look at', title: 'Look at another title option. Nothing changes until you press Use.', onchange: (e) => { look.title = lookableTitle(S.project, e.target.value); update(); drawBar(); } },
        titles.map((t) => h('option', { value: t, selected: (lookTitle || cur.title) === t }, (t === cur.title ? '✓ ' : aiTitles.some((s) => s.value === t && !s.seen) ? 'new: ' : '') + (t.length > 44 ? t.slice(0, 43) + '…' : t)))),
      lookTitle && btn('Use this title', useTitle, { kind: 'primary small', title: 'Make this the title; your current one is kept as an option' }),
      h('button.pv-channel', { type: 'button', title: 'The profile shown on your card. Click to switch, edit, or add a new one (name and logo).', onclick: (e) => channelMenu(e.currentTarget) },
        ch?.avatarUrl ? h('img.avatar', { src: ch.avatarUrl, alt: '' }) : h('span.avatar.blank', (ch?.name || '+')[0]), h('span.ellipsis', ch?.name || 'Add profile')),
      durationControl('preview-duration'),
      pv.device !== 'all' && segmented([['fit', 'Fit'], [1, '100%']], pv.scale, (v) => set('scale', v, true), { label: 'Zoom: fit the screen, or real size' }),
      h('button.icon-btn.pv-shuffle', { type: 'button', title: 'Shuffle', 'aria-label': 'Shuffle every video', onclick: shuffleAll }, icon('shuffle')),
      btn('More', (e) => more(e.currentTarget), { ic: 'dots', kind: 'ghost small' + (tests ? ' active' : ''), title: 'Position, visual checks and local projects' }),
      h('button.icon-btn.pv-focus', { type: 'button', title: 'Full window: hide everything but the preview (F, Esc to leave)', 'aria-label': 'Full window preview', 'aria-pressed': String(document.body.classList.contains('focus')), onclick: () => toggleFocus() }, icon('expand', 16)));
  };
  drawBar();
  const bar = h('div.pv-bar', left, right);

  const status = h('div.pv-status', { title: 'Rearranging this preview leaves your projects unchanged.' }, icon('info', 14), h('span.pv-what',
    pv.surface === 'channel' ? 'A channel page shows only its own videos.' : found ? `YouTube results for “${p.competitors.query}”. Drag any video to move it. Right-click one to open it or copy its link.` : videos.length ? 'Drag cards to rearrange the local preview.' : 'Type in the YouTube search bar and press Enter to see your thumbnail among real videos.'),
    found ? h('button.link', { type: 'button', onclick: () => searchYouTube('') }, 'Remove results') : h('button.link', { type: 'button', onclick: otherSources }, 'Choose projects…'));

  const all = pv.device === 'all';
  const stage = h('div.pv-stage' + (all ? '.all' : pv.scale === 'fit' ? '.contain' : ''));
  const devices = all ? Object.keys(DEVICES) : [pv.device];
  const hosts = devices.map((device) => { const host = h('div.device-host.' + device); stage.append(all ? h('figure.device-cell.' + device, host, h('figcaption', DEVICES[device].label)) : host); return { device, host }; });
  // Render after the stage is in the page, so the preview can measure the room it has.
  const mine = (previewHandles = []);   // a re-render replaces this list; a late frame of the old one must not draw into it
  requestAnimationFrame(() => { if (mine !== previewHandles) return; for (const { device, host } of hosts) { try { mine.push({ device, handle: renderPreview(host, previewOptions(device)) }); } catch (err) { host.textContent = 'Preview failed: ' + err.message; } } });
  return h('div.page.preview-page', bar, stage, status);
}
/** Full-window preview: hides the top bar and the step list. */
export function toggleFocus(on = !document.body.classList.contains('focus')) {
  document.body.classList.toggle('focus', on && S.step === 'preview' && !!S.project);
  document.querySelector('.pv-focus')?.setAttribute('aria-pressed', String(document.body.classList.contains('focus')));
}
addEventListener('hashchange', () => { if (!/\/preview$/.test(location.hash)) document.body.classList.remove('focus'); });
/** Title options first shown during this visit to the step: they keep their "new" tag until the step is left. */
const shownNew = new Set();
addEventListener('hashchange', () => { if (!/\/package$/.test(location.hash)) shownNew.clear(); });
addEventListener('keydown', (e) => {
  if (e.defaultPrevented || document.querySelector('.backdrop, .popover') || S.step !== 'preview' || !S.project || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
  if (e.key === 'f' || e.key === 'F') return toggleFocus();
  if (e.key === 'Escape' && document.body.classList.contains('focus') && !document.querySelector('.popover, dialog[open]')) return toggleFocus(false);
  const t = S.project.thumbnails[Number(e.key) - 1];
  if (!t || !previewRefresh) return;
  look.thumb = t.id === activeThumbnail(S.project)?.id ? null : t.id;
  previewRefresh();
});
let resizeTimer; addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (S.step === 'preview' && S.project) previewHandles.forEach(({ handle, device }) => handle.update(previewOptions(device))); }, 150); });

// =====================================================================================================
// 4. Details
// =====================================================================================================
let chapterDraft = { id: null, text: '' };
function detailsStep() {
  const p = S.project;
  // ----- description -----
  const dCount = h('span'), dChecks = h('div'), finalText = h('pre.final');
  const drawDesc = () => {
    const a = S.analysis.description;
    mount(dCount, counter([...composeDescription(S.project)].length));
    mount(dChecks, checksList(a.checks));
    finalText.textContent = composeDescription(S.project);
  };
  // ----- tags -----
  const chips = h('div.chips'), tCount = h('span'), tChecks = h('div');
  const setTags = (tags) => patch({ tags: normalizeTags(tags) });
  const drawTags = () => {
    mount(chips, S.project.tags.map((t, i) => h('span.chip', t, h('button', { type: 'button', 'aria-label': `Remove tag ${t}`, onclick: () => setTags(S.project.tags.filter((_, j) => j !== i)) }, '×'))));
    mount(tCount, counter(tagsCharCount(S.project.tags)));
    mount(tChecks, checksList(S.analysis.tags.checks));
  };
  const tagInput = h('input.tag-input', { type: 'text', dataset: { key: 'tag-input' }, placeholder: 'Type a tag and press Enter (or paste a comma-separated list)',
    onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ',') && e.target.value.trim()) { e.preventDefault(); setTags([...S.project.tags, ...e.target.value.split(',')]); e.target.value = ''; } else if (e.key === 'Backspace' && !e.target.value && S.project.tags.length) setTags(S.project.tags.slice(0, -1)); },
    onpaste: (e) => { const text = e.clipboardData.getData('text'); if (/[,\n]/.test(text)) { e.preventDefault(); setTags([...S.project.tags, ...text.split(/[,\n]/)]); } },
    onblur: (e) => { if (e.target.value.trim()) { setTags([...S.project.tags, ...e.target.value.split(',')]); e.target.value = ''; } } });
  // ----- chapters -----
  // The box shows what was typed (saved as chaptersDraft), so a line that is not a chapter yet stays there to be fixed.
  // When the chapters were changed elsewhere (an accepted suggestion, an AI), the saved draft no longer matches and is dropped.
  const sameChapters = (text) => JSON.stringify(parseChapters(text)) === JSON.stringify(p.chapters);
  if (chapterDraft.id !== p.id || !sameChapters(chapterDraft.text)) chapterDraft = { id: p.id, text: typeof p.chaptersDraft === 'string' && p.chaptersDraft && sameChapters(p.chaptersDraft) ? p.chaptersDraft : chaptersToText(p.chapters) };
  const cChecks = h('div');
  const drawChapters = () => mount(cChecks, checksList(S.analysis.chapters.checks));
  const chapterBox = textArea('chapters', chapterDraft.text, (v) => { chapterDraft = { id: p.id, text: v }; patch({ chapters: parseChapters(v), chaptersDraft: v }); }, { rows: 8, spellcheck: false, class: 'mono', placeholder: '0:00 Intro\n1:24 The first thing\n4:10 The second thing' });
  softFns.push((keys) => {
    if (keys.some((k) => ['description', 'chapters', 'idea', 'title', 'durationSec'].includes(k))) { drawDesc(); drawChapters(); }
    if (keys.includes('tags')) drawTags();
  });
  const out = page('Details', 'Add optional metadata for this project.',
    h('div.cols',
      card('Description', h('div.head-row', h('span.muted', 'Write for someone deciding whether to watch.'), dCount),
        textArea('description', p.description, (v) => patch({ description: v }), { rows: 13, placeholder: 'What will the viewer get? Why this video?\n\nLinks, credits…\n\n#hashtag #hashtag #hashtag' }),
        dChecks, h('details', h('summary', 'Final text as it will be pasted (with the chapters in place)'), finalText, btn('Copy', () => copyText(composeDescription(S.project)), { ic: 'copy', kind: 'ghost small' })),
        aiBlock('description'), feedbackBlock(['description'])),
      h('div.stack',
        card('Tags', h('div.head-row', h('span.muted', 'Add keywords for this project.'), tCount), h('div.tag-editor', chips, tagInput), tChecks,
          h('div.row', btn('Copy', () => copyText(S.project.tags.join(', ')), { ic: 'copy', kind: 'ghost small' }), S.project.tags.length > 0 && btn('Clear', async () => { if (await confirmDialog('Remove all tags from this video?', { title: 'Clear tags', ok: 'Remove all', danger: true })) setTags([]); }, { kind: 'ghost small' })),
          aiBlock('tags', { compact: true })),
        card('Chapters', lengthField(''), chapterBox, h('p.hint', 'Enter a time and a title on each line. Type {chapters} in the description to place the chapter list.'), cChecks, aiBlock('chapters', { compact: true })))));
  drawDesc(); drawTags(); drawChapters();
  return out;
}

// =====================================================================================================
// 5. Publish
// =====================================================================================================
function exportText(p) {
  const parts = [p.title, '', composeDescription(p), '', 'Tags', p.tags.join(', ')];
  return parts.join('\n') + '\n';
}
function publishStep() {
  const p = S.project, thumb = activeThumbnail(p);
  softFns.push(keys => { if (keys.some(k => ['durationSec', 'title', 'activeThumb'].includes(k))) rerenderStep(); });
  const copyCard = (label, text, { mono = false, extra } = {}) => h('div.copy-card', h('div.head-row', h('h3', label), extra, btn('Copy', () => copyText(text, `${label} copied`), { ic: 'copy', kind: 'primary small', disabled: !text })),
    text ? h('pre' + (mono ? '.mono' : ''), text) : h('p.muted', 'Empty.'));
  const safeName = (p.name || 'video').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'video';
  return page('Publish', 'Export video and copy metadata for your destination. Launchpad does not publish directly.',
    h('div.cols',
      h('div.stack', exportCard(p.id, { hasVideo: true }),
        card('Review', aiBlock('package_review', { compact: true }), feedbackBlock(['package', 'project', 'title', 'thumbnail', 'description']))),
      h('div.stack',
        card('Project metadata',
          copyCard('Title', p.title, { extra: h('span.counter', `${[...(p.title || '')].length} characters`) }),
          h('div.copy-card', h('div.head-row', h('h3', 'Thumbnail'), thumb && h('a.btn.primary.small', { href: thumbUrl(p, thumb), download: thumb.name || thumb.file }, icon('download'), 'Download')),
            thumb ? h('div.row', h('img.copy-thumb', { src: thumbUrl(p, thumb), alt: 'Chosen thumbnail' }), h('div', h('b', `Variant ${thumb.label}`), thumb.name && h('span.muted', ` · ${thumb.name}`), h('p.muted', `${thumb.w}×${thumb.h} · ${(thumb.bytes / 1024 / 1024).toFixed(2)} MB`), thumb.sourcePath && h('p.muted', h('code', thumb.sourcePath)))) : h('p.muted', 'No thumbnail yet.')),
          copyCard('Description', composeDescription(p), { extra: h('span.counter', `${[...composeDescription(p)].length} characters`) }),
          copyCard('Tags', p.tags.join(', '), { extra: h('span.counter', `${tagsCharCount(p.tags)} characters`) })),
        card('Keep a copy', h('p.muted', 'Save everything as one text file (title, description, tags) or as the full project file.'),
          h('div.row', btn('Download metadata.txt', () => download(`${safeName}_metadata.txt`, exportText(S.project)), { ic: 'download' }), btn('Download project.json', () => download(`${safeName}_project.json`, JSON.stringify(S.project, null, 2), 'application/json'), { ic: 'download', kind: 'ghost' }))))));
}
