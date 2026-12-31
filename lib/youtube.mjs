// The real search results shown around the draft in Preview. No account and no key: the same public search any
// browser makes. It runs only when the creator presses Search, one at a time, and never tries again by itself.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, readJson, writeJson, httpError, imageSize } from './store.mjs';

const DIR = path.join(PATHS.cache, 'youtube');
const KEEP_MS = 12 * 3600e3, MAX = 30, WAIT_MS = 15000;
const VIDEO_ID = /^[\w-]{11}$/;
const AVATAR = /^https:\/\/yt3\.(?:ggpht|googleusercontent)\.com\/[\w\/=.-]{1,300}$/;
const words = (x) => (x?.simpleText ?? x?.runs?.map((r) => r.text).join('') ?? '').trim();
const seconds = (s) => (/^\d+(:\d{2}){1,2}$/.test(s) ? s.split(':').reduce((sum, n) => sum * 60 + Number(n), 0) : null);

function avatarOf(v) {
  const url = v.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails?.[0]?.url;
  return AVATAR.test(url) ? url : null;
}
/** The videos of an answer, in YouTube's order. Shelves, channels, playlists and ads are left out. */
export function videosIn(answer) {
  const out = new Map();
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    const v = node.videoRenderer;
    if (v && VIDEO_ID.test(v.videoId) && !out.has(v.videoId)) {
      out.set(v.videoId, { id: v.videoId, title: words(v.title).slice(0, 300), channelName: words(v.ownerText || v.longBylineText).slice(0, 100),
        durationSec: seconds(words(v.lengthText)), views: words(v.shortViewCountText || v.viewCountText).slice(0, 60), age: words(v.publishedTimeText).slice(0, 60),
        description: words(v.detailedMetadataSnippets?.[0]?.snippetText || v.descriptionSnippet).slice(0, 300),
        verified: (v.ownerBadges || []).some((b) => /VERIFIED/.test(b.metadataBadgeRenderer?.style)), avatar: avatarOf(v) });
    }
    for (const child of Object.values(node)) walk(child);
  })(answer);
  return [...out.values()].slice(0, MAX);
}

async function ask(url, options) {
  try { return await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) }); }
  catch { throw httpError(502, 'YouTube did not answer. Check the internet connection and search again.'); }
}
let busy = false;
export async function search({ q, language = 'en', region = 'US' }) {
  const query = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!query) throw httpError(400, 'Type what to search for.');
  const hl = /^[a-z]{2}$/.test(language) ? language : 'en', gl = /^[A-Z]{2}$/.test(region) ? region : 'US';
  const file = path.join(DIR, crypto.createHash('sha256').update(['v2', hl, gl, query.toLowerCase()].join('|')).digest('hex').slice(0, 24) + '.json');
  const saved = readJson(file);
  if (saved && Date.now() - saved.at < KEEP_MS) return saved;
  if (busy) throw httpError(409, 'A search is already running.');
  busy = true;
  try {
    const res = await ask('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20260101.00.00', hl, gl } }, query, params: 'EgIQAQ==' }),   // params: videos only
    });
    if (res.status === 429) throw httpError(429, 'YouTube says there were too many requests from this connection. Search again later.');
    if (!res.ok) throw httpError(502, `YouTube refused the search (${res.status}).`);
    const answer = await res.json().catch(() => null), videos = videosIn(answer);
    if (!videos.length && /confirm you.{0,3}re not a (bot|robot)/i.test(JSON.stringify(answer))) throw httpError(429, 'YouTube asked for its bot check, so it sent no results. Search again later.');
    if (!videos.length) throw httpError(404, 'YouTube sent no videos for that search.');
    const result = { query, at: Date.now(), videos };
    writeJson(file, result);
    return result;
  } finally { busy = false; }
}

const coming = new Map();
// Pictures are kept in the app's cache, so Preview never loads anything from the internet itself.
function picture(key, urls) {
  const file = path.join(DIR, 'pictures', key + '.jpg');
  if (fs.existsSync(file)) return file;
  if (!coming.has(key)) coming.set(key, download(file, urls).finally(() => coming.delete(key)));
  return coming.get(key);
}
/** The short address of a result. It has no "?" or "=", which some system openers split at. */
export function linkOf(id) {
  if (!VIDEO_ID.test(id)) throw httpError(404, 'Not found');
  return 'https://youtu.be/' + id;
}
/** The cover of a result; the large one does not exist for every video. */
export function cover(id) {
  if (!VIDEO_ID.test(id)) throw httpError(404, 'Not found');
  return picture(id, ['hq720', 'mqdefault'].map((name) => `https://i.ytimg.com/vi/${id}/${name}.jpg`));
}
/** The picture of a result's channel, from YouTube's own picture servers only. */
export function avatar(url) {
  if (!AVATAR.test(url)) throw httpError(404, 'Not found');
  return picture('a-' + crypto.createHash('sha256').update(url).digest('hex').slice(0, 24), [url]);
}
async function download(file, urls) {
  for (const url of urls) {
    const res = await ask(url);
    if (!res.ok) continue;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > 2 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(imageSize(bytes)?.type)) continue;   // browsers go by the bytes, not the name
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', bytes); fs.renameSync(file + '.tmp', file);
    return file;
  }
  throw httpError(404, 'That picture is not available.');
}
