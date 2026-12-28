// Operations shared by the REST API (browser) and the MCP tools (LLMs).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as store from './store.mjs';
import * as ws from './workspace.mjs';
import * as scripts from './scripts.mjs';
import { normalizeTags, parseChapters, analyzeProject, chaptersToText, composeDescription } from '../shared/analyze.mjs';
import { tagMode } from '../shared/ask.mjs';
import { parseDuration } from '../shared/format.mjs';

const now = () => new Date().toISOString();
const { httpError, newId } = store;

export const PORT = Number(process.env.LAUNCHPAD_PORT) || 4477;
export const BASE_URL = `http://127.0.0.1:${PORT}`;

// ---------- Suggestions (options an LLM offers; the user accepts them with one click) ----------
export const SUGGESTION_KINDS = {
  title: 'A title option (string).',
  description: 'A complete description draft (string, without the chapter list: chapters are added automatically).',
  tags: 'A set of tags (array of strings, or one comma-separated string).',
  chapters: 'A full chapter list (array of {time:"m:ss", title}, or text with one "m:ss Title" per line).',
  hashtags: 'Hashtags to end the description (string such as "#one #two #three").',
  thumbnail_text: 'Short text for the thumbnail (string).',
  thumbnail_concept: 'A thumbnail concept described in words (string).',
  idea: 'A video idea or angle (string).',
  keyword: 'A search phrase viewers would type (string).',
};

const oneLine = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '');
function normalizeSuggestionValue(kind, value) {
  const isText = (v) => typeof v === 'string' || typeof v === 'number';
  if (kind === 'tags') {
    if (!(isText(value) || (Array.isArray(value) && value.every(isText)))) throw httpError(400, 'tags: give an array of strings, or one comma-separated string.');
    const tags = normalizeTags(Array.isArray(value) ? value.map(String) : String(value).split(','));
    if (!tags.length) throw httpError(400, 'tags: give at least one tag.');
    return tags;
  }
  if (kind === 'chapters') {
    if (!(typeof value === 'string' || (Array.isArray(value) && value.every((c) => c && typeof c === 'object' && !Array.isArray(c))))) throw httpError(400, 'chapters: give an array of {time, title}, or text with one "m:ss Title" per line.');
    const list = Array.isArray(value)
      ? value.map((c) => ({ t: parseDuration(c.t ?? c.time ?? c.start), title: String(c.title || '').trim().slice(0, 200) }))
      : parseChapters(value);
    if (list.length < 1 || list.some((c) => c.t == null)) throw httpError(400, 'chapters: each item needs a time such as "1:23" and a title.');
    return list.sort((a, b) => a.t - b.t);
  }
  if (!isText(value)) throw httpError(400, `${kind}: each option must be text, not ${Array.isArray(value) ? 'an array' : typeof value}.`);
  const text = String(value).trim().slice(0, kind === 'description' ? 20000 : 2000);
  if (!text) throw httpError(400, 'Empty suggestion.');
  return kind === 'title' ? text.replace(/\s*[\r\n]+\s*/g, ' ') : text;
}
/** The open or finished request an answer refers to; a wrong id is an error, so an LLM notices instead of answering into the void. */
function findRequest(p, requestId) {
  if (!requestId) return null;
  const r = p.requests.find((x) => x.id === requestId);
  if (!r) throw httpError(404, `No request "${requestId}" in this project. Call list_requests for the open ones.`);
  return r;
}

