#!/usr/bin/env node
// Launchpad serves its UI, REST API, live updates and script editor on loopback.
// Agents use the separate local stdio program.
//   Windows: started by Launchpad.exe; run alone, it opens Launchpad.exe and ends (lib/open-app.mjs), unless a test port or data folder is set
//   node server.mjs [--open]        env: LAUNCHPAD_PORT (4477), LAUNCHPAD_DATA

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { registerTransfers, transferring, mediaStatus } from './lib/transfer.mjs';
import { spawn } from 'node:child_process';
import * as store from './lib/store.mjs';
import * as ws from './lib/workspace.mjs';
import * as act from './lib/actions.mjs';
import * as youtube from './lib/youtube.mjs';
import * as scripts from './lib/scripts.mjs';
import { toolNames } from './lib/mcp.mjs';
globalThis.__launchpadServer = true;   // lib/mcp.mjs: timeline edits run here, never in another process's copy
import * as estimate from './lib/estimate.mjs';
import * as ai from './lib/ai.mjs';
import * as presence from './lib/presence.mjs';
import * as live from './lib/live.mjs';
import * as editor from './lib/editor.mjs';
import * as exporter from './lib/export.mjs';
import * as editAsk from './lib/edit-ask.mjs';
import { createRestarter } from './lib/restart.mjs';
import { openCommand } from './lib/engines.mjs';
import { canChooseFolder, chooseFolder } from './lib/folder-picker.mjs';
import { spawnUnder } from './lib/spawn-under.mjs';
import { onlyAsApp } from './lib/open-app.mjs';
import { restoreWindows } from './lib/winrestore.mjs';

const { httpError, ROOT } = store;
import {authorize, browserSession, launchURL, prune, accessStatus, updateAccess} from './lib/access.mjs';
import {contains as inside} from './lib/paths.mjs';
await onlyAsApp();   // Windows: never a server without the app's window
const PORT = act.PORT;
prune();
const PUBLIC = path.join(ROOT, 'public');
const SHARED = path.join(ROOT, 'shared');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

// ---------- small helpers ----------
const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'cache-control': 'no-store', ...headers }); res.end(body); };
const json = (res, value, status = 200) => send(res, status, JSON.stringify(value), { 'content-type': MIME['.json'] });
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(httpError(413, 'That file is too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJsonBody(req) {
  const buf = await readBody(req, 8 * 1024 * 1024);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw httpError(400, 'Request body is not valid JSON.'); }
}
/** Body of an app request: always a JSON object (never null, a list or a bare value). */
async function readObjectBody(req) {
  const value = await readJsonBody(req);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw httpError(400, 'Request body must be a JSON object.');
  return value;
}
function sendFile(res, file, { cache = false, type } = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': cache ? 'private, max-age=86400' : 'no-store' });
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    res.once('close', () => stream.destroy());
    stream.pipe(res);
  });
}
const channelOut = (c) => ({ id:c.id, name:c.name, handle:c.handle || '', sourceKey:c.sourceKey, createdAt:c.createdAt, updatedAt:c.updatedAt, avatarFile:c.avatarFile, bannerFile:c.bannerFile, avatarUrl: c.avatarFile ? `/media/channels/${c.id}/${c.avatarFile}?v=${encodeURIComponent(c.updatedAt || '')}` : null, bannerUrl: c.bannerFile ? `/media/channels/${c.id}/${c.bannerFile}?v=${encodeURIComponent(c.updatedAt || '')}` : null });
const PLACEHOLDER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#3a3a3a"/><path d="M140 66v48l40-24z" fill="#666"/></svg>');

// ---------- live updates ----------
const clients = new Set(), parts = new Set();   // parts: a second stream of a page (the editor's, ?part=editor): it gets every event, but it is no window of its own
/** How many pages of the app are open right now (each holds one main event stream). The launcher watches this on a Mac; a restart asks each one. */
export const pageClients = () => clients.size - parts.size;
function broadcast(event, data) { const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const res of clients) res.write(frame); }
store.watchData((kind, id) => broadcast(kind, { id }));
ai.host(() => broadcast('activity', {}));
exporter.onChange((job) => broadcast('export', job));   // export progress, at most once a second   // who can answer an Ask AI click changed
setInterval(() => { for (const res of clients) res.write(': keep-alive\n\n'); }, 25000).unref();

/**
 * Notes waiting for the AI count like any request: on the project of their video (or the project's own edit), else as requests outside any project.
 */
