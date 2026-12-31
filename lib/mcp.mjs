// Local video project tools, scripts, timeline editing and export over stdio.
// mcp-stdio.mjs dispatches JSON-RPC messages from local clients.
import { ensureApp } from './open-app.mjs';
import {localFetch,permissionFor} from './access.mjs';
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.mjs';
import * as ws from './workspace.mjs';
import * as act from './actions.mjs';
import * as scripts from './scripts.mjs';
import * as live from './live.mjs';
import { analyzeTitle, analyzeDescription, analyzeTags, analyzeChapters, normalizeTags, parseChapters } from '../shared/analyze.mjs';
import { parseDuration } from '../shared/format.mjs';
import { playbookMarkdown } from '../shared/playbook.mjs';
import * as ai from './ai.mjs';
import * as editor from './editor.mjs';
import * as editAsk from './edit-ask.mjs';
import { agentRestart } from './restart.mjs';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `Launchpad manages local video projects. Use list_projects and get_project to find the relevant project. Write in the project language.
Use suggest for options, add_feedback for reviews, and update_project for changes the user requested. Only choose a title or thumbnail with explicit approval. get_playbook offers optional writing tips.
For shared scripts, use script_join, script_read and the live editing tools. Respect blocks currently in use.
Use edit_inspect and edit_command for timeline changes. Never rebuild an existing timeline with a script: edit what is there (remove, ripple, replace); Launchpad refuses rebuilds. Save the draft with edit_save before exporting. Report any unfinished work on a timeline note as partly or not_done.
list_requests shows open requests. If the user assigns you as a responder, use wait_for_request to receive and answer them.
Only request an app restart when authorized by the user.`;

// ---------- helpers ----------
/** app_status: which build is running, and what the last restart brought (or why it failed). */
// Timeline edits always run in the running Launchpad. Inside the server: directly; elsewhere: over HTTP, and
// only when Launchpad is not running, straight to the files.
async function editRun(id, commands, opts) {
  opts = { ...opts, agent: true, by: !opts?.by || /^creator$/i.test(opts.by) ? 'An agent' : opts.by };   // an agent never edits under the creator's name: the rebuild guard and Undo go by it
  if (globalThis.__launchpadServer) return editor.run(id, commands, opts);
  let res; try { res = await localFetch(`${act.BASE_URL}/api/editor/${encodeURIComponent(id)}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ by: opts?.by, agent: true, closeNote: opts?.closeNote, asked: opts?.asked, commands }), signal: AbortSignal.timeout(120000) }); }
  catch { return editor.run(id, commands, opts); }
  const j = await res.json().catch(() => ({})); if (!res.ok) throw Object.assign(new Error(j.error || res.statusText), { status: res.status }); return j;
}
async function editDescribe(id) {
  if (globalThis.__launchpadServer) return editor.describe(id);
  try { const r = await localFetch(`${act.BASE_URL}/api/editor/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(30000) }); if (r.ok) return await r.json(); } catch { /* not running */ }
  return editor.describe(id);
}
/** POST / GET to the running app; inside the app (or with it not running) the local fallback. */
async function editPost(id, url, body, local) {
  if (globalThis.__launchpadServer) return local();
  let res; try { res = await localFetch(act.BASE_URL + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) }); }
  catch { return local(); }
  const j = await res.json().catch(() => ({})); if (!res.ok) throw Object.assign(new Error((j.error || res.statusText) + (j.detail ? ' Detail: ' + j.detail : '')), { status: res.status }); return j;
}
async function editGet(id, url, local) {
  if (globalThis.__launchpadServer) return local();
  try { const r = await localFetch(act.BASE_URL + url, { signal: AbortSignal.timeout(30000) }); if (r.ok) return await r.json(); } catch { /* not running */ }
  return local();
}
const buildInfo = () => localFetch(act.BASE_URL + '/api/app/about', { signal: AbortSignal.timeout(1500) }).then((r) => r.json())
  .then((a) => ({ started: new Date(a.startedAt).toISOString(), code: a.code, newer_code_on_disk: a.newerOnDisk, last_restart: a.restart?.last || null, restart_failed: a.restart?.failed || null })).catch(() => undefined);
const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] });
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const PROJECT_ID = str('Project id from list_projects (starts with "p_").');
const pid = (args) => { if (!args.project_id) throw store.httpError(400, 'project_id is required (see list_projects).'); return args.project_id; };
const problems = (res) => res.checks.filter((c) => c.level !== 'ok').map((c) => ({ level: c.level, problem: c.label, detail: c.detail || undefined }));
const noteActivity = (tool, client) => { try { store.writeJson(path.join(store.DATA, 'mcp-activity.json'), { ts: Date.now(), tool, client: client || null }); } catch { /* not important */ } };