export function addSuggestions(projectId, { kind, items, source, requestId, mode, model }) {
  if (!SUGGESTION_KINDS[kind]) throw httpError(400, `Unknown kind "${kind}". Use one of: ${Object.keys(SUGGESTION_KINDS).join(', ')}.`);
  if (!Array.isArray(items) || !items.length) throw httpError(400, 'items must be a non-empty array.');
  const added = [];
  const project = store.mutateProject(projectId, (p) => {
    const request = findRequest(p, requestId);
    for (const item of items.slice(0, 40)) {
      const raw = item && typeof item === 'object' && !Array.isArray(item) && 'value' in item ? item : { value: item };
      const value = normalizeSuggestionValue(kind, raw.value);
      const same = p.suggestions.find((s) => s.kind === kind && JSON.stringify(s.value) === JSON.stringify(value) && s.status !== 'dismissed');
      if (same) continue;
      const s = { id: newId('s'), kind, value, rationale: String(raw.why || raw.rationale || '').slice(0, 600), source: String(source || 'AI').slice(0, 60), status: 'new', requestId: requestId || null, createdAt: now() };
      if (kind === 'tags') {
        s.mode = (raw.mode || mode || (request ? tagMode(request.prompt) : 'replace')) === 'add' ? 'add' : 'replace';
        if (s.mode === 'add') {
          const have = new Set((p.tags || []).map(t => t.toLowerCase()));
          s.value = value.filter(t => !have.has(t.toLowerCase()));
          if (!s.value.length) continue;
        }
      }
      if (model) s.model = oneLine(model, 80);
      p.suggestions.push(s); added.push(s);
    }
    if (request?.status === 'open') { request.status = 'done'; request.doneAt = now(); request.response = `${added.length} ${kind} suggestion${added.length === 1 ? '' : 's'}`; }
    if (p.suggestions.length > 400) p.suggestions = p.suggestions.filter((s) => s.status !== 'dismissed').slice(-400);
  });
  return { project, added };
}