function addEditRequests(projects, summaries) {
  const open = editAsk.openCounts(); if (!open.size) return 0;
  const norm = (d) => path.resolve(String(d)).toLowerCase();
  const byDir = new Map(projects.filter((p) => p.source?.videoDir).map((p) => [norm(p.source.videoDir), p.id]));
  const dirOf = new Map(editor.listEdits().filter((e) => e.videoDir).map((e) => [e.id, norm(e.videoDir)]));
  let outside = 0;
  for (const [edit, n] of open) {
    const pid = projects.find(p=>p.timelineId===edit)?.id || (edit.startsWith('e_') ? edit.slice(2) : byDir.get(dirOf.get(edit)));
    const s = pid && summaries.find((x) => x.id === pid);
    if (s) s.openRequests += n; else outside += n;
  }
  return outside;
}
function appState() {
  const settings = store.getSettings();
  const projects = store.listProjects(), summaries = projects.map(store.projectSummary), editRequestsOutside = addEditRequests(projects, summaries);
  return {
    version: PKG.version, projects: summaries, channels: store.listChannels().map(channelOut),
    settings: { ...editor.recoverySettings(settings), recoveryDefaults:editor.recoveryDefaults, workspaceRoots: settings.workspaceRoots, region: settings.region, language: settings.language, aiModels: settings.aiModels || {} },
    requestKinds: Object.fromEntries(Object.entries(act.REQUEST_KINDS).map(([k, v]) => [k, v.label])), suggestionKinds: Object.keys(act.SUGGESTION_KINDS),
    // agents: the AI agents reachable through MCP right now (empty = nobody can answer an "Ask AI" request)
    mcp: { ai: ai.status(), stdio: path.join(ROOT, 'mcp-stdio.mjs'), tools: toolNames(), activity: store.readJson(path.join(store.DATA, 'mcp-activity.json')), agents: presence.connectedAgents(), editRequestsOutside },
    paths: { root: ROOT, data: store.DATA },
    folderPicker: canChooseFolder(),   // the system's folder window can be opened here (Windows, Mac)
  };
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

route('GET', '/api/ping', (ctx) => json(ctx.res, { ok: true, app: 'launchpad', pid:process.pid, exporting: exporter.exporting() }));
route('POST', '/api/windows/restore', async (ctx) => { const b = await ctx.body(); json(ctx.res, { restored: await restoreWindows(Array.isArray(b.titles) ? b.titles : []) }); });   // the editor's monitor windows come back with it (the browser can't un-minimize them)
route('GET', '/api/state', (ctx) => json(ctx.res, appState()));
route('GET', '/api/events', ({ req, res, q }) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  // hello: which build serves. A window
  // that sees a newer build when its stream comes back (it slept through a restart, or missed it) reloads at a quiet moment.
  res.write('retry: 2000\n\n' + `event: hello\ndata: ${JSON.stringify({ build: BUILD, pid: process.pid })}\n\n`); clients.add(res); if (q?.get('part')) parts.add(res); req.on('close', () => { clients.delete(res); parts.delete(res); });
});

registerTransfers(route,json);