// ---------- tools ----------
const TOOLS = [
  {
    name: 'app_status', title: 'App status',
    description: 'Check whether Launchpad is running and list its build, data folder and local profiles.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => {
      let running = false;
      try { running = (await localFetch(act.BASE_URL + '/api/ping', { signal: AbortSignal.timeout(1500) })).ok; } catch { /* not running */ }
      const exe = path.join(store.ROOT, 'Launchpad.exe');
      const command = process.platform === 'win32' && fs.existsSync(exe)
        ? `explorer.exe "${exe}"` : `"${process.execPath}" "${path.join(store.ROOT, 'app.mjs')}"`;
      return text({ app_url: act.BASE_URL, app_running: running, start_command: running ? undefined : command,
        channels: store.listChannels().map((c) => ({ id: c.id, name: c.name, handle: c.handle || null })), data_folder: store.DATA, build: running ? await buildInfo() : undefined });
    },
  },
  {
    name: 'restart_app', title: 'Restart Launchpad to load new code',
    description: 'Request a user-authorized restart and supply a short reason. The new code is first started on a test port (if it does not start, nothing restarts and you get the error). While the user is typing, dragging, playing a video or has a dialog or an unsaved script block open, nothing restarts: the answer says when to try again, and the user is offered "Restart now / Later". Otherwise the window saves, the app restarts in the same window and comes back on the same page with "Launchpad updated: <reason>". A new build that does not answer within 25 s is stopped and the previous version keeps running.',
    inputSchema: { type: 'object', properties: { reason: str('Explain what changed in one line, e.g. "Title & thumbnail: two columns, bigger card".'), wait_seconds: { type: 'number', description: 'Optional: keep waiting up to this many seconds (max 120) for a quiet moment instead of returning at once while the user is busy.' } }, required: ['reason'] },
    run: async (a, session) => { const r = await agentRestart(a, { client: session.client || 'An agent', inProcess: ai.isHosted() }); return { ...text(r.text), isError: !r.ok }; },
  },
  {
    name: 'list_projects', title: 'List projects',
    description: 'All video projects with their id, name, current title and how many "Ask AI" requests are waiting.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async (a, session, {permission}) => text((permission.project ? [store.getProject(permission.project)] : store.listProjects()).map((p) => ({ id: p.id, name: p.name, title: p.title, updated: p.updatedAt, open_requests: (p.requests || []).filter((r) => r.status === 'open').length }))),
  },
  {
    name: 'get_project', title: 'Read a project',
    description: 'Read a project, its metadata, thumbnails, open requests and checks. Include suggestions, feedback or the formatted description as needed.',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, include: { type: 'array', items: { type: 'string', enum: ['suggestions', 'feedback', 'paste_ready'] } } }, required: ['project_id'] },
    annotations: { readOnlyHint: true },
    run: async (a) => text(act.projectView(store.getProject(pid(a)), { include: a.include || [] })),
  },
  {
    name: 'create_project', title: 'Create a project',
    description: 'Start a new video project. Returns its id and the link to open it in the app.',
    inputSchema: { type: 'object', properties: { name: str('Working name of the video.'), title: str('Draft title, if there is one.'), topic: str('What the video is about, one or two sentences.'), keyword: str('Main search phrase viewers would type.'), audience: str('Who it is for.'), channel_id: str('Channel id from app_status.'), language: str('Two-letter language code, e.g. "en".'), region: str('Two-letter country code, e.g. "US".') }, required: ['name'] },
    run: async (a) => {
      if (!a.name.trim()) throw store.httpError(400, 'name is required.');
      if (a.channel_id && !store.listChannels().some((c) => c.id === a.channel_id)) throw store.httpError(404, `No channel "${a.channel_id}". app_status lists the channel ids.`);
      const p = store.createProject({ name: a.name.trim().slice(0, 120), title: (a.title || '').slice(0, 500), channelId: a.channel_id || store.listChannels()[0]?.id || null,
        ...(a.language ? { language: a.language } : {}), ...(a.region ? { region: a.region } : {}),
        idea: { topic: a.topic || '', keyword: a.keyword || '', audience: a.audience || '', angle: '', thumbText: '', notes: '' } });
      return text({ id: p.id, url: `${act.BASE_URL}/#/p/${p.id}` });
    },
  },
  {
    name: 'update_project', title: 'Set project fields',
    description: 'Directly set fields of a project. Use this only when the user asked you to set a value; to offer options use suggest instead. Returns the problems the checks find in the new values.',
    inputSchema: { type: 'object', properties: {
      project_id: PROJECT_ID, name: str('Project name.'), title: str('The video title.'), description: str('The description body, without the chapter list.'),
      tags: { type: 'array', items: { type: 'string' }, description: 'Replaces all tags.' },
      chapters: { type: 'array', description: 'Replaces all chapters.', items: { type: 'object', properties: { time: str('Start, "m:ss" or "h:mm:ss".'), title: str('Chapter title.') }, required: ['time', 'title'] } },
      duration: str('Video length, "m:ss" or "h:mm:ss".'), topic: str('What the video is about.'), keyword: str('Main search phrase.'), audience: str('Who it is for.'), angle: str('The angle or promise.'),
      thumbnail_text: str('Text planned for the thumbnail.'), script: str('The full script or transcript text, for a video without a script file. A video imported from its folder keeps its script in that folder (see get_script); this does not change that file.'),
    }, required: ['project_id'] },
    run: async (a) => {
      // Refuse what cannot be understood instead of saving something else: a wrong time must not wipe the chapters.
      const chapters = a.chapters?.map((c) => ({ t: parseDuration(c.time), title: c.title.trim().slice(0, 200) }));
      if (chapters?.some((c) => c.t == null)) throw store.httpError(400, 'chapters: every item needs a time such as "0:00" or "1:02:03". Nothing was saved.');
      const duration = a.duration === undefined || a.duration === '' ? undefined : parseDuration(a.duration);
      if (duration === null) throw store.httpError(400, 'duration must look like "12:34" or "1:02:03". Nothing was saved.');
      const limits = { name: 120, title: 500, description: 20000 };
      const p = store.mutateProject(pid(a), (p) => {
        for (const [arg, field] of [['name', 'name'], ['title', 'title'], ['description', 'description']]) if (a[arg] !== undefined) p[field] = a[arg].slice(0, limits[arg]);
        if (a.tags !== undefined) p.tags = normalizeTags(a.tags);
        if (chapters) { p.chapters = chapters.sort((x, y) => x.t - y.t); p.chaptersDraft = ''; }
        if (a.duration !== undefined) p.durationSec = duration ?? null;
        if (a.script !== undefined) p.script = { text: a.script.slice(0, 400000), sourcePath: '' };
        const idea = { ...p.idea };
        for (const [arg, field] of [['topic', 'topic'], ['keyword', 'keyword'], ['audience', 'audience'], ['angle', 'angle'], ['thumbnail_text', 'thumbText']]) if (a[arg] !== undefined) idea[field] = String(a[arg]);
        p.idea = idea;
      });
      const v = act.projectView(p);
      return text({ saved: true, title_problems: v.title_problems, description_problems: v.description_problems, tags_problems: v.tags_problems, chapters_problems: v.chapters_problems, readiness: v.readiness });
    },
  },
  {
    name: 'suggest', title: 'Offer options to the user',
    description: `Add options to a project. They show up live in the app, where the user accepts or dismisses each with one click. Kinds: ${Object.entries(act.SUGGESTION_KINDS).map(([k, d]) => `"${k}" = ${d}`).join(' ')} Give a short "why" for each so the user can choose. If you are answering an "Ask AI" request, pass its request_id so it is marked done.`,
    inputSchema: { type: 'object', properties: {
      project_id: PROJECT_ID, kind: { type: 'string', enum: Object.keys(act.SUGGESTION_KINDS) },
      items: { type: 'array', minItems: 1, description: 'The options.', items: { type: 'object', properties: { value: { description: 'The option itself (string; for tags an array of strings; for chapters an array of {time, title}).' }, why: str('One line: the angle or reason.') }, required: ['value'] } },
      request_id: str('Id of the "Ask AI" request this answers, if any.'), source: str('Your name as it should appear in the app, e.g. "Claude" or "Codex".'),
      mode: { type: 'string', enum: ['replace', 'add'], description: 'Tags only. "replace" (the default): accepting the set replaces all current tags. "add": only when the user asked to add a few more; give just the new tags, which are appended.' },
    }, required: ['project_id', 'kind', 'items'] },
    run: async (a, ctx) => {
      const { added } = act.addSuggestions(pid(a), { kind: a.kind, items: a.items, source: a.source || ctx.client || 'AI', requestId: a.request_id, mode: a.mode });
      return text(`Added ${added.length} ${a.kind} suggestion${added.length === 1 ? '' : 's'}${a.items.length - added.length ? ` (${a.items.length - added.length} duplicates skipped)` : ''}. The user sees them now at ${act.BASE_URL}/#/p/${a.project_id}`);
    },
  },
  {
    name: 'get_playbook', title: 'Writing tips',
    description: 'Optional suggestions for titles, thumbnails and tags.',
    inputSchema: { type: 'object', properties: { topic: { type: 'string', enum: ['titles', 'thumbnails', 'tags', 'all'], description: 'Which part to return. Default: all.' } } },
    run: async (a) => text(playbookMarkdown({ topic: a.topic || 'all' })),
  },
  {
    name: 'check_metadata', title: 'Review draft metadata',
    description: 'Check draft titles, descriptions, tags and chapter times without saving. Supply just a project ID to check the existing draft.',
    inputSchema: { type: 'object', properties: {
      titles: { type: 'array', items: { type: 'string' }, description: 'One or more draft titles.' }, description: str('Draft description.'),
      tags: { type: 'array', items: { type: 'string' } }, chapters: str('Chapter list as text, one "m:ss Title" per line.'),
      duration: str('Video length "m:ss", to validate the last chapter.'), keyword: str('Main search phrase, to check it is used.'), thumbnail_text: str('Planned thumbnail text, to check it does not just repeat the title.'),
      project_id: str('Recommended: the project these drafts are for. Its video length, search phrase and thumbnail text are then used; given alone, the project\'s current title, description, tags and chapters are checked.'),
    } },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const p = a.project_id ? store.getProject(a.project_id) : null;
      if (p && !a.titles && a.description === undefined && !a.tags && !a.chapters) {
        const v = act.projectView(p);
        return text({ checked: 'the project as it is now', title: p.title, title_problems: v.title_problems, description_problems: v.description_problems, tags_problems: v.tags_problems, chapters_problems: v.chapters_problems, readiness: v.readiness });
      }
      const ctx = { keyword: a.keyword ?? p?.idea?.keyword, thumbText: a.thumbnail_text ?? p?.idea?.thumbText, durationSec: parseDuration(a.duration) ?? p?.durationSec };
      const out = {};
      if (a.titles) out.titles = a.titles.map((t) => { const r = analyzeTitle(t, ctx); return { title: t, chars: r.stats.chars, problems: problems(r) }; });
      const chapters = a.chapters ? parseChapters(a.chapters) : null;
      if (a.description !== undefined) { const r = analyzeDescription(a.description, { ...ctx, chapters: chapters || p?.chapters, title: a.titles?.[0] ?? p?.title }); out.description = { chars: r.stats.chars, hashtags: r.hashtags, problems: problems(r) }; }
      if (a.tags) { const r = analyzeTags(normalizeTags(a.tags), ctx); out.tags = { count: r.stats.count, chars: r.stats.chars, problems: problems(r) }; }
      if (chapters) { const r = analyzeChapters(chapters, ctx.durationSec); out.chapters = { count: r.stats.count, parsed: chapters.length, problems: problems(r) }; }
      if (!Object.keys(out).length) throw store.httpError(400, 'Give at least one of titles, description, tags, chapters.');
      return text(out);
    },
  },
  {
    name: 'get_script', title: 'Read the script',
    description: 'Read the project script, including the current file from an approved workspace when linked. Use offset to page through a long script.',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, file: str('Optional: another .md file in the video\'s script folder, by name as listed in other_files.'), offset: { type: 'integer', minimum: 0, description: 'Character offset to start from.' }, max_chars: { type: 'integer', minimum: 500, maximum: 60000, description: 'Default 20000.' } }, required: ['project_id'] },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const p = store.getProject(pid(a));
      const page = (full, extra) => { const start = Math.min(Math.max(0, a.offset || 0), full.length), size = a.max_chars || 20000; return text({ ...extra, total_chars: full.length, offset: start, next_offset: start + size < full.length ? start + size : null, text: full.slice(start, start + size) }); };
      let disk;
      try { disk = scripts.openScript(p, a.file || null, { sync: false }); } catch { disk = { linked: false }; }   // a folder outside the workspace: fall back to the pasted copy
      if (a.file && disk.name !== a.file) throw store.httpError(404, disk.linked ? `No file "${a.file}" in the video's script folder. Files: ${(disk.files || []).map((f) => f.name).join(', ') || 'none'}.` : 'This video is not linked to a folder, so there are no script files.');
      if (disk.name) {
        return page(disk.text, { source: disk.path, file: disk.name, modified: new Date(disk.mtimeMs).toISOString(), live_script: disk.name === disk.defaultName,
          ...(a.offset ? {} : { other_files: disk.files.map((f) => f.name).filter((n) => n !== disk.name) }) });
      }
      const full = p.script?.text || '';
      if (!full) return text(disk.linked ? `No script file in ${disk.dir} and none pasted in the app.` : 'No script is loaded for this project. Ask the user to paste it in the app (Script step) or pass it with update_project.');
      return page(full, { source: p.script.sourcePath || 'pasted' });
    },
  },
  {
    name: 'script_join', title: 'Join the live script',
    description: 'Join the shared script with a display name. Use script_read and the live editing tools to keep the app in sync. blocks_in_use lists blocks currently being edited.',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, name: str('How you appear to the creator: your name and your task, e.g. "Claude – script review" or "Codex – script review". At most 60 characters.'), file: str('Optional: another .md directly in the video\'s script folder. Default: the live script.') }, required: ['project_id', 'name'] },
    run: async (a, ctx) => text(await live.agentCall('join', a, ctx)),
  },
  {
    name: 'script_read', title: 'Read the live script',
    description: 'The live script exactly as it is this moment, including what the creator typed a second ago (the file on disk can be up to a second behind). Copy old_text and anchor for script_replace and script_insert_after from here. Long scripts are paged with offset; also returns who is editing now and blocks_in_use (blocks open in someone\'s edit box, which cannot be changed until they close it).',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, file: str('Optional: another .md directly in the video\'s script folder. Default: the live script.'), offset: { type: 'integer', minimum: 0, description: 'Character offset to start from.' }, max_chars: { type: 'integer', minimum: 500, maximum: 60000, description: 'Default 20000.' } }, required: ['project_id'] },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => text(await live.agentCall('read', a, ctx)),
  },
  {
    name: 'script_replace', title: 'Replace text in the live script',
    description: 'Replace old_text with new_text in the live script, like the Edit tool: old_text must match the current text exactly once, line breaks included (copy it from script_read; add surrounding words when it is not unique). Only the words that differ are changed. Your name tag moves to that block and the new text flashes in your color in the editor. An empty or missing new_text deletes old_text. Fails with a clear message, changing nothing, when old_text is not found once, or when it touches a block someone has open in its edit box ("Block in use by Creator, retry later").',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, old_text: str('The exact text to replace; it must occur exactly once.'), new_text: str('The text to put in its place (empty deletes old_text).'), file: str('Optional: another .md directly in the video\'s script folder. Default: the live script.') }, required: ['project_id', 'old_text'] },
    run: async (a, ctx) => text(await live.agentCall('replace', a, ctx)),
  },
  {
    name: 'script_insert_after', title: 'Insert into the live script',
    description: 'Insert text right after anchor in the live script. anchor must match the current text exactly once (copy it from script_read). To add a paragraph after another, use the end of that paragraph as anchor and start text with a blank line, e.g. "\\n\\n[PICTURE: ...]". Your name tag moves there and the new text flashes in your color on the creator\'s screen. Refused, changing nothing, when the anchor is in a block someone has open in its edit box ("Block in use by ..., retry later").',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, anchor: str('Text that occurs exactly once; the new text goes right after it.'), text: str('The text to insert.'), file: str('Optional: another .md directly in the video\'s script folder. Default: the live script.') }, required: ['project_id', 'anchor', 'text'] },
    run: async (a, ctx) => text(await live.agentCall('insert_after', a, ctx)),
  },
  {
    name: 'get_thumbnail', title: 'Look at a thumbnail',
    description: 'Returns one of the project\'s thumbnail drafts as an image so you can critique it (readability at small size, focal point, clash with the title). Also returns the local file path.',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, label: str('Variant label such as "A" or "B". Default: the active one.') }, required: ['project_id'] },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const p = store.getProject(pid(a));
      const t = a.label ? p.thumbnails.find((x) => x.label.toLowerCase() === String(a.label).toLowerCase()) : p.thumbnails.find((x) => x.id === p.activeThumb) || p.thumbnails[0];
      if (!t) throw store.httpError(404, p.thumbnails.length ? `No thumbnail labelled "${a.label}". Labels: ${p.thumbnails.map((x) => x.label).join(', ')}.` : 'This project has no thumbnails yet.');
      const dir = store.projectDir(p.id);
      // Only an image file sitting directly in this project's folder is ever read.
      if (!/^[\w-]{1,64}$/.test(String(t.id)) || !/^[\w-]+\.(png|jpe?g|gif|webp)$/i.test(String(t.file)) || path.dirname(path.resolve(dir, t.file)) !== path.resolve(dir)) throw store.httpError(400, 'This thumbnail entry does not point at an image in the project folder.');
      const small = path.join(dir, `preview_${t.id}.jpg`);
      const file = store.checkData(fs.existsSync(small) ? small : path.join(dir, t.file));
      if (!fs.existsSync(file)) throw store.httpError(404, `The image file of thumbnail ${t.label} is missing from the project folder.`);
      const info = `Thumbnail ${t.label} (${t.w}x${t.h}, ${Math.round(t.bytes / 1024)} KB). Title it goes with: "${p.title}". File: ${path.join(dir, t.file)}`;
      const stat = fs.statSync(file);
      if (stat.size > 900 * 1024) return text(info + '\nThe image is too large to send here and no small preview exists yet (the app makes one when the project is opened in a browser). If you can read local files, open the file path above.');
      return { content: [{ type: 'text', text: info }, { type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: file === small ? 'image/jpeg' : t.type }] };
    },
  },
  {
    name: 'add_thumbnail', title: 'Add a thumbnail',
    description: 'Add a finished thumbnail image from disk to an existing project as a new variant (A, B, C ...). It is copied into the project and the user sees it at once in Title & thumbnail. Set use to true only when the user picked this one: it then becomes the chosen thumbnail. The first thumbnail of a project is chosen by itself. An image the project already holds is not added twice. Only the Launchpad draft changes.',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, file: str('Absolute path of a PNG, JPG, GIF or WebP inside the workspace folders.'), label: str('Variant letter, e.g. "B". Default: the next free one.'), use: { type: 'boolean', description: 'Also make it the chosen thumbnail. Default false.' } }, required: ['project_id', 'file'] },
    run: async (a) => {
      const p = store.getProject(pid(a)); const buffer = ws.readLocalImage(a.file); const dir = store.projectDir(p.id);
      const same = p.thumbnails.find((t) => { try { return t.bytes === buffer.length && fs.readFileSync(path.join(dir, path.basename(String(t.file)))).equals(buffer); } catch { return false; } });
      const t = same || store.addThumbnail(p.id, { buffer, filename: path.basename(a.file), label: a.label, sourcePath: a.file }).thumbnail;
      const now = a.use ? store.patchProject(p.id, { activeThumb: t.id }) : store.getProject(p.id);
      return text({ added: !same, already_there: same ? true : undefined, label: t.label, size: `${t.w}x${t.h}`, chosen: now.activeThumb === t.id, thumbnail_problems: act.projectView(now).thumbnail_problems, url: `${act.BASE_URL}/#/p/${p.id}` });
    },
  },
  {
    name: 'use_thumbnail', title: 'Choose the thumbnail',
    description: 'Make one of the project\'s thumbnail variants the chosen one, as the Use button does. Only when the user picked it. Only the Launchpad draft changes.',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, label: str('Variant label from get_project, e.g. "B".') }, required: ['project_id', 'label'] },
    run: async (a) => {
      const p = store.getProject(pid(a)); const t = p.thumbnails.find((x) => x.label.toLowerCase() === a.label.trim().toLowerCase());
      if (!t) throw store.httpError(404, p.thumbnails.length ? `No thumbnail labelled "${a.label}". Labels: ${p.thumbnails.map((x) => x.label).join(', ')}.` : 'This project has no thumbnails yet: add one with add_thumbnail.');
      store.patchProject(p.id, { activeThumb: t.id });
      return text({ chosen: t.label, url: `${act.BASE_URL}/#/p/${p.id}` });
    },
  },
  {
    name: 'remove_thumbnail', title: 'Remove a thumbnail',
    description: 'Take one thumbnail variant out of a project, as its Delete button does. Only when the user asked to clean up or turned it down. The picture goes to Launchpad\'s trash folder; the original file on disk is not touched. The chosen thumbnail is refused: choose another first with use_thumbnail.',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, label: str('Variant label from get_project, e.g. "B".') }, required: ['project_id', 'label'] },
    run: async (a) => {
      const p = store.getProject(pid(a)); const t = p.thumbnails.find((x) => x.label.toLowerCase() === a.label.trim().toLowerCase());
      if (!t) throw store.httpError(404, `No thumbnail labelled "${a.label}". Labels: ${p.thumbnails.map((x) => x.label).join(', ') || 'none'}.`);
      if (p.activeThumb === t.id) throw store.httpError(409, `Thumbnail ${t.label} is the chosen one. Choose another with use_thumbnail first.`);
      store.removeThumbnail(p.id, t.id); const now = store.getProject(p.id);
      return text({ removed: t.label, left: now.thumbnails.map((x) => x.label), chosen: now.thumbnails.find((x) => x.id === now.activeThumb)?.label || null });
    },
  },
  {
    name: 'add_feedback', title: 'Record a critique',
    description: 'Save a critique that the user will read in the app: of a thumbnail variant, the title, the title+thumbnail package, the description, or the whole project. Be specific and actionable; rating is optional (1-10).',
    inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, target: { type: 'string', enum: ['thumbnail', 'title', 'package', 'description', 'tags', 'chapters', 'project'] }, label: str('For thumbnails: the variant label, e.g. "B".'), rating: { type: 'number', minimum: 1, maximum: 10 }, text: str('The critique.'), request_id: str('Id of the "Ask AI" request this answers, if any.'), source: str('Your name as it should appear.') }, required: ['project_id', 'target', 'text'] },
    run: async (a, ctx) => { act.addFeedback(pid(a), { target: a.target, label: a.label, rating: a.rating, text: a.text, source: a.source || ctx.client || 'AI', requestId: a.request_id }); return text('Feedback saved; the user sees it in the app.'); },
  },
  {
    name: 'list_requests', title: 'What the user asked the AI for',
    description: 'List open Ask AI requests and timeline notes with instructions for replying. Pass the request ID when adding suggestions or feedback.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => { const list = [...act.openRequests(), ...editAsk.openList()]; return text(list.length ? list : 'No open requests.'); },
  },
  {
    // The near-instant path when the client cannot sample: one call per request, nothing to read (lib/ai.mjs).
    name: 'wait_for_request', title: 'Answer Launchpad requests as they come (responder)',
    description: `For a session the user made the "Launchpad responder". Blocks until the user clicks Generate in the app (up to wait_seconds, default ${ai.WAIT_DEFAULT_S}), then returns a ready prompt with its request_id: answer exactly as the prompt asks, using nothing else (do not call other tools or read files; the one exception is a video edit request, kind "edit_note", or "edit_notes", whose prompt names the edit tools to use: change the video and talk on the notes with them first). Send the answer by calling wait_for_request again with request_id, answer (plain text in the asked format) and model (the model you run on); that saves it as suggestions and waits for the next one. When it returns "nothing yet", call it again.`,
    inputSchema: { type: 'object', properties: { request_id: str('The request you are answering (from the previous call).'), answer: str('Your answer to that request, plain text in the format the prompt asked for.'), model: str('The model you run on, as your app names it. Shown next to the answer.'), result: { type: 'string', enum: ['done', 'partly', 'not_done'], description: 'Required for a video edit request (kind "edit_note"): "done" only when every part of the request was done as asked. If any part couldn\'t be done, or you did something other than what was asked: "partly" or "not_done", and say what\'s missing (the note stays open for the creator).' }, could_not: { type: 'boolean', description: 'Older form of result "not_done".' }, wait_seconds: { type: 'integer', minimum: 5, maximum: ai.WAIT_MAX_S, description: `How long to wait for the next request (default ${ai.WAIT_DEFAULT_S}).` } } },
    run: async (a, session, extra = {}) => {
      const who = session.client || 'An agent';
      let out;
      if (ai.isHosted()) out = await ai.responderCall(a, { client: who, key: who, signal: extra.signal });
      else {
        session.responderKey ||= `${process.pid}`;
        let res;
        try { res = await localFetch(`${act.BASE_URL}/api/ai/wait`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...a, client: who, key: session.responderKey }), signal: AbortSignal.timeout(((Number(a.wait_seconds) || ai.WAIT_DEFAULT_S) + 20) * 1000) }); }
        catch (err) { return { ...text(err?.name === 'TimeoutError' ? 'Nothing yet. Call wait_for_request again.' : 'Launchpad is not running. Ask the user to open it, then call wait_for_request again.'), isError: err?.name !== 'TimeoutError' }; }
        out = await res.json().catch(() => ({}));
        if (!res.ok) return { ...text(out.error || `Launchpad answered ${res.status}.`), isError: true };
      }
      const head = out.saved ? `${out.saved} ` : '';
      if (!out.job) return text(`${head}Nothing yet. Call wait_for_request again to keep waiting.`);
      const { image, ...job } = out.job;
      const first = job.kind === editAsk.KIND ? `${head}New video edit request. Acknowledge on the note (reply_edit_note "Got it: ..."), make the change with the edit tools below, then call wait_for_request with request_id "${job.request_id}", your answer (one or two sentences: what you did, at what time, on which track) and your model.`
        : job.kind === editAsk.KIND_ALL ? `${head}New request: answer all of the creator's timeline notes. Work through them one by one as the prompt says (acknowledge, change, complete_edit_note), then call wait_for_request with request_id "${job.request_id}", a one-line summary and your model.` : `${head}New request. Answer it, then call wait_for_request with request_id "${job.request_id}", your answer and your model.`;
      const content = [{ type: 'text', text: `${first}\n\n${JSON.stringify({ request_id: job.request_id, kind: job.kind, model_hint: job.model_hint, instructions: job.system }, null, 1)}\n\n${job.prompt}` }];
      if (image) content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
      return { content };
    },
  },
  {
    name: 'complete_request', title: 'Close a request',
    description: 'Mark an "Ask AI" request as done (or as not possible) with a short note for the user. Not needed when you passed request_id to suggest or add_feedback. For a video edit request (request_id "er_..."; no project_id needed) the note is your reply on the timeline note (what changed, or why nothing did) and resolves it, joined to your last edit_command step so one Undo takes back both.',
    inputSchema: { type: 'object', properties: { project_id: str('Project id from list_projects (starts with "p_"); not needed for an edit request ("er_...").'), request_id: str('The request id.'), note: str('Short note shown to the user, e.g. what you need from them, or for an edit request what changed.'), result: { type: 'string', enum: ['done', 'partly', 'not_done'], description: 'Required for a video edit request ("er_..."): "done" only when every part of the request was done as asked. If any part couldn\'t be done, or you did something other than what was asked: "partly" or "not_done", and say what\'s missing (the note stays open for the creator).' }, could_not_do: { type: 'boolean' } }, required: ['request_id'] },
    run: async (a, ctx) => {
      if (editAsk.isEditRequest(a.request_id)) {
        const out = editAsk.accept(a.request_id, a.note || (a.could_not_do ? 'Could not do this.' : 'Done.'), { source: String(ctx.client || 'An agent').slice(0, 60), couldNot: !!a.could_not_do, result: a.result });
        if (ai.isHosted()) for (const rid of out.follow) ai.dispatchEdit(rid);
        return text(out.saved);
      }
      act.completeRequest(pid(a), a.request_id, a.note, a.could_not_do ? 'declined' : 'done'); return text('Request closed.');
    },
  },
  {
    name: 'edit_list', title: 'Video edits',
    description: 'The video timelines Launchpad\'s editor knows: each with its edit id, whether it is a workspace video (its folder) or an edit with no video, and how many of the creator\'s timeline notes are open. Any project id or workspace video folder also works wherever an "edit" is asked for.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async (a, session, {permission}) => {
      if (!permission.edit && !permission.project) return text(editor.listEdits());
      const id = permission.edit || editor.resolve(permission.project);
      return text(editor.listEdits().filter(row => row.id === id));
    },
  },
  {
    name: 'edit_inspect', title: 'Look at a video\'s timeline',
    description: 'The timeline of one video as the editor shows it: tracks (video V1, V2 ..., graphics, audio stems; "hidden" lists the ones switched off for preview), the clips on them with id, track, start_s, end_s, src, in_s, speed and transform fields, the scenes, and the files behind it (plan.json, the motion-graphics plan, the notes file). A video with a recorded mix also lists its sound clips (audio: tracks with gain and mute, clips with id, track, start_s, end_s, src, in_s, out_s, gain_db, fades, link), edited with the audio_* commands. Give from_s / to_s to see only a stretch: a long video has hundreds of clips.',
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.'), from_s: { type: 'number', minimum: 0, description: 'Only clips that end after this master second.' }, to_s: { type: 'number', minimum: 0, description: 'Only clips that start before this master second.' } }, required: ['edit'] },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const d = editor.describe(editor.resolve(a.edit)), from = a.from_s ?? 0, to = a.to_s ?? Infinity;
      const clips = d.clips.filter((c) => c.end_s > from && c.start_s < to), aclips = d.audio ? d.audio.clips.filter((c) => c.end_s > from && c.start_s < to) : [];
      return text({ edit: d.id, name: d.name, video_dir: d.videoDir, size: d.width + 'x' + d.height, fps: d.fps, duration_s: d.duration, files: d.files, tracks: d.tracks.map((t) => ({ id: t.id, kind: t.kind, label: t.label, file: t.file, ...(t.clips ? { gain_db: t.gain_db, mute: t.mute, voice_fx: t.voice_fx || undefined } : {}) })), hidden: Object.keys(d.hidden),
        scenes: d.scenes, clips_total: d.clips.length, clips_shown: Math.min(clips.length, 150), clips: clips.slice(0, 150),
        ...(d.audio ? { audio: { file: d.audio.file, overrides: d.audio.overrides, generated_at: d.audio.generated_at, regen: d.audio.regen, clips_total: d.audio.clips.length, clips_shown: Math.min(aclips.length, 150), clips: aclips.slice(0, 150) } } : {}), open_notes: d.notes.filter((n) => n.status !== 'done').length, undo_steps: d.undo, redo_steps: d.redo, commands: editor.COMMANDS });
    },
  },
  {
    name: 'edit_command', title: 'Edit a video\'s timeline',
    description: `Run editing commands on a video's timeline, the same ones the creator's timeline uses. NEVER rebuild an existing timeline (delete its clips and add your own list, from a script or by hand): Launchpad refuses it. Change only what was asked: "remove" for a segment, "ripple" for time, "replace" for a shot, "audio_track" for a track's volume, "chapter_*" for chapters. All commands of one call are one undoable step; if any fails, nothing is written. Changes appear immediately in the recovery draft. Use edit_save to save them. Times are in seconds. Commands: ${Object.entries(editor.COMMANDS).map(([k, v]) => `"${k}": ${v}`).join(' ')} Also {"op": "undo"} and {"op": "redo"} (alone in a call): one step of the shared history, including edits from other users, so undo only what you did. Two clips on one video track may not overlap: move or trim the neighbour in the same call.`,
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.'), commands: { type: 'array', minItems: 1, description: 'The commands, in order.', items: { type: 'object', properties: { op: { type: 'string', enum: [...Object.keys(editor.COMMANDS), 'undo', 'redo'] } }, required: ['op'] } }, as: str('Your name in the undo history, e.g. "Claude" or "Codex".'), creator_asked: str('Only for a large change the creator asked for (moving or replacing many shots): their request, in their own words. It is kept in the undo history and raises the hourly limits; the limit of one step stays. Never fill it in for a change they did not ask for.') }, required: ['edit', 'commands'] },
    run: async (a, ctx) => text(await editRun(editor.resolve(a.edit), a.commands, { by: String(a.as || ctx.client || 'An agent').slice(0, 60), asked: a.creator_asked })),
  },
  {
    name: 'list_edit_notes', title: 'The creator\'s notes on the timeline',
    description: `Open notes the creator left on a video's timeline for the editing agent (a point or an in/out range with a comment), for one edit or for all. Each comes with its time, its conversation (thread: messages after the note's text, newest last), the clips under it (id, track, src, what they show) and the files to change. ${editAsk.PROTOCOL} Pick them up the way list_requests is used for Ask AI.`,
    inputSchema: { type: 'object', properties: { edit: str('Optional: an edit id, a project id or a workspace video folder. Default: every edit with open notes.') } },
    annotations: { readOnlyHint: true },
    run: async (a) => { const list = editor.openNotes(a.edit ? editor.resolve(a.edit) : null); return text(list.length ? list : 'No open notes.'); },
  },
  {
    name: 'complete_edit_note', title: 'Close a timeline note',
    description: `The last step on a note: your final message, what you did (what changed, at what time, on which track, with clip ids), and how it went (result). Only result "done" closes the note (green); joined to your own last edit step, so one Undo takes back both. ${editAsk.PROTOCOL} The user can answer on the note, which reopens it and sends it back to you.`,
    inputSchema: { type: 'object', properties: { edit: str('The edit the note belongs to (from list_edit_notes).'), note_id: str('The note id, e.g. "N003".'), reply: str('What you did, one or two sentences for the creator; with partly / not_done, also what is missing.'), result: { type: 'string', enum: ['done', 'partly', 'not_done'], description: '"done" only when every part of the request was done as asked. If any part couldn\'t be done, or you did something other than what was asked: "partly" or "not_done", and say what\'s missing (the note stays open for the creator).' }, as: str('Your name, e.g. "Claude" or "Codex".') }, required: ['edit', 'note_id', 'reply', 'result'] },
    run: async (a, ctx) => {
      const by = String(a.as || ctx.client || 'An agent').slice(0, 60);
      await editRun(editor.resolve(a.edit), [{ op: 'marker_done', id: a.note_id, reply: a.reply, result: a.result }], { by, closeNote: true });   // its own change (or its acknowledgement) for this note: one Undo takes back both
      return text(a.result === 'done' ? 'Note closed with your message; the creator sees it on the note.' : 'Your message is on the note, which stays open for the creator as "Couldn\'t fully do it".');
    },
  },
  {
    name: 'reply_edit_note', title: 'Say something on a timeline note',
    description: `A message on one of the creator's timeline notes; it never closes the note: the acknowledgement first ("Got it: <what you will change>") or a question. To finish a note (also when you couldn't do it, or only part of it), use complete_edit_note with result. ${editAsk.PROTOCOL}`,
    inputSchema: { type: 'object', properties: { edit: str('The edit the note belongs to (from list_edit_notes or the request).'), note_id: str('The note id, e.g. "N003".'), text: str('One or two sentences for the creator.'), as: str('Your name, e.g. "Claude" or "Codex".') }, required: ['edit', 'note_id', 'text'] },
    run: async (a, ctx) => { await editRun(editor.resolve(a.edit), [{ op: 'marker_say', id: a.note_id, text: a.text }], { by: String(a.as || ctx.client || 'An agent').slice(0, 60) }); return text('Message on the note; it stays open.'); },
  },
  {
    name: 'edit_at', title: 'What is at a time on a video\'s timeline',
    description: 'One call to see what is at a master second (or over a range) of a video\'s timeline: every clip under it on every track (id, track, times, footage file and media second, speed, transform fields, what it shows), the clip before and after each video clip (for trims and moves that must not overlap), the scene, the creator\'s notes there, and with frame: true a still of the footage picture at that second. Example: {"edit": "v_3f2a9c1d0b7e", "at_s": 83.4, "frame": true}.',
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.'), at_s: { type: 'number', minimum: 0, description: 'The master second.' }, to_s: { type: 'number', minimum: 0, description: 'Optional end of a range.' }, frame: { type: 'boolean', description: 'Also return a still of the footage at at_s (made with ffmpeg; about a second the first time).' } }, required: ['edit', 'at_s'] },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const id = editor.resolve(a.edit), at = Number(a.at_s), to = a.to_s != null && Number(a.to_s) > at ? Number(a.to_s) : at;
      const { d, under, lines, scene } = editAsk.around(id, at, to);
      const notes = d.notes.filter((n) => (n.end_s != null ? n.start_s < to + 0.01 && n.end_s > at - 0.01 : n.start_s >= at - 0.5 && n.start_s <= to + 0.5)).map((n) => ({ id: n.id, start_s: n.start_s, end_s: n.end_s ?? null, status: n.status, text: n.text, reply: n.reply || undefined }));
      const out = { edit: id, name: d.name, at_s: at, to_s: to > at ? to : undefined, scene: scene || null, clips: under.map((c) => ({ id: c.id, track: c.track, kind: c.kind, start_s: c.start_s, end_s: c.end_s, src: c.src || undefined, in_s: c.src ? c.in_s : undefined, speed: c.src ? c.speed : undefined, fields: Object.keys(c.fields || {}).length ? c.fields : undefined, shows: c.label, describe: c.describe, for_words: c.for_words })),
        summary: lines.join('\n') || 'Nothing on the timeline there.', notes, hidden_tracks: Object.keys(d.hidden), files: d.files };
      const content = [{ type: 'text', text: JSON.stringify(out, null, 1) }];
      if (a.frame) {
        const c = under.filter((x) => x.src && x.track[0] === 'v' && !d.hidden[x.track] && x.start_s <= at && at < x.end_s).sort((x, y) => +y.track.slice(1) - +x.track.slice(1))[0];
        let file = null; try { file = c ? await editor.thumbnail(id, c.src, c.in_s + (at - c.start_s) * (c.speed || 1)) : null; } catch { file = null; }
        if (file) content.push({ type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: 'image/jpeg' }, { type: 'text', text: `Still of ${c.id} at ${at} s: ${file.replace(/\\/g, '/')}` });
        else content.push({ type: 'text', text: c ? 'No still: ffmpeg is not there or the footage file cannot be read.' : 'No still: no footage on a video track at that second.' });
      }
      return { content };
    },
  },
  {
    name: 'edit_footage', title: 'Find footage for a video',
    description: 'Search the local media catalog and imported footage. Use the file and in-point from a result with the replace command in edit_command.',
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.'), q: str('Words to look for, e.g. "city skyline". Empty lists everything (first ones).'), limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many results (default 25).' } }, required: ['edit'] },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const r = editor.mediaPool(editor.resolve(a.edit), { q: a.q || '', limit: Math.min(100, Number(a.limit) || 25) });
      return text({ total: r.total, found: r.found, catalogs: r.catalogs, items: r.items.map((it) => ({ src: it.src || it.file, name: it.name, type: it.type || undefined, length_s: it.length_s || undefined, starts_s: it.starts_s || undefined, description: it.description || undefined, subject: it.subject || undefined, scene: it.scene || undefined, tags: it.tags || undefined, chapter: it.chapter || undefined })),
        hint: r.total ? undefined : 'This video has no footage catalog and no footage folder yet: the creator adds a catalog.csv in the editor\'s Media panel.' });
    },
  },
  {
    name: 'edit_undo_mine', title: 'Undo your own last change to a video',
    description: 'Takes back the last step of a video\'s shared undo history, but only when that step is yours (same "as" name, or your client\'s name). If the creator changed something after you, nothing is undone and you are told whose step is on top. Example: {"edit": "v_3f2a9c1d0b7e", "as": "Claude"}.',
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.'), as: str('The name you used with edit_command, e.g. "Claude" or "Codex".') }, required: ['edit'] },
    run: async (a, ctx) => {
      const id = editor.resolve(a.edit), d = await editDescribe(id), me = [a.as, ctx.client].filter(Boolean).map(String);
      if (!d.undo) return { ...text('Nothing to undo on this timeline.'), isError: true };
      if (!me.includes(String(d.lastBy))) return { ...text(`The last step is by ${d.lastBy || 'someone else'}, not you: nothing was undone. Change it back with edit_command instead.`), isError: true };
      const r = await editRun(id, [{ op: 'undo' }], { by: me[0] });
      return text(`Undone: ${r.results[0].label}.`);
    },
  },
  {
    name: 'edit_save', title: 'Save a video\'s timeline',
    description: 'Saves the timeline as the editor\'s Save (Command+S or Ctrl+S) does: timeline commands go to Launchpad\'s recovery draft, and Save writes the draft into the video\'s own files (plan.json, the graphics plan, the sound clip list, the notes). Export reads only the saved files and refuses an unsaved edit, so save after your edit_command steps and before export_video. Nothing to save: says so. save_as saves a copy of the edit under a new name instead (only when the user asked for a second version). Example: {"edit": "v_3f2a9c1d0b7e"}.',
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.'), save_as: str('Name of a new copy, as the editor\'s Save As. Leave out for a normal save.') }, required: ['edit'] },
    run: async (a) => {
      const id = editor.resolve(a.edit), d = await editDescribe(id), copy = a.save_as?.trim() ? { name: a.save_as.trim() } : {};
      if (!d.dirty && !copy.name) return text('Nothing to save: the timeline has no unsaved changes.');
      const r = await editPost(id, `/api/editor/${encodeURIComponent(id)}/save`, copy, () => editor.saveEditWhenFree(id, copy.name ?? null));
      return text({ saved: r.name, id: r.id, sound_clips: r.soundClips, note: r.soundClips ? 'The number of sound clips changed. Check the saved mix with edit_inspect and use audio_add for additional tracks.' : undefined });
    },
  },
  {
    name: 'export_video', title: 'Export a video\'s final',
    description: 'Start the same export job as the desktop editor for a saved video. Choose smart, standard or full rendering. mode "check" exports nothing: it says how many frames Smart Re-Export would draw, where, and why when it would be every frame. Run it first and tell the user before a long export. Follow progress with export_status.',
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.'), mode: str('smart (default), standard, full, or check (exports nothing).', { enum: ['smart', 'standard', 'full', 'check'] }), force: { type: 'boolean', description: 'Export with the existing audio master even when an audio stem is newer than it (the editor asks this first).' }, name: str('File name of the MP4, e.g. "MyVideo.mp4". Default: the video\'s delivery name.'), folder: str('Existing absolute directory within the default export folder. Use the desktop export dialog to approve any other location.'), archive: { type: 'boolean', description: 'With name or folder: move a file already there to _archive beside it first.' } }, required: ['edit'] },
    run: async (a, ctx) => {
      const id = editor.resolve(a.edit), mode = a.mode || 'smart', by = String(ctx.client || 'An agent').slice(0, 60);
      const target = {};
      if (a.name || a.folder) {   // one of them given: the other is the video's own
        const own = await editGet(id, `/api/export/${encodeURIComponent(id)}`, async () => { const ex = await import('./export.mjs'); return ex.status(ex.exportRoot(editor.get(id))); });
        target.folder = a.folder || own.final_media; target.name = a.name ? a.name.replace(/\.mp4$/i, '') + '.mp4' : own.out ? path.basename(own.out) : undefined;
        if (!target.name) throw store.httpError(400, 'This video has no delivery name yet: pass name too.');
        if (a.archive) target.archive = true;
      }
      const body = { by, ...target, smart: mode === 'smart', ...(mode === 'check' ? { check: true } : {}), ...(mode === 'full' ? { full: true } : {}), ...(a.force ? { force: true } : {}) };
      // an export always runs inside the app, where the creator sees it (Task Manager, the progress chip)
      if (!globalThis.__launchpadServer && !await ensureApp()) throw store.httpError(503, 'Launchpad could not be opened, so nothing was exported. Ask the creator to open Launchpad, then call again.');
      const r = await editPost(id, `/api/export/${encodeURIComponent(id)}`, body, async () => {
        const ex = await import('./export.mjs'), E = editor.get(id);
        if (E.dirty) throw store.httpError(409, 'Save this project before exporting (edit_save).');
        await editor.voiceReady(id); const dir = ex.exportRoot(E); if (!dir) throw store.httpError(404, 'This edit has no video folder to export from.');
        return ex.start(dir, body, { by });
      });
      if (r.check) return text({ started: false, mode, ...r.check });
      if (r.stale) return text({ started: false, stale_stems: r.stale, note: 'Audio stems are newer than the master. Ask the creator, then call again with force: true to use the existing master.' });
      if (r.conflict) return text({ started: false, file_exists: r.conflict, note: 'A file with this name is already there. Call again with archive: true to move it to _archive first, or pass another name.' });
      return text({ started: !!r.ok, mode, job: r.job ? { id: r.job.id, out: r.job.out, archived: r.job.archived } : undefined });
    },
  },
  {
    name: 'cancel_export', title: 'Cancel a running export',
    description: 'Stops the running export of this video, as the Cancel button does: the previous final comes back from the archive and finished segments stay cached for the next export. Only when the user asked, or to stop an export you started yourself by mistake. Example: {"edit": "v_3f2a9c1d0b7e"}.',
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.') }, required: ['edit'] },
    run: async (a) => {
      const id = editor.resolve(a.edit);
      await editPost(id, `/api/export/${encodeURIComponent(id)}/cancel`, {}, async () => {
        const ex = await import('./export.mjs'); if (!ex.jobFor(ex.exportRoot(editor.get(id)))) throw store.httpError(409, 'No export running for this project.'); return ex.cancel();
      });
      return text({ cancelled: true });
    },
  },
  {
    name: 'export_status', title: 'Progress of a video\'s export',
    description: 'The running or last export of a video: state, phase, frames done of total, fps, seconds left, the output file and, when done, its size or the error. Smart Re-Export prints how many frames it reused. Example: {"edit": "v_3f2a9c1d0b7e"}.',
    inputSchema: { type: 'object', properties: { edit: str('Edit id from edit_list, a project id, or a workspace video folder.') }, required: ['edit'] },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const id = editor.resolve(a.edit);
      const r = await editGet(id, `/api/export/${encodeURIComponent(id)}?job=1`, async () => { const ex = await import('./export.mjs'), dir = ex.exportRoot(editor.get(id)); return { job: ex.jobFor(dir), run: ex.runOf(dir) }; });
      const j = r.run || r.job;
      if (!j) return text('No export has run for this video since Launchpad started.');
      const { child, lines, ...rest } = j;
      return text({ ...rest, last_lines: Array.isArray(lines) ? lines.slice(-8) : undefined });
    },
  },
  {
    name: 'list_workspace_videos', title: 'Videos on this PC',
    description: 'The user\'s own channels and video folders found on disk (name, title, number of thumbnail drafts, whether a metadata file and script exist). Use import_workspace_video to turn one into a project.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => text(ws.scanWorkspace().channels.map((c) => ({ channel: c.name, videos: c.videos.map((v) => ({ title: v.title, video_dir: v.dir, thumbnails: v.thumbs.length, metadata_files: v.metaFiles.length, script: !!v.scriptFile })) }))),
  },
  {
    name: 'import_workspace_video', title: 'Make a project from a video folder',
    description: 'Create a project from one of the user\'s video folders: loads its title, description, tags, chapters, script and newest thumbnails, and links the channel logo and name. Read-only for the source folder. Returns the existing project if it was imported before.',
    inputSchema: { type: 'object', properties: { video_dir: str('Folder path from list_workspace_videos.'), max_thumbnails: { type: 'integer', minimum: 0, maximum: 9 } }, required: ['video_dir'] },
    run: async (a) => { const { project, created } = act.importWorkspaceVideo({ videoDir: a.video_dir, maxThumbs: a.max_thumbnails ?? 4 }); return text({ created, ...act.projectView(project) }); },
  },
];