/** accept = apply to the project; dismiss = hide. */
/** Marks AI suggestions as looked at: they stay on their list, they just stop counting (and showing) as "new". */
export function markSuggestionsSeen(projectId, ids) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).map(String));
  const p = store.getProject(projectId);   // throws for an unknown id
  if (!p.suggestions.some((s) => wanted.has(s.id) && !s.seen)) return p;   // nothing to write
  return store.mutateProject(projectId, (q) => { for (const s of q.suggestions) if (wanted.has(s.id)) s.seen = true; });
}
export function resolveSuggestion(projectId, suggestionId, action) {
  return store.mutateProject(projectId, (p) => {
    const s = p.suggestions.find((x) => x.id === suggestionId);
    if (!s) throw httpError(404, 'No such suggestion.');
    if (action === 'dismiss') { s.status = 'dismissed'; return; }
    if (action === 'restore') { s.status = 'new'; return; }
    if (action !== 'accept') throw httpError(400, 'action must be accept, dismiss or restore.');
    s.status = 'accepted';
    switch (s.kind) {
      case 'title':
        if (p.title && !p.titles.some((t) => t.text === p.title)) p.titles.push({ id: newId('c'), text: p.title, source: 'me' });
        if (!p.titles.some((t) => t.text === s.value)) p.titles.push({ id: newId('c'), text: s.value, source: s.source, note: s.rationale });
        p.title = s.value; break;
      case 'description': p.description = s.value; break;
      case 'tags': p.tags = s.mode === 'add' ? normalizeTags([...(p.tags || []), ...s.value]) : normalizeTags(s.value); break;   // replace by default
      case 'chapters': p.chapters = s.value; p.chaptersDraft = ''; break;
      case 'hashtags': p.description = String(p.description || '').replace(/\n*(\s*#[\p{L}\p{N}_]+)+\s*$/u, '').trimEnd() + '\n\n' + s.value; break;
      case 'thumbnail_text': p.idea = { ...p.idea, thumbText: s.value }; break;
      case 'keyword': p.idea = { ...p.idea, keyword: s.value }; break;
      default: break; // ideas and concepts stay in the list as accepted notes
    }
  });
}

// ---------- Requests (the user's "Ask AI" clicks, waiting for an LLM) ----------
export const REQUEST_KINDS = {
  titles: { label: 'Title options', answer: 'title', hint: 'Offer distinct, accurate titles that reflect the project and intended audience.' },
  description: { label: 'Description', answer: 'description', hint: 'Describe the video using the project notes and script.' },
  tags: { label: 'Tags', answer: 'tags', hint: 'Suggest relevant tags. Use mode "add" if the user requested additional tags.' },
  chapters: { label: 'Chapters', answer: 'chapters', hint: 'Use known timestamps. If timings are missing, explain what you need with complete_request.' },
  thumbnail_text: { label: 'Thumbnail text', answer: 'thumbnail_text', hint: 'Suggest readable short text that works with the title and artwork.' },
  thumbnail_review: { label: 'Thumbnail critique', answer: 'feedback', hint: 'Review each thumbnail using get_thumbnail and add_feedback with the variant label.' },
  package_review: { label: 'Title + thumbnail critique', answer: 'feedback', hint: 'Review how the title and thumbnail work together and use add_feedback with target "package".' },
  ideas: { label: 'Video ideas', answer: 'idea', hint: 'Offer ideas that fit the project notes and intended audience.' },
  custom: { label: 'Custom request', answer: 'any', hint: 'Do what the prompt asks, answering with suggest and/or add_feedback.' },
};
export function addRequest(projectId, { kind, prompt }) {
  if (!REQUEST_KINDS[kind]) throw httpError(400, `Unknown request kind "${kind}".`);
  let request;
  const project = store.mutateProject(projectId, (p) => {
    request = { id: newId('r'), kind, prompt: String(prompt || '').slice(0, 2000), status: 'open', createdAt: now(), doneAt: null, response: '' };
    p.requests.push(request);
    if (p.requests.length > 60) p.requests = p.requests.slice(-60);
  });
  return { project, request };
}
export function completeRequest(projectId, requestId, note, status = 'done') {
  return store.mutateProject(projectId, (p) => {
    const r = p.requests.find((x) => x.id === requestId);
    if (!r) throw httpError(404, 'No such request.');
    r.status = status; r.doneAt = now(); if (note) r.response = String(note).slice(0, 1000);
  });
}
export function openRequests() {
  const out = [];
  for (const p of store.listProjects()) {
    for (const r of p.requests || []) {
      if (r.status !== 'open') continue;
      const kind = REQUEST_KINDS[r.kind] || REQUEST_KINDS.custom;
      out.push({ project_id: p.id, project: p.name, request_id: r.id, kind: r.kind, asked: r.createdAt, user_note: r.prompt || '', how_to_answer: kind.hint, answer_with: kind.answer === 'feedback' ? 'add_feedback (pass request_id)' : `suggest (kind "${kind.answer}", pass request_id)` });
    }
  }
  return out;
}

export const FEEDBACK_TARGETS = ['thumbnail', 'title', 'package', 'description', 'tags', 'chapters', 'project'];
export function addFeedback(projectId, { target, label, rating, text, source, requestId, model }) {
  if (typeof text !== 'string' || !text.trim()) throw httpError(400, 'text is required.');
  const where = target == null || target === '' ? 'package' : target;
  if (!FEEDBACK_TARGETS.includes(where)) throw httpError(400, `target must be one of: ${FEEDBACK_TARGETS.join(', ')}.`);
  const score = rating == null || rating === '' ? null : Number(rating);
  if (score != null && !(score >= 1 && score <= 10)) throw httpError(400, 'rating must be a number from 1 to 10 (or left out).');
  let entry;
  const project = store.mutateProject(projectId, (p) => {
    const request = findRequest(p, requestId);
    entry = { id: newId('f'), target: where, label: String(label || '').slice(0, 60), rating: score, text: text.slice(0, 4000), source: String(source || 'AI').slice(0, 60), createdAt: now() };
    if (model) entry.model = oneLine(model, 80);
    p.feedback.push(entry);
    if (p.feedback.length > 100) p.feedback = p.feedback.slice(-100);
    if (request?.status === 'open') { request.status = 'done'; request.doneAt = now(); request.response = 'Feedback added'; }
  });
  return { project, feedback: entry };
}

// ---------- Workspace import ----------
export const localImageUrl = (file, small = false) => '/api/local-image?path=' + encodeURIComponent(file) + (small ? '&small=1' : '');

/** Where the small JPEG copy of a workspace image is cached (the name changes when the file does). */
export function smallImageFile(file) {
  const st = fs.statSync(file);
  const key = crypto.createHash('sha1').update(`${path.resolve(file).toLowerCase()}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0, 20);
  return path.join(store.PATHS.cache, 'local-thumbs', key + '.jpg');
}
const hasSmall = (file) => { try { return fs.existsSync(smallImageFile(file)); } catch { return false; } };
/** Stores the small copy the browser made of a workspace image, so feeds of the creator's own videos load at once. */
export function saveSmallImage(file, buffer) {
  ws.readLocalImage(file).length;          // same guard as reading: inside the workspace, an image
  if (store.imageSize(buffer)?.type !== 'image/jpeg' || buffer.length > 600 * 1024) throw httpError(400, 'The small copy must be a JPEG under 600 KB.');
  const target = smallImageFile(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buffer);
  return { ok: true };
}

/** Reads the finished video's length from the project's workspace folder. */
export function detectLength(projectId) {
  const p = store.getProject(projectId);
  if (!p.source?.videoDir) throw httpError(400, 'This video was not imported from a folder, so there is no file to read. Type the length instead.');
  const { video } = findWorkspaceVideo(p.source.videoDir);
  const sec = video.finalVideo ? ws.mp4Duration(video.finalVideo) : null;
  if (!sec) throw httpError(404, 'No finished video file (.mp4) was found in this video\'s final-media folder. Type the length instead.');
  return { project: store.patchProject(projectId, { durationSec: sec }), file: video.finalVideo, durationSec: sec };
}

/** Makes (or refreshes) a channel profile from a workspace channel folder, copying its logo and banner into the app. */
export function ensureWorkspaceChannel(wsChannel) {
  let channel = store.listChannels().find((c) => c.sourceKey === wsChannel.key);
  const patch = { sourceKey: wsChannel.key, source: 'workspace' };
  if (!channel) Object.assign(patch, { name: wsChannel.name, handle: wsChannel.handle || '' });
  channel = store.saveChannel({ ...(channel || {}), ...patch });
  const dir = store.channelDir(channel.id);
  const copy = (from, name) => {
    if (!from || !fs.existsSync(from)) return null;
    const target = name + path.extname(from).toLowerCase();
    if (!fs.existsSync(path.join(dir, target))) fs.copyFileSync(from, path.join(dir, target));
    return target;
  };
  const next = { ...channel };
  if (!channel.avatarFile) next.avatarFile = copy(wsChannel.iconPath, 'avatar');
  if (!channel.bannerFile) next.bannerFile = copy(wsChannel.bannerPath, 'banner');
  return next.avatarFile !== channel.avatarFile || next.bannerFile !== channel.bannerFile ? store.saveChannel(next) : channel;
}

export function findWorkspaceVideo(videoDir) {
  const scan = ws.scanWorkspace();
  const key = path.resolve(String(videoDir)).replace(/\\/g, '/').toLowerCase();
  for (const c of scan.channels) for (const v of c.videos) if (v.key.toLowerCase() === key) return { channel: c, video: v };
  throw httpError(404, 'That folder is not a video inside the workspace. Use list_workspace_videos for valid paths.');
}

/** Creates a project from a video folder on disk: title, description, tags, chapters, script and its newest thumbnails. */
export function importWorkspaceVideo({ videoDir, metaFile, maxThumbs = 4, thumbPaths }) {
  const { channel: wsChannel, video } = findWorkspaceVideo(videoDir);
  const existing = store.listProjects().find((p) => p.source?.videoDir === video.dir && (!metaFile || p.source?.metaFile === metaFile));
  if (existing) return { project: existing, created: false };
  const channel = ensureWorkspaceChannel(wsChannel);
  const metaPath = metaFile || video.metaFiles.find((f) => !/_[a-z]{2}\.txt$/i.test(f)) || video.metaFiles[0] || null;
  const meta = metaPath ? ws.parseMetaFile(ws.readLocalText(metaPath)) : { title: '', description: '', tags: [], chapters: [] };
  const scriptText = video.scriptFile ? ws.readLocalText(video.scriptFile) : '';
  let project = store.createProject({
    name: video.name, channelId: channel.id, language: video.language || wsChannel.language || store.getSettings().language,
    // video.json holds the chosen title; the first line of the metadata file is only a fallback (it can be a placeholder).
    title: video.jsonTitle || meta.title || video.name || '', description: meta.description, tags: meta.tags, chapters: meta.chapters,
    script: { text: scriptText, sourcePath: video.scriptFile || '' },
    durationSec: video.finalVideo ? ws.mp4Duration(video.finalVideo) : null,
    source: { kind: 'workspace', videoDir: video.dir, metaFile: metaPath },
  });
  const chosen = (thumbPaths && thumbPaths.length ? video.thumbs.filter((t) => thumbPaths.includes(t.path)) : video.thumbs.slice(0, maxThumbs));
  for (const t of chosen.slice(0, 9)) {
    try { project = store.addThumbnail(project.id, { buffer: ws.readLocalImage(t.path), filename: t.name, sourcePath: t.path }).project; } catch { /* unreadable image: skip */ }
  }
  return { project, created: true };
}

/** The channel's other videos, read from the workspace for local previews. */
export function localChannelVideos(channelId, { excludeDir } = {}) {
  const channel = store.getChannel(channelId);
  if (!channel?.sourceKey) return [];
  const wsChannel = ws.scanWorkspace().channels.find((c) => c.key === channel.sourceKey);
  if (!wsChannel) return [];
  return wsChannel.videos.filter((v) => v.thumbs.length && v.dir !== excludeDir).map((v) => {
    const metaPath = v.metaFiles[0];
    let title = v.title;
    try { if (!v.jsonTitle && metaPath) title = ws.parseMetaFile(ws.readLocalText(metaPath)).title || title; } catch { /* keep folder title */ }
    return { id: 'local-' + crypto.createHash('sha1').update(v.dir).digest('hex').slice(0, 10), title, channelName: channel.name,
      channelAvatarUrl: channel.avatarFile ? `/media/channels/${channel.id}/${channel.avatarFile}` : null,
      durationSec: v.finalVideo ? ws.mp4Duration(v.finalVideo) : null, tags: [],
      thumbUrl: localImageUrl(v.thumbs[0].path, true), thumbPath: v.thumbs[0].path, small: hasSmall(v.thumbs[0].path), local: true, dir: v.dir };
  });
}

// ---------- Views for LLMs ----------
/** Where the script is: the file in the video's script folder when there is one (read fresh by get_script), else the pasted text. */
function scriptSummary(p) {
  try {
    const dir = scripts.scriptDir(p);
    if (dir) {
      const files = scripts.scriptFiles(dir), live = scripts.defaultScript(files);
      if (live) return { available: true, file: path.join(dir, live).replace(/\\/g, '/'), hint: 'read it with get_script (the file on disk, the only copy that counts)' };
    }
  } catch { /* folder outside the workspace: fall back to the pasted copy */ }
  return { available: !!p.script?.text, chars: p.script?.text?.length || 0, hint: p.script?.text ? 'read it with get_script' : 'none loaded' };
}
const brief =(checks) => (checks || []).filter((c) => c.level !== 'ok').map((c) => `[${c.level}] ${c.label}${c.detail ? ' — ' + c.detail : ''}`);

export function projectView(p, { include = [] } = {}) {
  const a = analyzeProject(p);
  const channel = p.channelId ? store.getChannel(p.channelId) : null;
  const dir = store.projectDir(p.id);
  const view = {
    id: p.id, name: p.name, url: `${BASE_URL}/#/p/${p.id}`,
    channel: channel ? { name: channel.name, handle: channel.handle || null } : null,
    language: p.language, region: p.region, duration: p.durationSec ?? null,
    idea: p.idea,
    title: p.title, title_problems: brief(a.title.checks), // every option already on the user's list (saved ones and suggestions not yet decided), so "more options" means new ones
    title_candidates: [...new Set([...(p.titles || []).map((t) => t.text), ...(p.suggestions || []).filter((s) => s.status === 'new' && s.kind === 'title').map((s) => s.value)])],
    thumbnails: (p.thumbnails || []).map((t) => ({ label: t.label, active: t.id === p.activeThumb, size: `${t.w}x${t.h}`, kb: Math.round(t.bytes / 1024), file: path.join(dir, t.file) })),
    thumbnail_problems: brief(a.thumbnail.checks),
    description: p.description, description_problems: brief(a.description.checks),
    tags: p.tags, tags_problems: brief(a.tags.checks),
    chapters: chaptersToText(p.chapters), chapters_problems: brief(a.chapters.checks),
    readiness: a.readiness.done === a.readiness.total ? '100%: everything on the launch checklist is done' : `${a.readiness.percent}% done. Still to do: ${a.readiness.items.filter((i) => !i.done).map((i) => i.label).join('; ')}`,
    open_requests: (p.requests || []).filter((r) => r.status === 'open').map((r) => ({ request_id: r.id, kind: r.kind, user_note: r.prompt })),
    pending_suggestions: (p.suggestions || []).filter((s) => s.status === 'new').length,
    script: scriptSummary(p),
  };
  if (include.includes('suggestions')) view.suggestions = (p.suggestions || []).filter((s) => s.status !== 'dismissed').map((s) => ({ kind: s.kind, value: s.value, status: s.status, by: s.source }));
  if (include.includes('feedback')) view.feedback = (p.feedback || []).map((f) => ({ target: f.target, label: f.label, rating: f.rating, text: f.text, by: f.source }));
  if (include.includes('paste_ready')) view.paste_ready_description = composeDescription(p);
  return view;
}