// projects
route('POST', '/api/projects', async (ctx) => { const b = await ctx.body(); json(ctx.res, store.createProject({ videoFormat:b.videoFormat, platforms:b.platforms, name: String(b.name || 'Untitled video').slice(0, 120).trim() || 'Untitled video', channelId: (typeof b.channelId === 'string' && store.getChannel(b.channelId) ? b.channelId : null) ?? (b.channelId === null ? null : store.listChannels()[0]?.id || null), title: typeof b.title === 'string' ? b.title.slice(0, 500) : '' }), 201); });
route('GET', '/api/projects/:id', (ctx) => {
  const p = store.getProject(ctx.p.id); const dir = store.projectDir(p.id);
  for (const t of p.thumbnails) t.preview = fs.existsSync(path.join(dir, `preview_${t.id}.jpg`)); // small copy for MCP already made?
  json(ctx.res, p);
});
route('PUT', '/api/projects/:id', async (ctx) => json(ctx.res, store.patchProject(ctx.p.id, await ctx.body())));
route('DELETE', '/api/projects/:id', (ctx) => { store.deleteProject(ctx.p.id); json(ctx.res, { ok: true }); });
route('GET', '/api/trash', (ctx) => json(ctx.res, { projects: store.listTrash() }));
route('POST', '/api/trash/restore', async (ctx) => { const b = await ctx.body(); json(ctx.res, store.restoreProject(b.key)); });
route('POST', '/api/trash/empty', (ctx) => { if (!browserSession(ctx.req)) throw httpError(403, 'Empty Recently deleted in the desktop app.'); json(ctx.res, store.emptyTrash()); });
route('POST', '/api/projects/:id/duplicate', (ctx) => json(ctx.res, store.duplicateProject(ctx.p.id), 201));
route('POST', '/api/projects/:id/detect-length', (ctx) => json(ctx.res, act.detectLength(ctx.p.id)));
route('GET', '/api/projects/:id/final-file', (ctx) => {
  const dir = store.getProject(ctx.p.id).source?.videoDir; let file = null;
  if (dir) try { file = estimate.finalCut(act.findWorkspaceVideo(dir).video); } catch { file = null; }
  json(ctx.res, { name: file ? path.basename(file) : null });
});
route('GET', '/api/projects/:id/pace', (ctx) => json(ctx.res, estimate.channelRate(store.getProject(ctx.p.id).source?.videoDir)));
route('POST', '/api/projects/:id/feedback', async (ctx) => { const b = await ctx.body(); json(ctx.res, act.addFeedback(ctx.p.id, { target: b.target, label: b.label, rating: b.rating, text: b.text, source: b.source || 'pasted' }).project, 201); });
route('POST', '/api/projects/:id/thumbnails', async (ctx) => {
  store.getProject(ctx.p.id);
  const buffer = await readBody(ctx.req, 60 * 1024 * 1024);
  json(ctx.res, store.addThumbnail(ctx.p.id, { buffer, filename: ctx.q.get('name') || '', label: ctx.q.get('label') || '' }), 201);
});
route('POST', '/api/projects/:id/thumbnails/:tid/preview', async (ctx) => {
  const p = store.getProject(ctx.p.id);
  if (!p.thumbnails.some((t) => t.id === ctx.p.tid)) throw httpError(404, 'No such thumbnail.');
  const buffer = await readBody(ctx.req, 2 * 1024 * 1024);
  if (store.imageSize(buffer)?.type !== 'image/jpeg') throw httpError(400, 'Preview must be a JPEG.');
  fs.writeFileSync(path.join(store.projectDir(p.id), `preview_${ctx.p.tid}.jpg`), buffer);
  json(ctx.res, { ok: true });
});
// YouTube results for Preview: the creator's own search box only, never an agent's request.
const ownWindow = (req) => { if (!browserSession(req)) throw httpError(403, 'Search YouTube from Preview in the desktop app.'); };
route('POST', '/api/projects/:id/youtube-search', async (ctx) => {
  ownWindow(ctx.req);
  const b = await ctx.body(), p = store.getProject(ctx.p.id), found = await youtube.search({ q: b.q, language: p.language, region: p.region });
  json(ctx.res, store.mutateProject(p.id, (now) => { now.competitors = found; }));
});
route('DELETE', '/api/projects/:id/youtube-search', (ctx) => { ownWindow(ctx.req); json(ctx.res, store.mutateProject(ctx.p.id, (p) => { p.competitors = null; })); });
// A result opens in this computer's own browser: the app's window has no address bar and no YouTube sign-in.
route('POST', '/api/youtube/:id/open', (ctx) => {
  ownWindow(ctx.req);
  const [cmd, args] = openCommand(youtube.linkOf(ctx.p.id)), child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.once('error', () => json(ctx.res, { error: 'The browser could not be opened. Copy the link instead.' }, 500));
  child.once('spawn', () => { child.unref(); json(ctx.res, { ok: true }); });
});
route('GET', '/media/youtube/:id', async (ctx) => { ownWindow(ctx.req); sendFile(ctx.res, await youtube.cover(ctx.p.id), { cache: true }); });
route('GET', '/media/youtube-avatar', async (ctx) => { ownWindow(ctx.req); sendFile(ctx.res, await youtube.avatar(ctx.q.get('url') || ''), { cache: true }); });
route('DELETE', '/api/projects/:id/thumbnails/:tid', (ctx) => json(ctx.res, store.removeThumbnail(ctx.p.id, ctx.p.tid)));
route('POST', '/api/projects/:id/suggestions', async (ctx) => { const b = await ctx.body(); json(ctx.res, act.addSuggestions(ctx.p.id, { kind: b.kind, items: b.items, source: b.source || 'pasted' }).project); });
route('POST', '/api/projects/:id/seen', async (ctx) => json(ctx.res, act.markSuggestionsSeen(ctx.p.id, (await ctx.body()).ids)));
route('POST', '/api/projects/:id/suggestions/:sid', async (ctx) => json(ctx.res, act.resolveSuggestion(ctx.p.id, ctx.p.sid, (await ctx.body()).action)));
route('POST', '/api/projects/:id/requests', async (ctx) => {
  const b = await ctx.body(); const { request } = act.addRequest(ctx.p.id, b);
  ai.dispatch(ctx.p.id, request.id);   // to a sampling client or a waiting responder, right away
  json(ctx.res, store.getProject(ctx.p.id), 201);   // the request now says who took it
});
// Near-instant Ask AI (lib/ai.mjs): the responder's long wait, the stdio bridge's sampling channel, the model picker.
route('POST', '/api/ai/wait', async (ctx) => {
  const b = await ctx.body(); const ac = new AbortController();
  ctx.res.on('close', () => { if (!ctx.res.writableFinished) ac.abort(); });
  json(ctx.res, await ai.responderCall(b, { client: String(b.client || 'An agent').slice(0, 80), key: String(b.key || b.client || ''), signal: ac.signal }));
});
route('GET', '/api/ai/bridge', (ctx) => ai.bridgePoll({ pid: Number(ctx.q.get('pid')) || 0, name: ctx.q.get('name'), version: ctx.q.get('version') }, ctx.res));
route('POST', '/api/ai/bridge/:job', async (ctx) => { const b = await ctx.body(); json(ctx.res, { ok: ai.samplingAnswered({ id: ctx.p.job, result: b.result, error: b.error }) }); });
route('POST', '/api/ai/model', async (ctx) => { const b = await ctx.body(); ai.chooseModel(b.client, b.model); json(ctx.res, appState()); });
// the built-in AI (lib/runner.mjs): which signed-in program answers, look at its sign-in again, open its own sign-in window
route('POST', '/api/ai/builtin', async (ctx) => { const b = await ctx.body(); await ai.chooseBuiltin({ use: b.use, model: b.model }); json(ctx.res, appState()); });
route('POST', '/api/ai/builtin/check', async (ctx) => { await ai.checkBuiltin(); json(ctx.res, appState()); });
route('POST', '/api/ai/builtin/signin', async (ctx) => { ai.signInBuiltin(); json(ctx.res, appState()); });
route('POST', '/api/projects/:id/requests/:rid', async (ctx) => json(ctx.res, act.completeRequest(ctx.p.id, ctx.p.rid, '', 'cancelled')));
route('DELETE', '/api/projects/:id/feedback/:fid', (ctx) => json(ctx.res, store.mutateProject(ctx.p.id, (p) => { p.feedback = p.feedback.filter((f) => f.id !== ctx.p.fid); })));
route('GET', '/api/projects/:id/channel-videos', (ctx) => { const p = store.getProject(ctx.p.id); json(ctx.res, { videos: act.localChannelVideos(p.channelId, { excludeDir: p.source?.videoDir }) }); });