// ---------- prompts ----------
const PROMPTS = [
  { name: 'work_inbox', title: 'Answer my Ask AI requests', description: 'Go through every open request from the app and answer it.', arguments: [],
    text: () => 'Use list_requests. Review the relevant project for each request and follow its reply instructions.' },
  { name: 'title_options', title: 'Title options', description: 'Draft titles based on the project and script.', arguments: [{ name: 'project_id', description: 'Project id', required: true }],
    text: (a) => `Read project ${a.project_id} and its script. Suggest distinct titles that match the intended audience and describe the video accurately. Explain the approach behind each option.` },
  { name: 'full_package', title: 'Complete the metadata', description: 'Description, tags and chapters for a project.', arguments: [{ name: 'project_id', description: 'Project id', required: true }],
    text: (a) => `Read project ${a.project_id} and its script. Suggest an accurate description and relevant tags. Include chapters if reliable timestamps are available.` },
  { name: 'thumbnail_review', title: 'Critique my thumbnails', description: 'Look at every thumbnail variant and rate it.', arguments: [{ name: 'project_id', description: 'Project id', required: true }],
    text: (a) => `Read project ${a.project_id} and get_thumbnail for each variant. Use add_feedback to describe readability, composition and how each variant works with the title.` },
];

// ---------- resources ----------
const RESOURCES = [
  { shared:true, uri: 'launchpad://guide', name: 'guide', title: 'How to work with Launchpad', mimeType: 'text/markdown', read: () => INSTRUCTIONS },
  { shared:true, uri: 'launchpad://playbook', name: 'playbook', title: 'Writing tips', mimeType: 'text/markdown', read: () => playbookMarkdown() },
];