// the video's script file on disk (Script step): read fresh, written only inside the video's script folder
const scriptName = (ctx, b = {}) => String(b.name ?? ctx.q.get('name') ?? '');
route('GET', '/api/projects/:id/script', (ctx) => json(ctx.res, scripts.openScript(store.getProject(ctx.p.id), ctx.q.get('name') || null)));
route('GET', '/api/projects/:id/script/stat', (ctx) => json(ctx.res, scripts.statScript(store.getProject(ctx.p.id), scriptName(ctx))));
route('PUT', '/api/projects/:id/script', async (ctx) => { const b = await ctx.body(); json(ctx.res, scripts.saveScript(store.getProject(ctx.p.id), { name: scriptName(ctx, b), text: b.text, baseHash: b.baseHash, session: b.session })); });
route('GET', '/api/projects/:id/script/versions', (ctx) => json(ctx.res, scripts.listVersions(store.getProject(ctx.p.id), scriptName(ctx))));
route('GET', '/api/projects/:id/script/version', (ctx) => json(ctx.res, scripts.readVersion(store.getProject(ctx.p.id), ctx.q.get('rel') || '')));
// live: the open script is a shared document (lib/live.mjs); these two then act on that document
route('POST', '/api/projects/:id/script/restore', async (ctx) => { const b = await ctx.body(); const p = store.getProject(ctx.p.id); json(ctx.res, b.live ? live.restoreLive(p, { name: scriptName(ctx, b), rel: String(b.rel || ''), clientId: Number.isSafeInteger(b.clientId) ? b.clientId : null }) : scripts.restoreVersion(p, { name: scriptName(ctx, b), rel: b.rel, baseHash: b.baseHash, session: b.session })); });
route('POST', '/api/projects/:id/script/new-version', async (ctx) => { const b = await ctx.body(); const p = store.getProject(ctx.p.id); json(ctx.res, b.live ? live.newVersionLive(p, { name: scriptName(ctx, b), clientId: Number.isSafeInteger(b.clientId) ? b.clientId : null }) : scripts.newVersion(p, { name: scriptName(ctx, b), text: b.text, baseHash: b.baseHash }), 201); });
// the stdio MCP bridge runs in its own process: its live script tools come here (the header says this app has them)
route('POST', '/api/live/agent', async (ctx) => {
  ctx.res.setHeader('x-launchpad-live', '1');
  const b = await ctx.body();
  json(ctx.res, live.agentOp(String(b.op || ''), b.args && typeof b.args === 'object' ? b.args : {}, { id: String(b.agent?.id || ''), name: String(b.agent?.name || '') }));
});

// the video editor (lib/editor.mjs): an edit is a workspace video's timeline, or one of its own in the data folder
editor.watch((d) => broadcast('editor', d));
route('GET', '/api/editor', (ctx) => json(ctx.res, { edits: editor.listEdits(), core: !!editor.coreDir() }));
route('POST', '/api/editor', async (ctx) => { const b = await ctx.body(); json(ctx.res, { id: b.projectId ? editor.forProject(store.getProject(String(b.projectId))) : b.videoDir ? editor.openVideo(String(b.videoDir)) : editor.createEdit({ name: b.name, videoFormat:b.videoFormat, platforms:b.platforms }) }, 201); });
route('GET', '/api/editor/:id', (ctx) => json(ctx.res, editor.describe(editor.resolve(ctx.p.id))));
route('DELETE', '/api/editor/:id', (ctx) => { editor.deleteEdit(ctx.p.id); json(ctx.res, { ok: true }); });
route('POST', '/api/editor/:id/save', async ctx=>{
  const b=await ctx.body(), key=ctx.p.id, id=editor.resolve(key);
  const result=await editor.saveEditWhenFree(id,b.name,b);
  if(result.id!==id && key.startsWith('p_')) result.projectId=store.duplicateProject(key,result).id;
  json(ctx.res,result);
});
route('POST', '/api/editor/:id/copy', async ctx => json(ctx.res, editor.copyTimeline(editor.resolve(ctx.p.id), await ctx.body())));
route('POST', '/api/editor/:id/run', async (ctx) => { const b = await ctx.body(); json(ctx.res, editor.run(editor.resolve(ctx.p.id), b.commands, { closeNote: b.closeNote === true, asked: b.asked, by: String(b.by || 'Creator').slice(0, 60), ...(b.agent === true ? { agent: true } : {}) })); });
// the editor's link to the AI (lib/edit-ask.mjs through lib/ai.mjs): a note or an "Ask AI" button becomes a request the responder gets at once
route('POST', '/api/editor/:id/ask', async (ctx) => json(ctx.res, { request: ai.askEdit(editor.resolve(ctx.p.id), await ctx.body()), ai: ai.status() }, 201));
route('POST', '/api/editor/:id/ask/:rid/cancel', (ctx) => { ai.cancelEdit(ctx.p.rid); json(ctx.res, { ok: true, ai: ai.status() }); });
// "Export final video": the video's own exporter with the fastest good settings (lib/export.mjs). :key = a project id (p_...) or an
// editor id (v_...), so the Publish step and the editor's bar call the same endpoints.
import { importMedia } from './lib/standalone.mjs';
route('POST', '/api/editor/:id/import', async ctx => {
  const controller = new AbortController();
  const disconnected = () => controller.abort();
  ctx.res.once('close', disconnected);
  try {
    const edit = editor.get(editor.resolve(ctx.p.id));
    const clip = await importMedia(edit, ctx.req, ctx.q.get('name'), controller.signal);
    json(ctx.res, clip);
  } catch (err) {
    if (ctx.res.destroyed) return;
    if (!ctx.req.complete) ctx.res.setHeader('Connection', 'close');
    throw err;
  } finally {
    ctx.res.off('close', disconnected);
  }
});

const exportDir = (key) => {
  const k = String(key || '');
  const edit=/^[pve]_[\w-]+$/.test(k) ? editor.get(editor.resolve(k)) : null;
  const dir=edit ? exporter.exportRoot(edit) : null;
  if (!dir) throw httpError(404, 'This project has no video folder to export from (import the video from its folder first).');
  return dir;
};
route('GET', '/api/export/:key', async (ctx) => { const dir = exportDir(ctx.p.key); json(ctx.res, ctx.q.get('job') ? { job: exporter.jobFor(dir), run: exporter.runOf(dir) } : await exporter.status(dir)); });   // ?job=1: progress only (polled)
route('POST', '/api/export/:key', async (ctx) => { const body=await ctx.body(), edit=editor.get(editor.resolve(ctx.p.key)); if(edit.dirty) throw httpError(409,'Save this project before exporting.'); await editor.voiceReady(edit.id); const r = await exporter.start(exportDir(ctx.p.key), body, {
    by: String(body.by || 'Creator').slice(0, 60),
    desktop: browserSession(ctx.req),
  }); json(ctx.res, r, r.ok ? 201 : 200); });   // ok: false = stems newer than the master: ask, then force
// Trusting a project lets its scripts run in the preview and in exports: only the creator, in the desktop app.
route('POST', '/api/export/:key/trust', async (ctx) => {
  if (!browserSession(ctx.req)) throw httpError(403, 'Trust a project in the desktop app.');
  const edit = editor.get(editor.resolve(ctx.p.key));
  if (edit.kind !== 'video' || (await ctx.body()).trust !== true) throw httpError(400, 'Confirm trust for this project.');
  ws.trustProject(edit.root);
  json(ctx.res, await exporter.status(exportDir(ctx.p.key)));
});
route('POST', '/api/export/:key/browse', async (ctx) => {
  exportDir(ctx.p.key);
  const {folder,name} = await ctx.body();
  json(ctx.res, await exporter.browseOutput(folder,name));
});
route('POST', '/api/export/:key/cancel', (ctx) => { if(!exporter.jobFor(exportDir(ctx.p.key))) throw httpError(409,'No export running for this project.'); json(ctx.res, exporter.cancel()); });
route('POST', '/api/export/:key/open', async (ctx) => { if(!exporter.jobFor(exportDir(ctx.p.key))) throw httpError(404,'No finished export for this project.'); json(ctx.res, exporter.open((await ctx.body()).what === 'folder' ? 'folder' : 'file')); });
route('GET', '/api/editor/:id/media', (ctx) => json(ctx.res, mediaStatus(editor.resolve(ctx.p.id))));   // the media pool: offline files (Launchpad Project File)
route('POST', '/api/editor/:id/media/relink', async (ctx) => json(ctx.res, await editor.mediaRelink(editor.resolve(ctx.p.id), await ctx.body())));
route('POST', '/api/editor/:id/media/package', async (ctx) => json(ctx.res, await editor.mediaPackage(editor.resolve(ctx.p.id), await ctx.body())));
route('GET', '/api/editor/:id/cut-source', (ctx) => json(ctx.res, editor.cutSource(editor.resolve(ctx.p.id), ctx.q.get('cut') || '', ctx.q.has('t') ? Number(ctx.q.get('t')) : null)));   // Show in source: a cut's original recording and the second it shows
route('GET', '/api/editor/:id/footage', (ctx) => json(ctx.res, editor.mediaPool(editor.resolve(ctx.p.id), { q: ctx.q.get('q') || '', limit: Math.min(400, Number(ctx.q.get('limit')) || 120) })));
route('POST', '/api/editor/:id/catalog', async (ctx) => { editor.addCatalog(editor.resolve(ctx.p.id), (await ctx.body()).file); json(ctx.res, { ok: true }); });
route('GET', '/api/editor/:id/source-effects', async (ctx) => json(ctx.res, await editor.sourceEffects(editor.resolve(ctx.p.id))));
route('GET', '/api/editor/:id/viewable', async (ctx) => json(ctx.res, await editor.viewState(editor.resolve(ctx.p.id), ctx.q.get('file') || '')));
route('GET', '/api/editor/:id/thumb', async (ctx) => { const file = await editor.thumbnail(editor.resolve(ctx.p.id), ctx.q.get('file') || '', ctx.q.get('t')); file ? sendFile(ctx.res, file, { cache: true, type: 'image/jpeg' }) : send(ctx.res, 200, PLACEHOLDER, { 'content-type': 'image/svg+xml', 'x-placeholder': '1' }); });
route('GET', '/api/editor/:id/audio-live', async (ctx) => json(ctx.res, editor.audioLive(editor.resolve(ctx.p.id))));   // the clip list as the timeline shows it: the player's live mix plays an edit at once
route('POST', '/api/editor/:id/cut-sound', async (ctx) => json(ctx.res, await editor.cutSound(editor.resolve(ctx.p.id), await ctx.body())));   // audio_detach's file: a cut's source sound with room to grow
route('POST', '/api/editor/:id/audio-extract', async (ctx) => json(ctx.res, await editor.extractAudio(editor.resolve(ctx.p.id), await ctx.body())));   // the source monitor's "sound only" drag: that span of the file's sound as a FLAC, for audio_add
route('GET', '/api/editor/:id/peaks', async (ctx) => send(ctx.res, 200, JSON.stringify(await editor.peaks(editor.resolve(ctx.p.id), ctx.q.get('stem') || '')), { 'content-type': MIME['.json'], 'cache-control': 'private, max-age=3600' }));
// the hosted player's footage stall reports (canvas player footage.js, navigator.sendBeacon): one JSON line each in <data>/player-log.jsonl, capped at 5 MB; never fails the request
route('POST', '/api/player-log', async (ctx) => { let b = {}; try { b = await ctx.body(); } catch { /* bad body: still ok */ } try { const f = path.join(store.DATA, 'player-log.jsonl'), line = JSON.stringify({ at: new Date().toISOString(), ...b }); if (line.length < 4000 && (!fs.existsSync(f) || fs.statSync(f).size < 5e6)) fs.appendFileSync(f, line + '\n'); } catch { /* logging only */ } json(ctx.res, { ok: true }); });