// ---------- JSON-RPC ----------
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/**
 * Checks tool arguments against the tool's own input schema (types, required fields, enums, ranges), so a wrong
 * call gets one clear sentence back instead of a crash or, worse, a silent save of the wrong thing.
 */
function argumentErrors(schema, args) {
  const errors = [];
  const kindOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
  const walk = (s, v, at) => {
    if (!s || v === undefined || v === null) return;
    if (s.type) {
      const fits = { string: typeof v === 'string', number: typeof v === 'number' && Number.isFinite(v), integer: Number.isInteger(v), boolean: typeof v === 'boolean', array: Array.isArray(v), object: typeof v === 'object' && !Array.isArray(v) }[s.type];
      if (!fits) { errors.push(`${at} must be ${/^[aeio]/.test(s.type) ? 'an' : 'a'} ${s.type} (got ${kindOf(v)})`); return; }
    }
    if (s.enum && !s.enum.includes(v)) errors.push(`${at} must be one of: ${s.enum.join(', ')}`);
    if (typeof v === 'number') { if (s.minimum != null && v < s.minimum) errors.push(`${at} must be at least ${s.minimum}`); if (s.maximum != null && v > s.maximum) errors.push(`${at} must be at most ${s.maximum}`); }
    if (Array.isArray(v)) { if (s.minItems && v.length < s.minItems) errors.push(`${at} needs at least ${s.minItems} item${s.minItems === 1 ? '' : 's'}`); if (s.items) v.slice(0, 100).forEach((x, i) => (x == null ? errors.push(`${at}[${i}] is empty`) : walk(s.items, x, `${at}[${i}]`))); }
    if (s.type === 'object') {
      const prefix = at ? at + '.' : '';
      for (const k of s.required || []) if (v[k] === undefined || v[k] === null || v[k] === '') errors.push(`${prefix}${k} is required`);
      for (const [k, sub] of Object.entries(s.properties || {})) walk(sub, v[k], prefix + k);
    }
  };
  walk(schema, args, '');
  return errors.slice(0, 6);
}