// channels
route('POST', '/api/channels', async (ctx) => json(ctx.res, channelOut(store.saveChannel(pickChannel(await ctx.body()))), 201));
route('PUT', '/api/channels/:id', async (ctx) => { if (!store.getChannel(ctx.p.id)) throw httpError(404, 'No such channel.'); json(ctx.res, channelOut(store.saveChannel({ ...pickChannel(await ctx.body()), id: ctx.p.id }))); });
route('DELETE', '/api/channels/:id', (ctx) => { store.deleteChannel(ctx.p.id); json(ctx.res, { ok: true }); });
route('POST', '/api/channels/:id/:kind', async (ctx) => {
  if (!['avatar', 'banner'].includes(ctx.p.kind)) throw httpError(404, 'Not found');
  const channel = store.getChannel(ctx.p.id); if (!channel) throw httpError(404, 'No such channel.');
  const buffer = await readBody(ctx.req, 20 * 1024 * 1024);
  const size = store.imageSize(buffer); if (!size) throw httpError(400, 'That file is not a PNG, JPG, GIF or WebP image.');
  const file = ctx.p.kind + { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }[size.type];
  fs.writeFileSync(path.join(store.channelDir(channel.id), file), buffer);
  json(ctx.res, channelOut(store.saveChannel({ ...channel, [ctx.p.kind + 'File']: file })));
});
function pickChannel(b) {
  const out = {};
  for (const k of ['name', 'handle']) if (b[k] !== undefined) out[k] = String(b[k]).slice(0, 120);
  return out;
}

// workspace (the user's own channels and videos on disk; read-only)
const localImageUrl = (file) => act.localImageUrl(file, true);
route('GET', '/api/workspace', (ctx) => {
  const scan = ws.scanWorkspace();
  const imported = new Map(store.listProjects().filter((p) => p.source?.videoDir).map((p) => [p.source.videoDir, p.id]));
  json(ctx.res, { roots: scan.roots, channels: scan.channels.map((c) => ({ ...c, iconUrl: c.iconPath ? localImageUrl(c.iconPath) : null,
    videos: c.videos.map((v) => ({ ...v, projectId: imported.get(v.dir) || null, thumbs: v.thumbs.map((t) => ({ ...t, url: localImageUrl(t.path) })) })) })) });
});
route('POST', '/api/workspace/import', async (ctx) => { const b = await ctx.body(); json(ctx.res, act.importWorkspaceVideo({ videoDir: b.videoDir, metaFile: b.metaFile, thumbPaths: b.thumbPaths, maxThumbs: b.maxThumbs ?? 4 }), 201); });
route('POST', '/api/workspace/channel', async (ctx) => {
  const key = (await ctx.body()).key; const wsChannel = ws.scanWorkspace().channels.find((c) => c.key === key);
  if (!wsChannel) throw httpError(404, 'No such channel folder.');
  json(ctx.res, channelOut(act.ensureWorkspaceChannel(wsChannel)));
});
route('POST', '/api/projects/:id/thumbnails-from-disk', async (ctx) => {
  const b = await ctx.body(); let project = store.getProject(ctx.p.id);
  // Read every file first: one refused path must not leave the others half added.
  const files = (Array.isArray(b.paths) ? b.paths : []).slice(0, 9).map((file) => ({ file: String(file), buffer: ws.readLocalImage(String(file)) }));
  for (const { file, buffer } of files) project = store.addThumbnail(project.id, { buffer, filename: path.basename(file), sourcePath: file }).project;
  json(ctx.res, project);
});
route('GET', '/api/local-image', (ctx) => {
  const file = ctx.q.get('path') || ''; ws.readLocalImage(file).length;
  if (ctx.q.get('small')) { const small = act.smallImageFile(file); if (fs.existsSync(small)) return sendFile(ctx.res, small, { cache: true }); return sendFile(ctx.res, file); }
  sendFile(ctx.res, file, { cache: true });
});
route('POST', '/api/local-image/small', async (ctx) => json(ctx.res, act.saveSmallImage(ctx.q.get('path') || '', await readBody(ctx.req, 1024 * 1024))));
route('GET', '/api/local-text', (ctx) => json(ctx.res, { text: ws.readLocalText(ctx.q.get('path') || '') }));

// The system's folder window, for the desktop app only: it opens on this computer's screen.
route('POST', '/api/choose-folder', async (ctx) => {
  if (!browserSession(ctx.req)) throw httpError(403, 'Choose folders in the desktop app.');
  const b = await ctx.body();
  json(ctx.res, await chooseFolder(typeof b.from === 'string' ? b.from : '', typeof b.title === 'string' ? b.title : undefined));
});

// Which workspace folders a chosen folder needs so its projects can be opened. Nothing is trusted or saved here.
route('POST', '/api/workspace/locate', async (ctx) => {
  if (!browserSession(ctx.req)) throw httpError(403, 'Choose folders in the desktop app.');
  const folder = String((await ctx.body()).folder || '');
  if (!path.isAbsolute(folder)) throw httpError(400, 'Choose an existing folder.');
  json(ctx.res, ws.locateProjects(folder));
});

// settings
route('POST', '/api/settings', async (ctx) => {
  const b = await ctx.body(); const patch = {};
  if (Array.isArray(b.workspaceRoots)) {
    if (!browserSession(ctx.req)) throw httpError(403, 'Choose trusted workspaces in the desktop app.');
    const prior = store.getSettings().workspaceRoots || [];
    const roots = [...new Set(b.workspaceRoots.map(r => String(r).trim()).filter(Boolean))];
    if (roots.length > 10) throw httpError(400, 'Choose up to ten workspace folders.');
    patch.workspaceRoots = roots.map(root => {
      if (prior.includes(root)) return root;
      if (b.trustWorkspaces !== true) throw httpError(403, 'Confirm trust before adding a workspace.');
      if (!path.isAbsolute(root) || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory())
        throw httpError(400, 'Enter an existing absolute workspace folder.');
      const real = fs.realpathSync.native(root);
      if (path.parse(real).root === real || [ROOT, store.DATA].some(p => inside(p, real, true) || inside(real, p, true)))
        throw httpError(400, 'Choose a separate workspace folder outside the app and its private data.');
      return real;
    });
  }
  if (b.region) patch.region = String(b.region).toUpperCase().slice(0, 2);
  if (b.language) patch.language = String(b.language).toLowerCase().slice(0, 5);
  for(const [key,max] of [['snapshotMinutes',60],['snapshotCount',50]]) if(key in b){
    if(!Number.isInteger(b[key]) || b[key]<1 || b[key]>max) throw httpError(400,'Invalid recovery setting. Use a whole number from 1 to '+max+'.');
    patch[key]=b[key];
  }
  store.saveSettings(patch); json(ctx.res, appState());
});
// media and cached images
route('GET', '/media/projects/:id/:file', (ctx) => { const dir = store.projectDir(ctx.p.id); const file = path.join(dir, ctx.p.file); if (!inside(dir, file)) throw httpError(404, 'Not found'); sendFile(ctx.res, file, { cache: true }); });
route('GET', '/media/channels/:id/:file', (ctx) => { const dir = store.channelDir(ctx.p.id); const file = path.join(dir, ctx.p.file); if (!inside(dir, file)) throw httpError(404, 'Not found'); sendFile(ctx.res, file, { cache: true }); });
// Only an authenticated desktop browser session can manage local MCP access.
route('GET','/api/access',ctx=>json(ctx.res,accessStatus()));
route('POST','/api/access',async ctx=>json(ctx.res,updateAccess(await ctx.body())));

// Tell open browser tabs when an agent connects or goes away (checked every few seconds: a closed agent leaves no event).
let agentsSeen = '';
function agentsChanged() { const now = presence.connectedAgents().map((a) => a.id).join(','); if (now !== agentsSeen) { agentsSeen = now; broadcast('activity', {}); } }
setInterval(agentsChanged, 4000).unref();

// ---------- server ----------
const LOCAL_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]);
/** DNS-rebinding and cross-site protection: only this machine's own pages may talk to the app. */
const localRequest = (req) => LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase()) && (!req.headers.origin || LOCAL_HOSTS.has(req.headers.origin.replace(/^https?:\/\//, '').toLowerCase()));
const server = http.createServer(async (req, res) => {
  try {
    if (!LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase())) return send(res, 403, 'Forbidden host');
    if (!localRequest(req)) return send(res, 403, 'Forbidden origin');

    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad request'); }
    if (pathname.includes('\0')) return send(res, 400, 'Bad request');
    if (!authorize(req,res,pathname)) return;
    // Restrict executable content on the main page and passive assets. The player
    // has its own policy for the inline bootstrap in its trusted HTML template.
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (!pathname.startsWith('/player/') && !pathname.startsWith('/dev/')) {
      const host = req.headers.host;
      res.setHeader('Content-Security-Policy', [
        "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'self'",
        "form-action 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
        "media-src 'self' blob:", "worker-src 'self' blob:", "connect-src 'self' ws://" + host,
        "script-src http://" + host + "/js/ http://" + host + "/vendor/ http://" + host + "/shared/",
      ].join('; '));
    }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(pathname);
      if (m) return await r.handler({ req, res, q: url.searchParams, p: m.groups || {}, body: () => readObjectBody(req) });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, { error: 'Not found' }, 404);
    // the canvas player, hosted here for the editor: /player/<edit id>/animation/index.html (lib/editor.mjs)
    if (pathname.startsWith('/player/')) { const m = /^\/player\/([\w-]+)\/?(.*)$/.exec(pathname); return m ? await editor.servePlayer(req, res, editor.resolve(m[1]), m[2]) : send(res, 404, 'Not found'); }
    if (pathname.startsWith('/shared/')) { const file = path.join(SHARED, pathname.slice(8)); return inside(SHARED, file) ? sendFile(res, file) : send(res, 404, 'Not found'); }
    const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname.slice(1));
    if (!inside(PUBLIC, file)) return send(res, 404, 'Not found');
    sendFile(res, file);
  } catch (err) {
    if (!err.status) console.error('[launchpad]', req.method, 'request failed', err.code || err.name);
    if (!res.headersSent) json(res, { error: err.status ? err.message : 'Launchpad could not complete this request.' }, err.status || 500);
    else res.end();
  }
});
live.attach(server, { allowed: req=>localRequest(req) && browserSession(req) });
// Closing the window ends the process: the last second of live edits is written to the script file first.
process.on('exit', () => { try { live.closeAll(); } catch (err) { console.error('[launchpad live]', err); } });