/** `session` is a per-connection object ({ client }) kept by the transport. */
import {EDIT_TOOLS} from './runner.mjs';
const queryTools=new Set(['app_status','list_projects','get_project','get_playbook','check_metadata','get_script','get_thumbnail','list_requests','edit_list','edit_inspect','list_edit_notes','edit_at','edit_footage','list_workspace_videos','export_status']);
const editTools=new Set(['create_project','update_project','suggest','script_join','script_read','script_replace','script_insert_after','add_feedback','add_thumbnail','use_thumbnail','remove_thumbnail','wait_for_request','complete_request','edit_command','complete_edit_note','reply_edit_note','edit_undo_mine','import_workspace_video','edit_save','export_video','cancel_export']);
// Profile-wide queues and media imports cannot be isolated by checking a project ID.
const projectTools=new Set(['list_projects','get_project','get_playbook','check_metadata','get_script','get_thumbnail',
  'update_project','suggest','script_join','script_read','script_replace','script_insert_after','add_feedback','use_thumbnail','remove_thumbnail',
  'edit_list','edit_inspect','edit_at','list_edit_notes','edit_command','complete_edit_note','reply_edit_note','edit_undo_mine','edit_save']);
function withinScope({project,edit},tool,args){
  if(!project&&!edit)return true;
  if(args.project_id!==undefined&&args.project_id!==project)return false;
  if(tool.name==='edit_save'&&args.save_as)return false;
  if(tool.inputSchema.properties.edit){
    const id=edit||editor.resolve(project);
    if(args.edit==null&&tool.name==='list_edit_notes')args.edit=id;
    else if(args.edit!==id&&!(project&&args.edit===project))return false;
    args.edit=id;
  }
  return true;
}
function allowed({level,project},name){
  if(project&&!projectTools.has(name))return false;
  if(level==='builtin')return EDIT_TOOLS.includes(name);
  if(level==='off')return false;
  return queryTools.has(name)||(['editor','full'].includes(level)&&editTools.has(name))||
    (level==='full'&&name==='restart_app');
}
export async function handleMessage(msg, session = {}, extra = {}) {
  if (Array.isArray(msg)) {
    if (!msg.length) return fail(null, -32600, 'Invalid request: empty batch');
    const replies = (await Promise.all(msg.map((m) => handleMessage(m, session, extra)))).filter(Boolean);
    return replies.length ? replies : null;
  }
  const permission=permissionFor(session);
  const {level,project}=permission;
  const sampling=!project&&['editor','full'].includes(level);
  // Recheck access even for replies to previously issued sampling requests.
  if (msg && typeof msg==='object' && msg.id!==undefined && msg.method===undefined && ('result' in msg||'error' in msg)) {
    if (sampling) session.onResponse?.(msg);
    return null;
  }
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return msg && typeof msg === 'object' && msg.id !== undefined && !msg.method ? null : fail(msg?.id, -32600, 'Invalid request');
  const { id, method } = msg;
  if(level==='builtin'&&!['initialize','ping','tools/list','tools/call'].includes(method)){
    return id===undefined?null:fail(id,-32001,'Built-in jobs can only use timeline tools.');
  }
  if(level==='off' && method!=='ping')return id===undefined?null:fail(id,-32001,'MCP access is disabled in Launchpad.');
  const isNotification = id === undefined;
  if (msg.params != null && (typeof msg.params !== 'object' || Array.isArray(msg.params))) return isNotification ? null : fail(id, -32602, 'Invalid params: expected an object');
  const params = msg.params ?? {};
  try {
    switch (method) {
      case 'initialize':
        session.client = String(params.clientInfo?.title || params.clientInfo?.name || 'An MCP agent').slice(0, 80);
        session.version = String(params.clientInfo?.version || '').slice(0, 30);
        session.sampling = sampling && !!params.capabilities?.sampling;
        session.onIntroduced?.(session);   // the transport records that this agent is connected
        return ok(id, { protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
          capabilities: level==='builtin'?{tools:{}}:{ tools: {}, prompts: {}, resources: {} }, serverInfo: { name: 'launchpad', title: 'Launchpad', version: VERSION }, instructions: INSTRUCTIONS });
      case 'ping': return ok(id, {});
      case 'tools/list': return ok(id, { tools: TOOLS.filter(t=>allowed(permission,t.name)).map(({ run, ...t }) => t) });
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === params.name);
        if (!tool) return fail(id, -32602, `Unknown tool: ${params.name}`);
        if(!allowed(permission,tool.name))return fail(id,-32001,'Tool not authorized for this connection.');
        let args = params.arguments ?? {};
        if (typeof args !== 'object' || Array.isArray(args)) return fail(id, -32602, 'Invalid params: arguments must be an object');
        args = {...args};
        if(!withinScope(permission,tool,args))return fail(id,-32001,'This command is outside the granted project or timeline.');
        const wrong = argumentErrors(tool.inputSchema, args);
        if (wrong.length) return ok(id, { content: [{ type: 'text', text: `Invalid arguments for ${tool.name}: ${wrong.join('; ')}. Nothing was changed.` }], isError: true });
        noteActivity(tool.name, session.client);
        try { return ok(id, await tool.run(args, session, {...extra, permission})); }
        catch (err) {
          if (!err.status) console.error('[launchpad mcp]', tool.name, err.code || err.name);
          return ok(id, { content: [{ type: 'text', text: err.status ? err.message : `Launchpad could not do that: ${tool.name} failed inside the app. Its console window has the details.` }], isError: true });
        }
      }
      case 'prompts/list': return ok(id, { prompts: PROMPTS.map(({ text: _t, ...p }) => p) });
      case 'prompts/get': {
        if(project&&params.arguments?.project_id!==project)return fail(id,-32001,'Choose the granted project.');
        const p = PROMPTS.find((x) => x.name === params.name);
        if (!p) return fail(id, -32602, `Unknown prompt: ${params.name}`);
        return ok(id, { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.text(params.arguments || {}) } }] });
      }
      case 'resources/list': return ok(id, { resources: RESOURCES.filter(r=>!project||r.shared).map(({ read, shared, ...r }) => r) });
      case 'resources/templates/list': return ok(id, { resourceTemplates: [] });
      case 'resources/read': {
        const r = RESOURCES.find((x) => x.uri === params.uri);
        if (!r || (project && !r.shared)) return fail(id, -32002, `Unknown resource: ${params.uri}`);
        return ok(id, { contents: [{ uri: r.uri, mimeType: r.mimeType, text: r.read() }] });
      }
      default:
        if (isNotification) return null; // notifications/initialized, notifications/cancelled, ...
        return fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    return isNotification ? null : fail(id, -32603, err.message);
  }
}
export const toolNames = () => TOOLS.map((t) => t.name);