// ---------- the app menu: about, restart (loads the code on disk), quit ----------
// app.mjs, which owns the window, fills in the hooks (restart: what the new process needs to keep the window, log:
// app-window.log); `node server.mjs` in a console uses the defaults.
const hooks = { window: 'browser', restart: null, quit: null, log: null };
/** app.mjs: how to restart and quit with the window it owns. */
export function setAppHooks(h) { Object.assign(hooks, h); }
/**
 * Starts the same command again as a new process that waits for the port (LAUNCHPAD_RESTARTING) and serves from it.
 * Its console output goes to restart.log in the data folder, which says why when a new build does not start.
 */
export function respawn(extraEnv = {}) {
  const file = path.join(store.DATA, 'restart.log'), args = process.argv.slice(1).filter((a) => a !== '--open');
  const env = { ...process.env, LAUNCHPAD_RESTARTING: '1', ...(hooks.restart || {}), ...extraEnv };
  const plain = () => {
    let out = 'ignore';
    try { out = fs.openSync(file, 'w'); } catch { /* no log then */ }
    const child = spawn(process.execPath, args, { cwd: process.cwd(), env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
    if (typeof out === 'number') fs.closeSync(out);
    child.unref();
    return child;
  };
  // Windows: a child of the window's process, so Task Manager can list the app and its exports under Launchpad
  const win = Number(env.LAUNCHPAD_ADOPT_WINDOW);
  return process.platform === 'win32' && win > 0 ? spawnUnder(win, args, { env, log: file, plain }) : plain();
}
/** Writes everything (open scripts first) and stops serving, so a new process can take the port. */
function shutDown() {
  try { live.closeAll(); } catch (err) { console.error('[launchpad live]', err); }
  for (const res of clients) { try { res.end(); } catch { /* gone */ } }
  server.close(); server.closeAllConnections?.();
}
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const STARTED_AT = Date.now();
/** The newest file of the app's own code: tells which build is running and whether newer code is on disk. */
function newestCode() {
  let at = 0, file = '';
  const walk = (p, depth) => {
    let st; try { st = fs.statSync(p); } catch { return; }
    if (st.isDirectory()) { if (depth < 4) for (const n of fs.readdirSync(p)) if (n !== 'node_modules') walk(path.join(p, n), depth + 1); }
    else if (st.mtimeMs > at) { at = st.mtimeMs; file = p; }
  };
  for (const s of ['app.mjs', 'server.mjs', 'mcp-stdio.mjs', 'package.json', 'lib', 'shared', 'public']) walk(path.join(ROOT, s), 0);
  return { at: Math.round(at), file: path.relative(ROOT, file).replace(/\\/g, '/') };
}
const CODE = newestCode();
/** The build this process serves: the newest code file when it started (a test may name one). The pages reload when it changes. */
const BUILD = process.env.LAUNCHPAD_BUILD_STAMP || String(CODE.at);
route('GET', '/api/app/about', (ctx) => {
  const disk = newestCode();
  json(ctx.res, { version: PKG.version, startedAt: STARTED_AT, pid: process.pid, node: process.version, port: PORT, data: store.DATA.replace(/\\/g, '/'), folder: ROOT.replace(/\\/g, '/'),
    window: hooks.window, build: BUILD, code: CODE, codeOnDisk: disk, newerOnDisk: disk.at > CODE.at + 1000, restart: restarter.info() });
});
// Restart (lib/restart.mjs): the new code is tried on a spare port first; an agent's restart (MCP restart_app) waits
// until the creator is not in the middle of something; a new build that does not answer gives the port back to this one.
const restarter = createRestarter({ port: PORT, stop: shutDown, respawn, broadcast, pages: pageClients, log: (m) => hooks.log?.(m),
  resume: () => { process.env.LAUNCHPAD_RESTARTING = '1'; portTries = 0; server.listen(PORT, '127.0.0.1'); } });
route('POST', '/api/app/restart', async (ctx) => { const [status, out] = await restarter.request(await ctx.body().catch(() => ({}))); json(ctx.res, out, status); });
route('POST', '/api/app/restart-ack', async (ctx) => { restarter.ack(await ctx.body().catch(() => ({}))); json(ctx.res, { ok: true }); });
/** Before the app ends: cancels a running export (the previous final comes back) and waits for that. */
export const exportActive = () => transferring() || exporter.view()?.state === 'running';
export const endExport = () => exporter.end().catch(() => {});
route('POST', '/api/app/quit', (ctx) => {
  json(ctx.res, { ok: true });
  setTimeout(async () => { await endExport(); shutDown(); if (hooks.quit) hooks.quit(); else process.exit(0); }, 150);
});
/** Resolves when the server is listening (a restarted process may wait a moment for the port). */
export const listening = new Promise((resolve) => server.once('listening', resolve));
let portTries = 0;
server.on('error', (err) => {
  // a restart: the process this one replaces lets go of the port within a moment
  if (err.code === 'EADDRINUSE' && process.env.LAUNCHPAD_RESTARTING && portTries++ < 150) { setTimeout(() => server.listen(PORT, '127.0.0.1'), 100); return; }
  if (err.code === 'EADDRINUSE') { console.error(`Port ${PORT} is already in use. Launchpad is probably running: open http://127.0.0.1:${PORT}`); process.exit(2); }
  throw err;
});
server.on('listening', () => {
  delete process.env.LAUNCHPAD_RESTARTING;
  console.log(`Launchpad is running: http://127.0.0.1:${PORT}`);
  console.log(`Data folder: ${store.DATA}`);
  if (process.argv.includes('--open')) {
    const [cmd,args]=openCommand(launchURL());
    spawn(cmd,args,{detached:true,stdio:'ignore',windowsHide:true}).unref();
  }
});
server.listen(PORT, '127.0.0.1');
